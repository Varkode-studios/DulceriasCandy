/**
 * @module src/app/api/admin/usuarios/route
 * @description API Route administrativa de **SIGE Candy** para el ciclo de vida completo
 * del personal interno y control RBAC (`src/app/(erp)/usuarios-admin/page.jsx`).
 *
 * Seguridad y RBAC (`RN_S01`):
 * - Acceso exclusivo para cuentas activas en `tbl_perfiles_usuarios` con rol `'admin'`.
 * - Gestiona únicamente los 4 roles válidos de SIGE Candy (`admin`, `almacen_2norte`,
 *   `asesor_crm`, `cajero_sucursal`), manteniendo separación estricta respecto a `tbl_clientes`.
 *
 * Tablas y servicios involucrados:
 * - Supabase Auth Admin (`listUsers`, `inviteUserByEmail`, `updateUserById`, `deleteUser`, `generateLink`)
 *   y cliente anónimo (`auth.resend`) vía Hostinger Custom SMTP.
 * - `tbl_perfiles_usuarios` (sincronizada en cambios de correo mediante el trigger `trg_sync_email_perfil_usuario`),
 *   `tbl_sucursales_pickup` y `tbl_bitacora_auditoria`.
 */
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

/** Roles autorizados para administrar personal interno en SIGE Candy. */
const ADMIN_ROLES = ['admin'];

/** Roles corporativos permitidos en `tbl_perfiles_usuarios` (coincide con el `CHECK` de BD). */
const ROLES_ERP_VALIDOS = [
  'admin',
  'almacen_2norte',
  'asesor_crm',
  'cajero_sucursal',
  'marketing',
];

/* ============================================================================
 * 1. CLIENTES SUPABASE, TRADUCCIÓN DE ERRORES, RBAC Y AUDITORÍA
 * ========================================================================== */

/**
 * Crea un cliente privilegiado de Supabase (Service Role) para operaciones administrativas de servidor.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente Supabase con llave de servicio.
 * @throws {Error} Si faltan `NEXT_PUBLIC_SUPABASE_URL` o `SUPABASE_SERVICE_ROLE_KEY`.
 */
function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  const faltantes = [];
  if (!url) faltantes.push('NEXT_PUBLIC_SUPABASE_URL');
  if (!serviceKey) faltantes.push('SUPABASE_SERVICE_ROLE_KEY');

  if (faltantes.length > 0) {
    throw new Error(
      `Falta configurar en .env.local: ${faltantes.join(', ')}. Agrégala y reinicia el servidor (npm run dev).`
    );
  }

  return createClient(url, serviceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

/**
 * Crea un cliente anónimo de Supabase en servidor para invocar `auth.resend(...)` al reenviar
 * enlaces de activación o confirmación de cambio de correo.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente público de Supabase.
 */
function getSupabaseAnon() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey) {
    throw new Error('Falta configurar NEXT_PUBLIC_SUPABASE_ANON_KEY en .env.local.');
  }

  return createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

/**
 * Resuelve el origen HTTP del sitio para generar URLs de redirección (`/login?modo=activar`
 * y `/login?modo=correo_confirmado`) en correos transaccionales.
 *
 * @param {Request} request - Petición entrante.
 * @returns {string} URL base del sitio.
 */
function obtenerOrigen(request) {
  const originHeader = request.headers.get('origin');
  if (originHeader) return originHeader;
  try {
    return new URL(request.url).origin;
  } catch {
    return process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';
  }
}

/**
 * Traduce mensajes técnicos de error de Supabase Auth a avisos claros en español de México
 * (correo duplicado, rate limit de 60 s, correo inválido o llave inválida).
 *
 * @param {string} [mensaje=''] - Mensaje original devuelto por Supabase Auth.
 * @returns {string} Mensaje amigable listo para mostrar al administrador.
 */
function traducirErrorAuth(mensaje = '') {
  const texto = String(mensaje).toLowerCase();
  if (texto.includes('already been registered') || texto.includes('already exists') || texto.includes('email_exists')) {
    return 'Ese correo electrónico ya está registrado en el sistema (puede pertenecer a otro usuario o a un cliente web).';
  }
  if (texto.includes('rate limit') || texto.includes('too many') || texto.includes('security purposes')) {
    return 'Por seguridad debes esperar 60 segundos antes de volver a enviar otro correo a esta dirección.';
  }
  if (texto.includes('invalid email')) {
    return 'El formato del correo electrónico no es válido.';
  }
  if (texto.includes('invalid api key') || texto.includes('jwt')) {
    return 'La SUPABASE_SERVICE_ROLE_KEY en .env.local no es válida.';
  }
  return mensaje || 'No se pudo completar la operación en Supabase Auth.';
}

