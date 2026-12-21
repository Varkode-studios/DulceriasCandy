/**
 * @module src/app/api/checkout/route
 * @description API Route del Front-Office encargada de validar existencias y registrar pedidos
 * de la Tienda en Línea de Dulcerías Candy (`POST /api/checkout`).
 *
 * Seguridad y reglas de negocio aplicadas en servidor:
 * - **Validación estricta de stock (`RN_S08`):** antes de registrar el pedido o descontar saldo,
 *   consulta en una sola query las existencias reales en `tbl_productos` y devuelve `409 Conflict`
 *   con detalle estructurado `{ error, agotados, insuficientes }` si algún artículo está inactivo,
 *   despublicado, agotado (`stock_web <= 0`) o con existencia menor a la cantidad solicitada.
 * - **Recálculo íntegro en servidor:** precios unitarios, promociones vigentes (`descuento_inicio`
 *   / `descuento_fin`), descuento por mayoreo (5% desde 5 piezas), beneficios Candy Plus
 *   (`tbl_config_clientes`) y aplicación de `saldo_a_favor` (`RN_03_03`) se calculan en servidor
 *   para impedir manipulación de montos desde el navegador.
 * - **Login forzoso (`RN_03_02` / `RN_S02`):** exige sesión autenticada del comprador vía
 *   `Authorization: Bearer <token>` (y bloquea cuentas desactivadas `activo === false`).
 * - **Efectivo restringido:** pago en efectivo permitido solo al recoger en sucursal.
 * - **Corte operativo 16:30 hrs** (`America/Mexico_City`, Puebla): antes -> `'mismo_dia'`,
 *   a partir de las 16:30 -> `'dia_siguiente'`.
 * - **Seguridad de tarjetas:** jamás almacena PAN completo ni CVV; solo marca y últimos 4 dígitos.
 * - **Click & Collect (`RN_05_01` / `RN_05_02`):** genera folio (`CND-YYMMDD-XXXX`) y código QR.
 *
 * Tablas de Supabase involucradas:
 * - Lectura: `tbl_productos`, `tbl_clientes`, `tbl_config_clientes`, `tbl_pedidos`.
 * - Escritura: `tbl_pedidos`, `tbl_detalle_pedidos`, `tbl_clientes`, `tbl_movimientos_saldo`.
 */
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { enviarCorreoConfirmacionPedido } from '@/lib/email/correoConfirmacionPedido';
import { evaluarCupon, normalizarCodigoCupon } from '@/lib/cupones';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Reglas comerciales base de envío y ahorro por volumen en checkout. */
const CONFIG_ENVIO = {
  costoEnvio: 59,
  envioGratisDesde: null,
  piezasParaDescuento: 5,
  descuentoPorProducto: 0.05,
};

/**
 * Instancia el cliente privilegiado (Service Role) de Supabase para validar existencias,
 * consultar saldo real del cliente y persistir el pedido de forma segura en servidor.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente Supabase en modo servidor.
 * @throws {Error} Si faltan las variables de entorno de Supabase.
 */
function getSupabaseCheckoutAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !key) {
    throw new Error('Faltan credenciales de Supabase en .env.local.');
  }

  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Identifica la red emisora de la tarjeta (`'amex'`, `'visa'`, `'mc'`) únicamente a partir de sus
 * primeros dígitos (BIN) sin persistir el número completo.
 *
 * @param {string} [num=''] - Número de tarjeta ingresado (con o sin espacios/guiones).
 * @returns {'amex'|'visa'|'mc'|''} Código corto de marca o cadena vacía si no coincide.
 */
function detectarMarcaTarjeta(num = '') {
  const n = String(num).replace(/\D/g, '');
  if (/^3[47]/.test(n)) return 'amex';
  if (/^4/.test(n)) return 'visa';
  if (/^(5[1-5]|2[2-7])/.test(n)) return 'mc';
  return '';
}

