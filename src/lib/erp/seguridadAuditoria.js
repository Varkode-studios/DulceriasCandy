/**
 * @module src/lib/erp/seguridadAuditoria
 * @description Motor puro de clasificación de seguridad, detección de movimientos fuera de
 * horario de corte y normalización de etiquetas legibles para el módulo **Bitácora y Accesos**
 * de SIGE Candy (`src/app/(erp)/auditoria/page.jsx`).
 *
 * Arquitectura y extensibilidad:
 * - Opera únicamente en memoria sobre los registros ya descargados de `tbl_bitacora_auditoria`
 *   sin realizar escrituras ni alterar la lógica de autenticación.
 * - Evalúa hora local de Puebla (`America/Mexico_City`) contra la hora de corte oficial
 *   (`17:00 hrs` / `5:00 PM`) y apertura operativa (`07:00 hrs`).
 * - Incluye ganchos preparados para futuras reglas del módulo de Almacén (ajustes manuales de
 *   inventario y registros de merma) sin requerir reescrituras posteriores.
 */

/** Prefijo en `localStorage` para persistir alertas revisadas por operador (fácil de migrar a tabla en BD). */
const PREFIJO_STORAGE_ALERTAS_REVISADAS = 'sige_auditoria_alertas_revisadas_';

/** Límite máximo de IDs revisados retenidos en `localStorage` por operador para evitar crecimiento indefinido. */
const MAX_IDS_REVISADOS_STORAGE = 2000;

/** Hora oficial de corte operativo de seguridad (17:00 hrs, hora de Puebla). */
export const HORA_CORTE_SEGURIDAD = 17;

/** Hora mínima de inicio de jornada operativa normal (07:00 hrs, hora de Puebla). */
export const HORA_APERTURA_SEGURIDAD = 7;

/** Cantidad de intentos fallidos de acceso para elevar una alerta a nivel crítico. */
export const UMBRAL_INTENTOS_FALLIDOS = 3;

/** Ventana corta en milisegundos (30 minutos) para agrupar ráfagas de intentos fallidos. */
export const VENTANA_INTENTOS_MS = 30 * 60 * 1000;

/** Cantidad de cambios de precio/descuento sobre un mismo producto en el mismo día para alerta crítica. */
export const UMBRAL_CAMBIOS_PRECIO_DIA = 3;

/** Porcentaje de descuento a partir del cual se considera descuento elevado de atención crítica. */
export const UMBRAL_DESCUENTO_ALTO = 30;

/** Tipos de evento que corresponden a control de accesos y sesiones de personal. */
export const ACCIONES_ACCESO = new Set([
  'INICIO_SESION',
  'CIERRE_SESION',
  'INTENTO_FALLIDO',
  'BLOQUEO_CUENTA',
  'DESBLOQUEO_CUENTA',
  'GESTION_USUARIO',
  'ALTA_USUARIO',
  'BAJA_USUARIO',
  'REACTIVACION_USUARIO'
]);

/** Tipos de evento sensibles relacionados con dinero, reglas comerciales o control de personal. */
const ACCIONES_SENSIBLES_CONTROL = new Set([
  'CONFIG_CANDY_PLUS',
  'AJUSTE_SALDO',
  'SALDO_A_FAVOR',
  'MOVIMIENTO_SALDO',
  'BLOQUEO_CUENTA',
  'DESBLOQUEO_CUENTA',
  'GESTION_USUARIO',
  'ALTA_USUARIO',
  'BAJA_USUARIO',
  'CAMBIO_ROL_USUARIO'
]);

/** Hook extensible para futuros eventos críticos de Almacén (mermas y ajustes manuales). */
const ACCIONES_CRITICAS_ALMACEN = new Set([
  'AJUSTE_STOCK',
  'AJUSTE_MANUAL_INVENTARIO',
  'MERMA_INVENTARIO'
]);

/**
 * Diccionario de códigos `tipo_accion` hacia etiquetas claras en español de México
 * y variante de insignia `.erp-badge--*`.
 *
 * @type {Record<string, { texto: string, clase: string }>}
 */
