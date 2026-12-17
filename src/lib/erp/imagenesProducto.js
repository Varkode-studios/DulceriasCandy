/**
 * @module src/lib/erp/imagenesProducto
 * @description Motor centralizado de gestión, compresión `.webp`, emparejamiento masivo y
 * persistencia multi-imagen para productos de Dulcerías Candy en SIGE Candy.
 *
 * Responsabilidades:
 * 1. Limpieza de archivos de carpetas locales (ignora `.DS_Store`, `._*` de macOS y no-imágenes).
 * 2. Análisis de nomenclatura de estudio (`<producto>_frente.png`, `_lado.png`, `_lado.m.png`,
 *    `_atras.png`, `_1/_2/_3`) tolerando acentos, `ñ` con codificación corrupta y plurales.
 * 3. Agrupación y emparejamiento automático de cientos de fotos contra `tbl_productos`
 *    (por `codigo_barras`, `prefijo_foto` de Excel o similitud de `nombre_dulce + presentacion`).
 * 4. Compresión automática a `.webp` en navegador (máx. 1200 px, preservando transparencia)
 *    con liberación explícita de memoria para soportar lotes de 800+ imágenes.
 * 5. Subida ordenada a Supabase Storage (`multimedia-candy/productos/<sku>/<orden>-<vista>.webp`)
 *    y sincronización atómica entre `tbl_producto_imagenes` y `tbl_productos.imagen_url`,
 *    emitiendo además un ping de catálogo en vivo (`publicarPingCatalogo`) para actualizar la tienda sin F5.
 */

import { publicarPingCatalogo } from '@/lib/ecommerce/notificacionesTienda';

export const BUCKET_MULTIMEDIA = 'multimedia-candy';

export const ETIQUETAS_VISTA = [
  { value: 'frente', label: 'Frente (Portada)', ordenDefault: 1 },
  { value: 'lado', label: 'Vista lateral', ordenDefault: 2 },
  { value: 'atras', label: 'Reverso / Nutrimental', ordenDefault: 3 },
  { value: 'detalle', label: 'Detalle adicional', ordenDefault: 4 },
];

const EXTENSIONES_IMAGEN = /\.(png|jpe?g|webp|avif|gif)$/i;

/**
 * Valida si un objeto `File` corresponde a una fotografía real de producto,
 * descartando archivos ocultos y metadatos de macOS (`.DS_Store`, `._*`).
 *
 * @param {File} file Archivo seleccionado desde input o drag-and-drop.
 * @returns {boolean} `true` cuando el archivo es una imagen válida procesable.
 */
export function esArchivoImagenValido(file) {
  if (!file || typeof file.name !== 'string') return false;
  const nombre = file.name.trim();
  if (!nombre || nombre.startsWith('.') || nombre.startsWith('._')) return false;
  if (file.size === 0) return false;
  const rutaRel = String(file.webkitRelativePath || '');
  if (rutaRel.includes('__MACOSX/')) return false;
  return Boolean(
    (file.type && file.type.startsWith('image/')) || EXTENSIONES_IMAGEN.test(nombre)
  );
}

/**
 * Convierte cualquier código de barras o texto en un segmento ASCII seguro
 * para rutas de Supabase Storage.
 *
 * @param {string|number} valor Texto o SKU original.
 * @returns {string} Segmento limpio en minúsculas (`[a-z0-9_-]`).
 */
export function limpiarSegmentoStorage(valor = '') {
  const limpio = String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return limpio || `prod-${Date.now()}`;
}

/**
 * Repara secuencias mojibake habituales de ZIP descomprimidos desde macOS en Windows
 * (p. ej. `pin├âa` / `piÃ±a`) y elimina tildes para normalización robusta.
 *
 * @param {string} texto Cadena original.
 * @returns {string} Texto normalizado en minúsculas sin acentos.
 */
