/**
 * @module src/app/api/marketing/publico/route
 * @description API pública de la Tienda en Línea de Dulcerías Candy para:
 * - `GET`: consultar en vivo las recetas interactivas publicadas (`tbl_recetas`) con existencias,
 *   precios y sustitutos automáticos ante agotados (`FA_02_01`), y las 3 plantillas fijas de
 *   aguinaldos activas (`tbl_plantillas_aguinaldo`, `FA_02_02`).
 * - `POST`: validar un código de cupón promocional en el checkout aplicando la vigencia automática
 *   hasta las **23:59:59 hrs** (`America/Mexico_City`, `RN_02_02` / `RN_S04`).
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { evaluarCupon, normalizarCodigoCupon } from '@/lib/cupones';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Crea cliente Supabase en servidor para lecturas públicas frescas sin caché.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente Supabase servidor.
 */
function getSupabasePublico() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !key) {
    throw new Error('Faltan credenciales de Supabase.');
  }

  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Devuelve recetas interactivas activas (con resolución en vivo de stock y sustitutos)
 * y plantillas de aguinaldos activas para la Tienda en Línea.
 *
 * @returns {Promise<NextResponse>} JSON con `{ recetas, plantillas }`.
 */
export async function GET() {
  try {
    const supabase = getSupabasePublico();

    const [recetasRes, plantillasRes, productosRes] = await Promise.all([
      supabase
        .from('tbl_recetas')
        .select('*')
        .eq('activo', true)
        .order('destacada', { ascending: false })
        .order('fecha_creacion', { ascending: false }),
      supabase
        .from('tbl_plantillas_aguinaldo')
        .select('*')
        .eq('activo', true)
        .order('id_plantilla', { ascending: true }),
      supabase
        .from('tbl_productos')
        .select(
          'id_producto, codigo_barras, nombre_dulce, presentacion, precio_unitario, porcentaje_descuento, descuento_inicio, descuento_fin, piezas_por_paquete, stock_web, imagen_url, activo, publicado_web, es_transaccional'
        )
        .eq('activo', true)
        .eq('publicado_web', true),
    ]);

    const prods = Array.isArray(productosRes.data) ? productosRes.data : [];
    const porId = new Map();
    const porCod = new Map();
    const ahora = new Date();

    const precioEfectivo = (p) => {
      if (!p) return 0;
      let pct = Number(p.porcentaje_descuento || 0);
      if (pct > 0) {
        const ini = p.descuento_inicio ? new Date(p.descuento_inicio) : null;
        const fin = p.descuento_fin ? new Date(p.descuento_fin) : null;
        if ((ini && ahora < ini) || (fin && ahora > fin)) pct = 0;
      }
      const base = Number(p.precio_unitario || 0);
      return pct > 0 ? Number((base * (1 - pct / 100)).toFixed(2)) : base;
    };

    for (const p of prods) {
      const enriquecido = { ...p, precio_efectivo: precioEfectivo(p) };
      porId.set(Number(p.id_producto), enriquecido);
      if (p.codigo_barras) porCod.set(String(p.codigo_barras).trim(), enriquecido);
    }

    const buscarProd = (idProd, cod) =>
      (idProd ? porId.get(Number(idProd)) : null) ||
      (cod ? porCod.get(String(cod).trim()) : null) ||
      null;

    const recetas = (recetasRes.data || []).map((rec) => {
      const ingredientes = (Array.isArray(rec.ingredientes) ? rec.ingredientes : []).map((ing) => {
        const prod = buscarProd(ing.id_producto, ing.codigo_barras);
        const disponible = Boolean(
          prod && prod.es_transaccional !== false && Number(prod.stock_web || 0) >= Number(ing.cantidad || 1)
        );

        const sust = buscarProd(ing.id_sustituto, ing.codigo_sustituto);
        const sustDisponible = Boolean(
          sust && sust.es_transaccional !== false && Number(sust.stock_web || 0) >= Number(ing.cantidad || 1)
        );

        return {
          ...ing,
          disponible,
          producto_vivo: prod
            ? {
                id_producto: prod.id_producto,
                codigo_barras: prod.codigo_barras,
                nombre: prod.nombre_dulce,
                presentacion: prod.presentacion,
                precio: prod.precio_efectivo,
                stock_web: Number(prod.stock_web || 0),
                imagen_url: prod.imagen_url || '',
              }
            : null,
          sustituto_vivo: sust
            ? {
                id_producto: sust.id_producto,
                codigo_barras: sust.codigo_barras,
                nombre: sust.nombre_dulce,
                presentacion: sust.presentacion,
                precio: sust.precio_efectivo,
                stock_web: Number(sust.stock_web || 0),
                imagen_url: sust.imagen_url || '',
                disponible: sustDisponible,
              }
            : null,
        };
      });

      return { ...rec, ingredientes };
    });

    const plantillas = (plantillasRes.data || []).map((pl) => {
      const items = (Array.isArray(pl.items) ? pl.items : []).map((it) => {
        const prod = buscarProd(it.id_producto, it.codigo_barras);
        return {
          ...it,
          disponible: Boolean(prod && prod.es_transaccional !== false && Number(prod.stock_web || 0) > 0),
          producto_vivo: prod
            ? {
                id_producto: prod.id_producto,
                codigo_barras: prod.codigo_barras,
                nombre: prod.nombre_dulce,
                presentacion: prod.presentacion,
                precio: prod.precio_efectivo,
                piezas_por_paquete: Number(prod.piezas_por_paquete || 0),
                stock_web: Number(prod.stock_web || 0),
                imagen_url: prod.imagen_url || '',
              }
            : null,
        };
      });

      return { ...pl, items };
    });

    return NextResponse.json({ recetas, plantillas });
  } catch (err) {
    console.error('[API Marketing Público GET]:', err);
    return NextResponse.json(
      { error: 'No se pudieron cargar las recetas y plantillas de aguinaldos.' },
      { status: 500 }
    );
  }
}

/**
 * Valida un código de cupón promocional desde el checkout de la Tienda en Línea.
 *
 * @param {Request} request Petición JSON `{ codigo, subtotal_productos, costo_envio, es_miembro_plus, tipo_entrega }`.
 * @returns {Promise<NextResponse>} Resultado de validación y descuento calculado.
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const codigo = normalizarCodigoCupon(body.codigo);

    if (!codigo) {
      return NextResponse.json({ error: 'Escribe un código de cupón para validarlo.' }, { status: 400 });
    }

    const supabase = getSupabasePublico();
    const { data: cupon, error } = await supabase
      .from('tbl_cupones')
      .select('*')
      .eq('codigo', codigo)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: 'No se pudo validar el cupón en este momento.' }, { status: 500 });
    }

    const evaluacion = evaluarCupon(cupon, {
      baseProductos: Number(body.subtotal_productos || 0),
      costoEnvio: Number(body.costo_envio || 0),
      esMiembroPlus: Boolean(body.es_miembro_plus),
      tipoEntrega: body.tipo_entrega === 'sucursal' ? 'sucursal' : 'domicilio',
    });

    if (!evaluacion.valido) {
      return NextResponse.json({ valido: false, error: evaluacion.error }, { status: 400 });
    }

    return NextResponse.json({
      valido: true,
      cupon: evaluacion.cupon,
      descuento_cupon: evaluacion.descuento_cupon,
      envio_gratis: evaluacion.envio_gratis,
    });
  } catch (err) {
    console.error('[API Marketing Público POST]:', err);
    return NextResponse.json({ error: 'No se pudo validar el cupón.' }, { status: 500 });
  }
}