/**
 * Calcula el turno de surtido operativo según la regla del corte de las **16:30 hrs**
 * en zona horaria `America/Mexico_City` (Puebla, Pue.).
 *
 * @returns {'mismo_dia'|'siguiente_dia'} Turno asignado al pedido para Almacén 2 Norte.
 */
function calcularTurnoSurtido() {
  const partes = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Mexico_City',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const hora = Number(partes.find((p) => p.type === 'hour')?.value || 0);
  const minutos = Number(partes.find((p) => p.type === 'minute')?.value || 0);
  return hora > 16 || (hora === 16 && minutos >= 30) ? 'siguiente_dia' : 'mismo_dia';
}

/**
 * Genera un folio comercial legible con fecha de Puebla (`YYMMDD`) y sufijo aleatorio de 4 dígitos
 * (ej. `CND-261208-4821`).
 *
 * @returns {string} Folio único del pedido.
 */
function generarFolio() {
  const hoy = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
  })
    .format(new Date())
    .replace(/-/g, '');
  const sufijo = Math.floor(1000 + Math.random() * 9000);
  return `CND-${hoy}-${sufijo}`;
}

/**
 * Consulta en una sola query los registros de `tbl_productos` correspondientes a las líneas
 * del carrito para validar existencias reales y precios vigentes sin descargar todo el catálogo.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase - Cliente Supabase servidor.
 * @param {Array<Object>} lineas - Partidas solicitadas desde el carrito.
 * @returns {Promise<Array<Object>>} Registros reales encontrados en `tbl_productos`.
 */
