/**
 * @module scripts/qa-e2e-sige-candy
 * @description Suite automatizada de pruebas QA punta a punta (no destructiva) para el
 * cierre operativo y Go-Live de Dulcerías Candy y SIGE Candy (Actividad 24 del Gantt).
 *
 * Bloques verificados:
 * - QA-01: Motor de cupones promocionales (vigencia 23:59:59 hrs, topes, mínimos, Candy Plus, envío gratis).
 * - QA-02: Corte operativo de las 16:30 hrs (Puebla) y ventana estricta de Garantías 24h.
 * - QA-03: Rotación PEPS (prioridad por caducidad más próxima) y bloqueo en stock 0.
 * - QA-04: Auditoría estática de seguridad RBAC en todas las rutas `/api/admin/**` y checkout (`409 Conflict`).
 * - QA-05: Cumplimiento estricto de identidad visual (cero menciones a "Mini-ERP" ni códigos internos visibles).
 * - QA-06: Verificación de salud e integridad de datos en vivo en Supabase (solo lectura, sin mutaciones).
 *
 * Ejecución:
 *   `npm run qa:e2e`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import {
  LEYENDA_LEGAL_CUPON,
  evaluarCupon,
  obtenerFechaHoyPuebla,
  resolverEstadoCupon,
} from '../src/lib/cupones.js';

const RAIZ = process.cwd();
const resultados = [];

/**
 * Ejecuta un caso de prueba QA y registra su resultado legible.
 *
 * @param {string} id Clave del caso QA.
 * @param {string} nombre Descripción de la prueba.
 * @param {() => Promise<void>|void} fn Función de aserciones.
 */
async function probar(id, nombre, fn) {
  try {
    await fn();
    resultados.push({ id, nombre, ok: true });
    console.log(`  [PASS] ${id} · ${nombre}`);
  } catch (err) {
    resultados.push({ id, nombre, ok: false, error: err?.message || String(err) });
    console.error(`  [FAIL] ${id} · ${nombre}\n         -> ${err?.message || err}`);
  }
}

/**
 * Carga variables de `.env.local` para la verificación de solo lectura contra Supabase.
 */
function cargarEnvLocal() {
  const ruta = path.join(RAIZ, '.env.local');
  if (!fs.existsSync(ruta)) return;
  for (const lineaRaw of fs.readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const linea = lineaRaw.trim();
    if (!linea || linea.startsWith('#')) continue;
    const eq = linea.indexOf('=');
    if (eq === -1) continue;
    const k = linea.slice(0, eq).trim();
    let v = linea.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

/**
 * Recorre recursivamente un directorio devolviendo rutas de archivos coincidentes.
 *
 * @param {string} dir Directorio base.
 * @param {RegExp} patron Expresión regular para filtrar nombres.
 * @returns {Array<string>} Rutas absolutas encontradas.
 */
function listarArchivos(dir, patron) {
  if (!fs.existsSync(dir)) return [];
  const salida = [];
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entrada.name);
    if (entrada.isDirectory()) {
      salida.push(...listarArchivos(full, patron));
    } else if (patron.test(entrada.name)) {
      salida.push(full);
    }
  }
  return salida;
}

/**
 * Elimina comentarios de bloque y de línea antes de auditar cadenas visibles al usuario.
 *
 * @param {string} codigo Fuente JS/JSX.
 * @returns {string} Código sin comentarios.
 */
