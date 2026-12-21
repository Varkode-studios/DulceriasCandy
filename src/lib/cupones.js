/**
 * @module src/lib/cupones
 * @description Reglas centralizadas de vigencia (`23:59:59 hrs` Puebla) y cálculo de descuentos
 * para los cupones promocionales de Dulcerías Candy (`RN_02_02`, `RN_02_03`, `RN_S04`).
 *
 * Compartida entre:
 * - `src/app/api/admin/cupones-recetas/route.js` (estado en vivo en SIGE Candy).
 * - `src/app/api/marketing/publico/route.js` (prevalidación interactiva en el checkout).
 * - `src/app/api/checkout/route.js` (recálculo autoritativo en servidor al confirmar la compra).
 */

/** Leyenda legal obligatoria para promociones y cupones en línea (`RN_02_03`). */
export const LEYENDA_LEGAL_CUPON =
  'Exclusivo para compra en línea; no acumulable en tiendas físicas.';

/**
 * Obtiene la fecha actual (`YYYY-MM-DD`) en zona horaria `America/Mexico_City` (Puebla).
 *
 * @param {Date} [ahora=new Date()] Instante a evaluar.
 * @returns {string} Fecha local de Puebla en formato `YYYY-MM-DD`.
 */
export function obtenerFechaHoyPuebla(ahora = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Mexico_City',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(ahora);
  } catch {
    return ahora.toISOString().slice(0, 10);
  }
}

/**
 * Clasifica el estado real de vigencia de un cupón considerando su fecha de inicio y su
 * expiración automática exacta a las **23:59:59 hrs** de `fecha_fin` en horario de Puebla (`RN_S04`).
 *
 * @param {Object} cupon Registro de `tbl_cupones`.
 * @param {Date} [ahora=new Date()] Instante de referencia.
 * @returns {'vigente'|'programado'|'expirado'|'agotado'|'inactivo'} Estatus calculado.
 */
export function resolverEstadoCupon(cupon, ahora = new Date()) {
  if (!cupon || cupon.activo === false) return 'inactivo';

  const hoyPuebla = obtenerFechaHoyPuebla(ahora);
  const inicio = String(cupon.fecha_inicio || '').slice(0, 10);
  const fin = String(cupon.fecha_fin || '').slice(0, 10);

  // Por qué: comparar fechas YYYY-MM-DD en horario de Puebla garantiza que un cupón con
  // fecha_fin = 2026-12-25 siga vigente hasta las 23:59:59 hrs y expire a las 00:00:00 del 26.
  if (fin && hoyPuebla > fin) return 'expirado';
  if (inicio && hoyPuebla < inicio) return 'programado';

  if (
    cupon.usos_maximos != null &&
    Number(cupon.usos_maximos) > 0 &&
    Number(cupon.usos_actuales || 0) >= Number(cupon.usos_maximos)
  ) {
    return 'agotado';
  }

  return 'vigente';
}

/**
 * Normaliza un código promocional ingresado por el usuario o administrador.
 *
 * @param {string|null|undefined} codigo Texto crudo.
 * @returns {string} Código limpio en mayúsculas sin espacios internos.
 */
