/**
 * @module src/lib/ecommerce/similaresCatalogo
 * @description Motor ligero `O(n)` compartido para recomendar hasta 3 sustitutos disponibles
 * cuando un producto se encuentra agotado (`RN_S08`).
 *
 * Reutilizado tanto en `MiCuentaPanel.jsx` (Favoritos, Listas personalizadas y Volver a pedir)
 * como en `TiendaCandy.jsx` (sustitución explícita desde el drawer del carrito y el resumen
 * de `Finalizar compra`).
 *
 * Optimizado para catálogos de 500+ productos:
 * - Un solo barrido lineal sin Levenshtein ni ordenamiento global del catálogo.
 * - Soporta tanto registros de `catalogoStock` (`MiCuentaPanel`) como de `PRODUCTOS` (`TiendaCandy`).
 */

/** Palabras vacías o de empaque excluidas al puntuar similitud por nombre en un catálogo de 500+ productos. */
const STOPWORDS_DULCERIA = new Set([
  'de', 'la', 'el', 'los', 'las', 'del', 'con', 'sin', 'para', 'por', 'una', 'uno', 'unos', 'unas',
  'en', 'al', 'y', 'o', 'a', 'su', 'sus',
  'gigante', 'mini', 'chico', 'chica', 'grande', 'mediano', 'mediana', 'extra',
  'bolsa', 'caja', 'paquete', 'display', 'exhibidor', 'bote', 'frasco', 'tarro', 'tira',
  'pieza', 'piezas', 'pza', 'pzas', 'gr', 'grs', 'kg', 'ml', 'lt',
  'surtido', 'surtidos', 'surtida', 'surtidas', 'clasico', 'clasicos', 'clasica', 'clasicas',
  'original', 'originales', 'tradicional', 'dulce', 'dulces', 'marca', 'tipo', 'sabor',
]);

/**
 * Normaliza un texto de producto para comparación rápida en `O(n)`:
 * minúsculas, sin acentos/diacríticos ni signos, y espacios colapsados.
 *
 * @param {string} [texto=''] - Cadena original del producto o marca.
 * @returns {string} Texto normalizado sin diacríticos.
 */
