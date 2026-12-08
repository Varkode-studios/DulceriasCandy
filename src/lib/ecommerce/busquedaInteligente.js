/**
 * @module src/lib/ecommerce/busquedaInteligente
 * @description Motor de búsqueda inteligente 100% en cliente (cero dependencias externas)
 * para el catálogo de la Tienda en Línea de Dulcerías Candy (`TiendaCandy.jsx`).
 *
 * Capacidades principales:
 * - Normalización Unicode (minúsculas, remoción de acentos/diacríticos NFD y signos).
 * - Singularización heurística del español (ej. `gomitas` -> `gomita`, `dulces` -> `dulce`, `nueces` -> `nuez`).
 * - Expansión bidireccional de sinónimos de dulcería mexicana (`SINONIMOS_DULCERIA`).
 * - Detección de intenciones comerciales (`oferta`/`descuento` y `nuevo`/`novedad`).
 * - Tolerancia a errores tipográficos mediante distancia de Levenshtein acotada con corte temprano.
 * - Ranking ponderado por jerarquía de campos (nombre > marca > categoría > presentación > descripción)
 *   con bonificación por disponibilidad de stock y relevancia comercial.
 * - Sugerencias de facetas (categorías y marcas), corrector "¿Quisiste decir...?" y resaltado
 *   seguro en segmentos para React sin recurrir a `dangerouslySetInnerHTML`.
 */

/* ============================================================================
 * 1. DICCIONARIOS DE SINÓNIMOS, INTENCIONES Y PALABRAS VACÍAS
 * ========================================================================== */

/**
 * Diccionario editable de sinónimos de dulcería.
 * Cada grupo es bidireccional: buscar cualquiera de los términos expande a sus equivalentes.
 */
export const SINONIMOS_DULCERIA = [
  ['picoso', 'picosito', 'picante', 'chile', 'chilito', 'enchilado', 'chamoy', 'tamarindo'],
  ['acido', 'acidito', 'agrio', 'picafresa'],
  ['bolsita', 'dulcero', 'bolo', 'aguinaldo', 'celofan'],
  ['osito', 'pandita', 'gomita', 'goma'],
  ['fiesta', 'pinata', 'globo', 'vela', 'decoracion', 'cumpleanos'],
  ['chocolate', 'cacao', 'chocolatin', 'bombon', 'trufa'],
  ['caramelo', 'macizo', 'dulce', 'confitado'],
  ['paleta', 'chupeta', 'chupeton'],
  ['cacahuate', 'mazapan', 'palanqueta', 'mani'],
  ['cajeta', 'oblea', 'gloria', 'leche', 'cocada'],
  ['malvavisco', 'bombon', 'nube'],
  ['chicle', 'goma de mascar', 'bubbaloo'],
  ['promo', 'promocion', 'oferta', 'rebaja', 'descuento', 'barato', 'economico'],
  ['nuevo', 'novedad', 'reciente', 'lanzamiento']
];

const INTENCION_OFERTA = new Set([
  'promo', 'promocion', 'oferta', 'rebaja', 'descuento', 'barato', 'economico'
]);

const INTENCION_NUEVO = new Set([
  'nuevo', 'novedad', 'reciente', 'lanzamiento'
]);

const PALABRAS_VACIAS = new Set([
  'de', 'del', 'la', 'las', 'el', 'los', 'un', 'una', 'unos', 'unas',
  'con', 'sin', 'para', 'por', 'en', 'y', 'o', 'a'
]);

/* ============================================================================
 * 2. NORMALIZACIÓN, SINGULARIZACIÓN Y DISTANCIA FUZZY
 * ========================================================================== */

/**
 * Normaliza texto a minúsculas, sin acentos/diacríticos (NFD), ñ -> n,
 * sin signos innecesarios y con espacios colapsados.
 *
 * @param {string|null|undefined} str - Texto de entrada a normalizar.
 * @returns {string} Cadena alfanumérica en minúsculas y sin diacríticos.
 */