export const ETIQUETAS_EVENTO_AUDITORIA = {
  INICIO_SESION: { texto: 'Inicio de sesión', clase: 'erp-badge--verde' },
  CIERRE_SESION: { texto: 'Cierre de sesión', clase: 'erp-badge--uva' },
  INTENTO_FALLIDO: { texto: 'Intento fallido de acceso', clase: 'erp-badge--naranja' },
  BLOQUEO_CUENTA: { texto: 'Cuenta bloqueada por seguridad', clase: 'erp-badge--naranja' },
  DESBLOQUEO_CUENTA: { texto: 'Desbloqueo de cuenta', clase: 'erp-badge--verde' },
  GESTION_USUARIO: { texto: 'Gestión de personal', clase: 'erp-badge--amarillo' },
  ALTA_USUARIO: { texto: 'Alta de personal', clase: 'erp-badge--uva' },
  BAJA_USUARIO: { texto: 'Baja de personal', clase: 'erp-badge--naranja' },
  REACTIVACION_USUARIO: { texto: 'Reactivación de personal', clase: 'erp-badge--verde' },
  CONFIG_CANDY_PLUS: { texto: 'Reglas Candy Plus', clase: 'erp-badge--marca' },
  REACTIVACION_CLIENTE: { texto: 'Reactivación de cliente', clase: 'erp-badge--verde' },
  SUSPENSION_CLIENTE: { texto: 'Suspensión de cliente', clase: 'erp-badge--amarillo' },
  EDICION_CLIENTE: { texto: 'Expediente de cliente', clase: 'erp-badge--uva' },
  EXPEDIENTE_CLIENTE: { texto: 'Expediente de cliente', clase: 'erp-badge--uva' },
  AJUSTE_SALDO: { texto: 'Saldo a favor', clase: 'erp-badge--marca' },
  SALDO_A_FAVOR: { texto: 'Saldo a favor', clase: 'erp-badge--marca' },
  MOVIMIENTO_SALDO: { texto: 'Saldo a favor', clase: 'erp-badge--marca' },
  ALTA_PRODUCTO: { texto: 'Alta de producto', clase: 'erp-badge--verde' },
  EDICION_PRECIO_DATOS: { texto: 'Edición de producto', clase: 'erp-badge--uva' },
  DESCUENTO_MASIVO: { texto: 'Descuento masivo', clase: 'erp-badge--marca' },
  IMPORTACION_EXCEL: { texto: 'Importación Excel', clase: 'erp-badge--verde' },
  SUBIDA_MASIVA_FOTOS: { texto: 'Subida masiva de fotos', clase: 'erp-badge--uva' },
  VISIBILIDAD_WEB: { texto: 'Visibilidad en tienda', clase: 'erp-badge--amarillo' },
  ELIMINACION_BORRADOR: { texto: 'Borrador eliminado', clase: 'erp-badge--naranja' },
  BAJA_LOGICA: { texto: 'Baja de catálogo', clase: 'erp-badge--naranja' },
  REACTIVACION: { texto: 'Reactivación de producto', clase: 'erp-badge--verde' },
  EDICION_BANNER: { texto: 'Banner promocional', clase: 'erp-badge--uva' },
  ELIMINACION_BANNER: { texto: 'Banner eliminado', clase: 'erp-badge--naranja' },
  ENTRADA_LOTE: { texto: 'Entrada de lote', clase: 'erp-badge--verde' },
  AJUSTE_STOCK: { texto: 'Ajuste de inventario', clase: 'erp-badge--amarillo' },
  AJUSTE_MANUAL_INVENTARIO: { texto: 'Ajuste manual de inventario', clase: 'erp-badge--naranja' },
  MERMA_INVENTARIO: { texto: 'Merma de inventario', clase: 'erp-badge--naranja' },
  SURTIDO_PEDIDO: { texto: 'Surtido de pedido', clase: 'erp-badge--uva' },
  ENTREGA_QR: { texto: 'Entrega validada QR', clase: 'erp-badge--verde' }
};