export function normalizarTextoFoto(texto = '') {
  return String(texto || '')
    // Reparar `ñ` corrupta por codificación CP437/MacRoman/UTF-8 en ZIP
    .replace(/├â|├▒|Ã±|n\u0303|Ñ|ñ/gi, 'n')
    .replace(/├í|Ã¡/gi, 'a')
    .replace(/├®|Ã©/gi, 'e')
    .replace(/├¡|Ã­/gi, 'i')
    .replace(/├│|Ã³/gi, 'o')
    .replace(/├║|Ãº|Ã¼/gi, 'u')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Reduce un texto a clave alfanumérica compacta para empatar nombres de archivo
 * pegados sin espacios (`bianchi30pzas`) contra nombres de catálogo (`Bianchi 30 pzas`).
 *
 * @param {string} texto Cadena de entrada.
 * @returns {string} Clave compacta normalizada.
 */
export function normalizarClaveCompacta(texto = '') {
  const base = normalizarTextoFoto(texto)
    .replace(/\b(piezas?|pzas?)\b/g, 'pza')
    .replace(/\b(gramos?|grs?)\b/g, 'g')
    .replace(/\b(kilogramos?|kilos?)\b/g, 'kg')
    .replace(/\b(mililitros?)\b/g, 'ml')
    .replace(/[^a-z0-9]+/g, '');
  // Unificar plurales simples (`pzas` -> `pza`, `grandes` -> `grande`, `enchilados` -> `enchilado`)
  return base
    .replace(/pzas/g, 'pza')
    .replace(/([a-z]{4,})s$/g, '$1');
}

/**
 * Extrae tokens semánticos comparables (palabras y números separados) para emparejamiento
 * inteligente cuando un nombre de archivo viene sin separadores (`barritasfresas12pzas`).
 *
 * @param {string} texto Texto origen.
 * @returns {string[]} Lista deduplicada de tokens normalizados.
 */
function extraerTokensProducto(texto = '') {
  const norm = normalizarTextoFoto(texto)
    .replace(/(\d+)([a-z]+)/g, '$1 $2')
    .replace(/([a-z]+)(\d+)/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  if (!norm) return [];
  const STOPWORDS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'con', 'en', 'y', 'por', 'para', 'bolsa', 'caja', 'paquete', 'display']);
  const tokens = norm
    .split(/\s+/)
    .map(t => {
      if (t === 'piezas' || t === 'pieza' || t === 'pzas') return 'pza';
      if (t === 'gramos' || t === 'gr' || t === 'grs') return 'g';
      if (t.length >= 5 && t.endsWith('es') && !t.endsWith('les')) return t.slice(0, -1);
      if (t.length >= 4 && t.endsWith('s')) return t.slice(0, -1);
      return t;
    })
    .filter(t => t.length >= 2 && !STOPWORDS.has(t));

  return [...new Set(tokens)];
}

/**
 * Analiza el nombre de un archivo de fotografía para separar el prefijo del producto,
 * la etiqueta de vista (`frente`, `lado`, `atras`, `detalle`) y su orden sugerido.
 *
 * Regla anti-gramaje: los sufijos numéricos de ángulo se acotan exclusivamente al rango
 * válido de galería (`1` a `8`) para no recortar gramajes o conteos como `mazapan_28.png`,
 * `paleta_50.png` o `bolsa_500.png`.
 *
 * Soporta formatos reales como:
 * - `bianchi30pzas_frente.png` -> prefijo `bianchi30pzas`, vista `frente`, orden 1
 * - `barritasmoras12pzas_lado.m.png` -> prefijo `barritasmoras12pzas`, vista `lado`, orden 2
 * - `7501000123456_2.jpg` -> prefijo `7501000123456`, vista `lado`, orden 2
 *
 * @param {string} nombreArchivo Nombre del archivo con extensión.
 * @returns {{ prefijoOriginal: string, prefijoCanonico: string, etiqueta_vista: 'frente'|'lado'|'atras'|'detalle', ordenSugerido: number, tieneSufijoExplicito: boolean }}
 */
