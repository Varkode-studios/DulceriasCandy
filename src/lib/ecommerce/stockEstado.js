/**
 * @module src/lib/ecommerce/stockEstado
 * @description Helper puro y centralizado para clasificar el estado comercial de existencias
 * de cualquier producto de la Tienda en Línea de Dulcerías Candy (`RN_S08`).
 *
 * Centraliza en un solo lugar el umbral de alerta de stock bajo (`UMBRAL_STOCK_BAJO = 10`) y las
 * etiquetas consistentes para todas las vistas: catálogo principal, desplegable del buscador,
 * ficha de detalle, drawer `Mi carrito`, modal `Sustituir`, `Listas y favoritos`, `Volver a pedir`
 * y modal `Ver similares`.
 */

/** Cantidad máxima de piezas a partir de la cual se muestra alerta visual ámbar de stock bajo. */
export const UMBRAL_STOCK_BAJO = 10;

/**
 * Clasifica las existencias reales de un producto y determina si una cantidad solicitada excede
 * el inventario disponible.
 *
 * Reglas:
 * - `stock <= 0`: `'agotado'` (`'Agotado'`).
 * - `stock === 1`: `'bajo'` (`etiquetaCorta: '¡Último!'`, `etiquetaLarga: '¡Última pieza disponible!'`, `etiquetaCarrito: '¡Última pieza!'`).
 * - `2 <= stock <= UMBRAL_STOCK_BAJO`: `'bajo'` (`etiquetaCorta: 'Solo quedan X'`, `etiquetaLarga: 'Solo quedan X disponibles'`).
 * - `stock > UMBRAL_STOCK_BAJO`: `'disponible'` (`etiquetaCorta: 'Disponible'`, `etiquetaLarga: 'Disponible'`).
 *
 * @param {number|string|null|undefined} stock - Existencia actual (`stock_web` o `p.stock`). Si es `undefined`/`null`, se trata como disponible sin alerta de stock bajo.
 * @param {number} [cantidadSolicitada=0] - Cantidad que el comprador desea llevar (p. ej. en el carrito).
 * @returns {{
 *   estado: 'agotado'|'bajo'|'disponible',
 *   stock: number|null,
 *   etiquetaCorta: string,
 *   etiquetaLarga: string,
 *   etiquetaCarrito: string,
 *   esAgotado: boolean,
 *   esBajo: boolean,
 *   esDisponible: boolean,
 *   excedeStock: boolean
 * }} Estado normalizado de inventario y etiquetas listas para interfaz.
 */
export function obtenerEstadoStock(stock, cantidadSolicitada = 0) {
  if (stock === undefined || stock === null || stock === '') {
    return {
      estado: 'disponible',
      stock: null,
      etiquetaCorta: 'Disponible',
      etiquetaLarga: 'Disponible',
      etiquetaCarrito: '',
      esAgotado: false,
      esBajo: false,
      esDisponible: true,
      excedeStock: false,
    };
  }

  const stockNum = Math.max(0, Math.floor(Number(stock) || 0));
  const cantNum = Math.max(0, Math.floor(Number(cantidadSolicitada) || 0));

  if (stockNum <= 0) {
    return {
      estado: 'agotado',
      stock: 0,
      etiquetaCorta: 'Agotado',
      etiquetaLarga: 'Agotado',
      etiquetaCarrito: 'Agotado',
      esAgotado: true,
      esBajo: false,
      esDisponible: false,
      excedeStock: false,
    };
  }

  if (stockNum === 1) {
    return {
      estado: 'bajo',
      stock: 1,
      etiquetaCorta: '¡Último!',
      etiquetaLarga: '¡Última pieza disponible!',
      etiquetaCarrito: '¡Última pieza!',
      esAgotado: false,
      esBajo: true,
      esDisponible: true,
      excedeStock: cantNum > 1,
    };
  }

  if (stockNum <= UMBRAL_STOCK_BAJO) {
    return {
      estado: 'bajo',
      stock: stockNum,
      etiquetaCorta: `Solo quedan ${stockNum}`,
      etiquetaLarga: `Solo quedan ${stockNum} disponibles`,
      etiquetaCarrito: `Solo quedan ${stockNum}`,
      esAgotado: false,
      esBajo: true,
      esDisponible: true,
      excedeStock: cantNum > stockNum,
    };
  }

  return {
    estado: 'disponible',
    stock: stockNum,
    etiquetaCorta: 'Disponible',
    etiquetaLarga: 'Disponible',
    etiquetaCarrito: '',
    esAgotado: false,
    esBajo: false,
    esDisponible: true,
    excedeStock: cantNum > stockNum,
  };
}
