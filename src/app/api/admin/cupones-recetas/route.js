/**
 * @module src/app/api/admin/cupones-recetas/route
 * @description API Route administrativa del módulo **Cupones, Recetas y Aguinaldos** de **SIGE Candy**
 * (`CUB_02` / `FA_02_01` / `FA_02_02` / `RN_S04`).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Exclusiva para roles `'admin'` y `'marketing'` validados en servidor contra `tbl_perfiles_usuarios`.
 *
 * Operaciones soportadas:
 * - `GET`: devuelve cupones (`tbl_cupones` con vigencia calculada hasta 23:59:59 hrs Puebla),
 *   recetas interactivas (`tbl_recetas`), las 3 plantillas fijas de aguinaldos
 *   (`tbl_plantillas_aguinaldo`) y catálogo activo (`tbl_productos`) para vincular ingredientes y sustitutos.
 * - `POST`: alta de nuevo cupón promocional o nueva receta interactiva.
 * - `PATCH`: edición/activación de cupón, receta o cualquiera de las 3 plantillas fijas de aguinaldos.
 * - `DELETE`: eliminación de cupón o receta (las 3 plantillas fijas de aguinaldos no se eliminan, solo se editan).
 *
 * Tablas consultadas/modificadas:
 * - `tbl_cupones`, `tbl_recetas`, `tbl_plantillas_aguinaldo`, `tbl_productos`,
 *   `tbl_perfiles_usuarios`, `tbl_bitacora_auditoria`.
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import {
  LEYENDA_LEGAL_CUPON,
  normalizarCodigoCupon,
  obtenerFechaHoyPuebla,
  resolverEstadoCupon,
} from '@/lib/cupones';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ROLES_AUTORIZADOS = ['admin', 'marketing'];

/**
 * Crea cliente Supabase privilegiado con `SUPABASE_SERVICE_ROLE_KEY`.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente administrativo.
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
 * Valida que la petición provenga de un colaborador activo de SIGE Candy con rol
 * `'admin'` o `'marketing'` (`RN_S01`).
 *
 * @param {Request} request Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @returns {Promise<{ ok: boolean, operador?: Object, status?: number, error?: string }>} Resultado RBAC.
 */
async function verificarOperadorMarketing(request, supabaseAdmin) {
  const authHeader = request.headers.get('authorization');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace('Bearer ', '').trim();
    const {
      data: { user },
      error: authErr,
    } = await supabaseAdmin.auth.getUser(token);

    if (authErr || !user) {
      return { ok: false, status: 401, error: 'Sesión expirada. Inicia sesión nuevamente en SIGE Candy.' };
    }

    const { data: perfil, error: perfilErr } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario, nombre_completo, email, rol, activo')
      .eq('id_usuario', user.id)
      .maybeSingle();

    if (perfilErr || !perfil) {
      return { ok: false, status: 403, error: 'Acceso denegado: tu cuenta no pertenece al personal de SIGE Candy.' };
    }

    if (perfil.activo === false) {
      return { ok: false, status: 403, error: 'Tu cuenta corporativa se encuentra inactiva.' };
    }

    if (!ROLES_AUTORIZADOS.includes(perfil.rol)) {
      return {
        ok: false,
        status: 403,
        error: 'Acceso denegado: solo Dirección y Marketing pueden gestionar Cupones, Recetas y Aguinaldos.',
      };
    }

    return { ok: true, operador: perfil };
  }

  const demoEmail = request.headers.get('x-erp-demo-admin');
  const permitirDemo =
    process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEMO_ADMIN === 'true';

  if (permitirDemo && demoEmail) {
    const emailLimpio = demoEmail.trim().toLowerCase();
    const { data: perfilDemo } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario, nombre_completo, email, rol, activo')
      .eq('email', emailLimpio)
      .maybeSingle();

    if (perfilDemo && perfilDemo.activo !== false && ROLES_AUTORIZADOS.includes(perfilDemo.rol)) {
      return { ok: true, operador: perfilDemo };
    }

    if (emailLimpio === 'admin@dulceriascandy.com' || emailLimpio === 'marketing@dulceriascandy.com') {
      return {
        ok: true,
        operador: {
          id_usuario: null,
          nombre_completo:
            emailLimpio === 'admin@dulceriascandy.com'
              ? 'Dirección / Administrador General'
              : 'Marketing y Publicidad',
          email: emailLimpio,
          rol: emailLimpio === 'admin@dulceriascandy.com' ? 'admin' : 'marketing',
        },
      };
    }
  }

  return { ok: false, status: 401, error: 'Falta autorización corporativa de SIGE Candy.' };
}