export function analizarNombreFotoProducto(nombreArchivo = '') {
  const sinExt = String(nombreArchivo || '')
    .trim()
    .replace(EXTENSIONES_IMAGEN, '')
    // Sufijos de variante de diseño antes de la extensión (ej. `_lado.m.png`)
    .replace(/\.(m|min|web|hd|ok)$/i, '');

  const norm = normalizarTextoFoto(sinExt).trim();

  let prefijoBase = norm;
  let etiquetaVista = 'frente';
  let ordenSugerido = 1;

  // Por qué: acotar el sufijo numérico a `[1-8]` (máximo de fotos por producto) evita confundir
  // gramajes o piezas al final del nombre (ej. `_28`, `_50`, `_100`, `_500`) con un índice de vista.
  const matchVista = norm.match(
    /^(.+?)[_\-\s]+(frente|frontal|portada|front|principal|lado|lateral|perfil|side|atras|reverso|trasera|back|tabla|nutrimental|detalle|detail|([1-8]))$/
  );

  if (matchVista) {
    prefijoBase = matchVista[1].trim();
    const sufijo = matchVista[2];
    if (['frente', 'frontal', 'portada', 'front', 'principal', '1'].includes(sufijo)) {
      etiquetaVista = 'frente';
      ordenSugerido = 1;
    } else if (['lado', 'lateral', 'perfil', 'side', '2'].includes(sufijo)) {
      etiquetaVista = 'lado';
      ordenSugerido = 2;
    } else if (['atras', 'reverso', 'trasera', 'back', 'tabla', 'nutrimental', '3'].includes(sufijo)) {
      etiquetaVista = 'atras';
      ordenSugerido = 3;
    } else if (/^[1-8]$/.test(sufijo)) {
      etiquetaVista = 'detalle';
      ordenSugerido = Number(sufijo);
    } else {
      etiquetaVista = 'detalle';
      ordenSugerido = 4;
    }
  }

  return {
    prefijoOriginal: sinExt.slice(0, prefijoBase.length) || sinExt,
    prefijoCanonico: normalizarClaveCompacta(prefijoBase),
    etiqueta_vista: etiquetaVista,
    ordenSugerido,
    tieneSufijoExplicito: Boolean(matchVista),
  };
}

/**
 * Lee recursivamente todas las entradas de un `FileSystemDirectoryEntry`.
 * Por qué: en Chromium/Chrome `directoryReader.readEntries()` devuelve como máximo 100 entradas
 * por invocación; iterar en bucle hasta recibir un arreglo vacío garantiza leer carpetas completas
 * de 500–800+ fotografías sin truncamientos silenciosos.
 *
 * @param {FileSystemDirectoryEntry} dirEntry Entrada de directorio obtenida vía `webkitGetAsEntry()`.
 * @returns {Promise<File[]>} Archivos contenidos en el directorio y sus subdirectorios.
 */
async function leerDirectorioRecursivo(dirEntry) {
  const reader = dirEntry.createReader();
  const entradas = [];

  while (true) {
    const lote = await new Promise((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!lote || lote.length === 0) break;
    entradas.push(...lote);
  }

  const archivos = [];
  for (const entrada of entradas) {
    if (entrada.isFile) {
      try {
        const archivo = await new Promise((resolve, reject) => {
          entrada.file(resolve, reject);
        });
        if (archivo) archivos.push(archivo);
      } catch {
        // Ignorar entradas ilegibles del sistema operativo sin abortar el lote
      }
    } else if (entrada.isDirectory) {
      const subArchivos = await leerDirectorioRecursivo(entrada);
      archivos.push(...subArchivos);
    }
  }
  return archivos;
}

/**
 * Extrae todos los archivos (incluyendo carpetas y subcarpetas completas) de un evento `drop`.
 * Usa `DataTransferItem.webkitGetAsEntry()` con lectura iterativa para soportar carpetas de 500–800+
 * fotos y cae automáticamente a `dataTransfer.files` en navegadores sin API de entradas.
 *
 * @param {DataTransfer|null|undefined} dataTransfer Objeto `e.dataTransfer` del evento `onDrop`.
 * @returns {Promise<File[]>} Lista plana de archivos listos para `agruparYEmparejarFotos`.
 */
export async function leerArchivosDeDataTransfer(dataTransfer) {
  if (!dataTransfer) return [];

  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const soportaEntries = items.some(it => typeof it.webkitGetAsEntry === 'function');

  if (soportaEntries) {
    const archivos = [];
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const entry = item.webkitGetAsEntry();
      if (!entry) continue;
      if (entry.isFile) {
        try {
          const archivo = await new Promise((resolve, reject) => {
            entry.file(resolve, reject);
          });
          if (archivo) archivos.push(archivo);
        } catch {
          // Continuar con el resto de los elementos
        }
      } else if (entry.isDirectory) {
        const subArchivos = await leerDirectorioRecursivo(entry);
        archivos.push(...subArchivos);
      }
    }
    if (archivos.length > 0) return archivos;
  }

  return Array.from(dataTransfer.files || []);
}

