/**
 * @module src/lib/erp/notificaciones
 * @description Bus global de notificaciones tipo toast exclusivo del Back-Office (**SIGE Candy**).
 * Permite emitir alertas operativas desacopladas desde cualquier módulo administrativo hacia
 * el contenedor de toasts del layout de SIGE Candy mediante `CustomEvent` en `window`.
 *
 * Nota: Para notificaciones públicas de la Tienda en Línea usar `src/lib/ecommerce/notificacionesTienda.js`.
 */

/** Nombre del evento personalizado emitido en `window` para los toasts de SIGE Candy. */
export const EVENTO_TOAST_ERP = 'sige-candy:toast';

/**
 * Despacha una notificación toast en la interfaz de SIGE Candy.
 *
 * @param {Object} opciones - Configuración del toast operativo.
 * @param {'exito'|'info'|'alerta'|'error'} [opciones.tipo='exito'] - Severidad visual del mensaje.
 * @param {string} [opciones.titulo=''] - Encabezado breve de la notificación.
 * @param {string} [opciones.mensaje=''] - Detalle adicional opcional.
 * @param {number} [opciones.duracion=4200] - Duración en milisegundos antes de descartarse automáticamente.
 * @returns {void}
 */
export function notificarErp({
  tipo = 'exito', // 'exito' | 'info' | 'alerta' | 'error'
  titulo = '',
  mensaje = '',
  duracion = 4200
}) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(EVENTO_TOAST_ERP, {
      detail: {
        id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        tipo,
        titulo,
        mensaje,
        duracion
      }
    })
  );
}

/**
 * Atajo para notificar una operación completada con éxito en SIGE Candy.
 *
 * @param {string} titulo - Título principal del aviso.
 * @param {string} [mensaje=''] - Descripción opcional.
 * @returns {void}
 */
export const notificarExito = (titulo, mensaje = '') =>
  notificarErp({ tipo: 'exito', titulo, mensaje });

/**
 * Atajo para mostrar un aviso informativo neutro en SIGE Candy.
 *
 * @param {string} titulo - Título principal del aviso.
 * @param {string} [mensaje=''] - Descripción opcional.
 * @returns {void}
 */
export const notificarInfo = (titulo, mensaje = '') =>
  notificarErp({ tipo: 'info', titulo, mensaje });

/**
 * Atajo para emitir una advertencia operativa (5 segundos de visibilidad) en SIGE Candy.
 *
 * @param {string} titulo - Título principal de la advertencia.
 * @param {string} [mensaje=''] - Descripción opcional.
 * @returns {void}
 */
export const notificarAlerta = (titulo, mensaje = '') =>
  notificarErp({ tipo: 'alerta', titulo, mensaje, duracion: 5000 });

/**
 * Atajo para reportar un error operativo (5.5 segundos de visibilidad) en SIGE Candy.
 *
 * @param {string} titulo - Título principal del error.
 * @param {string} [mensaje=''] - Detalle del fallo para orientar al colaborador.
 * @returns {void}
 */
export const notificarError = (titulo, mensaje = '') =>
  notificarErp({ tipo: 'error', titulo, mensaje, duracion: 5500 });