async function consultarProductosLineas(supabase, lineas) {
  const idsNumericos = new Set();
  const codigos = new Set();

  for (const item of lineas) {
    const idDb = Number(item.id_db || item.id_producto || 0);
    if (Number.isSafeInteger(idDb) && idDb > 0 && idDb <= 2147483647) {
      idsNumericos.add(idDb);
    }
    const cod = String(item.id || item.codigo_barras || '')
      .trim()
      .replace(/[,()"'\\]/g, '');
    if (cod) {
      codigos.add(cod);
      if (/^\d+$/.test(cod)) {
        const num = Number(cod);
        if (Number.isSafeInteger(num) && num > 0 && num <= 2147483647) {
          idsNumericos.add(num);
        }
      }
    }
  }

  const filtrosOr = [];
  if (idsNumericos.size > 0) {
    filtrosOr.push(`id_producto.in.(${Array.from(idsNumericos).join(',')})`);
  }
  if (codigos.size > 0) {
    const escapados = Array.from(codigos)
      .map((c) => `"${c}"`)
      .join(',');
    filtrosOr.push(`codigo_barras.in.(${escapados})`);
  }

  if (filtrosOr.length === 0) return [];

  const { data: prodsDB, error } = await supabase
    .from('tbl_productos')
    .select(
      'id_producto, codigo_barras, nombre_dulce, presentacion, precio_unitario, porcentaje_descuento, descuento_inicio, descuento_fin, stock_web, tope_maximo_compra, activo, publicado_web, es_transaccional, imagen_url'
    )
    .or(filtrosOr.join(','));

  if (error) {
    throw new Error('No fue posible validar el inventario actual: ' + error.message);
  }

  return prodsDB || [];
}

/**
 * Registra un nuevo pedido de la Tienda en Línea tras revalidar existencias reales en Supabase:
 * 1. Verifica autenticación del comprador (`RN_03_02`), datos obligatorios y líneas válidas.
 * 2. Revalida stock real (`stock_web`, `activo`, `publicado_web`) y responde `409 Conflict`
 *    con `{ error, agotados, insuficientes }` si algún producto no alcanza o se agotó.
 * 3. Recalcula precios, promociones vigentes, -5% por volumen, Candy Plus y `saldo_a_favor`.
 * 4. Inserta `tbl_pedidos`, `tbl_detalle_pedidos`, actualiza `tbl_clientes` y registra
 *    movimiento en `tbl_movimientos_saldo` si se aplicó saldo a favor.
 *
 * @param {Request} request - Petición HTTP JSON con `{ cliente, metodo, lineas, tarjeta, usar_saldo }`.
 * @returns {Promise<NextResponse>} JSON con `{ folio, codigo_qr, turno_surtido, metodoFinal, marca, ultimos, subioAPlus, nuevoSaldo }` o error HTTP (`400`, `401`, `403`, `409`, `500`).
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { cliente, metodo, lineas, tarjeta, usar_saldo, cupon_codigo } = body || {};

    if (!cliente?.nombre || !cliente?.correo || !cliente?.tel) {
      return NextResponse.json(
        { error: 'Faltan datos obligatorios del cliente.' },
        { status: 400 }
      );
    }

    if (!Array.isArray(lineas) || lineas.length === 0) {
      return NextResponse.json(
        { error: 'Tu pedido no contiene productos.' },
        { status: 400 }
      );
    }

    if (metodo === 'efectivo' && cliente.tipo !== 'sucursal') {
      return NextResponse.json(
        { error: 'El pago en efectivo solo está disponible al recoger en sucursal.' },
        { status: 400 }
      );
    }

    const supabase = getSupabaseCheckoutAdmin();

    // Autenticación del comprador vía Bearer JWT (RN_03_02 / RN_S02)
    const authHeader = request.headers.get('authorization') || '';
    let idClienteAutenticado = null;

    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const { data: userRes, error: authErr } = await supabase.auth.getUser(token);
      if (authErr || !userRes?.user) {
        return NextResponse.json(
          { error: 'Tu sesión expiró. Inicia sesión nuevamente para confirmar tu compra.' },
          { status: 401 }
        );
      }
      idClienteAutenticado = userRes.user.id;
    } else if (body?.id_cliente) {
      return NextResponse.json(
        { error: 'Inicia sesión nuevamente para confirmar tu pedido de forma segura.' },
        { status: 401 }
      );
    } else {
      return NextResponse.json(
        { error: 'Debes iniciar sesión o crear tu cuenta para finalizar tu compra.' },
        { status: 401 }
      );
    }

    // Consultas en paralelo: existencias reales de las líneas + expediente cliente + reglas Candy Plus
    const [prodsDB, cliRes, cfgRes] = await Promise.all([
      consultarProductosLineas(supabase, lineas),
      supabase
        .from('tbl_clientes')
        .select('id_cliente, saldo_a_favor, es_miembro_plus, activo')
        .eq('id_cliente', idClienteAutenticado)
        .maybeSingle(),
      supabase.from('tbl_config_clientes').select('*').eq('id', 1).maybeSingle(),
    ]);

    const clienteDB = cliRes.data;
    if (clienteDB?.activo === false) {
      return NextResponse.json(
        { error: 'Tu cuenta fue desactivada. Contáctanos por WhatsApp para recibir apoyo.' },
        { status: 403 }
      );
    }

    const configPlus = cfgRes.data || {
      plus_min_pedidos: 10,
      plus_min_monto: 5000,
      plus_envio_gratis: true,
      plus_envio_gratis_minimo: 400,
      plus_descuento_pct: 0,
    };

    // Indexado O(1) de productos consultados por código y por id_producto
    const mapaPorId = new Map();
    const mapaPorCod = new Map();
    for (const p of prodsDB) {
      mapaPorId.set(Number(p.id_producto), p);
      if (p.codigo_barras) {
        mapaPorCod.set(String(p.codigo_barras).trim(), p);
      }
    }

    // Consolidar posibles líneas repetidas por el mismo producto para evitar evadir el límite de stock
    const lineasConsolidadas = new Map();
    for (const item of lineas) {
      const claveLinea = String(item.id || item.codigo_barras || item.id_db || '').trim();
      if (!claveLinea) continue;
      const cant = Math.max(1, Math.round(Number(item.cant || item.cantidad || 0)));
      const previo = lineasConsolidadas.get(claveLinea);
      if (previo) {
        previo.cant += cant;
      } else {
        lineasConsolidadas.set(claveLinea, { ...item, id: claveLinea, cant });
      }
    }

    const ahora = new Date();
    const agotados = [];
    const insuficientes = [];
    let subtotal = 0;
    let descuentoMayoreo = 0;
    const detalleInsertar = [];

    for (const item of lineasConsolidadas.values()) {
      const cantidad = item.cant;
      const idDbNum = Number(item.id_db || item.id_producto || 0);
      const prodDB =
        mapaPorCod.get(String(item.id).trim()) ||
        (idDbNum > 0 ? mapaPorId.get(idDbNum) : null) ||
        (/^\d+$/.test(String(item.id)) ? mapaPorId.get(Number(item.id)) : null) ||
        null;

      const stockReal = prodDB ? Math.max(0, Number(prodDB.stock_web || 0)) : 0;
      const activoWeb = Boolean(
        prodDB &&
          prodDB.activo !== false &&
          prodDB.publicado_web !== false &&
          prodDB.es_transaccional !== false
      );
      const nombreVisible = prodDB?.nombre_dulce || String(item.nombre || 'Producto');
      const codigoReal = prodDB ? String(prodDB.codigo_barras || prodDB.id_producto) : String(item.id);

      // Validación estricta: agotado/inactivo o stock insuficiente bloquea el pago con 409 Conflict
      if (!activoWeb || stockReal <= 0) {
        agotados.push({
          id: String(item.id),
          id_producto: prodDB?.id_producto ?? null,
          codigo_barras: codigoReal,
          nombre: nombreVisible,
          stock_disponible: 0,
          cantidad_solicitada: cantidad,
        });
        continue;
      }

      if (cantidad > stockReal) {
        insuficientes.push({
          id: String(item.id),
          id_producto: prodDB.id_producto,
          codigo_barras: codigoReal,
          nombre: nombreVisible,
          stock_disponible: stockReal,
          cantidad_solicitada: cantidad,
        });
        continue;
      }

      let descPct = Number(prodDB.porcentaje_descuento || 0);
      if (descPct > 0) {
        const inicio = prodDB.descuento_inicio ? new Date(prodDB.descuento_inicio) : null;
        const fin = prodDB.descuento_fin ? new Date(prodDB.descuento_fin) : null;
        if ((inicio && ahora < inicio) || (fin && ahora > fin)) {
          descPct = 0;
        }
      }

      const base = Number(prodDB.precio_unitario || 0);
      const precioUnitario =
        descPct > 0 ? Number((base * (1 - descPct / 100)).toFixed(2)) : base;

      const bruto = Number((precioUnitario * cantidad).toFixed(2));
      const aplica5 = cantidad >= CONFIG_ENVIO.piezasParaDescuento;
      const ahorro = aplica5 ? Number((bruto * CONFIG_ENVIO.descuentoPorProducto).toFixed(2)) : 0;
      const neto = Number((bruto - ahorro).toFixed(2));

      subtotal += bruto;
      descuentoMayoreo += ahorro;

      detalleInsertar.push({
        id_producto: prodDB.id_producto,
        codigo_barras: codigoReal,
        nombre_producto: nombreVisible,
        presentacion: prodDB.presentacion || String(item.unidad || 'Pieza'),
        cantidad,
        precio_unitario: precioUnitario,
        aplica_descuento_5: aplica5,
        descuento_linea: ahorro,
        subtotal_linea: neto,
        lote_asignado: null,
      });
    }

    if (agotados.length > 0 || insuficientes.length > 0) {
      const partesMsg = [];
      if (agotados.length === 1) {
        partesMsg.push(`"${agotados[0].nombre}" se agotó`);
      } else if (agotados.length > 1) {
        partesMsg.push(`${agotados.length} productos se agotaron`);
      }
      if (insuficientes.length === 1) {
        partesMsg.push(
          `de "${insuficientes[0].nombre}" solo quedan ${insuficientes[0].stock_disponible} disponibles`
        );
      } else if (insuficientes.length > 1) {
        partesMsg.push(`${insuficientes.length} productos tienen existencias limitadas`);
      }

      return NextResponse.json(
        {
          error: `Actualiza tu carrito antes de continuar: ${partesMsg.join(' y ')}.`,
          agotados,
          insuficientes,
        },
        { status: 409 }
      );
    }

    const totalProductos = Number((subtotal - descuentoMayoreo).toFixed(2));
    const esPlus = Boolean(clienteDB?.es_miembro_plus);
    const pctPlus = esPlus ? Number(configPlus.plus_descuento_pct || 0) : 0;
    const descuentoPlus =
      pctPlus > 0 ? Number((totalProductos * (pctPlus / 100)).toFixed(2)) : 0;
    const basePostDescuentos = Math.max(0, Number((totalProductos - descuentoPlus).toFixed(2)));

    const aplicaEnvioGratisPlus = Boolean(
      cliente.tipo === 'domicilio' &&
        esPlus &&
        configPlus.plus_envio_gratis &&
        basePostDescuentos >= Number(configPlus.plus_envio_gratis_minimo || 400)
    );
    const aplicaEnvioGratisBase =
      CONFIG_ENVIO.envioGratisDesde !== null &&
      basePostDescuentos >= CONFIG_ENVIO.envioGratisDesde;
    let costoEnvio =
      cliente.tipo === 'sucursal' || aplicaEnvioGratisPlus || aplicaEnvioGratisBase
        ? 0
        : CONFIG_ENVIO.costoEnvio;

    // Validación y recálculo autoritativo de cupón promocional en servidor (vigencia 23:59:59 hrs Puebla)
    let cuponAplicadoDB = null;
    let cuponCodigoFinal = null;
    let descuentoCupon = 0;

    const codigoCuponLimpio = normalizarCodigoCupon(cupon_codigo);
    if (codigoCuponLimpio) {
      const { data: cuponRow, error: errCupon } = await supabase
        .from('tbl_cupones')
        .select('*')
        .eq('codigo', codigoCuponLimpio)
        .maybeSingle();

      if (errCupon) {
        return NextResponse.json(
          { error: 'No se pudo validar el cupón promocional en este momento.' },
          { status: 500 }
        );
      }

      const evalCupon = evaluarCupon(cuponRow, {
        baseProductos: basePostDescuentos,
        costoEnvio,
        esMiembroPlus: esPlus,
        tipoEntrega: cliente.tipo === 'sucursal' ? 'sucursal' : 'domicilio',
      });

      if (!evalCupon.valido) {
        return NextResponse.json(
          { error: evalCupon.error || 'El cupón ingresado no es válido.' },
          { status: 400 }
        );
      }

      cuponAplicadoDB = cuponRow;
      cuponCodigoFinal = cuponRow.codigo;
      descuentoCupon = evalCupon.descuento_cupon;
      if (evalCupon.envio_gratis) {
        costoEnvio = 0;
      }
    }

    const baseTrasCupon = Math.max(0, Number((basePostDescuentos - descuentoCupon).toFixed(2)));
    const totalAntesSaldo = Number((baseTrasCupon + costoEnvio).toFixed(2));
    const saldoAnterior = Math.max(0, Number(clienteDB?.saldo_a_favor || 0));
    const saldoAplicado =
      Boolean(usar_saldo) && saldoAnterior > 0
        ? Number(Math.min(saldoAnterior, totalAntesSaldo).toFixed(2))
        : 0;
    const aPagar = Math.max(0, Number((totalAntesSaldo - saldoAplicado).toFixed(2)));

    const cubiertoConSaldo = aPagar <= 0 && saldoAplicado > 0;
    const metodoFinal = cubiertoConSaldo ? 'saldo_a_favor' : metodo;
    const estadoPagoFinal = cubiertoConSaldo || metodo === 'tarjeta' ? 'pagado' : 'pendiente';

    // Solo conservamos marca y últimos 4 dígitos; jamás almacenamos PAN completo ni CVV
    let marca = null;
    let ultimos = null;
    if (!cubiertoConSaldo && metodo === 'tarjeta' && tarjeta?.num) {
      const soloDig = String(tarjeta.num).replace(/\D/g, '');
      marca = detectarMarcaTarjeta(soloDig) || 'tarjeta';
      ultimos = soloDig.slice(-4);
    }

    const folio = generarFolio();
    const codigoQr = `QR-${folio}`;
    const turnoSurtido = calcularTurnoSurtido();

    const { data: pedidoCreado, error: errorPedido } = await supabase
      .from('tbl_pedidos')
      .insert([
        {
          folio,
          codigo_qr: codigoQr,
          id_cliente: idClienteAutenticado,
          cliente_nombre: cliente.nombre,
          cliente_correo: cliente.correo,
          cliente_telefono: cliente.tel,
          tipo_entrega: cliente.tipo,
          sucursal_recoleccion: cliente.tipo === 'sucursal' ? cliente.sucursal : null,
          direccion_calle: cliente.tipo === 'domicilio' ? cliente.calle : null,
          direccion_colonia: cliente.tipo === 'domicilio' ? cliente.colonia : null,
          direccion_cp: cliente.tipo === 'domicilio' ? cliente.cp : null,
          direccion_referencias: cliente.tipo === 'domicilio' ? cliente.ref || null : null,
          metodo_pago: metodoFinal,
          estado_pago: estadoPagoFinal,
          tarjeta_marca: marca,
          tarjeta_ultimos4: ultimos,
          subtotal: Number(subtotal.toFixed(2)),
          descuento_mayoreo: Number(descuentoMayoreo.toFixed(2)),
          descuento_plus: descuentoPlus,
          envio_gratis_plus: aplicaEnvioGratisPlus,
          cupon_codigo: cuponCodigoFinal,
          descuento_cupon: descuentoCupon,
          saldo_aplicado: saldoAplicado,
          costo_envio: costoEnvio,
          total: aPagar,
          estado_pedido: 'recibido',
          turno_surtido: turnoSurtido,
        },
      ])
      .select('id_pedido, folio, codigo_qr')
      .single();

    if (errorPedido) {
      return NextResponse.json(
        { error: 'No pudimos registrar tu pedido: ' + errorPedido.message },
        { status: 500 }
      );
    }

    const partidasConPedido = detalleInsertar.map((d) => ({
      ...d,
      id_pedido: pedidoCreado.id_pedido,
    }));

    const { error: errorDetalle } = await supabase
      .from('tbl_detalle_pedidos')
      .insert(partidasConPedido);

    if (errorDetalle) {
      return NextResponse.json(
        { error: 'Tu pedido se creó pero hubo un problema guardando el detalle: ' + errorDetalle.message },
        { status: 500 }
      );
    }

    // Incrementar contador de usos del cupón promocional aplicado (best-effort no bloqueante)
    if (cuponAplicadoDB?.id_cupon) {
      try {
        await supabase
          .from('tbl_cupones')
          .update({
            usos_actuales: Number(cuponAplicadoDB.usos_actuales || 0) + 1,
            fecha_actualizacion: new Date().toISOString(),
          })
          .eq('id_cupon', cuponAplicadoDB.id_cupon);
      } catch {
        // No revertir el pedido si falla la actualización de métricas del cupón.
      }
    }

    // Actualizar expediente del cliente, saldo a favor y evaluar ascenso automático a Candy Plus
    let subioAPlus = false;
    const nuevoSaldo =
      saldoAplicado > 0
        ? Number(Math.max(0, saldoAnterior - saldoAplicado).toFixed(2))
        : saldoAnterior;

    const updateCliente = { telefono: cliente.tel };
    if (cliente.tipo === 'domicilio') {
      updateCliente.direccion_calle = cliente.calle || null;
      updateCliente.direccion_colonia = cliente.colonia || null;
      updateCliente.direccion_cp = cliente.cp || null;
      updateCliente.direccion_referencias = cliente.ref || null;
    } else {
      updateCliente.sucursal_preferida = cliente.sucursal || null;
    }
    if (saldoAplicado > 0) {
      updateCliente.saldo_a_favor = nuevoSaldo;
    }

    if (!esPlus) {
      const { data: historial } = await supabase
        .from('tbl_pedidos')
        .select('total, saldo_aplicado, estado_pedido')
        .eq('id_cliente', idClienteAutenticado);

      const validos = (historial || []).filter((p) => {
        const est = String(p.estado_pedido || '').toLowerCase();
        return est !== 'cancelado' && est !== 'rechazado';
      });
      const totalCompras = validos.length;
      const montoAcum = validos.reduce(
        (acc, p) => acc + Number(p.total || 0) + Number(p.saldo_aplicado || 0),
        0
      );

      if (
        totalCompras >= Number(configPlus.plus_min_pedidos || 10) &&
        montoAcum >= Number(configPlus.plus_min_monto || 5000)
      ) {
        updateCliente.es_miembro_plus = true;
        subioAPlus = true;
      }
    }

    await supabase
      .from('tbl_clientes')
      .update(updateCliente)
      .eq('id_cliente', idClienteAutenticado);

    if (saldoAplicado > 0) {
      await supabase.from('tbl_movimientos_saldo').insert([
        {
          id_cliente: idClienteAutenticado,
          tipo: 'cargo',
          motivo: 'uso_en_pedido',
          descripcion: `Aplicado en pedido web ${folio}`,
          monto: saldoAplicado,
          saldo_anterior: saldoAnterior,
          saldo_nuevo: nuevoSaldo,
          folio_pedido: folio,
          registrado_por: 'Cliente Web',
        },
      ]);
    }

    // Enviar correo electrónico transaccional con Folio Único y Código QR embebido (RN_S10)
    const origenSitio =
      request.headers.get('origin') ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      'https://dulceriascandy.com';
    const direccionTexto =
      cliente.tipo === 'domicilio'
        ? [cliente.calle, cliente.colonia, cliente.cp ? `C.P. ${cliente.cp}` : '']
            .filter(Boolean)
            .join(', ')
        : '';

    const correoRes = await enviarCorreoConfirmacionPedido({
      correo: cliente.correo,
      nombre: cliente.nombre,
      folio: pedidoCreado.folio,
      codigoQr: pedidoCreado.codigo_qr,
      tipoEntrega: cliente.tipo,
      sucursal: cliente.sucursal || '',
      direccionTexto,
      turnoSurtido,
      metodoFinal,
      totalPagado: aPagar,
      saldoAplicado,
      items: detalleInsertar,
      urlSitio: origenSitio,
    });

    return NextResponse.json({
      folio: pedidoCreado.folio,
      codigo_qr: pedidoCreado.codigo_qr,
      turno_surtido: turnoSurtido,
      metodoFinal,
      marca,
      ultimos,
      subioAPlus,
      nuevoSaldo,
      cupon_codigo: cuponCodigoFinal,
      descuento_cupon: descuentoCupon,
      correoEnviado: Boolean(correoRes?.enviado),
    });
  } catch (err) {
    console.error('[API Checkout] Error inesperado:', err);
    return NextResponse.json(
      { error: err?.message || 'Error inesperado al procesar el pedido.' },
      { status: 500 }
    );
  }
}