/**
 * Calcula un puntaje de similitud `[0..1]` entre el prefijo de un grupo de fotos
 * y un producto registrado en `tbl_productos`.
 *
 * @param {string} prefijoCanonico Clave compacta del archivo (ej. `bianchi30pza`).
 * @param {object} producto Registro de `tbl_productos`.
 * @returns {number} Puntaje de similitud entre `0` y `1`.
 */
function puntuarSimilitudProducto(prefijoCanonico, producto) {
  if (!prefijoCanonico || !producto) return 0;

  const skuNorm = normalizarClaveCompacta(producto.codigo_barras || '');
  if (skuNorm && prefijoCanonico === skuNorm) return 1.0;

  const nombreCompacto = normalizarClaveCompacta(producto.nombre_dulce || '');
  const nombrePresCompacto = normalizarClaveCompacta(
    `${producto.nombre_dulce || ''} ${producto.presentacion || ''}`
  );
  const marcaNombreCompacto = normalizarClaveCompacta(
    `${producto.marca || ''} ${producto.nombre_dulce || ''} ${producto.presentacion || ''}`
  );

  if (prefijoCanonico === nombreCompacto || prefijoCanonico === nombrePresCompacto) {
    return 0.96;
  }

  // Coincidencia por contención directa (cuando el nombre del archivo resume o extiende al del catálogo)
  if (
    prefijoCanonico.length >= 6 &&
    (nombrePresCompacto.includes(prefijoCanonico) ||
      prefijoCanonico.includes(nombreCompacto) ||
      marcaNombreCompacto.includes(prefijoCanonico))
  ) {
    const minLen = Math.min(prefijoCanonico.length, Math.max(nombreCompacto.length, 1));
    const maxLen = Math.max(prefijoCanonico.length, nombrePresCompacto.length, 1);
    return Math.min(0.92, 0.7 + (minLen / maxLen) * 0.22);
  }

  // Comparación de tokens contra el prefijo compacto (útil para nombres sin espacios como `bocadin50pza`)
  const tokensProd = extraerTokensProducto(
    `${producto.nombre_dulce || ''} ${producto.presentacion || ''} ${producto.marca || ''}`
  );
  if (tokensProd.length === 0) return 0;

  let hits = 0;
  let pesoTotal = 0;
  for (const tok of tokensProd) {
    const peso = /^\d+$/.test(tok) ? 1.5 : Math.min(2, tok.length / 4);
    pesoTotal += peso;
    if (prefijoCanonico.includes(tok)) {
      hits += peso;
    }
  }

  return pesoTotal > 0 ? Number((hits / pesoTotal).toFixed(3)) : 0;
}

/**
 * Agrupa un lote de archivos de fotografía (p. ej. 800 imágenes de `FOTOS_PRODUCTOS_P1`)
 * por producto y los empareja automáticamente contra el catálogo actual de `tbl_productos`.
 *
 * @param {FileList|File[]} archivos Lista cruda de archivos de la carpeta seleccionada.
 * @param {Array<object>} productos Productos cargados desde `tbl_productos`.
 * @param {Map<string, string>|null} [mapaPrefijoASku=null] Mapa opcional `prefijoCanonico -> codigo_barras` proveniente de Excel.
 * @returns {{ grupos: Array<object>, ignorados: number, totalFotosValidas: number }}
 */