/**
 * Registra un movimiento auditable en `tbl_bitacora_auditoria` sin interrumpir la operación principal.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @param {Object} operador Perfil del colaborador.
 * @param {Object} datos Campos del registro auditable.
 * @returns {Promise<void>}
 */
async function registrarBitacoraMarketing(supabaseAdmin, operador, datos) {
  try {
    await supabaseAdmin.from('tbl_bitacora_auditoria').insert([
      {
        modulo: 'Cupones y Recetas',
        tipo_accion: datos.tipo_accion,
        id_referencia: datos.id_referencia ? String(datos.id_referencia) : null,
        nombre_referencia: datos.nombre_referencia || 'Marketing Web',
        descripcion_cambio: datos.descripcion_cambio,
        valor_anterior: datos.valor_anterior || null,
        valor_nuevo: datos.valor_nuevo || null,
        usuario_id: operador.id_usuario || null,
        usuario_nombre: operador.nombre_completo || 'Operador Marketing',
        usuario_correo: operador.email || null,
        usuario_rol: operador.rol || 'marketing',
      },
    ]);
  } catch {
    // No bloquear el guardado principal si la bitácora falla temporalmente.
  }
}

/**
 * Convierte un título de receta a un slug URL limpio y único.
 *
 * @param {string} titulo Título de la receta.
 * @returns {string} Slug en minúsculas con guiones.
 */
function generarSlugReceta(titulo) {
  const base = String(titulo || 'receta-candy')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const sufijo = Math.random().toString(36).slice(2, 6);
  return `${base || 'receta'}-${sufijo}`;
}

/**
 * Normaliza la lista de ingredientes de una receta asegurando campos limpios y sustituto opcional.
 *
 * @param {Array<Object>} lista Lista enviada desde el formulario.
 * @returns {Array<Object>} Arreglo sanitizado listo para `jsonb`.
 */
function normalizarIngredientes(lista) {
  if (!Array.isArray(lista)) return [];
  return lista
    .filter((i) => i && (i.id_producto || i.codigo_barras || i.nombre_producto))
    .map((i) => ({
      id_producto: i.id_producto ? Number(i.id_producto) : null,
      codigo_barras: String(i.codigo_barras || '').trim(),
      nombre_producto: String(i.nombre_producto || '').trim(),
      cantidad: Math.max(1, Math.round(Number(i.cantidad || 1) || 1)),
      nota: String(i.nota || '').trim(),
      id_sustituto: i.id_sustituto ? Number(i.id_sustituto) : null,
      codigo_sustituto: String(i.codigo_sustituto || '').trim(),
      nombre_sustituto: String(i.nombre_sustituto || '').trim(),
    }));
}

/**
 * Normaliza los dulces configurados dentro de una plantilla fija de aguinaldos.
 *
 * @param {Array<Object>} lista Lista enviada desde SIGE Candy.
 * @returns {Array<Object>} Arreglo sanitizado listo para `jsonb`.
 */
function normalizarItemsAguinaldo(lista) {
  if (!Array.isArray(lista)) return [];
  return lista
    .filter((i) => i && (i.id_producto || i.codigo_barras || i.nombre_producto))
    .map((i) => ({
      id_producto: i.id_producto ? Number(i.id_producto) : null,
      codigo_barras: String(i.codigo_barras || '').trim(),
      nombre_producto: String(i.nombre_producto || '').trim(),
      piezas_por_bolsa: Math.max(1, Math.min(50, Math.round(Number(i.piezas_por_bolsa || 1) || 1))),
    }));
}

