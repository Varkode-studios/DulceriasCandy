/**
 * @module src/lib/ecommerce/notificacionesTienda
 * @description Bus global de notificaciones tipo toast para el Front-Office (Tienda en Línea).
 * Permite disparar avisos desacoplados desde cualquier vista o librería hacia el receptor
 * `<TiendaToastHost />` mediante `CustomEvent` en `window` o, cuando ocurre una redirección
 * inmediata, persistiendo temporalmente el mensaje en `sessionStorage` para mostrarlo al montar
 * la siguiente pantalla.
 *
 * Eventos y almacenamiento:
 * - Evento DOM: `candy-tienda-aviso` (`EVENTO_AVISO_TIENDA`).
 * - `sessionStorage`: `candy_tienda_aviso_pendiente` (`LLAVE_AVISO_PENDIENTE`).
 */

/** Nombre del evento personalizado en `window` que escucha `<TiendaToastHost />`. */
export const EVENTO_AVISO_TIENDA = 'candy-tienda-aviso';

/** Clave de `sessionStorage` usada para conservar un aviso durante cambios de ruta inmediatos. */
export const LLAVE_AVISO_PENDIENTE = 'candy_tienda_aviso_pendiente';

/**
 * Lanza una notificación global limpia en toda la tienda Dulcerías Candy.
 * Si `persistirNavegacion` es `true`, almacena el payload en `sessionStorage` en lugar de
 * emitir el evento de inmediato para que sobreviva a una navegación de página completa o push.
 *
 * @param {Object} opciones - Configuración visual y de comportamiento del aviso.
 * @param {string} [opciones.titulo=''] - Línea principal en negrita (obligatoria; si está vacía se ignora el aviso).
 * @param {string} [opciones.mensaje=''] - Subtítulo opcional (ej. nombre del dulce o estado de sesión).
 * @param {'marca'|'exito'|'error'|'alerta'|'neutro'} [opciones.tipo='marca'] - Variante semántica que define el borde izquierdo de color.
 * @param {'favorito'|'favorito-off'|'carrito'|'check'|'alerta'|'error'|'lock'|'pinata'|'info'|'cuenta'|'logout'} [opciones.icono='check'] - Identificador del ícono SVG a renderizar.
 * @param {number} [opciones.duracion=2800] - Tiempo visible en milisegundos antes de cerrarse automáticamente.
 * @param {boolean} [opciones.persistirNavegacion=false] - Si hay cambio de ruta inmediato, conserva el aviso para la siguiente vista.
 * @returns {void}
 */
export function notificarTienda({
  titulo = '',
  mensaje = '',
  tipo = 'marca',
  icono = 'check',
  duracion = 2800,
  persistirNavegacion = false
}) {
  // Por qué: previene fallos durante SSR en Next.js y evita mostrar toasts vacíos.
  if (typeof window === 'undefined' || !titulo) return;

  const detail = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    titulo: String(titulo),
    mensaje: mensaje ? String(mensaje) : '',
    tipo,
    icono,
    duracion
  };

  if (persistirNavegacion) {
    try {
      // Por qué: se incluye `ts` para que `<TiendaToastHost />` pueda descartar avisos obsoletos si la navegación nunca se completó.
      sessionStorage.setItem(
        LLAVE_AVISO_PENDIENTE,
        JSON.stringify({ ...detail, ts: Date.now() })
      );
      return;
    } catch (_) {}
  }

  window.dispatchEvent(
    new CustomEvent(EVENTO_AVISO_TIENDA, { detail })
  );
}