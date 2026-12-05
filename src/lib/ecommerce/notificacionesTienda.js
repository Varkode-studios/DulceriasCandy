// Ruta: src/lib/ecommerce/notificacionesTienda.js

export const EVENTO_AVISO_TIENDA = 'candy-tienda-aviso';

/**
 * Lanza una notificación global limpia en toda la tienda Dulcerías Candy.
 *
 * @param {Object} opciones
 * @param {string} opciones.titulo - Línea principal en negrita
 * @param {string} [opciones.mensaje] - Subtítulo opcional (ej. nombre del dulce)
 * @param {'marca'|'exito'|'error'|'alerta'|'neutro'} [opciones.tipo='marca']
 * @param {'favorito'|'favorito-off'|'carrito'|'check'|'alerta'|'error'|'lock'|'pinata'|'info'} [opciones.icono='check']
 * @param {number} [opciones.duracion=2800]
 */
export function notificarTienda({
  titulo = '',
  mensaje = '',
  tipo = 'marca',
  icono = 'check',
  duracion = 2800
}) {
  if (typeof window === 'undefined' || !titulo) return;

  window.dispatchEvent(
    new CustomEvent(EVENTO_AVISO_TIENDA, {
      detail: {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        titulo: String(titulo),
        mensaje: mensaje ? String(mensaje) : '',
        tipo,
        icono,
        duracion
      }
    })
  );
}