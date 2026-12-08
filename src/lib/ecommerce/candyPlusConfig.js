/**
 * @module src/lib/ecommerce/candyPlusConfig
 * @description Constantes, validadores de navegación y generadores de contenido dinámico
 * para el programa de lealtad **Candy Plus** y el portal del cliente (`MiCuentaPanel`).
 * Compartido entre la landing informativa `/candy-plus` y la vista de cuenta `/mi-cuenta`.
 *
 * Reglas de negocio reflejadas:
 * - Meta base Candy Plus configurable en `tbl_config_clientes`: 10 pedidos y $5,000 MXN acumulados.
 * - Beneficios combinables con el 5% automático a partir de 5 piezas del mismo producto,
 *   recolección sin costo en 8 sucursales de Puebla, autofacturación CFDI 4.0 y Saldo a Favor
 *   bajo política cero efectivo (`RN_03_03` / `RN_06_02`).
 */

/** Valores predeterminados de Candy Plus usados como respaldo si aún no responde `tbl_config_clientes`. */
export const CONFIG_PLUS_BASE = {
  plus_min_pedidos: 10,
  plus_min_monto: 5000,
  plus_envio_gratis: true,
  plus_envio_gratis_minimo: 400,
  plus_descuento_pct: 0
};

/** Lista blanca de identificadores de sección válidos dentro de `/mi-cuenta` (`MiCuentaPanel`). */
export const SECCIONES_CUENTA_VALIDAS = [
  'inicio',
  'pedidos',
  'plus',
  'saldo',
  'mensajes',
  'reordenar',
  'favoritos',
  'listas',
  'config_inicio',
  'contacto',
  'direcciones',
  'facturacion',
  'pagos',
  'comunicaciones'
];

/**
 * Sanitiza un parámetro de sección (`?sec=` o `?tab=`) contra la lista blanca de `MiCuentaPanel`.
 *
 * @param {string|null|undefined} valor - Nombre de sección recibido por query string o estado.
 * @returns {string} Sección válida o `'inicio'` como respaldo seguro.
 */
export function normalizarSeccionCuenta(valor) {
  const limpio = String(valor || '').trim().toLowerCase();
  return SECCIONES_CUENTA_VALIDAS.includes(limpio) ? limpio : 'inicio';
}

/** Rutas internas explícitamente autorizadas para redirección tras login o acciones de Candy Plus. */
export const RUTAS_RETORNO_PERMITIDAS = [
  '/',
  '/candy-plus',
  '/mi-cuenta',
  '/mi-cuenta?tab=plus',
  '/mi-cuenta?sec=plus'
];

/**
 * Valida que una ruta de retorno sea exclusivamente una ruta interna autorizada.
 *
 * @param {unknown} ruta - Cadena de destino propuesta (ej. desde query params).
 * @param {string} [fallback='/mi-cuenta?tab=plus'] - Destino seguro si la validación falla.
 * @returns {string} Ruta interna segura contenida en `RUTAS_RETORNO_PERMITIDAS` o el `fallback`.
 */
export function validarRutaInternaSegura(ruta, fallback = '/mi-cuenta?tab=plus') {
  if (typeof ruta !== 'string') return fallback;
  const limpia = ruta.trim();
  // Por qué: bloquea redirecciones abiertas (Open Redirect) mediante URLs protocol-relative (`//`), barras invertidas o esquemas (`https:`, `javascript:`).
  if (!limpia.startsWith('/') || limpia.startsWith('//') || limpia.includes('\\')) {
    return fallback;
  }
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(limpia)) return fallback;
  return RUTAS_RETORNO_PERMITIDAS.includes(limpia) ? limpia : fallback;
}

/**
 * Formatea un monto numérico a moneda mexicana (`$1,234.56`).
 *
 * @param {number|string|null|undefined} n - Cantidad numérica en pesos mexicanos.
 * @returns {string} Importe formateado con signo `$` y dos decimales.
 */
