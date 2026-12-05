// Ruta: src/lib/ecommerce/listasCliente.js

const PREFIJO_LLAVE = 'candy_listas_cliente_v1_';
export const EVENTO_LISTAS_ACTUALIZADAS = 'candy-listas-actualizadas';

function llaveCliente(idCliente) {
  return `${PREFIJO_LLAVE}${idCliente || 'invitado'}`;
}

function listaFavoritosBase() {
  return {
    id: 'favoritos',
    nombre: 'Mis favoritos',
    esFavoritos: true,
    creadaEn: new Date().toISOString(),
    items: []
  };
}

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

export function leerListasCliente(idCliente) {
  if (typeof window === 'undefined') return [listaFavoritosBase()];
  try {
    const raw = localStorage.getItem(llaveCliente(idCliente));
    if (!raw) return [listaFavoritosBase()];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return [listaFavoritosBase()];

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

export function eliminarListaPersonalizada(idCliente, idLista) {
  const actuales = leerListasCliente(idCliente);
  const actualizadas = actuales.filter(l => l.esFavoritos || l.id !== idLista);
  guardarListasCliente(idCliente, actualizadas);
  return actualizadas;
}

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

export function alternarFavoritoCliente(idCliente, producto) {
  return alternarProductoEnLista(idCliente, 'favoritos', producto);
}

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

export function productoEstaEnLista(lista, codigoONombre) {
  if (!lista || !Array.isArray(lista.items)) return false;
  const clave = String(codigoONombre || '').toLowerCase();
  if (!clave) return false;
  return lista.items.some(
    it => String(it.codigo_barras || it.nombre_dulce).toLowerCase() === clave
  );
}