/**
 * Valida que la petición provenga de un administrador activo de SIGE Candy (`rol === 'admin'`).
 * En desarrollo local (o con `ALLOW_DEMO_ADMIN=true`) permite el encabezado demo `x-erp-demo-admin`.
 *
 * @param {Request} request - Petición HTTP con token `Bearer`.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @returns {Promise<{ user?: Object|null, perfil?: Object, error?: string, status?: number }>} Datos del admin verificado o error HTTP.
 */
async function verificarAdmin(request, supabaseAdmin) {
  const authHeader = request.headers.get('authorization');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace('Bearer ', '').trim();
    const {
      data: { user },
      error: authError,
    } = await supabaseAdmin.auth.getUser(token);

    if (authError || !user) {
      return {
        error: 'Sesión inválida o expirada. Vuelve a iniciar sesión.',
        status: 401,
      };
    }

    const { data: perfil, error: perfilError } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario, nombre_completo, email, rol, activo')
      .eq('id_usuario', user.id)
      .single();

    if (perfilError || !perfil) {
      return {
        error: 'No se encontró tu perfil en tbl_perfiles_usuarios.',
        status: 403,
      };
    }

    if (perfil.activo === false) {
      return {
        error: 'Tu cuenta se encuentra dada de baja.',
        status: 403,
      };
    }

    if (!ADMIN_ROLES.includes(String(perfil.rol || '').trim())) {
      return {
        error: 'Acceso denegado: se requiere rol de Administrador.',
        status: 403,
      };
    }

    return { user, perfil };
  }

  // Respaldo para Acceso Directo demo en desarrollo local
  const demoEmail = request.headers.get('x-erp-demo-admin');
  const permitirDemo =
    process.env.NODE_ENV !== 'production' ||
    process.env.ALLOW_DEMO_ADMIN === 'true';

  if (permitirDemo && demoEmail === 'admin@dulceriascandy.com') {
    return {
      user: null,
      perfil: {
        id_usuario: null,
        nombre_completo: 'Dirección / Administrador General (Demo)',
        email: demoEmail,
        rol: 'admin',
      },
    };
  }

  return {
    error: 'Sesión no autenticada. Inicia sesión con una cuenta de Administrador.',
    status: 401,
  };
}

/**
 * Registra altas, ediciones, bajas y reactivaciones de personal en `tbl_bitacora_auditoria`
 * de forma tolerante a fallos.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @param {Object} adminPerfil - Perfil del administrador que ejecuta la operación.
 * @param {Object} datos - Metadatos de la acción auditada.
 * @returns {Promise<void>}
 */
async function registrarAuditoria(supabaseAdmin, adminPerfil, datos) {
  try {
    await supabaseAdmin.from('tbl_bitacora_auditoria').insert([
      {
        modulo: 'Usuarios SIGE Candy',
        tipo_accion: datos.tipo_accion,
        id_referencia: datos.id_referencia,
        nombre_referencia: datos.nombre_referencia,
        descripcion_cambio: datos.descripcion_cambio,
        valor_anterior: datos.valor_anterior || null,
        valor_nuevo: datos.valor_nuevo || null,
        usuario_id: adminPerfil.id_usuario || null,
        usuario_nombre: adminPerfil.nombre_completo || 'Administrador',
        usuario_correo: adminPerfil.email || null,
        usuario_rol: adminPerfil.rol || 'admin',
      },
    ]);
  } catch {
    // No interrumpir flujo principal si falla la bitácora
  }
}

/* ============================================================================
 * 2. HANDLER GET — LISTADO DE PERSONAL INTERNO Y ESTADO AUTH
 * ========================================================================== */

