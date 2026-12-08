/**
 * @module src/lib/erp/exportarMetricasExcel
 * @description Generador de reportes ejecutivos en formato Excel (`.xlsx`) para el tablero
 * de Métricas y Analítica de **SIGE Candy**.
 *
 * Cómo funciona:
 * - Importa `exceljs` de forma dinámica (`await import('exceljs')`) solo al pulsar "Exportar",
 *   evitando penalizar el bundle inicial del panel administrativo.
 * - Soporta 5 modos de exportación (`'completo'`, `'temporada'`, `'web'`, `'clientes'`, `'erp'`),
 *   construyendo hasta 5 hojas con identidad visual corporativa (paleta Uva/Rosa/Amarillo/Verde),
 *   tarjetas de KPIs, tablas con autofiltro, encabezados congelados, fórmulas nativas `SUM(...)`
 *   y alertas condicionales para productos agotados (`stock <= 0`).
 * - Descarga el archivo directamente en el navegador mediante `Blob` y `URL.createObjectURL`.
 */

/* ============================================================================
 * 1. PALETA CORPORATIVA Y UTILIDADES DE HOJA EXCEL
 * ========================================================================== */

/** Paleta corporativa de Dulcerías Candy en formato ARGB requerido por ExcelJS. */
const COLORES = {
  uva: 'FF3C1053',
  uvaOscuro: 'FF260936',
  rosa: 'FFEC008C',
  amarillo: 'FFFEDD00',
  verde: 'FF00A650',
  verdeClaro: 'FFE8F7EF',
  lilaSuave: 'FFFAF7FC',
  lilaBorde: 'FFE4DCEB',
  grisTexto: 'FF5A5363',
  textoOscuro: 'FF22182C',
  blanco: 'FFFFFFFF',
  alertaFondo: 'FFFFF5F3',
  alertaTexto: 'FFC8320A'
};

/**
 * Convierte un índice numérico de columna (1-based) en su letra de referencia de Excel (ej. `1 -> 'A'`, `27 -> 'AA'`).
 *
 * @param {number} n - Número de columna comenzando en 1.
 * @returns {string} Letra(s) de columna estilo A1.
 */
function letraCol(n) {
  let s = '';
  let num = n;
  while (num > 0) {
    const r = (num - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    num = Math.floor((num - 1) / 26);
  }
  return s;
}

/**
 * Sanitiza un nombre de pestaña para cumplir las restricciones de Excel (sin `: \ / ? * [ ]` y máx. 31 caracteres).
 *
 * @param {string} texto - Nombre propuesto para la hoja.
 * @returns {string} Nombre de hoja válido para ExcelJS.
 */
function nombreHojaSeguro(texto) {
  return String(texto || 'Reporte')
    .replace(/[:\\/?*[\]]/g, '')
    .trim()
    .slice(0, 31);
}

/**
 * Dispara la descarga local del buffer `.xlsx` en el navegador y libera la Object URL tras 1.5 s.
 *
 * @param {ArrayBuffer|Uint8Array} buffer - Contenido binario generado por `wb.xlsx.writeBuffer()`.
 * @param {string} nombreArchivo - Nombre sugerido del archivo con extensión `.xlsx`.
 * @returns {void}
 */
function descargarBlob(buffer, nombreArchivo) {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/* ============================================================================
 * 2. CONSTRUCTORES VISUALES (ENCABEZADO, KPIS Y TABLAS)
 * ========================================================================== */

/**
 * Dibuja el cintillo superior corporativo de 3 filas (marca, título del reporte y metadatos de periodo)
 * combinado a lo ancho de todas las columnas de la hoja.
 *
 * @param {import('exceljs').Worksheet} ws - Hoja de trabajo destino.
 * @param {Object} opciones - Textos y ancho de encabezado.
 * @param {string} opciones.titulo - Título principal del informe.
 * @param {string} opciones.subtitulo - Periodo o vigencia de temporada.
 * @param {string} opciones.metaLinea - Fecha de emisión y responsable.
 * @param {number} opciones.totalCols - Número de columnas a combinar (mínimo 4).
 * @returns {number} Número de la siguiente fila libre disponible (`5`).
 */
function pintarEncabezadoCorporativo(ws, { titulo, subtitulo, metaLinea, totalCols }) {
  const ultCol = letraCol(Math.max(totalCols, 4));

  ws.mergeCells(`A1:${ultCol}1`);
  const c1 = ws.getCell('A1');
  c1.value = `DULCERÍAS CANDY · SIGE CANDY`;
  c1.font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORES.amarillo } };
  c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORES.uvaOscuro } };
  c1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 24;

  ws.mergeCells(`A2:${ultCol}2`);
  const c2 = ws.getCell('A2');
  c2.value = titulo;
  c2.font = { name: 'Calibri', size: 16, bold: true, color: { argb: COLORES.blanco } };
  c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORES.uva } };
  c2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 30;

  ws.mergeCells(`A3:${ultCol}3`);
  const c3 = ws.getCell('A3');
  c3.value = `${subtitulo}${metaLinea ? `  |  ${metaLinea}` : ''}`;
  c3.font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLORES.grisTexto } };
  c3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORES.lilaSuave } };
  c3.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  c3.border = { bottom: { style: 'medium', color: { argb: COLORES.rosa } } };
  ws.getRow(3).height = 22;

  ws.getRow(4).height = 10;
  return 5;
}

