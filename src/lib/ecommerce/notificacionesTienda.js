// Ruta: src/lib/ecommerce/notificacionesTienda.js

export const EVENTO_AVISO_TIENDA = 'candy-tienda-aviso';
export const LLAVE_AVISO_PENDIENTE = 'candy_tienda_aviso_pendiente';

/**
 * Lanza una notificación global limpia en toda la tienda Dulcerías Candy.
 *
 * @param {Object} opciones
 * @param {string} opciones.titulo - Línea principal en negrita
 * @param {string} [opciones.mensaje] - Subtítulo opcional (ej. nombre del dulce o estado de sesión)
 * @param {'marca'|'exito'|'error'|'alerta'|'neutro'} [opciones.tipo='marca']
 * @param {'favorito'|'favorito-off'|'carrito'|'check'|'alerta'|'error'|'lock'|'pinata'|'info'|'cuenta'|'logout'} [opciones.icono='check']
 * @param {number} [opciones.duracion=2800]
 * @param {boolean} [opciones.persistirNavegacion=false] - Si hay cambio de ruta inmediato, conserva el aviso para la siguiente vista
 */
export function notificarTienda({
  titulo = '',
  mensaje = '',
  tipo = 'marca',
  icono = 'check',
  duracion = 2800,
  persistirNavegacion = false
}) {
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