export function normalizarTexto(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normaliza singular/plural básico en español (sobre texto ya normalizado).
 * Maneja terminaciones comunes (`-ces` -> `-z`, `-nes/-res/-les/-des/-ses` y `-s` simple).
 *
 * @param {string} palabra - Palabra individual a singularizar.
 * @returns {string} Forma base aproximada en singular.
 */
export function singularizarPalabra(palabra) {
  const w = normalizarTexto(palabra);
  if (w.length <= 3) return w;
  if (w.endsWith('ces') && w.length >= 5) {
    return `${w.slice(0, -3)}z`;
  }
  if (/(?:nes|res|les|des|ses)$/.test(w) && w.length >= 6) {
    return w.slice(0, -2);
  }
  if (w.endsWith('s') && !/(?:ss|is|us)$/.test(w) && w.length >= 4) {
    return w.slice(0, -1);
  }
  return w;
}

// Por qué: se precomputa una sola vez al cargar el módulo en un `Map<string, Set<string>>`
// para que cada búsqueda resuelva sinónimos en O(1) en lugar de recorrer la matriz en cada tecla.
const MAPA_SINONIMOS = (() => {
  const mapa = new Map();
  SINONIMOS_DULCERIA.forEach(grupo => {
    const normGrupo = new Set();
    grupo.forEach(termino => {
      const n = normalizarTexto(termino);
      if (!n) return;
      normGrupo.add(n);
      if (!n.includes(' ')) normGrupo.add(singularizarPalabra(n));
    });
    const lista = [...normGrupo];
    lista.forEach(clave => {
      const existente = mapa.get(clave) || new Set();
      lista.forEach(t => {
        if (t !== clave) existente.add(t);
      });
      mapa.set(clave, existente);
    });
  });
  return mapa;
})();

/**
 * Expande un token normalizado hacia sus sinónimos de dulcería (tanto en forma original como singularizada).
 *
 * @param {string} token - Token ya normalizado.
 * @returns {string[]} Lista de sinónimos equivalentes excluyendo el propio token.
 */
function expandirSinonimos(token) {
  const base = singularizarPalabra(token);
  const res = new Set();
  const s1 = MAPA_SINONIMOS.get(token);
  const s2 = MAPA_SINONIMOS.get(base);
  if (s1) s1.forEach(x => res.add(x));
  if (s2) s2.forEach(x => res.add(x));
  res.delete(token);
  res.delete(base);
  return [...res];
}

/**
 * Define cuántos errores de dedo (ediciones Levenshtein) se toleran según la longitud de la palabra.
 * Palabras muy cortas (<=3) no admiten fuzzy para evitar falsos positivos ruidosos.
 *
 * @param {string} w - Palabra normalizada.
 * @returns {number} Distancia máxima permitida (`0`, `1` o `2`).
 */
function toleranciaParaPalabra(w) {
  if (w.length <= 3) return 0;
  if (w.length <= 6) return 1;
  return 2;
}

/**
 * Calcula la distancia de Levenshtein acotada con corte temprano y memoria O(min(n, m)).
 * Devuelve `maxDist + 1` en cuanto detecta que la distancia inevitablemente excede el límite.
 *
 * @param {string} a - Primera cadena normalizada.
 * @param {string} b - Segunda cadena normalizada.
 * @param {number} maxDist - Umbral máximo de ediciones aceptables.
 * @returns {number} Distancia real si es `<= maxDist`, o `maxDist + 1` si supera el umbral.
 */
export function distanciaLevenshteinAcotada(a, b, maxDist) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb <= maxDist ? lb : maxDist + 1;
  if (lb === 0) return la <= maxDist ? la : maxDist + 1;

  let prev = new Array(lb + 1);
  let curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let minFila = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const costo = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + costo
      );
      curr[j] = val;
      if (val < minFila) minFila = val;
    }
    if (minFila > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

/**
 * Divide un texto previamente normalizado en tokens no vacíos separados por espacio.
 *
 * @param {string} textoNorm - Cadena normalizada.
 * @returns {string[]} Arreglo de palabras.
 */
function palabrasDe(textoNorm) {
  if (!textoNorm) return [];
  return textoNorm.split(' ').filter(Boolean);
}

/**
 * Evalúa la mejor coincidencia de un token dentro de un campo específico del producto
 * siguiendo el orden de precisión: palabra exacta > prefijo > subcadena > fuzzy Levenshtein.
 *
 * @param {string} token - Token de consulta normalizado.
 * @param {string} tokenSing - Forma singularizada del token.
 * @param {string} campoNorm - Texto completo normalizado del campo evaluado.
 * @param {string[]} campoPalabras - Arreglo de palabras del campo.
 * @param {{ exacta: number, prefijo: number, subcadena: number, fuzzy: number }} pesos - Tabla de puntajes del campo.
 * @returns {{ puntos: number, tipo: 'directo'|'fuzzy' }|null} Mejor puntaje hallado o `null` si no coincide.
 */
function evaluarTokenEnCampo(token, tokenSing, campoNorm, campoPalabras, pesos) {
  if (!campoNorm) return null;

  // 1. Coincidencia exacta de palabra o singular
  for (let i = 0; i < campoPalabras.length; i++) {
    const w = campoPalabras[i];
    const ws = singularizarPalabra(w);
    if (w === token || ws === tokenSing) {
      return { puntos: pesos.exacta, tipo: 'directo' };
    }
  }

  // 2. Prefijo de palabra
  for (let i = 0; i < campoPalabras.length; i++) {
    const w = campoPalabras[i];
    const ws = singularizarPalabra(w);
    if (w.startsWith(token) || (tokenSing.length >= 3 && ws.startsWith(tokenSing))) {
      return { puntos: pesos.prefijo, tipo: 'directo' };
    }
  }

  // 3. Subcadena directa (evitar ruido con 1-2 letras en descripciones largas)
  if (token.length >= 3 && (campoNorm.includes(token) || campoNorm.includes(tokenSing))) {
    return { puntos: pesos.subcadena, tipo: 'directo' };
  }

  // 4. Coincidencia fuzzy acotada
  const maxDist = toleranciaParaPalabra(token);
  if (maxDist > 0 && pesos.fuzzy > 0) {
    let mejorDist = maxDist + 1;
    for (let i = 0; i < campoPalabras.length; i++) {
      const w = campoPalabras[i];
      if (w.length < 3) continue;
      const ws = singularizarPalabra(w);
      const d1 = distanciaLevenshteinAcotada(token, w, maxDist);
      const d2 = d1 === 0 ? 0 : distanciaLevenshteinAcotada(tokenSing, ws, maxDist);
      const d = Math.min(d1, d2);
      if (d < mejorDist) mejorDist = d;
      if (mejorDist === 1) break;
    }
    if (mejorDist <= maxDist) {
      return {
        puntos: Math.max(12, pesos.fuzzy - (mejorDist - 1) * 14),
        tipo: 'fuzzy'
      };
    }
  }

  return null;
}

/* ============================================================================
 * 3. BÚSQUEDA PRINCIPAL, FACETAS, CORRECCIÓN Y RESALTADO SEGURO
 * ========================================================================== */

/**
 * Busca productos con soporte multi-palabra (lógica AND sobre tokens significativos),
 * sinónimos de dulcería, plural/singular, intenciones (`oferta`/`nuevo`) y tolerancia a errores de dedo.
 *
 * @param {Array<Object>} productos - Catálogo de productos en memoria de la tienda.
 * @param {string} query - Texto ingresado por el cliente en el buscador.
 * @param {Object} [opciones={}] - Configuración opcional de resolución de campos.
 * @param {function(string): string} [opciones.obtenerNombreCategoria] - Resuelve el nombre legible de una categoría a partir de su `id`.
 * @returns {{ resultados: Array<Object>, total: number, esSoloFuzzy: boolean, hayResultadosDirectos: boolean }} Lista ordenada por relevancia y metadatos de coincidencia.
 */
export function buscarProductosInteligente(productos, query, opciones = {}) {
  const { obtenerNombreCategoria = c => String(c || '') } = opciones;
  const qNorm = normalizarTexto(query);
  if (!qNorm) {
    return { resultados: [], total: 0, esSoloFuzzy: false, hayResultadosDirectos: false };
  }

  const tokensBrutos = palabrasDe(qNorm);
  const tokensFiltrados = tokensBrutos.filter(t => t.length >= 2 || tokensBrutos.length === 1);
  const tokens = tokensFiltrados.filter(t => !PALABRAS_VACIAS.has(t));
  const tokensConsulta = tokens.length > 0 ? tokens : tokensBrutos;

  const coincidencias = [];
  let hayAlgunDirecto = false;

  for (let idx = 0; idx < productos.length; idx++) {
    const p = productos[idx];
    const nomNorm = normalizarTexto(p.nombre);
    const marcaNorm = normalizarTexto(p.marca);
    const catNorm = normalizarTexto(obtenerNombreCategoria(p.cat) || p.cat);
    const uniNorm = normalizarTexto(p.unidad);
    const descNorm = normalizarTexto(p.desc);

    const nomPal = palabrasDe(nomNorm);
    const marcaPal = palabrasDe(marcaNorm);
    const catPal = palabrasDe(catNorm);
    const uniPal = palabrasDe(uniNorm);
    const descPal = palabrasDe(descNorm);

    let scoreTotal = 0;
    let todosCoinciden = true;
    let tuvoDirecto = false;
    let tuvoFuzzy = false;

    // Bonus por frase completa en el nombre
    if (nomNorm === qNorm) {
      scoreTotal += 1200;
      tuvoDirecto = true;
    } else if (nomNorm.startsWith(qNorm)) {
      scoreTotal += 900;
      tuvoDirecto = true;
    } else if (qNorm.length >= 3 && nomNorm.includes(qNorm)) {
      scoreTotal += 520;
      tuvoDirecto = true;
    }

    for (let t = 0; t < tokensConsulta.length; t++) {
      const tok = tokensConsulta[t];
      const tokSing = singularizarPalabra(tok);

      let mejorToken = null;
      const considerar = cand => {
        if (!cand) return;
        if (!mejorToken || cand.puntos > mejorToken.puntos) mejorToken = cand;
      };

      // Jerarquía: nombre > marca > categoría > presentación > descripción
      considerar(
        evaluarTokenEnCampo(tok, tokSing, nomNorm, nomPal, {
          exacta: 340,
          prefijo: 260,
          subcadena: 190,
          fuzzy: 72
        })
      );
      considerar(
        evaluarTokenEnCampo(tok, tokSing, marcaNorm, marcaPal, {
          exacta: 230,
          prefijo: 175,
          subcadena: 130,
          fuzzy: 58
        })
      );
      considerar(
        evaluarTokenEnCampo(tok, tokSing, catNorm, catPal, {
          exacta: 205,
          prefijo: 155,
          subcadena: 115,
          fuzzy: 52
        })
      );
      considerar(
        evaluarTokenEnCampo(tok, tokSing, uniNorm, uniPal, {
          exacta: 130,
          prefijo: 95,
          subcadena: 75,
          fuzzy: 0
        })
      );
      considerar(
        evaluarTokenEnCampo(tok, tokSing, descNorm, descPal, {
          exacta: 90,
          prefijo: 70,
          subcadena: 55,
          fuzzy: 0
        })
      );

      // Intenciones (oferta / nuevo)
      if ((INTENCION_OFERTA.has(tok) || INTENCION_OFERTA.has(tokSing)) && p.antes) {
        considerar({ puntos: 110, tipo: 'directo' });
      }
      if ((INTENCION_NUEVO.has(tok) || INTENCION_NUEVO.has(tokSing)) && p.etiqueta === 'nuevo') {
        considerar({ puntos: 110, tipo: 'directo' });
      }

      // Sinónimos de dulcería (si no hubo coincidencia fuerte directa en nombre)
      if (!mejorToken || mejorToken.tipo === 'fuzzy' || mejorToken.puntos < 140) {
        const sinonimos = expandirSinonimos(tok);
        const campoUnido = `${nomNorm} ${marcaNorm} ${catNorm} ${descNorm}`;
        for (let s = 0; s < sinonimos.length; s++) {
          const sin = sinonimos[s];
          if (campoUnido.includes(sin)) {
            const enPrincipal = nomNorm.includes(sin) || catNorm.includes(sin) || marcaNorm.includes(sin);
            considerar({ puntos: enPrincipal ? 105 : 70, tipo: 'directo' });
            break;
          }
        }
      }

      if (!mejorToken) {
        todosCoinciden = false;
        break;
      }

      scoreTotal += mejorToken.puntos;
      if (mejorToken.tipo === 'directo') tuvoDirecto = true;
      else tuvoFuzzy = true;
    }

    if (!todosCoinciden) continue;

    // Empujón por stock disponible y relevancia comercial en desempates
    const conStock = p.stock === undefined || p.stock > 0;
    if (conStock) scoreTotal += 28;
    if (p.etiqueta === 'top') scoreTotal += 8;
    if (p.antes) scoreTotal += 4;

    if (tuvoDirecto) hayAlgunDirecto = true;
    coincidencias.push({
      producto: p,
      score: scoreTotal,
      esFuzzy: tuvoFuzzy && !tuvoDirecto
    });
  }

  coincidencias.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return String(a.producto.nombre || '').localeCompare(String(b.producto.nombre || ''), 'es');
  });

  return {
    resultados: coincidencias.map(c => c.producto),
    total: coincidencias.length,
    esSoloFuzzy: coincidencias.length > 0 && !hayAlgunDirecto,
    hayResultadosDirectos: hayAlgunDirecto
  };
}

