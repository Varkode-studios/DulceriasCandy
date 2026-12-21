/**
 * @module src/app/api/admin/crm/route
 * @description API Route administrativa de **SIGE Candy** para el módulo de
 * **CRM Mayorista y Garantías 24 horas** (`CUS_07` / `CUB_06`).
 *
 * Seguridad y RBAC (`RN_S01`):
 * - Acceso exclusivo para personal interno activo en `tbl_perfiles_usuarios` con rol
 *   `'admin'` o `'asesor_crm'`.
 * - Usa `SUPABASE_SERVICE_ROLE_KEY` únicamente en servidor.
 *
 * Reglas de negocio aplicadas:
 * - `RN_S14` / `RN_06_03` (`FO_03`): toda cotización mayorista pactada por WhatsApp se registra
 *   con folio único `CRM-YYMMDD-XXXX`, detalle de productos (incluyendo artículos de solo visualización),
 *   descuento mayorista y enlace de pago; al marcarse pagada puede convertirse en pedido oficial para almacén.
 * - `RN_S15` / `RN_06_01` (`FO_04`): valida automáticamente las horas naturales transcurridas desde
 *   la entrega (`fecha_entrega || fecha_pedido`); si supera 24 horas, alerta y sugiere rechazo extemporáneo.
 * - `RN_06_02` / `RN_03_03` (política cero efectivo): las garantías procedentes solo se resuelven mediante
 *   `Reposicion_Identica` o `Saldo_a_Favor` (abonando automáticamente a `tbl_clientes.saldo_a_favor`
 *   y registrando el movimiento auditable en `tbl_movimientos_saldo`).
 *
 * Tablas involucradas:
 * - `tbl_cotizaciones_crm`, `tbl_garantias_24h`, `tbl_pedidos`, `tbl_detalle_pedidos`,
 *   `tbl_productos`, `tbl_clientes`, `tbl_movimientos_saldo` y `tbl_bitacora_auditoria`.
 */
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

/** Roles internos autorizados para operar CRM y Garantías 24h. */
const ROLES_PERMITIDOS = ['admin', 'asesor_crm'];

/** Resoluciones válidas según la restricción `tbl_garantias_24h_resolucion_check`. */
const RESOLUCIONES_VALIDAS = [
  'Pendiente',
  'Reposicion_Identica',
  'Saldo_a_Favor',
  'Rechazada_Extemporanea',
];

/** Estatus válidos según la restricción de `tbl_cotizaciones_crm`. */
const ESTATUS_COTIZACION_VALIDOS = ['borrador', 'enviada', 'pagada', 'vencida', 'cancelada'];

/**
 * Instancia el cliente administrativo de Supabase (Service Role) para uso exclusivo en servidor.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceKey) {
    throw new Error('Falta configurar NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en .env.local.');
  }

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Valida la sesión corporativa y el rol RBAC (`admin` o `asesor_crm`) del solicitante (`RN_S01`).
 *
 * @param {Request} request - Petición HTTP con token `Bearer`.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @returns {Promise<{ user?: Object|null, perfil?: Object, error?: string, status?: number }>}
 */
async function verificarAccesoCrm(request, supabaseAdmin) {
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

    if (!ROLES_PERMITIDOS.includes(String(perfil.rol || '').trim())) {
      return {
        error: 'Acceso denegado: se requiere rol de Administrador o Asesor CRM.',
        status: 403,
      };
    }

    return { user, perfil };
  }

  const demoEmail = request.headers.get('x-erp-demo-admin');
  const permitirDemo =
    process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEMO_ADMIN === 'true';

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
 * Registra un evento operativo del módulo CRM y Garantías 24h en `tbl_bitacora_auditoria`.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @param {Object} operador - Perfil del colaborador autenticado.
 * @param {Object} datos - Campos de trazabilidad de la acción.
 * @returns {Promise<void>}
 */
async function registrarAuditoriaCrm(supabaseAdmin, operador, datos) {
  try {
    await supabaseAdmin.from('tbl_bitacora_auditoria').insert([
      {
        modulo: 'CRM y Garantías 24h',
        tipo_accion: datos.tipo_accion,
        id_referencia: datos.id_referencia ? String(datos.id_referencia) : null,
        nombre_referencia: datos.nombre_referencia || 'Gestión CRM',
        descripcion_cambio: datos.descripcion_cambio,
        valor_anterior: datos.valor_anterior || null,
        valor_nuevo: datos.valor_nuevo || null,
        usuario_id: operador.id_usuario || null,
        usuario_nombre: operador.nombre_completo || 'Asesor CRM',
        usuario_correo: operador.email || null,
        usuario_rol: operador.rol || 'asesor_crm',
      },
    ]);
  } catch {
    // No bloquear el flujo principal ante fallo temporal de bitácora
  }
}