/**
 * Devuelve el directorio de personal interno de SIGE Candy (`tbl_perfiles_usuarios`) enriquecido
 * con su estado real en Supabase Auth (`email_confirmado`, `correo_pendiente`, `ultimo_acceso`),
 * junto con las sucursales activas para asignación.
 *
 * @param {Request} request - Petición HTTP autenticada por un administrador.
 * @returns {Promise<NextResponse>} JSON con `{ usuarios, sucursales, admin_actual_id }` o error HTTP.
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const check = await verificarAdmin(request, supabaseAdmin);
    if (check.error) {
      return NextResponse.json({ error: check.error }, { status: check.status });
    }

    const [usuariosRes, sucursalesRes, authUsersRes] = await Promise.all([
      supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .select(
          'id_usuario, nombre_completo, email, telefono, rol, sucursal_asignada, fecha_registro, activo, fecha_baja, motivo_baja, intentos_fallidos, bloqueado, fecha_bloqueo'
        )
        .in('rol', ROLES_ERP_VALIDOS)
        .order('fecha_registro', { ascending: false }),
      supabaseAdmin
        .from('tbl_sucursales_pickup')
        .select('id_sucursal, nombre_sucursal, zona, activa')
        .eq('activa', true)
        .order('nombre_sucursal', { ascending: true }),
      supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    ]);

    if (usuariosRes.error) {
      return NextResponse.json({ error: usuariosRes.error.message }, { status: 400 });
    }

    const mapaAuth = new Map();
    for (const au of authUsersRes.data?.users || []) {
      mapaAuth.set(au.id, au);
    }

    const usuariosEnriquecidos = (usuariosRes.data || []).map((u) => {
      const authUser = mapaAuth.get(u.id_usuario);
      const emailConfirmado = Boolean(authUser?.email_confirmed_at);
      const correoPendiente =
        authUser?.new_email && authUser.new_email !== authUser.email
          ? authUser.new_email
          : null;

      return {
        ...u,
        activo: u.activo !== false,
        email: authUser?.email || u.email,
        email_confirmado: emailConfirmado,
        correo_pendiente: correoPendiente,
        ultimo_acceso: authUser?.last_sign_in_at || null,
      };
    });

    return NextResponse.json({
      usuarios: usuariosEnriquecidos,
      sucursales: sucursalesRes.data || [],
      admin_actual_id: check.perfil.id_usuario || null,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al consultar usuarios.' },
      { status: 500 }
    );
  }
}

/* ============================================================================
 * 3. HANDLER POST — ALTA DE PERSONAL MEDIANTE INVITACIÓN POR CORREO
 * ========================================================================== */

/**
 * Da de alta un nuevo colaborador interno en SIGE Candy:
 * 1. Envía invitación real vía `inviteUserByEmail` hacia `/login?modo=activar` (Hostinger SMTP).
 * 2. Registra su expediente RBAC en `tbl_perfiles_usuarios`.
 * 3. Si la inserción en BD falla, ejecuta rollback inmediato (`deleteUser`) en Supabase Auth
 *    para no dejar cuentas huérfanas.
 * 4. Registra el alta en `tbl_bitacora_auditoria`.
 *
 * @param {Request} request - Petición HTTP con `{ nombre_completo, email, telefono, rol, sucursal_asignada }`.
 * @returns {Promise<NextResponse>} JSON con el usuario creado (`201`) o error de validación/Auth.
 */