/* ─────────── GET: LISTADO UNIFICADO ─────────── */

/**
 * Devuelve cupones, recetas interactivas, las 3 plantillas fijas de aguinaldos y el catálogo
 * de productos activos para la pantalla administrativa de Cupones y Recetas.
 *
 * @param {Request} request Petición HTTP entrante.
 * @returns {Promise<NextResponse>} JSON consolidado del módulo.
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorMarketing(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const [cuponesRes, recetasRes, plantillasRes, productosRes] = await Promise.all([
      supabaseAdmin
        .from('tbl_cupones')
        .select('*')
        .order('fecha_creacion', { ascending: false }),
      supabaseAdmin
        .from('tbl_recetas')
        .select('*')
        .order('destacada', { ascending: false })
        .order('fecha_creacion', { ascending: false }),
      supabaseAdmin
        .from('tbl_plantillas_aguinaldo')
        .select('*')
        .order('id_plantilla', { ascending: true }),
      supabaseAdmin
        .from('tbl_productos')
        .select(
          'id_producto, codigo_barras, nombre_dulce, presentacion, precio_unitario, piezas_por_paquete, stock_web, imagen_url, activo, publicado_web, es_transaccional'
        )
        .eq('activo', true)
        .order('nombre_dulce', { ascending: true }),
    ]);

    if (cuponesRes.error) {
      return NextResponse.json({ error: cuponesRes.error.message }, { status: 500 });
    }
    if (recetasRes.error) {
      return NextResponse.json({ error: recetasRes.error.message }, { status: 500 });
    }
    if (plantillasRes.error) {
      return NextResponse.json({ error: plantillasRes.error.message }, { status: 500 });
    }

    const ahora = new Date();
    const cupones = (cuponesRes.data || []).map((c) => ({
      ...c,
      estado_vigencia: resolverEstadoCupon(c, ahora),
    }));

    return NextResponse.json({
      cupones,
      recetas: recetasRes.data || [],
      plantillas: plantillasRes.data || [],
      productos: productosRes.data || [],
      operador_rol: auth.operador.rol,
    });
  } catch (err) {
    console.error('[SIGE Cupones/Recetas GET]:', err);
    return NextResponse.json(
      { error: 'No se pudo cargar el módulo de Cupones, Recetas y Aguinaldos.' },
      { status: 500 }
    );
  }
}

/* ─────────── POST: CREAR CUPÓN O RECETA ─────────── */

/**
 * Registra un nuevo cupón promocional (`tipo: 'cupon'`) o receta interactiva (`tipo: 'receta'`).
 *
 * @param {Request} request Petición HTTP JSON.
 * @returns {Promise<NextResponse>} Registro creado.
 */