/**
 * Convierte cualquier código `tipo_accion` en una etiqueta legible en español y clase de badge.
 * Si el código no está en el diccionario, transforma `MAYUSCULAS_CON_GUION_BAJO` a frase legible.
 *
 * @param {string|null|undefined} tipoAccion Código almacenado en `tbl_bitacora_auditoria.tipo_accion`.
 * @returns {{ texto: string, clase: string }} Etiqueta y clase visual.
 */
export function obtenerEtiquetaEvento(tipoAccion) {
  const clave = String(tipoAccion || '').trim();
  if (!clave) return { texto: 'Movimiento operativo', clase: 'erp-badge--uva' };
  if (ETIQUETAS_EVENTO_AUDITORIA[clave]) return ETIQUETAS_EVENTO_AUDITORIA[clave];

  // Convierte códigos técnicos como `CAMBIO_PARAMETRO_X` a `Cambio parametro x`
  const palabras = clave
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const legible = palabras.charAt(0).toUpperCase() + palabras.slice(1);
  return { texto: legible, clase: 'erp-badge--uva' };
}

/**
 * Limpia textos técnicos o redundantes únicamente para presentación visual en la bitácora
 * (sin modificar los valores reales almacenados en la base de datos).
 *
 * @param {string|null|undefined} texto Cadena original del registro de auditoría.
 * @returns {string} Texto limpio para interfaz.
 */
export function limpiarTextoAuditoria(texto) {
  if (!texto) return '';
  return String(texto)
    .replace(/Existencia web/gi, 'Existencia en tienda')
    .replace(/Tienda Web/g, 'Tienda en Línea')
    .replace(/tienda web/g, 'tienda en línea')
    .replace(/\s*\(Demo\)\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Descompone una marca de tiempo ISO en clave de fecha (`YYYY-MM-DD`), hora y minuto
 * en zona horaria `America/Mexico_City` (Puebla).
 *
 * @param {string|null|undefined} isoStr Marca de tiempo ISO 8601.
 * @returns {{ fechaKey: string, hora: number, minuto: number, timestampMs: number }|null} Componentes locales o `null`.
 */
export function obtenerFechaHoraPuebla(isoStr) {
  if (!isoStr) return null;
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return null;

  try {
    const partes = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Mexico_City',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(d);

    const obtener = tipo => partes.find(p => p.type === tipo)?.value || '';
    const anio = obtener('year');
    const mes = obtener('month');
    const dia = obtener('day');
    const hora = Number(obtener('hour'));
    const minuto = Number(obtener('minute'));

    return {
      fechaKey: `${anio}-${mes}-${dia}`,
      hora: Number.isFinite(hora) ? hora : 0,
      minuto: Number.isFinite(minuto) ? minuto : 0,
      timestampMs: d.getTime()
    };
  } catch {
    return null;
  }
}

/**
 * Determina si un evento ocurrió fuera del horario operativo normal en Puebla
 * (`>= 17:00 hrs` o `< 07:00 hrs`).
 *
 * @param {string|null|undefined} isoStr Marca de tiempo ISO del evento.
 * @returns {boolean} `true` si el movimiento ocurrió fuera de la hora de corte oficial.
 */
export function esFueraDeHorarioCorte(isoStr) {
  const info = obtenerFechaHoraPuebla(isoStr);
  if (!info) return false;
  return info.hora >= HORA_CORTE_SEGURIDAD || info.hora < HORA_APERTURA_SEGURIDAD;
}

/**
 * Detecta si un evento involucra cambios de precio, descuento o existencias/inventario.
 *
 * @param {object} reg Registro individual de `tbl_bitacora_auditoria`.
 * @returns {{ esPrecioODescuento: boolean, esInventario: boolean, pctDescuentoDetectado: number }} Señales detectadas.
 */
function inspeccionarImpactoComercial(reg) {
  const accion = String(reg.tipo_accion || '');
  const corpus = `${reg.descripcion_cambio || ''} ${reg.valor_anterior || ''} ${reg.valor_nuevo || ''}`.toLowerCase();

  const esInventario =
    ACCIONES_CRITICAS_ALMACEN.has(accion) ||
    /\b(stock|existencia|inventario|lote|merma)\b/.test(corpus);

  const esPrecioODescuento =
    accion === 'DESCUENTO_MASIVO' ||
    /\b(precio|descuento|rebaja|oferta)\b/.test(corpus) ||
    /\$\s*\d+/.test(`${reg.valor_anterior || ''} ${reg.valor_nuevo || ''}`);

  // Extrae el mayor porcentaje mencionado en el evento (ej. "35%" o "Descuento 40%")
  let pctDescuentoDetectado = 0;
  if (esPrecioODescuento) {
    const coincidencias = `${reg.descripcion_cambio || ''} ${reg.valor_nuevo || ''}`.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g);
    for (const m of coincidencias) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n <= 100 && n > pctDescuentoDetectado) {
        pctDescuentoDetectado = n;
      }
    }
  }

  return { esPrecioODescuento, esInventario, pctDescuentoDetectado };
}