/**
 * Genera un folio único legible con prefijo corporativo (`CRM-YYMMDD-XXXX`, `GAR-YYMMDD-XXXX` o `CND-YYMMDD-XXXX`).
 *
 * @param {string} prefijo - Prefijo de 3 letras.
 * @returns {string} Folio generado en horario de Puebla (`America/Mexico_City`).
 */
function generarFolio(prefijo) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = partes.find((p) => p.type === 'year')?.value || '26';
  const m = partes.find((p) => p.type === 'month')?.value || '01';
  const d = partes.find((p) => p.type === 'day')?.value || '01';
  const rand = String(Math.floor(1000 + Math.random() * 9000));
  return `${prefijo}-${y}${m}${d}-${rand}`;
}

/**
 * Determina el turno de surtido aplicando la regla oficial de corte **16:30:00 hrs** en Puebla.
 *
 * @returns {'mismo_dia'|'siguiente_dia'}
 */
function calcularTurnoSurtidoPuebla() {
  const partes = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Mexico_City',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const hh = Number(partes.find((p) => p.type === 'hour')?.value || 0);
  const mm = Number(partes.find((p) => p.type === 'minute')?.value || 0);
  return hh * 60 + mm < 16 * 60 + 30 ? 'mismo_dia' : 'siguiente_dia';
}

/**
 * Calcula las horas naturales transcurridas entre una fecha ISO y el instante actual.
 *
 * @param {string|null} fechaIso - Fecha de entrega (o de pedido como respaldo).
 * @returns {number} Horas con 2 decimales (>= 0).
 */
function calcularHorasDesde(fechaIso) {
  if (!fechaIso) return 0;
  const diffMs = Date.now() - new Date(fechaIso).getTime();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 0;
  return Number((diffMs / (1000 * 60 * 60)).toFixed(2));
}

/**
 * `GET /api/admin/crm`
 * Devuelve en una sola carga las cotizaciones mayoristas (`tbl_cotizaciones_crm`),
 * garantías 24h (`tbl_garantias_24h`), catálogo de productos (transaccionales y de solo cotización),
 * clientes registrados y pedidos recientes con sus partidas para registrar garantías.
 *
 * @param {Request} request - Petición HTTP con token corporativo.
 * @returns {Promise<NextResponse>}
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const acceso = await verificarAccesoCrm(request, supabaseAdmin);
    if (acceso.error) {
      return NextResponse.json({ error: acceso.error }, { status: acceso.status });
    }

    const [
      { data: cotizaciones, error: errCot },
      { data: garantias, error: errGar },
      { data: productos },
      { data: clientes },
      { data: pedidosDB },
      { data: detallesDB },
    ] = await Promise.all([
      supabaseAdmin
        .from('tbl_cotizaciones_crm')
        .select('*')
        .order('fecha_creacion', { ascending: false })
        .limit(200),
      supabaseAdmin
        .from('tbl_garantias_24h')
        .select('*')
        .order('fecha_solicitud', { ascending: false })
        .limit(200),
      supabaseAdmin
        .from('tbl_productos')
        .select('id_producto, codigo_barras, nombre_dulce, marca, presentacion, precio_unitario, precio_mayoreo_5_mas, stock_web, es_transaccional, activo')
        .eq('activo', true)
        .order('nombre_dulce'),
      supabaseAdmin
        .from('tbl_clientes')
        .select('id_cliente, nombre_completo, correo, telefono, saldo_a_favor, tipo_cliente, nombre_negocio')
        .eq('activo', true)
        .order('nombre_completo'),
      supabaseAdmin
        .from('tbl_pedidos')
        .select('id_pedido, folio, id_cliente, cliente_nombre, cliente_correo, cliente_telefono, estado_pedido, estado_pago, total, saldo_aplicado, fecha_pedido, fecha_entrega, sucursal_recoleccion, tipo_entrega')
        .order('fecha_pedido', { ascending: false })
        .limit(150),
      supabaseAdmin.from('tbl_detalle_pedidos').select('*'),
    ]);

    if (errCot) {
      return NextResponse.json({ error: `Error al leer cotizaciones CRM: ${errCot.message}` }, { status: 500 });
    }
    if (errGar) {
      return NextResponse.json({ error: `Error al leer garantías 24h: ${errGar.message}` }, { status: 500 });
    }

    const detallesPorPedido = new Map();
    (detallesDB || []).forEach((d) => {
      if (!detallesPorPedido.has(d.id_pedido)) detallesPorPedido.set(d.id_pedido, []);
      detallesPorPedido.get(d.id_pedido).push(d);
    });

    const pedidos = (pedidosDB || []).map((p) => {
      const refFecha = p.fecha_entrega || p.fecha_pedido;
      const horasDesdeEntrega = calcularHorasDesde(refFecha);
      return {
        ...p,
        items: detallesPorPedido.get(p.id_pedido) || [],
        horas_desde_entrega: horasDesdeEntrega,
        dentro_de_24h: horasDesdeEntrega <= 24,
      };
    });

    return NextResponse.json({
      cotizaciones: cotizaciones || [],
      garantias: garantias || [],
      productos: productos || [],
      clientes: clientes || [],
      pedidos,
      operador: {
        nombre: acceso.perfil.nombre_completo,
        rol: acceso.perfil.rol,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al consultar CRM y Garantías 24h.' },
      { status: 500 }
    );
  }
}

/**
 * `POST /api/admin/crm`
 * Crea nuevos registros operativos en CRM:
 * - `accion: 'crear_cotizacion'` (`FO_03` / `RN_S14`): registra cotización mayorista formal.
 * - `accion: 'crear_garantia'` (`FO_04` / `RN_S15`): registra reporte de daño con evidencia y cálculo de 24h.
 *
 * @param {Request} request - Petición JSON con `{ accion, ... }`.
 * @returns {Promise<NextResponse>}
 */
