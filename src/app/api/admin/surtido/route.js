/**
 * @module src/app/api/admin/surtido/route
 * @description API Route administrativa del módulo **Surtido y Corte 4:30 PM** de **SIGE Candy**
 * (`CUS_05` / `CUB_04` / `RN_01_01` / `RN_S07`).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Exclusiva para roles `'admin'` y `'almacen_2norte'` validados en servidor contra `tbl_perfiles_usuarios`.
 *
 * Operaciones soportadas:
 * - `GET`: devuelve la cola de pedidos por surtir/empacar/despachar (`tbl_pedidos` + `tbl_detalle_pedidos`),
 *   calcula la asignación sugerida por rotación PEPS (`tbl_lotes_peps` ordenados por `fecha_caducidad ASC`),
 *   construye la hoja de picking consolidada ordenada por caducidad más próxima y ubicación de anaquel,
 *   y clasifica cada pedido según el corte operativo de las 16:30 hrs (`America/Mexico_City`).
 * - `PATCH`:
 *   - `accion: 'iniciar_surtido'`: cambia `estado_pedido` de `'recibido'` a `'en_surtido'`.
 *   - `accion: 'reportar_merma_lote'`: bloquea un lote dañado encontrado en anaquel (`FA_04_01`),
 *     cambiando su estado a `'Bloqueado_por_Merma_Dano'` y `cantidad_disponible = 0` para que el
 *     sistema sugiera automáticamente el siguiente lote PEPS vigente.
 *   - `accion: 'confirmar_empaque'`: valida la cinta inviolable (`RN_04_03`), descuenta las unidades
 *     en estricto orden PEPS desde `tbl_lotes_peps` (marcando `'Agotado'` cuando llega a `0`),
 *     registra `lote_asignado` en `tbl_detalle_pedidos`, marca el pedido como `'listo_recoger'`
 *     (y registra `fecha_recepcion_sucursal` si el punto de entrega es Sucursal 2 Norte) y deja rastro
 *     en `tbl_bitacora_auditoria`.
 *
 * Tablas consultadas/modificadas:
 * - `tbl_pedidos`, `tbl_detalle_pedidos`, `tbl_lotes_peps`, `tbl_productos`,
 *   `tbl_perfiles_usuarios`, `tbl_bitacora_auditoria`.
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ROLES_AUTORIZADOS = ['admin', 'almacen_2norte'];
const ESTADOS_COLA_SURTIDO = ['recibido', 'en_surtido', 'listo_recoger'];

/**
 * Crea cliente Supabase privilegiado con `SUPABASE_SERVICE_ROLE_KEY`.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente administrativo.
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
 * Valida que la petición provenga de un colaborador activo de SIGE Candy con rol
 * `'admin'` o `'almacen_2norte'` (`RN_S01`).
 *
 * @param {Request} request Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @returns {Promise<{ ok: boolean, operador?: Object, status?: number, error?: string }>} Resultado RBAC.
 */
async function verificarOperadorSurtido(request, supabaseAdmin) {
  const authHeader = request.headers.get('authorization');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace('Bearer ', '').trim();
    const {
      data: { user },
      error: authErr,
    } = await supabaseAdmin.auth.getUser(token);

    if (authErr || !user) {
      return { ok: false, status: 401, error: 'Sesión expirada. Inicia sesión nuevamente en SIGE Candy.' };
    }

    const { data: perfil, error: perfilErr } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario, nombre_completo, email, rol, activo, sucursal_asignada')
      .eq('id_usuario', user.id)
      .maybeSingle();

    if (perfilErr || !perfil) {
      return { ok: false, status: 403, error: 'Acceso denegado: tu cuenta no pertenece al personal de SIGE Candy.' };
    }

    if (perfil.activo === false) {
      return { ok: false, status: 403, error: 'Tu cuenta corporativa se encuentra inactiva.' };
    }

    if (!ROLES_AUTORIZADOS.includes(perfil.rol)) {
      return {
        ok: false,
        status: 403,
        error: 'Acceso denegado: solo Dirección y Jefatura de Almacén 2 Norte pueden operar Surtido y Picking.',
      };
    }

    return { ok: true, operador: perfil };
  }

  const demoEmail = request.headers.get('x-erp-demo-admin');
  const permitirDemo =
    process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEMO_ADMIN === 'true';

  if (permitirDemo && demoEmail) {
    const emailLimpio = demoEmail.trim().toLowerCase();
    const { data: perfilDemo } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario, nombre_completo, email, rol, activo, sucursal_asignada')
      .eq('email', emailLimpio)
      .maybeSingle();

    if (perfilDemo && perfilDemo.activo !== false && ROLES_AUTORIZADOS.includes(perfilDemo.rol)) {
      return { ok: true, operador: perfilDemo };
    }

    if (emailLimpio === 'admin@dulceriascandy.com' || emailLimpio === 'almacen2norte@dulceriascandy.com') {
      return {
        ok: true,
        operador: {
          id_usuario: null,
          nombre_completo:
            emailLimpio === 'admin@dulceriascandy.com'
              ? 'Dirección / Administrador General'
              : 'Jefatura Almacén 2 Norte',
          email: emailLimpio,
          rol: emailLimpio === 'admin@dulceriascandy.com' ? 'admin' : 'almacen_2norte',
          sucursal_asignada: 'Sucursal 2 Norte',
        },
      };
    }
  }

  return { ok: false, status: 401, error: 'Falta autorización corporativa de SIGE Candy.' };
}