/**
 * Pinta una tira horizontal de tarjetas KPI (fila de etiqueta + fila de valor destacado) en la hoja.
 *
 * @param {import('exceljs').Worksheet} ws - Hoja de trabajo destino.
 * @param {number} filaInicio - Fila donde inicia el bloque de KPIs.
 * @param {Array<{ etiqueta: string, valor: number|string, numFmt?: string, color?: string, acento?: string }>} [kpis=[]] - Indicadores a renderizar.
 * @returns {number} Número de la siguiente fila disponible tras dejar un renglón separador.
 */
function pintarBloqueKpis(ws, filaInicio, kpis = []) {
  if (!kpis.length) return filaInicio;

  const filaEtq = ws.getRow(filaInicio);
  const filaVal = ws.getRow(filaInicio + 1);
  filaEtq.height = 18;
  filaVal.height = 26;

  kpis.forEach((k, idx) => {
    const col = idx + 1;
    const cEtq = filaEtq.getCell(col);
    cEtq.value = k.etiqueta;
    cEtq.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: COLORES.grisTexto } };
    cEtq.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORES.lilaSuave } };
    cEtq.alignment = { vertical: 'bottom', horizontal: 'left', indent: 1 };
    cEtq.border = {
      top: { style: 'thin', color: { argb: COLORES.lilaBorde } },
      left: { style: 'thin', color: { argb: COLORES.lilaBorde } },
      right: { style: 'thin', color: { argb: COLORES.lilaBorde } }
    };

    const cVal = filaVal.getCell(col);
    cVal.value = k.valor;
    cVal.font = { name: 'Calibri', size: 13, bold: true, color: { argb: k.color || COLORES.uva } };
    cVal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORES.blanco } };
    cVal.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    if (k.numFmt) cVal.numFmt = k.numFmt;
    cVal.border = {
      bottom: { style: 'medium', color: { argb: k.acento || COLORES.uva } },
      left: { style: 'thin', color: { argb: COLORES.lilaBorde } },
      right: { style: 'thin', color: { argb: COLORES.lilaBorde } }
    };
  });

  ws.getRow(filaInicio + 2).height = 12;
  return filaInicio + 3;
}

/**
 * Renderiza una tabla profesional con zebra striping, formato numérico, alerta visual de ceros,
 * fila opcional de totales con fórmulas `SUM(...)`, autofiltro, ajuste de anchos y congelamiento del encabezado.
 *
 * @param {import('exceljs').Worksheet} ws - Hoja de trabajo destino.
 * @param {Object} opciones - Definición de la tabla.
 * @param {number} opciones.filaHeader - Índice de fila para los encabezados de columna.
 * @param {Array<Object>} opciones.columnas - Descriptores de columna (`header`, `key`, `align`, `numFmt`, `total`, `alertaCero`, `bold`, `minWidth`, `maxWidth`).
 * @param {Array<Object>} opciones.filas - Registros tabulares a pintar.
 * @param {boolean} [opciones.incluirTotales=true] - Si es `true` y alguna columna tiene `total: 'sum'`, agrega fila de totales con fórmula nativa.
 * @returns {number} Índice de la siguiente fila libre tras terminar la tabla.
 */
