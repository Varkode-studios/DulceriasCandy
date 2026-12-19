/**
 * @module src/app/api/erp/auth/intento-login/route
 * @description API Route de autenticación controlada en servidor (`POST /api/erp/auth/intento-login`)
 * para **SIGE Candy** con política de bloqueo automático tras **3 intentos fallidos**.
 *
 * Seguridad y arquitectura (`RN_S01`):
 * - **Conteo 100 % en servidor:** lee y actualiza `intentos_fallidos`, `bloqueado` y `fecha_bloqueo`
 *   directamente en `tbl_perfiles_usuarios` mediante `SUPABASE_SERVICE_ROLE_KEY`; jamás confía en
 *   contadores del navegador.
 * - **Cliente efímero para Auth:** ejecuta `auth.signInWithPassword(...)` sobre una instancia
 *   temporal creada con `NEXT_PUBLIC_SUPABASE_ANON_KEY` y `{ persistSession: false, autoRefreshToken: false }`
 *   para no contaminar nunca el cliente `service_role`.
 * - **Sin enumeración de correos:** si el correo no existe en `tbl_perfiles_usuarios` (o no tiene
 *   rol ERP válido), devuelve el mismo estado genérico de Intento 1 (`error_simple`) sin revelar
 *   si la cuenta existe o no.
 * - **Bloqueo estricto:** una cuenta con `bloqueado = true` es rechazada de inmediato (`HTTP 423`)
 *   incluso si proporciona la contraseña correcta, hasta ser desbloqueada por un `admin`.
 * - **Reinicio automático:** un inicio de sesión válido restablece `intentos_fallidos = 0`.
 *
 * Tablas de Supabase consultadas/modificadas:
 * - `tbl_perfiles_usuarios` (lectura de estado/rol y actualización de `intentos_fallidos`, `bloqueado`, `fecha_bloqueo`).
 * - `tbl_bitacora_auditoria` (registro inmutable de `INTENTO_FALLIDO` y `BLOQUEO_CUENTA`).
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/* ─────────── CONSTANTES DE POLÍTICA DE BLOQUEO Y RBAC ─────────── */

/** Número máximo de intentos fallidos consecutivos antes de bloquear la cuenta por seguridad. */
const MAX_INTENTOS_FALLIDOS = 3;

/** Lista blanca estricta de los 5 roles internos autorizados en SIGE Candy (`RN_S01`). */
const ROLES_ERP_PERMITIDOS = new Set([
  'admin',
  'marketing',
  'almacen_2norte',
  'cajero_sucursal',
  'asesor_crm',
]);

/* ─────────── CLIENTES SUPABASE (ADMIN SEPARADO DE AUTH EFÍMERO) ─────────── */

/**
 * Crea un cliente administrativo (Service Role) usado exclusivamente para consultar y actualizar
 * `tbl_perfiles_usuarios` y registrar eventos en `tbl_bitacora_auditoria`.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente privilegiado de Supabase.
 * @throws {Error} Si faltan `NEXT_PUBLIC_SUPABASE_URL` o `SUPABASE_SERVICE_ROLE_KEY`.
 */
