/**
 * @module src/lib/ecommerce/listasCliente
 * @description Gestión local (`localStorage`) y sincronización reactiva entre componentes
 * para las listas personalizadas y la lista protegida "Mis favoritos" del cliente en la
 * Tienda en Línea (`TiendaCandy` y `MiCuentaPanel`).
 *
 * Cómo funciona:
 * - Cada cliente tiene su espacio aislado en `localStorage` bajo `candy_listas_cliente_v1_<idCliente|invitado>`.
 * - Garantiza que siempre exista la lista base `favoritos` (`esFavoritos: true`) y prohíbe eliminarla.
 * - Tras cada escritura despacha el `CustomEvent` global `candy-listas-actualizadas` para que
 *   el encabezado, el catálogo y el portal de cuenta reflejen cambios optimistas al instante.
 * - Cuando el usuario está autenticado, la persistencia oficial en PostgreSQL se sincroniza
 *   con `tbl_listas_cliente` y `tbl_lista_items` mediante `PUT /api/clientes/perfil`.
 */

const PREFIJO_LLAVE = 'candy_listas_cliente_v1_';

/** Evento DOM emitido en `window` cada vez que cambian las listas locales de un cliente. */
export const EVENTO_LISTAS_ACTUALIZADAS = 'candy-listas-actualizadas';

/**
 * Construye la llave única de `localStorage` para aislar las listas por cliente o sesión invitada.
 *
 * @param {string|null|undefined} idCliente - UUID del cliente autenticado; si falta se usa `'invitado'`.
 * @returns {string} Clave completa para `localStorage`.
 */
function llaveCliente(idCliente) {
  return `${PREFIJO_LLAVE}${idCliente || 'invitado'}`;
}

/**
 * Crea la estructura inicial de la lista protegida "Mis favoritos".
 *
 * @returns {{ id: string, nombre: string, esFavoritos: boolean, creadaEn: string, items: Array }} Lista de favoritos vacía.
 */
function listaFavoritosBase() {
  return {
    id: 'favoritos',
    nombre: 'Mis favoritos',
    esFavoritos: true,
    creadaEn: new Date().toISOString(),
    items: []
  };
}

/**
 * Homologa propiedades de producto provenientes de distintas vistas del catálogo o del expediente
 * (`codigo_barras`/`codigo`, `nombre_dulce`/`nombre`, `precio_unitario`/`precio`, etc.) a un formato uniforme.
 *
 * @param {Object} prod - Objeto de producto en formato de catálogo o base de datos.
 * @returns {Object} Ítem normalizado listo para guardarse en una lista.
 */
function normalizarProducto(prod) {
  return {
    codigo_barras: String(prod?.codigo_barras || prod?.codigo || '').trim(),
    id_producto: prod?.id_producto ?? null,
    nombre_dulce: String(prod?.nombre_dulce || prod?.nombre || 'Producto Dulcerías Candy').trim(),
    precio_unitario: Number(prod?.precio_unitario ?? prod?.precio ?? 0),
    presentacion: prod?.presentacion || 'Pieza',
    imagen_url: prod?.imagen_url || prod?.imagen || null,
    cantidad: Math.max(1, Number(prod?.cantidad || 1)),
    agregadoEn: new Date().toISOString()
  };
}

/**
 * Lee las listas guardadas del cliente desde `localStorage`, asegurando siempre la presencia
 * de "Mis favoritos" y la integridad del arreglo `items` en cada lista.
 *
 * @param {string|null|undefined} idCliente - UUID del cliente o `null` para invitado.
 * @returns {Array<Object>} Arreglo de listas válidas del cliente.
 */
