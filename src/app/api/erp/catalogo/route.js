/**
 * @module src/app/api/erp/catalogo/route
 * @description API Route administrativa de **SIGE Candy** que centraliza todas las escrituras
 * del módulo **Catálogo y Precios** y **Promociones y Banners** con validación RBAC estricta
 * en servidor y lista blanca (*whitelist*) de campos por rol.
 *
 * Seguridad y RBAC (`RN_S01`):
 * - Valida la identidad del colaborador en servidor mediante `Authorization: Bearer <jwt>`
 *   contrastado contra `tbl_perfiles_usuarios` (`activo !== false`). Nunca confía en un rol
 *   enviado desde el navegador.
 * - En entornos no productivos (`NODE_ENV !== 'production'` o `ALLOW_DEMO_ADMIN=true`), admite
 *   respaldo para sesiones de prueba resolviendo el rol exclusivamente en servidor.
 * - Aplica la matriz `PERMISOS_CATALOGO`:
 *   * `admin`: operaciones comerciales, galería y banners.
 *   * `marketing`: únicamente `sincronizar_galeria` (solo `tbl_producto_imagenes` + `imagen_url`)
 *     y CRUD de `tbl_promociones_banners`; rechaza con `403` cualquier cambio de precio, descuento,
 *     alta, baja, reactivación o publicación de SKU.
 *   * `asesor_crm`: operaciones comerciales (`crear_producto`, `editar_producto`, `baja_producto`,
 *     `reactivar_producto`, `publicar_borradores`, `eliminar_borradores`, `descuento_masivo`,
 *     `importar_excel`) filtrando `imagen_url` fuera del payload; rechaza con `403` cualquier
 *     operación de galería o banners.
 *
 * Tablas de Supabase modificadas (vía `SUPABASE_SERVICE_ROLE_KEY`):
 * - `tbl_productos`, `tbl_producto_imagenes`, `tbl_promociones_banners`, `tbl_bitacora_auditoria`.
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { obtenerPermisosCatalogo } from '@/lib/erp/permisosCatalogo';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/* ─────────── CONSTANTES RBAC Y WHITELISTS DE CAMPOS ─────────── */

/** Roles internos válidos en `tbl_perfiles_usuarios` (`RN_S01`). */
const ROLES_SIGE_VALIDOS = new Set([
  'admin',
  'almacen_2norte',
  'asesor_crm',
  'cajero_sucursal',
  'marketing',
]);

/** Mapa fijo de correos demo permitidos exclusivamente en desarrollo; el rol vive en servidor. */
const CUENTAS_DEMO_SERVIDOR = {
  'admin@dulceriascandy.com': {
    rol: 'admin',
    nombre: 'Dirección / Administrador General',
  },
  'almacen2norte@dulceriascandy.com': {
    rol: 'almacen_2norte',
    nombre: 'Jefatura de Almacén (Sucursal 2 Norte)',
  },
  'caja.centro@dulceriascandy.com': {
    rol: 'cajero_sucursal',
    nombre: 'Operador Sucursal Click & Collect',
  },
  'crm.mayoreo@dulceriascandy.com': {
    rol: 'asesor_crm',
    nombre: 'Ejecutivo Comercial CRM y Posventa',
  },
  'marketing@dulceriascandy.com': {
    rol: 'marketing',
    nombre: 'Marketing y Publicidad',
  },
};

/** Columnas comerciales permitidas en alta y edición de `tbl_productos` (excluye `imagen_url`). */
const CAMPOS_COMERCIALES_PRODUCTO = [
  'codigo_barras',
  'nombre_dulce',
  'descripcion',
  'id_categoria',
  'marca',
  'temporadas',
  'presentacion',
  'piezas_por_paquete',
  'etiqueta_web',
  'publicado_web',
  'precio_unitario',
  'precio_mayoreo_5_mas',
  'porcentaje_descuento',
  'descuento_inicio',
  'descuento_fin',
  'tope_maximo_compra',
  'stock_web',
  'es_transaccional',
];

/* ─────────── CLIENTE ADMIN Y AUTENTICACIÓN RBAC EN SERVIDOR ─────────── */