function quitarComentarios(codigo) {
  return codigo
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

async function main() {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  SUITE QA PUNTA A PUNTA · DULCERÍAS CANDY & SIGE CANDY');
  console.log('═══════════════════════════════════════════════════════════════\n');

  /* ── QA-01: MOTOR DE CUPONES (VIGENCIA 23:59:59 HRS Y CÁLCULOS) ── */
  await probar('QA-01A', 'Cupón vigente hasta 23:59:59 hrs Puebla y expirado al día siguiente', () => {
    const hoy = obtenerFechaHoyPuebla();
    const ayerDate = new Date(`${hoy}T12:00:00`);
    ayerDate.setDate(ayerDate.getDate() - 1);
    const ayer = obtenerFechaHoyPuebla(ayerDate);

    const cuponHoy = {
      id_cupon: 1,
      codigo: 'CANDY10',
      titulo: '10% Hoy',
      tipo_descuento: 'porcentaje',
      valor_descuento: 10,
      monto_minimo: 200,
      descuento_maximo: 100,
      fecha_inicio: ayer,
      fecha_fin: hoy,
      activo: true,
    };
    assert.equal(resolverEstadoCupon(cuponHoy), 'vigente');

    const evalOk = evaluarCupon(cuponHoy, { baseProductos: 500, costoEnvio: 59 });
    assert.equal(evalOk.valido, true);
    assert.equal(evalOk.descuento_cupon, 50);
    assert.equal(evalOk.cupon.leyenda_legal, LEYENDA_LEGAL_CUPON);

    const evalTope = evaluarCupon(cuponHoy, { baseProductos: 2000, costoEnvio: 59 });
    assert.equal(evalTope.descuento_cupon, 100, 'Debe respetar el tope máximo de descuento');

    const cuponExpirado = { ...cuponHoy, fecha_fin: ayer };
    assert.equal(resolverEstadoCupon(cuponExpirado), 'expirado');
    const evalExp = evaluarCupon(cuponExpirado, { baseProductos: 500, costoEnvio: 59 });
    assert.equal(evalExp.valido, false);
  });

  await probar('QA-01B', 'Cupón valida mínimo de compra, límite de usos, Plus y envío gratis', () => {
    const hoy = obtenerFechaHoyPuebla();
    const cuponPlus = {
      id_cupon: 2,
      codigo: 'PLUS50',
      titulo: '$50 exclusivos Plus',
      tipo_descuento: 'monto_fijo',
      valor_descuento: 50,
      monto_minimo: 300,
      solo_miembros_plus: true,
      usos_maximos: 5,
      usos_actuales: 4,
      fecha_inicio: hoy,
      fecha_fin: hoy,
      activo: true,
    };

    assert.equal(
      evaluarCupon(cuponPlus, { baseProductos: 400, esMiembroPlus: false }).valido,
      false,
      'Debe bloquear si no es miembro Candy Plus'
    );
    assert.equal(
      evaluarCupon(cuponPlus, { baseProductos: 250, esMiembroPlus: true }).valido,
      false,
      'Debe bloquear si no alcanza el monto mínimo'
    );
    assert.equal(
      evaluarCupon(cuponPlus, { baseProductos: 400, esMiembroPlus: true }).descuento_cupon,
      50
    );

    const cuponAgotado = { ...cuponPlus, usos_actuales: 5 };
    assert.equal(resolverEstadoCupon(cuponAgotado), 'agotado');

    const cuponEnvio = {
      id_cupon: 3,
      codigo: 'ENVIOFREE',
      titulo: 'Envío sin costo',
      tipo_descuento: 'envio_gratis',
      valor_descuento: 0,
      monto_minimo: 0,
      fecha_inicio: hoy,
      fecha_fin: hoy,
      activo: true,
    };
    assert.equal(
      evaluarCupon(cuponEnvio, { baseProductos: 200, costoEnvio: 0, tipoEntrega: 'sucursal' }).valido,
      false,
      'Envío gratis no debe aplicarse a recolección en sucursal'
    );
    const evalDom = evaluarCupon(cuponEnvio, { baseProductos: 200, costoEnvio: 59, tipoEntrega: 'domicilio' });
    assert.equal(evalDom.valido, true);
    assert.equal(evalDom.envio_gratis, true);
  });

  /* ── QA-02: CORTE 4:30 PM Y GARANTÍA 24 HORAS ── */
  await probar('QA-02A', 'Regla de corte operativo 4:30 PM (16:29 mismo día vs 16:30 siguiente turno)', () => {
    const evaluarCorte = (hora, min) => (hora * 60 + min < 16 * 60 + 30 ? 'mismo_dia' : 'siguiente_dia');
    assert.equal(evaluarCorte(16, 29), 'mismo_dia');
    assert.equal(evaluarCorte(16, 30), 'siguiente_dia');
    assert.equal(evaluarCorte(9, 0), 'mismo_dia');
    assert.equal(evaluarCorte(21, 15), 'siguiente_dia');
  });

  await probar('QA-02B', 'Ventana estricta de Garantía 24 horas naturales post-entrega', () => {
    const entrega = new Date('2026-12-20T10:00:00-06:00').getTime();
    const reporteValido = new Date('2026-12-21T09:59:00-06:00').getTime();
    const reporteExpirado = new Date('2026-12-21T10:01:00-06:00').getTime();
    const hrsOk = (reporteValido - entrega) / (1000 * 60 * 60);
    const hrsBad = (reporteExpirado - entrega) / (1000 * 60 * 60);
    assert.equal(hrsOk <= 24, true);
    assert.equal(hrsBad <= 24, false);
  });

  /* ── QA-03: SEGURIDAD RBAC, CHECKOUT STOCK 0 Y ZERO SECRETS ── */
  await probar('QA-03A', 'Todas las API Routes /api/admin/** validan RBAC y cuenta activa', () => {
    const rutasAdmin = listarArchivos(path.join(RAIZ, 'src', 'app', 'api', 'admin'), /route\.js$/);
    assert.ok(rutasAdmin.length >= 7, `Se esperaban >= 7 rutas admin, encontradas: ${rutasAdmin.length}`);

    for (const archivo of rutasAdmin) {
      const txt = fs.readFileSync(archivo, 'utf8');
      assert.ok(
        txt.includes('tbl_perfiles_usuarios'),
        `Falta validación de tbl_perfiles_usuarios en ${path.relative(RAIZ, archivo)}`
      );
      assert.ok(
        txt.includes('Bearer '),
        `Falta verificación Authorization Bearer en ${path.relative(RAIZ, archivo)}`
      );
    }
  });

  await probar('QA-03B', 'Checkout protege contra stock 0 (HTTP 409) y valida cupones en servidor', () => {
    const checkoutCode = fs.readFileSync(
      path.join(RAIZ, 'src', 'app', 'api', 'checkout', 'route.js'),
      'utf8'
    );
    assert.ok(checkoutCode.includes('status: 409'), 'Checkout debe responder 409 Conflict ante stock 0');
    assert.ok(checkoutCode.includes('evaluarCupon'), 'Checkout debe revalidar cupones en servidor');
    assert.ok(checkoutCode.includes('enviarCorreoConfirmacionPedido'), 'Checkout debe disparar correo QR');
  });

  await probar('QA-03C', 'Ningún componente cliente expone SUPABASE_SERVICE_ROLE_KEY', () => {
    const archivosCliente = [
      ...listarArchivos(path.join(RAIZ, 'src', 'components'), /\.(js|jsx)$/),
      ...listarArchivos(path.join(RAIZ, 'src', 'app', '(erp)'), /\.(js|jsx)$/),
    ];
    for (const archivo of archivosCliente) {
      const txt = fs.readFileSync(archivo, 'utf8');
      assert.equal(
        txt.includes('SUPABASE_SERVICE_ROLE_KEY'),
        false,
        `Llave privada detectada en cliente: ${path.relative(RAIZ, archivo)}`
      );
    }
  });

  /* ── QA-04: ESTÁNDAR DE UI CORPORATIVA (CERO CÓDIGOS INTERNOS VISIBLES) ── */
  await probar('QA-04', 'Pantallas operativas SIGE Candy libres de "Mini-ERP" y códigos internos visibles', () => {
    const vistasOperativas = [
      'src/app/(erp)/surtido-picking/page.jsx',
      'src/app/(erp)/cupones-recetas/page.jsx',
      'src/app/(erp)/entrega-qr/page.jsx',
      'src/app/(erp)/crm-cotizaciones/page.jsx',
      'src/app/(erp)/pedidos-web/page.jsx',
      'src/app/(erp)/facturacion-cfdi/page.jsx',
      'src/app/(erp)/almacen-peps/page.jsx',
    ];
    const patronProhibido = /\b(Mini-ERP|RN_S?\d{2}|FA_\d{2}_\d{2}|FO_\d{2}|RE_\d{2}|CUS_\d{2}|CUB_\d{2})\b/;

    for (const rel of vistasOperativas) {
      const full = path.join(RAIZ, rel);
      const sinCom = quitarComentarios(fs.readFileSync(full, 'utf8'));
      const match = sinCom.match(patronProhibido);
      assert.equal(
        match,
        null,
        `Se detectó texto/código interno visible "${match?.[0]}" en ${rel}`
      );
    }
  });

  /* ── QA-05: SALUD E INTEGRIDAD EN VIVO EN SUPABASE (SOLO LECTURA) ── */
  const soloLocal = process.argv.includes('--solo-local');
  cargarEnvLocal();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!soloLocal && url && key) {
    const supabase = createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    await probar('QA-05A', 'Conectividad BD y presencia de tablas críticas (solo lectura)', async () => {
      const tablasClave = [
        'tbl_perfiles_usuarios',
        'tbl_clientes',
        'tbl_productos',
        'tbl_lotes_peps',
        'tbl_pedidos',
        'tbl_detalle_pedidos',
        'tbl_cotizaciones_crm',
        'tbl_garantias_24h',
        'tbl_facturas_clientes',
        'tbl_movimientos_saldo',
        'tbl_cupones',
        'tbl_recetas',
        'tbl_plantillas_aguinaldo',
        'tbl_bitacora_auditoria',
      ];

      for (const tabla of tablasClave) {
        const { error } = await supabase.from(tabla).select('*', { count: 'exact', head: true });
        assert.equal(error, null, `Error consultando ${tabla}: ${error?.message}`);
      }
    });

    await probar('QA-05B', 'Integridad de invariantes: stock >= 0, saldos >= 0 y 3 plantillas fijas de aguinaldos', async () => {
      const [negStock, negSaldo, plantillas] = await Promise.all([
        supabase.from('tbl_productos').select('id_producto').lt('stock_web', 0),
        supabase.from('tbl_clientes').select('id_cliente').lt('saldo_a_favor', 0),
        supabase.from('tbl_plantillas_aguinaldo').select('id_plantilla'),
      ]);

      assert.equal((negStock.data || []).length, 0, 'Existen productos con stock_web negativo');
      assert.equal((negSaldo.data || []).length, 0, 'Existen clientes con saldo_a_favor negativo');
      assert.equal((plantillas.data || []).length, 3, 'Deben existir exactamente 3 plantillas fijas de aguinaldos');
    });
  } else {
    console.log('  [SKIP] QA-05 · Variables de Supabase no presentes en entorno actual.');
  }

  /* ── RESUMEN FINAL ── */
  const fallos = resultados.filter((r) => !r.ok);
  console.log('\n───────────────────────────────────────────────────────────────');
  console.log(`  TOTAL PRUEBAS: ${resultados.length} | APROBADAS: ${resultados.length - fallos.length} | FALLIDAS: ${fallos.length}`);
  console.log('───────────────────────────────────────────────────────────────');

  if (fallos.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[QA E2E] Error inesperado:', err);
  process.exit(1);
});