export function agruparYEmparejarFotos(archivos, productos = [], mapaPrefijoASku = null) {
  const lista = Array.from(archivos || []);
  const validos = lista.filter(esArchivoImagenValido);
  const ignorados = lista.length - validos.length;

  const mapaGrupos = new Map();

  for (const file of validos) {
    const info = analizarNombreFotoProducto(file.name);
    const clave = info.prefijoCanonico || limpiarSegmentoStorage(file.name);

    if (!mapaGrupos.has(clave)) {
      mapaGrupos.set(clave, {
        clave,
        prefijoVisible: info.prefijoOriginal || clave,
        archivos: [],
      });
    }

    mapaGrupos.get(clave).archivos.push({
      file,
      nombreArchivo: file.name,
      etiqueta_vista: info.etiqueta_vista,
      ordenSugerido: info.ordenSugerido,
    });
  }

  const mapaSkuAProducto = new Map();
  for (const p of productos) {
    mapaSkuAProducto.set(normalizarClaveCompacta(p.codigo_barras || ''), p);
  }

  const grupos = [];
  for (const grupo of mapaGrupos.values()) {
    // Ordenar vistas: frente (1) -> lado (2) -> atras (3) -> detalle (4+)
    grupo.archivos.sort((a, b) => {
      if (a.ordenSugerido !== b.ordenSugerido) return a.ordenSugerido - b.ordenSugerido;
      return a.nombreArchivo.localeCompare(b.nombreArchivo);
    });

    let productoMatch = null;
    let confianza = 0;
    let estado = 'sin_producto';
    let motivoMatch = 'Sin coincidencia automática';

    // 1. Coincidencia exacta por SKU
    if (mapaSkuAProducto.has(grupo.clave)) {
      productoMatch = mapaSkuAProducto.get(grupo.clave);
      confianza = 1;
      estado = 'emparejado';
      motivoMatch = 'Coincidencia exacta por código de barras';
    }
    // 2. Coincidencia por columna `prefijo_foto` de Excel
    else if (mapaPrefijoASku && mapaPrefijoASku.has(grupo.clave)) {
      const skuRef = normalizarClaveCompacta(mapaPrefijoASku.get(grupo.clave));
      const prodRef = mapaSkuAProducto.get(skuRef);
      if (prodRef) {
        productoMatch = prodRef;
        confianza = 1;
        estado = 'emparejado';
        motivoMatch = 'Vinculado por columna prefijo_foto del Excel';
      }
    }

    // 3. Similitud inteligente contra nombre + presentación
    if (!productoMatch && productos.length > 0) {
      let mejor = null;
      let mejorScore = 0;
      let segundoScore = 0;

      for (const p of productos) {
        const s = puntuarSimilitudProducto(grupo.clave, p);
        if (s > mejorScore) {
          segundoScore = mejorScore;
          mejorScore = s;
          mejor = p;
        } else if (s > segundoScore) {
          segundoScore = s;
        }
      }

      if (mejor && mejorScore >= 0.78 && mejorScore - segundoScore >= 0.08) {
        productoMatch = mejor;
        confianza = mejorScore;
        estado = 'emparejado';
        motivoMatch = `Coincidencia automática (${Math.round(mejorScore * 100)}%)`;
      } else if (mejor && mejorScore >= 0.48) {
        productoMatch = mejor;
        confianza = mejorScore;
        estado = 'revisar';
        motivoMatch = `Sugerencia (${Math.round(mejorScore * 100)}%) — confirmar producto`;
      }
    }

    grupos.push({
      clave: grupo.clave,
      prefijoVisible: grupo.prefijoVisible,
      archivos: grupo.archivos,
      idProductoAsignado: productoMatch ? String(productoMatch.id_producto) : '',
      confianza,
      estado,
      motivoMatch,
    });
  }

  // Priorizar visualmente: emparejados listos -> revisar -> sin producto
  const pesoEstado = { emparejado: 0, revisar: 1, sin_producto: 2 };
  grupos.sort((a, b) => {
    if (pesoEstado[a.estado] !== pesoEstado[b.estado]) {
      return pesoEstado[a.estado] - pesoEstado[b.estado];
    }
    return a.prefijoVisible.localeCompare(b.prefijoVisible);
  });

  return {
    grupos,
    ignorados,
    totalFotosValidas: validos.length,
  };
}

/**
 * Comprime y redimensiona una imagen en el navegador a formato `.webp`
 * preservando transparencia alfa (ideal para PNG de productos sin fondo).
 *
 * Por qué: 800 PNG sin comprimir pueden superar el límite de 1 GB de Storage;
 * en `.webp` (máx. 1200 px, calidad 0.82) pesan ~80–120 KB cada una (~80 MB en total).
 *
 * @param {File} file Archivo original de imagen.
 * @param {{ maxLado?: number, calidad?: number }} [opciones] Parámetros de compresión.
 * @returns {Promise<{ blob: Blob, extension: string, contentType: string, ahorroPct: number }>}
 */
