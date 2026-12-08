/**
 * @module src/lib/supabase/client
 * @description Fábrica del cliente de Supabase para entorno navegador (`@supabase/ssr`).
 * Utilizado tanto por los componentes cliente de la Tienda en Línea (Front-Office)
 * como por los módulos de SIGE Candy (Back-Office). Emplea exclusivamente la llave
 * pública anónima (`NEXT_PUBLIC_SUPABASE_ANON_KEY`), por lo que todas las consultas
 * respetan las políticas RLS configuradas en PostgreSQL y sincronizan cookies de sesión SSR.
 *
 * Para operaciones privilegiadas de servidor (`SUPABASE_SERVICE_ROLE_KEY`), usar
 * `@supabase/supabase-js` únicamente dentro de API Routes (`src/app/api/**`).
 */
import { createBrowserClient } from '@supabase/ssr'

/**
 * Crea una instancia de cliente Supabase configurada para el navegador.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente Supabase listo para consultas, Auth y Realtime en el cliente.
 */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  )
}