export async function POST(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const check = await verificarAdmin(request, supabaseAdmin);
    if (check.error) {
      return NextResponse.json({ error: check.error }, { status: check.status });
    }

    const body = await request.json();
    const {
      nombre_completo,
      email,
      telefono,
      rol,
      sucursal_asignada = null,
    } = body;

    if (!nombre_completo?.trim() || !email?.trim() || !telefono?.trim() || !rol) {
      return NextResponse.json(
        { error: 'Nombre completo, correo electrónico, teléfono y rol son obligatorios.' },
        { status: 400 }
      );
    }

    if (!ROLES_ERP_VALIDOS.includes(rol)) {
      return NextResponse.json(
        { error: `Rol inválido. Valores permitidos: ${ROLES_ERP_VALIDOS.join(', ')}` },
        { status: 400 }
      );
    }

    const emailLimpio = email.trim().toLowerCase();
    const regexEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!regexEmail.test(emailLimpio)) {
      return NextResponse.json(
        { error: 'Ingresa un correo electrónico con formato válido.' },
        { status: 400 }
      );
    }

    const origin = obtenerOrigen(request);

    // 1. Invitar en Supabase Auth: crea cuenta SIN confirmar y envía correo de activación por Hostinger SMTP
    const { data: inviteData, error: inviteError } =
      await supabaseAdmin.auth.admin.inviteUserByEmail(emailLimpio, {
        redirectTo: `${origin}/login?modo=activar`,
        data: {
          nombre_completo: nombre_completo.trim(),
          rol,
          tipo_cuenta: 'sige',
        },
      });

    if (inviteError || !inviteData?.user) {
      return NextResponse.json(
        { error: traducirErrorAuth(inviteError?.message) },
        { status: 400 }
      );
    }

    const nuevoId = inviteData.user.id;

    // 2. Guardar perfil en tbl_perfiles_usuarios
    const { data: perfilCreado, error: perfilError } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .upsert(
        {
          id_usuario: nuevoId,
          nombre_completo: nombre_completo.trim(),
          email: emailLimpio,
          telefono: telefono.trim(),
          rol,
          sucursal_asignada: sucursal_asignada?.trim() || null,
          activo: true,
          fecha_baja: null,
          motivo_baja: null,
        },
        { onConflict: 'id_usuario' }
      )
      .select(
        'id_usuario, nombre_completo, email, telefono, rol, sucursal_asignada, fecha_registro, activo'
      )
      .single();

    if (perfilError) {
      // Por qué: rollback inmediato en Auth para impedir cuentas huérfanas sin perfil en SIGE Candy.
      await supabaseAdmin.auth.admin.deleteUser(nuevoId);
      return NextResponse.json(
        { error: `Error al guardar perfil en BD: ${perfilError.message}` },
        { status: 400 }
      );
    }

    await registrarAuditoria(supabaseAdmin, check.perfil, {
      tipo_accion: 'ALTA_USUARIO_INVITADO',
      id_referencia: nuevoId,
      nombre_referencia: perfilCreado.nombre_completo,
      descripcion_cambio: `Invitación de activación enviada a ${perfilCreado.email} con rol ${perfilCreado.rol}`,
      valor_nuevo: JSON.stringify({
        email: perfilCreado.email,
        rol: perfilCreado.rol,
        sucursal_asignada: perfilCreado.sucursal_asignada,
      }),
    });

    return NextResponse.json(
      {
        usuario: {
          ...perfilCreado,
          email_confirmado: false,
          correo_pendiente: null,
        },
        mensaje: `Se envió un correo de activación a ${emailLimpio}. El colaborador deberá abrir el enlace para validar su correo y crear su contraseña.`,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al registrar usuario.' },
      { status: 500 }
    );
  }
}

/* ============================================================================
 * 4. HANDLER PATCH — BAJA/REACTIVACIÓN, REENVÍO DE VERIFICACIÓN Y EDICIÓN
 * ========================================================================== */