function pintarTablaProfesional(ws, { filaHeader, columnas, filas, incluirTotales = true }) {
  const rowHead = ws.getRow(filaHeader);
  rowHead.height = 26;

  columnas.forEach((col, i) => {
    const cell = rowHead.getCell(i + 1);
    cell.value = col.header;
    cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: COLORES.blanco } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORES.uva } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: col.align || 'left',
      wrapText: true
    };
    cell.border = {
      top: { style: 'thin', color: { argb: COLORES.uvaOscuro } },
      bottom: { style: 'medium', color: { argb: COLORES.rosa } },
      left: { style: 'thin', color: { argb: 'FF552270' } },
      right: { style: 'thin', color: { argb: 'FF552270' } }
    };
  });

  let filaCursor = filaHeader + 1;

  if (filas.length === 0) {
    const ultCol = letraCol(columnas.length);
    ws.mergeCells(`A${filaCursor}:${ultCol}${filaCursor}`);
    const emptyCell = ws.getCell(`A${filaCursor}`);
    emptyCell.value = 'Sin registros en el periodo o filtros seleccionados.';
    emptyCell.font = { name: 'Calibri', size: 10.5, italic: true, color: { argb: COLORES.grisTexto } };
    emptyCell.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(filaCursor).height = 26;
    filaCursor += 1;
  } else {
    filas.forEach((filaDatos, idx) => {
      const row = ws.getRow(filaCursor);
      row.height = 21;
      const esPar = idx % 2 === 1;

      columnas.forEach((col, i) => {
        const cell = row.getCell(i + 1);
        const val = filaDatos[col.key];
        cell.value = val ?? '';
        cell.font = {
          name: 'Calibri',
          size: 10,
          bold: Boolean(col.bold),
          color: { argb: COLORES.textoOscuro }
        };
        if (esPar) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORES.lilaSuave } };
        }
        cell.alignment = { vertical: 'middle', horizontal: col.align || 'left' };
        if (col.numFmt) cell.numFmt = col.numFmt;
        cell.border = {
          bottom: { style: 'hair', color: { argb: COLORES.lilaBorde } },
          left: { style: 'hair', color: { argb: COLORES.lilaBorde } },
          right: { style: 'hair', color: { argb: COLORES.lilaBorde } }
        };

        // Resalte condicional simple para stock agotado o alertas
        if (col.alertaCero && Number(val) <= 0 && val !== '') {
          cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORES.alertaTexto } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORES.alertaFondo } };
        }
      });

      filaCursor += 1;
    });

    const primeraFilaDatos = filaHeader + 1;
    const ultimaFilaDatos = filaCursor - 1;

    if (incluirTotales && columnas.some(c => c.total === 'sum')) {
      const rowTot = ws.getRow(filaCursor);
      rowTot.height = 24;

      columnas.forEach((col, i) => {
        const cell = rowTot.getCell(i + 1);
        const colLetra = letraCol(i + 1);

        if (i === 0) {
          cell.value = `TOTALES (${filas.length})`;
        } else if (col.total === 'sum') {
          cell.value = { formula: `SUM(${colLetra}${primeraFilaDatos}:${colLetra}${ultimaFilaDatos})` };
        } else {
          cell.value = '';
        }

        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: COLORES.uva } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORES.verdeClaro } };
        cell.alignment = { vertical: 'middle', horizontal: col.align || 'left' };
        if (col.numFmt) cell.numFmt = col.numFmt;
        cell.border = {
          top: { style: 'medium', color: { argb: COLORES.uva } },
          bottom: { style: 'double', color: { argb: COLORES.uva } }
        };
      });
      filaCursor += 1;
    }

    ws.autoFilter = {
      from: { row: filaHeader, column: 1 },
      to: { row: ultimaFilaDatos, column: columnas.length }
    };
  }

  // Ancho automático inteligente
  columnas.forEach((col, i) => {
    let maxLen = String(col.header || '').length + 4;
    filas.slice(0, 120).forEach(f => {
      const len = String(f[col.key] ?? '').length + 3;
      if (len > maxLen) maxLen = len;
    });
    ws.getColumn(i + 1).width = Math.max(col.minWidth || 12, Math.min(col.maxWidth || 42, maxLen));
  });

  ws.views = [{ state: 'frozen', ySplit: filaHeader, showGridLines: true }];
  return filaCursor;
}