/**
 * Crea el cliente administrativo de Supabase (Service Role) para operar escrituras protegidas
 * únicamente en servidor.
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
 * Valida el respaldo controlado de desarrollo (`NODE_ENV !== 'production'` o `ALLOW_DEMO_ADMIN=true`)
 * resolviendo el rol real exclusivamente en servidor.
 *
 * @param {Request} request Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @returns {Promise<{ ok: boolean, rol?: string, nombre?: string, email?: string, id_usuario?: string|null }>}
 */
async function validarRespaldoDesarrollo(request, supabaseAdmin) {
  const permitirDemo =
    process.env.NODE_ENV !== 'production' ||
    process.env.ALLOW_DEMO_ADMIN === 'true';

  if (!permitirDemo) return { ok: false };

  const correo = String(
    request.headers.get('x-erp-demo-email') ||
      request.headers.get('x-erp-demo-admin') ||
      ''
  )
    .trim()
    .toLowerCase();

  if (!correo) return { ok: false };

  if (CUENTAS_DEMO_SERVIDOR[correo]) {
    return {
      ok: true,
      rol: CUENTAS_DEMO_SERVIDOR[correo].rol,
      nombre: CUENTAS_DEMO_SERVIDOR[correo].nombre,
      email: correo,
      id_usuario: null,
    };
  }

  const { data: perfil } = await supabaseAdmin
    .from('tbl_perfiles_usuarios')
    .select('id_usuario, nombre_completo, email, rol, activo')
    .eq('email', correo)
    .maybeSingle();

  if (perfil && perfil.activo !== false && ROLES_SIGE_VALIDOS.has(perfil.rol)) {
    return {
      ok: true,
      rol: perfil.rol,
      nombre: perfil.nombre_completo || perfil.email,
      email: perfil.email,
      id_usuario: perfil.id_usuario,
    };
  }

  return { ok: false };
}

/**
 * Autentica al colaborador interno de SIGE Candy en servidor y resuelve su rol activo (`RN_S01`).
 *
 * @param {Request} request Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @returns {Promise<{ ok: boolean, rol?: string, nombre?: string, email?: string, id_usuario?: string|null, status?: number, error?: string }>}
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
        .select('id_usuario, nombre_completo, email, rol, activo')
        .eq('id_usuario', user.id)
        .maybeSingle();

      if (perfil && perfil.activo !== false && ROLES_SIGE_VALIDOS.has(perfil.rol)) {
        return {
          ok: true,
          rol: perfil.rol,
          nombre: perfil.nombre_completo || perfil.email || 'Colaborador',
          email: perfil.email || user.email || '',
          id_usuario: perfil.id_usuario,
        };
      }
    }
  }

  const respaldo = await validarRespaldoDesarrollo(request, supabaseAdmin);
  if (respaldo.ok) return respaldo;

  return {
    ok: false,
    status: 401,
    error: 'Sesión no autenticada o inactiva en SIGE Candy.',
  };
}

/* ─────────── HELPERS DE SANITIZACIÓN Y WHITELIST DE PAYLOADS ─────────── */

/**
 * Extrae y normaliza únicamente las columnas comerciales permitidas de un producto.
 * Solo incluye `imagen_url` cuando `permitirImagen` es `true` (`admin`).
 *
 * @param {object} entrada Datos enviados desde el formulario del cliente.
 * @param {boolean} permitirImagen `true` únicamente si el rol autenticado puede modificar fotos.
 * @returns {Record<string, unknown>} Objeto filtrado listo para persistir en `tbl_productos`.
 */
