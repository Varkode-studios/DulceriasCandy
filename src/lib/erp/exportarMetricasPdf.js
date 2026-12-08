/**
 * @module src/lib/erp/exportarMetricasPdf
 * @description Generador de informes ejecutivos imprimibles a PDF para el tablero de Métricas
 * de **SIGE Candy**.
 *
 * Cómo funciona:
 * - Construye un documento HTML autocontenido optimizado para `@page` tamaño carta vertical,
 *   con estilos inline exactos (`print-color-adjust: exact`), tablas ejecutivas, embudo de
 *   conversión y gráficas vectoriales SVG nativas de distribución horaria (tráfico web y operación
 *   interna con corte de las 16:30 resaltado).
 * - Inyecta el HTML en un `<iframe>` oculto dentro del DOM actual y dispara `contentWindow.print()`,
 *   evitando bloqueadores de ventanas emergentes (`window.open`) y dependencias pesadas de PDF.
 * - Retira automáticamente el `<iframe>` 60 segundos después de abrir el diálogo de impresión.
 */

/* ============================================================================
 * 1. UTILIDADES DE ESCAPE, MONEDA Y GRÁFICA SVG
 * ========================================================================== */

/**
 * Escapa caracteres HTML reservados para prevenir XSS al interpolar nombres de productos,
 * clientes, temporadas o términos buscados dentro del documento imprimible.
 *
 * @param {unknown} t - Valor a sanear.
 * @returns {string} Cadena segura para HTML.
 */
function esc(t) {
  return String(t ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[c]);
}

/**
 * Formatea una cifra numérica en pesos mexicanos (`$1,234.56`).
 *
 * @param {number|string|null|undefined} n - Monto en MXN.
 * @returns {string} Cadena formateada en moneda mexicana.
 */