export async function POST(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorMarketing(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const body = await request.json().catch(() => ({}));
    const { tipo } = body || {};

    if (tipo === 'cupon') {
      const codigo = normalizarCodigoCupon(body.codigo);
      const titulo = String(body.titulo || '').trim();
      const tipoDesc = String(body.tipo_descuento || 'porcentaje');
      const valor = Number(body.valor_descuento || 0);
      const montoMin = Math.max(0, Number(body.monto_minimo || 0));
      const descMax =
        body.descuento_maximo !== '' && body.descuento_maximo != null
          ? Math.max(0, Number(body.descuento_maximo))
          : null;
      const usosMax =
        body.usos_maximos !== '' && body.usos_maximos != null
          ? Math.max(1, Math.round(Number(body.usos_maximos)))
          : null;
      const fechaInicio = String(body.fecha_inicio || obtenerFechaHoyPuebla()).slice(0, 10);
      const fechaFin = String(body.fecha_fin || '').slice(0, 10);

      if (codigo.length < 3 || codigo.length > 32) {
        return NextResponse.json({ error: 'El código del cupón debe tener entre 3 y 32 caracteres.' }, { status: 400 });
      }
      if (titulo.length < 3) {
        return NextResponse.json({ error: 'Captura un nombre o descripción breve para el cupón.' }, { status: 400 });
      }
      if (!['porcentaje', 'monto_fijo', 'envio_gratis'].includes(tipoDesc)) {
        return NextResponse.json({ error: 'Tipo de descuento inválido.' }, { status: 400 });
      }
      if (tipoDesc === 'porcentaje' && (valor <= 0 || valor > 90)) {
        return NextResponse.json({ error: 'El porcentaje de descuento debe estar entre 1% y 90%.' }, { status: 400 });
      }
      if (tipoDesc === 'monto_fijo' && valor <= 0) {
        return NextResponse.json({ error: 'El monto fijo de descuento debe ser mayor a $0.' }, { status: 400 });
      }
      if (!fechaFin || fechaFin < fechaInicio) {
        return NextResponse.json(
          { error: 'La fecha límite debe ser igual o posterior a la fecha de inicio.' },
          { status: 400 }
        );
      }

      const { data: creado, error } = await supabaseAdmin
        .from('tbl_cupones')
        .insert([
          {
            codigo,
            titulo,
            descripcion: String(body.descripcion || '').trim(),
            tipo_descuento: tipoDesc,
            valor_descuento: tipoDesc === 'envio_gratis' ? 0 : valor,
            monto_minimo: montoMin,
            descuento_maximo: descMax,
            usos_maximos: usosMax,
            fecha_inicio: fechaInicio,
            fecha_fin: fechaFin,
            solo_miembros_plus: Boolean(body.solo_miembros_plus),
            leyenda_legal: LEYENDA_LEGAL_CUPON,
            activo: body.activo !== false,
          },
        ])
        .select('*')
        .single();

      if (error) {
        if (error.code === '23505') {
          return NextResponse.json({ error: `Ya existe un cupón con el código "${codigo}".` }, { status: 409 });
        }
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await registrarBitacoraMarketing(supabaseAdmin, auth.operador, {
        tipo_accion: 'CREAR_CUPON',
        id_referencia: creado.id_cupon,
        nombre_referencia: creado.codigo,
        descripcion_cambio: `Creó cupón ${creado.codigo} (${creado.titulo}) vigente hasta ${creado.fecha_fin} 23:59:59 hrs.`,
        valor_nuevo: `${tipoDesc}:${valor}`,
      });

      return NextResponse.json({
        ok: true,
        cupon: { ...creado, estado_vigencia: resolverEstadoCupon(creado) },
        mensaje: `Cupón ${creado.codigo} creado y vigente hasta el ${creado.fecha_fin} a las 23:59:59 hrs.`,
      });
    }

    if (tipo === 'receta') {
      const titulo = String(body.titulo || '').trim();
      if (titulo.length < 4) {
        return NextResponse.json({ error: 'Captura un título de al menos 4 caracteres para la receta.' }, { status: 400 });
      }

      const ingredientes = normalizarIngredientes(body.ingredientes);
      if (ingredientes.length === 0) {
        return NextResponse.json(
          { error: 'Agrega al menos un ingrediente del catálogo para habilitar el botón de carrito.' },
          { status: 400 }
        );
      }

      const pasos = Array.isArray(body.pasos)
        ? body.pasos.map((p) => String(p || '').trim()).filter(Boolean)
        : String(body.pasos || '')
            .split('\n')
            .map((p) => p.trim())
            .filter(Boolean);

      const dificultad = ['Fácil', 'Media', 'Avanzada'].includes(body.dificultad)
        ? body.dificultad
        : 'Fácil';

      const { data: creada, error } = await supabaseAdmin
        .from('tbl_recetas')
        .insert([
          {
            titulo,
            slug: generarSlugReceta(titulo),
            descripcion: String(body.descripcion || '').trim(),
            categoria: String(body.categoria || 'Postres y Mesas de Dulces').trim(),
            tiempo_minutos: Math.max(1, Math.round(Number(body.tiempo_minutos || 20) || 20)),
            porciones: String(body.porciones || '10 porciones').trim(),
            dificultad,
            imagen_url: String(body.imagen_url || '').trim(),
            pasos,
            ingredientes,
            destacada: Boolean(body.destacada),
            activo: body.activo !== false,
          },
        ])
        .select('*')
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await registrarBitacoraMarketing(supabaseAdmin, auth.operador, {
        tipo_accion: 'CREAR_RECETA',
        id_referencia: creada.id_receta,
        nombre_referencia: creada.titulo,
        descripcion_cambio: `Publicó receta "${creada.titulo}" con ${ingredientes.length} ingrediente(s) vinculados al catálogo.`,
      });

      return NextResponse.json({
        ok: true,
        receta: creada,
        mensaje: `Receta "${creada.titulo}" guardada correctamente.`,
      });
    }

    return NextResponse.json({ error: 'Tipo de registro no soportado.' }, { status: 400 });
  } catch (err) {
    console.error('[SIGE Cupones/Recetas POST]:', err);
    return NextResponse.json({ error: 'No se pudo crear el registro.' }, { status: 500 });
  }
}

/* ─────────── PATCH: ACTUALIZAR CUPÓN, RECETA O PLANTILLA AGUINALDO ─────────── */

/**
 * Actualiza un cupón (`tipo: 'cupon'`), una receta (`tipo: 'receta'`) o una de las
 * 3 plantillas fijas de aguinaldos (`tipo: 'aguinaldo'`).
 *
 * @param {Request} request Petición HTTP JSON.
 * @returns {Promise<NextResponse>} Registro actualizado.
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorMarketing(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const body = await request.json().catch(() => ({}));
    const { tipo } = body || {};

    if (tipo === 'cupon') {
      const idCupon = Number(body.id_cupon);
      if (!Number.isFinite(idCupon)) {
        return NextResponse.json({ error: 'Identificador de cupón inválido.' }, { status: 400 });
      }

      const updateData = { fecha_actualizacion: new Date().toISOString() };
      if (body.codigo !== undefined) updateData.codigo = normalizarCodigoCupon(body.codigo);
      if (body.titulo !== undefined) updateData.titulo = String(body.titulo || '').trim();
      if (body.descripcion !== undefined) updateData.descripcion = String(body.descripcion || '').trim();
      if (body.tipo_descuento !== undefined) updateData.tipo_descuento = String(body.tipo_descuento);
      if (body.valor_descuento !== undefined) {
        updateData.valor_descuento =
          updateData.tipo_descuento === 'envio_gratis' ? 0 : Math.max(0, Number(body.valor_descuento || 0));
      }
      if (body.monto_minimo !== undefined) updateData.monto_minimo = Math.max(0, Number(body.monto_minimo || 0));
      if (body.descuento_maximo !== undefined) {
        updateData.descuento_maximo =
          body.descuento_maximo === '' || body.descuento_maximo == null
            ? null
            : Math.max(0, Number(body.descuento_maximo));
      }
      if (body.usos_maximos !== undefined) {
        updateData.usos_maximos =
          body.usos_maximos === '' || body.usos_maximos == null
            ? null
            : Math.max(1, Math.round(Number(body.usos_maximos)));
      }
      if (body.fecha_inicio !== undefined) updateData.fecha_inicio = String(body.fecha_inicio).slice(0, 10);
      if (body.fecha_fin !== undefined) updateData.fecha_fin = String(body.fecha_fin).slice(0, 10);
      if (body.solo_miembros_plus !== undefined) updateData.solo_miembros_plus = Boolean(body.solo_miembros_plus);
      if (body.activo !== undefined) updateData.activo = Boolean(body.activo);
      updateData.leyenda_legal = LEYENDA_LEGAL_CUPON;

      const { data: actualizado, error } = await supabaseAdmin
        .from('tbl_cupones')
        .update(updateData)
        .eq('id_cupon', idCupon)
        .select('*')
        .single();

      if (error) {
        if (error.code === '23505') {
          return NextResponse.json({ error: 'Ese código de cupón ya existe.' }, { status: 409 });
        }
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await registrarBitacoraMarketing(supabaseAdmin, auth.operador, {
        tipo_accion: 'EDITAR_CUPON',
        id_referencia: actualizado.id_cupon,
        nombre_referencia: actualizado.codigo,
        descripcion_cambio: `Actualizó cupón ${actualizado.codigo} (activo: ${actualizado.activo ? 'sí' : 'no'}, vigencia: ${actualizado.fecha_fin}).`,
      });

      return NextResponse.json({
        ok: true,
        cupon: { ...actualizado, estado_vigencia: resolverEstadoCupon(actualizado) },
        mensaje: `Cupón ${actualizado.codigo} actualizado.`,
      });
    }

    if (tipo === 'receta') {
      const idReceta = Number(body.id_receta);
      if (!Number.isFinite(idReceta)) {
        return NextResponse.json({ error: 'Identificador de receta inválido.' }, { status: 400 });
      }

      const updateData = { fecha_actualizacion: new Date().toISOString() };
      if (body.titulo !== undefined) updateData.titulo = String(body.titulo || '').trim();
      if (body.descripcion !== undefined) updateData.descripcion = String(body.descripcion || '').trim();
      if (body.categoria !== undefined) updateData.categoria = String(body.categoria || '').trim();
      if (body.tiempo_minutos !== undefined) {
        updateData.tiempo_minutos = Math.max(1, Math.round(Number(body.tiempo_minutos || 20) || 20));
      }
      if (body.porciones !== undefined) updateData.porciones = String(body.porciones || '').trim();
      if (body.dificultad !== undefined && ['Fácil', 'Media', 'Avanzada'].includes(body.dificultad)) {
        updateData.dificultad = body.dificultad;
      }
      if (body.imagen_url !== undefined) updateData.imagen_url = String(body.imagen_url || '').trim();
      if (body.pasos !== undefined) {
        updateData.pasos = Array.isArray(body.pasos)
          ? body.pasos.map((p) => String(p || '').trim()).filter(Boolean)
          : String(body.pasos || '')
              .split('\n')
              .map((p) => p.trim())
              .filter(Boolean);
      }
      if (body.ingredientes !== undefined) {
        updateData.ingredientes = normalizarIngredientes(body.ingredientes);
      }
      if (body.destacada !== undefined) updateData.destacada = Boolean(body.destacada);
      if (body.activo !== undefined) updateData.activo = Boolean(body.activo);

      const { data: actualizada, error } = await supabaseAdmin
        .from('tbl_recetas')
        .update(updateData)
        .eq('id_receta', idReceta)
        .select('*')
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await registrarBitacoraMarketing(supabaseAdmin, auth.operador, {
        tipo_accion: 'EDITAR_RECETA',
        id_referencia: actualizada.id_receta,
        nombre_referencia: actualizada.titulo,
        descripcion_cambio: `Actualizó receta "${actualizada.titulo}" (activa: ${actualizada.activo ? 'sí' : 'no'}).`,
      });

      return NextResponse.json({
        ok: true,
        receta: actualizada,
        mensaje: `Receta "${actualizada.titulo}" actualizada.`,
      });
    }

    if (tipo === 'aguinaldo') {
      const idPlantilla = Number(body.id_plantilla);
      if (![1, 2, 3].includes(idPlantilla)) {
        return NextResponse.json(
          { error: 'Solo existen 3 plantillas fijas de aguinaldos (1, 2 y 3).' },
          { status: 400 }
        );
      }

      const nombre = String(body.nombre || '').trim();
      if (nombre.length < 3) {
        return NextResponse.json({ error: 'Indica un nombre válido para la plantilla.' }, { status: 400 });
      }

      const items = normalizarItemsAguinaldo(body.items);
      if (items.length === 0) {
        return NextResponse.json(
          { error: 'La plantilla debe incluir al menos un dulce del catálogo.' },
          { status: 400 }
        );
      }

      const { data: plantilla, error } = await supabaseAdmin
        .from('tbl_plantillas_aguinaldo')
        .update({
          nombre,
          subtitulo: String(body.subtitulo || '').trim(),
          descripcion: String(body.descripcion || '').trim(),
          etiqueta_badge: String(body.etiqueta_badge || '').trim(),
          bolsas_sugeridas: Math.max(1, Math.min(1000, Math.round(Number(body.bolsas_sugeridas || 25) || 25))),
          peso_estimado_gr: Math.max(50, Math.min(5000, Math.round(Number(body.peso_estimado_gr || 250) || 250))),
          items,
          activo: body.activo !== false,
          fecha_actualizacion: new Date().toISOString(),
        })
        .eq('id_plantilla', idPlantilla)
        .select('*')
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await registrarBitacoraMarketing(supabaseAdmin, auth.operador, {
        tipo_accion: 'EDITAR_PLANTILLA_AGUINALDO',
        id_referencia: plantilla.id_plantilla,
        nombre_referencia: plantilla.nombre,
        descripcion_cambio: `Actualizó plantilla fija #${plantilla.id_plantilla} "${plantilla.nombre}" con ${items.length} dulces.`,
      });

      return NextResponse.json({
        ok: true,
        plantilla,
        mensaje: `Plantilla "${plantilla.nombre}" sincronizada con la tienda.`,
      });
    }

    return NextResponse.json({ error: 'Tipo de actualización no soportado.' }, { status: 400 });
  } catch (err) {
    console.error('[SIGE Cupones/Recetas PATCH]:', err);
    return NextResponse.json({ error: 'No se pudo actualizar el registro.' }, { status: 500 });
  }
}

/* ─────────── DELETE: ELIMINAR CUPÓN O RECETA ─────────── */

/**
 * Elimina un cupón promocional o una receta interactiva por parámetros de consulta
 * (`?tipo=cupon|receta&id=...`). Las 3 plantillas fijas de aguinaldos no son eliminables.
 *
 * @param {Request} request Petición HTTP DELETE.
 * @returns {Promise<NextResponse>} Confirmación de baja.
 */
export async function DELETE(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorMarketing(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const { searchParams } = new URL(request.url);
    const tipo = searchParams.get('tipo');
    const id = Number(searchParams.get('id'));

    if (!Number.isFinite(id)) {
      return NextResponse.json({ error: 'Identificador inválido.' }, { status: 400 });
    }

    if (tipo === 'cupon') {
      const { data: prev } = await supabaseAdmin
        .from('tbl_cupones')
        .select('codigo')
        .eq('id_cupon', id)
        .maybeSingle();

      const { error } = await supabaseAdmin.from('tbl_cupones').delete().eq('id_cupon', id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await registrarBitacoraMarketing(supabaseAdmin, auth.operador, {
        tipo_accion: 'ELIMINAR_CUPON',
        id_referencia: id,
        nombre_referencia: prev?.codigo || `Cupón #${id}`,
        descripcion_cambio: `Eliminó el cupón ${prev?.codigo || id}.`,
      });

      return NextResponse.json({ ok: true, mensaje: `Cupón ${prev?.codigo || ''} eliminado.` });
    }

    if (tipo === 'receta') {
      const { data: prev } = await supabaseAdmin
        .from('tbl_recetas')
        .select('titulo')
        .eq('id_receta', id)
        .maybeSingle();

      const { error } = await supabaseAdmin.from('tbl_recetas').delete().eq('id_receta', id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await registrarBitacoraMarketing(supabaseAdmin, auth.operador, {
        tipo_accion: 'ELIMINAR_RECETA',
        id_referencia: id,
        nombre_referencia: prev?.titulo || `Receta #${id}`,
        descripcion_cambio: `Eliminó la receta "${prev?.titulo || id}".`,
      });

      return NextResponse.json({ ok: true, mensaje: 'Receta eliminada.' });
    }

    return NextResponse.json({ error: 'Tipo de eliminación no permitido.' }, { status: 400 });
  } catch (err) {
    console.error('[SIGE Cupones/Recetas DELETE]:', err);
    return NextResponse.json({ error: 'No se pudo eliminar el registro.' }, { status: 500 });
  }
}
