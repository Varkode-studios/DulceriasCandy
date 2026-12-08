/**
 * @module src/lib/ecommerce/metricasWeb
 * @description Módulo de telemetría y analítica web del Front-Office (Tienda en Línea).
 * Registra eventos del embudo de conversión (visitas únicas, vistas de producto,
 * adiciones al carrito/piñata, búsquedas sin resultado, clics en cotización por WhatsApp
 * e inicios de checkout) de forma asíncrona y no bloqueante para alimentar el tablero
 * de Métricas de SIGE Candy.
 *
 * Tabla de Supabase:
 * - `tbl_metricas_web` (solo inserción en segundo plano).
 *
 * Almacenamiento en cliente (`sessionStorage`):
 * - `candy_web_sid_v1`: identificador anónimo de sesión por pestaña.
 * - `candy_web_visita_ok`: bandera para deduplicar el evento `visita_tienda`.
 * - `candy_web_vistas_prod_v1`: arreglo acotado (máx. 150 SKUs) para deduplicar `vista_producto`.
 */

const KEY_SESSION_ID = 'candy_web_sid_v1';
const KEY_VISITA_REG = 'candy_web_visita_ok';
const KEY_VISTAS_PROD = 'candy_web_vistas_prod_v1';

/**
 * Obtiene o genera un identificador anónimo de sesión web persistido en `sessionStorage`.
 * Permite agrupar eventos del embudo por visita sin requerir cookies de terceros.
 *
 * @returns {string} Identificador único de sesión (`sid_...`) o `'ssr'` en entorno servidor.
 */
export function obtenerSessionIdWeb() {
  if (typeof window === 'undefined') return 'ssr';
  try {
    let sid = sessionStorage.getItem(KEY_SESSION_ID);
    if (!sid) {
      sid = `sid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(KEY_SESSION_ID, sid);
    }
    return sid;
  } catch {
    // Por qué: fallback seguro para navegadores en modo privado estricto donde sessionStorage lanza SecurityError.
    return `sid_${Date.now().toString(36)}`;
  }
}

/**
 * Clasifica el dispositivo del visitante en `'movil'` o `'escritorio'` usando ancho de viewport y User-Agent.
 *
 * @returns {'movil'|'escritorio'} Categoría del dispositivo para segmentación en reportes de SIGE Candy.
 */
export function detectarDispositivoWeb() {
  if (typeof window === 'undefined') return 'escritorio';
  const ancho = window.innerWidth || 1200;
  const ua = (navigator.userAgent || '').toLowerCase();
  if (ancho <= 768 || /android|iphone|ipad|ipod|mobile/.test(ua)) {
    return 'movil';
  }
  return 'escritorio';
}

/**
 * Registra un evento de analítica web en `tbl_metricas_web` de manera silenciosa (fire-and-forget).
 * Sanitiza tipos y recorta longitudes de texto para evitar rechazos por restricciones de columnas en PostgreSQL.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase - Cliente Supabase del navegador.
 * @param {Object} datos - Payload del evento a registrar.
 * @param {string} datos.tipo_evento - Clave del evento (ej. `'visita_tienda'`, `'vista_producto'`, `'agregar_carrito'`, `'busqueda_sin_resultado'`, `'clic_whatsapp'`).
 * @param {number|string|null} [datos.id_producto=null] - Identificador numérico del producto en `tbl_productos`.
 * @param {string|null} [datos.codigo_barras=null] - Código de barras/SKU del producto.
 * @param {string|null} [datos.nombre_producto=null] - Nombre visible del producto (truncado a 180 caracteres).
 * @param {string|null} [datos.categoria=null] - Nombre o slug de categoría (truncado a 80 caracteres).
 * @param {string|null} [datos.valor_texto=null] - Dato contextual libre como ruta o término buscado (truncado a 220 caracteres).
 * @param {number} [datos.cantidad=1] - Cantidad asociada al evento (mínimo 0).
 * @param {number} [datos.monto=0] - Importe MXN asociado al evento (redondeado a 2 decimales).
 * @param {string|null} [datos.id_cliente=null] - UUID del cliente autenticado en `tbl_clientes`, si existe sesión.
 * @returns {void}
 */
export function registrarMetricaWeb(
  supabase,
  {
    tipo_evento,
    id_producto = null,
    codigo_barras = null,
    nombre_producto = null,
    categoria = null,
    valor_texto = null,
    cantidad = 1,
    monto = 0,
    id_cliente = null
  }
) {
  if (!supabase || !tipo_evento) return;

  const payload = {
    session_id: obtenerSessionIdWeb(),
    tipo_evento,
    id_producto: id_producto ? Number(id_producto) : null,
    codigo_barras: codigo_barras ? String(codigo_barras) : null,
    nombre_producto: nombre_producto ? String(nombre_producto).slice(0, 180) : null,
    categoria: categoria ? String(categoria).slice(0, 80) : null,
    valor_texto: valor_texto ? String(valor_texto).slice(0, 220) : null,
    cantidad: Math.max(0, Number(cantidad || 1)),
    monto: Number(Number(monto || 0).toFixed(2)),
    dispositivo: detectarDispositivoWeb(),
    id_cliente: id_cliente || null
  };

  // Envío silencioso en segundo plano para no frenar la tienda
  Promise.resolve(supabase.from('tbl_metricas_web').insert([payload])).catch(() => {});
}

/**
 * Registra el evento `visita_tienda` una sola vez por sesión de pestaña para evitar inflación
 * de visitas cuando el cliente recarga o navega entre vistas de la tienda.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase - Cliente Supabase del navegador.
 * @param {string|null} [id_cliente=null] - UUID del cliente autenticado si ya inició sesión.
 * @returns {void}
 */
export function registrarVisitaUnica(supabase, id_cliente = null) {
  if (typeof window === 'undefined') return;
  try {
    if (sessionStorage.getItem(KEY_VISITA_REG)) return;
    sessionStorage.setItem(KEY_VISITA_REG, '1');
  } catch {}

  registrarMetricaWeb(supabase, {
    tipo_evento: 'visita_tienda',
    valor_texto: window.location.pathname || '/',
    id_cliente
  });
}

/**
 * Registra el evento `vista_producto` una sola vez por código de barras dentro de la sesión actual.
 * Mantiene una ventana deslizante de los últimos 150 SKUs vistos en `sessionStorage` para no exceder cuota.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase - Cliente Supabase del navegador.
 * @param {Object} datosProducto - Metadatos del producto visualizado (debe incluir `codigo_barras`).
 * @returns {void}
 */
export function registrarVistaProductoUnica(supabase, datosProducto) {
  if (typeof window === 'undefined' || !datosProducto?.codigo_barras) return;
  const clave = String(datosProducto.codigo_barras);

  try {
    const vistas = JSON.parse(sessionStorage.getItem(KEY_VISTAS_PROD) || '[]');
    if (vistas.includes(clave)) return;
    vistas.push(clave);
    sessionStorage.setItem(KEY_VISTAS_PROD, JSON.stringify(vistas.slice(-150)));
  } catch {}

  registrarMetricaWeb(supabase, {
    tipo_evento: 'vista_producto',
    ...datosProducto
  });
}