export function normalizarTextoSimilares(texto = '') {
  return String(texto)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extrae palabras clave significativas (`>= 3` caracteres, sin stopwords ni números puros)
 * del nombre de un dulce para priorizar coincidencias reales (p. ej. "mazapan" sobre "de la rosa").
 *
 * @param {string} [nombre=''] - Nombre del producto agotado.
 * @returns {string[]} Lista única de palabras clave normalizadas (conservando el orden de aparición).
 */
export function extraerPalabrasClave(nombre = '') {
  const norm = normalizarTextoSimilares(nombre);
  if (!norm) return [];
  const vistas = new Set();
  const resultado = [];
  for (const token of norm.split(' ')) {
    if (token.length < 3 || /^\d+$/.test(token) || STOPWORDS_DULCERIA.has(token)) continue;
    // Normaliza plural simple en español para empatar "gomitas" <-> "gomita" o "mazapanes" <-> "mazapan"
    const raiz =
      token.length > 4 && token.endsWith('es')
        ? token.slice(0, -2)
        : token.length > 3 && token.endsWith('s')
        ? token.slice(0, -1)
        : token;
    if (!vistas.has(raiz)) {
      vistas.add(raiz);
      resultado.push(raiz);
    }
  }
  return resultado;
}

/**
 * Selecciona hasta 3 sustitutos disponibles mediante un recorrido lineal rápido `O(n)`
 * (sin Levenshtein) optimizado para catálogos de 500+ productos (`RN_S08`).
 *
 * Prioridad de relevancia:
 * 1. Coincidencia de palabras clave significativas en el nombre normalizado (con bono al sustantivo principal).
 * 2. Misma marca + misma categoría.
 * 3. Misma categoría + menor diferencia de precio respecto al producto agotado.
 *
 * @param {Object[]} catalogo - Lista de productos (`catalogoStock` o `PRODUCTOS`).
 * @param {Object|null} prodCatalogo - Registro en catálogo del producto agotado (si existe).
 * @param {string} nombreOriginal - Nombre del producto agotado.
 * @param {Set<string>|null} [excluidosSet=null] - Códigos/nombres ya presentes en la lista o carrito para evitar duplicados.
 * @param {number} [precioRef=0] - Precio de referencia si el agotado no existía en catálogo.
 * @returns {Object[]} Arreglo de hasta 3 productos sustitutos con stock disponible (`> 0`).
 */
export function calcularRecomendacionesSimilares(
  catalogo,
  prodCatalogo,
  nombreOriginal,
  excluidosSet = null,
  precioRef = 0
) {
  if (!Array.isArray(catalogo) || catalogo.length === 0) return [];

  const idExcluido = prodCatalogo?.id_producto ?? prodCatalogo?.id_db ?? null;
  const codExcluido = String(prodCatalogo?.codigo_barras ?? prodCatalogo?.id ?? '')
    .trim()
    .toLowerCase();
  const nomExcluidoNorm = normalizarTextoSimilares(
    nombreOriginal || prodCatalogo?.nombre_dulce || prodCatalogo?.nombre || ''
  );
  const catObjetivo = prodCatalogo?.id_categoria ?? prodCatalogo?.cat ?? null;
  const marcaObjetivo = normalizarTextoSimilares(prodCatalogo?.marca || '');
  const precioBase = Number(prodCatalogo?.precio_unitario ?? prodCatalogo?.precio ?? precioRef ?? 0);
  const palabrasClave = extraerPalabrasClave(
    nombreOriginal || prodCatalogo?.nombre_dulce || prodCatalogo?.nombre || ''
  );
  const palabraPrincipal = palabrasClave[0] || '';

  // Top-3 en un solo barrido O(n) sin ordenar todo el catálogo cuando escala a 500+ productos
  const top3 = [];

  for (let i = 0; i < catalogo.length; i += 1) {
    const p = catalogo[i];
    if (!p) continue;

    const stockVal = Number(p.stock_web ?? p.stock ?? 0);
    if (p.disponible === false || p.es_transaccional === false || stockVal <= 0) continue;

    const idCand = p.id_producto ?? p.id_db ?? null;
    if (idExcluido !== null && idCand !== null && idCand === idExcluido) continue;

    const codCand = String(p.codigo_barras ?? p.id ?? '')
      .trim()
      .toLowerCase();
    if (codExcluido && codCand === codExcluido) continue;

    const nomCandNorm = normalizarTextoSimilares(p.nombre_dulce || p.nombre || '');
    if (nomExcluidoNorm && nomCandNorm === nomExcluidoNorm) continue;

    if (
      excluidosSet &&
      ((codCand && excluidosSet.has(codCand)) || (nomCandNorm && excluidosSet.has(nomCandNorm)))
    ) {
      continue;
    }

    let score = 0;

    // 1. Coincidencia de palabras clave significativas en el nombre
    if (palabrasClave.length > 0 && nomCandNorm) {
      let hits = 0;
      for (let k = 0; k < palabrasClave.length; k += 1) {
        if (nomCandNorm.includes(palabrasClave[k])) hits += 1;
      }
      if (hits > 0) {
        score += hits * 1000;
        if (palabraPrincipal && nomCandNorm.includes(palabraPrincipal)) {
          score += 350;
        }
      }
    }

    // 2. Misma marca + misma categoría
    const catCand = p.id_categoria ?? p.cat ?? null;
    const mismaCat = catObjetivo !== null && catCand !== null && catCand === catObjetivo;
    const marcaCand = normalizarTextoSimilares(p.marca || '');
    const mismaMarca = Boolean(marcaObjetivo && marcaCand && marcaCand === marcaObjetivo);

    if (mismaMarca && mismaCat) {
      score += 460;
    } else if (mismaMarca) {
      score += 200;
    }

    // 3. Misma categoría + menor diferencia de precio
    const precioCand = Number(p.precio_unitario ?? p.precio ?? 0);
    const diffPrecio = precioBase > 0 ? Math.abs(precioCand - precioBase) : 0;
    if (mismaCat) {
      score += 240 + Math.max(0, 80 - Math.min(80, Math.round(diffPrecio / 4)));
    } else if (precioBase > 0) {
      score += Math.max(0, 25 - Math.min(25, Math.round(diffPrecio / 10)));
    }

    const entrada = { prod: p, score, diffPrecio };

    // Inserción ordenada en buffer fijo de tamaño 3
    if (top3.length < 3) {
      top3.push(entrada);
      top3.sort((a, b) => b.score - a.score || a.diffPrecio - b.diffPrecio);
    } else {
      const ultimo = top3[2];
      if (
        entrada.score > ultimo.score ||
        (entrada.score === ultimo.score && entrada.diffPrecio < ultimo.diffPrecio)
      ) {
        top3[2] = entrada;
        top3.sort((a, b) => b.score - a.score || a.diffPrecio - b.diffPrecio);
      }
    }
  }

  return top3.map((item) => item.prod);
}
