/**
 * @module src/app/api/admin/clientes/route
 * @description API Route administrativa de **SIGE Candy** para la gestión integral de la
 * Cartera de Clientes del E-Commerce (`src/app/(erp)/clientes-admin/page.jsx`).
 *
 * Seguridad y RBAC (`RN_S01`):
 * - Solo permite acceso a personal interno activo en `tbl_perfiles_usuarios` con rol
 *   `'admin'` o `'asesor_crm'` (verificado vía token JWT `Bearer`).
 * - Las operaciones críticas (`guardar_config_plus` y `cambiar_estatus`) están restringidas
 *   exclusivamente al rol `'admin'`.
 * - Usa `SUPABASE_SERVICE_ROLE_KEY` únicamente en servidor.
 *
 * Tablas involucradas:
 * - Lectura/escritura: `tbl_clientes`, `tbl_movimientos_saldo`, `tbl_config_clientes`, `tbl_bitacora_auditoria`.
 * - Lectura cruzada: `tbl_pedidos`, `tbl_listas_cliente`, `tbl_lista_items`, `tbl_facturas_clientes`,
 *   `tbl_sucursales_pickup`, `tbl_perfiles_usuarios` y Supabase Auth (`auth.admin`).
 *
 * Reglas de negocio aplicadas:
 * - Cumplimiento `RN_03_02` / `RN_S02` (nombre, teléfono válido y correo verificado).
 * - Política cero efectivo (`RN_03_03` / `RN_06_02`): abonos y cargos auditables de Saldo a Favor sin saldos negativos.
 * - Protección de cuentas duales: jamás banea en Auth un UUID que también exista en `tbl_perfiles_usuarios`.
 */
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

/** Roles internos de SIGE Candy autorizados para consultar y operar la cartera de clientes. */
const ROLES_PERMITIDOS = ['admin', 'asesor_crm'];

/** Clasificaciones comerciales admitidas para `tbl_clientes.tipo_cliente`. */
const TIPOS_CLIENTE_VALIDOS = ['menudeo', 'mayorista'];

/* ============================================================================
 * 1. CLIENTES SUPABASE, SEGURIDAD RBAC Y BITÁCORA
 * ========================================================================== */

/**
 * Instancia el cliente privilegiado de Supabase (Service Role) para operaciones de servidor sin persistencia de sesión.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente administrativo de Supabase.
 * @throws {Error} Si faltan `NEXT_PUBLIC_SUPABASE_URL` o `SUPABASE_SERVICE_ROLE_KEY` en variables de entorno.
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
 * Instancia un cliente anónimo de Supabase en servidor, usado específicamente para invocar
 * `auth.resend(...)` (acción soportada en el cliente público de Auth).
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
 * Determina el origen HTTP (`https://...`) de la petición para construir enlaces de redirección de correo.
 *
 * @param {Request} request - Petición entrante de Next.js.
 * @returns {string} Origen resuelto desde encabezados, URL o `NEXT_PUBLIC_SITE_URL`.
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
 * Verifica que el solicitante sea un colaborador activo de SIGE Candy con rol `'admin'` o `'asesor_crm'`.
 * Cumple `RN_S01`: nunca asigna `'admin'` por defecto cuando el usuario no existe en `tbl_perfiles_usuarios`.
 * En desarrollo local (o con `ALLOW_DEMO_ADMIN=true`) admite el encabezado de respaldo demo.
 *
 * @param {Request} request - Petición HTTP con encabezado `Authorization: Bearer <jwt>`.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @returns {Promise<{ user?: Object|null, perfil?: Object, error?: string, status?: number }>} Identidad validada o error HTTP.
 */
async function verificarAccesoClientes(request, supabaseAdmin) {
  const authHeader = request.headers.get('authorization');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace('Bearer ', '').trim();
    const {
      data: { user },
      error: authError,
    } = await supabaseAdmin.auth.getUser(token);

    if (authError || !user) {
      return {
        error: 'Sesión inválida o expirada. Vuelve a iniciar sesión en SIGE Candy.',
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
        error: 'Acceso denegado: tu cuenta no pertenece al personal de SIGE Candy.',
        status: 403,
      };
    }

    if (perfil.activo === false) {
      return {
        error: 'Tu cuenta corporativa se encuentra dada de baja.',
        status: 403,
      };
    }

    const rolNorm = String(perfil.rol || '').trim();
    if (!ROLES_PERMITIDOS.includes(rolNorm)) {
      return {
        error: 'Acceso denegado: se requiere rol de Dirección / Administrador o Ejecutivo CRM.',
        status: 403,
      };
    }

    return { user, perfil };
  }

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
    error: 'Sesión no autenticada. Inicia sesión en SIGE Candy.',
    status: 401,
  };
}