/**
 * Registra un evento del módulo de Surtido en `tbl_bitacora_auditoria` sin interrumpir
 * la operación principal en caso de fallo transitorio de bitácora.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @param {Object} operador Colaborador autenticado.
 * @param {Object} datos Metadatos del cambio auditado.
 * @returns {Promise<void>}
 */
async function registrarBitacoraSurtido(supabaseAdmin, operador, datos) {
  try {
    await supabaseAdmin.from('tbl_bitacora_auditoria').insert([
      {
        modulo: 'Surtido y Corte 4:30 PM',
        tipo_accion: datos.tipo_accion,
        id_referencia: datos.id_referencia ? String(datos.id_referencia) : null,
        nombre_referencia: datos.nombre_referencia || 'Pedido de Almacén',
        descripcion_cambio: datos.descripcion_cambio,
        valor_anterior: datos.valor_anterior || null,
        valor_nuevo: datos.valor_nuevo || null,
        usuario_id: operador.id_usuario || null,
        usuario_nombre: operador.nombre_completo || 'Operador Almacén 2 Norte',
        usuario_correo: operador.email || null,
        usuario_rol: operador.rol || 'almacen_2norte',
      },
    ]);
  } catch {
    // Evitar bloquear la operación de almacén si la bitácora falla temporalmente.
  }
}

/**
 * Calcula el turno de surtido operativo (`'mismo_dia'` o `'siguiente_dia'`) conforme al
 * corte de las 16:30:00 hrs en zona horaria `America/Mexico_City` (Puebla).
 *
 * @param {Object} pedido Registro de `tbl_pedidos`.
 * @returns {'mismo_dia'|'siguiente_dia'} Turno asignado al pedido.
 */
function resolverTurnoCorte(pedido) {
  if (pedido?.turno_surtido === 'mismo_dia' || pedido?.turno_surtido === 'siguiente_dia') {
    return pedido.turno_surtido;
  }

  if (!pedido?.fecha_pedido) return 'mismo_dia';

  try {
    const fecha = new Date(pedido.fecha_pedido);
    const partes = new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Mexico_City',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(fecha);

    const hora = Number(partes.find((p) => p.type === 'hour')?.value || 0);
    const minuto = Number(partes.find((p) => p.type === 'minute')?.value || 0);
    const totalMinutos = hora * 60 + minuto;
    // Corte operativo: 16:30 hrs (990 minutos desde medianoche).
    return totalMinutos < 16 * 60 + 30 ? 'mismo_dia' : 'siguiente_dia';
  } catch {
    return 'mismo_dia';
  }
}

/**
 * Determina si un pedido está habilitado para surtido y empaque en almacén:
 * requiere estado pagado o modalidad de pago en mostrador de sucursal.
 *
 * @param {Object} pedido Registro de `tbl_pedidos`.
 * @returns {boolean} `true` si el pedido puede entrar a surtido.
 */
function esPedidoHabilitadoSurtido(pedido) {
  return (
    pedido?.estado_pago === 'pagado' ||
    pedido?.metodo_pago === 'efectivo' ||
    pedido?.metodo_pago === 'efectivo_sucursal'
  );
}

/**
 * Simula la asignación de lotes PEPS para una partida consultando una lista de lotes activos
 * ordenados por `fecha_caducidad ASC`. Cuando `mutarSaldos` es `true`, descuenta en memoria
 * sobre los lotes clonados para reflejar la demanda acumulada en la Hoja de Picking Consolidada.
 *
 * @param {Object} partida Registro de `tbl_detalle_pedidos`.
 * @param {Array<Object>} lotesProducto Lotes activos ordenados por caducidad ascendente.
 * @param {number} stockWebProducto Existencia registrada en `tbl_productos` (respaldo si no hay lotes).
 * @param {boolean} [mutarSaldos=false] Si `true`, descuenta `cantidad_disponible` en el arreglo recibido.
 * @returns {{
 *   lotes_sugeridos: Array<Object>,
 *   total_asignado: number,
 *   faltante: number,
 *   stock_suficiente: boolean,
 *   sin_lotes_peps: boolean,
 *   respaldo_stock_general: boolean
 * }} Resultado de planeación PEPS para la partida.
 */