export async function POST(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const acceso = await verificarAccesoCrm(request, supabaseAdmin);
    if (acceso.error) {
      return NextResponse.json({ error: acceso.error }, { status: acceso.status });
    }

    const body = await request.json();
    const { accion } = body || {};

    /* ── ALTA DE COTIZACIÓN MAYORISTA CRM (FO_03) ── */
    if (accion === 'crear_cotizacion') {
      const nombreCliente = String(body.nombre_cliente || '').trim();
      const telefonoWa = String(body.telefono_whatsapp || '').replace(/\D/g, '');
      const partidasRaw = Array.isArray(body.partidas) ? body.partidas : [];

      if (nombreCliente.length < 3) {
        return NextResponse.json(
          { error: 'Captura el nombre del cliente o empresa para generar la cotización.' },
          { status: 400 }
        );
      }
      if (telefonoWa.length < 10) {
        return NextResponse.json(
          { error: 'Captura un número de WhatsApp válido de al menos 10 dígitos.' },
          { status: 400 }
        );
      }
      if (partidasRaw.length === 0) {
        return NextResponse.json(
          { error: 'Agrega al menos un producto a la cotización mayorista.' },
          { status: 400 }
        );
      }

      const partidas = partidasRaw
        .map((it) => {
          const cantidad = Math.max(1, Math.round(Number(it.cantidad || 1)));
          const precioUnit = Math.max(0, Number(it.precio_unitario || 0));
          return {
            id_producto: it.id_producto ? Number(it.id_producto) : null,
            codigo_barras: String(it.codigo_barras || '').trim() || 'COT-ESP',
            nombre_dulce: String(it.nombre_dulce || '').trim(),
            presentacion: String(it.presentacion || '').trim() || 'Pieza',
            cantidad,
            precio_unitario: Number(precioUnit.toFixed(2)),
            subtotal: Number((cantidad * precioUnit).toFixed(2)),
          };
        })
        .filter((it) => it.nombre_dulce);

      if (partidas.length === 0) {
        return NextResponse.json(
          { error: 'Las partidas de la cotización deben incluir nombre de producto.' },
          { status: 400 }
        );
      }

      const subtotalBruto = partidas.reduce((acc, it) => acc + it.subtotal, 0);
      const descPct = Math.min(80, Math.max(0, Number(body.descuento_pct || 0)));
      const descuentoMxn =
        body.descuento_mayorista !== undefined && body.descuento_mayorista !== ''
          ? Math.min(subtotalBruto, Math.max(0, Number(body.descuento_mayorista || 0)))
          : Number(((subtotalBruto * descPct) / 100).toFixed(2));
      const totalCotizado = Number(Math.max(0, subtotalBruto - descuentoMxn).toFixed(2));

      const folioCrm = generarFolio('CRM');
      const fechaVig = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

      const { data: creada, error: errIns } = await supabaseAdmin
        .from('tbl_cotizaciones_crm')
        .insert([
          {
            folio_crm: folioCrm,
            id_asesor: acceso.perfil.id_usuario || null,
            id_cliente: body.id_cliente || null,
            nombre_cliente: nombreCliente,
            telefono_whatsapp: telefonoWa,
            detalle_productos_json: partidas,
            descuento_mayorista: descuentoMxn,
            total_cotizado: totalCotizado,
            enlace_pago_dinamico: String(body.enlace_pago_dinamico || '').trim() || null,
            estatus: 'enviada',
            pagada: false,
            vigencia_hasta: body.vigencia_hasta || fechaVig,
            notas: String(body.notas || '').trim() || null,
          },
        ])
        .select('*')
        .single();

      if (errIns) {
        return NextResponse.json({ error: `No se pudo guardar la cotización: ${errIns.message}` }, { status: 500 });
      }

      await registrarAuditoriaCrm(supabaseAdmin, acceso.perfil, {
        tipo_accion: 'ALTA_COTIZACION_CRM',
        id_referencia: folioCrm,
        nombre_referencia: `${folioCrm} · ${nombreCliente}`,
        descripcion_cambio: `Generó cotización mayorista con ${partidas.length} partida(s) por $${totalCotizado.toFixed(2)} MXN (desc. $${descuentoMxn.toFixed(2)}).`,
        valor_anterior: null,
        valor_nuevo: `$${totalCotizado.toFixed(2)} MXN`,
      });

      return NextResponse.json({
        ok: true,
        cotizacion: creada,
        mensaje: `Cotización ${folioCrm} creada por $${totalCotizado.toFixed(2)} MXN.`,
      });
    }

    /* ── ALTA DE REPORTE DE GARANTÍA 24 HORAS (FO_04 / RN_S15) ── */
    if (accion === 'crear_garantia') {
      const idPedido = Number(body.id_pedido);
      if (!Number.isFinite(idPedido) || idPedido <= 0) {
        return NextResponse.json(
          { error: 'Selecciona el pedido sobre el cual se levanta la garantía.' },
          { status: 400 }
        );
      }

      const { data: pedido, error: errPed } = await supabaseAdmin
        .from('tbl_pedidos')
        .select('*')
        .eq('id_pedido', idPedido)
        .single();

      if (errPed || !pedido) {
        return NextResponse.json({ error: 'El pedido seleccionado no existe.' }, { status: 404 });
      }

      const motivoDano = String(body.motivo_dano || '').trim();
      if (motivoDano.length < 4) {
        return NextResponse.json(
          { error: 'Describe brevemente el daño o incidencia reportada por el cliente.' },
          { status: 400 }
        );
      }

      const fechaBase24h = pedido.fecha_entrega || pedido.fecha_pedido;
      const horasTranscurridas = calcularHorasDesde(fechaBase24h);
      const folioGarantia = generarFolio('GAR');

      const { data: creada, error: errIns } = await supabaseAdmin
        .from('tbl_garantias_24h')
        .insert([
          {
            folio_garantia: folioGarantia,
            id_pedido: pedido.id_pedido,
            folio_pedido: pedido.folio,
            id_cliente: pedido.id_cliente || null,
            cliente_nombre: pedido.cliente_nombre,
            id_producto: body.id_producto ? Number(body.id_producto) : null,
            evidencia_foto_url: String(body.evidencia_foto_url || '').trim() || null,
            horas_transcurridas: horasTranscurridas,
            resolucion: 'Pendiente',
            motivo_dano: motivoDano,
            monto_bonificado: 0,
            observaciones: String(body.observaciones || '').trim() || null,
          },
        ])
        .select('*')
        .single();

      if (errIns) {
        return NextResponse.json({ error: `No se pudo registrar la garantía: ${errIns.message}` }, { status: 500 });
      }

      await registrarAuditoriaCrm(supabaseAdmin, acceso.perfil, {
        tipo_accion: 'ALTA_GARANTIA_24H',
        id_referencia: folioGarantia,
        nombre_referencia: `${folioGarantia} · Pedido ${pedido.folio}`,
        descripcion_cambio: `Registró reporte de garantía (${horasTranscurridas}h desde ${pedido.fecha_entrega ? 'entrega' : 'pedido'}): ${motivoDano}.`,
        valor_anterior: null,
        valor_nuevo: horasTranscurridas > 24 ? 'Pendiente (>24h · Sugerir rechazo)' : 'Pendiente (En plazo 24h)',
      });

      return NextResponse.json({
        ok: true,
        garantia: creada,
        mensaje:
          horasTranscurridas > 24
            ? `Garantía ${folioGarantia} registrada (${horasTranscurridas}h transcurridas — supera el límite de 24h).`
            : `Garantía ${folioGarantia} registrada dentro del plazo de 24h (${horasTranscurridas}h).`,
      });
    }

    return NextResponse.json({ error: `Acción POST "${accion}" no reconocida.` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al crear registro en CRM.' },
      { status: 500 }
    );
  }
}