export function leerListasCliente(idCliente) {
  if (typeof window === 'undefined') return [listaFavoritosBase()];
  try {
    const raw = localStorage.getItem(llaveCliente(idCliente));
    if (!raw) return [listaFavoritosBase()];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return [listaFavoritosBase()];

    // Por qué: evita estados corruptos si un cliente borró o alteró manualmente el JSON en navegador.
    const tieneFav = parsed.some(l => l.esFavoritos || l.id === 'favoritos');
    if (!tieneFav) {
      return [listaFavoritosBase(), ...parsed];
    }
    return parsed.map(l => ({
      ...l,
      esFavoritos: Boolean(l.esFavoritos || l.id === 'favoritos'),
      items: Array.isArray(l.items) ? l.items : []
    }));
  } catch (_) {
    return [listaFavoritosBase()];
  }
}

/**
 * Persiste el arreglo completo de listas en `localStorage` y notifica a la interfaz
 * mediante `EVENTO_LISTAS_ACTUALIZADAS`.
 *
 * @param {string|null|undefined} idCliente - UUID del cliente o `null` para invitado.
 * @param {Array<Object>} listas - Listas actualizadas a almacenar.
 * @returns {Array<Object>} El mismo arreglo de listas recibido (facilita encadenamiento).
 */
export function guardarListasCliente(idCliente, listas) {
  if (typeof window === 'undefined') return listas;
  try {
    localStorage.setItem(llaveCliente(idCliente), JSON.stringify(listas));
    window.dispatchEvent(
      new CustomEvent(EVENTO_LISTAS_ACTUALIZADAS, {
        detail: { idCliente: idCliente || 'invitado' }
      })
    );
  } catch (_) {}
  return listas;
}

/**
 * Crea una nueva lista personalizada (máx. 60 caracteres) y la persiste localmente.
 *
 * @param {string|null|undefined} idCliente - UUID del cliente.
 * @param {string} nombre - Nombre elegido por el usuario (ej. "Piñata de Mateo").
 * @returns {{ listas: Array<Object>, nueva: Object|null }} Estado actualizado y objeto recién creado (o `null` si el nombre estaba vacío).
 */