/**
 * Devuelve hasta 4 facetas (categorías o marcas reales con productos existentes)
 * coincidentes con la consulta para mostrar accesos rápidos en el desplegable del buscador.
 *
 * @param {Array<Object>} productos - Catálogo actual de productos.
 * @param {string} query - Texto buscado por el usuario.
 * @param {Array<{ id: string, nombre: string, color?: string }>} [categoriasDisponibles=[]] - Catálogo de categorías activas.
 * @returns {Array<{ tipo: 'categoria'|'marca', id: string, nombre: string, color: string, total: number, score: number }>} Top 4 facetas ordenadas por puntaje y volumen de productos.
 */
export function obtenerCoincidenciasFaceta(productos, query, categoriasDisponibles = []) {
  const qNorm = normalizarTexto(query);
  if (!qNorm || qNorm.length < 2) return [];
  const qSing = singularizarPalabra(qNorm);
  const maxDist = toleranciaParaPalabra(qNorm);
  const sinonimosQ = expandirSinonimos(qNorm);

  const candidatos = [];

  // Categorías con al menos 1 producto
  categoriasDisponibles.forEach(cat => {
    const total = productos.filter(p => p.cat === cat.id).length;
    if (total <= 0) return;
    const nomNorm = normalizarTexto(cat.nombre);
    const nomSing = singularizarPalabra(nomNorm);
    let score = 0;

    if (nomNorm === qNorm || nomSing === qSing) score = 200;
    else if (nomNorm.startsWith(qNorm) || nomSing.startsWith(qSing)) score = 150;
    else if (qNorm.length >= 3 && nomNorm.includes(qNorm)) score = 110;
    else if (sinonimosQ.some(s => nomNorm.includes(s))) score = 95;
    else if (maxDist > 0 && distanciaLevenshteinAcotada(qNorm, nomNorm, maxDist) <= maxDist) {
      score = 65;
    }

    if (score > 0) {
      candidatos.push({
        tipo: 'categoria',
        id: cat.id,
        nombre: cat.nombre,
        color: cat.color || '#EC008C',
        total,
        score
      });
    }
  });

  // Marcas reales presentes en productos
  const mapaMarcas = new Map();
  productos.forEach(p => {
    const m = String(p.marca || '').trim();
    if (!m) return;
    const slug = normalizarTexto(m).replace(/\s+/g, '-');
    if (!slug) return;
    const prev = mapaMarcas.get(slug);
    if (prev) prev.total += 1;
    else mapaMarcas.set(slug, { slug, nombre: m, total: 1 });
  });

  mapaMarcas.forEach(m => {
    const nomNorm = normalizarTexto(m.nombre);
    const nomSing = singularizarPalabra(nomNorm);
    let score = 0;

    if (nomNorm === qNorm || nomSing === qSing) score = 195;
    else if (nomNorm.startsWith(qNorm) || nomSing.startsWith(qSing)) score = 145;
    else if (qNorm.length >= 3 && nomNorm.includes(qNorm)) score = 105;
    else if (maxDist > 0 && distanciaLevenshteinAcotada(qNorm, nomNorm, maxDist) <= maxDist) {
      score = 60;
    }

    if (score > 0) {
      candidatos.push({
        tipo: 'marca',
        id: m.slug,
        nombre: m.nombre,
        color: '#3B0D54',
        total: m.total,
        score
      });
    }
  });

  return candidatos
    .sort((a, b) => b.score - a.score || b.total - a.total)
    .slice(0, 4);
}

