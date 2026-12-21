/**
 * @module src/lib/ecommerce/notificacionesTienda
 * @description Bus global de notificaciones tipo toast y sincronización de buzón para el
 * Front-Office (Tienda en Línea de Dulcerías Candy).
 *
 * Permite disparar avisos desacoplados desde cualquier vista o librería hacia `<TiendaToastHost />`
 * mediante `CustomEvent` en `window` (con soporte de cola secuencial, miniatura opcional, botón
 * de acción y persistencia temporal en `sessionStorage` durante redirecciones). También expone
 * el evento ligero `EVENTO_MENSAJES_ACTUALIZADOS` para sincronizar el punto indicador de mensajes
 * sin leer en el encabezado `Mi cuenta`.
 *
 * Eventos y almacenamiento:
 * - Evento DOM toasts: `candy-tienda-aviso` (`EVENTO_AVISO_TIENDA`).
 * - Evento DOM buzón: `candy-mensajes-actualizados` (`EVENTO_MENSAJES_ACTUALIZADOS`).
 * - `sessionStorage`: `candy_tienda_aviso_pendiente` (`LLAVE_AVISO_PENDIENTE`).
 */

/** Nombre del evento personalizado en `window` que escucha `<TiendaToastHost />`. */
export const EVENTO_AVISO_TIENDA = 'candy-tienda-aviso';

/** Evento ligero emitido al leer o actualizar mensajes del cliente para sincronizar los contadores del encabezado. */
export const EVENTO_MENSAJES_ACTUALIZADOS = 'candy-mensajes-actualizados';

/** Evento ligero emitido al cerrar sesión para vaciar la cola de toasts pendientes (ej. reabastecimiento). */
export const EVENTO_LIMPIAR_TOASTS = 'candy-tienda-limpiar-toasts';

/** Evento ligero emitido cuando se reciben existencias actualizadas desde `/api/productos/stock` para sincronizar vistas sin `F5`. */
export const EVENTO_STOCK_ACTUALIZADO = 'candy-stock-actualizado';

/** Canal `BroadcastChannel` del mismo origen usado por SIGE Candy para avisar reabastecimientos y cambios de stock en vivo sin WebSockets. */
export const CANAL_SYNC_REABASTECIMIENTO = 'candy_reabastecimiento_sync';

/** Canal `BroadcastChannel` del mismo origen para sincronizar al instante cambios de catálogo y galerías entre SIGE Candy y la tienda. */
export const CANAL_SYNC_CATALOGO = 'candy_catalogo_sync';

/** Canal `BroadcastChannel` del mismo origen para sincronizar al instante Saldo a Favor, perfil, estatus y reglas Candy Plus entre SIGE Candy y la tienda. */
export const CANAL_SYNC_CUENTA_CLIENTE = 'candy_cuenta_cliente_sync';

/** Canal `BroadcastChannel` del mismo origen para sincronizar al instante cupones, recetas interactivas y plantillas de aguinaldos entre SIGE Candy y la tienda. */
export const CANAL_SYNC_MARKETING = 'candy_marketing_sync';

/** Clave de `sessionStorage` usada para conservar un aviso durante cambios de ruta inmediatos. */
export const LLAVE_AVISO_PENDIENTE = 'candy_tienda_aviso_pendiente';

/**
 * Lanza una notificación global limpia en formato píldora en toda la tienda Dulcerías Candy.
 * Si `persistirNavegacion` es `true`, almacena el payload serializable en `sessionStorage` en lugar
 * de emitir el evento de inmediato para que sobreviva a una navegación entre rutas.
 *
 * @param {Object} opciones - Configuración visual y de comportamiento del aviso.
 * @param {string} [opciones.titulo=''] - Línea principal en negrita (obligatoria; si está vacía se ignora el aviso).
 * @param {string} [opciones.mensaje=''] - Subtítulo opcional (ej. nombre del dulce o conteo de existencias).
 * @param {'marca'|'exito'|'error'|'alerta'|'neutro'} [opciones.tipo='marca'] - Variante semántica visual de la píldora de notificación.
 * @param {'favorito'|'favorito-off'|'carrito'|'check'|'alerta'|'error'|'lock'|'pinata'|'info'|'cuenta'|'logout'} [opciones.icono='check'] - Identificador del ícono SVG de respaldo.
 * @param {string} [opciones.imagen=''] - URL opcional de miniatura circular del producto (usa `icono` como fallback).
 * @param {{ texto: string, href?: string, onClick?: () => void }|null} [opciones.accion=null] - Botón micro-píldora opcional dentro del toast.
 * @param {'normal'|'bienvenida'|'stock'} [opciones.prioridad='normal'] - Prioridad para ordenar la cola secuencial y evitar colisiones con la bienvenida.
 * @param {boolean} [opciones.esperarCierreActual=false] - Si es `true`, encola el aviso en FIFO esperando a que cierre el toast activo.
 * @param {number} [opciones.duracion=2800] - Tiempo visible en milisegundos antes de cerrarse automáticamente.
 * @param {boolean} [opciones.persistirNavegacion=false] - Si hay cambio de ruta inmediato, conserva el aviso para la siguiente vista.
 * @returns {void}
 */