/**
 * Evalúa en conjunto el historial cargado de `tbl_bitacora_auditoria` y clasifica cada registro
 * con nivel de prioridad (`'critica' | 'atencion' | 'informativa'`), indicador de corte (`> 17:00 hrs`)
 * y lista de motivos explicativos en español natural.
 *
 * @param {Array<object>} registros Listado de eventos provenientes de `tbl_bitacora_auditoria`.
 * @returns {Map<string|number, { nivel: 'critica'|'atencion'|'informativa', fueraDeCorte: boolean, motivosAlerta: string[], etiqueta: { texto: string, clase: string }, esAcceso: boolean }>} Mapa de evaluación indexado por `id_auditoria`.
 */
export function evaluarSeguridadRegistros(registros = []) {
  const evaluaciones = new Map();
  if (!Array.isArray(registros) || registros.length === 0) return evaluaciones;

  // 1. Pre-cómputo O(n) de agrupaciones para ráfagas de fallos y múltiples cambios de precio
  const fallosPorClaveDia = new Map();
  const fallosTimestampsPorUsuario = new Map();
  const cambiosPrecioPorProductoDia = new Map();

  const metaPorRegistro = registros.map(reg => {
    const fh = obtenerFechaHoraPuebla(reg.fecha_registro);
    const impacto = inspeccionarImpactoComercial(reg);
    const claveUsuario = String(reg.usuario_correo || reg.usuario_nombre || 'desconocido')
      .trim()
      .toLowerCase();
    const claveProducto = String(reg.id_referencia || reg.nombre_referencia || '')
      .trim()
      .toLowerCase();

    if (reg.tipo_accion === 'INTENTO_FALLIDO' && fh) {
      const kDia = `${claveUsuario}|${fh.fechaKey}`;
      fallosPorClaveDia.set(kDia, (fallosPorClaveDia.get(kDia) || 0) + 1);
      if (!fallosTimestampsPorUsuario.has(claveUsuario)) {
        fallosTimestampsPorUsuario.set(claveUsuario, []);
      }
      fallosTimestampsPorUsuario.get(claveUsuario).push(fh.timestampMs);
    }

    if (impacto.esPrecioODescuento && claveProducto && fh) {
      const kProd = `${claveProducto}|${fh.fechaKey}`;
      cambiosPrecioPorProductoDia.set(kProd, (cambiosPrecioPorProductoDia.get(kProd) || 0) + 1);
    }

    return { reg, fh, impacto, claveUsuario, claveProducto };
  });

  // 2. Clasificación individual con prioridades: critica > atencion > informativa
  for (const { reg, fh, impacto, claveUsuario, claveProducto } of metaPorRegistro) {
    const accion = String(reg.tipo_accion || '');
    const etiqueta = obtenerEtiquetaEvento(accion);
    const esAcceso = ACCIONES_ACCESO.has(accion);
    const fueraDeCorte = fh ? (fh.hora >= HORA_CORTE_SEGURIDAD || fh.hora < HORA_APERTURA_SEGURIDAD) : false;

    const motivosCriticos = [];
    const motivosAtencion = [];

    // Regla A: Intentos fallidos de acceso
    if (accion === 'INTENTO_FALLIDO') {
      const kDia = fh ? `${claveUsuario}|${fh.fechaKey}` : '';
      const totalDia = kDia ? fallosPorClaveDia.get(kDia) || 1 : 1;
      const listaTs = fallosTimestampsPorUsuario.get(claveUsuario) || [];
      const enVentana = fh
        ? listaTs.filter(ts => Math.abs(ts - fh.timestampMs) <= VENTANA_INTENTOS_MS).length
        : 1;

      if (enVentana >= UMBRAL_INTENTOS_FALLIDOS || totalDia >= UMBRAL_INTENTOS_FALLIDOS) {
        motivosCriticos.push(
          `${Math.max(enVentana, totalDia)} intentos fallidos recientes para este usuario`
        );
      } else {
        motivosAtencion.push('Intento fallido aislado de inicio de sesión');
      }
    }

    // Regla B: Múltiples cambios de precio/descuento en el mismo producto o descuento >= 30%
    if (impacto.esPrecioODescuento && claveProducto && fh) {
      const totalCambiosProd = cambiosPrecioPorProductoDia.get(`${claveProducto}|${fh.fechaKey}`) || 0;
      if (totalCambiosProd >= UMBRAL_CAMBIOS_PRECIO_DIA) {
        motivosCriticos.push(
          `${totalCambiosProd} cambios de precio o descuento en el mismo producto el mismo día`
        );
      }
    }
    if (impacto.pctDescuentoDetectado >= UMBRAL_DESCUENTO_ALTO) {
      motivosCriticos.push(
        `Descuento elevado detectado (${impacto.pctDescuentoDetectado}% aplicado)`
      );
    }

    // Regla C: Hook extensible de Almacén (ajuste manual de inventario / merma)
    const textoDesc = String(reg.descripcion_cambio || '').toLowerCase();
    if (ACCIONES_CRITICAS_ALMACEN.has(accion) || /\b(merma|ajuste manual)\b/.test(textoDesc)) {
      motivosCriticos.push('Ajuste manual de inventario o merma registrado');
    }

    // Regla D: Cambios sensibles de control/dinero o modificaciones de precio/inventario fuera de corte (> 17:00 hrs)
    const esControlSensible =
      ACCIONES_SENSIBLES_CONTROL.has(accion) ||
      /\b(rol|baja|saldo|candy plus)\b/.test(`${accion} ${textoDesc}`.toLowerCase());

    if (fueraDeCorte) {
      if (esControlSensible) {
        motivosCriticos.push('Cambio sensible de control o saldo registrado fuera de la hora de corte (17:00 hrs)');
      } else if (impacto.esPrecioODescuento || impacto.esInventario) {
        motivosCriticos.push('Cambio de precio, descuento o inventario realizado después de la hora de corte (17:00 hrs)');
      } else if (accion !== 'INICIO_SESION' && accion !== 'CIERRE_SESION' && accion !== 'INTENTO_FALLIDO') {
        motivosAtencion.push('Movimiento operativo ejecutado después de la hora de corte (17:00 hrs)');
      }
    }

    // Regla E: Suspensiones de cuentas de clientes (nivel atención)
    if (accion === 'SUSPENSION_CLIENTE') {
      motivosAtencion.push('Suspensión de cuenta de cliente en tienda');
    }

    let nivel = 'informativa';
    if (motivosCriticos.length > 0) {
      nivel = 'critica';
    } else if (motivosAtencion.length > 0) {
      nivel = 'atencion';
    }

    evaluaciones.set(reg.id_auditoria, {
      nivel,
      fueraDeCorte,
      motivosAlerta: [...motivosCriticos, ...motivosAtencion],
      etiqueta,
      esAcceso
    });
  }

  return evaluaciones;
}