/**
 * Registra un evento administrativo del módulo Cartera de Clientes en `tbl_bitacora_auditoria`
 * sin interrumpir la operación principal si la bitácora llegara a fallar.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @param {Object} operador - Perfil del colaborador autenticado que ejecuta el cambio.
 * @param {Object} datos - Detalle de la acción auditada (`tipo_accion`, `id_referencia`, `nombre_referencia`, `descripcion_cambio`, etc.).
 * @returns {Promise<void>}
 */
async function registrarAuditoria(supabaseAdmin, operador, datos) {
  try {
    await supabaseAdmin.from('tbl_bitacora_auditoria').insert([
      {
        modulo: 'Cartera de Clientes',
        tipo_accion: datos.tipo_accion,
        id_referencia: datos.id_referencia ? String(datos.id_referencia) : null,
        nombre_referencia: datos.nombre_referencia || 'Cliente Tienda Web',
        descripcion_cambio: datos.descripcion_cambio,
        valor_anterior: datos.valor_anterior || null,
        valor_nuevo: datos.valor_nuevo || null,
        usuario_id: operador.id_usuario || null,
        usuario_nombre: operador.nombre_completo || 'Operador SIGE Candy',
        usuario_correo: operador.email || null,
        usuario_rol: operador.rol || 'admin',
      },
    ]);
  } catch {
    // No interrumpir flujo principal si falla la bitácora
  }
}

/* ============================================================================
 * 2. HANDLER GET — CARTERA COMPLETA Y MÉTRICAS POR CLIENTE
 * ========================================================================== */