export function notificarTienda({
  titulo = '',
  mensaje = '',
  tipo = 'marca',
  icono = 'check',
  imagen = '',
  accion = null,
  prioridad = 'normal',
  esperarCierreActual = false,
  duracion = 2800,
  persistirNavegacion = false
}) {
  // Por qué: previene fallos durante SSR en Next.js y evita mostrar toasts vacíos.
  if (typeof window === 'undefined' || !titulo) return;

  const accionNormalizada =
    accion && accion.texto
      ? {
          texto: String(accion.texto),
          href: accion.href ? String(accion.href) : '',
          onClick: typeof accion.onClick === 'function' ? accion.onClick : null
        }
      : null;

  const detail = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    titulo: String(titulo),
    mensaje: mensaje ? String(mensaje) : '',
    tipo,
    icono,
    imagen: imagen ? String(imagen) : '',
    accion: accionNormalizada,
    prioridad,
    esperarCierreActual: Boolean(esperarCierreActual),
    duracion
  };

  if (persistirNavegacion) {
    try {
      // Por qué: se incluye `ts` para descartar avisos obsoletos si la navegación nunca se completó,
      // y se omite `onClick` (no serializable) conservando `href` si existe.
      const serializable = {
        ...detail,
        accion: accionNormalizada
          ? { texto: accionNormalizada.texto, href: accionNormalizada.href }
          : null,
        ts: Date.now()
      };
      sessionStorage.setItem(LLAVE_AVISO_PENDIENTE, JSON.stringify(serializable));
      return;
    } catch (_) {}
  }

  window.dispatchEvent(
    new CustomEvent(EVENTO_AVISO_TIENDA, { detail })
  );
}

/**
 * Emite el evento global de sincronización del conteo de mensajes sin leer para actualizar
 * inmediatamente los contadores de `Mi cuenta` en el encabezado y, opcionalmente, refrescar
 * la lista abierta en `MiCuentaPanel` sin recargar la página ni reiniciar el scroll.
 *
 * @param {number} [noLeidos=0] - Conteo actualizado de mensajes sin leer en el buzón del cliente.
 * @param {Array<Object>} [mensajesDB] - Lista opcional más reciente de `tbl_mensajes_cliente`.
 * @returns {void}
 */
export function notificarMensajesActualizados(noLeidos = 0, mensajesDB) {
  if (typeof window === 'undefined') return;
  const detail = { noLeidos: Math.max(0, Number(noLeidos || 0)) };
  if (Array.isArray(mensajesDB)) {
    detail.mensajesDB = mensajesDB;
  }
  window.dispatchEvent(
    new CustomEvent(EVENTO_MENSAJES_ACTUALIZADOS, { detail })
  );
}

/**
 * Vacía cualquier toast en cola FIFO pendiente (p. ej. avisos de reabastecimiento) y limpia
 * respiros pendientes al cerrar sesión para impedir avisos residuales a visitantes invitados.
 *
 * @returns {void}
 */
export function limpiarColaToasts() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(EVENTO_LIMPIAR_TOASTS));
}

/**
 * Emite un ping ligero por `BroadcastChannel` en el mismo origen cuando SIGE Candy confirma
 * nuevos avisos de reabastecimiento, permitiendo que pestañas abiertas de la tienda revaliden
 * `GET /api/clientes/perfil?soloMensajes=1` al instante sin WebSockets ni recargar la página.
 *
 * @returns {void}
 */
