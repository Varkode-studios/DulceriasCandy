/**
 * @module scripts/respaldo-diario-bd
 * @description Respaldo automático diario (03:00 AM, Puebla) de todas las tablas productivas
 * de Dulcerías Candy / SIGE Candy en Supabase (Plan de Riesgos #4 · Actividad 24 del Gantt).
 *
 * Funcionamiento:
 * - Lee `NEXT_PUBLIC_SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` desde variables de entorno
 *   o `.env.local` (jamás expone ni guarda llaves en archivos de salida).
 * - Exporta de forma paginada (bloques de 1,000 filas) todas las tablas `tbl_*` activas.
 * - Comprime el respaldo con Gzip (`.json.gz`), calcula su huella de integridad `SHA-256`
 *   y aplica retención rotativa automática de los últimos 30 días.
 *
 * Uso:
 *   `npm run backup:db`
 *   o `node scripts/respaldo-diario-bd.mjs --dir=./backups --retencion=30`
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createClient } from '@supabase/supabase-js';

/** Tablas productivas de Dulcerías Candy y SIGE Candy incluidas en el respaldo diario. */
const TABLAS_RESPALDO = [
  'tbl_perfiles_usuarios',
  'tbl_clientes',
  'tbl_config_clientes',
  'tbl_categorias',
  'tbl_productos',
  'tbl_producto_imagenes',
  'tbl_temporadas',
  'tbl_lotes_peps',
  'tbl_promociones_banners',
  'tbl_cupones',
  'tbl_recetas',
  'tbl_plantillas_aguinaldo',
  'tbl_sucursales_pickup',
  'tbl_pedidos',
  'tbl_detalle_pedidos',
  'tbl_cotizaciones_crm',
  'tbl_garantias_24h',
  'tbl_facturas_clientes',
  'tbl_movimientos_saldo',
  'tbl_listas_cliente',
  'tbl_lista_items',
  'tbl_mensajes_cliente',
  'tbl_modulos_erp',
  'tbl_registros_modulos',
  'tbl_metricas_web',
  'tbl_bitacora_auditoria',
];

/**
 * Carga variables faltantes desde `.env.local` si se ejecuta en servidor local o Windows Task Scheduler.
 */
function cargarEnvLocalSiExiste() {
  const rutaEnv = path.resolve(process.cwd(), '.env.local');
  if (!fs.existsSync(rutaEnv)) return;

  const contenido = fs.readFileSync(rutaEnv, 'utf8');
  for (const lineaRaw of contenido.split(/\r?\n/)) {
    const linea = lineaRaw.trim();
    if (!linea || linea.startsWith('#')) continue;
    const eqIdx = linea.indexOf('=');
    if (eqIdx === -1) continue;
    const clave = linea.slice(0, eqIdx).trim();
    let valor = linea.slice(eqIdx + 1).trim();
    if (
      (valor.startsWith('"') && valor.endsWith('"')) ||
      (valor.startsWith("'") && valor.endsWith("'"))
    ) {
      valor = valor.slice(1, -1);
    }
    if (!process.env[clave]) {
      process.env[clave] = valor;
    }
  }
}

/**
 * Obtiene fecha y hora actual en horario de Puebla (`America/Mexico_City`) para nombrar archivos.
 *
 * @returns {string} Sello `YYYY-MM-DD_HHmmss`.
 */
function selloTiempoPuebla() {
  const ahora = new Date();
  const partes = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(ahora);

  const get = (tipo) => partes.find((p) => p.type === tipo)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')}_${get('hour')}${get('minute')}${get('second')}`;
}

/**
 * Exporta todas las filas de una tabla en páginas de 1,000 registros sin truncar resultados.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase Cliente Service Role.
 * @param {string} tabla Nombre de la tabla en esquema `public`.
 * @returns {Promise<{ ok: boolean, filas: Array<Object>, error?: string }>} Registros exportados.
 */
async function exportarTablaCompleta(supabase, tabla) {
  const filas = [];
  const tamPagina = 1000;
  let desde = 0;

  while (true) {
    const { data, error } = await supabase
      .from(tabla)
      .select('*')
      .range(desde, desde + tamPagina - 1);

    if (error) {
      return { ok: false, filas: [], error: error.message };
    }

    const lote = Array.isArray(data) ? data : [];
    filas.push(...lote);
    if (lote.length < tamPagina) break;
    desde += tamPagina;
  }

  return { ok: true, filas };
}

