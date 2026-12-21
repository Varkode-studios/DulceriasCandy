/**
 * @module src/lib/supabase/client
 * @description Fábrica del cliente de Supabase para entorno navegador (`@supabase/ssr`) con
 * **aislamiento estricto de sesión** entre la Tienda en Línea (Front-Office) y **SIGE Candy**
 * (Back-Office).
 *
 * Por qué existen dos singletons con distinta `cookieOptions.name` / `storageKey`:
 * - La tienda pública y SIGE Candy comparten origen (`localhost:3000` o el mismo dominio web),
 *   pero manejan cuentas completamente distintas (`tbl_clientes` vs. `tbl_perfiles_usuarios`).
 * - Si ambos compartieran la cookie por defecto (`sb-<project>-auth-token`), iniciar sesión
 *   como cliente en una pestaña sobrescribiría el JWT del colaborador en SIGE Candy (y viceversa),
 *   provocando cierres de sesión mutuos y errores 403 al trabajar con ambas pestañas abiertas.
 * - Al asignar `cookieOptions: { name: 'sb-sige-candy-erp-auth' }` exclusivamente a las rutas de
 *   SIGE Candy, cada entorno conserva su propio JWT, refresco automático y `signOut()` independiente.
 *
 * Para operaciones privilegiadas de servidor (`SUPABASE_SERVICE_ROLE_KEY`), usar
 * `@supabase/supabase-js` únicamente dentro de API Routes (`src/app/api/**`).
 */
import { createBrowserClient } from '@supabase/ssr';

/** Prefijos de ruta pertenecientes al Back-Office (SIGE Candy). */
const RUTAS_SIGE_CANDY = [
  '/login',
  '/inicio',
  '/dashboard',
  '/metricas',
  '/catalogo-admin',
  '/cupones-recetas',
  '/almacen-peps',
  '/surtido-picking',
  '/pedidos-web',
  '/entrega-qr',
  '/crm-cotizaciones',
  '/facturacion-cfdi',
  '/usuarios-admin',
  '/clientes-admin',
  '/auditoria',
  '/modulo'
];

/** Nombre aislado de cookie y `storageKey` para sesiones del personal interno de SIGE Candy. */
export const COOKIE_AUTH_SIGE_CANDY = 'sb-sige-candy-erp-auth';

/** Instancias singleton cacheadas en navegador (una para Tienda, otra para SIGE Candy). */
let clienteTiendaSingleton = null;
let clienteErpSingleton = null;

/**
 * Determina si un `pathname` del navegador pertenece al panel interno SIGE Candy.
 *
 * @param {string} [pathname=''] - Ruta actual (`window.location.pathname`).
 * @returns {boolean} `true` si corresponde a SIGE Candy (Back-Office).
 */
export function esRutaSigeCandy(pathname = '') {
  const limpio = String(pathname || '').toLowerCase();
  return RUTAS_SIGE_CANDY.some(
    (ruta) => limpio === ruta || limpio.startsWith(`${ruta}/`)
  );
}

/**
 * Crea o devuelve el cliente singleton de Supabase correspondiente al ámbito activo
 * (`'erp'` para SIGE Candy o `'tienda'` para el E-Commerce público).
 *
 * Si se omite `ambito`, detecta automáticamente el entorno según `window.location.pathname`,
 * manteniendo 100% de compatibilidad con todas las importaciones existentes.
 *
 * @param {'auto'|'tienda'|'erp'} [ambito='auto'] - Ámbito explícito de sesión o detección automática por ruta.
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente Supabase aislado para el ámbito activo.
 */
export function createClient(ambito = 'auto') {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const usarErp =
    ambito === 'erp' ||
    (ambito === 'auto' &&
      typeof window !== 'undefined' &&
      esRutaSigeCandy(window.location.pathname));

  // En SSR/prerender no cacheamos singletons globales entre solicitudes
  if (typeof window === 'undefined') {
    return createBrowserClient(url, anonKey, {
      isSingleton: false,
      ...(usarErp ? { cookieOptions: { name: COOKIE_AUTH_SIGE_CANDY } } : {})
    });
  }

  if (usarErp) {
    if (!clienteErpSingleton) {
      clienteErpSingleton = createBrowserClient(url, anonKey, {
        isSingleton: false,
        cookieOptions: { name: COOKIE_AUTH_SIGE_CANDY }
      });
    }
    return clienteErpSingleton;
  }

  if (!clienteTiendaSingleton) {
    clienteTiendaSingleton = createBrowserClient(url, anonKey, {
      isSingleton: false
    });
  }
  return clienteTiendaSingleton;
}