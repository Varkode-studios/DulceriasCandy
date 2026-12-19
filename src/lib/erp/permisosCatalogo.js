/**
 * @module src/lib/erp/permisosCatalogo
 * @description Matriz centralizada de permisos granulares RBAC para el módulo
 * **Catálogo y Precios** (`/catalogo-admin`) y **Promociones y Banners** (`/catalogo-admin?tab=banners`)
 * de **SIGE Candy**.
 *
 * Reglas de negocio y seguridad (`RN_S01`):
 * - **Nunca** asigna permisos de administrador por defecto cuando el rol es desconocido o nulo.
 * - Se comparte entre interfaz cliente y los endpoints de servidor (`/api/erp/catalogo` y
 *   `/api/erp/catalogo/multimedia`) para mantener una única fuente de verdad sin divergencias.
 *
 * Matriz de capacidades:
 * - `admin` (Dirección): acceso total (comercial, precios, descuentos, SKU, fotos y banners).
 * - `marketing` (Marketing y Publicidad): acceso completo a `Promociones y Banners`, fotos
 *   individuales y subida masiva; solo lectura en precios, descuentos, alta/baja de SKU y Excel.
 * - `asesor_crm` (Ejecutivo Comercial CRM): acceso completo a alta/edición/baja de productos,
 *   precios, descuentos y Excel comercial; solo lectura en galería fotográfica y sin acceso a banners.
 */

/** Roles internos de SIGE Candy autorizados para ingresar a `/catalogo-admin`. */
export const ROLES_ACCESO_CATALOGO = ['admin', 'marketing', 'asesor_crm'];

/** Permisos nulos por defecto para cualquier rol no autorizado o sesión inválida (`RN_S01`). */
export const SIN_PERMISOS_CATALOGO = Object.freeze({
  puedeVerCatalogo: false,
  puedeGestionarComercial: false,
  puedeGestionarFotos: false,
  puedeGestionarBanners: false,
});

/**
 * Mapa declarativo de capacidades por rol interno dentro del ecosistema de Catálogo y Banners.
 */
export const PERMISOS_CATALOGO = Object.freeze({
  admin: Object.freeze({
    puedeVerCatalogo: true,
    puedeGestionarComercial: true,
    puedeGestionarFotos: true,
    puedeGestionarBanners: true,
  }),
  marketing: Object.freeze({
    puedeVerCatalogo: true,
    puedeGestionarComercial: false,
    puedeGestionarFotos: true,
    puedeGestionarBanners: true,
  }),
  asesor_crm: Object.freeze({
    puedeVerCatalogo: true,
    puedeGestionarComercial: true,
    puedeGestionarFotos: false,
    puedeGestionarBanners: false,
  }),
});

/**
 * Resuelve las capacidades de catálogo y banners para un rol dado.
 * Jamás concede permisos de respaldo si el rol no está explícitamente autorizado (`RN_S01`).
 *
 * @param {string|null|undefined} rol Clave de rol (`admin`, `marketing`, `asesor_crm`, etc.).
 * @returns {{ puedeVerCatalogo: boolean, puedeGestionarComercial: boolean, puedeGestionarFotos: boolean, puedeGestionarBanners: boolean }}
 */
export function obtenerPermisosCatalogo(rol) {
  const clave = String(rol || '').trim();
  return PERMISOS_CATALOGO[clave] || SIN_PERMISOS_CATALOGO;
}

/**
 * Construye los encabezados de autenticación para invocar API Routes protegidas de SIGE Candy
 * (`/api/erp/catalogo`, `/api/erp/catalogo/multimedia`, `/api/erp/busqueda-global`).
 * Prioriza el token JWT `Bearer` de Supabase Auth y adjunta el correo local únicamente para
 * habilitar el respaldo controlado en entornos de desarrollo (ignorado en producción).
 *
 * @param {object} [supabase] Cliente Supabase del navegador.
 * @returns {Promise<Record<string, string>>} Encabezados HTTP de autorización.
 */
export async function obtenerHeadersAuthErp(supabase) {
  const headers = {};
  if (supabase?.auth?.getSession) {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }
    } catch {}
  }

  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem('candy_erp_sesion');
      if (raw) {
        const parsed = JSON.parse(raw);
        const correo = String(parsed?.correo || parsed?.email || '').trim();
        if (correo) {
          headers['x-erp-demo-email'] = correo;
        }
      }
    } catch {}
  }

  return headers;
}