export function normalizarCodigoCupon(codigo) {
  return String(codigo || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

/**
 * Evalúa un cupón contra el carrito/pedido actual y calcula el descuento monetario exacto.
 *
 * @param {Object} cupon Registro de `tbl_cupones`.
 * @param {Object} contexto Datos de la orden a evaluar.
 * @param {number} contexto.baseProductos Importe de productos después de mayoreo/Plus.
 * @param {number} [contexto.costoEnvio=0] Costo de envío vigente antes del cupón.
 * @param {boolean} [contexto.esMiembroPlus=false] Si el comprador tiene membresía Candy Plus.
 * @param {'domicilio'|'sucursal'} [contexto.tipoEntrega='domicilio'] Modalidad de entrega.
 * @returns {{
 *   valido: boolean,
 *   error?: string,
 *   descuento_cupon: number,
 *   envio_gratis: boolean,
 *   cupon?: Object
 * }} Resultado autoritativo de validación.
 */
export function evaluarCupon(cupon, contexto = {}) {
  if (!cupon) {
    return { valido: false, error: 'El código de cupón no existe o fue escrito incorrectamente.', descuento_cupon: 0, envio_gratis: false };
  }

  const estado = resolverEstadoCupon(cupon);
  if (estado === 'inactivo') {
    return { valido: false, error: 'Este cupón ya no se encuentra activo.', descuento_cupon: 0, envio_gratis: false };
  }
  if (estado === 'programado') {
    return {
      valido: false,
      error: `Este cupón estará disponible a partir del ${cupon.fecha_inicio}.`,
      descuento_cupon: 0,
      envio_gratis: false,
    };
  }
  if (estado === 'expirado') {
    return {
      valido: false,
      error: 'Este cupón expiró a las 23:59:59 hrs de su fecha límite.',
      descuento_cupon: 0,
      envio_gratis: false,
    };
  }
  if (estado === 'agotado') {
    return {
      valido: false,
      error: 'Este cupón alcanzó el límite máximo de usos disponibles.',
      descuento_cupon: 0,
      envio_gratis: false,
    };
  }

  const baseProductos = Math.max(0, Number(contexto.baseProductos || 0));
  const costoEnvio = Math.max(0, Number(contexto.costoEnvio || 0));
  const montoMinimo = Math.max(0, Number(cupon.monto_minimo || 0));

  if (cupon.solo_miembros_plus && !contexto.esMiembroPlus) {
    return {
      valido: false,
      error: 'Este cupón es exclusivo para miembros Candy Plus.',
      descuento_cupon: 0,
      envio_gratis: false,
    };
  }

  if (montoMinimo > 0 && baseProductos < montoMinimo) {
    const faltan = Math.max(0, montoMinimo - baseProductos);
    return {
      valido: false,
      error: `Este cupón requiere compra mínima de $${montoMinimo.toFixed(2)} MXN (te faltan $${faltan.toFixed(2)}).`,
      descuento_cupon: 0,
      envio_gratis: false,
    };
  }

  let descuento = 0;
  let envioGratis = false;

  if (cupon.tipo_descuento === 'porcentaje') {
    const pct = Math.min(100, Math.max(0, Number(cupon.valor_descuento || 0)));
    descuento = Number((baseProductos * (pct / 100)).toFixed(2));
    if (cupon.descuento_maximo != null && Number(cupon.descuento_maximo) > 0) {
      descuento = Math.min(descuento, Number(cupon.descuento_maximo));
    }
    descuento = Math.min(descuento, baseProductos);
  } else if (cupon.tipo_descuento === 'monto_fijo') {
    descuento = Math.min(baseProductos, Math.max(0, Number(cupon.valor_descuento || 0)));
    descuento = Number(descuento.toFixed(2));
  } else if (cupon.tipo_descuento === 'envio_gratis') {
    if (contexto.tipoEntrega === 'sucursal' || costoEnvio <= 0) {
      return {
        valido: false,
        error: 'Este cupón aplica únicamente en pedidos con envío a domicilio con costo de envío.',
        descuento_cupon: 0,
        envio_gratis: false,
      };
    }
    envioGratis = true;
    descuento = 0;
  }

  return {
    valido: true,
    descuento_cupon: descuento,
    envio_gratis: envioGratis,
    cupon: {
      id_cupon: cupon.id_cupon,
      codigo: cupon.codigo,
      titulo: cupon.titulo,
      tipo_descuento: cupon.tipo_descuento,
      valor_descuento: Number(cupon.valor_descuento || 0),
      monto_minimo: montoMinimo,
      descuento_maximo: cupon.descuento_maximo != null ? Number(cupon.descuento_maximo) : null,
      fecha_fin: cupon.fecha_fin,
      leyenda_legal: cupon.leyenda_legal || LEYENDA_LEGAL_CUPON,
      descuento_calculado: envioGratis ? costoEnvio : descuento,
      envio_gratis: envioGratis,
    },
  };
}