/**
 * Consulta la cartera completa de clientes del E-Commerce (`tbl_clientes`) y la enriquece en
 * paralelo con estado de verificación en Auth, pedidos históricos (cruzados por UUID y correo sin
 * duplicar), movimientos de Saldo a Favor, listas/favoritos, facturas CFDI 4.0, configuración
 * vigente de Candy Plus y sucursales autorizadas de recolección.
 *
 * @param {Request} request - Petición HTTP autenticada (`admin` o `asesor_crm`).
 * @returns {Promise<NextResponse>} JSON con `{ clientes, config_plus, sucursales, operador_rol }` o error HTTP.
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const check = await verificarAccesoClientes(request, supabaseAdmin);
    if (check.error) {
      return NextResponse.json({ error: check.error }, { status: check.status });
    }

    const [
      clientesRes,
      pedidosRes,
      movimientosRes,
      listasRes,
      facturasRes,
      configPlusRes,
      sucursalesRes,
      perfilesInternosRes,
      authUsersRes,
    ] = await Promise.all([
      supabaseAdmin
        .from('tbl_clientes')
        .select('*')
        .order('fecha_registro', { ascending: false }),
      supabaseAdmin
        .from('tbl_pedidos')
        .select(
          'id_pedido, folio, id_cliente, cliente_correo, total, estado_pago, estado_pedido, tipo_entrega, sucursal_recoleccion, metodo_pago, fecha_pedido'
        )
        .order('id_pedido', { ascending: false }),
      supabaseAdmin
        .from('tbl_movimientos_saldo')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(400),
      supabaseAdmin
        .from('tbl_listas_cliente')
        .select('id_lista, id_cliente, nombre, es_favoritos, tbl_lista_items(id_item)'),
      supabaseAdmin
        .from('tbl_facturas_clientes')
        .select('id_factura, id_cliente, folio_fiscal, folio_pedido, total, fecha_emision')
        .order('fecha_emision', { ascending: false }),
      supabaseAdmin
        .from('tbl_config_clientes')
        .select('*')
        .eq('id', 1)
        .maybeSingle(),
      supabaseAdmin
        .from('tbl_sucursales_pickup')
        .select('id_sucursal, nombre_sucursal, zona, activa')
        .eq('activa', true)
        .order('nombre_sucursal', { ascending: true }),
      supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .select('id_usuario, rol, activo'),
      supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    ]);

    if (clientesRes.error) {
      return NextResponse.json({ error: clientesRes.error.message }, { status: 400 });
    }

    const mapaAuth = new Map();
    for (const au of authUsersRes.data?.users || []) {
      mapaAuth.set(au.id, au);
    }

    const setPersonalInterno = new Set(
      (perfilesInternosRes.data || []).map(p => p.id_usuario)
    );

    const pedidosPorId = new Map();
    const pedidosPorCorreo = new Map();
    for (const ped of pedidosRes.data || []) {
      if (ped.id_cliente) {
        const arr = pedidosPorId.get(ped.id_cliente) || [];
        arr.push(ped);
        pedidosPorId.set(ped.id_cliente, arr);
      } else if (ped.cliente_correo) {
        const keyCorreo = String(ped.cliente_correo).trim().toLowerCase();
        const arr = pedidosPorCorreo.get(keyCorreo) || [];
        arr.push(ped);
        pedidosPorCorreo.set(keyCorreo, arr);
      }
    }

    const movimientosPorCliente = new Map();
    for (const mov of movimientosRes.data || []) {
      const arr = movimientosPorCliente.get(mov.id_cliente) || [];
      arr.push(mov);
      movimientosPorCliente.set(mov.id_cliente, arr);
    }

    const listasPorCliente = new Map();
    for (const lst of listasRes.data || []) {
      const arr = listasPorCliente.get(lst.id_cliente) || [];
      arr.push(lst);
      listasPorCliente.set(lst.id_cliente, arr);
    }

    const facturasPorCliente = new Map();
    for (const fac of facturasRes.data || []) {
      const arr = facturasPorCliente.get(fac.id_cliente) || [];
      arr.push(fac);
      facturasPorCliente.set(fac.id_cliente, arr);
    }

    const configPlus = configPlusRes.data || {
      id: 1,
      plus_min_pedidos: 10,
      plus_min_monto: 5000,
      plus_envio_gratis: true,
      plus_envio_gratis_minimo: 400,
      plus_descuento_pct: 0,
    };

    const clientesEnriquecidos = (clientesRes.data || []).map(c => {
      const authUser = mapaAuth.get(c.id_cliente);
      const correoNorm = String(c.correo || authUser?.email || '').trim().toLowerCase();
      const emailConfirmado = Boolean(authUser?.email_confirmed_at);
      const tieneTelefono = Boolean(String(c.telefono || '').replace(/\D/g, '').length >= 10);

      // Cruzar pedidos por UUID y respaldar por correo sin duplicar id_pedido
      const pedsId = pedidosPorId.get(c.id_cliente) || [];
      const pedsCorreo = pedidosPorCorreo.get(correoNorm) || [];
      const idsVistos = new Set(pedsId.map(p => p.id_pedido));
      const todosPedidos = [
        ...pedsId,
        ...pedsCorreo.filter(p => !idsVistos.has(p.id_pedido)),
      ];

      const pedidosValidos = todosPedidos.filter(
        p => !['cancelado', 'rechazado'].includes(String(p.estado_pedido || '').toLowerCase())
      );
      const montoAcumulado = pedidosValidos.reduce(
        (acc, p) => acc + Number(p.total || 0),
        0
      );

      const listasCli = listasPorCliente.get(c.id_cliente) || [];
      const listaFav = listasCli.find(l => l.es_favoritos);
      const totalFavoritos = Array.isArray(listaFav?.tbl_lista_items)
        ? listaFav.tbl_lista_items.length
        : 0;
      const totalItemsListas = listasCli.reduce(
        (acc, l) => acc + (Array.isArray(l.tbl_lista_items) ? l.tbl_lista_items.length : 0),
        0
      );

      const facturasCli = facturasPorCliente.get(c.id_cliente) || [];
      const movimientosCli = movimientosPorCliente.get(c.id_cliente) || [];

      const fiscalCompleto = Boolean(
        c.rfc?.trim() &&
          c.razon_social?.trim() &&
          c.regimen_fiscal?.trim() &&
          c.cp_fiscal?.trim()
      );
      const direccionCompleta = Boolean(
        c.direccion_calle?.trim() &&
          c.direccion_colonia?.trim() &&
          c.direccion_cp?.trim()
      );

      // RN_03_02 / RN_S02: Nombre, teléfono válido y correo verificado
      const cumpleRn02 = Boolean(
        c.nombre_completo?.trim() &&
          correoNorm &&
          tieneTelefono &&
          emailConfirmado
      );

      return {
        ...c,
        correo: authUser?.email || c.correo,
        activo: c.activo !== false,
        saldo_a_favor: Number(c.saldo_a_favor || 0),
        tipo_cliente: c.tipo_cliente === 'mayorista' ? 'mayorista' : 'menudeo',
        email_confirmado: emailConfirmado,
        tiene_telefono: tieneTelefono,
        cumple_rn02: cumpleRn02,
        fiscal_completo: fiscalCompleto,
        direccion_completa: direccionCompleta,
        ultimo_acceso: authUser?.last_sign_in_at || null,
        es_personal_interno: setPersonalInterno.has(c.id_cliente),
        estadisticas: {
          total_pedidos: todosPedidos.length,
          pedidos_validos: pedidosValidos.length,
          monto_acumulado: Number(montoAcumulado.toFixed(2)),
          ultima_compra: todosPedidos[0]?.fecha_pedido || null,
          total_listas: listasCli.length,
          total_favoritos: totalFavoritos,
          total_items_guardados: totalItemsListas,
          total_facturas: facturasCli.length,
        },
        pedidos_recientes: todosPedidos.slice(0, 10),
        movimientos_saldo: movimientosCli.slice(0, 15),
        facturas_recientes: facturasCli.slice(0, 8),
      };
    });

    return NextResponse.json({
      clientes: clientesEnriquecidos,
      config_plus: configPlus,
      sucursales: sucursalesRes.data || [],
      operador_rol: check.perfil.rol,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al consultar la cartera de clientes.' },
      { status: 500 }
    );
  }
}

/* ============================================================================
 * 3. HANDLER PATCH — EXPEDIENTE, SALDO A FAVOR, ESTATUS Y CANDY PLUS
 * ========================================================================== */