/**
 * Elimina respaldos antiguos que excedan el periodo de retención configurado (por defecto 30 días).
 *
 * @param {string} carpetaSalida Ruta del directorio de respaldos.
 * @param {number} diasRetencion Días a conservar.
 * @returns {number} Cantidad de archivos rotados.
 */
function rotarRespaldosAntiguos(carpetaSalida, diasRetencion) {
  const limiteMs = Date.now() - diasRetencion * 24 * 60 * 60 * 1000;
  let eliminados = 0;

  for (const nombre of fs.readdirSync(carpetaSalida)) {
    if (!nombre.startsWith('respaldo-sige-candy-')) continue;
    const ruta = path.join(carpetaSalida, nombre);
    const stats = fs.statSync(ruta);
    if (stats.mtimeMs < limiteMs) {
      fs.unlinkSync(ruta);
      eliminados += 1;
    }
  }
  return eliminados;
}

/**
 * Punto de entrada del respaldo diario automatizado.
 */
async function main() {
  cargarEnvLocalSiExiste();

  const argDir = process.argv.find((a) => a.startsWith('--dir='));
  const argRet = process.argv.find((a) => a.startsWith('--retencion='));
  const carpetaSalida = path.resolve(
    process.cwd(),
    argDir ? argDir.slice('--dir='.length) : 'backups'
  );
  const diasRetencion = Math.max(7, Number(argRet ? argRet.slice('--retencion='.length) : 30) || 30);

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceKey) {
    console.error('[Respaldo BD] Error: faltan NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY.');
    process.exit(1);
  }

  const supabase = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const sello = selloTiempoPuebla();
  const datosTablas = {};
  const resumenConteos = {};
  const erroresTablas = [];
  let totalRegistros = 0;

  console.log(`[Respaldo BD] Iniciando snapshot diario Dulcerías Candy (${sello} Puebla)...`);

  for (const tabla of TABLAS_RESPALDO) {
    const res = await exportarTablaCompleta(supabase, tabla);
    if (!res.ok) {
      erroresTablas.push({ tabla, error: res.error });
      console.warn(`  [AVISO] ${tabla}: ${res.error}`);
      continue;
    }
    datosTablas[tabla] = res.filas;
    resumenConteos[tabla] = res.filas.length;
    totalRegistros += res.filas.length;
  }

  const payload = {
    meta: {
      sistema: 'Dulcerías Candy / SIGE Candy',
      generado_iso: new Date().toISOString(),
      generado_puebla: sello,
      tablas_exportadas: Object.keys(datosTablas).length,
      total_registros: totalRegistros,
      errores_tablas: erroresTablas,
    },
    conteos: resumenConteos,
    tablas: datosTablas,
  };

  fs.mkdirSync(carpetaSalida, { recursive: true });
  const nombreBase = `respaldo-sige-candy-${sello}`;
  const rutaGz = path.join(carpetaSalida, `${nombreBase}.json.gz`);
  const rutaSha = path.join(carpetaSalida, `${nombreBase}.sha256`);

  const jsonBuffer = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
  const comprimido = zlib.gzipSync(jsonBuffer, { level: 9 });
  fs.writeFileSync(rutaGz, comprimido);

  const sha256 = crypto.createHash('sha256').update(comprimido).digest('hex');
  fs.writeFileSync(rutaSha, `${sha256}  ${path.basename(rutaGz)}\n`, 'utf8');

  const rotados = rotarRespaldosAntiguos(carpetaSalida, diasRetencion);

  console.log(`[Respaldo BD] Completado con éxito:`);
  console.log(`  - Archivo: ${rutaGz} (${(comprimido.length / 1024).toFixed(1)} KB comprimido)`);
  console.log(`  - SHA-256: ${sha256}`);
  console.log(`  - Tablas exportadas: ${Object.keys(datosTablas).length}/${TABLAS_RESPALDO.length}`);
  console.log(`  - Total registros respaldados: ${totalRegistros}`);
  if (rotados > 0) {
    console.log(`  - Archivos rotados (> ${diasRetencion} días): ${rotados}`);
  }

  if (erroresTablas.length > 0) {
    console.error(`[Respaldo BD] Fallaron ${erroresTablas.length} tabla(s). Revisa el log.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[Respaldo BD] Fallo crítico:', err?.message || err);
  process.exit(1);
});