export async function comprimirImagenWebp(file, { maxLado = 1200, calidad = 0.82 } = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      blob: file,
      extension: file.name?.split('.').pop()?.toLowerCase() || 'png',
      contentType: file.type || 'image/png',
      ahorroPct: 0,
    };
  }

  let fuente = null;
  let anchoOrig = 0;
  let altoOrig = 0;
  let liberar = () => {};

  try {
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(file);
      fuente = bmp;
      anchoOrig = bmp.width;
      altoOrig = bmp.height;
      liberar = () => {
        try {
          bmp.close();
        } catch (_) {}
      };
    } else {
      const objUrl = URL.createObjectURL(file);
      liberar = () => URL.revokeObjectURL(objUrl);
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = objUrl;
      });
      fuente = img;
      anchoOrig = img.naturalWidth || img.width;
      altoOrig = img.naturalHeight || img.height;
    }

    const escala = Math.min(1, maxLado / Math.max(anchoOrig || 1, altoOrig || 1));
    const ancho = Math.max(1, Math.round(anchoOrig * escala));
    const alto = Math.max(1, Math.round(altoOrig * escala));

    const canvas = document.createElement('canvas');
    canvas.width = ancho;
    canvas.height = alto;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, ancho, alto);
    ctx.drawImage(fuente, 0, 0, ancho, alto);

    const blobWebp = await new Promise(resolve => {
      canvas.toBlob(b => resolve(b), 'image/webp', calidad);
    });

    // Liberar buffer del canvas inmediatamente para no acumular RAM en lotes de 800 fotos
    canvas.width = 0;
    canvas.height = 0;

    if (blobWebp && blobWebp.size > 0 && (blobWebp.size < file.size || !/\.webp$/i.test(file.name))) {
      const ahorroPct =
        file.size > 0 ? Math.max(0, Math.round((1 - blobWebp.size / file.size) * 100)) : 0;
      return {
        blob: blobWebp,
        extension: 'webp',
        contentType: 'image/webp',
        ahorroPct,
      };
    }

    return {
      blob: file,
      extension: file.name?.split('.').pop()?.toLowerCase() || 'png',
      contentType: file.type || 'image/png',
      ahorroPct: 0,
    };
  } catch {
    return {
      blob: file,
      extension: file.name?.split('.').pop()?.toLowerCase() || 'png',
      contentType: file.type || 'image/png',
      ahorroPct: 0,
    };
  } finally {
    liberar();
  }
}

/**
 * Comprime y sube una fotografía de producto al bucket público `multimedia-candy`.
 * Por qué: añade un sufijo corto único por defecto (`productos/<sku>/<orden>-<vista>-<uid>.webp`)
 * para impedir que al borrar una foto y subir otra se sobrescriba físicamente un archivo todavía
 * referenciado en `tbl_producto_imagenes`, y permite reemplazos seguros en Subida Masiva (borrar
 * rutas viejas únicamente tras confirmar éxito en base de datos).
 *
 * @param {object} supabase Cliente de Supabase navegador.
 * @param {File} file Archivo de imagen a subir.
 * @param {{ codigoBarras: string, orden?: number, etiquetaVista?: string, bustCache?: boolean, sufijoUnico?: boolean }} meta
 * @returns {Promise<{ url: string, storage_path: string, ahorroPct: number }>}
 */