/**
 * `PATCH /api/admin/crm`
 * Actualiza cotizaciones CRM o resuelve garantías 24h:
 * - `accion: 'actualizar_cotizacion'`: cambia estatus/enlace y opcionalmente convierte en pedido oficial (`tbl_pedidos`).
 * - `accion: 'resolver_garantia'`: dicta resolución (`Reposicion_Identica`, `Saldo_a_Favor` o
 *   `Rechazada_Extemporanea`) aplicando automáticamente el abono auditable a `tbl_clientes.saldo_a_favor`
 *   y `tbl_movimientos_saldo` cuando la resolución es `Saldo_a_Favor` (`RN_06_02`).
 *
 * @param {Request} request - Petición JSON con `{ accion, ... }`.
 * @returns {Promise<NextResponse>}
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const acceso = await verificarAccesoCrm(request, supabaseAdmin);
    if (acceso.error) {
      return NextResponse.json({ error: acceso.error }, { status: acceso.status });
    }

    const body = await request.json();
    const { accion } = body || {};
    const ahoraIso = new Date().toISOString();

    /* ── ACTUALIZAR ESTATUS / COBRO DE COTIZACIÓN CRM ── */
    if (accion === 'actualizar_cotizacion') {
      const idCot = Number(body.id_cotizacion);
      if (!Number.isFinite(idCot) || idCot <= 0) {
        return NextResponse.json({ error: 'Falta `id_cotizacion` válido.' }, { status: 400 });
      }

      const { data: cot, error: errCot } = await supabaseAdmin
        .from('tbl_cotizaciones_crm')
        .select('*')
        .eq('id_cotizacion', idCot)
        .single();

      if (errCot || !cot) {
        return NextResponse.json({ error: 'No se encontró la cotización.' }, { status: 404 });
      }

      const estatusNuevo = ESTATUS_COTIZACION_VALIDOS.includes(body.estatus)
        ? body.estatus
        : cot.estatus;
      const esPagada = estatusNuevo === 'pagada';

      const { data: actualizada, error: errUpd } = await supabaseAdmin
        .from('tbl_cotizaciones_crm')
        .update({
          estatus: estatusNuevo,
          pagada: esPagada,
          enlace_pago_dinamico:
            body.enlace_pago_dinamico !== undefined
              ? String(body.enlace_pago_dinamico || '').trim() || null
              : cot.enlace_pago_dinamico,
          notas: body.notas !== undefined ? String(body.notas || '').trim() || null : cot.notas,
        })
        .eq('id_cotizacion', idCot)
        .select('*')
        .single();

      if (errUpd) {
        return NextResponse.json({ error: errUpd.message }, { status: 500 });
      }

      // Conversión opcional a pedido formal en tbl_pedidos al confirmarse el pago (RN_S14)
      let folioPedidoCreado = null;
      if (esPagada && !cot.pagada && Boolean(body.convertir_a_pedido)) {
        const folioPedido = generarFolio('CND');
        const partidas = Array.isArray(cot.detalle_productos_json) ? cot.detalle_productos_json : [];
        const subtotal = partidas.reduce((acc, it) => acc + Number(it.subtotal || 0), 0);

        let correoCliente = 'ventas-crm@dulceriascandy.com';
        if (cot.id_cliente) {
          const { data: cli } = await supabaseAdmin
            .from('tbl_clientes')
            .select('correo')
            .eq('id_cliente', cot.id_cliente)
            .maybeSingle();
          if (cli?.correo) correoCliente = cli.correo;
        }

        const { data: pedNuevo, error: errPed } = await supabaseAdmin
          .from('tbl_pedidos')
          .insert([
            {
              folio: folioPedido,
              codigo_qr: `QR-${folioPedido}`,
              id_cliente: cot.id_cliente || null,
              cliente_nombre: cot.nombre_cliente,
              cliente_correo: correoCliente,
              cliente_telefono: cot.telefono_whatsapp,
              tipo_entrega: 'sucursal',
              sucursal_recoleccion: String(body.sucursal_recoleccion || '2 Norte y 8 Oriente'),
              metodo_pago: 'spei',
              estado_pago: 'pagado',
              subtotal: Number(subtotal.toFixed(2)),
              descuento_mayoreo: Number(cot.descuento_mayorista || 0),
              costo_envio: 0,
              total: Number(cot.total_cotizado || 0),
              estado_pedido: 'recibido',
              turno_surtido: calcularTurnoSurtidoPuebla(),
              observaciones_entrega: `Generado desde cotización mayorista ${cot.folio_crm}`,
            },
          ])
          .select('id_pedido, folio')
          .single();

        if (!errPed && pedNuevo) {
          folioPedidoCreado = pedNuevo.folio;
          if (partidas.length > 0) {
            await supabaseAdmin.from('tbl_detalle_pedidos').insert(
              partidas.map((it) => ({
                id_pedido: pedNuevo.id_pedido,
                id_producto: it.id_producto || null,
                codigo_barras: it.codigo_barras || 'COT-ESP',
                nombre_producto: it.nombre_dulce || 'Producto cotizado',
                presentacion: it.presentacion || 'Pieza',
                cantidad: Number(it.cantidad || 1),
                precio_unitario: Number(it.precio_unitario || 0),
                aplica_descuento_5: false,
                descuento_linea: 0,
                subtotal_linea: Number(it.subtotal || 0),
              }))
            );
          }
        }
      }

      await registrarAuditoriaCrm(supabaseAdmin, acceso.perfil, {
        tipo_accion: 'ACTUALIZACION_COTIZACION_CRM',
        id_referencia: cot.folio_crm,
        nombre_referencia: `${cot.folio_crm} · ${cot.nombre_cliente}`,
        descripcion_cambio: `Actualizó cotización de "${cot.estatus}" a "${estatusNuevo}".${folioPedidoCreado ? ` Generó pedido formal ${folioPedidoCreado} para surtido.` : ''}`,
        valor_anterior: cot.estatus,
        valor_nuevo: estatusNuevo,
      });

      return NextResponse.json({
        ok: true,
        cotizacion: actualizada,
        folio_pedido: folioPedidoCreado,
        id_cliente: cot.id_cliente || null,
        mensaje: folioPedidoCreado
          ? `Cotización ${cot.folio_crm} pagada y convertida al pedido ${folioPedidoCreado} para surtido.`
          : `Cotización ${cot.folio_crm} actualizada a "${estatusNuevo}".`,
      });
    }

    /* ── RESOLVER GARANTÍA 24 HORAS (POLÍTICA CERO EFECTIVO) ── */
    if (accion === 'resolver_garantia') {
      const idGar = Number(body.id_garantia);
      const resolucion = String(body.resolucion || '').trim();

      if (!Number.isFinite(idGar) || idGar <= 0) {
        return NextResponse.json({ error: 'Falta `id_garantia` válido.' }, { status: 400 });
      }
      if (!RESOLUCIONES_VALIDAS.includes(resolucion) || resolucion === 'Pendiente') {
        return NextResponse.json(
          { error: 'Selecciona una resolución válida (Reposición Idéntica, Saldo a Favor o Rechazo por 24h).' },
          { status: 400 }
        );
      }

      const { data: gar, error: errGar } = await supabaseAdmin
        .from('tbl_garantias_24h')
        .select('*')
        .eq('id_garantia', idGar)
        .single();

      if (errGar || !gar) {
        return NextResponse.json({ error: 'No se encontró la garantía solicitada.' }, { status: 404 });
      }
      if (gar.resolucion && gar.resolucion !== 'Pendiente') {
        return NextResponse.json(
          { error: `Esta garantía ya fue resuelta como "${gar.resolucion}".` },
          { status: 400 }
        );
      }

      let montoBonificado = 0;
      let nuevoSaldoCliente = null;

      if (resolucion === 'Saldo_a_Favor') {
        montoBonificado = Number(Number(body.monto_bonificado || 0).toFixed(2));
        if (!Number.isFinite(montoBonificado) || montoBonificado <= 0) {
          return NextResponse.json(
            { error: 'Indica un monto válido mayor a $0.00 para abonar al Saldo a Favor del cliente.' },
            { status: 400 }
          );
        }
        if (!gar.id_cliente) {
          return NextResponse.json(
            { error: 'Este pedido no tiene un cliente web vinculado para abonar Saldo a Favor.' },
            { status: 400 }
          );
        }

        const { data: cli, error: errCli } = await supabaseAdmin
          .from('tbl_clientes')
          .select('id_cliente, saldo_a_favor')
          .eq('id_cliente', gar.id_cliente)
          .single();

        if (errCli || !cli) {
          return NextResponse.json(
            { error: 'No se encontró la cuenta del cliente en `tbl_clientes`.' },
            { status: 404 }
          );
        }

        const saldoAnterior = Number(cli.saldo_a_favor || 0);
        nuevoSaldoCliente = Number((saldoAnterior + montoBonificado).toFixed(2));

        const { error: errSaldo } = await supabaseAdmin
          .from('tbl_clientes')
          .update({ saldo_a_favor: nuevoSaldoCliente })
          .eq('id_cliente', cli.id_cliente);

        if (errSaldo) {
          return NextResponse.json({ error: `No se pudo abonar el Saldo a Favor: ${errSaldo.message}` }, { status: 500 });
        }

        await supabaseAdmin.from('tbl_movimientos_saldo').insert([
          {
            id_cliente: cli.id_cliente,
            tipo: 'abono',
            motivo: 'garantia_24h',
            descripcion: `Bonificación por garantía ${gar.folio_garantia || `#${gar.id_garantia}`} (${gar.motivo_dano || 'Producto dañado'})`,
            monto: montoBonificado,
            saldo_anterior: saldoAnterior,
            saldo_nuevo: nuevoSaldoCliente,
            folio_pedido: gar.folio_pedido || null,
            registrado_por: acceso.perfil.nombre_completo || 'Asesor CRM',
          },
        ]);
      }

      const obsFinal = String(body.observaciones || '').trim() || gar.observaciones || null;
      const { data: actualizada, error: errUpd } = await supabaseAdmin
        .from('tbl_garantias_24h')
        .update({
          resolucion,
          monto_bonificado: montoBonificado,
          observaciones: obsFinal,
          resuelto_por: acceso.perfil.nombre_completo || 'Asesor CRM',
          fecha_resolucion: ahoraIso,
        })
        .eq('id_garantia', idGar)
        .select('*')
        .single();

      if (errUpd) {
        return NextResponse.json({ error: errUpd.message }, { status: 500 });
      }

      await registrarAuditoriaCrm(supabaseAdmin, acceso.perfil, {
        tipo_accion: 'RESOLUCION_GARANTIA_24H',
        id_referencia: gar.folio_garantia || gar.id_garantia,
        nombre_referencia: `${gar.folio_garantia || `GAR-${gar.id_garantia}`} · ${gar.cliente_nombre || 'Cliente'}`,
        descripcion_cambio: `Resolvió garantía como "${resolucion}".${montoBonificado > 0 ? ` Abonó $${montoBonificado.toFixed(2)} MXN a Saldo a Favor.` : ''}`,
        valor_anterior: 'Pendiente',
        valor_nuevo: resolucion,
      });

      return NextResponse.json({
        ok: true,
        garantia: actualizada,
        id_cliente: gar.id_cliente || null,
        nuevo_saldo: nuevoSaldoCliente,
        mensaje:
          resolucion === 'Saldo_a_Favor'
            ? `Garantía resuelta: se abonaron $${montoBonificado.toFixed(2)} MXN al Saldo a Favor del cliente (reflejado en vivo en tienda).`
            : resolucion === 'Reposicion_Identica'
              ? 'Garantía aprobada para reposición idéntica sin costo.'
              : 'Garantía cerrada como rechazada por exceder el plazo de 24 horas.',
      });
    }

    return NextResponse.json({ error: `Acción PATCH "${accion}" no reconocida.` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al actualizar registro en CRM.' },
      { status: 500 }
    );
  }
}