export function formatearMXN(n) {
  return '$' + Number(n || 0).toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Normaliza la configuración cruda de `tbl_config_clientes` aplicando respaldos de `CONFIG_PLUS_BASE`
 * y coerción de tipos numéricos/booleanos.
 *
 * @param {Object|null|undefined} raw - Fila proveniente de Supabase o de la API.
 * @returns {{ plus_min_pedidos: number, plus_min_monto: number, plus_envio_gratis: boolean, plus_envio_gratis_minimo: number, plus_descuento_pct: number }} Configuración tipada y segura.
 */
export function normalizarConfigPlus(raw) {
  return {
    plus_min_pedidos: Number(raw?.plus_min_pedidos ?? CONFIG_PLUS_BASE.plus_min_pedidos),
    plus_min_monto: Number(raw?.plus_min_monto ?? CONFIG_PLUS_BASE.plus_min_monto),
    plus_envio_gratis: Boolean(raw?.plus_envio_gratis ?? CONFIG_PLUS_BASE.plus_envio_gratis),
    plus_envio_gratis_minimo: Number(
      raw?.plus_envio_gratis_minimo ?? CONFIG_PLUS_BASE.plus_envio_gratis_minimo
    ),
    plus_descuento_pct: Number(raw?.plus_descuento_pct ?? CONFIG_PLUS_BASE.plus_descuento_pct)
  };
}

/** Estados visuales de demostración para el selector interactivo de la credencial digital en `/candy-plus`. */
export const ESTADOS_TARJETA_PLUS = [
  {
    id: 'estandar',
    etiquetaSelector: 'En progreso',
    nombre: 'Cuenta Dulcerías Candy',
    insignia: 'Inhabilitada',
    subtituloTarjeta: 'Se activará al completar tu meta',
    claveEjemplo: 'CANDY-••••-••••',
    titularEjemplo: 'Tu Nombre',
    pieEjemplo: 'Cuenta activa · En progreso',
    variante: 'bloqueada'
  },
  {
    id: 'plus',
    etiquetaSelector: 'Candy Plus',
    nombre: 'Membresía Candy Plus',
    insignia: 'Habilitada',
    subtituloTarjeta: 'Clave de socio Candy Plus',
    claveEjemplo: 'CANDY-PLUS-2026',
    titularEjemplo: 'Tu Nombre',
    pieEjemplo: 'Miembro Plus · Beneficios activos',
    variante: 'activa'
  }
];

/**
 * Construye las 4 tarjetas de beneficios principales de Candy Plus adaptando montos y textos
 * a los parámetros vigentes en `tbl_config_clientes`.
 *
 * @param {Object|null|undefined} configRaw - Configuración vigente de Candy Plus.
 * @returns {Array<{ id: string, icono: string, tono: string, titulo: string, descripcion: string }>} Lista de beneficios para renderizado en UI.
 */
export function obtenerBeneficiosCandyPlus(configRaw) {
  const cfg = normalizarConfigPlus(configRaw);
  const tieneDescExtra = Number(cfg.plus_descuento_pct) > 0;

  return [
    {
      id: 'envio',
      icono: 'truck',
      tono: 'rosa',
      titulo: cfg.plus_envio_gratis ? 'Envío gratis en Puebla' : 'Recolección gratis en sucursal',
      descripcion: cfg.plus_envio_gratis
        ? `Al desbloquear Candy Plus, tu envío a domicilio en la ciudad de Puebla va sin costo en pedidos desde ${formatearMXN(cfg.plus_envio_gratis_minimo)}.`
        : 'Recoge tus pedidos en línea sin costo adicional en cualquiera de nuestras 8 sucursales de entrega en Puebla.'
    },
    {
      id: 'descuento',
      icono: 'tag',
      tono: 'amarillo',
      titulo: tieneDescExtra
        ? `${cfg.plus_descuento_pct}% de descuento adicional`
        : 'Descuento mayoreo y temporadas',
      descripcion: tieneDescExtra
        ? `Recibes ${cfg.plus_descuento_pct}% de descuento extra sobre el total de tus productos en cada pedido, además del 5% desde 5 piezas.`
        : 'Además del 5% automático desde 5 piezas del mismo producto, obtienes acceso prioritario a temporadas especiales.'
    },
    {
      id: 'credencial',
      icono: 'card',
      tono: 'lila',
      titulo: 'Credencial digital automática',
      descripcion:
        'Consulta tu avance y clave única de socio desde Mi cuenta. Al habilitarse, tus beneficios se aplican solos al finalizar cada compra.'
    },
    {
      id: 'respaldo',
      icono: 'shield',
      tono: 'azul',
      titulo: 'Recolección en 8 sucursales y Saldo a Favor',
      descripcion:
        'Sigue disfrutando recolección gratuita en tienda, autofacturación CFDI 4.0 y protección con Saldo a Favor en garantías de 24 horas.'
    }
  ];
}

/**
 * Genera la tabla comparativa entre la cuenta estándar y la Membresía Candy Plus
 * reflejando dinámicamente las metas y descuentos activos.
 *
 * @param {Object|null|undefined} configRaw - Configuración vigente de Candy Plus.
 * @returns {Array<{ id: string, esPlus: boolean, distintivo: string, titulo: string, requisito: string, descripcion: string, beneficios: string[] }>} Niveles comparativos.
 */
export function obtenerNivelesCandyPlus(configRaw) {
  const cfg = normalizarConfigPlus(configRaw);
  const tieneDescExtra = Number(cfg.plus_descuento_pct) > 0;

  return [
    {
      id: 'estandar',
      esPlus: false,
      distintivo: 'Incluida al registrarte',
      titulo: 'Cuenta Dulcerías Candy',
      requisito: 'Gratis desde tu primera compra en línea',
      descripcion: 'Empiezas a acumular pedidos y monto automáticamente con cada compra confirmada.',
      beneficios: [
        '5% de descuento directo al llevar 5 o más piezas del mismo producto',
        'Recolección sin costo en 8 sucursales autorizadas de Puebla',
        'Envío a domicilio en Puebla por $59.00',
        'Seguimiento de tu progreso hacia Candy Plus en Mi cuenta',
        'Listas personalizadas, favoritos y autofacturación CFDI 4.0'
      ]
    },
    {
      id: 'plus',
      esPlus: true,
      distintivo: 'Nivel desbloqueable',
      titulo: 'Membresía Candy Plus',
      requisito: `Completa ${cfg.plus_min_pedidos} pedidos y ${formatearMXN(cfg.plus_min_monto)} acumulados`,
      descripcion: 'Al cumplir ambos requisitos se habilita tu tarjeta digital y te avisamos en tu buzón de Mensajes.',
      beneficios: [
        cfg.plus_envio_gratis
          ? `Envío gratis a domicilio en Puebla en pedidos desde ${formatearMXN(cfg.plus_envio_gratis_minimo)}`
          : 'Recolección prioritaria sin costo en 8 sucursales de Puebla',
        tieneDescExtra
          ? `${cfg.plus_descuento_pct}% de descuento extra en cada pedido sobre el total de tus productos`
          : 'Acceso prioritario a temporadas especiales + 5% desde 5 piezas por producto',
        'Credencial digital habilitada con clave única de socio y código de barras',
        'Aplicación automática de beneficios al pagar, sin cupones ni trámites',
        'Todos los beneficios de Cuenta Dulcerías Candy, listas, CFDI 4.0 y Saldo a Favor'
      ]
    }
  ];
}

/**
 * Devuelve la guía paso a paso (3 pasos) para desbloquear la credencial Candy Plus.
 *
 * @param {Object|null|undefined} configRaw - Configuración vigente de Candy Plus.
 * @returns {Array<{ numero: string, marcaAgua: string, icono: string, tono: string, titulo: string, descripcion: string }>} Pasos descriptivos.
 */
export function obtenerPasosCandyPlus(configRaw) {
  const cfg = normalizarConfigPlus(configRaw);
  return [
    {
      numero: '01',
      marcaAgua: '1',
      icono: 'user',
      tono: 'rosa',
      titulo: 'Regístrate o inicia sesión',
      descripcion: 'Crea tu cuenta en un minuto con tu nombre, celular y correo para activar tu tarjeta en progreso.'
    },
    {
      numero: '02',
      marcaAgua: '2',
      icono: 'bag',
      tono: 'azul',
      titulo: 'Compra y acumula tu meta',
      descripcion: `Cada pedido confirmado suma hacia los ${cfg.plus_min_pedidos} pedidos y ${formatearMXN(cfg.plus_min_monto)} acumulados.`
    },
    {
      numero: '03',
      marcaAgua: '3',
      icono: 'card',
      tono: 'amarillo',
      titulo: 'Desbloquea y disfruta tu tarjeta',
      descripcion: 'Recibe el aviso en Mensajes, consulta tu credencial en Mi cuenta y aplica tus beneficios automáticamente.'
    }
  ];
}

/**
 * Construye el listado de preguntas frecuentes (FAQ) de Candy Plus sincronizado con los montos
 * mínimos y reglas vigentes en `tbl_config_clientes`.
 *
 * @param {Object|null|undefined} configRaw - Configuración vigente de Candy Plus.
 * @returns {Array<{ pregunta: string, respuesta: string }>} Preguntas y respuestas para el acordeón informativo.
 */
export function obtenerPreguntasCandyPlus(configRaw) {
  const cfg = normalizarConfigPlus(configRaw);
  return [
    {
      pregunta: '¿Tiene algún costo inscribirse a Candy Plus?',
      respuesta:
        'No, es completamente gratis. Solo necesitas crear tu cuenta en Dulcerías Candy y realizar tus compras con sesión iniciada para acumular tu progreso.'
    },
    {
      pregunta: '¿Qué requisitos necesito para habilitar mi tarjeta Candy Plus?',
      respuesta: `Debes acumular ${cfg.plus_min_pedidos} pedidos y ${formatearMXN(cfg.plus_min_monto)} en compras dentro de la tienda en línea. Puedes ver tu avance en cualquier momento desde Mi cuenta › Candy Plus.`
    },
    {
      pregunta: '¿Cómo sé cuándo ya se activó mi membresía?',
      respuesta:
        'En cuanto completas ambos requisitos, tu tarjeta cambia a estado Habilitada con tu clave de socio y recibes una notificación directa en tu buzón de Mensajes dentro de Mi cuenta.'
    },
    {
      pregunta: '¿Cómo se aplica el envío gratis de Candy Plus?',
      respuesta: cfg.plus_envio_gratis
        ? `Una vez habilitada tu membresía, el envío a domicilio dentro de la ciudad de Puebla se descuenta automáticamente al finalizar tu compra en pedidos desde ${formatearMXN(cfg.plus_envio_gratis_minimo)}.`
        : 'Una vez habilitada tu membresía, tus beneficios se aplican automáticamente al finalizar tu compra y siempre puedes recoger sin costo en 8 sucursales.'
    },
    {
      pregunta: '¿Candy Plus se combina con el 5% de descuento desde 5 piezas?',
      respuesta:
        'Sí. El 5% automático al llevar 5 o más piezas del mismo producto aplica para todas las cuentas registradas y se mantiene activo al desbloquear Candy Plus.'
    }
  ];
}