/**
 * Ejecuta operaciones de mantenimiento sobre un usuario de SIGE Candy según `body.accion`:
 * - `cambiar_estatus`: aplica baja lógica (`activo = false`) + bloqueo de acceso en Auth
 *   (`ban_duration: '876000h'`), impidiendo que el administrador dé de baja su propia sesión;
 *   o reactiva la cuenta (`ban_duration: 'none'`).
 * - `reenviar_verificacion`: reenvía enlace de cambio de correo pendiente o de activación inicial.
 * - `editar` (por defecto): actualiza perfil y rol; si cambia el correo, corrige directamente en
 *   cuentas no confirmadas o inicia confirmación segura (`email_change_new` + `resend`) en cuentas
 *   ya verificadas (el trigger `trg_sync_email_perfil_usuario` actualizará `tbl_perfiles_usuarios` al confirmar).
 *
 * @param {Request} request - Petición HTTP autenticada con `id_usuario` y payload de la acción.
 * @returns {Promise<NextResponse>} JSON con el perfil actualizado y mensaje descriptivo, o error HTTP.
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const check = await verificarAdmin(request, supabaseAdmin);
    if (check.error) {
      return NextResponse.json({ error: check.error }, { status: check.status });
    }

    const body = await request.json();
    const accion = body.accion || 'editar';
    const { id_usuario } = body;

    if (!id_usuario) {
      return NextResponse.json({ error: 'id_usuario es obligatorio.' }, { status: 400 });
    }

    const origin = obtenerOrigen(request);

    // =========================================================================
    // ACCIÓN 1: DAR DE BAJA O REACTIVAR USUARIO
    // =========================================================================
    if (accion === 'cambiar_estatus') {
      const nuevoActivo = Boolean(body.activo);
      const motivo = body.motivo_baja?.trim() || null;

      if (!nuevoActivo && check.perfil.id_usuario && check.perfil.id_usuario === id_usuario) {
        return NextResponse.json(
          { error: 'No puedes dar de baja tu propia cuenta mientras tienes la sesión abierta.' },
          { status: 400 }
        );
      }

      // Bloquear o desbloquear el acceso en Supabase Auth
      const { error: banErr } = await supabaseAdmin.auth.admin.updateUserById(id_usuario, {
        ban_duration: nuevoActivo ? 'none' : '876000h',
      });

      if (banErr) {
        return NextResponse.json(
          { error: traducirErrorAuth(banErr.message) },
          { status: 400 }
        );
      }

      const { data: actualizado, error: dbErr } = await supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .update({
          activo: nuevoActivo,
          fecha_baja: nuevoActivo ? null : new Date().toISOString(),
          motivo_baja: nuevoActivo ? null : motivo,
        })
        .eq('id_usuario', id_usuario)
        .select(
          'id_usuario, nombre_completo, email, telefono, rol, sucursal_asignada, fecha_registro, activo, fecha_baja, motivo_baja'
        )
        .single();

      if (dbErr) {
        return NextResponse.json({ error: dbErr.message }, { status: 400 });
      }

      await registrarAuditoria(supabaseAdmin, check.perfil, {
        tipo_accion: nuevoActivo ? 'REACTIVACION_USUARIO' : 'BAJA_USUARIO',
        id_referencia: id_usuario,
        nombre_referencia: actualizado.nombre_completo,
        descripcion_cambio: nuevoActivo
          ? `Cuenta reactivada (${actualizado.email})`
          : `Usuario dado de baja (${actualizado.email})${motivo ? ` · Motivo: ${motivo}` : ''}`,
        valor_anterior: nuevoActivo ? 'Inactivo' : 'Activo',
        valor_nuevo: nuevoActivo ? 'Activo' : 'Inactivo',
      });

      return NextResponse.json({
        usuario: actualizado,
        mensaje: nuevoActivo
          ? `Cuenta de "${actualizado.nombre_completo}" reactivada correctamente.`
          : `Usuario "${actualizado.nombre_completo}" dado de baja. Su acceso a SIGE Candy ha sido bloqueado.`,
      });
    }

    // =========================================================================
    // ACCIÓN 1B: DESBLOQUEO EXCLUSIVO DE CUENTA BLOQUEADA POR 3 INTENTOS FALLIDOS
    // =========================================================================
    if (accion === 'desbloquear_usuario') {
      const { data: previo, error: prevErr } = await supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .select('id_usuario, nombre_completo, email, intentos_fallidos, bloqueado, fecha_bloqueo')
        .eq('id_usuario', id_usuario)
        .maybeSingle();

      if (prevErr || !previo) {
        return NextResponse.json(
          { error: 'No se encontró la cuenta del colaborador en SIGE Candy.' },
          { status: 404 }
        );
      }

      const { data: actualizado, error: dbErr } = await supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .update({
          bloqueado: false,
          intentos_fallidos: 0,
          fecha_bloqueo: null,
        })
        .eq('id_usuario', id_usuario)
        .select(
          'id_usuario, nombre_completo, email, telefono, rol, sucursal_asignada, fecha_registro, activo, fecha_baja, motivo_baja, intentos_fallidos, bloqueado, fecha_bloqueo'
        )
        .single();

      if (dbErr) {
        return NextResponse.json({ error: dbErr.message }, { status: 400 });
      }

      await registrarAuditoria(supabaseAdmin, check.perfil, {
        tipo_accion: 'DESBLOQUEO_CUENTA',
        id_referencia: id_usuario,
        nombre_referencia: actualizado.nombre_completo,
        descripcion_cambio: `Cuenta desbloqueada manualmente por ${check.perfil.nombre_completo || 'Administrador'} (${actualizado.email}). Contador de intentos fallidos restablecido de ${previo.intentos_fallidos || 3} a 0.`,
        valor_anterior: `Bloqueado (${previo.intentos_fallidos || 3} intentos fallidos${previo.fecha_bloqueo ? ` · ${previo.fecha_bloqueo}` : ''})`,
        valor_nuevo: 'Desbloqueado (0 intentos fallidos)',
      });

      return NextResponse.json({
        usuario: actualizado,
        mensaje: `Cuenta de "${actualizado.nombre_completo}" desbloqueada correctamente. Sus intentos se restablecieron a 0.`,
      });
    }

    // =========================================================================
    // ACCIÓN 2: REENVIAR CORREO DE ACTIVACIÓN O CAMBIO DE CORREO
    // =========================================================================
    if (accion === 'reenviar_verificacion') {
      const { data: authUserRes, error: authGetErr } =
        await supabaseAdmin.auth.admin.getUserById(id_usuario);

      if (authGetErr || !authUserRes?.user) {
        return NextResponse.json(
          { error: 'No se encontró la cuenta en Supabase Auth.' },
          { status: 404 }
        );
      }

      const authUser = authUserRes.user;
      const supabaseAnon = getSupabaseAnon();

      // Caso A: Tiene un cambio de correo pendiente
      if (authUser.new_email && authUser.new_email !== authUser.email) {
        const { error: resendErr } = await supabaseAnon.auth.resend({
          type: 'email_change',
          email: authUser.email,
          options: {
            emailRedirectTo: `${origin}/login?modo=correo_confirmado`,
          },
        });

        if (resendErr) {
          return NextResponse.json(
            { error: traducirErrorAuth(resendErr.message) },
            { status: 400 }
          );
        }

        return NextResponse.json({
          mensaje: `Se reenvió el correo de confirmación a ${authUser.new_email}.`,
        });
      }

      // Caso B: Cuenta nueva aún sin activar
      if (!authUser.email_confirmed_at) {
        // Primero intenta reenviar invitación; si Auth indica existente, usa resend signup
        const { error: inviteErr } = await supabaseAdmin.auth.admin.inviteUserByEmail(
          authUser.email,
          { redirectTo: `${origin}/login?modo=activar` }
        );

        if (inviteErr) {
          const { error: resendErr } = await supabaseAnon.auth.resend({
            type: 'signup',
            email: authUser.email,
            options: {
              emailRedirectTo: `${origin}/login?modo=activar`,
            },
          });

          if (resendErr) {
            return NextResponse.json(
              { error: traducirErrorAuth(resendErr.message) },
              { status: 400 }
            );
          }
        }

        return NextResponse.json({
          mensaje: `Se reenvió el enlace de activación a ${authUser.email}.`,
        });
      }

      return NextResponse.json({
        mensaje: 'Esta cuenta ya tiene su correo verificado.',
      });
    }

    // =========================================================================
    // ACCIÓN 3: EDITAR PERFIL (Y CONFIRMAR CAMBIO DE CORREO SI CAMBIÓ)
    // =========================================================================
    const {
      nombre_completo,
      email,
      telefono,
      rol,
      sucursal_asignada,
    } = body;

    if (!nombre_completo?.trim() || !telefono?.trim() || !rol) {
      return NextResponse.json(
        { error: 'Nombre completo, teléfono y rol son obligatorios.' },
        { status: 400 }
      );
    }

    if (!ROLES_ERP_VALIDOS.includes(rol)) {
      return NextResponse.json(
        { error: `Rol inválido. Valores permitidos: ${ROLES_ERP_VALIDOS.join(', ')}` },
        { status: 400 }
      );
    }

    const { data: anterior, error: antErr } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('nombre_completo, email, telefono, rol, sucursal_asignada')
      .eq('id_usuario', id_usuario)
      .single();

    if (antErr || !anterior) {
      return NextResponse.json({ error: 'Usuario no encontrado.' }, { status: 404 });
    }

    const { data: authUserRes } = await supabaseAdmin.auth.admin.getUserById(id_usuario);
    const authUser = authUserRes?.user;

    const emailActual = (authUser?.email || anterior.email || '').trim().toLowerCase();
    const emailSolicitado = email ? email.trim().toLowerCase() : emailActual;
    const cambioCorreo = emailSolicitado && emailSolicitado !== emailActual;

    let mensajeCorreo = '';
    let actualizarEmailEnTabla = false;

    if (cambioCorreo) {
      const regexEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!regexEmail.test(emailSolicitado)) {
        return NextResponse.json(
          { error: 'El nuevo correo electrónico no tiene un formato válido.' },
          { status: 400 }
        );
      }

      // Verificar si el correo nuevo ya pertenece a otro perfil
      const { data: existente } = await supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .select('id_usuario')
        .eq('email', emailSolicitado)
        .neq('id_usuario', id_usuario)
        .maybeSingle();

      if (existente) {
        return NextResponse.json(
          { error: 'Ese correo ya está asignado a otro usuario de SIGE Candy.' },
          { status: 400 }
        );
      }

      const supabaseAnon = getSupabaseAnon();

      if (authUser && !authUser.email_confirmed_at) {
        // Usuario aún NO activado (corrección de correo): actualizar y reenviar activación al nuevo
        const { error: updEmailErr } = await supabaseAdmin.auth.admin.updateUserById(
          id_usuario,
          { email: emailSolicitado, email_confirm: false }
        );

        if (updEmailErr) {
          return NextResponse.json(
            { error: traducirErrorAuth(updEmailErr.message) },
            { status: 400 }
          );
        }

        actualizarEmailEnTabla = true;

        const { error: resendErr } = await supabaseAnon.auth.resend({
          type: 'signup',
          email: emailSolicitado,
          options: { emailRedirectTo: `${origin}/login?modo=activar` },
        });

        mensajeCorreo = resendErr
          ? ` Correo corregido a ${emailSolicitado}, pero no se pudo enviar el enlace ahora (${traducirErrorAuth(resendErr.message)}). Usa el botón "Reenviar".`
          : ` Se envió un nuevo enlace de activación a ${emailSolicitado}.`;
      } else {
        // Usuario YA verificado: genera cambio pendiente en Auth y dispara correo de confirmación al nuevo correo
        const { error: genErr } = await supabaseAdmin.auth.admin.generateLink({
          type: 'email_change_new',
          email: emailActual,
          newEmail: emailSolicitado,
          options: {
            redirectTo: `${origin}/login?modo=correo_confirmado`,
          },
        });

        if (genErr) {
          return NextResponse.json(
            { error: traducirErrorAuth(genErr.message) },
            { status: 400 }
          );
        }

        const { error: resendErr } = await supabaseAnon.auth.resend({
          type: 'email_change',
          email: emailActual,
          options: {
            emailRedirectTo: `${origin}/login?modo=correo_confirmado`,
          },
        });

        mensajeCorreo = resendErr
          ? ` Cambio de correo a ${emailSolicitado} registrado, pero el envío automático devolvió aviso (${traducirErrorAuth(resendErr.message)}). Usa "Reenviar" en 60 segundos.`
          : ` Se envió un correo de confirmación a ${emailSolicitado}. El cambio se aplicará en cuanto el usuario haga clic en el enlace.`;
      }
    }

    const payloadUpdate = {
      nombre_completo: nombre_completo.trim(),
      telefono: telefono.trim(),
      rol,
      sucursal_asignada: sucursal_asignada?.trim() || null,
    };

    if (actualizarEmailEnTabla) {
      payloadUpdate.email = emailSolicitado;
    }

    const { data: actualizado, error: updateErr } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .update(payloadUpdate)
      .eq('id_usuario', id_usuario)
      .select(
        'id_usuario, nombre_completo, email, telefono, rol, sucursal_asignada, fecha_registro, activo, fecha_baja, motivo_baja'
      )
      .single();

    if (updateErr) {
      return NextResponse.json({ error: updateErr.message }, { status: 400 });
    }

    await registrarAuditoria(supabaseAdmin, check.perfil, {
      tipo_accion: cambioCorreo ? 'EDICION_USUARIO_Y_CORREO' : 'EDICION_USUARIO',
      id_referencia: id_usuario,
      nombre_referencia: actualizado.nombre_completo,
      descripcion_cambio: cambioCorreo
        ? `Perfil actualizado y cambio de correo solicitado (${emailActual} → ${emailSolicitado})`
        : `Perfil actualizado (${actualizado.email})`,
      valor_anterior: JSON.stringify(anterior),
      valor_nuevo: JSON.stringify({
        ...payloadUpdate,
        correo_solicitado: cambioCorreo ? emailSolicitado : emailActual,
      }),
    });

    return NextResponse.json({
      usuario: actualizado,
      mensaje: `Perfil de "${actualizado.nombre_completo}" actualizado correctamente.${mensajeCorreo}`,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al actualizar usuario.' },
      { status: 500 }
    );
  }
}