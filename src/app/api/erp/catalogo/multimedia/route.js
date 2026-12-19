/**
 * @module src/app/api/erp/catalogo/multimedia/route
 * @description API Route administrativa de **SIGE Candy** para subir y eliminar archivos
 * multimedia de productos y banners en el bucket `multimedia-candy` con candado RBAC en servidor.
 *
 * Seguridad y RBAC (`RN_S01`):
 * - Carpeta `productos/`: permitida exclusivamente para roles con `puedeGestionarFotos`
 *   (`admin` y `marketing`). Rechaza con `403` a `asesor_crm` y otros roles.
 * - Carpeta `banners/`: permitida exclusivamente para roles con `puedeGestionarBanners`
 *   (`admin` y `marketing`). Rechaza con `403` a `asesor_crm` y otros roles.
 * - Valida que todas las rutas (`storagePath`) permanezcan estrictamente dentro de `productos/`
 *   o `banners/` sin secuencias de traversal (`..`).
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { obtenerPermisosCatalogo } from '@/lib/erp/permisosCatalogo';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BUCKET_MULTIMEDIA = 'multimedia-candy';

const ROLES_SIGE_VALIDOS = new Set([
  'admin',
  'almacen_2norte',
  'asesor_crm',
  'cajero_sucursal',
  'marketing',
]);

const ROLES_CUENTAS_DEMO = {
  'admin@dulceriascandy.com': 'admin',
  'almacen2norte@dulceriascandy.com': 'almacen_2norte',
  'caja.centro@dulceriascandy.com': 'cajero_sucursal',
  'crm.mayoreo@dulceriascandy.com': 'asesor_crm',
  'marketing@dulceriascandy.com': 'marketing',
};

/**
 * Instancia el cliente Service Role de Supabase para operar Storage en servidor.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient}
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
 * Autentica al colaborador de SIGE Candy en servidor y devuelve su rol activo (`RN_S01`).
 *
 * @param {Request} request Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @returns {Promise<{ ok: boolean, rol?: string, status?: number, error?: string }>}
 */
async function autenticarColaborador(request, supabaseAdmin) {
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
        .select('rol, activo')
        .eq('id_usuario', user.id)
        .maybeSingle();

      if (perfil && perfil.activo !== false && ROLES_SIGE_VALIDOS.has(perfil.rol)) {
        return { ok: true, rol: perfil.rol };
      }
    }
  }

  const permitirDemo =
    process.env.NODE_ENV !== 'production' ||
    process.env.ALLOW_DEMO_ADMIN === 'true';

  if (permitirDemo) {
    const correo = String(
      request.headers.get('x-erp-demo-email') ||
        request.headers.get('x-erp-demo-admin') ||
        ''
    )
      .trim()
      .toLowerCase();

    if (correo && ROLES_CUENTAS_DEMO[correo]) {
      return { ok: true, rol: ROLES_CUENTAS_DEMO[correo] };
    }

    if (correo) {
      const { data: perfil } = await supabaseAdmin
        .from('tbl_perfiles_usuarios')
        .select('rol, activo')
        .eq('email', correo)
        .maybeSingle();

      if (perfil && perfil.activo !== false && ROLES_SIGE_VALIDOS.has(perfil.rol)) {
        return { ok: true, rol: perfil.rol };
      }
    }
  }

  return {
    ok: false,
    status: 401,
    error: 'Sesión no autenticada para gestionar archivos multimedia en SIGE Candy.',
  };
}

/**
 * Verifica que una ruta de Storage pertenezca estrictamente a `productos/` o `banners/`
 * sin secuencias de traversal.
 *
 * @param {string} ruta Ruta relativa dentro del bucket.
 * @param {'productos'|'banners'} carpetaEsperada Prefijo permitido.
 * @returns {boolean} `true` si la ruta es segura.
 */
function esRutaStorageValida(ruta, carpetaEsperada) {
  const limpia = String(ruta || '').trim();
  if (!limpia || limpia.includes('..') || limpia.startsWith('/')) return false;
  return limpia.startsWith(`${carpetaEsperada}/`);
}

/**
 * Sube un archivo de imagen optimizado (`.webp` / imagen de banner) al bucket `multimedia-candy`
 * validando en servidor los permisos de fotos (`productos`) o banners (`banners`).
 *
 * @param {Request} request Petición `multipart/form-data` con `file`, `storagePath` y `carpeta`.
 * @returns {Promise<NextResponse>} JSON con `{ ok, url, storage_path }`.
 */