export async function subirImagenProductoWebp(
  supabase,
  file,
  { codigoBarras, orden = 1, etiquetaVista = 'frente', bustCache = true, sufijoUnico = true } = {}
) {
  const { blob, extension, contentType, ahorroPct } = await comprimirImagenWebp(file);
  const skuLimpio = limpiarSegmentoStorage(codigoBarras || 'sin-sku');
  const vistaLimpia = limpiarSegmentoStorage(etiquetaVista || 'detalle');
  const token = sufijoUnico
    ? `-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    : '';
  const storagePath = `productos/${skuLimpio}/${orden}-${vistaLimpia}${token}.${extension}`;

  const { error } = await supabase.storage
    .from(BUCKET_MULTIMEDIA)
    .upload(storagePath, blob, {
      upsert: true,
      contentType,
      cacheControl: '31536000',
    });

  if (error) {
    throw new Error(`No se pudo subir "${file.name}" a Storage: ${error.message}`);
  }

  const { data } = supabase.storage.from(BUCKET_MULTIMEDIA).getPublicUrl(storagePath);
  const urlBase = data?.publicUrl || '';
  const urlFinal = bustCache && urlBase ? `${urlBase}?v=${Date.now()}` : urlBase;

  return {
    url: urlFinal,
    storage_path: storagePath,
    ahorroPct,
  };
}

/**
 * Elimina un archivo físico del bucket `multimedia-candy` cuando el administrador
 * quita una imagen de la galería para evitar archivos huérfanos.
 *
 * @param {object} supabase Cliente de Supabase.
 * @param {string|null} storagePath Ruta interna en el bucket (ej. `productos/750.../2-lado-a1b2.webp`).
 * @returns {Promise<void>}
 */
export async function eliminarArchivoStorageProducto(supabase, storagePath) {
  if (!storagePath || !supabase) return;
  try {
    await supabase.storage.from(BUCKET_MULTIMEDIA).remove([storagePath]);
  } catch {
    // No bloquear operación principal si el archivo ya no existía en Storage
  }
}

/**
 * Elimina en lote múltiples archivos físicos obsoletos del bucket `multimedia-candy`.
 * Por qué: se invoca ÚNICAMENTE después de que `sincronizarGaleriaProducto` persiste con éxito
 * las nuevas fotografías, evitando dejar productos sin imagen ante fallos de red.
 *
 * @param {object} supabase Cliente de Supabase.
 * @param {Array<string|null|undefined>} storagePaths Lista de rutas a limpiar en Storage.
 * @returns {Promise<void>}
 */
export async function eliminarArchivosStorageProducto(supabase, storagePaths = []) {
  if (!supabase || !Array.isArray(storagePaths)) return;
  const rutasValidas = [...new Set(storagePaths.filter(p => typeof p === 'string' && p.trim()))];
  if (rutasValidas.length === 0) return;
  try {
    await supabase.storage.from(BUCKET_MULTIMEDIA).remove(rutasValidas);
  } catch {
    // Limpieza best-effort: no revertir una sincronización ya confirmada en BD
  }
}

/**
 * Persiste la galería ordenada de un producto en `tbl_producto_imagenes` y mantiene
 * sincronizada la columna portada `tbl_productos.imagen_url` con la imagen #1.
 *
 * @param {object} supabase Cliente de Supabase.
 * @param {number} idProducto ID numérico en `tbl_productos`.
 * @param {Array<{ url: string, storage_path?: string|null, etiqueta_vista?: string, alt_text?: string }>} imagenes
 * @param {{ nombreDulce?: string, usuarioNombre?: string }} [meta]
 * @returns {Promise<{ portadaUrl: string|null, total: number }>}
 */
export async function sincronizarGaleriaProducto(
  supabase,
  idProducto,
  imagenes = [],
  { nombreDulce = '', usuarioNombre = 'Administrador' } = {}
) {
  const limpias = (imagenes || [])
    .filter(img => img && String(img.url || '').trim())
    .map((img, idx) => ({
      id_producto: idProducto,
      url: String(img.url).trim(),
      storage_path: img.storage_path || null,
      etiqueta_vista: ['frente', 'lado', 'atras', 'detalle'].includes(img.etiqueta_vista)
        ? img.etiqueta_vista
        : idx === 0
        ? 'frente'
        : 'detalle',
      orden: idx + 1,
      es_principal: idx === 0,
      alt_text: img.alt_text || nombreDulce || null,
    }));

  // 1. Limpiar filas previas para evitar colisiones con el índice único parcial `es_principal = true`
  const { error: errDel } = await supabase
    .from('tbl_producto_imagenes')
    .delete()
    .eq('id_producto', idProducto);

  if (errDel) {
    throw new Error(`No se pudo actualizar la galería en BD: ${errDel.message}`);
  }

  // 2. Insertar secuencia ordenada (1..N)
  if (limpias.length > 0) {
    const { error: errIns } = await supabase
      .from('tbl_producto_imagenes')
      .insert(limpias);

    if (errIns) {
      throw new Error(`Error al guardar imágenes en tbl_producto_imagenes: ${errIns.message}`);
    }
  }

  // 3. Sincronizar portada en tbl_productos.imagen_url para compatibilidad con toda la tienda
  const portadaUrl = limpias[0]?.url || null;
  const { error: errUpd } = await supabase
    .from('tbl_productos')
    .update({
      imagen_url: portadaUrl,
      ultima_modificacion_por: usuarioNombre,
      fecha_ultima_modificacion: new Date().toISOString(),
    })
    .eq('id_producto', idProducto);

  if (errUpd) {
    throw new Error(`Error al sincronizar portada en tbl_productos: ${errUpd.message}`);
  }

  // Notifica al instante a pestañas abiertas de la tienda en el mismo navegador (además de Supabase Realtime)
  publicarPingCatalogo('galeria_producto');

  return { portadaUrl, total: limpias.length };
}
