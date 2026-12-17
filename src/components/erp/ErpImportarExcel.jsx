'use client';

/**
 * @module src/components/erp/ErpImportarExcel
 * @description Asistente de importación masiva de productos desde archivos Excel/CSV (`.xlsx`, `.xls`, `.csv`)
 * para el módulo Catálogo y Precios (`catalogo-admin`) de SIGE Candy.
 *
 * Flujo interno en dos etapas:
 * 1. Generación de plantilla oficial con SheetJS (`xlsx`) que incluye ejemplos y el catálogo vigente
 *    de categorías en una hoja de guía (`Guia_y_Categorias`).
 * 2. Lectura, normalización de columnas y prevalidación en memoria contra el catálogo real de Supabase
 *    (clasificando cada fila en `nuevo`, `existente` o `error`), seguido de la inserción por lotes de 100.
 *
 * Tablas de Supabase que consume/modifica:
 * - `tbl_productos`: consulta códigos y combinaciones nombre+presentación para evitar duplicados, e inserta
 *   nuevos productos mediante `upsert(..., { onConflict: 'codigo_barras', ignoreDuplicates: true })`.
 * - `tbl_producto_imagenes`: si el Excel incluye columnas opcionales de URLs (`Imagen_1`, `Imagen_2`, `Imagen_3`),
 *   registra la galería ordenada por vista (`frente`, `lado`, `atras`) vinculada a cada producto nuevo.
 * - `tbl_bitacora_auditoria`: registra el evento `IMPORTACION_EXCEL` con conteos y autor.
 *
 * Reglas de negocio aplicadas:
 * - Protección de catálogo existente: nunca sobrescribe productos ya registrados (ni activos ni dados de baja).
 * - PEPS (`RN_01_01` / `RN_S06`): todo producto importado inicia con `stock_web: 0` para ingresar lotes con caducidad en Almacén PEPS.
 * - Catálogo transaccional (`RN_02_01` / `RN_S03` / `RN_S05`): asigna `tope_maximo_compra: 20`, calcula automáticamente
 *   el 5% de descuento por mayoreo (`precio_mayoreo_5_mas = precio * 0.95`) y distingue modalidad `Web` vs. `Cotizar`.
 */

import { useState, useRef } from 'react';
import * as XLSX from 'xlsx';
import ErpIcon from '@/components/erp/ErpIcon';
import { normalizarClaveCompacta } from '@/lib/erp/imagenesProducto';

/** Etiqueta mostrada en la vista previa cuando el producto se guarda sin marca (`marca: null`). */
const SIN_MARCA_DISPLAY = 'Sin marca / Genérico';

/**
 * Definición de las 9 columnas obligatorias de la plantilla oficial de importación.
 * @type {Array<{ nombre: string, detalle: string }>}
 */
const COLUMNAS_REQUERIDAS = [
  { nombre: 'Codigo', detalle: 'Código único o de barras (si ya existe, se omite sin sobrescribir).' },
  { nombre: 'Nombre', detalle: 'Nombre comercial del producto.' },
  { nombre: 'Categoria', detalle: 'Nombre exacto de la categoría (ej. Gomitas, Chocolates).' },
  { nombre: 'Marca', detalle: 'Ej. Ricolino, Vero, Dulcerías Candy o "Sin marca".' },
  { nombre: 'Presentacion', detalle: 'Ej. Bolsa 1 kg, Caja 30 piezas.' },
  { nombre: 'Precio', detalle: 'Precio unitario base en MXN (mayoreo 5+ es automático).' },
  { nombre: 'Piezas_por_paquete', detalle: 'Entero para Aguinaldos (escribe 0 si no aplica).' },
  { nombre: 'Descripcion', detalle: 'Reseña breve visible en la ficha del producto.' },
  { nombre: 'Modalidad', detalle: '"Web" (compra en línea) o "Cotizar" (WhatsApp).' }
];

/**
 * Columnas opcionales para vinculación de fotografías desde Excel o Subida Masiva de Carpeta.
 * Por qué: son opcionales para conservar 100% de compatibilidad con plantillas previas de 9 columnas.
 * @type {Array<{ nombre: string, detalle: string }>}
 */
const COLUMNAS_OPCIONALES = [
  { nombre: 'Prefijo_Foto', detalle: '(Opcional) Prefijo exacto de archivo en tu carpeta (ej. bianchi30pzas) para emparejamiento exacto en Subida Masiva.' },
  { nombre: 'Imagen_1', detalle: '(Opcional) URL pública de la foto principal (Frente).' },
  { nombre: 'Imagen_2', detalle: '(Opcional) URL pública de la segunda vista (Lado).' },
  { nombre: 'Imagen_3', detalle: '(Opcional) URL pública de la tercera vista (Atrás).' }
];

/** Etiquetas de vista asignadas por posición cuando se importan URLs directas en el Excel. */
const VISTAS_POR_INDICE = ['frente', 'lado', 'atras', 'detalle'];

/**
 * Valida y limpia una posible URL de imagen escrita en una celda del Excel.
 *
 * @param {*} valor - Contenido crudo de celda (`Imagen_1`, `Imagen_2`, etc.).
 * @returns {string|null} URL válida (`http(s)://...` o `/...`) o `null` si está vacía o no es una URL.
 */
function parsearUrlImagen(valor) {
  const txt = String(valor ?? '').trim();
  if (!txt) return null;
  if (/^https?:\/\/\S+/i.test(txt) || txt.startsWith('/')) return txt;
  return null;
}

/**
 * Normaliza texto eliminando diacríticos/acentos, pasando a minúsculas y recortando espacios.
 * Por qué: permite empatar encabezados de Excel, categorías y textos de modalidad aunque
 * el archivo tenga variaciones de acentuación o mayúsculas.
 *
 * @param {*} t - Valor crudo proveniente de una celda o catálogo.
 * @returns {string} Cadena normalizada sin acentos y en minúsculas.
 */