export function publicarPingReabastecimiento() {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const canal = new BroadcastChannel(CANAL_SYNC_REABASTECIMIENTO);
    canal.postMessage({ tipo: 'reabastecimiento', ts: Date.now() });
    canal.close();
  } catch (_) {}
}

/**
 * Emite un ping ligero por `BroadcastChannel` en el mismo origen ante **cualquier** cambio de
 * existencias o disponibilidad web en SIGE Candy (reducción, agotado `0`, reactivación o entrada PEPS),
 * permitiendo que las pestañas abiertas de la tienda revaliden `/api/productos/stock` al instante.
 *
 * @param {Array<string|number>} [idsAfectados=[]] - IDs o códigos de barras afectados (opcional).
 * @returns {void}
 */
export function publicarPingStock(idsAfectados = []) {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ids = (Array.isArray(idsAfectados) ? idsAfectados : [idsAfectados])
      .map((x) => String(x || '').trim())
      .filter(Boolean);
    const canal = new BroadcastChannel(CANAL_SYNC_REABASTECIMIENTO);
    canal.postMessage({ tipo: 'stock_actualizado', ids, ts: Date.now() });
    canal.close();
  } catch (_) {}
}

/**
 * Emite en `window` el mapa de existencias más reciente obtenido desde `GET /api/productos/stock`
 * para mantener sincronizados en vivo `TiendaCandy` y `MiCuentaPanel` sin recargar ni mover scroll.
 *
 * @param {Array<Object>} [productos=[]] - Arreglo de registros mínimos devueltos por `/api/productos/stock`.
 * @returns {void}
 */
export function notificarStockActualizado(productos = []) {
  if (typeof window === 'undefined' || !Array.isArray(productos) || productos.length === 0) return;
  window.dispatchEvent(
    new CustomEvent(EVENTO_STOCK_ACTUALIZADO, { detail: { productos } })
  );
}

/**
 * Emite un ping instantáneo por `BroadcastChannel` en el mismo origen cuando SIGE Candy
 * agrega, edita, reordena o elimina fotografías o datos de productos, haciendo que cualquier
 * pestaña abierta de la tienda refresque su vista al instante sin F5 (en complemento a
 * Supabase Realtime para otros usuarios y dispositivos).
 *
 * @param {string} [origen='galeria'] Etiqueta informativa del cambio emitido.
 * @returns {void}
 */
export function publicarPingCatalogo(origen = 'galeria') {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const canal = new BroadcastChannel(CANAL_SYNC_CATALOGO);
    canal.postMessage({ tipo: 'catalogo', origen, ts: Date.now() });
    canal.close();
  } catch (_) {}
}

/**
 * Emite un ping instantáneo por `BroadcastChannel` en el mismo origen cuando SIGE Candy
 * modifica el Saldo a Favor, expediente, estatus o reglas globales Candy Plus de un cliente,
 * permitiendo que `MiCuentaPanel` y `TiendaCandy` reflejen el cambio en vivo sin recargar (F5).
 *
 * @param {string|null} [idCliente=null] - UUID del cliente afectado (`null` si es cambio global como Candy Plus).
 * @param {string} [motivo='saldo'] - Motivo del cambio (`'saldo'`, `'expediente'`, `'estatus'`, `'config_plus'`).
 * @returns {void}
 */
export function publicarPingCuentaCliente(idCliente = null, motivo = 'saldo') {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const canal = new BroadcastChannel(CANAL_SYNC_CUENTA_CLIENTE);
    canal.postMessage({
      tipo: 'cuenta_cliente',
      id_cliente: idCliente || null,
      motivo,
      ts: Date.now()
    });
    canal.close();
  } catch (_) {}
}

/**
 * Emite un ping instantáneo por `BroadcastChannel` en el mismo origen cuando SIGE Candy
 * crea, edita o desactiva cupones, recetas o plantillas de aguinaldos para refrescar
 * la Tienda en Línea y otras pestañas de SIGE Candy al instante sin F5.
 *
 * @param {'cupon'|'receta'|'aguinaldo'|'general'} [origen='general'] Módulo actualizado.
 * @returns {void}
 */
export function publicarPingMarketing(origen = 'general') {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const canal = new BroadcastChannel(CANAL_SYNC_MARKETING);
    canal.postMessage({ tipo: 'marketing', origen, ts: Date.now() });
    canal.close();
  } catch (_) {}
}
