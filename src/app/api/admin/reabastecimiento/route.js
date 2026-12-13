/**
 * @module src/app/api/admin/reabastecimiento/route
 * @description API Route interna de SIGE Candy (`POST /api/admin/reabastecimiento`) que genera
 * avisos persistidos en `tbl_mensajes_cliente` cuando un producto agotado vuelve a tener
 * existencia web (`stockAnterior <= 0 && stockNuevo > 0`).
 *
 * Alcance y garantías de rendimiento / seguridad:
 * - Autentica el token `Bearer` de Supabase Auth y valida pertenencia activa en
 *   `tbl_perfiles_usuarios` (`RN_S01`, solo personal interno SIGE Candy).
 * - En entorno no productivo (`NODE_ENV !== 'production'` o `ALLOW_DEMO_ADMIN=true`), admite
 *   el respaldo `x-erp-demo-admin` alineado con `/api/admin/clientes` y `/api/admin/usuarios`
 *   (validado contra `tbl_perfiles_usuarios` o la cuenta demo permitida), evitando falsos `403`
 *   cuando en pruebas locales conviven en el mismo `localhost` una pestaña de tienda pública
 *   (`tbl_clientes`) y otra de SIGE Candy.
 * - Busca en **una sola consulta relacional** (`tbl_lista_items` + `tbl_listas_cliente`) usando
 *   Service Role (sin bloqueo por RLS) a los clientes que tienen el producto guardado en
 *   Favoritos o en alguna lista personalizada.
 * - Anti-spam: descarta clientes que ya tengan un aviso no leído o reciente (< 24h) para el
 *   mismo `(id_cliente, id_producto)` antes de insertar en **un único lote (`batch`)** sin bucles N+1.
 * - Tolerancia a fallos: cualquier error se registra de forma controlada sin bloquear ni revertir
 *   el guardado de inventario en `catalogo-admin` o `almacen-peps`.
 *
 * Tablas de Supabase involucradas:
 * - Lectura: `tbl_perfiles_usuarios`, `tbl_productos`, `tbl_lista_items`, `tbl_listas_cliente`, `tbl_mensajes_cliente`.
 * - Escritura: `tbl_mensajes_cliente`.
 */
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Roles internos autorizados en SIGE Candy (`RN_S01`). */
const ROLES_SIGE_VALIDOS = new Set([
  'admin',
  'almacen_2norte',
  'asesor_crm',
  'cajero_sucursal',
]);

/** Ventana mínima en horas para evitar avisos repetidos del mismo producto al mismo cliente. */
const HORAS_ANTI_SPAM = 24;

/** Correo de cuenta demostrativa permitido solo en entornos no productivos. */
const CORREO_DEMO_ADMIN = 'admin@dulceriascandy.com';

/**
 * Instancia el cliente Service Role de Supabase para operar consultas administrativas sin sesión persistente.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente privilegiado de Supabase.
 * @throws {Error} Si faltan `NEXT_PUBLIC_SUPABASE_URL` o `SUPABASE_SERVICE_ROLE_KEY`.
 */
function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceKey) {
    throw new Error('Faltan credenciales de Supabase en .env.local.');
  }

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Intenta autenticar el respaldo local/demo `x-erp-demo-admin` exclusivamente fuera de producción
 * (o con `ALLOW_DEMO_ADMIN=true`), validando que corresponda a la cuenta demo o a un colaborador
 * activo registrado en `tbl_perfiles_usuarios` con rol válido de SIGE Candy.
 *
 * Por qué existe: en pruebas locales bajo el mismo origen (`localhost:3000`), iniciar sesión
 * como cliente en la tienda pública sobreescribe la sesión única de Supabase Auth en `localStorage`,
 * provocando que `getSession()` en la pestaña de SIGE Candy devuelva el JWT del cliente web.
 *
 * @param {Request} request - Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @returns {Promise<{ ok: boolean, operador?: string }>} Resultado de validación del respaldo local.
 */
async function validarRespaldoLocalSige(request, supabaseAdmin) {
  const permitirDemo =
    process.env.NODE_ENV !== 'production' ||
    process.env.ALLOW_DEMO_ADMIN === 'true';

  if (!permitirDemo) return { ok: false };

  const demoEmail = String(request.headers.get('x-erp-demo-admin') || '')
    .trim()
    .toLowerCase();
  if (!demoEmail) return { ok: false };

  if (demoEmail === CORREO_DEMO_ADMIN) {
    return { ok: true, operador: demoEmail };
  }

  const { data: perfilCorreo } = await supabaseAdmin
    .from('tbl_perfiles_usuarios')
    .select('id_usuario, email, rol, activo')
    .eq('email', demoEmail)
    .maybeSingle();

  if (
    perfilCorreo &&
    perfilCorreo.activo !== false &&
    ROLES_SIGE_VALIDOS.has(perfilCorreo.rol)
  ) {
    return { ok: true, operador: perfilCorreo.email };
  }

  return { ok: false };
}