/**
 * Sugiere el término real más cercano del catálogo (categorías, marcas o palabras de nombres)
 * para mostrar la leyenda "¿Quisiste decir «...»?" cuando una búsqueda no obtiene coincidencias directas.
 *
 * @param {Array<Object>} productos - Catálogo actual de productos.
 * @param {string} query - Consulta original escrita por el cliente.
 * @param {Array<{ id: string, nombre: string }>} [categoriasDisponibles=[]] - Categorías vigentes.
 * @returns {string|null} Término sugerido con capitalización/acentos reales o `null` si ningún candidato cumple el umbral de similitud.
 */
export function obtenerSugerenciaCorreccion(productos, query, categoriasDisponibles = []) {
  const qNorm = normalizarTexto(query);
  if (!qNorm || qNorm.length < 3) return null;

  const bolsa = new Map();
  const registrar = (textoOriginal, prioridad = 1) => {
    const limpio = String(textoOriginal || '').trim();
    const norm = normalizarTexto(limpio);
    if (!norm || norm.length < 3 || norm === qNorm) return;
    const prev = bolsa.get(norm);
    if (!prev || prioridad > prev.prioridad) {
      bolsa.set(norm, { texto: limpio, norm, prioridad });
    }
  };

  categoriasDisponibles.forEach(c => {
    if (productos.some(p => p.cat === c.id)) registrar(c.nombre, 3);
  });

  productos.forEach(p => {
    if (p.marca) registrar(p.marca, 3);
    if (p.nombre) {
      registrar(p.nombre, 2);
      // Palabras clave individuales del nombre (>= 4 letras)
      String(p.nombre)
        .split(/\s+/)
        .forEach(w => {
          const wLimpia = w.replace(/^[^a-zA-ZáéíóúÁÉÍÓÚñÑ]+|[^a-zA-ZáéíóúÁÉÍÓÚñÑ]+$/g, '');
          if (wLimpia.length >= 4 && !PALABRAS_VACIAS.has(normalizarTexto(wLimpia))) {
            registrar(wLimpia, 2);
          }
        });
    }
  });

  const maxDist = qNorm.length <= 4 ? 1 : qNorm.length <= 8 ? 2 : 3;
  let mejor = null;

  bolsa.forEach(cand => {
    const d = distanciaLevenshteinAcotada(qNorm, cand.norm, maxDist);
    if (d <= maxDist) {
      const ratio = d / Math.max(qNorm.length, cand.norm.length);
      if (ratio > 0.45) return;
      const puntaje = d * 10 - cand.prioridad;
      if (!mejor || puntaje < mejor.puntaje) {
        mejor = { texto: cand.texto, puntaje };
      }
    }
  });

  return mejor ? mejor.texto : null;
}

