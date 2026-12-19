/**
 * @module src/app/api/erp/busqueda-global/route
 * @description API Route administrativa de **SIGE Candy** (`GET /api/erp/busqueda-global?q=`)
 * que impulsa la búsqueda global extensible de registros internos en `ErpCommandPalette` (`Ctrl + K`).
 *
 * Arquitectura extensible:
 * - Las fuentes de búsqueda se declaran en el registro modular `FUENTES_BUSQUEDA`. Para incorporar
 *   futuros módulos con tablas reales (Pedidos, Cotizaciones CRM, Garantías 24h, etc.) basta con
 *   añadir un bloque declarativo al registro con sus `rolesPermitidos`, consulta acotada (`limit(5)`)
 *   y mapeo a `{ id, titulo, subtitulo, badge, icono, href }`, sin modificar el controlador ni la UI.
 *
 * Seguridad y RBAC (`RN_S01`):
 * - Nunca confía en un rol enviado desde el navegador: valida el token `Authorization: Bearer <jwt>`
 *   en Supabase Auth y resuelve el perfil activo y su `rol` desde `tbl_perfiles_usuarios`.
 * - En entornos no productivos (`NODE_ENV !== 'production'` o `ALLOW_DEMO_ADMIN=true`), admite
 *   respaldo para sesiones de prueba o colisiones de sesión en `localhost`, resolviendo el rol
 *   exclusivamente en servidor (cuentas demo oficiales o fila activa de `tbl_perfiles_usuarios`).
 * - Consulta en paralelo (`Promise.all`) únicamente las fuentes autorizadas para el rol validado
 *   y omite cualquier campo sensible (contraseñas, hashes, tokens o metadatos privados).
 *
 * Tablas de Supabase consultadas (solo lectura):
 * - `tbl_perfiles_usuarios`, `tbl_clientes`, `tbl_productos`, `tbl_categorias`, `tbl_lotes_peps`.
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/* ─────────── CONSTANTES DE SEGURIDAD RBAC Y CONFIGURACIÓN ─────────── */

/** Límite máximo de resultados por categoría para mantener latencia mínima en `Ctrl + K`. */
const LIMITE_POR_CATEGORIA = 5;

/** Roles corporativos válidos en `tbl_perfiles_usuarios` (`RN_S01`). */
const ROLES_SIGE_VALIDOS = new Set([
  'admin',
  'almacen_2norte',
  'asesor_crm',
  'cajero_sucursal',
  'marketing',
]);

/**
 * Mapa fijo de correos de demostración permitidos exclusivamente fuera de producción
 * (`NODE_ENV !== 'production'` o `ALLOW_DEMO_ADMIN=true`). El rol se determina en servidor.
 */
const ROLES_CUENTAS_DEMO = {
  'admin@dulceriascandy.com': 'admin',
  'almacen2norte@dulceriascandy.com': 'almacen_2norte',
  'caja.centro@dulceriascandy.com': 'cajero_sucursal',
  'crm.mayoreo@dulceriascandy.com': 'asesor_crm',
  'marketing@dulceriascandy.com': 'marketing',
};

/** Etiquetas legibles por rol para badges y coincidencia segura sobre el ENUM `rol_usuario`. */
const ETIQUETAS_ROL = {
  admin: 'Administrador',
  marketing: 'Marketing y Publicidad',
  almacen_2norte: 'Almacén 2 Norte',
  asesor_crm: 'Comercial CRM',
  cajero_sucursal: 'Sucursal',
};

/** Palabras clave por rol para traducir búsquedas en español a filtros `rol.in.(...)` válidos en Postgres ENUM. */
const PALABRAS_CLAVE_ROL = [
  { rol: 'admin', terminos: ['admin', 'administrador', 'direccion', 'director'] },
  { rol: 'marketing', terminos: ['marketing', 'publicidad', 'banners', 'fotos', 'diseno'] },
  { rol: 'almacen_2norte', terminos: ['almacen', 'almacen_2norte', 'bodega', 'peps', 'jefatura'] },
  { rol: 'asesor_crm', terminos: ['crm', 'asesor', 'asesor_crm', 'comercial', 'ventas', 'mayoreo'] },
  { rol: 'cajero_sucursal', terminos: ['cajero', 'cajero_sucursal', 'sucursal', 'caja', 'operador', 'qr'] },
];