/**
 * Verifica que la petición provenga de un colaborador activo de SIGE Candy (`tbl_perfiles_usuarios`).
 * Prioriza el token `Authorization: Bearer <token>` y, si en desarrollo falta o corresponde
 * a una sesión de cliente web por colisión de origen en `localhost`, recurre al respaldo validado
 * `x-erp-demo-admin`.
 *
 * @param {Request} request - Petición HTTP con encabezado `Authorization: Bearer <token>`.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @returns {Promise<{ ok: boolean, status?: number, error?: string, operador?: string }>} Resultado RBAC.
 */
async function validarPersonalSige(request, supabaseAdmin) {
  const authHeader = request.headers.get('authorization') || '';

  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const { data: userRes, error: authErr } = await supabaseAdmin.auth.getUser(token);

    if (authErr || !userRes?.user) {
      const respaldo = await validarRespaldoLocalSige(request, supabaseAdmin);
      if (respaldo.ok) return { ok: true, operador: respaldo.operador };

      return {
        ok: false,
        status: 401,
        error: 'Token de sesión inválido o expirado. Inicia sesión nuevamente en SIGE Candy.',
      };
    }

    const { data: perfil } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario, email, rol, activo')
      .eq('id_usuario', userRes.user.id)
      .maybeSingle();

    if (!perfil) {
      // En desarrollo, si otra pestaña de `localhost` inició sesión como cliente web,
      // validar la sesión interna de SIGE Candy enviada en `x-erp-demo-admin`.
      const respaldo = await validarRespaldoLocalSige(request, supabaseAdmin);
      if (respaldo.ok) return { ok: true, operador: respaldo.operador };

      return {
        ok: false,
        status: 403,
        error:
          'Acceso denegado: la sesión activa corresponde a un cliente web o no pertenece al personal registrado en SIGE Candy.',
      };
    }

    if (perfil.activo === false) {
      return {
        ok: false,
        status: 403,
        error: 'Acceso denegado: tu cuenta de SIGE Candy está inactiva o dada de baja.',
      };
    }

    if (!ROLES_SIGE_VALIDOS.has(perfil.rol)) {
      return {
        ok: false,
        status: 403,
        error: `Acceso denegado: el rol "${perfil.rol || 'sin_rol'}" no tiene permiso para emitir avisos de reabastecimiento.`,
      };
    }

    return { ok: true, operador: perfil.email || userRes.user.email || perfil.id_usuario };
  }

  const respaldo = await validarRespaldoLocalSige(request, supabaseAdmin);
  if (respaldo.ok) return { ok: true, operador: respaldo.operador };

  return {
    ok: false,
    status: 401,
    error: 'Sesión de SIGE Candy requerida. Inicia sesión en el panel administrativo.',
  };
}

/**
 * Genera avisos de reabastecimiento en lote en `tbl_mensajes_cliente` únicamente cuando un
 * producto transita de agotado (`stockAnterior <= 0`) a disponible (`stockNuevo > 0`).
 *
 * @param {Request} request - Petición JSON con `{ id_producto, codigo_barras?, nombre_dulce?, stock_anterior, stock_nuevo }`.
 * @returns {Promise<NextResponse>} Resumen `{ ok: true, clientesNotificados, omitidosAntiSpam, motivo? }`.
 */