/* ─────────── CLASIFICACIÓN VISUAL CORPORATIVA (COLUMNA EVENTO) ─────────── */

/** Acciones con impacto comercial directo o control crítico (magenta `#EC008C`). */
const ACCIONES_PUNTO_MAGENTA = new Set([
  'CONFIG_CANDY_PLUS',
  'AJUSTE_SALDO',
  'SALDO_A_FAVOR',
  'MOVIMIENTO_SALDO',
  'DESCUENTO_MASIVO',
  'BAJA_USUARIO',
  'BAJA_LOGICA',
  'ELIMINACION_BORRADOR',
  'ELIMINACION_BANNER',
  'CAMBIO_ROL_USUARIO',
  'AJUSTE_STOCK',
  'AJUSTE_MANUAL_INVENTARIO',
  'MERMA_INVENTARIO'
]);

/** Acciones de alta, publicación o reactivación (verde esmeralda `#059669`). */
const ACCIONES_PUNTO_ESMERALDA = new Set([
  'ALTA_PRODUCTO',
  'ALTA_USUARIO',
  'REACTIVACION',
  'REACTIVACION_CLIENTE',
  'REACTIVACION_USUARIO',
  'IMPORTACION_EXCEL',
  'ENTRADA_LOTE',
  'ENTREGA_QR'
]);