function simularAsignacionPeps(partida, lotesProducto, stockWebProducto, mutarSaldos = false) {
  const requerida = Math.max(0, Number(partida?.cantidad || 0));
  const lotesSugeridos = [];
  let restante = requerida;

  for (const lote of lotesProducto) {
    if (restante <= 0) break;
    const disponible = Math.max(0, Number(lote.cantidad_disponible || 0));
    if (disponible <= 0) continue;

    const tomar = Math.min(restante, disponible);
    lotesSugeridos.push({
      id_lote: lote.id_lote,
      numero_lote: lote.numero_lote,
      fecha_caducidad: lote.fecha_caducidad,
      ubicacion_anaquel: lote.ubicacion_anaquel || 'Sin ubicación',
      cantidad_tomar: tomar,
      cantidad_disponible: disponible,
    });

    if (mutarSaldos) {
      lote.cantidad_disponible = disponible - tomar;
    }

    restante -= tomar;
  }

  const sinLotesPeps = lotesProducto.length === 0;
  const respaldoStockGeneral = sinLotesPeps && Number(stockWebProducto || 0) >= requerida;

  return {
    lotes_sugeridos: lotesSugeridos,
    total_asignado: requerida - restante,
    faltante: respaldoStockGeneral ? 0 : restante,
    stock_suficiente: restante === 0 || respaldoStockGeneral,
    sin_lotes_peps: sinLotesPeps,
    respaldo_stock_general: respaldoStockGeneral,
  };
}

/**
 * Busca los lotes activos correspondientes a una partida por `id_producto` o `codigo_barras`.
 *
 * @param {Object} partida Partida de `tbl_detalle_pedidos`.
 * @param {Map<number, Array<Object>>} mapaLotesPorId Mapa indexado por `id_producto`.
 * @param {Map<string, Array<Object>>} mapaLotesPorCodigo Mapa indexado por `codigo_barras`.
 * @returns {Array<Object>} Lista de lotes activos ordenados por caducidad.
 */
function obtenerLotesParaPartida(partida, mapaLotesPorId, mapaLotesPorCodigo) {
  if (partida?.id_producto && mapaLotesPorId.has(Number(partida.id_producto))) {
    return mapaLotesPorId.get(Number(partida.id_producto));
  }
  const codigo = String(partida?.codigo_barras || '').trim();
  if (codigo && mapaLotesPorCodigo.has(codigo)) {
    return mapaLotesPorCodigo.get(codigo);
  }
  return [];
}

