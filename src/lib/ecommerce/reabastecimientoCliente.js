/**
 * @module src/lib/ecommerce/reabastecimientoCliente
 * @description Helper puro de deduplicación por sesión de navegador (`sessionStorage`) para
 * los avisos de reabastecimiento provenientes exclusivamente de `tbl_mensajes_cliente`
 * (Supabase) cuando existe una sesión de cliente autenticada.
 *
 * Reglas estrictas:
 * - Jamás genera ni dispara avisos para visitantes sin sesión iniciada ni desde restos en
 *   `localStorage`.
 * - Registra por `(id_cliente, id_mensaje)` qué avisos ya se mostraron en toast durante la
 *   sesión actual del navegador para evitar spam al recargar la página, mientras los mensajes
 *   siguen apareciendo como `sin leer` en `Mi cuenta > Mensajes` y en los contadores hasta
 *   que el cliente los abra explícitamente.
 */

/** Clave de `sessionStorage` para recordar avisos ya mostrados en toast durante esta sesión. */
const LLAVE_TOASTS_MOSTRADOS = 'candy_reab_toasts_vistos_v1';

/** Clave heredada de `localStorage` que se limpia de forma segura para evitar restos locales. */
const LLAVE_LEGACY_LOCAL = 'candy_stock_agotados_v1';

/**
 * Lee el mapa `{ [idCliente]: string[] }` de IDs de mensajes ya mostrados en toast durante
 * la sesión activa del navegador.
 *
 * @returns {Record<string, string[]>} Mapa seguro de IDs vistos.
 */
function leerVistosSesion() {
  if (typeof window === 'undefined') return {};
  try {
    const raw = sessionStorage.getItem(LLAVE_TOASTS_MOSTRADOS);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

/**
 * Persiste el mapa de IDs ya mostrados en toast dentro de `sessionStorage`.
 *
 * @param {Record<string, string[]>} mapa - Mapa actualizado por `id_cliente`.
 */
function guardarVistosSesion(mapa) {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(LLAVE_TOASTS_MOSTRADOS, JSON.stringify(mapa));
  } catch (_) {}
}

/**
 * Filtra los mensajes de reabastecimiento no leídos (`leido === false && tipo === 'reabastecimiento'`)
 * provenientes de `tbl_mensajes_cliente` que aún no han sido mostrados en toast durante la sesión
 * actual del navegador para este `idCliente`.
 *
 * @param {string} idCliente - UUID del cliente autenticado (obligatorio).
 * @param {Array<Object>} [mensajesDB=[]] - Lista de mensajes persistidos recibidos de `GET /api/clientes/perfil`.
 * @returns {Array<Object>} Mensajes de reabastecimiento no leídos listos para mostrar en toast.
 */
export function filtrarReabastecimientosParaToast(idCliente, mensajesDB = []) {
  if (typeof window === 'undefined' || !idCliente || !Array.isArray(mensajesDB)) {
    return [];
  }

  const claveCliente = String(idCliente).trim();
  if (!claveCliente) return [];

  const vistosMapa = leerVistosSesion();
  const vistosSet = new Set(Array.isArray(vistosMapa[claveCliente]) ? vistosMapa[claveCliente] : []);

  return mensajesDB.filter(
    (m) =>
      m &&
      m.tipo === 'reabastecimiento' &&
      !m.leido &&
      m.id_mensaje &&
      !vistosSet.has(String(m.id_mensaje))
  );
}

/**
 * Marca en `sessionStorage` los IDs de mensajes de reabastecimiento que ya se encolaron en toast
 * durante la sesión actual del navegador para no repetir el aviso al recargar.
 *
 * @param {string} idCliente - UUID del cliente autenticado.
 * @param {Array<string>} idsMensajes - IDs (`id_mensaje`) ya mostrados en toast.
 */
export function registrarReabastecimientosMostrados(idCliente, idsMensajes = []) {
  if (typeof window === 'undefined' || !idCliente || !Array.isArray(idsMensajes) || idsMensajes.length === 0) {
    return;
  }

  const claveCliente = String(idCliente).trim();
  if (!claveCliente) return;

  const vistosMapa = leerVistosSesion();
  const conjunto = new Set(Array.isArray(vistosMapa[claveCliente]) ? vistosMapa[claveCliente] : []);
  idsMensajes.forEach((id) => {
    if (id) conjunto.add(String(id));
  });

  // Limita a los últimos 100 IDs para mantener `sessionStorage` liviano
  vistosMapa[claveCliente] = Array.from(conjunto).slice(-100);
  guardarVistosSesion(vistosMapa);
}

/**
 * Limpia cualquier estado residual de avisos de reabastecimiento al cerrar sesión (`logout`),
 * incluyendo la clave heredada de `localStorage` si existiera en el navegador.
 *
 * @param {string|null} [idCliente=null] - UUID del cliente que cerró sesión (si está disponible).
 */
export function limpiarEstadoReabastecimientoSesion(idCliente = null) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(LLAVE_LEGACY_LOCAL);
  } catch (_) {}

  try {
    if (idCliente) {
      const mapa = leerVistosSesion();
      delete mapa[String(idCliente).trim()];
      guardarVistosSesion(mapa);
    } else {
      sessionStorage.removeItem(LLAVE_TOASTS_MOSTRADOS);
    }
  } catch (_) {}
}