/** Acciones de acceso, sesión y administración de cuentas internas (ciruela `#3C1053`). */
const ACCIONES_PUNTO_CIRUELA = new Set([
  'INICIO_SESION',
  'CIERRE_SESION',
  'GESTION_USUARIO'
]);

/**
 * Determina el tono corporativo del indicador circular (`8px`) en la columna `EVENTO`
 * de la tabla de bitácora, sin recurrir a píldoras pastel.
 *
 * Paleta oficial:
 * - `'magenta'` (`#EC008C`): alertas críticas y cambios de impacto comercial/control directo.
 * - `'ambar'` (`#D97706`): intentos fallidos aislados o alertas de horario (`> 17:00`).
 * - `'esmeralda'` (`#059669`): altas, publicaciones y reactivaciones.
 * - `'ciruela'` (`#3C1053`): accesos, sesiones y gestión de personal.
 * - `'lavanda'` (`#7E3AF2`): edición operativa de catálogo, banners y expedientes de clientes.
 *
 * @param {object} reg Registro de `tbl_bitacora_auditoria`.
 * @param {{ nivel?: string, fueraDeCorte?: boolean }|null|undefined} evaluacion Evaluación generada por `evaluarSeguridadRegistros`.
 * @returns {'magenta'|'ciruela'|'lavanda'|'esmeralda'|'ambar'} Clave del tono corporativo.
 */
export function obtenerColorEventoAuditoria(reg, evaluacion) {
  const accion = String(reg?.tipo_accion || '').trim();

  if (evaluacion?.nivel === 'critica') return 'magenta';
  if (accion === 'INTENTO_FALLIDO' || evaluacion?.nivel === 'atencion' || evaluacion?.fueraDeCorte) {
    return 'ambar';
  }

  const impacto = inspeccionarImpactoComercial(reg || {});
  if (ACCIONES_PUNTO_MAGENTA.has(accion) || impacto.esPrecioODescuento) {
    return 'magenta';
  }
  if (ACCIONES_PUNTO_ESMERALDA.has(accion) || accion.startsWith('PUBLICACION')) {
    return 'esmeralda';
  }
  if (ACCIONES_PUNTO_CIRUELA.has(accion)) {
    return 'ciruela';
  }
  return 'lavanda';
}

/* ─────────── PERSISTENCIA DE ACUSES DE REVISIÓN (BITÁCORA INMUTABLE) ─────────── */

/**
 * Genera la clave de almacenamiento local por operador para aislar los acuses de revisión
 * entre distintas cuentas sin modificar jamás `tbl_bitacora_auditoria`.
 *
 * @param {string|null|undefined} identificadorUsuario Correo o ID del operador actual.
 * @returns {string} Clave normalizada para `localStorage`.
 */