/**
 * Segmenta un texto en partes seguras para React (`[{ texto, resaltado }]`)
 * sin usar `dangerouslySetInnerHTML`, preservando acentos, diéresis y `ñ` originales.
 *
 * @param {string} texto - Texto original a mostrar (ej. nombre del producto).
 * @param {string} query - Consulta del usuario cuyos términos se resaltarán.
 * @returns {Array<{ texto: string, resaltado: boolean }>} Fragmentos consecutivos listos para renderizar con `<mark>` o `<span>`.
 */
export function segmentarResaltado(texto, query) {
  const original = String(texto || '');
  const qNorm = normalizarTexto(query);
  if (!original || !qNorm) return [{ texto: original, resaltado: false }];

  const tokens = palabrasDe(qNorm)
    .filter(t => t.length >= 2 && !PALABRAS_VACIAS.has(t))
    .map(t => [t, singularizarPalabra(t)])
    .flat()
    .filter((v, i, arr) => v.length >= 2 && arr.indexOf(v) === i)
    .sort((a, b) => b.length - a.length);

  if (tokens.length === 0) return [{ texto: original, resaltado: false }];

  // Mapea cada carácter normalizado a su índice real en el texto original
  const charsNorm = [];
  const mapaIndices = [];
  for (let i = 0; i < original.length; i++) {
    const base = original[i]
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    for (let k = 0; k < base.length; k++) {
      charsNorm.push(base[k]);
      mapaIndices.push(i);
    }
  }

  const textoNormPlano = charsNorm.join('');
  const mascara = new Array(original.length).fill(false);

  tokens.forEach(tok => {
    let inicio = 0;
    while (inicio < textoNormPlano.length) {
      const pos = textoNormPlano.indexOf(tok, inicio);
      if (pos === -1) break;
      const fin = pos + tok.length;
      for (let m = pos; m < fin; m++) {
        const idxOrig = mapaIndices[m];
        if (idxOrig !== undefined) mascara[idxOrig] = true;
      }
      inicio = fin;
    }
  });

  const segmentos = [];
  let actualTexto = '';
  let actualEstado = mascara[0];

  for (let i = 0; i < original.length; i++) {
    if (mascara[i] === actualEstado) {
      actualTexto += original[i];
    } else {
      if (actualTexto) segmentos.push({ texto: actualTexto, resaltado: actualEstado });
      actualTexto = original[i];
      actualEstado = mascara[i];
    }
  }
  if (actualTexto) segmentos.push({ texto: actualTexto, resaltado: actualEstado });

  return segmentos.length > 0 ? segmentos : [{ texto: original, resaltado: false }];
}