function construirPayloadComercial(entrada = {}, permitirImagen = false) {
  const limpio = {};
  for (const campo of CAMPOS_COMERCIALES_PRODUCTO) {
    if (Object.prototype.hasOwnProperty.call(entrada, campo)) {
      limpio[campo] = entrada[campo];
    }
  }

  if (limpio.id_categoria !== undefined) {
    limpio.id_categoria = Number(limpio.id_categoria);
  }
  if (limpio.precio_unitario !== undefined) {
    const p = Number(limpio.precio_unitario);
    limpio.precio_unitario = Number.isFinite(p) ? p : 0;
  }
  if (limpio.precio_mayoreo_5_mas !== undefined) {
    const pm = Number(limpio.precio_mayoreo_5_mas);
    limpio.precio_mayoreo_5_mas = Number.isFinite(pm) ? pm : 0;
  }
  if (limpio.porcentaje_descuento !== undefined) {
    const d = Math.max(0, Math.min(99, Math.round(Number(limpio.porcentaje_descuento) || 0)));
    limpio.porcentaje_descuento = d;
  }
  if (limpio.piezas_por_paquete !== undefined) {
    limpio.piezas_por_paquete = Math.max(0, Math.round(Number(limpio.piezas_por_paquete) || 0));
  }
  if (limpio.tope_maximo_compra !== undefined) {
    limpio.tope_maximo_compra = Math.max(1, Math.round(Number(limpio.tope_maximo_compra) || 20));
  }
  if (limpio.stock_web !== undefined) {
    limpio.stock_web = Math.max(0, Math.round(Number(limpio.stock_web) || 0));
  }
  if (limpio.temporadas !== undefined) {
    limpio.temporadas = Array.isArray(limpio.temporadas)
      ? Array.from(new Set(limpio.temporadas.map(t => String(t || '').trim().toLowerCase()).filter(Boolean)))
      : [];
  }

  if (permitirImagen && Object.prototype.hasOwnProperty.call(entrada, 'imagen_url')) {
    limpio.imagen_url = entrada.imagen_url ? String(entrada.imagen_url).trim() : null;
  }

  return limpio;
}

/**
 * Construye una respuesta HTTP `403 Forbidden` uniforme cuando el rol intenta una operación
 * fuera de su matriz `PERMISOS_CATALOGO`.
 *
 * @param {string} mensaje Explicación clara en español de México.
 * @returns {NextResponse} Respuesta `403`.
 */
function denegar(mensaje) {
  return NextResponse.json({ error: mensaje }, { status: 403 });
}

/* ─────────── MANEJADORES HTTP: POST, PATCH, DELETE ─────────── */

/**
 * Procesa creaciones e importaciones en Catálogo y Banners:
 * - `crear_producto` (`admin`, `asesor_crm`)
 * - `importar_excel` (`admin`, `asesor_crm`)
 * - `crear_banner` (`admin`, `marketing`)
 *
 * @param {Request} request Petición HTTP con JSON `{ accion, ... }`.
 * @returns {Promise<NextResponse>} Resultado de la operación.
 */