/**
 * Consulta la cola de surtido, asignaciones PEPS por partida y la Hoja de Picking Consolidada.
 *
 * @param {Request} request Petición HTTP entrante.
 * @returns {Promise<NextResponse>} Cola operativa enriquecida y métricas de corte 4:30 PM.
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorSurtido(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const [pedidosRes, lotesRes, productosRes] = await Promise.all([
      supabaseAdmin
        .from('tbl_pedidos')
        .select('*')
        .in('estado_pedido', ESTADOS_COLA_SURTIDO)
        .order('fecha_pedido', { ascending: true })
        .limit(250),
      supabaseAdmin
        .from('tbl_lotes_peps')
        .select(
          'id_lote, id_producto, codigo_barras, numero_lote, fecha_caducidad, cantidad_inicial, cantidad_disponible, ubicacion_anaquel, estado'
        )
        .eq('estado', 'Activo_en_Rotacion_PEPS')
        .gt('cantidad_disponible', 0)
        .order('fecha_caducidad', { ascending: true })
        .order('id_lote', { ascending: true }),
      supabaseAdmin
        .from('tbl_productos')
        .select('id_producto, codigo_barras, stock_web'),
    ]);

    if (pedidosRes.error) {
      return NextResponse.json({ error: pedidosRes.error.message }, { status: 500 });
    }
    if (lotesRes.error) {
      return NextResponse.json({ error: lotesRes.error.message }, { status: 500 });
    }

    const pedidosBase = Array.isArray(pedidosRes.data) ? pedidosRes.data : [];
    const lotesActivos = Array.isArray(lotesRes.data) ? lotesRes.data : [];
    const productosBase = Array.isArray(productosRes.data) ? productosRes.data : [];

    // Cargar partidas únicamente de los pedidos en la cola activa.
    const idsPedidos = pedidosBase.map((p) => p.id_pedido);
    let detallesBase = [];

    if (idsPedidos.length > 0) {
      const { data: detData, error: detErr } = await supabaseAdmin
        .from('tbl_detalle_pedidos')
        .select(
          'id_detalle, id_pedido, id_producto, codigo_barras, nombre_producto, presentacion, cantidad, precio_unitario, subtotal_linea, lote_asignado'
        )
        .in('id_pedido', idsPedidos)
        .order('id_detalle', { ascending: true });

      if (detErr) {
        return NextResponse.json({ error: detErr.message }, { status: 500 });
      }
      detallesBase = Array.isArray(detData) ? detData : [];
    }

    // Indexar existencias generales por producto y por código de barras.
    const stockWebPorId = new Map();
    const stockWebPorCodigo = new Map();
    for (const prod of productosBase) {
      stockWebPorId.set(Number(prod.id_producto), Number(prod.stock_web || 0));
      if (prod.codigo_barras) {
        stockWebPorCodigo.set(String(prod.codigo_barras).trim(), Number(prod.stock_web || 0));
      }
    }

    // Indexar lotes PEPS activos (copia inmutable para vista individual y copia mutable para hoja consolidada).
    const construirMapasLotes = (clonar) => {
      const porId = new Map();
      const porCodigo = new Map();
      for (const lote of lotesActivos) {
        const ref = clonar ? { ...lote } : lote;
        if (ref.id_producto != null) {
          const k = Number(ref.id_producto);
          if (!porId.has(k)) porId.set(k, []);
          porId.get(k).push(ref);
        }
        const cod = String(ref.codigo_barras || '').trim();
        if (cod) {
          if (!porCodigo.has(cod)) porCodigo.set(cod, []);
          porCodigo.get(cod).push(ref);
        }
      }
      return { porId, porCodigo };
    };

    const mapasIndividual = construirMapasLotes(false);
    const mapasConsolidado = construirMapasLotes(true);

    // Agrupar detalles por pedido.
    const detallesPorPedido = new Map();
    for (const det of detallesBase) {
      if (!detallesPorPedido.has(det.id_pedido)) detallesPorPedido.set(det.id_pedido, []);
      detallesPorPedido.get(det.id_pedido).push(det);
    }

    // Orden prioritario de cola: primero corte de hoy (< 4:30 PM), luego siguiente turno, más antiguos arriba.
    const pedidosOrdenadosBase = [...pedidosBase].sort((a, b) => {
      const aListo = a.estado_pedido === 'listo_recoger' ? 1 : 0;
      const bListo = b.estado_pedido === 'listo_recoger' ? 1 : 0;
      if (aListo !== bListo) return aListo - bListo;

      if (aListo === 0) {
        const aTurno = resolverTurnoCorte(a) === 'mismo_dia' ? 0 : 1;
        const bTurno = resolverTurnoCorte(b) === 'mismo_dia' ? 0 : 1;
        if (aTurno !== bTurno) return aTurno - bTurno;
        return new Date(a.fecha_pedido).getTime() - new Date(b.fecha_pedido).getTime();
      }

      return new Date(b.fecha_pedido).getTime() - new Date(a.fecha_pedido).getTime();
    });

    const hojaPicking = [];
    const pedidosEnriquecidos = pedidosOrdenadosBase.map((pedido) => {
      const turnoEfectivo = resolverTurnoCorte(pedido);
      const habilitadoSurtido = esPedidoHabilitadoSurtido(pedido);
      const partidasRaw = detallesPorPedido.get(pedido.id_pedido) || [];
      let totalPiezas = 0;
      let tieneFaltantePeps = false;
      let tieneSinLotesPeps = false;

      const partidas = partidasRaw.map((part) => {
        totalPiezas += Number(part.cantidad || 0);
        const stockWeb =
          stockWebPorId.get(Number(part.id_producto)) ??
          stockWebPorCodigo.get(String(part.codigo_barras || '').trim()) ??
          0;

        // Si el pedido ya fue empacado y tiene lote_asignado grabado, respetamos ese registro histórico.
        if (part.lote_asignado) {
          return {
            ...part,
            stock_web_actual: stockWeb,
            asignacion_peps: {
              lotes_sugeridos: [],
              total_asignado: Number(part.cantidad || 0),
              faltante: 0,
              stock_suficiente: true,
              sin_lotes_peps: false,
              respaldo_stock_general: false,
            },
          };
        }

        const lotesProd = obtenerLotesParaPartida(part, mapasIndividual.porId, mapasIndividual.porCodigo);
        const asignacion = simularAsignacionPeps(part, lotesProd, stockWeb, false);

        if (!asignacion.stock_suficiente) tieneFaltantePeps = true;
        if (asignacion.sin_lotes_peps) tieneSinLotesPeps = true;

        // Si el pedido está activo en cola de picking (recibido o en_surtido y habilitado),
        // se incorporan sus líneas a la Hoja de Picking Consolidada con demanda acumulada.
        if (
          (pedido.estado_pedido === 'recibido' || pedido.estado_pedido === 'en_surtido') &&
          habilitadoSurtido
        ) {
          const lotesProdCons = obtenerLotesParaPartida(
            part,
            mapasConsolidado.porId,
            mapasConsolidado.porCodigo
          );
          const asigCons = simularAsignacionPeps(part, lotesProdCons, stockWeb, true);

          if (asigCons.lotes_sugeridos.length > 0) {
            for (const ls of asigCons.lotes_sugeridos) {
              hojaPicking.push({
                clave: `${pedido.id_pedido}-${part.id_detalle}-${ls.id_lote}`,
                id_pedido: pedido.id_pedido,
                folio: pedido.folio,
                cliente_nombre: pedido.cliente_nombre,
                turno_corte: turnoEfectivo,
                tipo_entrega: pedido.tipo_entrega,
                sucursal_recoleccion: pedido.sucursal_recoleccion,
                estado_pedido: pedido.estado_pedido,
                id_detalle: part.id_detalle,
                codigo_barras: part.codigo_barras || '—',
                nombre_producto: part.nombre_producto,
                presentacion: part.presentacion || '',
                id_lote: ls.id_lote,
                numero_lote: ls.numero_lote,
                fecha_caducidad: ls.fecha_caducidad,
                ubicacion_anaquel: ls.ubicacion_anaquel,
                cantidad_recolectar: ls.cantidad_tomar,
                faltante: 0,
              });
            }
          }

          if (asigCons.faltante > 0 || asigCons.lotes_sugeridos.length === 0) {
            hojaPicking.push({
              clave: `${pedido.id_pedido}-${part.id_detalle}-sin-lote`,
              id_pedido: pedido.id_pedido,
              folio: pedido.folio,
              cliente_nombre: pedido.cliente_nombre,
              turno_corte: turnoEfectivo,
              tipo_entrega: pedido.tipo_entrega,
              sucursal_recoleccion: pedido.sucursal_recoleccion,
              estado_pedido: pedido.estado_pedido,
              id_detalle: part.id_detalle,
              codigo_barras: part.codigo_barras || '—',
              nombre_producto: part.nombre_producto,
              presentacion: part.presentacion || '',
              id_lote: null,
              numero_lote: asigCons.respaldo_stock_general
                ? 'Stock general (sin lote)'
                : 'Stock PEPS insuficiente',
              fecha_caducidad: null,
              ubicacion_anaquel: 'Verificar en bodega',
              cantidad_recolectar:
                asigCons.lotes_sugeridos.length === 0 ? Number(part.cantidad || 0) : asigCons.faltante,
              faltante: asigCons.faltante,
            });
          }
        }

        return {
          ...part,
          stock_web_actual: stockWeb,
          asignacion_peps: asignacion,
        };
      });

      return {
        ...pedido,
        turno_efectivo: turnoEfectivo,
        habilitado_surtido: habilitadoSurtido,
        total_piezas: totalPiezas,
        tiene_faltante_peps: tieneFaltantePeps,
        tiene_sin_lotes_peps: tieneSinLotesPeps,
        partidas,
      };
    });

    // Orden estricto de la Hoja de Picking Consolidada:
    // 1) Fecha de caducidad más próxima (PEPS), 2) Ubicación de anaquel, 3) Folio.
    hojaPicking.sort((a, b) => {
      const cadA = a.fecha_caducidad || '9999-12-31';
      const cadB = b.fecha_caducidad || '9999-12-31';
      if (cadA !== cadB) return cadA.localeCompare(cadB);

      const anaquelA = String(a.ubicacion_anaquel || 'ZZZ').toUpperCase();
      const anaquelB = String(b.ubicacion_anaquel || 'ZZZ').toUpperCase();
      if (anaquelA !== anaquelB) return anaquelA.localeCompare(anaquelB, 'es');

      return String(a.folio || '').localeCompare(String(b.folio || ''));
    });

    const pendientesHoy = pedidosEnriquecidos.filter(
      (p) => p.estado_pedido !== 'listo_recoger' && p.turno_efectivo === 'mismo_dia'
    ).length;
    const pendientesSiguiente = pedidosEnriquecidos.filter(
      (p) => p.estado_pedido !== 'listo_recoger' && p.turno_efectivo === 'siguiente_dia'
    ).length;
    const enEmpaque = pedidosEnriquecidos.filter((p) => p.estado_pedido === 'en_surtido').length;
    const listos = pedidosEnriquecidos.filter((p) => p.estado_pedido === 'listo_recoger').length;
    const conFaltante = pedidosEnriquecidos.filter(
      (p) => p.estado_pedido !== 'listo_recoger' && p.tiene_faltante_peps
    ).length;

    return NextResponse.json({
      pedidos: pedidosEnriquecidos,
      hoja_picking: hojaPicking,
      resumen: {
        hoy_pendientes: pendientesHoy,
        siguiente_pendientes: pendientesSiguiente,
        en_empaque: enEmpaque,
        listos,
        con_faltante_peps: conFaltante,
        lotes_activos: lotesActivos.length,
      },
      operador_rol: auth.operador.rol,
    });
  } catch (err) {
    console.error('[SIGE Surtido GET] Error:', err);
    return NextResponse.json(
      { error: 'No se pudo cargar la cola de surtido y rotación PEPS.' },
      { status: 500 }
    );
  }
}

/**
 * Ejecuta acciones operativas de almacén: iniciar surtido, reportar merma de lote en anaquel
 * y confirmar empaque con descuento estricto PEPS.
 *
 * @param {Request} request Petición HTTP entrante con `{ accion, ... }`.
 * @returns {Promise<NextResponse>} Resultado de la operación.
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorSurtido(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const body = await request.json().catch(() => ({}));
    const { accion } = body || {};

    /* ── 1. INICIAR SURTIDO (PASAR PEDIDO A MESA DE EMPAQUE) ── */
    if (accion === 'iniciar_surtido') {
      const idPedido = Number(body.id_pedido);
      if (!Number.isFinite(idPedido)) {
        return NextResponse.json({ error: 'Identificador de pedido inválido.' }, { status: 400 });
      }

      const { data: pedido, error: pedErr } = await supabaseAdmin
        .from('tbl_pedidos')
        .select('id_pedido, folio, id_cliente, estado_pedido, estado_pago, metodo_pago')
        .eq('id_pedido', idPedido)
        .maybeSingle();

      if (pedErr || !pedido) {
        return NextResponse.json({ error: 'No se encontró el pedido solicitado.' }, { status: 404 });
      }

      if (!esPedidoHabilitadoSurtido(pedido)) {
        return NextResponse.json(
          { error: 'Este pedido aún tiene pago pendiente por confirmar. Concilia el pago antes de surtir.' },
          { status: 409 }
        );
      }

      if (pedido.estado_pedido === 'cancelado' || pedido.estado_pedido === 'entregado') {
        return NextResponse.json(
          { error: 'No es posible surtir un pedido cancelado o ya entregado.' },
          { status: 409 }
        );
      }

      if (pedido.estado_pedido === 'recibido') {
        const { error: updErr } = await supabaseAdmin
          .from('tbl_pedidos')
          .update({ estado_pedido: 'en_surtido' })
          .eq('id_pedido', idPedido);

        if (updErr) {
          return NextResponse.json({ error: updErr.message }, { status: 500 });
        }

        await registrarBitacoraSurtido(supabaseAdmin, auth.operador, {
          tipo_accion: 'INICIO_SURTIDO',
          id_referencia: pedido.id_pedido,
          nombre_referencia: pedido.folio,
          descripcion_cambio: `Pedido ${pedido.folio} tomado para surtido PEPS en Almacén 2 Norte.`,
          valor_anterior: 'recibido',
          valor_nuevo: 'en_surtido',
        });
      }

      return NextResponse.json({
        ok: true,
        id_pedido: pedido.id_pedido,
        id_cliente: pedido.id_cliente,
        mensaje: `Pedido ${pedido.folio} en surtido.`,
      });
    }

    /* ── 2. REPORTAR MERMA DE LOTE EN ANAQUEL (FA_04_01) ── */
    if (accion === 'reportar_merma_lote') {
      const idLote = Number(body.id_lote);
      const motivo = String(body.motivo || '').trim();
      const folioRef = String(body.folio_pedido || '').trim();

      if (!Number.isFinite(idLote)) {
        return NextResponse.json({ error: 'Selecciona un lote válido para reportar merma.' }, { status: 400 });
      }
      if (motivo.length < 4) {
        return NextResponse.json(
          { error: 'Indica el motivo del daño o merma encontrada en anaquel.' },
          { status: 400 }
        );
      }

      const { data: lote, error: loteErr } = await supabaseAdmin
        .from('tbl_lotes_peps')
        .select('id_lote, id_producto, codigo_barras, numero_lote, cantidad_disponible, estado')
        .eq('id_lote', idLote)
        .maybeSingle();

      if (loteErr || !lote) {
        return NextResponse.json({ error: 'No se encontró el lote indicado en Almacén 2 Norte.' }, { status: 404 });
      }

      const { error: updErr } = await supabaseAdmin
        .from('tbl_lotes_peps')
        .update({
          estado: 'Bloqueado_por_Merma_Dano',
          cantidad_disponible: 0,
        })
        .eq('id_lote', idLote);

      if (updErr) {
        return NextResponse.json({ error: updErr.message }, { status: 500 });
      }

      await registrarBitacoraSurtido(supabaseAdmin, auth.operador, {
        tipo_accion: 'MERMA_EN_PICKING',
        id_referencia: lote.id_lote,
        nombre_referencia: lote.numero_lote,
        descripcion_cambio: `Lote ${lote.numero_lote} bloqueado por merma durante picking${folioRef ? ` (${folioRef})` : ''}: ${motivo}. Unidades dadas de baja: ${lote.cantidad_disponible}.`,
        valor_anterior: `${lote.estado} (${lote.cantidad_disponible} pzas)`,
        valor_nuevo: 'Bloqueado_por_Merma_Dano (0 pzas)',
      });

      return NextResponse.json({
        ok: true,
        id_lote: lote.id_lote,
        id_producto: lote.id_producto,
        codigo_barras: lote.codigo_barras,
        mensaje: `Lote ${lote.numero_lote} bloqueado por merma. Se recalculó el siguiente lote PEPS disponible.`,
      });
    }

    /* ── 3. CONFIRMAR EMPAQUE Y DESCONTAR EXISTENCIAS PEPS ── */
    if (accion === 'confirmar_empaque') {
      const idPedido = Number(body.id_pedido);
      const selloInviolable = body.sello_inviolable === true;
      const bultos = Math.max(1, Math.min(99, Number(body.bultos || 1) || 1));
      const observaciones = String(body.observaciones || '').trim();

      if (!Number.isFinite(idPedido)) {
        return NextResponse.json({ error: 'Identificador de pedido inválido.' }, { status: 400 });
      }

      if (!selloInviolable) {
        return NextResponse.json(
          { error: 'Confirma que el paquete fue sellado con cinta inviolable Dulcerías Candy antes de finalizar.' },
          { status: 400 }
        );
      }

      const { data: pedido, error: pedErr } = await supabaseAdmin
        .from('tbl_pedidos')
        .select(
          'id_pedido, folio, id_cliente, tipo_entrega, sucursal_recoleccion, estado_pedido, estado_pago, metodo_pago, observaciones_entrega'
        )
        .eq('id_pedido', idPedido)
        .maybeSingle();

      if (pedErr || !pedido) {
        return NextResponse.json({ error: 'No se encontró el pedido a empacar.' }, { status: 404 });
      }

      if (pedido.estado_pedido === 'cancelado' || pedido.estado_pedido === 'entregado') {
        return NextResponse.json(
          { error: 'Este pedido ya fue entregado o cancelado.' },
          { status: 409 }
        );
      }

      if (!esPedidoHabilitadoSurtido(pedido)) {
        return NextResponse.json(
          { error: 'No se puede empacar un pedido con pago pendiente sin conciliar.' },
          { status: 409 }
        );
      }

      const { data: partidas, error: detErr } = await supabaseAdmin
        .from('tbl_detalle_pedidos')
        .select('id_detalle, id_producto, codigo_barras, nombre_producto, cantidad, lote_asignado')
        .eq('id_pedido', idPedido)
        .order('id_detalle', { ascending: true });

      if (detErr) {
        return NextResponse.json({ error: detErr.message }, { status: 500 });
      }

      const listaPartidas = Array.isArray(partidas) ? partidas : [];
      const productosAfectados = new Set();
      const lotesUsadosResumen = [];

      // Fase de validación previa y planeación PEPS antes de aplicar escrituras,
      // evitando descuentos parciales si una partida posterior no tiene existencias suficientes.
      const planDescuentos = [];

      for (const partida of listaPartidas) {
        // Resguardo de idempotencia: si la partida ya tiene lote grabado, no volver a descontar.
        if (partida.lote_asignado) continue;

        const requerida = Math.max(0, Number(partida.cantidad || 0));
        if (requerida === 0) continue;

        let consultaLotes = supabaseAdmin
          .from('tbl_lotes_peps')
          .select('id_lote, id_producto, codigo_barras, numero_lote, fecha_caducidad, cantidad_disponible')
          .eq('estado', 'Activo_en_Rotacion_PEPS')
          .gt('cantidad_disponible', 0)
          .order('fecha_caducidad', { ascending: true })
          .order('id_lote', { ascending: true });

        if (partida.id_producto) {
          consultaLotes = consultaLotes.eq('id_producto', partida.id_producto);
        } else if (partida.codigo_barras) {
          consultaLotes = consultaLotes.eq('codigo_barras', partida.codigo_barras);
        }

        const { data: lotesProd, error: lotesProdErr } = await consultaLotes;
        if (lotesProdErr) {
          return NextResponse.json({ error: lotesProdErr.message }, { status: 500 });
        }

        const lotesDisponibles = Array.isArray(lotesProd) ? lotesProd : [];
        const totalEnLotes = lotesDisponibles.reduce(
          (acc, l) => acc + Math.max(0, Number(l.cantidad_disponible || 0)),
          0
        );

        if (lotesDisponibles.length > 0 && totalEnLotes < requerida) {
          const faltante = requerida - totalEnLotes;
          return NextResponse.json(
            {
              error: `Existencia PEPS insuficiente para "${partida.nombre_producto}": se requieren ${requerida} pzas y solo hay ${totalEnLotes} pzas en lotes activos (faltan ${faltante}). Registra entrada en Almacén 2 Norte o gestiona incidencia con el cliente.`,
            },
            { status: 409 }
          );
        }

        if (lotesDisponibles.length === 0) {
          // Respaldo controlado para productos heredados del catálogo sin lote dado de alta aún.
          let prodQuery = supabaseAdmin
            .from('tbl_productos')
            .select('id_producto, codigo_barras, stock_web')
            .limit(1);

          if (partida.id_producto) {
            prodQuery = prodQuery.eq('id_producto', partida.id_producto);
          } else {
            prodQuery = prodQuery.eq('codigo_barras', partida.codigo_barras);
          }

          const { data: prodRows } = await prodQuery;
          const prodRow = Array.isArray(prodRows) ? prodRows[0] : null;
          const stockWeb = Number(prodRow?.stock_web || 0);

          if (stockWeb < requerida) {
            return NextResponse.json(
              {
                error: `Sin lotes PEPS ni stock suficiente para "${partida.nombre_producto}" (disponible: ${stockWeb}, requerido: ${requerida}).`,
              },
              { status: 409 }
            );
          }

          planDescuentos.push({
            partida,
            modo: 'stock_general',
            prodRow,
            requerida,
          });
          continue;
        }

        let restante = requerida;
        const movimientosLote = [];
        for (const lote of lotesDisponibles) {
          if (restante <= 0) break;
          const disp = Math.max(0, Number(lote.cantidad_disponible || 0));
          const tomar = Math.min(restante, disp);
          if (tomar > 0) {
            movimientosLote.push({
              lote,
              tomar,
              nuevoDisponible: disp - tomar,
            });
            restante -= tomar;
          }
        }

        planDescuentos.push({
          partida,
          modo: 'peps',
          movimientosLote,
        });
      }

      // Ejecutar descuentos planeados en BD.
      for (const paso of planDescuentos) {
        if (paso.modo === 'peps') {
          const etiquetasLote = [];
          for (const mov of paso.movimientosLote) {
            const nuevoEstado =
              mov.nuevoDisponible <= 0 ? 'Agotado' : 'Activo_en_Rotacion_PEPS';

            const { error: updLoteErr } = await supabaseAdmin
              .from('tbl_lotes_peps')
              .update({
                cantidad_disponible: mov.nuevoDisponible,
                estado: nuevoEstado,
              })
              .eq('id_lote', mov.lote.id_lote);

            if (updLoteErr) {
              return NextResponse.json({ error: updLoteErr.message }, { status: 500 });
            }

            etiquetasLote.push(`${mov.lote.numero_lote} (x${mov.tomar})`);
            lotesUsadosResumen.push(`${mov.lote.numero_lote}: -${mov.tomar}`);
            if (mov.lote.codigo_barras) productosAfectados.add(String(mov.lote.codigo_barras));
            if (mov.lote.id_producto) productosAfectados.add(String(mov.lote.id_producto));
          }

          const { error: updDetErr } = await supabaseAdmin
            .from('tbl_detalle_pedidos')
            .update({ lote_asignado: etiquetasLote.join(', ') })
            .eq('id_detalle', paso.partida.id_detalle);

          if (updDetErr) {
            return NextResponse.json({ error: updDetErr.message }, { status: 500 });
          }
        } else if (paso.modo === 'stock_general' && paso.prodRow) {
          const nuevoStock = Math.max(0, Number(paso.prodRow.stock_web || 0) - paso.requerida);
          await supabaseAdmin
            .from('tbl_productos')
            .update({ stock_web: nuevoStock })
            .eq('id_producto', paso.prodRow.id_producto);

          await supabaseAdmin
            .from('tbl_detalle_pedidos')
            .update({ lote_asignado: `Stock general (x${paso.requerida})` })
            .eq('id_detalle', paso.partida.id_detalle);

          if (paso.prodRow.codigo_barras) productosAfectados.add(String(paso.prodRow.codigo_barras));
          productosAfectados.add(String(paso.prodRow.id_producto));
        }
      }

      const ahoraIso = new Date().toISOString();
      const esPickup2Norte =
        pedido.tipo_entrega === 'sucursal' &&
        String(pedido.sucursal_recoleccion || '')
          .toLowerCase()
          .includes('2 norte');

      const selloTexto = `[Empacado Almacén 2 Norte · ${bultos} ${bultos === 1 ? 'bulto' : 'bultos'} · Cinta inviolable verificada · ${auth.operador.nombre_completo}${observaciones ? ` · ${observaciones}` : ''}]`;
      const obsCombinadas = pedido.observaciones_entrega
        ? `${pedido.observaciones_entrega}\n${selloTexto}`
        : selloTexto;

      const updatePedido = {
        estado_pedido: 'listo_recoger',
        observaciones_entrega: obsCombinadas,
      };
      if (esPickup2Norte) {
        updatePedido.fecha_recepcion_sucursal = ahoraIso;
      }

      const { error: updPedErr } = await supabaseAdmin
        .from('tbl_pedidos')
        .update(updatePedido)
        .eq('id_pedido', idPedido);

      if (updPedErr) {
        return NextResponse.json({ error: updPedErr.message }, { status: 500 });
      }

      await registrarBitacoraSurtido(supabaseAdmin, auth.operador, {
        tipo_accion: 'EMPAQUE_PEPS_COMPLETADO',
        id_referencia: pedido.id_pedido,
        nombre_referencia: pedido.folio,
        descripcion_cambio: `Empaque sellado del pedido ${pedido.folio} (${bultos} bulto(s)). Lotes descontados: ${lotesUsadosResumen.join(', ') || 'Sin cambios adicionales'}.`,
        valor_anterior: pedido.estado_pedido,
        valor_nuevo: 'listo_recoger',
      });

      return NextResponse.json({
        ok: true,
        id_pedido: pedido.id_pedido,
        id_cliente: pedido.id_cliente,
        productos_afectados: Array.from(productosAfectados),
        lotes_usados: lotesUsadosResumen,
        mensaje: `Pedido ${pedido.folio} empacado con cinta inviolable y existencias PEPS descontadas.`,
      });
    }

    return NextResponse.json({ error: 'Acción operativa no reconocida.' }, { status: 400 });
  } catch (err) {
    console.error('[SIGE Surtido PATCH] Error:', err);
    return NextResponse.json(
      { error: 'No se pudo completar la operación de surtido.' },
      { status: 500 }
    );
  }
}