/* ─────────── HELPERS DE CLIENTE SUPABASE, SANITIZACIÓN Y AUTH RBAC ─────────── */

/**
 * Instancia el cliente Service Role de Supabase para consultas de solo lectura en servidor
 * sin persistencia de sesión.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente privilegiado de Supabase.
 * @throws {Error} Si faltan `NEXT_PUBLIC_SUPABASE_URL` o `SUPABASE_SERVICE_ROLE_KEY`.
 */
function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceKey) {
    throw new Error('Faltan credenciales de Supabase en .env.local.');
  }

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Normaliza texto eliminando diacríticos y pasando a minúsculas para comparaciones en memoria.
 *
 * @param {string|null|undefined} texto Cadena original.
 * @returns {string} Cadena normalizada.
 */
function normalizarTexto(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Sanitiza un término de búsqueda antes de interpolarlo en filtros `.or()` / `ilike` de PostgREST,
 * eliminando caracteres especiales que podrían romper la sintaxis o inyectar operadores.
 *
 * @param {string|null|undefined} crudo Término enviado en `?q=`.
 * @returns {string} Término limpio acotado a 80 caracteres.
 */
function sanitizarTerminoBusqueda(crudo) {
  return String(crudo || '')
    .replace(/[,()%*\\'"`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/**
 * Valida la identidad del colaborador de respaldo en entornos no productivos (cuentas demo
 * oficiales o colaborador activo en `tbl_perfiles_usuarios` cuando existe colisión de origen
 * con sesión de tienda pública en `localhost`).
 *
 * @param {Request} request Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @returns {Promise<{ ok: boolean, rol?: string }>} Rol resuelto en servidor o rechazo.
 */
async function validarRespaldoDesarrollo(request, supabaseAdmin) {
  const permitirDemo =
    process.env.NODE_ENV !== 'production' ||
    process.env.ALLOW_DEMO_ADMIN === 'true';

  if (!permitirDemo) return { ok: false };

  const correoRespaldo = String(
    request.headers.get('x-erp-demo-email') ||
      request.headers.get('x-erp-demo-admin') ||
      ''
  )
    .trim()
    .toLowerCase();

  if (!correoRespaldo) return { ok: false };

  if (ROLES_CUENTAS_DEMO[correoRespaldo]) {
    return { ok: true, rol: ROLES_CUENTAS_DEMO[correoRespaldo] };
  }

  const { data: perfilCorreo } = await supabaseAdmin
    .from('tbl_perfiles_usuarios')
    .select('rol, activo')
    .eq('email', correoRespaldo)
    .maybeSingle();

  if (
    perfilCorreo &&
    perfilCorreo.activo !== false &&
    ROLES_SIGE_VALIDOS.has(perfilCorreo.rol)
  ) {
    return { ok: true, rol: perfilCorreo.rol };
  }

  return { ok: false };
}

/**
 * Autentica al colaborador de SIGE Candy en servidor y devuelve su rol autorizado (`RN_S01`).
 * Prioriza `Authorization: Bearer <jwt>` validado contra `tbl_perfiles_usuarios`.
 *
 * @param {Request} request Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @returns {Promise<{ ok: boolean, rol?: string, status?: number, error?: string }>} Resultado RBAC.
 */
async function autenticarColaboradorSige(request, supabaseAdmin) {
  const authHeader = request.headers.get('authorization');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace('Bearer ', '').trim();
    const {
      data: { user },
      error: authErr,
    } = await supabaseAdmin.auth.getUser(token);

    if (!authErr && user) {
      const { data: perfil } = await supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .select('id_usuario, rol, activo')
        .eq('id_usuario', user.id)
        .maybeSingle();

      if (perfil && perfil.activo !== false && ROLES_SIGE_VALIDOS.has(perfil.rol)) {
        return { ok: true, rol: perfil.rol };
      }
    }
  }

  const respaldo = await validarRespaldoDesarrollo(request, supabaseAdmin);
  if (respaldo.ok && respaldo.rol) {
    return { ok: true, rol: respaldo.rol };
  }

  return {
    ok: false,
    status: 401,
    error: 'Sesión no autorizada para búsqueda interna en SIGE Candy.',
  };
}

/* ─────────── REGISTRO DECLARATIVO DE FUENTES DE BÚSQUEDA ─────────── */

/**
 * Registro extensible de fuentes de datos consultables desde `Ctrl + K`.
 * Cada fuente define su control de acceso RBAC (`rolesPermitidos`), consulta acotada a
 * `LIMITE_POR_CATEGORIA` y transformación a ítems uniformes para `ErpCommandPalette`.
 */
const FUENTES_BUSQUEDA = [
  {
    id: 'clientes',
    titulo: 'Clientes',
    icono: 'star',
    rolesPermitidos: ['admin', 'asesor_crm'],
    /**
     * Busca compradores registrados en `tbl_clientes` por nombre, correo, teléfono, RFC o negocio.
     *
     * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
     * @param {string} q Término sanitizado.
     * @returns {Promise<Array<object>>} Resultados mapeados para la paleta.
     */
    async buscar(supabaseAdmin, q) {
      const patron = `%${q}%`;
      const { data, error } = await supabaseAdmin
        .from('tbl_clientes')
        .select(
          'id_cliente, nombre_completo, correo, telefono, tipo_cliente, es_miembro_plus, activo'
        )
        .or(
          `nombre_completo.ilike.${patron},correo.ilike.${patron},telefono.ilike.${patron},rfc.ilike.${patron},nombre_negocio.ilike.${patron}`
        )
        .order('fecha_registro', { ascending: false })
        .limit(LIMITE_POR_CATEGORIA);

      if (error || !Array.isArray(data)) return [];

      return data.map(c => {
        const partesSub = [c.correo, c.telefono].filter(Boolean);
        let badge = c.tipo_cliente === 'mayorista' ? 'Mayorista' : 'Menudeo';
        if (c.activo === false) badge = 'Suspendido';
        else if (c.es_miembro_plus) badge = 'Candy Plus';

        return {
          id: `cli-${c.id_cliente}`,
          titulo: c.nombre_completo || c.correo || 'Cliente sin nombre',
          subtitulo: partesSub.join(' · ') || 'Cartera de Clientes',
          badge,
          icono: 'star',
          href: `/clientes-admin?ver=${encodeURIComponent(c.id_cliente)}`,
        };
      });
    },
  },
  {
    id: 'productos',
    titulo: 'Catálogo',
    icono: 'tag',
    rolesPermitidos: ['admin', 'marketing', 'asesor_crm', 'almacen_2norte'],
    /**
     * Busca productos en `tbl_productos` por nombre, código de barras, marca o categoría.
     * Enruta a `/catalogo-admin?ver=<id>` para `admin`/`asesor_crm` y a `/almacen-peps?buscar=...`
     * para `almacen_2norte`, respetando el ámbito operativo de cada rol.
     *
     * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
     * @param {string} q Término sanitizado.
     * @param {string} rolActivo Rol validado en servidor.
     * @returns {Promise<Array<object>>} Resultados mapeados para la paleta.
     */
    async buscar(supabaseAdmin, q, rolActivo) {
      const patron = `%${q}%`;

      // Busca categorías coincidentes para que escribir "chocolates", "paletas", etc. encuentre sus productos
      const { data: catsCoincidentes } = await supabaseAdmin
        .from('tbl_categorias')
        .select('id_categoria')
        .ilike('nombre_categoria', patron)
        .limit(10);

      const idsCategorias = (catsCoincidentes || [])
        .map(c => Number(c.id_categoria))
        .filter(Number.isFinite);

      const filtrosOr = [
        `nombre_dulce.ilike.${patron}`,
        `codigo_barras.ilike.${patron}`,
        `marca.ilike.${patron}`,
      ];
      if (idsCategorias.length > 0) {
        filtrosOr.push(`id_categoria.in.(${idsCategorias.join(',')})`);
      }

      const { data, error } = await supabaseAdmin
        .from('tbl_productos')
        .select(
          'id_producto, nombre_dulce, codigo_barras, presentacion, precio_unitario, stock_web, activo, publicado_web, tbl_categorias(nombre_categoria)'
        )
        .or(filtrosOr.join(','))
        .order('activo', { ascending: false })
        .order('nombre_dulce', { ascending: true })
        .limit(LIMITE_POR_CATEGORIA);

      if (error || !Array.isArray(data)) return [];

      return data.map(p => {
        const categoriaNombre = p.tbl_categorias?.nombre_categoria || '';
        const precioFmt = Number.isFinite(Number(p.precio_unitario))
          ? `$${Number(p.precio_unitario).toFixed(2)}`
          : '';
        const subPartes = [p.codigo_barras, categoriaNombre, precioFmt].filter(Boolean);

        let badge = `${Number(p.stock_web || 0)} disp.`;
        if (p.activo === false) badge = 'Baja';
        else if (p.publicado_web === false) badge = 'Borrador';
        else if (Number(p.stock_web || 0) <= 0) badge = 'Agotado';

        const href =
          rolActivo === 'almacen_2norte'
            ? `/almacen-peps?buscar=${encodeURIComponent(p.codigo_barras || p.nombre_dulce || '')}`
            : `/catalogo-admin?ver=${encodeURIComponent(p.id_producto)}`;

        return {
          id: `prod-${p.id_producto}`,
          titulo: p.nombre_dulce || 'Producto sin nombre',
          subtitulo: subPartes.join(' · ') || p.presentacion || 'Catálogo',
          badge,
          icono: 'tag',
          href,
        };
      });
    },
  },
  {
    id: 'lotes_peps',
    titulo: 'Almacén PEPS',
    icono: 'box',
    rolesPermitidos: ['admin', 'almacen_2norte'],
    /**
     * Busca lotes registrados en `tbl_lotes_peps` por número de lote, código de barras o anaquel.
     *
     * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
     * @param {string} q Término sanitizado.
     * @returns {Promise<Array<object>>} Resultados mapeados para la paleta.
     */
    async buscar(supabaseAdmin, q) {
      const patron = `%${q}%`;
      const { data, error } = await supabaseAdmin
        .from('tbl_lotes_peps')
        .select(
          'id_lote, numero_lote, codigo_barras, ubicacion_anaquel, cantidad_disponible, fecha_caducidad, estado, tbl_productos(nombre_dulce)'
        )
        .or(
          `numero_lote.ilike.${patron},codigo_barras.ilike.${patron},ubicacion_anaquel.ilike.${patron}`
        )
        .order('fecha_caducidad', { ascending: true })
        .limit(LIMITE_POR_CATEGORIA);

      if (error || !Array.isArray(data)) return [];

      return data.map(l => {
        const nombreProd = l.tbl_productos?.nombre_dulce || l.codigo_barras || 'Lote PEPS';
        const subPartes = [nombreProd, l.ubicacion_anaquel].filter(Boolean);
        const badge =
          l.estado === 'Bloqueado_por_Merma_Dano'
            ? 'Merma'
            : Number(l.cantidad_disponible || 0) <= 0
              ? 'Agotado'
              : `${Number(l.cantidad_disponible || 0)} pzas`;

        return {
          id: `lote-${l.id_lote}`,
          titulo: `Lote ${l.numero_lote}`,
          subtitulo: subPartes.join(' · '),
          badge,
          icono: 'box',
          href: `/almacen-peps?ver=${encodeURIComponent(l.numero_lote)}`,
        };
      });
    },
  },
  {
    id: 'usuarios',
    titulo: 'Usuarios y Accesos',
    icono: 'users',
    rolesPermitidos: ['admin'],
    /**
     * Busca colaboradores internos en `tbl_perfiles_usuarios` (exclusivo rol `admin`) por
     * nombre completo, correo, sucursal asignada o coincidencia segura de rol ENUM.
     *
     * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
     * @param {string} q Término sanitizado.
     * @returns {Promise<Array<object>>} Resultados mapeados para la paleta.
     */
    async buscar(supabaseAdmin, q) {
      const patron = `%${q}%`;
      const qNorm = normalizarTexto(q);

      const rolesCoincidentes = PALABRAS_CLAVE_ROL.filter(entry =>
        entry.terminos.some(t => t.includes(qNorm) || qNorm.includes(t))
      ).map(entry => entry.rol);

      const filtrosOr = [
        `nombre_completo.ilike.${patron}`,
        `email.ilike.${patron}`,
        `sucursal_asignada.ilike.${patron}`,
      ];
      if (rolesCoincidentes.length > 0) {
        filtrosOr.push(`rol.in.(${rolesCoincidentes.join(',')})`);
      }

      const { data, error } = await supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .select('id_usuario, nombre_completo, email, rol, sucursal_asignada, activo')
        .or(filtrosOr.join(','))
        .order('activo', { ascending: false })
        .order('nombre_completo', { ascending: true })
        .limit(LIMITE_POR_CATEGORIA);

      if (error || !Array.isArray(data)) return [];

      return data.map(u => {
        const subPartes = [u.email, u.sucursal_asignada].filter(Boolean);
        const badge =
          u.activo === false ? 'Baja' : ETIQUETAS_ROL[u.rol] || String(u.rol || 'Interno');

        return {
          id: `usr-${u.id_usuario}`,
          titulo: u.nombre_completo || u.email || 'Colaborador',
          subtitulo: subPartes.join(' · ') || 'Personal interno',
          badge,
          icono: 'users',
          href: `/usuarios-admin?ver=${encodeURIComponent(u.id_usuario)}`,
        };
      });
    },
  },
];

/* ─────────── MANEJADOR HTTP GET ─────────── */

/**
 * Ejecuta la búsqueda global acotada (`GET /api/erp/busqueda-global?q=`) validando el rol
 * del colaborador en servidor y consultando en paralelo únicamente las fuentes autorizadas.
 *
 * @param {Request} request Petición HTTP entrante con query param `q`.
 * @returns {Promise<NextResponse>} JSON con `{ categorias: Array<{ id, titulo, items }> }`.
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarColaboradorSige(request, supabaseAdmin);

    if (!auth.ok || !auth.rol) {
      return NextResponse.json(
        { error: auth.error || 'No autorizado.' },
        { status: auth.status || 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const q = sanitizarTerminoBusqueda(searchParams.get('q'));

    if (q.length < 2) {
      return NextResponse.json({ categorias: [] });
    }

    const fuentesAutorizadas = FUENTES_BUSQUEDA.filter(f =>
      f.rolesPermitidos.includes(auth.rol)
    );

    const resultados = await Promise.all(
      fuentesAutorizadas.map(async fuente => {
        try {
          const items = await fuente.buscar(supabaseAdmin, q, auth.rol);
          if (!Array.isArray(items) || items.length === 0) return null;
          return {
            id: fuente.id,
            titulo: fuente.titulo,
            items,
          };
        } catch (errFuente) {
          console.warn(
            `[SIGE Busqueda Global] Error no crítico en fuente "${fuente.id}":`,
            errFuente?.message || errFuente
          );
          return null;
        }
      })
    );

    return NextResponse.json({
      categorias: resultados.filter(Boolean),
    });
  } catch (err) {
    console.error('[SIGE Busqueda Global] Error inesperado:', err);
    return NextResponse.json(
      { error: 'No se pudo completar la búsqueda global en este momento.' },
      { status: 500 }
    );
  }
}