/* ============================================================================
 * 3. EXPORTADOR PRINCIPAL DE MÉTRICAS A EXCEL (.XLSX)
 * ========================================================================== */

/**
 * Genera y descarga el libro Excel de métricas de SIGE Candy según el modo seleccionado
 * (`'web'`, `'clientes'`, `'erp'`, `'temporada'` o `'completo'`).
 *
 * @param {Object} opciones - Conjuntos de analítica ya calculados por el tablero de métricas.
 * @param {'web'|'clientes'|'erp'|'temporada'|'completo'} [opciones.modo='completo'] - Alcance de hojas a incluir en el libro.
 * @param {string} [opciones.periodoTexto=''] - Etiqueta legible del rango de fechas filtrado.
 * @param {string} [opciones.responsable='Administrador'] - Nombre del colaborador que genera el archivo.
 * @param {Object|null} [opciones.temporadaActiva=null] - Datos de temporada de `tbl_temporadas` si el análisis es estacional.
 * @param {Object} opciones.metricasWeb - Agregados de tráfico, embudo, productos y búsquedas sin resultado.
 * @param {Object} opciones.analiticaClientes - Indicadores y directorio de compradores web.
 * @param {Array<Object>} [opciones.clientesFiltrados=[]] - Subconjunto filtrado cuando `modo === 'clientes'`.
 * @param {Object} opciones.analiticaErp - Indicadores operativos y productividad del equipo interno en SIGE Candy.
 * @param {Object|null} [opciones.metricasTemporada=null] - Sell-through, participación y avance contra meta de la temporada activa.
 * @returns {Promise<void>} Se resuelve al disparar la descarga del archivo `.xlsx`.
 */