export async function POST(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarColaborador(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const permisos = obtenerPermisosCatalogo(auth.rol);
    const formData = await request.formData();
    const archivo = formData.get('file');
    const carpeta = formData.get('carpeta') === 'banners' ? 'banners' : 'productos';
    const storagePath = String(formData.get('storagePath') || '').trim();
    const bustCache = String(formData.get('bustCache') ?? 'true') !== 'false';

    if (carpeta === 'banners' && !permisos.puedeGestionarBanners) {
      return NextResponse.json(
        { error: 'Tu rol no tiene permiso para subir fondos de banners promocionales.' },
        { status: 403 }
      );
    }

    if (carpeta === 'productos' && !permisos.puedeGestionarFotos) {
      return NextResponse.json(
        { error: 'Tu rol no tiene permiso para subir fotografías de productos.' },
        { status: 403 }
      );
    }

    if (!archivo || typeof archivo.arrayBuffer !== 'function') {
      return NextResponse.json({ error: 'No se recibió un archivo de imagen válido.' }, { status: 400 });
    }

    if (!esRutaStorageValida(storagePath, carpeta)) {
      return NextResponse.json({ error: 'Ruta de almacenamiento no válida.' }, { status: 400 });
    }

    const buffer = Buffer.from(await archivo.arrayBuffer());
    const contentType = archivo.type || 'image/webp';

    const { error: uploadErr } = await supabaseAdmin.storage
      .from(BUCKET_MULTIMEDIA)
      .upload(storagePath, buffer, {
        upsert: true,
        contentType,
        cacheControl: '31536000',
      });

    if (uploadErr) {
      return NextResponse.json(
        { error: `No se pudo subir el archivo a Storage: ${uploadErr.message}` },
        { status: 400 }
      );
    }

    const { data } = supabaseAdmin.storage.from(BUCKET_MULTIMEDIA).getPublicUrl(storagePath);
    const urlBase = data?.publicUrl || '';
    const urlFinal = bustCache && urlBase ? `${urlBase}?v=${Date.now()}` : urlBase;

    return NextResponse.json({
      ok: true,
      url: urlFinal,
      storage_path: storagePath,
    });
  } catch (err) {
    console.error('[SIGE Catalogo Multimedia POST] Error:', err);
    return NextResponse.json(
      { error: 'No se pudo subir el archivo multimedia.' },
      { status: 500 }
    );
  }
}

/**
 * Elimina uno o varios archivos obsoletos del bucket `multimedia-candy` validando en servidor
 * que el rol posea permiso de gestión de fotografías o banners.
 *
 * @param {Request} request Petición JSON con `{ rutas: string[], carpeta?: 'productos'|'banners' }`.
 * @returns {Promise<NextResponse>} JSON con `{ ok, eliminados }`.
 */
export async function DELETE(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarColaborador(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const permisos = obtenerPermisosCatalogo(auth.rol);
    const body = await request.json().catch(() => ({}));
    const carpeta = body?.carpeta === 'banners' ? 'banners' : 'productos';

    if (carpeta === 'banners' && !permisos.puedeGestionarBanners) {
      return NextResponse.json(
        { error: 'Tu rol no tiene permiso para eliminar archivos de banners.' },
        { status: 403 }
      );
    }

    if (carpeta === 'productos' && !permisos.puedeGestionarFotos) {
      return NextResponse.json(
        { error: 'Tu rol no tiene permiso para eliminar fotografías de productos.' },
        { status: 403 }
      );
    }

    const rutasValidas = [
      ...new Set(
        (Array.isArray(body?.rutas) ? body.rutas : [])
          .map(r => String(r || '').trim())
          .filter(r => esRutaStorageValida(r, carpeta))
      ),
    ];

    if (rutasValidas.length === 0) {
      return NextResponse.json({ ok: true, eliminados: 0 });
    }

    const { error } = await supabaseAdmin.storage
      .from(BUCKET_MULTIMEDIA)
      .remove(rutasValidas);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ ok: true, eliminados: rutasValidas.length });
  } catch (err) {
    console.error('[SIGE Catalogo Multimedia DELETE] Error:', err);
    return NextResponse.json(
      { error: 'No se pudieron eliminar los archivos en Storage.' },
      { status: 500 }
    );
  }
}