export async function POST(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarColaborador(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const permisos = obtenerPermisosCatalogo(auth.rol);
    const body = await request.json().catch(() => ({}));
    const accion = String(body?.accion || '').trim();
    const ahoraIso = new Date().toISOString();

    if (accion === 'crear_producto') {
      if (!permisos.puedeGestionarComercial) {
        return denegar(
          'Tu rol no tiene permiso para dar de alta productos o SKUs en el catálogo.'
        );
      }

      const datos = construirPayloadComercial(body?.datos || {}, permisos.puedeGestionarFotos);
      if (!String(datos.nombre_dulce || '').trim() || !String(datos.codigo_barras || '').trim()) {
        return NextResponse.json(
          { error: 'El nombre del dulce y el código de barras son obligatorios.' },
          { status: 400 }
        );
      }

      const { data: insertado, error } = await supabaseAdmin
        .from('tbl_productos')
        .insert([
          {
            ...datos,
            activo: true,
            ultima_modificacion_por: auth.nombre,
            fecha_ultima_modificacion: ahoraIso,
          },
        ])
        .select()
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true, producto: insertado }, { status: 201 });
    }

    if (accion === 'importar_excel') {
      if (!permisos.puedeGestionarComercial) {
        return denegar(
          'Tu rol no tiene permiso para importar productos desde Excel.'
        );
      }

      const filasCrudas = Array.isArray(body?.filas) ? body.filas : [];
      if (filasCrudas.length === 0) {
        return NextResponse.json({ error: 'No se recibieron filas válidas para importar.' }, { status: 400 });
      }

      const filasLimpias = filasCrudas.map(f => ({
        ...construirPayloadComercial(f, permisos.puedeGestionarFotos),
        activo: true,
        ultima_modificacion_por: auth.nombre,
        fecha_ultima_modificacion: ahoraIso,
      }));

      const mapaFotoPorSku = new Map();
      const vistasPorIndice = ['frente', 'lado', 'atras', 'detalle'];
      if (permisos.puedeGestionarFotos) {
        for (const f of filasCrudas) {
          const sku = String(f?.codigo_barras || '').trim();
          const urls = Array.isArray(f?.imagenes_urls)
            ? f.imagenes_urls.map(u => String(u || '').trim()).filter(Boolean)
            : String(f?.imagen_url || '').trim()
              ? [String(f.imagen_url).trim()]
              : [];
          if (sku && urls.length > 0) mapaFotoPorSku.set(sku, urls);
        }
      }

      const tamanoLote = 50;
      const insertados = [];
      const filasGaleria = [];

      for (let i = 0; i < filasLimpias.length; i += tamanoLote) {
        const lote = filasLimpias.slice(i, i + tamanoLote);
        const { data: dataLote, error: errLote } = await supabaseAdmin
          .from('tbl_productos')
          .upsert(lote, { onConflict: 'codigo_barras', ignoreDuplicates: true })
          .select('id_producto, codigo_barras, nombre_dulce');

        if (errLote) {
          return NextResponse.json({ error: errLote.message }, { status: 400 });
        }

        if (Array.isArray(dataLote)) {
          for (const prod of dataLote) {
            insertados.push(prod);
            if (permisos.puedeGestionarFotos) {
              const urlsFoto = mapaFotoPorSku.get(String(prod.codigo_barras || '').trim()) || [];
              urlsFoto.forEach((urlFoto, idxFoto) => {
                filasGaleria.push({
                  id_producto: prod.id_producto,
                  url: urlFoto,
                  storage_path: null,
                  etiqueta_vista: vistasPorIndice[idxFoto] || 'detalle',
                  orden: idxFoto + 1,
                  es_principal: idxFoto === 0,
                  alt_text: prod.nombre_dulce || null,
                });
              });
            }
          }
        }
      }

      if (permisos.puedeGestionarFotos && filasGaleria.length > 0) {
        for (let i = 0; i < filasGaleria.length; i += tamanoLote) {
          await supabaseAdmin
            .from('tbl_producto_imagenes')
            .insert(filasGaleria.slice(i, i + tamanoLote));
        }
      }

      const nombreArchivo = String(body?.nombreArchivo || 'Excel').slice(0, 120);
      const omitidos = Number(body?.omitidos || 0);
      const totalCreados = insertados.length;

      await supabaseAdmin.from('tbl_bitacora_auditoria').insert([
        {
          modulo: 'Catálogo y Precios',
          tipo_accion: 'IMPORTACION_EXCEL',
          id_referencia: nombreArchivo,
          nombre_referencia: `Importación Excel (${totalCreados} borradores)`,
          descripcion_cambio: `Importó ${totalCreados} productos en modo borrador desde "${nombreArchivo}". Omitidos: ${omitidos}.`,
          valor_anterior: '0 productos',
          valor_nuevo: `${totalCreados} en Borradores`,
          usuario_nombre: auth.nombre,
          usuario_correo: auth.email,
          usuario_rol: auth.rol,
        },
      ]);

      return NextResponse.json({
        ok: true,
        insertados,
        totalCreados,
      });
    }

    if (accion === 'crear_banner') {
      if (!permisos.puedeGestionarBanners) {
        return denegar(
          'Tu rol no tiene permiso para crear o publicar banners promocionales.'
        );
      }

      const b = body?.datos || {};
      if (!String(b.titulo || '').trim()) {
        return NextResponse.json({ error: 'El título del banner es obligatorio.' }, { status: 400 });
      }

      const { data: insertado, error } = await supabaseAdmin
        .from('tbl_promociones_banners')
        .insert([
          {
            titulo: String(b.titulo).trim(),
            codigo_cupon: null,
            porcentaje_descuento: Math.max(0, Math.min(99, Number(b.porcentaje_descuento || 0))),
            imagen_banner_url: b.imagen_banner_url || '#catalogo',
            leyenda_exclusividad: b.leyenda_exclusividad || '',
            clave_temporada: b.clave_temporada || null,
            fecha_inicio: b.fecha_inicio || ahoraIso,
            fecha_expiracion: b.fecha_expiracion || ahoraIso,
            estado: b.estado || 'Activo',
          },
        ])
        .select()
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true, banner: insertado }, { status: 201 });
    }

    return NextResponse.json({ error: 'Acción POST no soportada en /api/erp/catalogo.' }, { status: 400 });
  } catch (err) {
    console.error('[SIGE Catalogo API POST] Error:', err);
    return NextResponse.json(
      { error: 'No se pudo completar la operación en catálogo.' },
      { status: 500 }
    );
  }
}