function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceKey) {
    throw new Error('Faltan credenciales de servidor de Supabase en .env.local.');
  }

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Crea un cliente efímero de Supabase con llave pública (`anon`) y sin persistencia de sesión,
 * dedicado únicamente a validar credenciales vía `auth.signInWithPassword(...)` sin contaminar
 * en memoria el cliente `service_role`.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente efímero de autenticación.
 * @throws {Error} Si faltan `NEXT_PUBLIC_SUPABASE_URL` o `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
 */
function crearClienteAuthEfimero() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey) {
    throw new Error('Falta configurar NEXT_PUBLIC_SUPABASE_ANON_KEY en .env.local.');
  }

  return createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Registra un evento de seguridad de acceso en `tbl_bitacora_auditoria` de forma tolerante a fallos.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @param {object} entrada Metadatos del evento (`tipo_accion`, `correo`, `perfil`, `descripcion`, `valor_anterior`, `valor_nuevo`).
 * @returns {Promise<void>}
 */
async function registrarEventoAcceso(supabaseAdmin, entrada) {
  try {
    const perfil = entrada.perfil || null;
    await supabaseAdmin.from('tbl_bitacora_auditoria').insert([
      {
        modulo: 'Accesos SIGE Candy',
        tipo_accion: entrada.tipo_accion,
        id_referencia: String(perfil?.id_usuario || entrada.correo || 'desconocido'),
        nombre_referencia: perfil?.nombre_completo || entrada.correo || 'Acceso no identificado',
        descripcion_cambio: entrada.descripcion,
        valor_anterior: entrada.valor_anterior || 'Sin sesión',
        valor_nuevo: entrada.valor_nuevo || 'Acceso denegado',
        usuario_id: perfil?.id_usuario || null,
        usuario_nombre: perfil?.nombre_completo || entrada.correo || 'Desconocido',
        usuario_correo: perfil?.email || entrada.correo || null,
        usuario_rol: perfil?.rol || 'desconocido',
      },
    ]);
  } catch {
    // No interrumpir la respuesta de login si falla la escritura de auditoría
  }
}

/* ─────────── MANEJADOR HTTP POST ─────────── */

/**
 * Evalúa un intento de inicio de sesión corporativo en servidor:
 * 1) Comprueba bloqueo previo o baja lógica en `tbl_perfiles_usuarios`.
 * 2) Valida credenciales con cliente efímero `anon` (`signInWithPassword`).
 * 3) Incrementa `intentos_fallidos` ante fallos (bloqueando al llegar a 3 con `BLOQUEO_CUENTA`)
 *    o reinicia el contador a `0` al autenticar exitosamente.
 *
 * @param {Request} request Petición HTTP con JSON `{ email, password }`.
 * @returns {Promise<NextResponse>} Estado tipado de autenticación o sesión válida para sincronizar en cliente.
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const emailNorm = String(body?.email || '').trim().toLowerCase();
    const password = String(body?.password || '');

    if (!emailNorm || !password) {
      return NextResponse.json(
        { estado: 'error_simple', intentosRestantes: 2 },
        { status: 400 }
      );
    }

    const supabaseAdmin = getSupabaseAdmin();

    // 1. Consulta previa de estado de la cuenta en `tbl_perfiles_usuarios`
    const { data: perfilPorCorreo } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select(
        'id_usuario, nombre_completo, email, rol, sucursal_asignada, activo, intentos_fallidos, bloqueado, fecha_bloqueo'
      )
      .eq('email', emailNorm)
      .maybeSingle();

    const esPerfilErp = Boolean(
      perfilPorCorreo && ROLES_ERP_PERMITIDOS.has(String(perfilPorCorreo.rol || '').trim())
    );

    if (esPerfilErp && perfilPorCorreo.activo === false) {
      await registrarEventoAcceso(supabaseAdmin, {
        tipo_accion: 'INTENTO_FALLIDO',
        correo: emailNorm,
        perfil: perfilPorCorreo,
        descripcion: `Intento de acceso en cuenta dada de baja (${perfilPorCorreo.nombre_completo || emailNorm})`,
      });
      return NextResponse.json({ estado: 'baja' }, { status: 403 });
    }

    if (esPerfilErp && perfilPorCorreo.bloqueado === true) {
      await registrarEventoAcceso(supabaseAdmin, {
        tipo_accion: 'INTENTO_FALLIDO',
        correo: emailNorm,
        perfil: perfilPorCorreo,
        descripcion: `Intento de acceso rechazado: cuenta bloqueada por seguridad (${perfilPorCorreo.intentos_fallidos || MAX_INTENTOS_FALLIDOS} intentos fallidos)`,
        valor_anterior: 'Bloqueado por seguridad',
        valor_nuevo: 'Acceso bloqueado',
      });
      return NextResponse.json(
        {
          estado: 'bloqueado',
          intentosRestantes: 0,
        },
        { status: 423 }
      );
    }

    // 2. Autenticación real usando cliente efímero `anon` (sin contaminar `supabaseAdmin`)
    const supabaseAuth = crearClienteAuthEfimero();
    const { data: authData, error: authErr } = await supabaseAuth.auth.signInWithPassword({
      email: emailNorm,
      password,
    });

    if (authErr || !authData?.user || !authData?.session) {
      const msg = String(authErr?.message || '').toLowerCase();

      if (msg.includes('email not confirmed')) {
        await registrarEventoAcceso(supabaseAdmin, {
          tipo_accion: 'INTENTO_FALLIDO',
          correo: emailNorm,
          perfil: esPerfilErp ? perfilPorCorreo : null,
          descripcion: `Intento fallido para ${emailNorm}: Cuenta pendiente de activación por correo`,
        });
        return NextResponse.json({ estado: 'pendiente_activacion' }, { status: 403 });
      }

      if (msg.includes('banned')) {
        await registrarEventoAcceso(supabaseAdmin, {
          tipo_accion: 'INTENTO_FALLIDO',
          correo: emailNorm,
          perfil: esPerfilErp ? perfilPorCorreo : null,
          descripcion: `Intento fallido para ${emailNorm}: Cuenta suspendida o dada de baja`,
        });
        return NextResponse.json({ estado: 'baja' }, { status: 403 });
      }

      // Si el perfil ERP activo existe, incrementamos su contador real en servidor
      if (esPerfilErp) {
        const intentosPrevios = Number(perfilPorCorreo.intentos_fallidos || 0);
        const nuevoConteo = intentosPrevios + 1;

        if (nuevoConteo >= MAX_INTENTOS_FALLIDOS) {
          const ahoraIso = new Date().toISOString();
          await supabaseAdmin
            .from('tbl_perfiles_usuarios')
            .update({
              intentos_fallidos: nuevoConteo,
              bloqueado: true,
              fecha_bloqueo: ahoraIso,
            })
            .eq('id_usuario', perfilPorCorreo.id_usuario);

          await registrarEventoAcceso(supabaseAdmin, {
            tipo_accion: 'BLOQUEO_CUENTA',
            correo: emailNorm,
            perfil: perfilPorCorreo,
            descripcion: `Cuenta bloqueada automáticamente por seguridad al alcanzar ${nuevoConteo} intentos fallidos consecutivos (${emailNorm}). Requiere desbloqueo de Dirección / Administrador.`,
            valor_anterior: `Activo (${intentosPrevios} intentos fallidos)`,
            valor_nuevo: `Bloqueado (${nuevoConteo} intentos fallidos)`,
          });

          return NextResponse.json(
            {
              estado: 'bloqueado',
              intentosRestantes: 0,
            },
            { status: 423 }
          );
        }

        await supabaseAdmin
          .from('tbl_perfiles_usuarios')
          .update({ intentos_fallidos: nuevoConteo })
          .eq('id_usuario', perfilPorCorreo.id_usuario);

        const restantes = Math.max(0, MAX_INTENTOS_FALLIDOS - nuevoConteo);
        await registrarEventoAcceso(supabaseAdmin, {
          tipo_accion: 'INTENTO_FALLIDO',
          correo: emailNorm,
          perfil: perfilPorCorreo,
          descripcion: `Credenciales inválidas para ${emailNorm} (Intento ${nuevoConteo} de ${MAX_INTENTOS_FALLIDOS}; ${restantes === 1 ? 'último intento disponible' : `${restantes} intentos restantes`})`,
          valor_anterior: `${intentosPrevios} intentos`,
          valor_nuevo: `${nuevoConteo} intentos`,
        });

        return NextResponse.json(
          {
            estado: restantes === 1 ? 'ultimo_intento' : 'error_simple',
            intentosRestantes: restantes,
          },
          { status: 401 }
        );
      }

      // Correo inexistente o ajeno a SIGE Candy: no revelar si el correo existe (error genérico Intento 1)
      await registrarEventoAcceso(supabaseAdmin, {
        tipo_accion: 'INTENTO_FALLIDO',
        correo: emailNorm,
        perfil: null,
        descripcion: `Intento fallido para ${emailNorm}: Credenciales inválidas o cuenta no registrada`,
      });

      return NextResponse.json(
        {
          estado: 'error_simple',
          intentosRestantes: 2,
        },
        { status: 401 }
      );
    }

    // 3. Revalidación estricta por `id_usuario` tras autenticación exitosa (`RN_S01`)
    const { data: perfilAuth, error: perfilErr } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select(
        'id_usuario, nombre_completo, email, rol, sucursal_asignada, activo, intentos_fallidos, bloqueado'
      )
      .eq('id_usuario', authData.user.id)
      .maybeSingle();

    if (perfilErr || !perfilAuth || !ROLES_ERP_PERMITIDOS.has(String(perfilAuth.rol || '').trim())) {
      await registrarEventoAcceso(supabaseAdmin, {
        tipo_accion: 'INTENTO_FALLIDO',
        correo: emailNorm,
        perfil: null,
        descripcion: `Intento fallido para ${emailNorm}: Cuenta sin permisos de colaborador de SIGE Candy`,
      });
      return NextResponse.json({ estado: 'sin_permisos' }, { status: 403 });
    }

    if (perfilAuth.activo === false) {
      await registrarEventoAcceso(supabaseAdmin, {
        tipo_accion: 'INTENTO_FALLIDO',
        correo: emailNorm,
        perfil: perfilAuth,
        descripcion: `Intento de acceso en cuenta dada de baja (${perfilAuth.nombre_completo || emailNorm})`,
      });
      return NextResponse.json({ estado: 'baja' }, { status: 403 });
    }

    if (perfilAuth.bloqueado === true) {
      await registrarEventoAcceso(supabaseAdmin, {
        tipo_accion: 'INTENTO_FALLIDO',
        correo: emailNorm,
        perfil: perfilAuth,
        descripcion: `Intento de acceso rechazado: cuenta bloqueada por seguridad (${perfilAuth.email || emailNorm})`,
        valor_anterior: 'Bloqueado por seguridad',
        valor_nuevo: 'Acceso bloqueado',
      });
      return NextResponse.json(
        {
          estado: 'bloqueado',
          intentosRestantes: 0,
        },
        { status: 423 }
      );
    }

    // 4. Éxito: restablecer contador a 0 si existían intentos previos acumulados
    if (Number(perfilAuth.intentos_fallidos || 0) > 0) {
      await supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .update({
          intentos_fallidos: 0,
          bloqueado: false,
          fecha_bloqueo: null,
        })
        .eq('id_usuario', perfilAuth.id_usuario);
    }

    return NextResponse.json({
      ok: true,
      session: {
        access_token: authData.session.access_token,
        refresh_token: authData.session.refresh_token,
      },
      perfil: {
        id_usuario: perfilAuth.id_usuario,
        rol: perfilAuth.rol,
        nombre: perfilAuth.nombre_completo || authData.user.email,
        correo: perfilAuth.email || authData.user.email,
        sucursal_asignada: perfilAuth.sucursal_asignada || null,
      },
    });
  } catch (err) {
    console.error('[SIGE Intento Login POST] Error inesperado:', err);
    return NextResponse.json(
      {
        estado: 'error_servidor',
        mensaje: 'No se pudo validar tu inicio de sesión en este momento. Inténtalo de nuevo.',
      },
      { status: 500 }
    );
  }
}