/**
 * Ejecuta acciones administrativas sobre clientes o sobre la configuración global de Candy Plus
 * según `body.accion`:
 * - `guardar_config_plus` (solo `admin`): actualiza metas y beneficios globales en `tbl_config_clientes`.
 * - `reenviar_verificacion`: reenvía correo de confirmación de alta (`RN_S02`).
 * - `ajustar_saldo`: registra abono o cargo en `tbl_movimientos_saldo` y actualiza `saldo_a_favor`
 *   bajo política cero efectivo (`RN_03_03` / `RN_06_02`), rechazando saldos negativos.
 * - `cambiar_estatus` (solo `admin`): suspende o reactiva la cuenta web protegiendo a personal interno
 *   para no aplicar `ban_duration` a usuarios presentes en `tbl_perfiles_usuarios`.
 * - `editar_expediente`: actualiza datos comerciales, logísticos, fiscales CFDI 4.0, notas internas y membresía Plus.
 *
 * Todas las operaciones quedan trazadas en `tbl_bitacora_auditoria`.
 *
 * @param {Request} request - Petición HTTP autenticada con payload JSON.
 * @returns {Promise<NextResponse>} JSON con mensaje de confirmación y datos actualizados o error HTTP.
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const check = await verificarAccesoClientes(request, supabaseAdmin);
    if (check.error) {
      return NextResponse.json({ error: check.error }, { status: check.status });
    }

    const body = await request.json();
    const { accion } = body;

    // 1. Configuración global de metas Candy Plus (solo admin)
    if (accion === 'guardar_config_plus') {
      if (check.perfil.rol !== 'admin') {
        return NextResponse.json(
          { error: 'Solo Dirección / Administrador puede modificar las metas globales de Candy Plus.' },
          { status: 403 }
        );
      }

      const minPedidos = Math.max(1, Math.round(Number(body.plus_min_pedidos || 10)));
      const minMonto = Math.max(0, Number(body.plus_min_monto || 5000));
      const envioGratis = Boolean(body.plus_envio_gratis);
      const envioGratisMinimo = Math.max(0, Number(body.plus_envio_gratis_minimo || 0));
      const descuentoPct = Math.min(50, Math.max(0, Number(body.plus_descuento_pct || 0)));

      const { data: cfgActual } = await supabaseAdmin
        .from('tbl_config_clientes')
        .select('*')
        .eq('id', 1)
        .maybeSingle();

      const payloadCfg = {
        id: 1,
        plus_min_pedidos: minPedidos,
        plus_min_monto: minMonto,
        plus_envio_gratis: envioGratis,
        plus_envio_gratis_minimo: envioGratisMinimo,
        plus_descuento_pct: descuentoPct,
        updated_at: new Date().toISOString(),
        updated_by: check.perfil.nombre_completo || check.perfil.email || 'admin',
      };

      const { data: cfgNueva, error: cfgErr } = await supabaseAdmin
        .from('tbl_config_clientes')
        .upsert(payloadCfg, { onConflict: 'id' })
        .select('*')
        .single();

      if (cfgErr) {
        return NextResponse.json({ error: cfgErr.message }, { status: 400 });
      }

      await registrarAuditoria(supabaseAdmin, check.perfil, {
        tipo_accion: 'CONFIG_CANDY_PLUS',
        id_referencia: 'config_plus_1',
        nombre_referencia: 'Parámetros Candy Plus',
        descripcion_cambio: `Actualizó metas Candy Plus: ${minPedidos} pedidos / $${minMonto.toFixed(2)} MXN · Descuento ${descuentoPct}%`,
        valor_anterior: cfgActual
          ? `${cfgActual.plus_min_pedidos} ped / $${cfgActual.plus_min_monto}`
          : null,
        valor_nuevo: `${minPedidos} ped / $${minMonto}`,
      });

      return NextResponse.json({
        mensaje: 'Parámetros de Candy Plus actualizados correctamente.',
        config_plus: cfgNueva,
      });
    }

    const { id_cliente } = body;
    if (!id_cliente) {
      return NextResponse.json(
        { error: 'El identificador id_cliente es obligatorio.' },
        { status: 400 }
      );
    }

    const { data: clienteActual, error: errCli } = await supabaseAdmin
      .from('tbl_clientes')
      .select('*')
      .eq('id_cliente', id_cliente)
      .single();

    if (errCli || !clienteActual) {
      return NextResponse.json(
        { error: 'No se encontró el expediente del cliente solicitado.' },
        { status: 404 }
      );
    }

    // 2. Reenviar correo de verificación (RN_S02)
    if (accion === 'reenviar_verificacion') {
      const supabaseAnon = getSupabaseAnon();
      const origen = obtenerOrigen(request);
      const { error: resendErr } = await supabaseAnon.auth.resend({
        type: 'signup',
        email: clienteActual.correo,
        options: {
          emailRedirectTo: `${origen}/mi-cuenta`,
        },
      });

      if (resendErr) {
        const txt = String(resendErr.message || '').toLowerCase();
        const msg =
          txt.includes('rate limit') || txt.includes('security purposes')
            ? 'Por seguridad espera 60 segundos antes de reenviar otro correo a este cliente.'
            : resendErr.message;
        return NextResponse.json({ error: msg }, { status: 400 });
      }

      await registrarAuditoria(supabaseAdmin, check.perfil, {
        tipo_accion: 'REENVIO_VERIFICACION_CLIENTE',
        id_referencia: id_cliente,
        nombre_referencia: clienteActual.nombre_completo,
        descripcion_cambio: `Reenvió enlace de confirmación de correo web a ${clienteActual.correo}`,
      });

      return NextResponse.json({
        mensaje: `Enlace de confirmación reenviado a ${clienteActual.correo}.`,
      });
    }

    // 3. Ajuste de Saldo a Favor — Política Cero Efectivo (RN_03_04 / RN_06_02)
    if (accion === 'ajustar_saldo') {
      const tipo = body.tipo === 'cargo' ? 'cargo' : 'abono';
      const monto = Number(body.monto || 0);
      const motivo = String(body.motivo || '').trim();
      const descripcion = String(body.descripcion || '').trim() || null;
      const folioPedido = String(body.folio_pedido || '').trim() || null;

      if (!Number.isFinite(monto) || monto <= 0) {
        return NextResponse.json(
          { error: 'Ingresa un monto válido mayor a $0.00 MXN.' },
          { status: 400 }
        );
      }

      if (!motivo) {
        return NextResponse.json(
          { error: 'Selecciona o especifica el motivo del movimiento de saldo.' },
          { status: 400 }
        );
      }

      const saldoAnterior = Number(clienteActual.saldo_a_favor || 0);
      const saldoNuevo =
        tipo === 'abono'
          ? Number((saldoAnterior + monto).toFixed(2))
          : Number((saldoAnterior - monto).toFixed(2));

      if (saldoNuevo < 0) {
        return NextResponse.json(
          {
            error: `El cargo ($${monto.toFixed(2)}) excede el saldo disponible del cliente ($${saldoAnterior.toFixed(2)}).`,
          },
          { status: 400 }
        );
      }

      const operadorEtiqueta = `${check.perfil.nombre_completo || 'SIGE Candy'} (${check.perfil.rol})`;

      const { error: movErr } = await supabaseAdmin
        .from('tbl_movimientos_saldo')
        .insert([
          {
            id_cliente,
            tipo,
            motivo,
            descripcion,
            monto: Number(monto.toFixed(2)),
            saldo_anterior: saldoAnterior,
            saldo_nuevo: saldoNuevo,
            folio_pedido: folioPedido,
            registrado_por: operadorEtiqueta,
          },
        ]);

      if (movErr) {
        return NextResponse.json({ error: movErr.message }, { status: 400 });
      }

      const { error: updSaldoErr } = await supabaseAdmin
        .from('tbl_clientes')
        .update({ saldo_a_favor: saldoNuevo })
        .eq('id_cliente', id_cliente);

      if (updSaldoErr) {
        return NextResponse.json({ error: updSaldoErr.message }, { status: 400 });
      }

      await registrarAuditoria(supabaseAdmin, check.perfil, {
        tipo_accion: tipo === 'abono' ? 'ABONO_SALDO_FAVOR' : 'CARGO_SALDO_FAVOR',
        id_referencia: id_cliente,
        nombre_referencia: clienteActual.nombre_completo,
        descripcion_cambio: `${tipo === 'abono' ? 'Abonó' : 'Descontó'} $${monto.toFixed(2)} MXN en Saldo a Favor · Motivo: ${motivo}${folioPedido ? ` (${folioPedido})` : ''}`,
        valor_anterior: `$${saldoAnterior.toFixed(2)} MXN`,
        valor_nuevo: `$${saldoNuevo.toFixed(2)} MXN`,
      });

      return NextResponse.json({
        mensaje:
          tipo === 'abono'
            ? `Se abonaron $${monto.toFixed(2)} MXN al saldo a favor de ${clienteActual.nombre_completo}.`
            : `Se aplicó un cargo de $${monto.toFixed(2)} MXN al saldo de ${clienteActual.nombre_completo}.`,
        saldo_nuevo: saldoNuevo,
      });
    }

    // 4. Suspensión / Reactivación de cuenta de cliente web (solo admin)
    if (accion === 'cambiar_estatus') {
      if (check.perfil.rol !== 'admin') {
        return NextResponse.json(
          { error: 'Solo Dirección / Administrador puede suspender o reactivar cuentas de clientes.' },
          { status: 403 }
        );
      }

      const nuevoActivo = Boolean(body.activo);
      const motivoBaja = nuevoActivo
        ? null
        : String(body.motivo_baja || '').trim() || 'Cuenta suspendida desde SIGE Candy';

      // Verificar si este UUID también pertenece a personal interno de SIGE Candy para no bloquear su acceso corporativo
      const { data: perfilInterno } = await supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .select('id_usuario')
        .eq('id_usuario', id_cliente)
        .maybeSingle();

      if (!perfilInterno) {
        await supabaseAdmin.auth.admin.updateUserById(id_cliente, {
          ban_duration: nuevoActivo ? 'none' : '876000h',
        });
      }

      const { error: estErr } = await supabaseAdmin
        .from('tbl_clientes')
        .update({
          activo: nuevoActivo,
          fecha_baja: nuevoActivo ? null : new Date().toISOString(),
          motivo_baja: motivoBaja,
        })
        .eq('id_cliente', id_cliente);

      if (estErr) {
        return NextResponse.json({ error: estErr.message }, { status: 400 });
      }

      await registrarAuditoria(supabaseAdmin, check.perfil, {
        tipo_accion: nuevoActivo ? 'REACTIVACION_CLIENTE' : 'BAJA_CLIENTE',
        id_referencia: id_cliente,
        nombre_referencia: clienteActual.nombre_completo,
        descripcion_cambio: nuevoActivo
          ? `Reactivó la cuenta de tienda en línea de ${clienteActual.nombre_completo}`
          : `Suspendió la cuenta de tienda en línea de ${clienteActual.nombre_completo}. Motivo: ${motivoBaja}`,
        valor_anterior: clienteActual.activo ? 'Activo' : 'Suspendido',
        valor_nuevo: nuevoActivo ? 'Activo' : 'Suspendido',
      });

      return NextResponse.json({
        mensaje: nuevoActivo
          ? `La cuenta de ${clienteActual.nombre_completo} fue reactivada.`
          : `La cuenta de ${clienteActual.nombre_completo} fue suspendida en la tienda en línea.`,
      });
    }

    // 5. Editar expediente comercial, logístico, fiscal CFDI 4.0 y membresía Candy Plus
    if (accion === 'editar_expediente') {
      const nombreLimpio = String(body.nombre_completo || '').trim();
      if (!nombreLimpio) {
        return NextResponse.json(
          { error: 'El nombre completo del cliente es obligatorio.' },
          { status: 400 }
        );
      }

      const tipoCliente = TIPOS_CLIENTE_VALIDOS.includes(body.tipo_cliente)
        ? body.tipo_cliente
        : clienteActual.tipo_cliente || 'menudeo';

      const telLimpio = String(body.telefono || '').replace(/\D/g, '').slice(0, 15);
      const rfcLimpio = body.rfc ? String(body.rfc).trim().toUpperCase() : null;
      const esMiembroPlus = Boolean(body.es_miembro_plus);
      const plusManual =
        esMiembroPlus !== Boolean(clienteActual.es_miembro_plus)
          ? esMiembroPlus
          : Boolean(body.plus_manual ?? clienteActual.plus_manual);

      const camposActualizar = {
        nombre_completo: nombreLimpio,
        telefono: telLimpio || null,
        tipo_cliente: tipoCliente,
        nombre_negocio: String(body.nombre_negocio || '').trim() || null,
        acepta_promos_wa: Boolean(body.acepta_promos_wa),
        es_miembro_plus: esMiembroPlus,
        plus_manual: plusManual,
        sucursal_preferida: String(body.sucursal_preferida || '').trim() || null,
        direccion_calle: String(body.direccion_calle || '').trim() || null,
        direccion_colonia: String(body.direccion_colonia || '').trim() || null,
        direccion_cp: String(body.direccion_cp || '').replace(/\D/g, '').slice(0, 5) || null,
        direccion_referencias: String(body.direccion_referencias || '').trim() || null,
        rfc: rfcLimpio,
        razon_social: String(body.razon_social || '').trim().toUpperCase() || null,
        regimen_fiscal: String(body.regimen_fiscal || '').trim() || null,
        uso_cfdi: String(body.uso_cfdi || 'G03').trim() || 'G03',
        cp_fiscal: String(body.cp_fiscal || '').replace(/\D/g, '').slice(0, 5) || null,
        correo_facturacion: String(body.correo_facturacion || '').trim().toLowerCase() || null,
        notas_erp: String(body.notas_erp || '').trim() || null,
      };

      const { error: updErr } = await supabaseAdmin
        .from('tbl_clientes')
        .update(camposActualizar)
        .eq('id_cliente', id_cliente);

      if (updErr) {
        return NextResponse.json({ error: updErr.message }, { status: 400 });
      }

      await registrarAuditoria(supabaseAdmin, check.perfil, {
        tipo_accion: 'EDICION_EXPEDIENTE_CLIENTE',
        id_referencia: id_cliente,
        nombre_referencia: nombreLimpio,
        descripcion_cambio: `Actualizó expediente de cliente (${tipoCliente.toUpperCase()}${esMiembroPlus ? ' · Candy Plus' : ''})`,
        valor_anterior: `${clienteActual.tipo_cliente || 'menudeo'} | Plus: ${clienteActual.es_miembro_plus ? 'Sí' : 'No'}`,
        valor_nuevo: `${tipoCliente} | Plus: ${esMiembroPlus ? 'Sí' : 'No'}`,
      });

      return NextResponse.json({
        mensaje: `Expediente de ${nombreLimpio} actualizado correctamente.`,
      });
    }

    return NextResponse.json(
      { error: 'Acción no reconocida en Cartera de Clientes.' },
      { status: 400 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al procesar el cambio en Cartera de Clientes.' },
      { status: 500 }
    );
  }
}