/**
 * Procesa actualizaciones granulares en Catálogo, Galería y Banners:
 * - Comercial (`admin`, `asesor_crm`): `editar_producto`, `baja_producto`, `reactivar_producto`,
 *   `publicar_borradores`, `descuento_masivo`.
 * - Fotografía (`admin`, `marketing`): `sincronizar_galeria`.
 * - Banners (`admin`, `marketing`): `editar_banner`, `editar_destino_banner`.
 *
 * @param {Request} request Petición HTTP con JSON `{ accion, ... }`.
 * @returns {Promise<NextResponse>} Resultado de la actualización.
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarColaborador(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const permisos = obtenerPermisosCatalogo(auth.rol);
    const body = await request.json().catch(() => ({}));
    const accion = String(body?.accion || '').trim();
    const ahoraIso = new Date().toISOString();

    if (accion === 'editar_producto') {
      if (!permisos.puedeGestionarComercial) {
        return denegar(
          'Tu rol no tiene permiso para editar precios, descuentos ni datos comerciales del producto.'
        );
      }

      const idProducto = Number(body?.id_producto);
      if (!Number.isFinite(idProducto)) {
        return NextResponse.json({ error: 'ID de producto inválido.' }, { status: 400 });
      }

      // Candado estricto: `asesor_crm` nunca recibe `imagen_url` en la whitelist
      const datos = construirPayloadComercial(body?.datos || {}, permisos.puedeGestionarFotos);

      const { error } = await supabaseAdmin
        .from('tbl_productos')
        .update({
          ...datos,
          ultima_modificacion_por: auth.nombre,
          fecha_ultima_modificacion: ahoraIso,
        })
        .eq('id_producto', idProducto);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true });
    }

    if (accion === 'baja_producto') {
      if (!permisos.puedeGestionarComercial) {
        return denegar('Tu rol no tiene permiso para dar de baja productos del catálogo.');
      }

      const idProducto = Number(body?.id_producto);
      if (!Number.isFinite(idProducto)) {
        return NextResponse.json({ error: 'ID de producto inválido.' }, { status: 400 });
      }

      const { error } = await supabaseAdmin
        .from('tbl_productos')
        .update({
          activo: false,
          motivo_baja: String(body?.motivo_baja || 'Baja administrativa').trim(),
          comentario_baja: body?.comentario_baja ? String(body.comentario_baja).trim() : null,
          fecha_baja: ahoraIso,
          baja_por: auth.nombre,
          ultima_modificacion_por: auth.nombre,
          fecha_ultima_modificacion: ahoraIso,
        })
        .eq('id_producto', idProducto);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true });
    }

    if (accion === 'reactivar_producto') {
      if (!permisos.puedeGestionarComercial) {
        return denegar('Tu rol no tiene permiso para reactivar productos dados de baja.');
      }

      const idProducto = Number(body?.id_producto);
      if (!Number.isFinite(idProducto)) {
        return NextResponse.json({ error: 'ID de producto inválido.' }, { status: 400 });
      }

      const { error } = await supabaseAdmin
        .from('tbl_productos')
        .update({
          activo: true,
          motivo_baja: null,
          comentario_baja: null,
          fecha_baja: null,
          baja_por: null,
          ultima_modificacion_por: auth.nombre,
          fecha_ultima_modificacion: ahoraIso,
        })
        .eq('id_producto', idProducto);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true });
    }

    if (accion === 'publicar_borradores') {
      if (!permisos.puedeGestionarComercial) {
        return denegar('Tu rol no tiene permiso para publicar borradores en la tienda.');
      }

      const ids = (Array.isArray(body?.ids) ? body.ids : [])
        .map(Number)
        .filter(Number.isFinite);
      if (ids.length === 0) {
        return NextResponse.json({ error: 'No se recibieron productos válidos para publicar.' }, { status: 400 });
      }

      const { error } = await supabaseAdmin
        .from('tbl_productos')
        .update({
          publicado_web: true,
          ultima_modificacion_por: auth.nombre,
          fecha_ultima_modificacion: ahoraIso,
        })
        .in('id_producto', ids);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true, publicados: ids.length });
    }

    if (accion === 'descuento_masivo') {
      if (!permisos.puedeGestionarComercial) {
        return denegar('Tu rol no tiene permiso para aplicar descuentos masivos.');
      }

      const ids = (Array.isArray(body?.ids) ? body.ids : [])
        .map(Number)
        .filter(Number.isFinite);
      if (ids.length === 0) {
        return NextResponse.json({ error: 'No se recibieron productos para aplicar descuento.' }, { status: 400 });
      }

      const pct = Math.max(0, Math.min(99, Math.round(Number(body?.porcentaje_descuento) || 0)));

      const { error } = await supabaseAdmin
        .from('tbl_productos')
        .update({
          porcentaje_descuento: pct,
          descuento_inicio: body?.descuento_inicio || null,
          descuento_fin: body?.descuento_fin || null,
          ultima_modificacion_por: auth.nombre,
          fecha_ultima_modificacion: ahoraIso,
        })
        .in('id_producto', ids);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true, afectados: ids.length });
    }

    if (accion === 'sincronizar_galeria') {
      if (!permisos.puedeGestionarFotos) {
        return denegar(
          'Tu rol no tiene permiso para subir, reordenar o eliminar fotografías de productos.'
        );
      }

      const idProducto = Number(body?.id_producto);
      if (!Number.isFinite(idProducto)) {
        return NextResponse.json({ error: 'ID de producto inválido.' }, { status: 400 });
      }

      const nombreDulce = String(body?.nombre_dulce || '').trim();
      const limpias = (Array.isArray(body?.imagenes) ? body.imagenes : [])
        .filter(img => img && String(img.url || '').trim())
        .slice(0, 8)
        .map((img, idx) => ({
          id_producto: idProducto,
          url: String(img.url).trim(),
          storage_path: img.storage_path ? String(img.storage_path).trim() : null,
          etiqueta_vista: ['frente', 'lado', 'atras', 'detalle'].includes(img.etiqueta_vista)
            ? img.etiqueta_vista
            : idx === 0
              ? 'frente'
              : 'detalle',
          orden: idx + 1,
          es_principal: idx === 0,
          alt_text: img.alt_text || nombreDulce || null,
        }));

      const { error: errDel } = await supabaseAdmin
        .from('tbl_producto_imagenes')
        .delete()
        .eq('id_producto', idProducto);

      if (errDel) {
        return NextResponse.json(
          { error: `No se pudo actualizar la galería en BD: ${errDel.message}` },
          { status: 400 }
        );
      }

      if (limpias.length > 0) {
        const { error: errIns } = await supabaseAdmin
          .from('tbl_producto_imagenes')
          .insert(limpias);

        if (errIns) {
          return NextResponse.json(
            { error: `Error al guardar imágenes en tbl_producto_imagenes: ${errIns.message}` },
            { status: 400 }
          );
        }
      }

      // Whitelist estricta: solo se sincroniza `imagen_url` y sello de auditoría en `tbl_productos`
      const portadaUrl = limpias[0]?.url || null;
      const { error: errUpd } = await supabaseAdmin
        .from('tbl_productos')
        .update({
          imagen_url: portadaUrl,
          ultima_modificacion_por: auth.nombre,
          fecha_ultima_modificacion: ahoraIso,
        })
        .eq('id_producto', idProducto);

      if (errUpd) {
        return NextResponse.json(
          { error: `Error al sincronizar portada en tbl_productos: ${errUpd.message}` },
          { status: 400 }
        );
      }

      return NextResponse.json({
        ok: true,
        portadaUrl,
        total: limpias.length,
      });
    }

    if (accion === 'editar_banner') {
      if (!permisos.puedeGestionarBanners) {
        return denegar('Tu rol no tiene permiso para editar banners promocionales.');
      }

      const idPromocion = Number(body?.id_promocion);
      if (!Number.isFinite(idPromocion)) {
        return NextResponse.json({ error: 'ID de banner inválido.' }, { status: 400 });
      }

      const b = body?.datos || {};
      const { error } = await supabaseAdmin
        .from('tbl_promociones_banners')
        .update({
          titulo: String(b.titulo || '').trim(),
          porcentaje_descuento: Math.max(0, Math.min(99, Number(b.porcentaje_descuento || 0))),
          leyenda_exclusividad: b.leyenda_exclusividad || '',
          clave_temporada: b.clave_temporada || null,
          imagen_banner_url: b.imagen_banner_url || '#catalogo',
          fecha_inicio: b.fecha_inicio || ahoraIso,
          fecha_expiracion: b.fecha_expiracion || ahoraIso,
          estado: b.estado || 'Activo',
        })
        .eq('id_promocion', idPromocion);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true });
    }

    if (accion === 'editar_destino_banner') {
      if (!permisos.puedeGestionarBanners) {
        return denegar('Tu rol no tiene permiso para modificar banners promocionales.');
      }

      const idPromocion = Number(body?.id_promocion);
      if (!Number.isFinite(idPromocion)) {
        return NextResponse.json({ error: 'ID de banner inválido.' }, { status: 400 });
      }

      const { error } = await supabaseAdmin
        .from('tbl_promociones_banners')
        .update({ imagen_banner_url: String(body?.imagen_banner_url || '#catalogo') })
        .eq('id_promocion', idPromocion);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'Acción PATCH no soportada en /api/erp/catalogo.' }, { status: 400 });
  } catch (err) {
    console.error('[SIGE Catalogo API PATCH] Error:', err);
    return NextResponse.json(
      { error: 'No se pudo guardar la actualización en catálogo.' },
      { status: 500 }
    );
  }
}

/**
 * Procesa eliminaciones controladas en Catálogo y Banners:
 * - `eliminar_borradores` (`admin`, `asesor_crm`)
 * - `eliminar_banner` (`admin`, `marketing`)
 *
 * @param {Request} request Petición HTTP con JSON `{ accion, ... }`.
 * @returns {Promise<NextResponse>} Resultado de la eliminación.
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
    const accion = String(body?.accion || '').trim();

    if (accion === 'eliminar_borradores') {
      if (!permisos.puedeGestionarComercial) {
        return denegar('Tu rol no tiene permiso para eliminar borradores de productos.');
      }

      const ids = (Array.isArray(body?.ids) ? body.ids : [])
        .map(Number)
        .filter(Number.isFinite);
      if (ids.length === 0) {
        return NextResponse.json({ error: 'No se recibieron borradores válidos para eliminar.' }, { status: 400 });
      }

      const { error } = await supabaseAdmin
        .from('tbl_productos')
        .delete()
        .in('id_producto', ids)
        .eq('publicado_web', false);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true, eliminados: ids.length });
    }

    if (accion === 'eliminar_banner') {
      if (!permisos.puedeGestionarBanners) {
        return denegar('Tu rol no tiene permiso para eliminar banners promocionales.');
      }

      const idPromocion = Number(body?.id_promocion);
      if (!Number.isFinite(idPromocion)) {
        return NextResponse.json({ error: 'ID de banner inválido.' }, { status: 400 });
      }

      const { error } = await supabaseAdmin
        .from('tbl_promociones_banners')
        .delete()
        .eq('id_promocion', idPromocion);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'Acción DELETE no soportada en /api/erp/catalogo.' }, { status: 400 });
  } catch (err) {
    console.error('[SIGE Catalogo API DELETE] Error:', err);
    return NextResponse.json(
      { error: 'No se pudo completar la eliminación.' },
      { status: 500 }
    );
  }
}