export async function POST(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await validarPersonalSige(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }

    const body = await request.json().catch(() => ({}));
    const idProducto = Number(body.id_producto || 0);
    const stockAnterior = Number(body.stock_anterior ?? 0);
    const stockNuevoSolicitado = Number(body.stock_nuevo ?? 0);

    if (!Number.isInteger(idProducto) || idProducto <= 0) {
      return NextResponse.json({
        ok: true,
        clientesNotificados: 0,
        omitidosAntiSpam: 0,
        motivo: 'id_producto_invalido',
      });
    }

    // Regla estricta: únicamente notificar cuando el producto pasa de <= 0 a > 0
    if (stockAnterior > 0 || stockNuevoSolicitado <= 0) {
      return NextResponse.json({
        ok: true,
        clientesNotificados: 0,
        omitidosAntiSpam: 0,
        motivo: 'sin_transicion_reabastecimiento',
      });
    }

    // Confirmar estado real actual del producto en BD (también cubre triggers PEPS)
    const { data: prodDB, error: prodErr } = await supabaseAdmin
      .from('tbl_productos')
      .select('id_producto, codigo_barras, nombre_dulce, stock_web, activo, publicado_web')
      .eq('id_producto', idProducto)
      .maybeSingle();

    if (prodErr || !prodDB) {
      return NextResponse.json({
        ok: true,
        clientesNotificados: 0,
        omitidosAntiSpam: 0,
        motivo: 'producto_no_encontrado',
      });
    }

    if (prodDB.activo === false || prodDB.publicado_web === false || Number(prodDB.stock_web || 0) <= 0) {
      return NextResponse.json({
        ok: true,
        clientesNotificados: 0,
        omitidosAntiSpam: 0,
        motivo: 'producto_no_disponible_web',
      });
    }

    const codigoBarras = String(prodDB.codigo_barras || body.codigo_barras || prodDB.id_producto).trim();
    const nombreProducto = String(prodDB.nombre_dulce || body.nombre_dulce || 'Tu producto guardado').trim();

    // 1. Una sola consulta con Service Role para localizar clientes con este producto en Favoritos o Listas
    // (cubre tanto `id_producto` como `codigo_barras` y registros legados guardados con String(id_producto)).
    const filtrosOr = [`id_producto.eq.${idProducto}`];
    const codLimpio = codigoBarras.replace(/[,()"]/g, '');
    if (codLimpio) {
      filtrosOr.push(`codigo_barras.eq.${codLimpio}`);
    }
    const idTexto = String(idProducto);
    if (idTexto !== codLimpio) {
      filtrosOr.push(`codigo_barras.eq.${idTexto}`);
    }

    const { data: filasInteresados, error: intErr } = await supabaseAdmin
      .from('tbl_lista_items')
      .select('id_lista, tbl_listas_cliente!inner(id_cliente)')
      .or(filtrosOr.join(','));

    if (intErr) {
      console.error('[Reabastecimiento] Error al consultar listas de clientes:', intErr.message);
      return NextResponse.json({
        ok: false,
        clientesNotificados: 0,
        omitidosAntiSpam: 0,
        motivo: 'error_consulta_listas',
      });
    }

    const clientesSet = new Set();
    for (const fila of filasInteresados || []) {
      const idCli = fila?.tbl_listas_cliente?.id_cliente;
      if (idCli) clientesSet.add(idCli);
    }

    if (clientesSet.size === 0) {
      return NextResponse.json({
        ok: true,
        clientesNotificados: 0,
        omitidosAntiSpam: 0,
        motivo: 'sin_clientes_interesados',
      });
    }

    const clientesIds = Array.from(clientesSet);
    const limiteAntiSpam = new Date(Date.now() - HORAS_ANTI_SPAM * 60 * 60 * 1000).toISOString();

    // 2. Anti-spam: descartar clientes que ya tengan un aviso no leído o reciente (< 24h) para este producto
    const { data: existentes } = await supabaseAdmin
      .from('tbl_mensajes_cliente')
      .select('id_cliente, leido, fecha_creacion')
      .in('id_cliente', clientesIds)
      .eq('id_producto', idProducto)
      .eq('tipo', 'reabastecimiento')
      .or(`leido.eq.false,fecha_creacion.gte.${limiteAntiSpam}`);

    const yaNotificados = new Set((existentes || []).map((e) => e.id_cliente));
    const clientesElegibles = clientesIds.filter((idCli) => !yaNotificados.has(idCli));

    if (clientesElegibles.length === 0) {
      return NextResponse.json({
        ok: true,
        clientesNotificados: 0,
        omitidosAntiSpam: yaNotificados.size,
        motivo: 'omitidos_por_antispam',
      });
    }

    const urlAccion = `/#/producto/${encodeURIComponent(codigoBarras)}`;
    const lote = clientesElegibles.map((id_cliente) => ({
      id_cliente,
      tipo: 'reabastecimiento',
      titulo: '¡Ya está disponible!',
      cuerpo: `¡Ya volvió! ${nombreProducto} ya tiene existencia disponible.`,
      id_producto: idProducto,
      codigo_barras: codigoBarras,
      url_accion: urlAccion,
      leido: false,
    }));

    // 3. Inserción única en lote con Service Role (sin bucles N+1)
    const { error: insErr } = await supabaseAdmin
      .from('tbl_mensajes_cliente')
      .insert(lote);

    if (insErr) {
      console.error('[Reabastecimiento] Error al insertar avisos en lote:', insErr.message);
      return NextResponse.json({
        ok: false,
        clientesNotificados: 0,
        omitidosAntiSpam: yaNotificados.size,
        motivo: 'error_insercion_lote',
      });
    }

    return NextResponse.json({
      ok: true,
      clientesNotificados: lote.length,
      omitidosAntiSpam: yaNotificados.size,
    });
  } catch (err) {
    console.error('[Reabastecimiento] Error no crítico:', err);
    return NextResponse.json({
      ok: false,
      clientesNotificados: 0,
      omitidosAntiSpam: 0,
      motivo: 'error_no_critico',
    });
  }
}