export async function exportarMetricasExcel({
  modo = 'completo', // 'web' | 'clientes' | 'erp' | 'temporada' | 'completo'
  periodoTexto = '',
  responsable = 'Administrador',
  temporadaActiva = null,
  metricasWeb,
  analiticaClientes,
  clientesFiltrados = [],
  analiticaErp,
  metricasTemporada = null
}) {
  const mod = await import('exceljs');
  const ExcelJS = mod.default || mod;

  const wb = new ExcelJS.Workbook();
  wb.creator = `SIGE Candy · ${responsable}`;
  wb.created = new Date();

  const fechaEmision = new Date().toLocaleString('es-MX', {
    timeZone: 'America/Mexico_City',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
  const metaLinea = `Generado el ${fechaEmision} por ${responsable}`;
  const subtituloBase = temporadaActiva
    ? `Temporada: ${temporadaActiva.nombre} (${temporadaActiva.fecha_inicio} a ${temporadaActiva.fecha_fin})`
    : `Periodo: ${periodoTexto || 'Histórico completo'}`;

  const incluirResumen = modo === 'completo' || modo === 'temporada';
  const incluirWeb = modo === 'completo' || modo === 'web';
  const incluirClientes = modo === 'completo' || modo === 'clientes';
  const incluirErp = modo === 'completo' || modo === 'erp';

  /* ───── HOJA 1: RESUMEN EJECUTIVO / TEMPORADA ───── */
  if (incluirResumen) {
    const ws = wb.addWorksheet(nombreHojaSeguro(temporadaActiva ? 'Resumen Temporada' : 'Resumen Ejecutivo'));
    let fila = pintarEncabezadoCorporativo(ws, {
      titulo: temporadaActiva
        ? `REPORTE EJECUTIVO DE TEMPORADA · ${temporadaActiva.nombre.toUpperCase()}`
        : 'REPORTE EJECUTIVO DE MÉTRICAS · SIGE CANDY',
      subtitulo: subtituloBase,
      metaLinea,
      totalCols: 6
    });

    fila = pintarBloqueKpis(ws, fila, [
      { etiqueta: 'VISITAS WEB', valor: metricasWeb.totalVisitas, numFmt: '#,##0', acento: COLORES.uva },
      { etiqueta: 'PEDIDOS WEB', valor: metricasWeb.totalPedidos, numFmt: '#,##0', acento: COLORES.rosa },
      { etiqueta: 'VENTAS TOTALES', valor: metricasWeb.ventasTotales, numFmt: '$#,##0.00', color: COLORES.verde, acento: COLORES.verde },
      { etiqueta: 'CONVERSIÓN WEB', valor: metricasWeb.tasaConversion / 100, numFmt: '0.0%', acento: COLORES.rosa },
      { etiqueta: 'CLIENTES REG.', valor: analiticaClientes.totalRegistrados, numFmt: '#,##0', acento: COLORES.uva },
      { etiqueta: 'MOVIMIENTOS ERP', valor: analiticaErp.totalMovimientos, numFmt: '#,##0', acento: COLORES.uva }
    ]);

    const filasResumen = [
      { seccion: 'Tienda Web', indicador: 'Visitas únicas (sesiones)', valor: metricasWeb.totalVisitas, detalle: `${metricasWeb.pctMovil}% desde celular` },
      { seccion: 'Tienda Web', indicador: 'Sesiones que vieron ficha de producto', valor: metricasWeb.vieronProducto, detalle: 'Interés en catálogo' },
      { seccion: 'Tienda Web', indicador: 'Sesiones que agregaron al carrito / piñata', valor: metricasWeb.agregaronCarrito, detalle: `${metricasWeb.conversionesPinata} piñatas · ${metricasWeb.conversionesAguinaldo} aguinaldos` },
      { seccion: 'Tienda Web', indicador: 'Sesiones que iniciaron checkout', valor: metricasWeb.iniciaronCheckout, detalle: `${metricasWeb.pasaronLoginWall} pasaron por aviso de registro` },
      { seccion: 'Tienda Web', indicador: 'Pedidos concretados', valor: metricasWeb.totalPedidos, detalle: `Ventas: $${Number(metricasWeb.ventasTotales || 0).toFixed(2)} MXN` },
      { seccion: 'Tienda Web', indicador: 'Demanda insatisfecha (agotados + búsquedas sin hallar)', valor: metricasWeb.vistasAgotadosTotal + metricasWeb.totalBusquedasSinRes, detalle: `${metricasWeb.vistasAgotadosTotal} vistas a agotados · ${metricasWeb.totalBusquedasSinRes} búsquedas fallidas` },
      { seccion: 'Tienda Web', indicador: 'Clics en Cotizar por WhatsApp', valor: metricasWeb.clicsWhatsapp, detalle: 'Prospectos mayoreo y consultas' },
      { seccion: 'Clientes', indicador: 'Cuentas registradas totales', valor: analiticaClientes.totalRegistrados, detalle: `+${analiticaClientes.nuevosEnPeriodo} en este rango` },
      { seccion: 'Clientes', indicador: 'Clientes con al menos 1 compra', valor: analiticaClientes.totalCompradores, detalle: `${analiticaClientes.tasaCompradores}% de activación` },
      { seccion: 'Clientes', indicador: 'Clientes con permiso WhatsApp promos', valor: analiticaClientes.conPromosWa, detalle: 'Base autorizada para campañas' },
      { seccion: 'Operación ERP', indicador: 'Tasa de pedidos entregados', valor: `${analiticaErp.tasaEntrega}%`, detalle: `${analiticaErp.entregados} de ${analiticaErp.pedidosPeriodo} pedidos` },
      { seccion: 'Operación ERP', indicador: 'Colaboradores activos en el periodo', valor: analiticaErp.colaboradoresConActividad, detalle: `${analiticaErp.totalMovimientos} movimientos registrados` }
    ];

    if (temporadaActiva && metricasTemporada) {
      filasResumen.unshift(
        {
          seccion: 'Temporada',
          indicador: `Ventas exclusivas de productos "${temporadaActiva.nombre}"`,
          valor: metricasTemporada.ventasProductosTemporada,
          detalle: `${metricasTemporada.pctParticipacion}% del total vendido en el evento (${metricasTemporada.piezasVendidasTemporada} pzas)`
        },
        {
          seccion: 'Temporada',
          indicador: 'Avance contra meta de ventas',
          valor: temporadaActiva.meta_ventas > 0 ? `${metricasTemporada.avanceMetaPct}%` : 'Sin meta fijada',
          detalle: temporadaActiva.meta_ventas > 0 ? `Meta: $${Number(temporadaActiva.meta_ventas).toFixed(2)} MXN` : 'Configura una meta en Temporadas'
        },
        {
          seccion: 'Temporada',
          indicador: 'Inventario remanente de temporada (Sell-through)',
          valor: `${metricasTemporada.stockRemanente} pzas`,
          detalle: `${metricasTemporada.totalSkusTemporada} SKUs etiquetados · ${metricasTemporada.skusAgotadosTemporada} agotados`
        },
        {
          seccion: 'Temporada',
          indicador: metricasTemporada.esPrimeraEdicion ? 'Referencia (1.ª Edición vs periodo previo)' : `Comparativa vs ${metricasTemporada.edicionAnteriorNombre}`,
          valor: metricasTemporada.variacionVentasTexto,
          detalle: metricasTemporada.detalleComparativa
        }
      );
    }

    pintarTablaProfesional(ws, {
      filaHeader: fila,
      incluirTotales: false,
      columnas: [
        { header: 'Área', key: 'seccion', minWidth: 16, bold: true },
        { header: 'Indicador Clave', key: 'indicador', minWidth: 38 },
        { header: 'Valor', key: 'valor', align: 'right', minWidth: 16, bold: true },
        { header: 'Observación / Contexto', key: 'detalle', minWidth: 42 }
      ],
      filas: filasResumen
    });
  }

  /* ───── HOJA 2: TIENDA WEB Y PRODUCTOS ───── */
  if (incluirWeb) {
    const ws = wb.addWorksheet(nombreHojaSeguro('Tienda Web y Productos'));
    let fila = pintarEncabezadoCorporativo(ws, {
      titulo: 'DESEMPEÑO DE PRODUCTOS EN TIENDA WEB',
      subtitulo: subtituloBase,
      metaLinea,
      totalCols: 10
    });

    fila = pintarBloqueKpis(ws, fila, [
      { etiqueta: 'VISITAS ÚNICAS', valor: metricasWeb.totalVisitas, numFmt: '#,##0' },
      { etiqueta: 'CONVERSIÓN', valor: metricasWeb.tasaConversion / 100, numFmt: '0.0%', acento: COLORES.verde },
      { etiqueta: 'PEDIDOS', valor: metricasWeb.totalPedidos, numFmt: '#,##0' },
      { etiqueta: 'INGRESOS WEB', valor: metricasWeb.ventasTotales, numFmt: '$#,##0.00', color: COLORES.verde, acento: COLORES.verde },
      { etiqueta: 'CLICS WHATSAPP', valor: metricasWeb.clicsWhatsapp, numFmt: '#,##0', acento: COLORES.rosa }
    ]);

    const filasProd = metricasWeb.listaProductos
      .filter(p => p.vistas > 0 || p.piezasVendidas > 0 || p.alCarrito > 0 || p.clicsWa > 0)
      .sort((a, b) => b.ingresos - a.ingresos || b.vistas - a.vistas)
      .map(p => ({
        codigo: p.codigo,
        nombre: p.nombre,
        categoria: p.categoria,
        marca: p.marca || 'Sin marca',
        precio: p.precio,
        stock: p.stock ?? '',
        vistas: p.vistas,
        alCarrito: p.alCarrito,
        piezasVendidas: p.piezasVendidas,
        ingresos: Number(p.ingresos.toFixed(2)),
        conv: p.vistas > 0 ? p.pedidosCount / p.vistas : 0,
        clicsWa: p.clicsWa
      }));

    pintarTablaProfesional(ws, {
      filaHeader: fila,
      columnas: [
        { header: 'Código', key: 'codigo', minWidth: 14 },
        { header: 'Producto', key: 'nombre', minWidth: 30, bold: true },
        { header: 'Categoría', key: 'categoria', minWidth: 16 },
        { header: 'Marca', key: 'marca', minWidth: 15 },
        { header: 'Precio Unit.', key: 'precio', align: 'right', numFmt: '$#,##0.00', minWidth: 13 },
        { header: 'Stock Web', key: 'stock', align: 'right', numFmt: '#,##0', minWidth: 12, alertaCero: true },
        { header: 'Vistas Ficha', key: 'vistas', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 13 },
        { header: 'Al Carrito', key: 'alCarrito', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 12 },
        { header: 'Pzas Vendidas', key: 'piezasVendidas', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 14, bold: true },
        { header: 'Ingresos MXN', key: 'ingresos', align: 'right', numFmt: '$#,##0.00', total: 'sum', minWidth: 15, bold: true },
        { header: 'Conversión', key: 'conv', align: 'right', numFmt: '0.0%', minWidth: 12 },
        { header: 'Cotiz. WA', key: 'clicsWa', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 11 }
      ],
      filas: filasProd
    });

    // Hoja auxiliar de Búsquedas sin Resultado
    if (metricasWeb.busquedasSinResLista.length > 0) {
      const wsBusq = wb.addWorksheet(nombreHojaSeguro('Demanda Faltante'));
      const fBusq = pintarEncabezadoCorporativo(wsBusq, {
        titulo: 'BÚSQUEDAS SIN RESULTADO (OPORTUNIDADES DE SURTIDO)',
        subtitulo: subtituloBase,
        metaLinea,
        totalCols: 4
      });

      pintarTablaProfesional(wsBusq, {
        filaHeader: fBusq,
        columnas: [
          { header: 'Término Buscado por el Cliente', key: 'termino', minWidth: 34, bold: true },
          { header: 'Veces Buscado', key: 'veces', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 16 },
          { header: 'Última Búsqueda', key: 'ultima', minWidth: 22 }
        ],
        filas: metricasWeb.busquedasSinResLista.map(b => ({
          termino: b.termino,
          veces: b.veces,
          ultima: new Date(b.ultima).toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })
        }))
      });
    }
  }

  /* ───── HOJA 3: CLIENTES Y COMPRAS ───── */
  if (incluirClientes) {
    const ws = wb.addWorksheet(nombreHojaSeguro('Clientes y Compras'));
    let fila = pintarEncabezadoCorporativo(ws, {
      titulo: 'DIRECTORIO Y SEGMENTACIÓN DE CLIENTES REGISTRADOS',
      subtitulo: subtituloBase,
      metaLinea,
      totalCols: 10
    });

    fila = pintarBloqueKpis(ws, fila, [
      { etiqueta: 'TOTAL REGISTRADOS', valor: analiticaClientes.totalRegistrados, numFmt: '#,##0' },
      { etiqueta: 'CON COMPRAS', valor: analiticaClientes.totalCompradores, numFmt: '#,##0', acento: COLORES.verde },
      { etiqueta: 'GASTO PROMEDIO', valor: analiticaClientes.ticketMedioCliente, numFmt: '$#,##0.00', color: COLORES.verde, acento: COLORES.verde },
      { etiqueta: 'OPT-IN WHATSAPP', valor: analiticaClientes.conPromosWa, numFmt: '#,##0', acento: COLORES.rosa }
    ]);

    const listaCli = modo === 'clientes' ? clientesFiltrados : analiticaClientes.lista;
    pintarTablaProfesional(ws, {
      filaHeader: fila,
      columnas: [
        { header: 'Nombre del Cliente', key: 'nombre', minWidth: 26, bold: true },
        { header: 'Correo Electrónico', key: 'correo', minWidth: 26 },
        { header: 'Teléfono / WhatsApp', key: 'telefono', minWidth: 16 },
        { header: 'Segmento', key: 'segmento', minWidth: 16 },
        { header: 'Sucursal Preferida', key: 'sucursal', minWidth: 22 },
        { header: 'Fecha Registro', key: 'registro', minWidth: 15 },
        { header: 'Pedidos', key: 'pedidos', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 11 },
        { header: 'Pzas Compradas', key: 'piezas', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 15, bold: true },
        { header: 'Gasto Acumulado', key: 'gasto', align: 'right', numFmt: '$#,##0.00', total: 'sum', minWidth: 16, bold: true },
        { header: 'Promos WA', key: 'wa', align: 'center', minWidth: 13 }
      ],
      filas: listaCli.map(c => ({
        nombre: c.nombre,
        correo: c.correo,
        telefono: c.telefono || 'Sin teléfono',
        segmento: c.segmentoLabel || (c.pedidos >= 2 ? 'Recurrente' : c.pedidos === 1 ? 'Comprador' : 'Prospecto'),
        sucursal: c.sucursal,
        registro: c.fecha_registro ? new Date(c.fecha_registro).toLocaleDateString('es-MX') : '—',
        pedidos: c.pedidos,
        piezas: c.piezas,
        gasto: Number(c.gasto || 0),
        wa: c.acepta_promos_wa ? 'Autorizado' : 'No'
      }))
    });
  }

  /* ───── HOJA 4: OPERACIÓN Y EQUIPO ERP ───── */
  if (incluirErp) {
    const ws = wb.addWorksheet(nombreHojaSeguro('Rendimiento Equipo ERP'));
    let fila = pintarEncabezadoCorporativo(ws, {
      titulo: 'RENDIMIENTO OPERATIVO Y PRODUCTIVIDAD EN SIGE CANDY',
      subtitulo: subtituloBase,
      metaLinea,
      totalCols: 9
    });

    fila = pintarBloqueKpis(ws, fila, [
      { etiqueta: 'MOVIMIENTOS SIGE', valor: analiticaErp.totalMovimientos, numFmt: '#,##0' },
      { etiqueta: 'TASA DE ENTREGA', valor: analiticaErp.tasaEntrega / 100, numFmt: '0.0%', acento: COLORES.verde },
      { etiqueta: 'SURTIDO MISMO DÍA', valor: analiticaErp.mismoDia, numFmt: '#,##0', acento: COLORES.rosa },
      { etiqueta: 'ALERTAS ACCESO', valor: analiticaErp.intentosFallidos, numFmt: '#,##0', color: analiticaErp.intentosFallidos > 0 ? COLORES.alertaTexto : COLORES.uva }
    ]);

    pintarTablaProfesional(ws, {
      filaHeader: fila,
      columnas: [
        { header: 'Colaborador', key: 'nombre', minWidth: 26, bold: true },
        { header: 'Correo', key: 'correo', minWidth: 26 },
        { header: 'Rol', key: 'rol', minWidth: 18 },
        { header: 'Estado', key: 'estado', align: 'center', minWidth: 12 },
        { header: 'Inicios Sesión', key: 'inicios', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 14 },
        { header: 'Días Activos', key: 'dias', align: 'right', numFmt: '#,##0', minWidth: 13 },
        { header: 'Gestión Catálogo', key: 'catalogo', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 16 },
        { header: 'Operación / Almacén', key: 'operacion', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 18 },
        { header: 'Total Acciones', key: 'total', align: 'right', numFmt: '#,##0', total: 'sum', minWidth: 15, bold: true }
      ],
      filas: analiticaErp.equipoLista.map(c => ({
        nombre: c.nombre,
        correo: c.correo || 'Cuenta operativa',
        rol: c.rolEtiqueta || c.rol,
        estado: c.activo ? 'Activo' : 'Inactivo',
        inicios: c.inicios,
        dias: c.diasActivosCount,
        catalogo: c.cambiosCatalogo,
        operacion: c.cambiosOperacion,
        total: c.totalAcciones
      }))
    });
  }

  const buffer = await wb.xlsx.writeBuffer();
  const fechaArchivo = new Date().toISOString().slice(0, 10);
  const etiquetaArchivo = temporadaActiva
    ? `SIGE_Temporada_${temporadaActiva.clave}_${temporadaActiva.anio}_${fechaArchivo}.xlsx`
    : `SIGE_Metricas_${modo}_${fechaArchivo}.xlsx`;

  descargarBlob(buffer, etiquetaArchivo);
}