function dineroMX(n) {
  return '$' + Number(n || 0).toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Genera una gráfica de barras SVG ligera para mostrar actividad por hora del día.
 * Resalta en Rosa Candy (`#EC008C`) las barras marcadas con `destacada: true`
 * (hora pico en tienda web o franja del corte operativo 16:30 en SIGE Candy).
 *
 * @param {Array<{ etiqueta: string, total: number, destacada?: boolean }>} [horasLista=[]] - Serie de franjas horarias.
 * @param {number} [maxHora=1] - Valor máximo de la serie para normalizar la altura de barras.
 * @returns {string} Marcado `<svg>` embebible directamente en el informe HTML.
 */
function construirSvgHorarios(horasLista = [], maxHora = 1) {
  const ancho = 540;
  const alto = 132;
  const margenIzq = 12;
  const margenInf = 22;
  const margenSup = 18;
  const areaAlto = alto - margenInf - margenSup;
  const colAncho = (ancho - margenIzq * 2) / Math.max(horasLista.length, 1);

  const lineaMediaY = Math.round(margenSup + areaAlto / 2);

  const barras = horasLista
    .map((h, i) => {
      const pct = h.total > 0 ? Math.max(0.08, h.total / Math.max(maxHora, 1)) : 0.025;
      const bh = Math.round(pct * areaAlto);
      const bx = Math.round(margenIzq + i * colAncho + colAncho * 0.24);
      const bw = Math.max(9, Math.round(colAncho * 0.52));
      const by = margenSup + (areaAlto - bh);
      const relleno = h.total > 0 ? (h.destacada ? '#EC008C' : '#3C1053') : '#E9E5EE';

      return `
        <g>
          ${h.total > 0 ? `<text x="${bx + bw / 2}" y="${by - 4}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#2A2233">${h.total}</text>` : ''}
          <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="2" fill="${relleno}" />
          <text x="${bx + bw / 2}" y="${alto - 6}" text-anchor="middle" font-size="8.5" font-weight="${h.destacada ? '700' : '500'}" fill="${h.destacada ? '#EC008C' : '#6A6275'}">${esc(h.etiqueta)}</text>
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${ancho} ${alto}" width="100%" height="${alto}" xmlns="http://www.w3.org/2000/svg">
      <line x1="${margenIzq}" y1="${lineaMediaY}" x2="${ancho - margenIzq}" y2="${lineaMediaY}" stroke="#EFEBF3" stroke-width="0.8" />
      <line x1="${margenIzq}" y1="${margenSup + areaAlto}" x2="${ancho - margenIzq}" y2="${margenSup + areaAlto}" stroke="#D8D0E0" stroke-width="1" />
      ${barras}
    </svg>
  `;
}

/* ============================================================================
 * 2. GENERADOR E IMPRESOR DEL INFORME EJECUTIVO PDF
 * ========================================================================== */

/**
 * Arma el informe ejecutivo de 2 páginas (desempeño comercial/web + clientes/operación SIGE Candy)
 * y abre el diálogo de impresión/guardado a PDF del navegador mediante un `<iframe>` oculto.
 *
 * @param {Object} opciones - Datos consolidados del tablero de métricas.
 * @param {string} [opciones.periodoTexto=''] - Descripción legible del periodo analizado.
 * @param {string} [opciones.responsable='Administrador'] - Colaborador que emite el reporte.
 * @param {Object|null} [opciones.temporadaActiva=null] - Temporada seleccionada, si aplica.
 * @param {Object|null} [opciones.metricasTemporada=null] - Indicadores específicos de la temporada activa.
 * @param {Object} opciones.metricasWeb - Agregados de tráfico, embudo, catálogo, búsquedas y sucursales.
 * @param {Object} opciones.analiticaClientes - Base de clientes y ranking de mayores compradores.
 * @param {Object} opciones.analiticaErp - Cumplimiento de entregas, actividad por colaborador y horarios operativos.
 * @param {Object} [opciones.variaciones={}] - Variaciones porcentuales comparativas (ej. `variaciones.ventas`).
 * @returns {void}
 */
export function exportarMetricasPdf({
  periodoTexto = '',
  responsable = 'Administrador',
  temporadaActiva = null,
  metricasTemporada = null,
  metricasWeb,
  analiticaClientes,
  analiticaErp,
  variaciones = {}
}) {
  if (typeof window === 'undefined') return;

  const origen = window.location.origin;
  const fechaEmision = new Date().toLocaleString('es-MX', {
    timeZone: 'America/Mexico_City',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  const folioDoc = `INF-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;

  const tituloReporte = temporadaActiva
    ? `Informe Ejecutivo de Temporada: ${temporadaActiva.nombre}`
    : 'Informe Ejecutivo de Desempeño Comercial y Operativo';

  const subtituloPeriodo = temporadaActiva
    ? `Vigencia: ${temporadaActiva.fecha_inicio} al ${temporadaActiva.fecha_fin} · Identificador: ${temporadaActiva.clave}`
    : `Periodo de análisis: ${periodoTexto || 'Histórico acumulado'}`;

  // Embudo en progresión sobria Uva -> Rosa Candy
  const baseEmbudo = Math.max(metricasWeb.totalVisitas, 1);
  const etapasEmbudo = [
    { nombre: '1. Visitas a la tienda en línea', val: metricasWeb.totalVisitas, pct: metricasWeb.totalVisitas > 0 ? 100 : 0, color: '#2B0B3D', extra: `${metricasWeb.pctMovil}% móvil · ${100 - metricasWeb.pctMovil}% escritorio` },
    { nombre: '2. Visualización de detalle de producto', val: metricasWeb.vieronProducto, pct: Math.min(100, Math.round((metricasWeb.vieronProducto / baseEmbudo) * 100)), color: '#4B1569', extra: 'Sesiones con consulta de SKU' },
    { nombre: '3. Adición a carrito / configurador', val: metricasWeb.agregaronCarrito, pct: Math.min(100, Math.round((metricasWeb.agregaronCarrito / baseEmbudo) * 100)), color: '#751A7A', extra: `${metricasWeb.conversionesPinata} piñatas · ${metricasWeb.conversionesAguinaldo} aguinaldos` },
    { nombre: '4. Inicio de proceso de compra', val: metricasWeb.iniciaronCheckout, pct: Math.min(100, Math.round((metricasWeb.iniciaronCheckout / baseEmbudo) * 100)), color: '#AE1184', extra: `${metricasWeb.pasaronLoginWall} validaciones de cuenta` },
    { nombre: '5. Pedidos concretados', val: metricasWeb.totalPedidos, pct: Math.min(100, Math.round((metricasWeb.totalPedidos / baseEmbudo) * 100)), color: '#EC008C', extra: dineroMX(metricasWeb.ventasTotales) }
  ];

  const topComprados = [...metricasWeb.listaProductos]
    .filter(p => p.piezasVendidas > 0)
    .sort((a, b) => b.ingresos - a.ingresos || b.piezasVendidas - a.piezasVendidas)
    .slice(0, 10);

  const topVistos = [...metricasWeb.listaProductos]
    .filter(p => p.vistas > 0)
    .sort((a, b) => b.vistas - a.vistas)
    .slice(0, 8);

  const topCategorias = (metricasWeb.categoriasLista || []).slice(0, 6);
  const maxCatVal = Math.max(...topCategorias.map(c => c.ingresos || c.vistas), 1);

  const topClientes = [...analiticaClientes.lista]
    .filter(c => c.pedidos > 0)
    .sort((a, b) => b.gasto - a.gasto || b.piezas - a.piezas)
    .slice(0, 8);

  const topSucursales = (metricasWeb.sucursalesLista || []).slice(0, 8);

  const svgHorariosWeb = construirSvgHorarios(
    (metricasWeb.horasWebLista || []).map(h => ({ ...h, destacada: h.esPico })),
    metricasWeb.maxHoraWeb || 1
  );

  const svgHorariosErp = construirSvgHorarios(
    (analiticaErp.horasLista || []).map(h => ({ ...h, destacada: h.hora === 16 })),
    analiticaErp.maxHora || 1
  );

  const bloqueTemporadaHtml =
    temporadaActiva && metricasTemporada
      ? `
      <section class="panel panel-temp" style="border-left-color:${esc(temporadaActiva.color_hex || '#3C1053')};">
        <div class="sec-head">
          <h2>Evaluación de Temporada — ${esc(temporadaActiva.nombre)}</h2>
          <span class="tag-meta">${metricasTemporada.esPrimeraEdicion ? '1.ª Edición (Línea base)' : `Comparativa vs ${esc(metricasTemporada.edicionAnteriorNombre)}`}</span>
        </div>
        <div class="grid-4" style="margin-bottom:0;">
          <div class="sub-kpi">
            <small>VENTAS DE TEMPORADA</small>
            <b>${dineroMX(metricasTemporada.ventasProductosTemporada)}</b>
            <span>${metricasTemporada.pctParticipacion}% del total · ${metricasTemporada.piezasVendidasTemporada} pzas</span>
          </div>
          <div class="sub-kpi">
            <small>CUMPLIMIENTO DE META</small>
            <b>${temporadaActiva.meta_ventas > 0 ? `${metricasTemporada.avanceMetaPct}%` : 'No definida'}</b>
            <span>${temporadaActiva.meta_ventas > 0 ? `Objetivo: ${dineroMX(temporadaActiva.meta_ventas)}` : 'Sin objetivo registrado'}</span>
          </div>
          <div class="sub-kpi">
            <small>INVENTARIO REMANENTE</small>
            <b>${metricasTemporada.stockRemanente} pzas</b>
            <span>${metricasTemporada.totalSkusTemporada} SKUs asignados · ${metricasTemporada.skusAgotadosTemporada} sin stock</span>
          </div>
          <div class="sub-kpi">
            <small>VARIACIÓN VS REFERENCIA</small>
            <b>${esc(metricasTemporada.variacionVentasTexto)}</b>
            <span>${esc(metricasTemporada.detalleComparativa)}</span>
          </div>
        </div>
      </section>
    `
      : '';

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>${esc(tituloReporte)} - Dulcerías Candy</title>
  <style>
    @page {
      size: letter portrait;
      margin: 14mm 14mm 15mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    body {
      margin: 0;
      font-family: 'Segoe UI', 'Helvetica Neue', Arial, sans-serif;
      color: #1C1724;
      background: #FFFFFF;
      font-size: 10.5px;
      line-height: 1.45;
      font-variant-numeric: tabular-nums;
    }

    /* ENCABEZADO CORPORATIVO SOBRIO */
    .doc-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 18px;
      padding-bottom: 12px;
      margin-bottom: 14px;
      border-bottom: 2.5px solid #3C1053;
      position: relative;
    }
    .doc-header::after {
      content: '';
      position: absolute;
      right: 0;
      bottom: -2.5px;
      width: 96px;
      height: 2.5px;
      background: #EC008C;
    }
    .doc-brand {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .doc-logo {
      height: 44px;
      width: auto;
      object-fit: contain;
    }
    .doc-kicker {
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: #6B5E78;
      margin-bottom: 3px;
    }
    .doc-title {
      margin: 0;
      font-size: 16.5px;
      font-weight: 700;
      color: #3C1053;
      letter-spacing: -0.015em;
      line-height: 1.2;
    }
    .doc-subtitle {
      margin: 3px 0 0;
      font-size: 10px;
      color: #554D61;
    }
    .doc-meta {
      text-align: right;
      font-size: 9px;
      color: #554D61;
      line-height: 1.5;
      white-space: nowrap;
    }
    .doc-meta strong {
      color: #1C1724;
      font-weight: 700;
    }

    /* TARJETAS KPI EJECUTIVAS */
    .grid-4 {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      margin-bottom: 13px;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      margin-bottom: 13px;
    }
    .kpi {
      border: 1px solid #E3DCEB;
      border-top: 2.5px solid #3C1053;
      border-radius: 4px;
      padding: 9px 11px;
      background: #FFFFFF;
    }
    .kpi--accent { border-top-color: #EC008C; }
    .kpi small {
      display: block;
      font-size: 8px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #6B5E78;
    }
    .kpi-val {
      font-size: 17px;
      font-weight: 700;
      color: #1C1724;
      margin: 4px 0 2px;
      letter-spacing: -0.01em;
    }
    .kpi-sub {
      font-size: 9px;
      color: #5C5368;
    }
    .delta {
      display: inline-block;
      font-size: 8px;
      font-weight: 700;
      padding: 1px 5px;
      border-radius: 3px;
      margin-left: 4px;
    }
    .delta.up { background: #ECF7F1; color: #0F764A; }
    .delta.down { background: #FDF0EE; color: #B91C1C; }

    /* PANELES Y SECCIONES */
    .panel {
      border: 1px solid #E3DCEB;
      border-radius: 5px;
      padding: 12px 14px;
      background: #FFFFFF;
      margin-bottom: 13px;
      break-inside: avoid;
    }
    .panel-temp {
      border-left: 3.5px solid #3C1053;
      background: #FCFAFD;
    }
    .sub-kpi {
      background: #FFFFFF;
      border: 1px solid #E7E1EE;
      border-radius: 4px;
      padding: 7px 10px;
    }
    .sub-kpi small {
      display: block;
      font-size: 7.8px;
      font-weight: 700;
      letter-spacing: 0.05em;
      color: #6B5E78;
    }
    .sub-kpi b {
      display: block;
      font-size: 13.5px;
      color: #3C1053;
      margin: 2px 0;
    }
    .sub-kpi span {
      display: block;
      font-size: 8.8px;
      color: #5C5368;
    }

    .sec-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      margin-bottom: 10px;
      padding-bottom: 6px;
      border-bottom: 1px solid #ECE7F2;
    }
    .sec-head h2 {
      margin: 0;
      font-size: 11.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #3C1053;
    }
    .tag-meta {
      font-size: 8.8px;
      font-weight: 600;
      color: #6B5E78;
    }

    /* EMBUDO Y BARRAS */
    .funnel-row {
      display: grid;
      grid-template-columns: 185px 1fr 86px;
      gap: 10px;
      align-items: center;
      margin-bottom: 7px;
    }
    .track {
      height: 8px;
      background: #F1EDF5;
      border-radius: 2px;
      overflow: hidden;
    }
    .fill {
      height: 100%;
      border-radius: 2px;
    }

    /* TABLAS EJECUTIVAS */
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9.6px;
    }
    thead th {
      background: #F6F3F9;
      color: #3C1053;
      text-align: left;
      padding: 6px 8px;
      font-weight: 700;
      font-size: 8.5px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      border-top: 1px solid #E3DCEB;
      border-bottom: 1.5px solid #3C1053;
    }
    th.num, td.num { text-align: right; }
    tbody td {
      padding: 5.5px 8px;
      border-bottom: 1px solid #EFEBF4;
      vertical-align: top;
    }
    tbody tr:nth-child(even) { background: #FCFBFE; }

    .page-break { page-break-before: always; }
    .doc-footer {
      margin-top: 12px;
      padding-top: 8px;
      border-top: 1px solid #DCD4E6;
      display: flex;
      justify-content: space-between;
      font-size: 8.5px;
      color: #776D82;
    }
  </style>
</head>
<body>
  <header class="doc-header">
    <div class="doc-brand">
      <img class="doc-logo" src="${origen}/img/LOGO%20CANDY.png" alt="Dulcerías Candy" onerror="this.src='${origen}/img/ICONO.png'" />
      <div>
        <div class="doc-kicker">Dulcerías Candy · Dirección General · SIGE Candy</div>
        <h1 class="doc-title">${esc(tituloReporte)}</h1>
        <p class="doc-subtitle">${esc(subtituloPeriodo)}</p>
      </div>
    </div>
    <div class="doc-meta">
      <div><strong>Folio:</strong> ${esc(folioDoc)}</div>
      <div><strong>Emisión:</strong> ${esc(fechaEmision)}</div>
      <div><strong>Elaboró:</strong> ${esc(responsable)}</div>
    </div>
  </header>

  <section class="grid-4">
    <div class="kpi kpi--accent">
      <small>Ingresos Tienda Web</small>
      <div class="kpi-val">${dineroMX(metricasWeb.ventasTotales)}</div>
      <div class="kpi-sub">
        ${metricasWeb.totalPedidos} pedidos
        ${variaciones.ventas ? `<span class="delta ${variaciones.ventas.sube ? 'up' : 'down'}">${esc(variaciones.ventas.texto)}</span>` : ''}
      </div>
    </div>
    <div class="kpi">
      <small>Tráfico y Conversión</small>
      <div class="kpi-val">${metricasWeb.totalVisitas} <span style="font-size:11px;font-weight:600;color:#5C5368;">(${metricasWeb.tasaConversion}%)</span></div>
      <div class="kpi-sub">${metricasWeb.pctMovil}% móvil · ${100 - metricasWeb.pctMovil}% escritorio</div>
    </div>
    <div class="kpi">
      <small>Base de Clientes</small>
      <div class="kpi-val">${analiticaClientes.totalRegistrados}</div>
      <div class="kpi-sub">+${analiticaClientes.nuevosEnPeriodo} nuevos · ${analiticaClientes.tasaCompradores}% con compra</div>
    </div>
    <div class="kpi">
      <small>Cumplimiento Operativo</small>
      <div class="kpi-val">${analiticaErp.tasaEntrega}%</div>
      <div class="kpi-sub">${analiticaErp.entregados}/${analiticaErp.pedidosPeriodo} entregados · ${analiticaErp.totalMovimientos} registros ERP</div>
    </div>
  </section>

  ${bloqueTemporadaHtml}

  <section class="panel">
    <div class="sec-head">
      <h2>Embudo de Conversión Digital</h2>
      <span class="tag-meta">Sesiones únicas · Solicitudes WhatsApp: ${metricasWeb.clicsWhatsapp}</span>
    </div>
    ${etapasEmbudo
      .map(
        et => `
      <div class="funnel-row">
        <div>
          <b style="display:block;font-size:9.8px;color:#1C1724;">${esc(et.nombre)}</b>
          <span style="font-size:8.5px;color:#6B5E78;">${esc(et.extra)}</span>
        </div>
        <div class="track"><div class="fill" style="width:${et.val > 0 ? Math.max(3, et.pct) : 0}%;background:${et.color};"></div></div>
        <div style="text-align:right;font-size:10px;"><b>${et.val}</b> <span style="color:#6B5E78;">(${et.pct}%)</span></div>
      </div>
    `
      )
      .join('')}
  </section>

  <section class="grid-2">
    <div class="panel" style="margin-bottom:0;">
      <div class="sec-head">
        <h2>Participación por Categoría</h2>
        <span class="tag-meta">Ingresos y consultas</span>
      </div>
      ${
        topCategorias.length === 0
          ? '<p style="color:#776D82;text-align:center;padding:16px 0;margin:0;">Sin actividad por categoría en este periodo.</p>'
          : topCategorias
              .map(cat => {
                const metricVal = cat.ingresos > 0 ? cat.ingresos : cat.vistas;
                const pct = Math.max(6, Math.round((metricVal / maxCatVal) * 100));
                return `
                  <div style="margin-bottom:8px;">
                    <div style="display:flex;justify-content:space-between;font-size:9.5px;margin-bottom:2px;">
                      <b style="color:#1C1724;">${esc(cat.categoria)}</b>
                      <span style="color:#5C5368;"><b style="color:#3C1053;">${dineroMX(cat.ingresos)}</b> · ${cat.vistas} vistas</span>
                    </div>
                    <div class="track" style="height:6px;"><div class="fill" style="width:${pct}%;background:#3C1053;"></div></div>
                  </div>
                `;
              })
              .join('')
      }
    </div>

    <div class="panel" style="margin-bottom:0;">
      <div class="sec-head">
        <h2>Distribución Horaria de Tráfico Web</h2>
        <span class="tag-meta">08:00 a 22:00 hrs (Puebla)</span>
      </div>
      ${svgHorariosWeb}
    </div>
  </section>

  <section class="panel">
    <div class="sec-head">
      <h2>Concentración de Ventas por Producto</h2>
      <span class="tag-meta">${topComprados.length} artículos con mayor ingreso</span>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:28px;">#</th>
          <th>Producto / SKU</th>
          <th>Categoría</th>
          <th class="num">Vistas</th>
          <th class="num">Unidades</th>
          <th class="num">Ingresos</th>
          <th class="num">Stock</th>
        </tr>
      </thead>
      <tbody>
        ${
          topComprados.length === 0
            ? '<tr><td colspan="7" style="text-align:center;color:#776D82;padding:14px;">Sin ventas registradas en el periodo seleccionado.</td></tr>'
            : topComprados
                .map(
                  (p, i) => `
                <tr>
                  <td><b>${i + 1}</b></td>
                  <td><b>${esc(p.nombre)}</b><br/><span style="font-size:8.5px;color:#776D82;">${esc(p.codigo)}</span></td>
                  <td>${esc(p.categoria)}</td>
                  <td class="num">${p.vistas}</td>
                  <td class="num"><b>${p.piezasVendidas}</b></td>
                  <td class="num"><b>${dineroMX(p.ingresos)}</b></td>
                  <td class="num">${p.stock ?? '—'}</td>
                </tr>
              `
                )
                .join('')
        }
      </tbody>
    </table>
  </section>

  <div class="page-break"></div>

  <section class="grid-2">
    <div class="panel" style="margin-bottom:0;">
      <div class="sec-head">
        <h2>Productos con Mayor Interés Web</h2>
        <span class="tag-meta">Consultas y conversión</span>
      </div>
      <table>
        <thead>
          <tr><th>Producto</th><th class="num">Vistas</th><th class="num">Carrito</th><th class="num">Conv.</th></tr>
        </thead>
        <tbody>
          ${
            topVistos.length === 0
              ? '<tr><td colspan="4" style="text-align:center;color:#776D82;padding:12px;">Sin consultas en este periodo.</td></tr>'
              : topVistos
                  .map(
                    p => `
                  <tr>
                    <td><b>${esc(p.nombre)}</b></td>
                    <td class="num"><b>${p.vistas}</b></td>
                    <td class="num">${p.alCarrito}</td>
                    <td class="num">${p.convPct}%</td>
                  </tr>
                `
                  )
                  .join('')
          }
        </tbody>
      </table>
    </div>

    <div class="panel" style="margin-bottom:0;">
      <div class="sec-head">
        <h2>Demanda no Cubierta y Canales de Entrega</h2>
        <span class="tag-meta">Búsquedas y sucursales</span>
      </div>
      <div style="font-size:8.8px;font-weight:700;text-transform:uppercase;color:#6B5E78;margin-bottom:5px;">Términos sin resultados en catálogo</div>
      ${
        metricasWeb.busquedasSinResLista.length === 0
          ? '<p style="font-size:9.5px;color:#776D82;margin:0 0 10px;">Sin búsquedas sin resultado en este periodo.</p>'
          : `<p style="margin:0 0 10px;font-size:9.5px;color:#2A2233;">${metricasWeb.busquedasSinResLista
              .slice(0, 8)
              .map(b => `<b>“${esc(b.termino)}”</b> (${b.veces})`)
              .join(' · ')}</p>`
      }
      <div style="font-size:8.8px;font-weight:700;text-transform:uppercase;color:#6B5E78;margin:8px 0 6px;border-top:1px solid #ECE7F2;padding-top:8px;">Distribución por modalidad / sucursal</div>
      <table>
        <thead><tr><th>Canal / Sucursal</th><th class="num">Pedidos</th><th class="num">Monto</th></tr></thead>
        <tbody>
          ${
            topSucursales.length === 0
              ? '<tr><td colspan="3" style="text-align:center;color:#776D82;padding:10px;">Sin pedidos registrados.</td></tr>'
              : topSucursales
                  .map(
                    s => `<tr><td>${esc(s.nombre)}</td><td class="num">${s.pedidos}</td><td class="num"><b>${dineroMX(s.monto)}</b></td></tr>`
                  )
                  .join('')
          }
        </tbody>
      </table>
    </div>
  </section>

  <section class="panel">
    <div class="sec-head">
      <h2>Principales Clientes Registrados</h2>
      <span class="tag-meta">Autorización WhatsApp: ${analiticaClientes.conPromosWa} cuentas</span>
    </div>
    <table>
      <thead>
        <tr>
          <th>Cliente</th>
          <th>Contacto</th>
          <th class="num">Pedidos</th>
          <th class="num">Unidades</th>
          <th class="num">Facturación</th>
          <th>Promociones</th>
        </tr>
      </thead>
      <tbody>
        ${
          topClientes.length === 0
            ? '<tr><td colspan="6" style="text-align:center;color:#776D82;padding:14px;">Sin compras registradas por clientes en el periodo.</td></tr>'
            : topClientes
                .map(
                  c => `
                <tr>
                  <td><b>${esc(c.nombre)}</b><br/><span style="font-size:8.5px;color:#776D82;">${esc(c.sucursal)}</span></td>
                  <td>${esc(c.correo)}<br/><span style="font-size:8.5px;color:#776D82;">${esc(c.telefono || 'Sin teléfono')}</span></td>
                  <td class="num">${c.pedidos}</td>
                  <td class="num"><b>${c.piezas}</b></td>
                  <td class="num"><b>${dineroMX(c.gasto)}</b></td>
                  <td>${c.acepta_promos_wa ? 'Autorizado' : 'No'}</td>
                </tr>
              `
                )
                .join('')
        }
      </tbody>
    </table>
  </section>

  <section class="grid-2">
    <div class="panel" style="margin-bottom:0;">
      <div class="sec-head">
        <h2>Actividad del Equipo Interno (ERP)</h2>
        <span class="tag-meta">${analiticaErp.colaboradoresConActividad} usuarios activos</span>
      </div>
      <table>
        <thead>
          <tr><th>Colaborador</th><th class="num">Sesiones</th><th class="num">Catálogo</th><th class="num">Acciones</th></tr>
        </thead>
        <tbody>
          ${
            analiticaErp.equipoLista.length === 0
              ? '<tr><td colspan="4" style="text-align:center;color:#776D82;padding:12px;">Sin actividad registrada.</td></tr>'
              : analiticaErp.equipoLista
                  .slice(0, 8)
                  .map(
                    c => `
                  <tr>
                    <td><b>${esc(c.nombre)}</b><br/><span style="font-size:8.2px;color:#776D82;">${esc(c.rolEtiqueta || c.rol)}</span></td>
                    <td class="num">${c.inicios}</td>
                    <td class="num">${c.cambiosCatalogo}</td>
                    <td class="num"><b>${c.totalAcciones}</b></td>
                  </tr>
                `
                  )
                  .join('')
          }
        </tbody>
      </table>
    </div>

    <div class="panel" style="margin-bottom:0;">
      <div class="sec-head">
        <h2>Distribución Horaria de Operación ERP</h2>
        <span class="tag-meta">08:00 a 20:00 hrs · Corte 16:30 resaltado</span>
      </div>
      ${svgHorariosErp}
    </div>
  </section>

  <footer class="doc-footer">
    <span>SIGE Candy · Sistema Integral de Gestión Empresarial · Dulcerías Candy, Puebla</span>
    <span>Uso Interno · Dirección General</span>
  </footer>
</body>
</html>`;

  // Por qué: un iframe oculto evita que el navegador bloquee ventanas emergentes (popups)
  // y mantiene el estado de la vista de Métricas intacto mientras el usuario guarda el PDF.
  const idIframe = 'sige-pdf-print-frame';
  const previo = document.getElementById(idIframe);
  if (previo) previo.remove();

  const iframe = document.createElement('iframe');
  iframe.id = idIframe;
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.visibility = 'hidden';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write(html);
  doc.close();

  // Por qué: espera breve (450 ms) para que cargue el logotipo y se apliquen estilos antes de imprimir;
  // la remoción diferida (60 s) evita desmontar el iframe mientras el diálogo de impresión sigue abierto.
  setTimeout(() => {
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch (err) {
      console.warn('[SIGE PDF]:', err);
    }
    setTimeout(() => {
      iframe.remove();
    }, 60000);
  }, 450);
}