function limpiarTexto(t) {
  return String(t ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Parsea un valor monetario o numérico limpiando símbolos `$`, comas y espacios.
 *
 * @param {*} valor - Contenido crudo de celda (número o cadena formateada como `"$1,250.50"`).
 * @returns {number} Número finito válido o `NaN` si la celda está vacía o no es numérica.
 */
function parsearNumeroEstricto(valor) {
  if (valor === null || valor === undefined || String(valor).trim() === '') return NaN;
  const limpio = String(valor).replace(/[$,\s]/g, '');
  const n = Number(limpio);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Interpreta la columna `Modalidad` y determina si el producto será transaccional en tienda web.
 *
 * @param {*} valor - Valor textual de la celda (ej. `"Web"`, `"Cotizar"`, `"WhatsApp"`, `"Sí"`).
 * @returns {boolean|null} `true` para compra en línea, `false` para solo cotización por WhatsApp, o `null` si no es reconocido.
 */
function parsearModalidad(valor) {
  const v = limpiarTexto(valor);
  if (!v) return null;
  if (['web', 'checkout', 'en linea', 'tienda', 'si', 's', 'true', '1'].includes(v)) return true;
  if (['cotizar', 'whatsapp', 'mayoreo', 'bulto', 'no', 'n', 'false', '0'].includes(v)) return false;
  return null;
}

/**
 * Evalúa si el texto capturado en `Marca` representa un producto genérico o sin marca.
 *
 * @param {string} texto - Valor capturado en la columna `Marca`.
 * @returns {boolean} `true` si debe persistirse como `null` en `tbl_productos.marca`.
 */
function esSinMarca(texto) {
  const v = limpiarTexto(texto);
  return ['sin marca', 'generico', 'sin marca / generico', 'ninguna', 'n/a'].includes(v);
}

/**
 * Panel completo de importación masiva de productos desde Excel con plantilla descargable,
 * previsualización filtrable y carga por lotes con barra de progreso.
 *
 * @param {object} props - Propiedades recibidas desde `catalogo-admin/page.jsx`.
 * @param {object} props.supabase - Instancia cliente de Supabase para consultas e inserciones.
 * @param {Array<{ id_categoria: number|string, nombre_categoria: string, slug?: string }>} [props.categorias=[]] - Catálogo oficial de categorías activas.
 * @param {Array<object>} [props.productosExistentes=[]] - Lista de respaldo de productos ya cargados en memoria por la vista padre.
 * @param {{ id_usuario?: string, nombre?: string, correo?: string, rol?: string }} [props.usuarioActual] - Datos del colaborador autenticado en SIGE Candy para auditoría.
 * @param {() => void} [props.onImportSuccess] - Callback ejecutado al concluir exitosamente la importación (recarga el catálogo padre).
 * @param {(mensaje: string, tipo?: 'exito'|'error') => void} [props.onNotificar] - Función de notificación toast del módulo padre.
 * @param {(mapaPrefijos: Map<string, string>) => void} [props.onPrefijosDetectados] - Callback opcional que comparte al módulo padre el mapa `prefijoNormalizado -> codigo_barras` leído de la columna `Prefijo_Foto`.
 * @param {() => void} [props.onCerrar] - Callback para cerrar el panel de importación.
 * @returns {JSX.Element} Tarjeta interactiva con pasos guiados, filtros de validación y tabla de vista previa.
 */
export default function ErpImportarExcel({
  supabase,
  categorias = [],
  productosExistentes = [],
  usuarioActual,
  onImportSuccess,
  onNotificar,
  onPrefijosDetectados,
  onCerrar
}) {
  const inputRef = useRef(null);
  const [arrastrando, setArrastrando] = useState(false);
  const [mostrarGuia, setMostrarGuia] = useState(false);
  const [validandoArchivo, setValidandoArchivo] = useState(false);
  const [nombreArchivo, setNombreArchivo] = useState('');
  const [filasAnalizadas, setFilasAnalizadas] = useState([]);
  const [destinoVisibilidad, setDestinoVisibilidad] = useState('borrador'); // 'borrador' | 'web'
  const [importando, setImportando] = useState(false);
  const [progreso, setProgreso] = useState(0);
  const [filtroVista, setFiltroVista] = useState('todos');

  /**
   * Construye y descarga el archivo `Plantilla_SIGE_Candy.xlsx` en el navegador.
   * Incluye una hoja `Productos` con 3 filas de ejemplo adaptadas a las categorías reales
   * y una hoja `Guia_y_Categorias` con las reglas de llenado y slugs vigentes.
   *
   * @returns {void}
   */
  function descargarPlantilla() {
    const primeraCat = categorias[0]?.nombre_categoria || 'Gomitas';
    const segundaCat = categorias[1]?.nombre_categoria || primeraCat;

    const encabezados = [
      ...COLUMNAS_REQUERIDAS.map(c => c.nombre),
      ...COLUMNAS_OPCIONALES.map(c => c.nombre)
    ];

    const ejemplos = [
      [
        '750100000001',
        'Paleta de Caramelo Surtida',
        primeraCat,
        'Dulcerías Candy',
        'Bolsa 50 piezas',
        65.0,
        50,
        'Paletas de caramelo macizo sabores frutales ideales para piñata o aguinaldo.',
        'Web',
        'paletacaramelo50pzas',
        '',
        '',
        ''
      ],
      [
        '750100000002',
        'Gomitas de Ositos Frutales',
        segundaCat,
        'Ricolino',
        'Bolsa 1 kg',
        88.0,
        200,
        'Gomitas suaves en cinco sabores clásicos.',
        'Web',
        'gomitasositos1kg',
        '',
        '',
        ''
      ],
      [
        '750100000003',
        'Piñata Estrella Mediana',
        categorias.find(c => limpiarTexto(c.nombre_categoria).includes('fiesta'))?.nombre_categoria || primeraCat,
        'Sin marca',
        '1 pieza',
        180.0,
        0,
        'Piñata artesanal resistente lista para rellenar.',
        'Cotizar',
        '',
        '',
        '',
        ''
      ]
    ];

    const hojaProductos = XLSX.utils.aoa_to_sheet([encabezados, ...ejemplos]);
    hojaProductos['!cols'] = [
      { wch: 18 }, { wch: 30 }, { wch: 18 }, { wch: 18 }, { wch: 18 },
      { wch: 12 }, { wch: 20 }, { wch: 46 }, { wch: 14 },
      { wch: 24 }, { wch: 30 }, { wch: 30 }, { wch: 30 }
    ];

    const hojaGuia = XLSX.utils.aoa_to_sheet([
      ['GUÍA DE LLENADO — SIGE CANDY (9 COLUMNAS OBLIGATORIAS + 4 OPCIONALES DE FOTOS)'],
      [],
      ['Columna', 'Qué escribir'],
      ...COLUMNAS_REQUERIDAS.map(c => [c.nombre, c.detalle]),
      [],
      ['COLUMNAS OPCIONALES DE FOTOGRAFÍAS (puedes dejarlas vacías):'],
      ...COLUMNAS_OPCIONALES.map(c => [c.nombre, c.detalle]),
      [],
      ['NOTAS IMPORTANTES:'],
      ['• Protección de catálogo', 'Si un código o producto (mismo nombre y presentación) ya está registrado en SIGE Candy, se omite automáticamente y NO se sobrescribe.'],
      ['• Fotos en carpeta', 'Si tienes fotos locales (ej. bianchi30pzas_frente.png), importa primero este Excel y luego usa el botón "Subida Masiva de Fotos" en SIGE Candy.'],
      ['• Stock', 'Los productos nuevos inician en 0 para cargarse con lote y caducidad en Almacén PEPS.'],
      ['• Tope de compra', 'Se asigna automáticamente en 20 piezas por pedido (editable después en SIGE Candy).'],
      ['• Visibilidad', 'Se elige en pantalla antes de confirmar la importación (Borrador Solo SIGE o Publicado en Tienda).'],
      [],
      ['CATEGORÍAS VÁLIDAS EN TU BASE DE DATOS:'],
      ...categorias.map(c => [c.nombre_categoria, c.slug ? `slug: ${c.slug}` : ''])
    ]);
    hojaGuia['!cols'] = [{ wch: 24 }, { wch: 84 }];

    const libro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(libro, hojaProductos, 'Productos');
    XLSX.utils.book_append_sheet(libro, hojaGuia, 'Guia_y_Categorias');
    XLSX.writeFile(libro, 'Plantilla_SIGE_Candy.xlsx');

    if (onNotificar) onNotificar('Plantilla Excel descargada correctamente');
  }

  /**
   * Lee el archivo seleccionado con SheetJS, consulta en paralelo el catálogo real de `tbl_productos`
   * y valida cada fila contra reglas de obligatoriedad, tipos, duplicados internos y registros ya en BD.
   *
   * @param {File} archivo - Archivo `.xlsx`, `.xls` o `.csv` cargado por el usuario.
   * @returns {Promise<void>}
   */
  async function procesarArchivo(archivo) {
    if (!archivo) return;
    setNombreArchivo(archivo.name);
    setFiltroVista('todos');
    setValidandoArchivo(true);

    try {
      // Por qué: se consulta `tbl_productos` en fresco (incluyendo inactivos) en paralelo a la lectura
      // del archivo para detectar duplicados creados por otros colaboradores o productos dados de baja.
      const [buffer, resDB] = await Promise.all([
        archivo.arrayBuffer(),
        supabase.from('tbl_productos').select('codigo_barras, nombre_dulce, presentacion, activo')
      ]);

      const workbook = XLSX.read(buffer, { type: 'array' });
      const nombreHoja = workbook.SheetNames[0];
      const hoja = workbook.Sheets[nombreHoja];
      const filasRaw = XLSX.utils.sheet_to_json(hoja, { defval: '' });

      if (!filasRaw.length) {
        setFilasAnalizadas([]);
        if (onNotificar) onNotificar('El archivo Excel no contiene filas de datos', 'error');
        return;
      }

      const listaBase = resDB?.data && resDB.data.length > 0 ? resDB.data : productosExistentes;

      // Índices O(1) para resolver categorías por nombre/slug y detectar productos existentes
      // tanto por `codigo_barras` como por la combinación `nombre_dulce|presentacion`.
      const mapaCats = new Map();
      categorias.forEach(c => {
        mapaCats.set(limpiarTexto(c.nombre_categoria), c);
        if (c.slug) mapaCats.set(limpiarTexto(c.slug), c);
      });

      const mapaCodigosDB = new Map();
      const mapaNombrePresDB = new Map();
      listaBase.forEach(p => {
        if (p.codigo_barras) {
          mapaCodigosDB.set(String(p.codigo_barras).trim().toLowerCase(), p);
        }
        if (p.nombre_dulce) {
          const llaveNP = `${limpiarTexto(p.nombre_dulce)}|${limpiarTexto(p.presentacion)}`;
          mapaNombrePresDB.set(llaveNP, p);
        }
      });

      const codigosVistosEnExcel = new Set();

      const analizadas = filasRaw.map((raw, idx) => {
        // Normaliza los encabezados del Excel (sin acentos, minúsculas, guion bajo)
        // para aceptar alias razonables (ej. `SKU`, `Precio unitario`, `Piezas`).
        const norm = {};
        Object.entries(raw).forEach(([k, v]) => {
          const clave = limpiarTexto(k).replace(/\s+/g, '_');
          norm[clave] = v;
        });

        const codigo = String(norm.codigo ?? norm.codigo_barras ?? norm.sku ?? '').trim();
        const nombre = String(norm.nombre ?? norm.nombre_dulce ?? norm.producto ?? '').trim();
        const catTexto = String(norm.categoria ?? norm.linea ?? '').trim();
        const marcaRaw = String(norm.marca ?? '').trim();
        const presentacion = String(norm.presentacion ?? norm.unidad ?? '').trim();
        const precio = parsearNumeroEstricto(norm.precio ?? norm.precio_unitario);
        const piezasRaw = parsearNumeroEstricto(norm.piezas_por_paquete ?? norm.piezas);
        const descripcion = String(norm.descripcion ?? '').trim();
        const modalidadRaw = norm.modalidad ?? norm.venta_en_linea ?? norm.es_transaccional;
        const esTransaccional = parsearModalidad(modalidadRaw);

        // Columnas opcionales de fotografía (retrocompatibles con Excels de 9 columnas)
        const prefijoFoto = String(norm.prefijo_foto ?? norm.prefijo_imagen ?? norm.foto_prefijo ?? '').trim();
        const imagenesUrls = [
          parsearUrlImagen(norm.imagen_1 ?? norm.imagen_url ?? norm.foto_1),
          parsearUrlImagen(norm.imagen_2 ?? norm.foto_2),
          parsearUrlImagen(norm.imagen_3 ?? norm.foto_3)
        ].filter(Boolean);

        const errores = [];
        if (!codigo) errores.push('Falta Codigo');
        if (!nombre) errores.push('Falta Nombre');

        const catObj = mapaCats.get(limpiarTexto(catTexto));
        if (!catTexto) errores.push('Falta Categoria');
        else if (!catObj) errores.push(`Categoría "${catTexto}" no válida`);

        if (!marcaRaw) errores.push('Falta Marca (usa "Sin marca" si no aplica)');
        if (!presentacion) errores.push('Falta Presentacion');
        if (!Number.isFinite(precio) || precio < 0) errores.push('Precio inválido');
        if (!Number.isFinite(piezasRaw) || piezasRaw < 0 || !Number.isInteger(piezasRaw)) {
          errores.push('Piezas_por_paquete debe ser entero (0 o mayor)');
        }
        if (!descripcion) errores.push('Falta Descripcion');
        if (esTransaccional === null) errores.push('Modalidad inválida (usa "Web" o "Cotizar")');

        const codigoKey = codigo.toLowerCase();
        if (codigo && codigosVistosEnExcel.has(codigoKey)) {
          errores.push('Código repetido en este Excel');
        }
        if (codigo) codigosVistosEnExcel.add(codigoKey);

        // Validar si ya existe en la base de datos (sin sobrescribir)
        const existePorCodigo = codigo ? mapaCodigosDB.get(codigoKey) : null;
        const llaveNP = nombre ? `${limpiarTexto(nombre)}|${limpiarTexto(presentacion)}` : '';
        const existePorNombrePres = !existePorCodigo && llaveNP ? mapaNombrePresDB.get(llaveNP) : null;
        const existente = existePorCodigo || existePorNombrePres;

        let motivoExistente = '';
        if (existePorCodigo) {
          motivoExistente = existePorCodigo.activo === false
            ? 'Código ya existe (en Dados de Baja)'
            : 'Código ya registrado';
        } else if (existePorNombrePres) {
          motivoExistente = `Ya registrado (código ${existePorNombrePres.codigo_barras})`;
        }

        const estado = existente ? 'existente' : errores.length > 0 ? 'error' : 'nuevo';
        const marcaDB = !marcaRaw || esSinMarca(marcaRaw) ? null : marcaRaw;

        return {
          filaExcel: idx + 2,
          estado,
          errores,
          motivoExistente,
          datos: {
            codigo_barras: codigo,
            nombre_dulce: nombre,
            id_categoria: catObj?.id_categoria || null,
            nombre_categoria: catObj?.nombre_categoria || catTexto || '—',
            marca: marcaDB,
            presentacion,
            precio_unitario: Number.isFinite(precio) ? Number(precio.toFixed(2)) : 0,
            precio_mayoreo_5_mas: Number.isFinite(precio) ? Number((precio * 0.95).toFixed(2)) : 0,
            piezas_por_paquete: Number.isFinite(piezasRaw) ? Math.max(0, Math.round(piezasRaw)) : 0,
            descripcion,
            es_transaccional: esTransaccional ?? true,
            prefijo_foto: prefijoFoto,
            imagenes_urls: imagenesUrls
          }
        };
      });

      // Si el Excel incluye `Prefijo_Foto`, compartimos el mapa exacto con `catalogo-admin`
      // para que la herramienta "Subida Masiva de Fotos" empareje al 100% esos prefijos.
      if (onPrefijosDetectados) {
        const mapaPrefijos = new Map();
        analizadas.forEach(fila => {
          const pref = fila.datos?.prefijo_foto;
          const sku = fila.datos?.codigo_barras;
          if (pref && sku) {
            const clave = normalizarClaveCompacta(pref);
            if (clave) mapaPrefijos.set(clave, sku);
          }
        });
        if (mapaPrefijos.size > 0) {
          onPrefijosDetectados(mapaPrefijos);
        }
      }

      setFilasAnalizadas(analizadas);
    } catch (err) {
      if (onNotificar) onNotificar('No se pudo leer el archivo Excel: ' + err.message, 'error');
    } finally {
      setValidandoArchivo(false);
    }
  }

  const filasNuevas = filasAnalizadas.filter(f => f.estado === 'nuevo');
  const filasExistentes = filasAnalizadas.filter(f => f.estado === 'existente');
  const filasError = filasAnalizadas.filter(f => f.estado === 'error');

  const filasMostradas = filasAnalizadas.filter(f => {
    if (filtroVista === 'todos') return true;
    return f.estado === filtroVista;
  });

  /**
   * Persiste en Supabase únicamente las filas válidas marcadas como `nuevo`, en lotes de 100 registros,
   * actualizando la barra de progreso y dejando registro en `tbl_bitacora_auditoria`.
   *
   * @returns {Promise<void>}
   */
  async function ejecutarImportacion() {
    if (filasNuevas.length === 0) {
      if (onNotificar) onNotificar('No hay productos nuevos para registrar', 'error');
      return;
    }

    setImportando(true);
    setProgreso(5);

    const ahoraIso = new Date().toISOString();
    const publicarEnWeb = destinoVisibilidad === 'web';
    const tamanoLote = 100;
    let procesadas = 0;

    try {
      const urlsPorCodigo = new Map();
      const payloadNuevos = filasNuevas.map(f => {
        const d = f.datos;
        if (d.imagenes_urls?.length > 0) {
          urlsPorCodigo.set(String(d.codigo_barras).trim(), {
            urls: d.imagenes_urls,
            nombre: d.nombre_dulce
          });
        }
        return {
          codigo_barras: d.codigo_barras,
          nombre_dulce: d.nombre_dulce,
          descripcion: d.descripcion,
          id_categoria: d.id_categoria,
          marca: d.marca,
          presentacion: d.presentacion,
          precio_unitario: d.precio_unitario,
          precio_mayoreo_5_mas: d.precio_mayoreo_5_mas,
          piezas_por_paquete: d.piezas_por_paquete,
          es_transaccional: d.es_transaccional,
          tope_maximo_compra: 20,
          etiqueta_web: 'normal',
          stock_web: 0,
          publicado_web: publicarEnWeb,
          activo: true,
          imagen_url: d.imagenes_urls?.[0] || null,
          ultima_modificacion_por: usuarioActual?.nombre || 'Administrador',
          fecha_ultima_modificacion: ahoraIso
        };
      });

      // ignoreDuplicates: true asegura a nivel SQL que NUNCA se sobrescriba un código existente
      const filasGaleriaInsertar = [];
      for (let i = 0; i < payloadNuevos.length; i += tamanoLote) {
        const lote = payloadNuevos.slice(i, i + tamanoLote);
        const { data: insertados, error } = await supabase
          .from('tbl_productos')
          .upsert(lote, { onConflict: 'codigo_barras', ignoreDuplicates: true })
          .select('id_producto, codigo_barras, nombre_dulce');

        if (error) throw new Error(`Lote ${i + 1}-${i + lote.length}: ${error.message}`);

        // Si alguna fila nueva traía URLs en Imagen_1..Imagen_3, preparamos su registro en tbl_producto_imagenes
        (insertados || []).forEach(prod => {
          const infoFotos = urlsPorCodigo.get(String(prod.codigo_barras).trim());
          if (!infoFotos) return;
          infoFotos.urls.forEach((url, idxFoto) => {
            filasGaleriaInsertar.push({
              id_producto: prod.id_producto,
              url,
              storage_path: null,
              etiqueta_vista: VISTAS_POR_INDICE[idxFoto] || 'detalle',
              orden: idxFoto + 1,
              es_principal: idxFoto === 0,
              alt_text: `${prod.nombre_dulce} (${VISTAS_POR_INDICE[idxFoto] || 'detalle'})`
            });
          });
        });

        procesadas += lote.length;
        setProgreso(Math.round((procesadas / payloadNuevos.length) * 100));
      }

      // Insertamos la galería de los productos nuevos que venían con URLs directas en el Excel
      for (let i = 0; i < filasGaleriaInsertar.length; i += tamanoLote) {
        const loteGal = filasGaleriaInsertar.slice(i, i + tamanoLote);
        await supabase.from('tbl_producto_imagenes').insert(loteGal);
      }

      await supabase.from('tbl_bitacora_auditoria').insert([{
        modulo: 'Catálogo y Precios',
        tipo_accion: 'IMPORTACION_EXCEL',
        id_referencia: nombreArchivo || 'excel',
        nombre_referencia: `Carga masiva (+${filasNuevas.length} nuevos)`,
        descripcion_cambio: `Importó desde "${nombreArchivo}": ${filasNuevas.length} productos nuevos (${publicarEnWeb ? 'Publicados en Tienda en Línea' : 'Borrador Solo SIGE Candy'}). Se omitieron ${filasExistentes.length} ya registrados sin sobrescribir.`,
        valor_anterior: `${productosExistentes.length} productos previos`,
        valor_nuevo: `+${filasNuevas.length} nuevos (${filasExistentes.length} protegidos)`,
        usuario_id: usuarioActual?.id_usuario || null,
        usuario_nombre: usuarioActual?.nombre || 'Administrador',
        usuario_correo: usuarioActual?.correo || null,
        usuario_rol: usuarioActual?.rol || 'admin'
      }]);

      if (onNotificar) {
        onNotificar(
          filasExistentes.length > 0
            ? `Se agregaron ${filasNuevas.length} productos nuevos (${filasExistentes.length} ya registrados se mantuvieron intactos)`
            : `Se agregaron ${filasNuevas.length} productos nuevos a SIGE Candy`
        );
      }

      setFilasAnalizadas([]);
      setNombreArchivo('');
      if (onImportSuccess) onImportSuccess();
      if (onCerrar) onCerrar();
    } catch (err) {
      if (onNotificar) onNotificar('Error en importación: ' + err.message, 'error');
    } finally {
      setImportando(false);
      setProgreso(0);
    }
  }

  return (
    <div className="erp-card" style={{ margin: '0 0 18px', border: '1px solid var(--erp-border-strong)', background: 'var(--erp-surface)' }}>
      {/* Encabezado limpio */}
      <div className="erp-card__header" style={{ marginBottom: 16 }}>
        <div className="erp-card__title">
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 9,
              background: 'var(--erp-icon-bg)',
              color: 'var(--erp-uva)',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0
            }}
          >
            <ErpIcon name="clipboard" size={16} />
          </span>
          <div>
            <div>Importar Catálogo desde Excel</div>
            <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--erp-text-2)', marginTop: 1 }}>
              Paso 1 recomendado antes de subir carpetas masivas de fotografías
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onCerrar}
          className="erp-modal__close"
          title="Cerrar panel"
          aria-label="Cerrar panel de importación Excel"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      {/* Flujo guiado en 2 pasos */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 14 }}>
        {/* PASO 1: Plantilla */}
        <div
          style={{
            padding: 16,
            borderRadius: 12,
            border: '1px solid var(--erp-border)',
            background: 'var(--erp-surface-subtle)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 12
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  background: 'var(--erp-uva)',
                  color: '#fff',
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0
                }}
              >
                1
              </span>
              <b style={{ fontSize: 13.5, color: 'var(--erp-text)' }}>Prepara tu archivo con la plantilla</b>
            </div>
            <p style={{ fontSize: 12, color: 'var(--erp-text-2)', margin: 0, lineHeight: 1.45 }}>
              Contiene las <b>9 columnas obligatorias</b>, 4 columnas opcionales de fotos (<code>Prefijo_Foto</code>, <code>Imagen_1..3</code>) y tus categorías oficiales.
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={descargarPlantilla}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
            >
              <ErpIcon name="arrow-right" size={14} />
              <span>Descargar plantilla (.xlsx)</span>
            </button>

            <button
              type="button"
              onClick={() => setMostrarGuia(!mostrarGuia)}
              aria-expanded={mostrarGuia}
              className="erp-btn erp-btn--ghost erp-btn--sm erp-btn--pill"
              style={{ color: 'var(--erp-uva)' }}
            >
              <span>{mostrarGuia ? 'Ocultar guía de columnas' : 'Ver guía de columnas (9 + 4 foto)'}</span>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{
                  transform: mostrarGuia ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 260ms var(--erp-ease)'
                }}
                aria-hidden="true"
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
          </div>
        </div>

        {/* PASO 2: Subir Excel */}
        <div
          onDragOver={e => {
            e.preventDefault();
            setArrastrando(true);
          }}
          onDragLeave={() => setArrastrando(false)}
          onDrop={e => {
            e.preventDefault();
            setArrastrando(false);
            const f = e.dataTransfer?.files?.[0];
            if (f) procesarArchivo(f);
          }}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          style={{
            padding: 16,
            borderRadius: 12,
            border: arrastrando ? '1.5px dashed var(--erp-magenta)' : '1.5px dashed var(--erp-border-strong)',
            background: arrastrando ? 'var(--erp-magenta-soft)' : 'var(--erp-surface)',
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            cursor: 'pointer',
            transition: 'border-color 180ms var(--erp-ease), background-color 180ms var(--erp-ease)'
          }}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            hidden
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) procesarArchivo(f);
              e.target.value = '';
            }}
          />

          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 10,
              background: nombreArchivo ? 'var(--erp-success-bg)' : 'var(--erp-icon-bg)',
              color: nombreArchivo ? 'var(--erp-success-text)' : 'var(--erp-uva)',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0
            }}
          >
            <ErpIcon name={nombreArchivo ? 'check' : 'folder'} size={21} />
          </div>

          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 3 }}>
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  background: 'var(--erp-magenta)',
                  color: '#fff',
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0
                }}
              >
                2
              </span>
              <b style={{ fontSize: 13.5, color: 'var(--erp-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {validandoArchivo ? 'Validando contra el catálogo...' : nombreArchivo || 'Sube tu archivo Excel'}
              </b>
            </div>
            <p style={{ fontSize: 12, color: 'var(--erp-text-2)', margin: 0 }}>
              {nombreArchivo
                ? 'Haz clic o arrastra otro archivo para reemplazarlo.'
                : 'Arrastra aquí tu .xlsx o .csv para revisar la vista previa.'}
            </p>
          </div>

          <button
            type="button"
            className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
            style={{ flexShrink: 0 }}
            onClick={e => {
              e.stopPropagation();
              inputRef.current?.click();
            }}
          >
            {nombreArchivo ? 'Cambiar' : 'Seleccionar'}
          </button>
        </div>
      </div>

      {/* Guía desplegable animada de las 9 columnas obligatorias + 4 opcionales de foto */}
      <div
        aria-hidden={!mostrarGuia}
        style={{
          display: 'grid',
          gridTemplateRows: mostrarGuia ? '1fr' : '0fr',
          opacity: mostrarGuia ? 1 : 0,
          marginTop: mostrarGuia ? 12 : 0,
          transition:
            'grid-template-rows 280ms var(--erp-ease), opacity 220ms ease, margin-top 280ms var(--erp-ease)'
        }}
      >
        <div style={{ overflow: 'hidden' }}>
          <div
            style={{
              padding: 15,
              borderRadius: 12,
              background: 'var(--erp-surface-subtle)',
              border: '1px solid var(--erp-border)',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 10,
              transform: mostrarGuia ? 'translateY(0)' : 'translateY(-6px)',
              transition: 'transform 280ms var(--erp-ease)'
            }}
          >
            {[...COLUMNAS_REQUERIDAS, ...COLUMNAS_OPCIONALES].map((col, idx) => {
              const esOpcional = idx >= COLUMNAS_REQUERIDAS.length;
              return (
                <div
                  key={col.nombre}
                  style={{
                    fontSize: 12,
                    lineHeight: 1.4,
                    padding: '8px 10px',
                    borderRadius: 9,
                    background: 'var(--erp-surface)',
                    border: esOpcional ? '1px dashed var(--erp-border-strong)' : '1px solid var(--erp-border)'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                    <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--erp-text-muted)' }}>{idx + 1}.</span>
                    <code style={{ fontWeight: 700, color: esOpcional ? 'var(--erp-magenta)' : 'var(--erp-uva)', background: esOpcional ? 'var(--erp-magenta-soft)' : 'var(--erp-icon-bg)', padding: '1px 6px', borderRadius: 5 }}>
                      {col.nombre}
                    </code>
                  </div>
                  <span style={{ display: 'block', color: 'var(--erp-text-2)' }}>{col.detalle}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Barra única de destino + nota de protección */}
      <div
        style={{
          marginTop: 14,
          padding: '12px 15px',
          borderRadius: 12,
          background: 'var(--erp-surface-subtle)',
          border: '1px solid var(--erp-border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--erp-text)' }}>Al importar nuevos:</span>
          <div className="erp-segmented">
            <button
              type="button"
              className={destinoVisibilidad === 'borrador' ? 'activo' : ''}
              onClick={() => setDestinoVisibilidad('borrador')}
            >
              Guardar como Borrador (Solo SIGE)
            </button>
            <button
              type="button"
              className={destinoVisibilidad === 'web' ? 'activo' : ''}
              onClick={() => setDestinoVisibilidad('web')}
            >
              Publicar en Tienda en Línea
            </button>
          </div>
        </div>

        <span style={{ fontSize: 11.5, color: 'var(--erp-text-2)' }}>
          Productos ya registrados <b>no se sobrescriben</b> · Nuevos inician en stock <b>0</b> (PEPS).
        </span>
      </div>

      {/* Vista previa antes de cargar */}
      {filasAnalizadas.length > 0 && (
        <div className="erp-anim-1" style={{ marginTop: 16 }}>
          {/* 3 tarjetas resumen clicables como filtro */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginBottom: 12 }}>
            <button
              type="button"
              onClick={() => setFiltroVista(filtroVista === 'nuevo' ? 'todos' : 'nuevo')}
              style={{
                textAlign: 'left',
                padding: '11px 14px',
                borderRadius: 12,
                cursor: 'pointer',
                background: filtroVista === 'nuevo' ? 'var(--erp-success-bg)' : 'var(--erp-surface)',
                border: filtroVista === 'nuevo' ? '1.5px solid var(--erp-success-text)' : '1px solid var(--erp-success-border)',
                transition: 'border-color 160ms var(--erp-ease), background-color 160ms var(--erp-ease)'
              }}
            >
              <small style={{ display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--erp-success-text)', letterSpacing: '0.04em' }}>
                NUEVOS (SE IMPORTAN)
              </small>
              <b style={{ fontSize: 22, color: 'var(--erp-success-text)', fontVariantNumeric: 'tabular-nums' }}>{filasNuevas.length}</b>
            </button>

            <button
              type="button"
              onClick={() => setFiltroVista(filtroVista === 'existente' ? 'todos' : 'existente')}
              style={{
                textAlign: 'left',
                padding: '11px 14px',
                borderRadius: 12,
                cursor: 'pointer',
                background: filtroVista === 'existente' ? 'var(--erp-icon-bg)' : 'var(--erp-surface)',
                border: filtroVista === 'existente' ? '1.5px solid var(--erp-uva)' : '1px solid var(--erp-border-strong)',
                transition: 'border-color 160ms var(--erp-ease), background-color 160ms var(--erp-ease)'
              }}
            >
              <small style={{ display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--erp-uva)', letterSpacing: '0.04em' }}>
                YA REGISTRADOS (SE OMITEN)
              </small>
              <b style={{ fontSize: 22, color: 'var(--erp-uva)', fontVariantNumeric: 'tabular-nums' }}>{filasExistentes.length}</b>
            </button>

            <button
              type="button"
              onClick={() => setFiltroVista(filtroVista === 'error' ? 'todos' : 'error')}
              style={{
                textAlign: 'left',
                padding: '11px 14px',
                borderRadius: 12,
                cursor: 'pointer',
                background: filtroVista === 'error' ? 'var(--erp-danger-bg)' : filasError.length > 0 ? 'var(--erp-danger-bg)' : 'var(--erp-surface-subtle)',
                border: filtroVista === 'error' ? '1.5px solid var(--erp-danger-text)' : filasError.length > 0 ? '1px solid var(--erp-danger-border)' : '1px solid var(--erp-border)',
                transition: 'border-color 160ms var(--erp-ease), background-color 160ms var(--erp-ease)'
              }}
            >
              <small style={{ display: 'block', fontSize: 10.5, fontWeight: 700, color: filasError.length > 0 ? 'var(--erp-danger-text)' : 'var(--erp-text-muted)', letterSpacing: '0.04em' }}>
                CON ERRORES (SE OMITEN)
              </small>
              <b style={{ fontSize: 22, color: filasError.length > 0 ? 'var(--erp-danger-text)' : 'var(--erp-text-muted)', fontVariantNumeric: 'tabular-nums' }}>{filasError.length}</b>
            </button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--erp-text)' }}>
              Vista previa ({filasMostradas.length} de {filasAnalizadas.length} filas)
            </span>
            {filtroVista !== 'todos' && (
              <button type="button" onClick={() => setFiltroVista('todos')} className="erp-btn erp-btn--ghost erp-btn--sm erp-btn--pill" style={{ color: 'var(--erp-uva)' }}>
                Mostrar todas las filas
              </button>
            )}
          </div>

          <div className="erp-tabla-wrap" style={{ maxHeight: 310, overflowY: 'auto' }}>
            <table className="erp-tabla">
              <thead>
                <tr>
                  <th>Fila</th>
                  <th>Validación</th>
                  <th>Código</th>
                  <th>Nombre</th>
                  <th>Categoría</th>
                  <th>Marca</th>
                  <th>Precio</th>
                  <th>Pzas/Paq</th>
                  <th>Modalidad</th>
                </tr>
              </thead>
              {/* Por qué: se limitan a 120 filas en DOM para mantener fluidez en archivos grandes; al confirmar se importan todas las filas nuevas */}
              <tbody>
                {filasMostradas.slice(0, 120).map(f => (
                  <tr
                    key={f.filaExcel}
                    style={
                      f.estado === 'error'
                        ? { background: 'var(--erp-danger-bg)' }
                        : f.estado === 'existente'
                        ? { background: 'var(--erp-surface-subtle)', opacity: 0.88 }
                        : undefined
                    }
                  >
                    <td className="erp-tabla__num" style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', fontFamily: 'monospace' }}>#{f.filaExcel}</td>
                    <td>
                      {f.estado === 'nuevo' && <span className="erp-badge erp-badge--exito">Nuevo</span>}
                      {f.estado === 'existente' && (
                        <div>
                          <span className="erp-badge erp-badge--uva">Ya existe · Omitido</span>
                          <small style={{ display: 'block', fontSize: 10.5, color: 'var(--erp-text-2)', marginTop: 2 }}>
                            {f.motivoExistente}
                          </small>
                        </div>
                      )}
                      {f.estado === 'error' && (
                        <div>
                          <span className="erp-badge erp-badge--peligro" title={f.errores.join(' · ')}>
                            {f.errores[0]}
                          </span>
                          {f.errores.length > 1 && (
                            <small style={{ display: 'block', fontSize: 10.5, color: 'var(--erp-danger-text)', marginTop: 2 }}>
                              +{f.errores.length - 1} {f.errores.length - 1 === 1 ? 'campo más' : 'campos más'}
                            </small>
                          )}
                        </div>
                      )}
                    </td>
                    <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{f.datos.codigo_barras || '—'}</td>
                    <td style={{ fontWeight: 600, fontSize: 12.5 }}>
                      {f.datos.nombre_dulce || '—'}
                      <small style={{ display: 'block', fontWeight: 400, color: 'var(--erp-text-muted)', fontSize: 11 }}>
                        {f.datos.presentacion || 'Sin presentación'}
                      </small>
                    </td>
                    <td style={{ fontSize: 12 }}>{f.datos.nombre_categoria}</td>
                    <td style={{ fontSize: 12, color: f.datos.marca ? 'var(--erp-text)' : 'var(--erp-text-muted)' }}>
                      {f.datos.marca || SIN_MARCA_DISPLAY}
                    </td>
                    <td className="erp-tabla__num" style={{ fontWeight: 700, fontSize: 12.5 }}>${f.datos.precio_unitario.toFixed(2)}</td>
                    <td className="erp-tabla__num" style={{ fontSize: 12 }}>{f.datos.piezas_por_paquete}</td>
                    <td style={{ fontSize: 11.5, fontWeight: 600 }}>
                      {f.datos.es_transaccional ? 'En línea' : 'Cotizar'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {filasMostradas.length > 120 && (
            <p style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 6 }}>
              Mostrando las primeras 120 filas de {filasMostradas.length}. Al confirmar se agregarán los {filasNuevas.length} productos nuevos.
            </p>
          )}

          {importando && (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700, marginBottom: 5 }}>
                <span style={{ color: 'var(--erp-text)' }}>Guardando productos nuevos en SIGE Candy...</span>
                <span style={{ color: 'var(--erp-magenta)', fontVariantNumeric: 'tabular-nums' }}>{progreso}%</span>
              </div>
              <div style={{ height: 7, background: 'var(--erp-border)', borderRadius: 999, overflow: 'hidden' }}>
                <div style={{ width: `${progreso}%`, height: '100%', background: 'linear-gradient(90deg, var(--erp-uva) 0%, var(--erp-magenta) 100%)', transition: 'width 220ms var(--erp-ease)' }} />
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--erp-border)' }}>
            <span style={{ fontSize: 12, color: 'var(--erp-text-2)' }}>
              {filasNuevas.length === 0 ? (
                <b style={{ color: 'var(--erp-uva)' }}>No hay registros nuevos por agregar (los existentes quedan protegidos).</b>
              ) : (
                <>
                  Se agregarán <b>{filasNuevas.length}</b> nuevos como{' '}
                  <b style={{ color: destinoVisibilidad === 'web' ? 'var(--erp-success-text)' : 'var(--erp-uva)' }}>
                    {destinoVisibilidad === 'web' ? 'Publicados en Tienda en Línea' : 'Borrador (Solo SIGE Candy)'}
                  </b>
                  {filasExistentes.length > 0 ? ` · ${filasExistentes.length} ya registrados se omitirán.` : '.'}
                </>
              )}
            </span>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                disabled={importando}
                onClick={() => {
                  setFilasAnalizadas([]);
                  setNombreArchivo('');
                }}
                className="erp-btn erp-btn--secundario erp-btn--pill"
              >
                Cancelar carga
              </button>
              <button
                type="button"
                disabled={importando || filasNuevas.length === 0}
                onClick={ejecutarImportacion}
                className="erp-btn erp-btn--primario erp-btn--pill"
              >
                <ErpIcon name="check" size={15} />
                <span>
                  {importando
                    ? `Importando (${progreso}%)...`
                    : filasNuevas.length === 0
                    ? 'Sin productos nuevos'
                    : `Importar ${filasNuevas.length} productos nuevos`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}