export function crearListaPersonalizada(idCliente, nombre) {
  const limpio = String(nombre || '').trim();
  if (!limpio) return { listas: leerListasCliente(idCliente), nueva: null };

  const actuales = leerListasCliente(idCliente);
  const nueva = {
    id: `lista_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    nombre: limpio.slice(0, 60),
    esFavoritos: false,
    creadaEn: new Date().toISOString(),
    items: []
  };
  const actualizadas = [...actuales, nueva];
  guardarListasCliente(idCliente, actualizadas);
  return { listas: actualizadas, nueva };
}

/**
 * Elimina una lista personalizada por identificador, protegiendo siempre la lista de favoritos.
 *
 * @param {string|null|undefined} idCliente - UUID del cliente.
 * @param {string} idLista - Identificador de la lista a eliminar.
 * @returns {Array<Object>} Listas resultantes tras la eliminación.
 */
export function eliminarListaPersonalizada(idCliente, idLista) {
  const actuales = leerListasCliente(idCliente);
  const actualizadas = actuales.filter(l => l.esFavoritos || l.id !== idLista);
  guardarListasCliente(idCliente, actualizadas);
  return actualizadas;
}

/**
 * Agrega un producto a una lista si no existe o lo retira si ya estaba presente (toggle).
 * Empareja por `codigo_barras` (o `nombre_dulce` como respaldo) sin distinguir mayúsculas.
 *
 * @param {string|null|undefined} idCliente - UUID del cliente.
 * @param {string} idLista - Identificador de la lista destino (`'favoritos'` o ID personalizado).
 * @param {Object} producto - Producto a alternar.
 * @returns {{ listas: Array<Object>, agregado: boolean }} Listas resultantes y bandera indicando si quedó agregado (`true`) o retirado (`false`).
 */
export function alternarProductoEnLista(idCliente, idLista, producto) {
  const itemNorm = normalizarProducto(producto);
  const clave = (itemNorm.codigo_barras || itemNorm.nombre_dulce).toLowerCase();
  if (!clave) return { listas: leerListasCliente(idCliente), agregado: false };

  let agregado = false;
  const actuales = leerListasCliente(idCliente);
  const actualizadas = actuales.map(lista => {
    if (lista.id !== idLista) return lista;
    const existe = lista.items.some(
      it => String(it.codigo_barras || it.nombre_dulce).toLowerCase() === clave
    );
    if (existe) {
      agregado = false;
      return {
        ...lista,
        items: lista.items.filter(
          it => String(it.codigo_barras || it.nombre_dulce).toLowerCase() !== clave
        )
      };
    }
    agregado = true;
    return {
      ...lista,
      items: [itemNorm, ...lista.items]
    };
  });

  guardarListasCliente(idCliente, actualizadas);
  return { listas: actualizadas, agregado };
}

/**
 * Atajo para agregar o quitar un producto directamente en la lista protegida `'favoritos'`.
 *
 * @param {string|null|undefined} idCliente - UUID del cliente.
 * @param {Object} producto - Producto a alternar en favoritos.
 * @returns {{ listas: Array<Object>, agregado: boolean }} Listas actualizadas y estado final del favorito.
 */
export function alternarFavoritoCliente(idCliente, producto) {
  return alternarProductoEnLista(idCliente, 'favoritos', producto);
}

/**
 * Incrementa o decrementa la cantidad sugerida de un producto dentro de una lista, acotada al rango `[1, 99]`.
 *
 * @param {string|null|undefined} idCliente - UUID del cliente.
 * @param {string} idLista - Identificador de la lista.
 * @param {string} claveProducto - Código de barras o nombre del producto.
 * @param {number} delta - Variación a aplicar (ej. `+1` o `-1`).
 * @returns {Array<Object>} Listas actualizadas.
 */
export function actualizarCantidadEnLista(idCliente, idLista, claveProducto, delta) {
  const clave = String(claveProducto || '').toLowerCase();
  const actuales = leerListasCliente(idCliente);
  const actualizadas = actuales.map(lista => {
    if (lista.id !== idLista) return lista;
    return {
      ...lista,
      items: lista.items.map(it => {
        const k = String(it.codigo_barras || it.nombre_dulce).toLowerCase();
        if (k !== clave) return it;
        return { ...it, cantidad: Math.max(1, Math.min(99, Number(it.cantidad || 1) + delta)) };
      })
    };
  });
  guardarListasCliente(idCliente, actualizadas);
  return actualizadas;
}

/**
 * Retira explícitamente un producto específico de una lista.
 *
 * @param {string|null|undefined} idCliente - UUID del cliente.
 * @param {string} idLista - Identificador de la lista.
 * @param {string} claveProducto - Código de barras o nombre del producto a quitar.
 * @returns {Array<Object>} Listas resultantes tras la eliminación del ítem.
 */
export function quitarProductoDeLista(idCliente, idLista, claveProducto) {
  const clave = String(claveProducto || '').toLowerCase();
  const actuales = leerListasCliente(idCliente);
  const actualizadas = actuales.map(lista => {
    if (lista.id !== idLista) return lista;
    return {
      ...lista,
      items: lista.items.filter(
        it => String(it.codigo_barras || it.nombre_dulce).toLowerCase() !== clave
      )
    };
  });
  guardarListasCliente(idCliente, actualizadas);
  return actualizadas;
}

/**
 * Verifica si un producto ya se encuentra contenido dentro de una lista dada.
 *
 * @param {Object|null|undefined} lista - Objeto de lista con arreglo `items`.
 * @param {string} codigoONombre - Código de barras o nombre del dulce a buscar.
 * @returns {boolean} `true` si el producto existe en la lista; `false` en caso contrario.
 */
export function productoEstaEnLista(lista, codigoONombre) {
  if (!lista || !Array.isArray(lista.items)) return false;
  const clave = String(codigoONombre || '').toLowerCase();
  if (!clave) return false;
  return lista.items.some(
    it => String(it.codigo_barras || it.nombre_dulce).toLowerCase() === clave
  );
}