function construirClaveAlertasRevisadas(identificadorUsuario) {
  const limpio = String(identificadorUsuario || 'anonimo')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9@._-]/g, '_');
  return `${PREFIJO_STORAGE_ALERTAS_REVISADAS}${limpio || 'anonimo'}`;
}

/**
 * Guarda de forma segura en `localStorage` la colección de IDs revisados aplicando un tope máximo
 * para mantener un consumo ligero de almacenamiento en navegador.
 *
 * @param {string|null|undefined} identificadorUsuario Correo o ID del operador actual.
 * @param {Set<string>} conjuntoIds Conjunto actualizado de IDs revisados.
 * @returns {Set<string>} Conjunto finalmente persistido.
 */
function persistirAlertasRevisadas(identificadorUsuario, conjuntoIds) {
  const listaRecortada = Array.from(conjuntoIds).slice(-MAX_IDS_REVISADOS_STORAGE);
  const resultado = new Set(listaRecortada);

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const clave = construirClaveAlertasRevisadas(identificadorUsuario);
      window.localStorage.setItem(clave, JSON.stringify(listaRecortada));
    } catch {
      // Si el navegador bloquea storage o está lleno, se conserva el estado en memoria sin interrumpir la sesión.
    }
  }

  return resultado;
}

/**
 * Recupera los IDs de alertas de auditoría ya revisadas por el operador indicado.
 * Encapsulado para poder sustituir `localStorage` por una tabla dedicada de acuses en el futuro
 * sin alterar la interfaz de `auditoria/page.jsx`.
 *
 * @param {string|null|undefined} identificadorUsuario Correo o identificador único del operador.
 * @returns {Set<string>} Conjunto de IDs de `tbl_bitacora_auditoria.id_auditoria` (como cadenas).
 */
export function obtenerAlertasRevisadas(identificadorUsuario) {
  if (typeof window === 'undefined' || !window.localStorage) return new Set();
  try {
    const clave = construirClaveAlertasRevisadas(identificadorUsuario);
    const raw = window.localStorage.getItem(clave);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.map(id => String(id)).filter(Boolean));
  } catch {
    return new Set();
  }
}

/**
 * Registra localmente el acuse de revisión de una alerta individual sin alterar el registro
 * inmutable en Supabase.
 *
 * @param {string|null|undefined} identificadorUsuario Correo o identificador único del operador.
 * @param {string|number} eventoId Identificador `id_auditoria` del evento revisado.
 * @returns {Set<string>} Conjunto actualizado de IDs revisados.
 */
export function marcarAlertaRevisada(identificadorUsuario, eventoId) {
  const actual = obtenerAlertasRevisadas(identificadorUsuario);
  const idStr = String(eventoId ?? '').trim();
  if (!idStr) return actual;
  if (actual.has(idStr)) return actual;
  actual.add(idStr);
  return persistirAlertasRevisadas(identificadorUsuario, actual);
}

/**
 * Registra localmente el acuse de revisión en lote sobre múltiples alertas pendientes
 * manteniendo intactos todos los registros históricos de `tbl_bitacora_auditoria`.
 *
 * @param {string|null|undefined} identificadorUsuario Correo o identificador único del operador.
 * @param {Array<string|number>} eventoIds Lista de identificadores `id_auditoria` a marcar como revisados.
 * @returns {Set<string>} Conjunto actualizado de IDs revisados.
 */
export function marcarMultiplesAlertasRevisadas(identificadorUsuario, eventoIds = []) {
  const actual = obtenerAlertasRevisadas(identificadorUsuario);
  if (!Array.isArray(eventoIds) || eventoIds.length === 0) return actual;

  let huboCambios = false;
  for (const id of eventoIds) {
    const idStr = String(id ?? '').trim();
    if (idStr && !actual.has(idStr)) {
      actual.add(idStr);
      huboCambios = true;
    }
  }
  return huboCambios ? persistirAlertasRevisadas(identificadorUsuario, actual) : actual;
}
