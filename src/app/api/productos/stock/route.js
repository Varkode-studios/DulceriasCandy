/**
 * @module src/app/api/productos/stock/route
 * @description API Route ligera de consulta de existencias en vivo (`GET /api/productos/stock?ids=...`)
 * para la Tienda en Línea de Dulcerías Candy (`RN_S08`).
 *
 * Propósito y diseño escalable (500+ productos):
 * - Recibe una lista acotada de identificadores (máximo 100 por petición, admitiendo tanto
 *   `id_producto` numéricos como `codigo_barras` alfanuméricos) y consulta en **una sola query
 *   mínima** sobre `tbl_productos` las columnas estrictamente necesarias para validar carrito,
 *   checkout, ficha de producto y Favoritos/Listas en `MiCuentaPanel`.
 * - Evita descargar el catálogo completo en cada revalidación y no requiere WebSockets ni
 *   Supabase Realtime.
 *
 * Tablas de Supabase involucradas:
 * - Lectura: `tbl_productos`.
 */
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Límite máximo de identificadores permitidos por consulta para prevenir abuso o URLs excesivas. */
const MAX_IDS_POR_CONSULTA = 100;

/**
 * Instancia el cliente de lectura de Supabase para consultar existencias actualizadas sin caché de sesión.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente Supabase configurado para lectura rápida.
 * @throws {Error} Si faltan las variables de entorno de Supabase.
 */
function getSupabaseStockClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !key) {
    throw new Error('Faltan credenciales de Supabase en .env.local.');
  }

  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Calcula el precio unitario vigente aplicando el porcentaje de descuento promocional únicamente
 * cuando se encuentra dentro de la ventana `[descuento_inicio, descuento_fin]` (`RN_02_02`).
 *
 * @param {Object} prod - Registro mínimo proveniente de `tbl_productos`.
 * @param {Date} ahora - Fecha/hora de referencia del servidor.
 * @returns {{ precioVigente: number, precioAntes: number|null, descuentoPct: number }} Importes vigentes.
 */
function calcularPrecioVigente(prod, ahora) {
  const base = Number(prod.precio_unitario || 0);
  let descPct = Number(prod.porcentaje_descuento || 0);

  if (descPct > 0) {
    const inicio = prod.descuento_inicio ? new Date(prod.descuento_inicio) : null;
    const fin = prod.descuento_fin ? new Date(prod.descuento_fin) : null;
    if ((inicio && ahora < inicio) || (fin && ahora > fin)) {
      descPct = 0;
    }
  }

  if (descPct > 0) {
    return {
      precioVigente: Number((base * (1 - descPct / 100)).toFixed(2)),
      precioAntes: base,
      descuentoPct: descPct,
    };
  }

  return { precioVigente: base, precioAntes: null, descuentoPct: 0 };
}

/**
 * Consulta en una sola query el stock real, disponibilidad web y precio vigente para los IDs
 * solicitados en `?ids=1,2,750101...`.
 *
 * @param {Request} request - Petición HTTP GET con parámetro `ids` separado por comas.
 * @returns {Promise<NextResponse>} JSON `{ productos, porClave, ts }` sin caché HTTP.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const rawIds = String(searchParams.get('ids') || '').trim();

    if (!rawIds) {
      return NextResponse.json(
        { productos: [], porClave: {}, ts: Date.now() },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // Sanitiza y deduplica hasta 100 identificadores seguros (evita inyección en filtro `.or(...)`)
    const vistos = new Set();
    const idsNumericos = [];
    const codigosBarras = [];

    for (const segmento of rawIds.split(',')) {
      if (vistos.size >= MAX_IDS_POR_CONSULTA) break;
      const limpio = segmento.trim().replace(/[,()"'\\]/g, '');
      if (!limpio || limpio.length > 80) continue;
      const claveNorm = limpio.toLowerCase();
      if (vistos.has(claveNorm)) continue;
      vistos.add(claveNorm);

      codigosBarras.push(limpio);
      if (/^\d+$/.test(limpio)) {
        const num = Number(limpio);
        if (Number.isSafeInteger(num) && num > 0 && num <= 2147483647) {
          idsNumericos.push(num);
        }
      }
    }

    if (idsNumericos.length === 0 && codigosBarras.length === 0) {
      return NextResponse.json(
        { productos: [], porClave: {}, ts: Date.now() },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const supabase = getSupabaseStockClient();
    const columnas =
      'id_producto, codigo_barras, nombre_dulce, presentacion, precio_unitario, porcentaje_descuento, descuento_inicio, descuento_fin, stock_web, tope_maximo_compra, activo, publicado_web, es_transaccional, imagen_url';

    // Una sola consulta mínima filtrando por `id_producto` y/o `codigo_barras`
    const filtrosOr = [];
    if (idsNumericos.length > 0) {
      filtrosOr.push(`id_producto.in.(${idsNumericos.join(',')})`);
    }
    if (codigosBarras.length > 0) {
      const codsEscapados = codigosBarras.map((c) => `"${c}"`).join(',');
      filtrosOr.push(`codigo_barras.in.(${codsEscapados})`);
    }

    const { data: filas, error } = await supabase
      .from('tbl_productos')
      .select(columnas)
      .or(filtrosOr.join(','));

    if (error) {
      console.error('[API Stock] Error al consultar existencias:', error.message);
      return NextResponse.json(
        { error: 'No fue posible consultar existencias en este momento.' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const ahora = new Date();
    const productos = [];
    const porClave = {};

    for (const p of filas || []) {
      const stockReal = Math.max(0, Number(p.stock_web || 0));
      const activoWeb = p.activo !== false && p.publicado_web !== false;
      const disponible = activoWeb && stockReal > 0;
      const { precioVigente, precioAntes, descuentoPct } = calcularPrecioVigente(p, ahora);
      const codigo = String(p.codigo_barras || p.id_producto).trim();

      const item = {
        id_producto: p.id_producto,
        codigo_barras: codigo,
        nombre_dulce: p.nombre_dulce,
        presentacion: p.presentacion || 'Pieza',
        precio_unitario: precioVigente,
        precio_antes: precioAntes,
        descuento_pct: descuentoPct,
        stock_web: stockReal,
        tope_maximo_compra: Number(p.tope_maximo_compra || 20),
        activo: p.activo !== false,
        publicado_web: p.publicado_web !== false,
        es_transaccional: p.es_transaccional !== false,
        disponible,
        imagen_url: p.imagen_url || null,
      };

      productos.push(item);
      porClave[codigo] = item;
      porClave[String(p.id_producto)] = item;
    }

    return NextResponse.json(
      { productos, porClave, ts: Date.now() },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    console.error('[API Stock] Error inesperado:', err);
    return NextResponse.json(
      { error: 'Error inesperado al validar existencias.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
