'use client';

/**
 * @module src/components/ecommerce/TiendaCandy.jsx
 * @description Orquestador principal de la Tienda en Línea pública de **Dulcerías Candy**
 * ("Las de la abejita" — Puebla, Pue., México). Provee el cascarón compartido de navegación,
 * buscador inteligente, carrito lateral, autenticación de compradores, checkout en 3 pasos y
 * sistema global de notificaciones para las rutas `/`, `/candy-plus` y `/mi-cuenta`.
 *
 * Arquitectura híbrida (React + controlador imperativo DOM + Realtime):
 * 1. **Capa React declarativa:**
 *    - Buscador inteligente en el encabezado con historial de búsquedas recientes, sugerencias
 *      por faceta/producto, corrección aproximada ("¿Quisiste decir...?") y navegación por teclado
 *      (`queryBusqueda`, `resultadoSugerencias`, `handleKeyDownBusqueda`).
 *    - Vistas externas montadas dentro del mismo shell: `<CandyPlusLanding />` (`/candy-plus`) y
 *      `<MiCuentaPanel />` (`/mi-cuenta` o `#/cuenta/<seccion>`).
 *    - Host global de avisos `<TiendaToastHost />` acoplado al evento `candy-tienda-aviso`.
 * 2. **Controlador imperativo de catálogo y modales (`useEffect` principal con `AbortController`):**
 *    - Gestiona catálogo filtrado/paginado, mega-menú de categorías y marcas, carrusel de banners,
 *      estantes, ficha de producto (`#/producto/<id>`), carrito lateral, herramienta interactiva
 *      "Llena tu piñata / Arma tus aguinaldos", modal de cuenta (`<dialog id="cuenta">`),
 *      visor interno de documentos legales y checkout en 3 pasos (`<dialog id="pago">`).
 *    - Todos los listeners DOM se registran con `{ signal }` del `AbortController` para garantizar
 *      limpieza determinista en StrictMode y cambios de vista sin duplicar handlers.
 * 3. **Sincronización en vivo con SIGE Candy (`useEffect` Realtime):**
 *    - Suscripción `postgres_changes` (`cambios-erp-tienda`) sobre `tbl_productos`,
 *      `tbl_producto_imagenes`, `tbl_promociones_banners` y `tbl_temporadas`, respaldada por verificación periódica cada
 *      30 s y evento `visibilitychange` para reflejar vigencias, galerías y cambios de stock al instante.
 *
 * Tablas de Supabase y APIs consumidas:
 * - Lectura pública / catálogo: `tbl_productos` (join `tbl_categorias`), `tbl_producto_imagenes`,
 *   `vw_mas_vendidos`, `tbl_temporadas`, `tbl_promociones_banners`, `tbl_config_clientes`.
 * - Compradores y pedidos: `tbl_clientes`, `tbl_pedidos`, `tbl_detalle_pedidos`,
 *   `tbl_movimientos_saldo`, `tbl_metricas_web` (vía `@/lib/ecommerce/metricasWeb`).
 * - Endpoints internos: `POST /api/clientes/registro`, `GET /api/clientes/perfil`,
 *   `PUT /api/clientes/perfil` (sincronización de favoritos/listas).
 *
 * Persistencia local y eventos personalizados:
 * - `localStorage`: `candy_pedido_v2` (carrito), `candy_sesion_v1` (caché sesión comprador),
 *   `candy_entrega_v1` (dirección/sucursal precargada), `candy_pinata_v2`, `candy_aguinaldo_v1`,
 *   `candy_pinata_modo_v1`, `candy_busquedas_recientes_v1`, y llaves por cliente de `listasCliente.js`.
 * - `sessionStorage`: `candy_nav_transicion` (anima transiciones de ruta) y avisos pendientes.
 * - Eventos globales: `candy-tienda-aviso` (`notificarTienda`) y `candy-listas-actualizadas`
 *   (`EVENTO_LISTAS_ACTUALIZADAS`) para mantener corazones sincronizados con `MiCuentaPanel`.
 *
 * Reglas de negocio obligatorias implementadas:
 * - Login forzoso para finalizar compras (`RN_03_02` / `RN_S02`): bloquea compras anónimas.
 * - Catálogo y límites (`RN_02_01` / `RN_S05` / `RN_S08`): tope máximo por artículo, stock `0`
 *   bloqueado ("Agotado") y artículos no transaccionales canalizados a cotización por WhatsApp.
 * - Ahorro automático por volumen: 5% de descuento directo al agregar >= 5 piezas del mismo dulce.
 * - Corte operativo Puebla: **16:30:00 hrs** zona `America/Mexico_City` (`calcularTurnoSurtido`).
 * - Click & Collect (`RN_05_01` / `RN_05_02`): 8 sucursales autorizadas con folio y código QR.
 * - Cobertura de envío: códigos postales de Puebla (`72xxx`) y evaluación automática de Candy Plus
 *   y Saldo a Favor (`RN_03_03` / `tbl_config_clientes`).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import MiCuentaPanel from '@/components/ecommerce/MiCuentaPanel';
import CandyPlusLanding from '@/components/ecommerce/CandyPlusLanding';
import TiendaToastHost from '@/components/ecommerce/TiendaToastHost';
import {
  CANAL_SYNC_CATALOGO,
  CANAL_SYNC_CUENTA_CLIENTE,
  CANAL_SYNC_MARKETING,
  CANAL_SYNC_REABASTECIMIENTO,
  EVENTO_MENSAJES_ACTUALIZADOS,
  limpiarColaToasts,
  notificarMensajesActualizados,
  notificarStockActualizado,
  notificarTienda,
  publicarPingCuentaCliente
} from '@/lib/ecommerce/notificacionesTienda';
import { calcularRecomendacionesSimilares } from '@/lib/ecommerce/similaresCatalogo';
import { obtenerEstadoStock } from '@/lib/ecommerce/stockEstado';
import {
  filtrarReabastecimientosParaToast,
  limpiarEstadoReabastecimientoSesion,
  registrarReabastecimientosMostrados
} from '@/lib/ecommerce/reabastecimientoCliente';
import {
  buscarProductosInteligente,
  normalizarTexto,
  obtenerCoincidenciasFaceta,
  obtenerSugerenciaCorreccion,
  segmentarResaltado
} from '@/lib/ecommerce/busquedaInteligente';
import {
  CONFIG_PLUS_BASE,
  normalizarConfigPlus,
  normalizarSeccionCuenta,
  validarRutaInternaSegura
} from '@/lib/ecommerce/candyPlusConfig';
import {
  EVENTO_LISTAS_ACTUALIZADAS,
  alternarFavoritoCliente,
  guardarListasCliente,
  leerListasCliente
} from '@/lib/ecommerce/listasCliente';
import {
  registrarMetricaWeb,
  registrarVisitaUnica,
  registrarVistaProductoUnica
} from '@/lib/ecommerce/metricasWeb';

const LLAVE_RECIENTES_BUSQUEDA = 'candy_busquedas_recientes_v1';
const MAX_RECIENTES_BUSQUEDA = 6;
const ATAJOS_BUSQUEDA_BASE = ['Gomitas', 'Chocolates', 'Ricolino', 'Vero', 'Mazapán', 'Piñatas'];

/* ─────────── HELPERS PUROS DEL BUSCADOR INTELIGENTE ─────────── */

/**
 * Recupera y deduplica el historial de búsquedas recientes guardado en `localStorage`.
 *
 * @returns {string[]} Hasta `MAX_RECIENTES_BUSQUEDA` (6) términos únicos limpios.
 */
function leerRecientesStorage() {
  try {
    const raw = localStorage.getItem(LLAVE_RECIENTES_BUSQUEDA);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    const vistos = new Set();
    const limpias = [];
    arr.forEach(item => {
      const t = String(item || '').replace(/\s+/g, ' ').trim();
      const k = normalizarTexto(t);
      if (k && !vistos.has(k)) {
        vistos.add(k);
        limpias.push(t);
      }
    });
    return limpias.slice(0, MAX_RECIENTES_BUSQUEDA);
  } catch (_) {
    return [];
  }
}

/**
 * Persiste en `localStorage` la lista recortada de términos buscados recientemente.
 *
 * @param {string[]} lista - Términos ordenados del más reciente al más antiguo.
 */
function guardarRecientesStorage(lista) {
  try {
    localStorage.setItem(LLAVE_RECIENTES_BUSQUEDA, JSON.stringify(lista.slice(0, MAX_RECIENTES_BUSQUEDA)));
  } catch (_) {}
}

/**
 * Resuelve la imagen miniatura a mostrar en el panel desplegable del buscador,
 * cayendo en la imagen de la categoría o en `/img/ICONO.png` si el producto no tiene foto.
 *
 * @param {Object} p - Objeto producto del catálogo en memoria.
 * @param {Object[]} [categorias=[]] - Lista de categorías disponibles con su imagen base.
 * @returns {string} Ruta o URL lista para el atributo `src`.
 */
function resolverImgBusqueda(p, categorias = []) {
  const cat = categorias.find(c => c.id === p.cat);
  const raw = p.img || cat?.img || '/img/ICONO.png';
  if (raw.startsWith('http') || raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('/')) {
    return raw;
  }
  return `/${raw}`;
}

/**
 * Formatea un precio numérico con separador de miles y dos decimales para sugerencias del buscador.
 *
 * @param {number|string} n - Precio unitario.
 * @returns {string} Cadena con prefijo `$` (ej. `$120.00`).
 */
function formatearPrecioBusqueda(n) {
  return '$' + Number(n || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// TODO: reemplazar por textos legales definitivos aprobados por el cliente
const TEXTOS_LEGALES_BORRADOR = {
  terminos: {
    titulo: 'Términos y Condiciones',
    version: 'borrador-v0.1',
    aviso: 'Contenido provisional en revisión legal por Dulcerías Candy. No constituye la versión definitiva.',
    secciones: [
      {
        titulo: '1. Envíos en Puebla y recolección en sucursales',
        texto: 'Realizamos entregas a domicilio dentro de la ciudad de Puebla (sujetas a cobertura de código postal) y recolección sin costo en nuestras 8 sucursales autorizadas. Los pedidos confirmados antes de las 4:30 PM se programan para surtido el mismo día hábil; los posteriores pasan al siguiente turno hábil.'
      },
      {
        titulo: '2. Precios y descuento automático del 5%',
        texto: 'Todos los precios publicados están expresados en pesos mexicanos (MXN) e incluyen impuestos aplicables. Al agregar 5 o más piezas del mismo producto al carrito, se aplica automáticamente un 5% de descuento directo sobre esa partida. Las promociones y cupones en línea son exclusivos para compra en tienda virtual y no son acumulables en tiendas físicas.'
      },
      {
        titulo: '3. Membresía Candy Plus',
        texto: 'Tu cuenta acumula automáticamente pedidos confirmados y monto de compra hacia la meta vigente de Candy Plus. Al cumplir ambos requisitos, se habilita tu tarjeta digital con beneficios automáticos como envío gratis en Puebla a partir del monto mínimo vigente y acceso prioritario a temporadas especiales.'
      },
      {
        titulo: '4. Cambios, devoluciones y Saldo a Favor',
        texto: 'Cualquier incidencia por daño, faltante o caducidad debe reportarse dentro de las primeras 24 horas naturales posteriores a la entrega con evidencia fotográfica. Conforme a la política vigente, no se realizan reembolsos en efectivo; las soluciones aprobadas se otorgan mediante reposición de producto o abono en Saldo a Favor.'
      },
      {
        titulo: '5. Autofacturación CFDI 4.0',
        texto: 'Puedes registrar y actualizar tus datos fiscales (RFC, razón social, régimen fiscal, uso de CFDI y código postal fiscal) desde tu portal Mi cuenta para generar tus facturas electrónicas CFDI 4.0 dentro del periodo correspondiente.'
      }
    ]
  },
  privacidad: {
    titulo: 'Aviso de Privacidad',
    version: 'borrador-v0.1',
    aviso: 'Contenido provisional en revisión legal por Dulcerías Candy. No constituye la versión definitiva.',
    secciones: [
      {
        titulo: '1. Responsable del tratamiento',
        texto: 'Dulcerías Candy, con domicilio operativo en la ciudad de Puebla, Puebla, México, es responsable del uso y protección de los datos personales que nos proporcionas al crear tu cuenta y realizar compras en nuestra tienda en línea.'
      },
      {
        titulo: '2. Datos personales que recabamos',
        texto: 'Para gestionar tu cuenta y pedidos recabamos nombre completo, correo electrónico, número celular, dirección de entrega o sucursal de recolección y, de forma opcional cuando solicites factura, tus datos fiscales CFDI 4.0. Los datos de pago con tarjeta no se almacenan en texto plano en tu expediente.'
      },
      {
        titulo: '3. Finalidades del tratamiento',
        texto: 'Utilizamos tus datos para validar tu identidad, procesar y surtir tus pedidos, emitir comprobantes, administrar tu progreso de Candy Plus y Saldo a Favor, y atender garantías. Únicamente si marcas la casilla opcional correspondiente, podremos enviarte promociones y avisos de temporada por WhatsApp.'
      },
      {
        titulo: '4. Derechos ARCO y revocación',
        texto: 'En todo momento puedes ejercer tus derechos de Acceso, Rectificación, Cancelación u Oposición (ARCO), así como revocar tu consentimiento para comunicaciones promocionales, actualizando tus preferencias en Mi cuenta o escribiéndonos a administracion@dulceriascandy.com.'
      },
      {
        titulo: '5. Contacto y cambios al aviso',
        texto: 'Para dudas sobre el tratamiento de tus datos personales puedes comunicarte al correo administracion@dulceriascandy.com o a través de nuestro canal oficial de atención por WhatsApp. Cualquier actualización será publicada en esta misma sección.'
      }
    ]
  }
};

/**
 * Componente contenedor principal de la Tienda en Línea de Dulcerías Candy.
 *
 * Renderiza el encabezado global, barra de categorías, contenido principal según `vistaInicial`
 * (tienda/catálogo, `/candy-plus` o `/mi-cuenta`), pie de página, carrito lateral y modales
 * nativos `<dialog>` para autenticación y checkout.
 *
 * @param {Object} [props]
 * @param {'tienda'|'candy-plus'|'cuenta'} [props.vistaInicial='tienda'] - Vista raíz a montar dentro del shell compartido.
 * @param {string} [props.seccionCuentaInicial='inicio'] - Sección inicial del portal `MiCuentaPanel` cuando `vistaInicial === 'cuenta'`.
 * @returns {JSX.Element} Experiencia completa de la Tienda en Línea.
 */
export default function TiendaCandy({ vistaInicial = 'tienda', seccionCuentaInicial = 'inicio' } = {}) {
  const esVistaCandyPlus = vistaInicial === 'candy-plus';
  const esVistaCuenta = vistaInicial === 'cuenta';
  const esVistaExterna = esVistaCandyPlus || esVistaCuenta;
  const pathname = usePathname();
  const nextRouter = useRouter();
  const nextRouterRef = useRef(nextRouter);
  const sincronizarRef = useRef(null);
  const refrescarCuentaClienteRef = useRef(null);
  const refrescarMarketingRef = useRef(null);
  const actualizarNavRef = useRef(null);
  const timerTransicionCatRef = useRef(null);
  const timerBarraProgresoRef = useRef(null);
  const timerScrollCatRef = useRef(null);
  const timerFailsafeNavRef = useRef(null);
  const timerEntradaRutaRef = useRef(null);
  const prevFavCountRef = useRef(null);
  const timerFavPopRef = useRef(null);
  const timerCartPopRef = useRef(null);
  const verificandoSesionRef = useRef(true);
  const redirigiendoPlusRef = useRef(false);
  const productoFichaActivoRef = useRef(null);
  const firmaFichaActivaRef = useRef('');
  const refrescoMensajesEnVueloRef = useRef(false);
  const stockEnVueloRef = useRef(false);
  const [seccionCuenta, setSeccionCuenta] = useState(() =>
    esVistaCuenta ? normalizarSeccionCuenta(seccionCuentaInicial) : null
  );
  const [verificandoSesionPlus, setVerificandoSesionPlus] = useState(true);
  const [usuarioPlusEstado, setUsuarioPlusEstado] = useState(null);
  const [configPlusEstado, setConfigPlusEstado] = useState(() => ({ ...CONFIG_PLUS_BASE }));
  const [redirigiendoPlus, setRedirigiendoPlus] = useState(false);
  const [aceptoTerminosCrear, setAceptoTerminosCrear] = useState(false);
  const [enviandoCrear, setEnviandoCrear] = useState(false);
  const accionesCuentaRef = useRef({
    agregarAlCarrito: null,
    actualizarUsuario: null,
    cerrarSesion: null,
    verMiTarjetaPlus: null
  });
  const [queryBusqueda, setQueryBusqueda] = useState('');
  const [sugAbierto, setSugAbierto] = useState(false);
  const [sugIndiceActivo, setSugIndiceActivo] = useState(-1);
  const [recientesBusqueda, setRecientesBusqueda] = useState([]);
  const [datosBusqueda, setDatosBusqueda] = useState({ productos: [], categorias: [] });
  const sugAbiertoRef = useRef(false);
  const inputBusquedaRef = useRef(null);
  const sugPanelRef = useRef(null);
  const accionesBusquedaRef = useRef({
    cerrarMenusExternos: null,
    aplicarTextoEnVivo: null,
    ejecutarBusquedaConfirmada: null,
    abrirProducto: null,
    seleccionarFaceta: null,
    limpiarTextoEnCatalogo: null
  });

  /* ─────────── CONTROLADORES REACT DEL BUSCADOR INTELIGENTE ─────────── */

  /**
   * Registra un término en el historial local de búsquedas evitando duplicados normalizados.
   *
   * @param {string} termino - Texto buscado o nombre de faceta/producto seleccionado.
   */
  const registrarRecienteReact = (termino) => {
    const t = String(termino || '').replace(/\s+/g, ' ').trim();
    const clave = normalizarTexto(t);
    if (!clave) return;
    setRecientesBusqueda(prev => {
      const base = prev.length > 0 ? prev : leerRecientesStorage();
      const siguiente = [t, ...base.filter(x => normalizarTexto(x) !== clave)].slice(0, MAX_RECIENTES_BUSQUEDA);
      guardarRecientesStorage(siguiente);
      return siguiente;
    });
  };

  const eliminarRecienteReact = (claveNorm) => {
    setRecientesBusqueda(prev => {
      const siguiente = prev.filter(x => normalizarTexto(x) !== claveNorm);
      guardarRecientesStorage(siguiente);
      return siguiente;
    });
  };

  const borrarTodosRecientesReact = () => {
    try {
      localStorage.removeItem(LLAVE_RECIENTES_BUSQUEDA);
    } catch (_) {}
    setRecientesBusqueda([]);
  };

  const cerrarSugReact = () => {
    sugAbiertoRef.current = false;
    setSugAbierto(false);
    setSugIndiceActivo(-1);
  };

  const abrirSugReact = () => {
    accionesBusquedaRef.current.cerrarMenusExternos?.();
    sugAbiertoRef.current = true;
    setSugAbierto(true);
    setSugIndiceActivo(-1);
  };

  const confirmarBusquedaReact = (termino) => {
    const textoQ = String(termino || '').replace(/\s+/g, ' ').trim();
    if (textoQ) registrarRecienteReact(textoQ);
    setQueryBusqueda(textoQ);
    cerrarSugReact();
    accionesBusquedaRef.current.ejecutarBusquedaConfirmada?.(textoQ);
  };

  const aplicarSugerenciaBorradorReact = (termino) => {
    const textoQ = String(termino || '').replace(/\s+/g, ' ').trim();
    if (!textoQ) return;
    setQueryBusqueda(textoQ);
    setSugIndiceActivo(-1);
    sugAbiertoRef.current = true;
    setSugAbierto(true);
    inputBusquedaRef.current?.focus({ preventScroll: true });
    accionesBusquedaRef.current.aplicarTextoEnVivo?.(textoQ);
  };

  const seleccionarProductoSugReact = (producto) => {
    const terminoGuardar = queryBusqueda.trim() || producto?.nombre || '';
    if (terminoGuardar) registrarRecienteReact(terminoGuardar);
    cerrarSugReact();
    accionesBusquedaRef.current.abrirProducto?.(producto.id);
  };

  const seleccionarFacetaSugReact = (faceta) => {
    if (faceta?.nombre) registrarRecienteReact(faceta.nombre);
    setQueryBusqueda('');
    cerrarSugReact();
    accionesBusquedaRef.current.seleccionarFaceta?.(faceta);
  };

  const handleLimpiarBusquedaReact = () => {
    setQueryBusqueda('');
    setSugIndiceActivo(-1);
    accionesBusquedaRef.current.limpiarTextoEnCatalogo?.();
    inputBusquedaRef.current?.focus({ preventScroll: true });
    abrirSugReact();
  };

  /**
   * Calcula de forma memoizada el contenido del panel de autocompletado del buscador:
   * - Sin consulta (`modo: 'vacio'`): búsquedas recientes + atajos frecuentes con stock real.
   * - Con consulta (`modo: 'resultados'`): sugerencia ortográfica ("¿Quisiste decir...?"),
   *   facetas (categorías/marcas), top 6 productos y arreglo lineal `opcionesTeclado` para
   *   navegación accesible con flechas y Enter.
   */
  const resultadoSugerencias = useMemo(() => {
    const qTrim = queryBusqueda.trim();
    const { productos, categorias } = datosBusqueda;
    const obtenerNombreCat = (catId) => {
      const c = categorias.find(x => x.id === catId);
      return c ? c.nombre : String(catId || '');
    };

    const productosConStock = productos.filter(p => p.stock === undefined || p.stock > 0);
    const vistosFrec = new Set();
    const frecuentes = [];
    const intentarFrecuente = (txt) => {
      const t = String(txt || '').replace(/\s+/g, ' ').trim();
      const k = normalizarTexto(t);
      if (!k || vistosFrec.has(k) || frecuentes.length >= 6) return;
      if (buscarProductosInteligente(productosConStock, t, { obtenerNombreCategoria: obtenerNombreCat }).total > 0) {
        vistosFrec.add(k);
        frecuentes.push(t);
      }
    };

    ATAJOS_BUSQUEDA_BASE.forEach(intentarFrecuente);
    if (frecuentes.length < 6) {
      categorias.forEach(c => intentarFrecuente(c.nombre));
    }
    if (frecuentes.length < 6) {
      productosConStock.forEach(p => {
        if (p.marca) intentarFrecuente(p.marca);
      });
    }

    if (!qTrim) {
      const opcionesTeclado = [];
      recientesBusqueda.forEach((r, idx) => {
        opcionesTeclado.push({ id: `sug-opt-rec-${idx}`, tipo: 'reciente', texto: r });
      });
      frecuentes.forEach((f, idx) => {
        opcionesTeclado.push({ id: `sug-opt-frec-${idx}`, tipo: 'frecuente', texto: f });
      });
      return {
        modo: 'vacio',
        qTrim: '',
        recientes: recientesBusqueda,
        frecuentes,
        facetas: [],
        productosTop: [],
        total: 0,
        esSoloFuzzy: false,
        hayResultadosDirectos: false,
        sugerencia: null,
        opcionesTeclado,
        obtenerNombreCat
      };
    }

    const res = buscarProductosInteligente(productos, qTrim, {
      obtenerNombreCategoria: obtenerNombreCat
    });
    const facetas = obtenerCoincidenciasFaceta(productos, qTrim, categorias);
    const productosTop = res.resultados.slice(0, 6);
    const sugerencia = !res.hayResultadosDirectos
      ? obtenerSugerenciaCorreccion(productos, qTrim, categorias)
      : null;

    const opcionesTeclado = [];
    if (sugerencia) {
      opcionesTeclado.push({ id: 'sug-opt-dym', tipo: 'sugerencia', texto: sugerencia });
    }
    facetas.forEach((fac, idx) => {
      opcionesTeclado.push({ id: `sug-opt-fac-${idx}`, tipo: 'faceta', faceta: fac });
    });
    productosTop.forEach((prod, idx) => {
      opcionesTeclado.push({ id: `sug-opt-prod-${idx}`, tipo: 'producto', producto: prod });
    });
    if (res.total > 0) {
      opcionesTeclado.push({ id: 'sug-opt-ver-todos', tipo: 'ver-todos', texto: qTrim });
    } else {
      frecuentes.forEach((f, idx) => {
        opcionesTeclado.push({ id: `sug-opt-frec-${idx}`, tipo: 'frecuente', texto: f });
      });
    }

    return {
      modo: 'resultados',
      qTrim,
      recientes: recientesBusqueda,
      frecuentes,
      facetas,
      productosTop,
      total: res.total,
      esSoloFuzzy: res.esSoloFuzzy,
      hayResultadosDirectos: res.hayResultadosDirectos,
      sugerencia,
      opcionesTeclado,
      obtenerNombreCat
    };
  }, [queryBusqueda, datosBusqueda, recientesBusqueda]);

  const handleInputBusquedaChange = (e) => {
    const val = e.target.value;
    setQueryBusqueda(val);
    setSugIndiceActivo(-1);
    if (!sugAbiertoRef.current) {
      accionesBusquedaRef.current.cerrarMenusExternos?.();
      sugAbiertoRef.current = true;
      setSugAbierto(true);
    }
    accionesBusquedaRef.current.aplicarTextoEnVivo?.(val);
  };

  /**
   * Maneja accesibilidad por teclado dentro del buscador (`ArrowDown`, `ArrowUp`, `Escape` y `Enter`),
   * ciclando sobre `resultadoSugerencias.opcionesTeclado` y ejecutando la acción correspondiente.
   *
   * @param {React.KeyboardEvent<HTMLInputElement>} e - Evento de teclado del input buscador.
   */
  const handleKeyDownBusqueda = (e) => {
    const opts = resultadoSugerencias.opcionesTeclado;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!sugAbiertoRef.current) {
        abrirSugReact();
        if (opts.length > 0) setSugIndiceActivo(0);
      } else if (opts.length > 0) {
        setSugIndiceActivo(prev => (prev + 1) % opts.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!sugAbiertoRef.current) {
        abrirSugReact();
        if (opts.length > 0) setSugIndiceActivo(opts.length - 1);
      } else if (opts.length > 0) {
        setSugIndiceActivo(prev => (prev <= 0 ? opts.length - 1 : prev - 1));
      }
      return;
    }
    if (e.key === 'Escape') {
      if (sugAbiertoRef.current) {
        e.preventDefault();
        cerrarSugReact();
      }
      inputBusquedaRef.current?.blur();
      return;
    }
    if (e.key === 'Enter' && sugAbiertoRef.current && sugIndiceActivo >= 0 && opts[sugIndiceActivo]) {
      e.preventDefault();
      const sel = opts[sugIndiceActivo];
      if (sel.tipo === 'producto') seleccionarProductoSugReact(sel.producto);
      else if (sel.tipo === 'faceta') seleccionarFacetaSugReact(sel.faceta);
      else if (sel.tipo === 'sugerencia') aplicarSugerenciaBorradorReact(sel.texto);
      else confirmarBusquedaReact(sel.texto);
    }
  };

  useEffect(() => {
    if (!sugAbierto || sugIndiceActivo < 0) return;
    const panel = sugPanelRef.current;
    const opt = resultadoSugerencias.opcionesTeclado[sugIndiceActivo];
    if (!panel || !opt) return;
    const el = document.getElementById(opt.id);
    if (!el) return;
    const panelRect = panel.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const margen = 10;
    if (elRect.top < panelRect.top + margen) {
      panel.scrollTop -= (panelRect.top + margen) - elRect.top;
    } else if (elRect.bottom > panelRect.bottom - margen) {
      panel.scrollTop += elRect.bottom - (panelRect.bottom - margen);
    }
  }, [sugAbierto, sugIndiceActivo, resultadoSugerencias.opcionesTeclado]);

  useEffect(() => {
    nextRouterRef.current = nextRouter;
  }, [nextRouter]);

  // Por qué: cada cambio de ruta en Next.js cierra menús desplegables, drawers, overlay
  // y dropdowns del DOM imperativo para evitar estados huérfanos entre `/`, `/candy-plus` y `/mi-cuenta`.
  useEffect(() => {
    redirigiendoPlusRef.current = false;
    sugAbiertoRef.current = false;
    if (timerFailsafeNavRef.current) {
      clearTimeout(timerFailsafeNavRef.current);
      timerFailsafeNavRef.current = null;
    }
    const resetTimer = setTimeout(() => {
      setRedirigiendoPlus(false);
      setSugAbierto(false);
      setSugIndiceActivo(-1);
      if (esVistaCuenta) {
        setSeccionCuenta(normalizarSeccionCuenta(seccionCuentaInicial));
      }
    }, 0);

    document.getElementById('catnav-dd-panel')?.classList.remove('abierto');
    document.getElementById('catnav-overlay')?.classList.remove('abierto');
    document.getElementById('catnav-dd-btn')?.classList.remove('abierto');
    document.getElementById('catnav-dd-btn')?.setAttribute('aria-expanded', 'false');
    document.getElementById('orden-wrap')?.classList.remove('abierto');
    const carritoEl = document.getElementById('carrito');
    if (carritoEl) {
      carritoEl.classList.remove('abierto');
      carritoEl.setAttribute('aria-hidden', 'true');
      carritoEl.inert = true;
    }
    const veloEl = document.getElementById('velo');
    if (veloEl) {
      veloEl.classList.remove('abierto');
      veloEl.setAttribute('aria-hidden', 'true');
    }
    const ddCuenta = document.getElementById('cuenta-dropdown');
    if (ddCuenta) ddCuenta.hidden = true;
    document.body.style.overflow = '';
    actualizarNavRef.current?.();

    return () => clearTimeout(resetTimer);
  }, [pathname, esVistaCuenta, seccionCuentaInicial]);

  /* ═══════════════════════════════════════════════════════════════════════════
     CONTROLADOR PRINCIPAL DE TIENDA (CATÁLOGO, FAVORITOS, CARRITO, PIÑATA,
     AUTH CLIENTE, CHECKOUT 3 PASOS Y SINCRONIZACIÓN CON SUPABASE)
     Por qué: se encapsula con `AbortController` para registrar todos los eventos
     DOM con `{ signal }` y limpiarlos atómicamente al desmontar o cambiar de vista.
     ═══════════════════════════════════════════════════════════════════════════ */
  useEffect(() => {
    const ac = new AbortController();
    const { signal } = ac;
    const supabase = createClient();

    const CONFIG = {
      whatsapp: '522214349590',
      costoEnvio: 59,
      piezasParaDescuento: 5,
      descuentoPorProducto: 0.05,
      porPagina: 24
    };

    const CATEGORIAS = [
      { id:'gomitas',    nombre:'Gomitas',    img:'/img/Gomita.png',            color:'#EC008C' },
      { id:'chocolates', nombre:'Chocolates', img:'/img/Chocolate.png',         color:'#8B5E3C' },
      { id:'caramelos',  nombre:'Caramelos',  img:'/img/Caramelo.png',          color:'#F7941D' },
      { id:'paletas',    nombre:'Paletas',    img:'/img/Paleta.png',            color:'#0085CA' },
      { id:'enchilados', nombre:'Enchilados', img:'/img/Caramelo_enchilado.png',color:'#E63329' },
      { id:'fiesta',     nombre:'Fiesta',     img:'/img/Fiesta.png',            color:'#00A650' }
    ];
    const PALETA_CATS_EXTRA = ['#EC008C', '#7A1E86', '#0085CA', '#F7941D', '#00A650', '#E63329', '#8B5E3C'];
    const ACENTOS_CAT = {
      pinateria: 'piñatería',
      pinatas: 'piñatas',
      pinata: 'piñata',
      acidos: 'ácidos',
      acido: 'ácido',
      azucar: 'azúcar',
      confiteria: 'confitería',
      dulceria: 'dulcería',
      dulcerias: 'dulcerías',
      navideno: 'navideño',
      navidenos: 'navideños',
      navidena: 'navideña',
      navidenas: 'navideñas',
      dia: 'día',
      ninos: 'niños',
      nino: 'niño',
      basico: 'básico',
      basicos: 'básicos',
      clasico: 'clásico',
      clasicos: 'clásicos',
      economico: 'económico',
      mexico: 'México',
      reposteria: 'repostería',
      panaderia: 'panadería',
      articulos: 'artículos',
      articulo: 'artículo',
      plastico: 'plástico',
      plasticos: 'plásticos',
      decoracion: 'decoración',
      promocion: 'promoción',
      promociones: 'promociones',
      linea: 'línea'
    };
    const formatearSlugCat = slug => {
      const limpio = String(slug || '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (!limpio) return 'Categoría';
      return limpio
        .split(' ')
        .map((w, idx) => {
          const low = w.toLowerCase();
          const corregida = ACENTOS_CAT[low] || low;
          return idx === 0
            ? corregida.charAt(0).toUpperCase() + corregida.slice(1)
            : corregida;
        })
        .join(' ');
    };
    const colorCat = id => {
      const base = CATEGORIAS.find(c => c.id === id);
      if (base?.color) return base.color;
      const str = String(id || '');
      let h = 0;
      for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
      return PALETA_CATS_EXTRA[h % PALETA_CATS_EXTRA.length] || 'var(--marca)';
    };

    const RANGOS = [
      { id:'r1', nombre:'Hasta $50',    min:0,   max:50 },
      { id:'r2', nombre:'$50 a $100',   min:50,  max:100 },
      { id:'r3', nombre:'$100 a $200',  min:100, max:200 },
      { id:'r4', nombre:'Más de $200',  min:200, max:Infinity }
    ];

    const PRODUCTOS_BASE = [
      {id:'gom-01',nombre:'Ositos de goma frutales',marca:'Ricolino',unidad:'Bolsa 1 kg',precio:85,antes:99,cat:'gomitas',etiqueta:'top',piezas:200,stock:50,tope:20,desc:'Gomitas suaves de cinco sabores. Las que nunca fallan en una piñata ni en el mostrador.'},
      {id:'gom-02',nombre:'Gusanos ácidos surtidos',marca:'Ricolino',unidad:'Bolsa 500 g',precio:45,cat:'gomitas',piezas:70,stock:40,tope:20,desc:'Azúcar ácida por fuera, gomita por dentro. Favoritos de quienes ya se cansaron del dulce simple.'},
      {id:'gom-03',nombre:'Tiburones de goma',marca:'Ricolino',unidad:'Bolsa 1 kg',precio:85,cat:'gomitas',piezas:120,stock:30,tope:20,desc:'Clásico azul y blanco. Se venden solos en bolsitas de fiesta infantil.'},
      {id:'gom-04',nombre:'Aros de manzana verde',marca:'Ricolino',unidad:'Bolsa 500 g',precio:48,cat:'gomitas',piezas:90,stock:30,tope:20,desc:'Aros de gomita con azúcar. El que más rota de toda la línea.'},
      {id:'gom-05',nombre:'Gomitas de panditas',marca:'Ricolino',unidad:'Bolsa 1 kg',precio:88,cat:'gomitas',piezas:210,stock:40,tope:20,desc:'Los ositos de siempre, en presentación de kilo para fiesta.'},
      {id:'gom-06',nombre:'Bocaditos de fruta',marca:'La Perla',unidad:'Bolsa 500 g',precio:52,cat:'gomitas',etiqueta:'nuevo',piezas:80,stock:25,tope:20,desc:'Gomita con relleno suave de fruta. Presentación nueva en la casa.'},
      {id:'gom-07',nombre:'Lombrices de gomita',marca:'Ricolino',unidad:'Bolsa 1 kg',precio:82,antes:95,cat:'gomitas',piezas:130,stock:35,tope:20,desc:'Largas y de dos colores. Rinden mucho para bolsitas.'},
      {id:'gom-08',nombre:'Dientes y labios de goma',marca:'La Perla',unidad:'Bolsa 500 g',precio:49,cat:'gomitas',piezas:75,stock:20,tope:20,desc:'Formas divertidas, sabor frutal. Muy pedidas para fiestas temáticas.'},
      {id:'cho-01',nombre:'Trufas surtidas de chocolate',marca:'Ferrero',unidad:'Caja 500 g',precio:120,cat:'chocolates',piezas:40,stock:25,tope:20,desc:'Trufas en cuatro rellenos. Buena opción para mesa de dulces o regalo.'},
      {id:'cho-02',nombre:'Monedas de chocolate doradas',marca:"Hershey's",unidad:'Bolsa 50 piezas',precio:90,antes:105,cat:'chocolates',etiqueta:'top',piezas:50,stock:35,tope:20,desc:'Envueltas en dorado. Salen muchísimo en diciembre y en fiestas temáticas.'},
      {id:'cho-03',nombre:'Cacahuates cubiertos de chocolate',marca:'Ricolino',unidad:'Bolsa 500 g',precio:95,cat:'chocolates',piezas:150,stock:30,tope:20,desc:'Cacahuate tostado bañado en chocolate. Se vende por peso o ya en bolsita.'},
      {id:'cho-04',nombre:'Malvaviscos cubiertos',marca:'De la Rosa',unidad:'Bolsa 400 g',precio:78,cat:'chocolates',piezas:45,stock:25,tope:20,desc:'Malvavisco suave con capa de chocolate. Ideal para mesa de postres.'},
      {id:'cho-05',nombre:'Bombones de chocolate relleno',marca:'Ferrero',unidad:'Caja 24 piezas',precio:145,cat:'chocolates',piezas:24,stock:20,tope:20,desc:'Rellenos de avellana, fresa y caramelo. Presentación para regalo.'},
      {id:'cho-06',nombre:'Chocolate con arroz inflado',marca:"Hershey's",unidad:'Bolsa 500 g',precio:88,cat:'chocolates',piezas:60,stock:30,tope:20,desc:'Crujiente por dentro. De los que más gustan a los niños.'},
      {id:'cho-07',nombre:'Pasas cubiertas de chocolate',marca:'Ricolino',unidad:'Bolsa 500 g',precio:92,cat:'chocolates',etiqueta:'nuevo',piezas:180,stock:25,tope:20,desc:'Pasa entera con cobertura. Para quien busca algo menos empalagoso.'},
      {id:'cho-08',nombre:'Barras de chocolate de leche',marca:"Hershey's",unidad:'Caja 20 piezas',precio:130,antes:150,cat:'chocolates',piezas:20,stock:25,tope:20,desc:'Barras individuales para reventa o para llenar bolsitas grandes.'},
      {id:'car-01',nombre:'Dulces de leche quemada',marca:'La Poblana',unidad:'Bolsa 1 kg',precio:110,cat:'caramelos',piezas:90,stock:30,tope:20,desc:'Caramelo suave estilo tradicional. El sabor que reconoce cualquier abuelita.'},
      {id:'car-02',nombre:'Caramelos rellenos de fresa',marca:"Canel's",unidad:'Bolsa 1 kg',precio:105,cat:'caramelos',etiqueta:'top',piezas:160,stock:60,tope:20,desc:'Duro por fuera, relleno líquido de fresa. De los más pedidos por mayoreo.'},
      {id:'car-03',nombre:'Mazapán de cacahuate',marca:'De la Rosa',unidad:'Caja 30 piezas',precio:98,antes:112,cat:'caramelos',piezas:30,stock:45,tope:20,desc:'Mazapán clásico mexicano. Se deshace en la boca y se vende todo el año.'},
      {id:'car-04',nombre:'Bombones de menta envueltos',marca:"Canel's",unidad:'Bolsa 500 g',precio:52,cat:'caramelos',piezas:110,stock:30,tope:20,desc:'Menta suave envuelta individualmente. Los típicos para caja registradora.'},
      {id:'car-05',nombre:'Caramelo macizo surtido',marca:'La Perla',unidad:'Bolsa 1 kg',precio:78,cat:'caramelos',piezas:200,stock:40,tope:20,desc:'Sabores surtidos en envoltura de colores. El relleno más económico por pieza.'},
      {id:'car-06',nombre:'Obleas rellenas de cajeta',marca:'La Poblana',unidad:'Paquete 24 piezas',precio:96,cat:'caramelos',piezas:24,stock:25,tope:20,desc:'Oblea tradicional con cajeta de leche. Muy pedidas en escuelas.'},
      {id:'car-07',nombre:'Cocadas de coco',marca:'La Poblana',unidad:'Caja 20 piezas',precio:86,cat:'caramelos',piezas:20,stock:20,tope:20,desc:'Dulce tradicional de coco rallado. Se agota en temporada de feria.'},
      {id:'car-08',nombre:'Palanquetas de cacahuate',marca:'La Poblana',unidad:'Caja 25 piezas',precio:105,cat:'caramelos',etiqueta:'nuevo',piezas:25,stock:25,tope:20,desc:'Cacahuate con miel en barra. Clásico mexicano que nunca pasa de moda.'},
      {id:'pal-01',nombre:'Paletas espiral arcoíris',marca:'Chupa Chups',unidad:'Paquete 20 piezas',precio:65,antes:78,cat:'paletas',etiqueta:'top',piezas:20,stock:30,tope:20,desc:'Paletas grandes de colores. Además de dulce, funcionan como decoración de mesa.'},
      {id:'pal-02',nombre:'Paletas de caramelo macizo',marca:'Chupa Chups',unidad:'Bolsa 40 piezas',precio:58,cat:'paletas',piezas:40,stock:35,tope:20,desc:'Sabores surtidos, tamaño estándar. Las de siempre para bolsita de piñata.'},
      {id:'pal-03',nombre:'Paletas de bombón cubierto',marca:'Ricolino',unidad:'Paquete 12 piezas',precio:72,cat:'paletas',etiqueta:'nuevo',piezas:12,stock:20,tope:20,desc:'Bombón en palito con cobertura y chispas. Se ven muy bien en mesa de dulces.'},
      {id:'pal-04',nombre:'Paletas de payaso con chocolate',marca:'Ricolino',unidad:'Paquete 24 piezas',precio:88,cat:'paletas',piezas:24,stock:25,tope:20,desc:'Paleta de malvavisco con carita. Favorita para fiestas de niños chicos.'},
      {id:'pal-05',nombre:'Paletas de caramelo con chicle',marca:'De la Rosa',unidad:'Bolsa 40 piezas',precio:62,cat:'paletas',piezas:40,stock:30,tope:20,desc:'Paleta con centro de chicle. Dura el doble que una paleta normal.'},
      {id:'pal-06',nombre:'Paletas corazón de fresa',marca:'Vero',unidad:'Paquete 24 piezas',precio:70,cat:'paletas',piezas:24,stock:25,tope:20,desc:'Forma de corazón, sabor fresa. Se disparan en febrero.'},
      {id:'pal-07',nombre:'Paletas gigantes de colores',marca:'Chupa Chups',unidad:'Paquete 6 piezas',precio:96,cat:'paletas',piezas:6,stock:15,tope:20,desc:'Paletas de 15 cm. Más para decorar la mesa que para comer.'},
      {id:'enc-01',nombre:'Tamarindo enchilado',marca:'Vero',unidad:'Bolsa 500 g',precio:68,cat:'enchilados',piezas:50,stock:35,tope:20,desc:'Pulpa de tamarindo con chile. El equilibrio dulce, ácido y picoso de siempre.'},
      {id:'enc-02',nombre:'Gomitas enchiladas surtidas',marca:'Vero',unidad:'Bolsa 1 kg',precio:92,antes:108,cat:'enchilados',etiqueta:'top',piezas:120,stock:55,tope:20,desc:'Gomitas con chile en polvo. La categoría que más ha crecido en el último año.'},
      {id:'enc-03',nombre:'Cacahuates japoneses enchilados',marca:'De la Rosa',unidad:'Bolsa 500 g',precio:56,cat:'enchilados',piezas:60,stock:30,tope:20,desc:'Botana crujiente con chile. Se pide mucho junto con las bebidas.'},
      {id:'enc-04',nombre:'Polvo de chile con limón',marca:'Vero',unidad:'Bote 250 g',precio:38,cat:'enchilados',piezas:0,stock:40,tope:20,desc:'Para fruta, dulces o botana. Muchos lo llevan junto con las gomitas.'},
      {id:'enc-05',nombre:'Pulpa de tamarindo en vaso',marca:'Anáhuac',unidad:'Caja 20 vasitos',precio:110,cat:'enchilados',piezas:20,stock:25,tope:20,desc:'Vasito individual con chile y sal. Práctico para reventa.'},
      {id:'enc-06',nombre:'Mango enchilado deshidratado',marca:'Vero',unidad:'Bolsa 400 g',precio:84,cat:'enchilados',etiqueta:'nuevo',piezas:45,stock:20,tope:20,desc:'Mango en tiras con chile. De los que más han pegado este año.'},
      {id:'enc-07',nombre:'Rielitos de tamarindo',marca:'Vero',unidad:'Caja 24 piezas',precio:78,cat:'enchilados',piezas:24,stock:30,tope:20,desc:'Tiras de tamarindo con chile en presentación individual.'},
      {id:'enc-08',nombre:'Cueritos enchilados',marca:'Anáhuac',unidad:'Bolsa 500 g',precio:64,cat:'enchilados',piezas:70,stock:30,tope:20,desc:'Gomita salada y picosa. La botana de dulcería por excelencia.'},
      {id:'fie-01',nombre:'Surtido piñatero armado',marca:'Dulcerías Candy',unidad:'Paquete 3 kg',precio:250,antes:290,cat:'fiesta',etiqueta:'top',piezas:0,stock:25,tope:10,desc:'Mezcla lista para rellenar piñata: gomitas, paletas, caramelos y enchilados.'},
      {id:'fie-02',nombre:'Globos metálicos surtidos',marca:'',unidad:'Paquete 12 piezas',precio:80,cat:'fiesta',etiqueta:'nuevo',piezas:0,stock:30,tope:20,desc:'Colores metálicos surtidos. Combínalos con el color de tu evento.'},
      {id:'fie-03',nombre:'Velas mágicas de chispas',marca:'',unidad:'Paquete 10 piezas',precio:40,cat:'fiesta',piezas:0,stock:40,tope:20,desc:'Las que no se apagan al soplar. Para el momento del pastel.'},
      {id:'fie-04',nombre:'Bolsitas de dulces armadas',marca:'Dulcerías Candy',unidad:'10 bolsitas',precio:150,cat:'fiesta',piezas:0,stock:20,tope:20,desc:'Ya preparadas y selladas. Nos dices cuántos invitados y las dejamos listas.'},
      {id:'fie-05',nombre:'Piñata de estrella mediana',marca:'',unidad:'1 pieza',precio:180,cat:'fiesta',piezas:0,stock:15,tope:10,desc:'Piñata tradicional de papel. Aguanta bien y se ve grande en la foto.'},
      {id:'fie-06',nombre:'Bolsitas de celofán decoradas',marca:'',unidad:'Paquete 25 piezas',precio:45,cat:'fiesta',piezas:25,stock:35,tope:20,desc:'Vacías, para que tú armes el surtido. Con listones de colores incluidos.'},
      {id:'fie-07',nombre:'Serpentinas y confeti',marca:'',unidad:'Paquete 12 piezas',precio:55,cat:'fiesta',piezas:0,stock:30,tope:20,desc:'Para el momento de la foto. Colores surtidos.'},
      {id:'fie-08',nombre:'Platos y vasos temáticos',marca:'',unidad:'Paquete 25 juegos',precio:120,cat:'fiesta',piezas:0,stock:25,tope:20,desc:'Desechables a juego. Varios diseños disponibles en tienda.'},
      {id:'fie-09',nombre:'Piñata de personaje grande',marca:'',unidad:'1 pieza',precio:320,antes:365,cat:'fiesta',piezas:0,stock:10,tope:5,desc:'Piñata grande de papel. Pregunta por diseños disponibles.'}
    ];

    let PRODUCTOS = [...PRODUCTOS_BASE];

    const BANNERS_RESPALDO = [
      { clase:'banner--1', tag:'Envío a domicilio', titulo:'Te lo llevamos a casa',
        texto:'Dentro de la ciudad de Puebla. Arma tu pedido y nosotros vemos la entrega, o recógelo gratis en sucursal.',
        cta:'Comprar ahora', destino:'#catalogo', imagen_banner_url:'' },
      { clase:'banner--2', tag:'Ahorro por volumen', titulo:'5% desde 5 piezas',
        texto:'Junta 5 o más piezas del mismo producto y esa línea baja 5%. Producto por producto, sin monto mínimo.',
        cta:'Ver el catálogo', destino:'#oferta', imagen_banner_url:'' },
      { clase:'banner--3', tag:'Herramienta gratis', titulo:'Te armamos la piñata',
        texto:'Elige dulces uno por uno y míralos caer dentro. Cuando quedes conforme, cómpralo en línea.',
        cta:'Llenar mi piñata', destino:'#pinata', imagen_banner_url:'' }
    ];

    let BANNERS = [...BANNERS_RESPALDO];
    let TEMPORADAS_MAP = {};
    const nombreTemporada = clave => TEMPORADAS_MAP[String(clave || '').trim().toLowerCase()] || clave;

    const MARCAS = [
      {archivo:'GAPSA.png',      nombre:'Gapsa',           color:'#E30613'},
      {archivo:'VALENTINA.png',  nombre:'Salsa Valentina', color:'#FFD100'},
      {archivo:'COOLTOONS.png',  nombre:'Cooltoons',       color:'#0085CA'},
      {archivo:'BETAMEX.png',    nombre:'Betamex',         color:'#E30613'},
      {archivo:'BOTANERA.png',   nombre:'La Botanera',     color:'#E30613'},
      {archivo:'ALTEÑO.png',     nombre:'Alteño',          color:'#0085CA'},
      {archivo:'CUETARA.png',    nombre:'Cuétara',         color:'#D6001C'},
      {archivo:'MACM.png',       nombre:"Mac'ma",          color:'#7A2E2E'},
      {archivo:'MARS.png',       nombre:'Mars',            color:'#000000'},
      {archivo:'TUTSIPOP.png',   nombre:'Tutsi Pop',       color:'#D4007E'},
      {archivo:'KALU.png',       nombre:'Kalú',            color:'#F7941D'},
      {archivo:'ARCOR.png',      nombre:'Arcor',           color:'#0055A5'},
      {archivo:'KIPI.png',       nombre:'Kipi',            color:'#009639'},
      {archivo:'RICOLINO.png',   nombre:'Ricolino',        color:'#E30613'},
      {archivo:'BARCEL.png',     nombre:'Barcel',          color:'#F58220'},
      {archivo:'MARINELA.png',   nombre:'Marinela',        color:'#E4002B'},
      {archivo:'SABRITAS.png',   nombre:'Sabritas',        color:'#E32119'},
      {archivo:'GAMESA.png',     nombre:'Gamesa',          color:'#0055A5'},
      {archivo:'DELAROSA.png',   nombre:'De la Rosa',      color:'#E4002B'},
      {archivo:'VERO.png',       nombre:'Vero',            color:'#F7941D'}
    ];

    const $  = (s, c = document) => c.querySelector(s);
    const $$ = (s, c = document) => [...c.querySelectorAll(s)];

    const dinero = n => '$' + Number(n).toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:2});
    const limpiar = t => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
    const escapar = t => String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
    const waLink  = m => `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(m)}`;
    const nombreCat = id => {
      const base = CATEGORIAS.find(c => c.id === id);
      return base ? base.nombre : formatearSlugCat(id);
    };
    const slugMarca = nombre =>
      limpiar(nombre || '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');

    function obtenerCategoriasDisponibles() {
      const mapa = new Map();
      CATEGORIAS.forEach(c => mapa.set(c.id, c));
      PRODUCTOS.forEach(p => {
        const slug = String(p.cat || '').trim();
        if (slug && !mapa.has(slug)) {
          mapa.set(slug, { id: slug, nombre: formatearSlugCat(slug), color: colorCat(slug) });
        }
      });
      return [...mapa.values()];
    }

    function obtenerMarcasPorCategoria(catId = 'todos') {
      const mapa = new Map();
      PRODUCTOS.forEach(p => {
        if (catId !== 'todos' && p.cat !== catId) return;
        const raw = String(p.marca || '').trim();
        if (!raw) return;
        const slug = slugMarca(raw);
        if (!slug) return;
        const prev = mapa.get(slug);
        if (prev) prev.total += 1;
        else mapa.set(slug, { slug, nombre: raw, total: 1 });
      });
      return [...mapa.values()].sort(
        (a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, 'es')
      );
    }

    function nombreMarcaActual(marcaSlug) {
      if (!marcaSlug) return '';
      const objetivo = slugMarca(marcaSlug);
      const enc = PRODUCTOS.find(p => p.marca && slugMarca(p.marca) === objetivo);
      return enc ? String(enc.marca).trim() : formatearSlugCat(marcaSlug);
    }
    const imgDe = p => {
      const raw = p.img || (CATEGORIAS.find(c=>c.id===p.cat)||{}).img || '/img/ICONO.png';
      if (raw.startsWith('http') || raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('/')) return raw;
      return `/${raw}`;
    };
    const pctOff = p => p.descuentoPct || (p.antes ? Math.round((1 - p.precio/p.antes) * 100) : 0);
    const quieto = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const leerJSON = (k, d) => { try{ return JSON.parse(localStorage.getItem(k)) ?? d; }catch(_){ return d; } };
    const guardarJSON = (k, v) => { try{ localStorage.setItem(k, JSON.stringify(v)); }catch(_){} };

    let pendienteIrAPago = false;
    let busquedaTimer = null;
    let ultimaBusquedaSinResultado = '';

    /* ─────────── FAVORITOS Y LISTAS EN TIENDA (SINCRONIZADOS CON SUPABASE) ─────────── */
    let idsFavoritos = new Set();
    let totalGuardadosListas = 0;
    let silenciarEventoListas = false;

    function dispararReboteBadge(badgeEl, timerRef, icoExtra = null) {
      if (!badgeEl || quieto()) return;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      badgeEl.classList.remove('acc__n--pop');
      if (icoExtra) icoExtra.classList.remove('ico-heart--pop');
      void badgeEl.offsetWidth;
      badgeEl.classList.add('acc__n--pop');
      if (icoExtra) icoExtra.classList.add('ico-heart--pop');
      timerRef.current = setTimeout(() => {
        badgeEl.classList.remove('acc__n--pop');
        if (icoExtra) icoExtra.classList.remove('ico-heart--pop');
        timerRef.current = null;
      }, 360);
    }

    let mensajesNoLeidosActual = 0;

    /**
     * Actualiza la insignia numérica ciruela oscuro en el avatar de `Mi cuenta` del encabezado
     * (`#cuenta-msg-badge`) y el contador del menú desplegable (`#dd-msg-txt`).
     * Solo es visible cuando existe sesión autenticada y el conteo es `> 0`.
     *
     * @param {number} [conteo=0] - Cantidad actual de avisos no leídos en `tbl_mensajes_cliente`.
     */
    function pintarIndicadorMensajes(conteo = 0) {
      const n = usuario ? Math.max(0, Number(conteo || 0)) : 0;
      const anterior = mensajesNoLeidosActual;
      mensajesNoLeidosActual = n;

      const textoBadge = n > 99 ? '99+' : String(n);
      const badge = $('#cuenta-msg-badge');
      if (badge) {
        badge.textContent = textoBadge;
        badge.hidden = n <= 0;
        badge.setAttribute(
          'aria-label',
          n === 1 ? 'Tienes 1 mensaje sin leer' : `Tienes ${n} mensajes sin leer`
        );
        if (n > anterior && n > 0 && !quieto()) {
          badge.classList.remove('acc__msg-badge--pop');
          void badge.offsetWidth;
          badge.classList.add('acc__msg-badge--pop');
        }
      }
      const ddMsg = $('#dd-msg-txt');
      if (ddMsg) {
        ddMsg.textContent = textoBadge;
        ddMsg.hidden = n <= 0;
      }
    }

    /**
     * Marca individualmente un mensaje como leído en `tbl_mensajes_cliente` al pulsar
     * `"Ver producto ›"` desde el toast, restando 1 al contador global inmediatamente.
     *
     * @param {string} idMensaje - UUID del mensaje en `tbl_mensajes_cliente`.
     */
    async function marcarMensajeLeidoDesdeToast(idMensaje) {
      if (!usuario?.id_cliente || !idMensaje) return;
      const siguienteConteo = Math.max(0, mensajesNoLeidosActual - 1);
      pintarIndicadorMensajes(siguienteConteo);
      notificarMensajesActualizados(siguienteConteo);
      try {
        const { data: sess } = await supabase.auth.getSession();
        const token = sess?.session?.access_token;
        if (!token) return;
        await fetch('/api/clientes/perfil', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ seccion: 'mensajes_leidos', ids: [idMensaje] })
        });
      } catch (_) {}
    }

    /**
     * Navega de forma segura hacia la ficha de un producto específico desde el botón de acción
     * de un toast píldora (funciona tanto en `/` como desde `/candy-plus` o `/mi-cuenta`).
     *
     * @param {string} idProd - Identificador o código de barras del producto.
     */
    function navegarAProductoDesdeToast(idProd) {
      const destinoHash = `#/producto/${encodeURIComponent(String(idProd))}`;
      if (esVistaExterna) {
        nextRouterRef.current.push(`/${destinoHash}`);
      } else {
        location.hash = destinoHash;
      }
    }

    /**
     * Procesa los avisos de reabastecimiento no leídos provenientes exclusivamente de
     * `tbl_mensajes_cliente` (Supabase) cuando el cliente tiene sesión autenticada activa.
     * Deduplica por sesión de navegador en `sessionStorage` para no repetir el toast al recargar
     * y consolida 2+ productos en un único toast píldora respetando el respiro tras bienvenida.
     *
     * @param {Array<Object>} [mensajesDB=[]] - Avisos persistidos devueltos por `GET /api/clientes/perfil`.
     */
    function procesarAvisosReabastecimientoDB(mensajesDB = []) {
      if (!usuario?.id_cliente || !Array.isArray(mensajesDB) || mensajesDB.length === 0) return;

      const pendientes = filtrarReabastecimientosParaToast(usuario.id_cliente, mensajesDB);
      if (pendientes.length === 0) return;

      registrarReabastecimientosMostrados(
        usuario.id_cliente,
        pendientes.map(m => m.id_mensaje)
      );

      if (pendientes.length === 1) {
        const msg = pendientes[0];
        const claveProd = String(msg.codigo_barras || msg.id_producto || '');
        const prodEnCatalogo = claveProd
          ? PRODUCTOS.find(p => String(p.id) === claveProd)
          : null;
        const nombreProd =
          msg.nombre_producto ||
          prodEnCatalogo?.nombre ||
          String(msg.cuerpo || '')
            .replace(/^¡?Ya volvió!\s*/i, '')
            .replace(/\s*ya tiene existencia disponible\.?$/i, '')
            .trim() ||
          'Producto de tus favoritos';
        const imagenProd = msg.imagen_url || prodEnCatalogo?.img || '';

        notificarTienda({
          titulo: '¡Ya está disponible!',
          mensaje: nombreProd,
          tipo: 'exito',
          icono: 'favorito',
          imagen: imagenProd,
          prioridad: 'stock',
          esperarCierreActual: true,
          duracion: 6500,
          accion: {
            texto: 'Ver producto',
            onClick: () => {
              marcarMensajeLeidoDesdeToast(msg.id_mensaje);
              if (claveProd) {
                navegarAProductoDesdeToast(claveProd);
              } else if (esVistaCuenta) {
                setSeccionCuenta('mensajes');
                window.history.replaceState({}, '', '/mi-cuenta?tab=mensajes');
              } else {
                nextRouterRef.current.push('/mi-cuenta?tab=mensajes');
              }
            }
          }
        });
        return;
      }

      notificarTienda({
        titulo: '¡Volvieron tus favoritos!',
        mensaje: `${pendientes.length} productos guardados ya tienen stock`,
        tipo: 'marca',
        icono: 'favorito',
        prioridad: 'stock',
        esperarCierreActual: true,
        duracion: 6500,
        accion: {
          texto: 'Ver mensajes',
          onClick: () => {
            if (esVistaCuenta) {
              setSeccionCuenta('mensajes');
              window.history.replaceState({}, '', '/mi-cuenta?tab=mensajes');
            } else {
              nextRouterRef.current.push('/mi-cuenta?tab=mensajes');
            }
          }
        }
      });
    }

    /** Intervalo mínimo (ms) entre revalidaciones automáticas para evitar ráfagas al alternar pestañas. */
    const THROTTLE_REVALIDACION_MENSAJES_MS = 5000;
    /** Frecuencia (ms) de revalidación pasiva únicamente con pestaña visible y sesión activa. */
    const INTERVALO_REVALIDACION_MENSAJES_MS = 45000;

    let ultimoRefrescoMensajesTs = 0;
    let timerRevalidacionMensajes = null;
    let canalSyncReabastecimiento = null;
    let mensajesDiferidosPorPago = null;

    /**
     * Detiene el intervalo pasivo de 45 s de revalidación de mensajes (al ocultar la pestaña,
     * cerrar sesión o desmontar la vista).
     */
    function detenerIntervaloMensajes() {
      if (timerRevalidacionMensajes) {
        clearInterval(timerRevalidacionMensajes);
        timerRevalidacionMensajes = null;
      }
    }

    /**
     * Activa el intervalo suave de 45 s exclusivamente si existe sesión de cliente autenticada
     * y la pestaña se encuentra visible (`document.visibilityState === 'visible'`).
     */
    function programarIntervaloMensajes() {
      detenerIntervaloMensajes();
      if (signal.aborted || !usuario?.id_cliente || document.visibilityState !== 'visible') {
        return;
      }
      timerRevalidacionMensajes = setInterval(() => {
        if (signal.aborted || !usuario?.id_cliente || document.visibilityState !== 'visible') {
          detenerIntervaloMensajes();
          return;
        }
        refrescarMensajesSilencioso();
      }, INTERVALO_REVALIDACION_MENSAJES_MS);
    }

    /**
     * Revalida en segundo plano los mensajes persistidos del cliente autenticado usando el modo
     * ligero `GET /api/clientes/perfil?soloMensajes=1` (sin WebSockets ni recarga de página).
     *
     * Garantías estrictas:
     * - Sale al instante sin sesión autenticada o si ya hay una petición en vuelo (`refrescoMensajesEnVueloRef`).
     * - Aplica throttle de 5 s (salvo ping explícito `forzar` por `BroadcastChannel`).
     * - Jamás invoca `pintarCatalogo`, ni altera `#rejilla`, `window.scrollY`, carrito ni checkout.
     * - Si el modal `Finalizar compra` (`#pago`) está abierto, solo actualiza el badge y difiere
     *   el toast píldora hasta que cierre el checkout.
     *
     * @param {{ forzar?: boolean }} [opciones] - Si `forzar` es `true`, omite el throttle de 5 s.
     * @returns {Promise<void>}
     */
    async function refrescarMensajesSilencioso({ forzar = false } = {}) {
      if (signal.aborted || !usuario?.id_cliente || refrescoMensajesEnVueloRef.current) return;

      const ahora = Date.now();
      if (!forzar && ahora - ultimoRefrescoMensajesTs < THROTTLE_REVALIDACION_MENSAJES_MS) {
        return;
      }

      const idClienteSolicitado = usuario.id_cliente;
      refrescoMensajesEnVueloRef.current = true;
      ultimoRefrescoMensajesTs = ahora;

      try {
        const { data: sess } = await supabase.auth.getSession();
        const token = sess?.session?.access_token;
        if (!token || signal.aborted || usuario?.id_cliente !== idClienteSolicitado) return;

        const res = await fetch('/api/clientes/perfil?soloMensajes=1', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store'
        });
        if (!res.ok || signal.aborted || usuario?.id_cliente !== idClienteSolicitado) return;

        const payload = await res.json().catch(() => ({}));
        if (!Array.isArray(payload.mensajesDB)) return;

        const noLeidos =
          typeof payload.noLeidos === 'number'
            ? payload.noLeidos
            : payload.mensajesDB.filter(m => !m.leido).length;

        pintarIndicadorMensajes(noLeidos);
        notificarMensajesActualizados(noLeidos, payload.mensajesDB);

        // Por qué: evita mostrar un toast encima del flujo de pago; se difiere hasta cerrar `#pago`.
        if ($('#pago')?.open) {
          mensajesDiferidosPorPago = payload.mensajesDB;
          return;
        }

        mensajesDiferidosPorPago = null;
        procesarAvisosReabastecimientoDB(payload.mensajesDB);
      } catch (_) {
        // Revalidación silenciosa: nunca interrumpe la experiencia del comprador
      } finally {
        refrescoMensajesEnVueloRef.current = false;
      }
    }

    /** Intervalo mínimo (ms) entre chequeos pasivos de stock para evitar ráfagas al cambiar de pestaña. */
    const THROTTLE_STOCK_VIVO_MS = 5000;
    /** Frecuencia (ms) de sincronización pasiva de stock únicamente con pestaña visible. */
    const INTERVALO_STOCK_VIVO_MS = 45000;

    let ultimoRefrescoStockTs = 0;
    let timerStockVivo = null;
    let ultimoToastStockTs = 0;

    /**
     * Emite una notificación píldora de alerta de stock evitando duplicados inmediatos (< 1.5 s).
     *
     * @param {string} mensaje - Resumen legible de productos agotados o limitados.
     */
    function notificarAlertaStockUnica(mensaje) {
      if (!mensaje) return;
      const ahora = Date.now();
      if (ahora - ultimoToastStockTs < 1500) return;
      ultimoToastStockTs = ahora;
      notificarTienda({
        titulo: 'Revisa la disponibilidad de tu carrito',
        mensaje,
        tipo: 'alerta',
        icono: 'alerta',
        duracion: 5200
      });
    }

    /**
     * Detiene el intervalo pasivo de 45 s de sincronización de stock en vivo.
     */
    function detenerIntervaloStock() {
      if (timerStockVivo) {
        clearInterval(timerStockVivo);
        timerStockVivo = null;
      }
    }

    /**
     * Activa el intervalo ligero de 45 s para revalidar existencias relevantes únicamente
     * mientras la pestaña esté visible (`document.visibilityState === 'visible'`).
     */
    function programarIntervaloStock() {
      detenerIntervaloStock();
      if (signal.aborted || document.visibilityState !== 'visible') return;
      timerStockVivo = setInterval(() => {
        if (signal.aborted || document.visibilityState !== 'visible') {
          detenerIntervaloStock();
          return;
        }
        sincronizarStockEnVivo();
      }, INTERVALO_STOCK_VIVO_MS);
    }

    /**
     * Recolecta los IDs estrictamente relevantes visibles o en uso (carrito, ficha abierta,
     * favoritos activos y tarjetas actualmente renderizadas en catálogo/estantes) sin exceder 100.
     *
     * @param {Array<string|number>} [extras=[]] - IDs adicionales recibidos desde `BroadcastChannel` o acción directa.
     * @returns {string[]} Lista única acotada de claves de producto.
     */
    function recolectarIdsStockRelevantes(extras = []) {
      const conjunto = new Set();
      const agregarClave = (v) => {
        if (conjunto.size >= 100) return;
        const limpio = String(v || '').trim();
        if (limpio) conjunto.add(limpio);
      };

      (extras || []).forEach(agregarClave);
      Object.keys(pedido).forEach(agregarClave);
      if (productoFichaActivoRef.current && !$('#vista-producto')?.hidden) {
        agregarClave(productoFichaActivoRef.current);
      }
      idsFavoritos.forEach(agregarClave);

      if (!esVistaExterna) {
        $$('[data-prod-card]').forEach(el => agregarClave(el.dataset.prodCard));
      }

      return Array.from(conjunto);
    }

    /**
     * Actualiza en sitio las tarjetas `.prod` ya renderizadas en `#rejilla` o estantes cuando
     * cambia su disponibilidad (`stock === 0` <-> `stock > 0`), sin reconstruir el catálogo,
     * sin mover `window.scrollY` y sin interrumpir la barra de búsqueda.
     *
     * @param {Set<string>} clavesModificadas - Claves (`p.id`) cuyo estado de stock o precio cambió.
     */
    function actualizarTarjetasVisiblesStock(clavesModificadas) {
      if (!clavesModificadas || clavesModificadas.size === 0 || esVistaExterna) return;
      const tarjetas = $$('[data-prod-card]');
      for (const card of tarjetas) {
        const idCard = String(card.dataset.prodCard || '');
        if (!clavesModificadas.has(idCard)) continue;
        const p = PRODUCTOS.find(x => String(x.id) === idCard);
        if (!p) continue;

        const agotado = p.activoWeb === false || (p.stock !== undefined && Number(p.stock) <= 0);
        const estStock = obtenerEstadoStock(agotado ? 0 : p.stock);
        const soloCotizar = p.es_transaccional === false;
        const off = pctOff(p);

        card.classList.toggle('prod--agotado', agotado);

        const badgePrev = $('.prod__badge', card);
        const selloHtml = agotado
          ? `<span class="prod__badge prod__badge--agotado">Agotado</span>`
          : off
          ? `<span class="prod__badge prod__badge--off"><svg class="prod__badge-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg><span>Rebaja</span></span>`
          : p.etiqueta === 'nuevo'
          ? `<span class="prod__badge prod__badge--nuevo">Nuevo</span>`
          : '';

        if (badgePrev) badgePrev.remove();
        if (selloHtml) card.insertAdjacentHTML('afterbegin', selloHtml);

        const fotoWrap = $('.prod__foto', card);
        if (fotoWrap) {
          const stockBajoPrev = $('.prod__stock-bajo', fotoWrap);
          if (estStock.esBajo && !agotado) {
            const htmlBajo = `<span class="prod__stock-bajo"><i class="stock-bajo-dot" aria-hidden="true"></i><span>${escapar(estStock.etiquetaCorta)}</span></span>`;
            if (stockBajoPrev) {
              stockBajoPrev.outerHTML = htmlBajo;
            } else {
              fotoWrap.insertAdjacentHTML('beforeend', htmlBajo);
            }
          } else if (stockBajoPrev) {
            stockBajoPrev.remove();
          }
        }

        const ctaWrap = $('.prod__cta', card);
        if (ctaWrap) {
          ctaWrap.innerHTML = agotado
            ? `<button type="button" class="btn btn--fantasma btn--bloque btn--sm" disabled>Agotado</button>`
            : soloCotizar
            ? `<a class="btn btn--wa btn--bloque btn--sm" data-wa-cotizar="${p.id}" href="${waLink(`¡Hola! Quiero cotizar por mayoreo: ${p.nombre}`)}" target="_blank" rel="noopener">Cotizar por WhatsApp</a>`
            : `<button type="button" class="btn btn--secundario btn--bloque btn--sm btn-add prod__add" data-add="${p.id}">${capasBotonAgregar('Agregar')}</button>`;
        }
      }
    }

    /**
     * Consulta en vivo `GET /api/productos/stock?ids=...` para los productos relevantes (carrito,
     * ficha abierta, favoritos y tarjetas visibles), actualiza `PRODUCTOS` en memoria, sincroniza
     * en sitio las vistas sin recargar (`F5`) ni mover `window.scrollY`, y propaga el mapa hacia
     * `MiCuentaPanel` vía `EVENTO_STOCK_ACTUALIZADO`.
     *
     * @param {Array<string|number>} [idsSolicitados] - IDs específicos a validar; si se omite, recolecta los activos.
     * @param {{ forzar?: boolean, emitirEvento?: boolean }} [opciones]
     * @returns {Promise<{ ok: boolean, productos: Array<Object> }>} Resultado del chequeo de stock.
     */
    async function sincronizarStockEnVivo(idsSolicitados, { forzar = false, emitirEvento = true } = {}) {
      if (signal.aborted) return { ok: false, productos: [] };

      const ids = Array.isArray(idsSolicitados) && idsSolicitados.length > 0
        ? Array.from(new Set(idsSolicitados.map(x => String(x || '').trim()).filter(Boolean))).slice(0, 100)
        : recolectarIdsStockRelevantes();

      if (ids.length === 0) return { ok: true, productos: [] };

      const ahora = Date.now();
      if (!forzar && (stockEnVueloRef.current || ahora - ultimoRefrescoStockTs < THROTTLE_STOCK_VIVO_MS)) {
        return { ok: true, productos: [] };
      }

      // Si una llamada forzada (ej. Ir a pagar) llega mientras hay una pasiva en vuelo, esperar brevemente
      if (forzar && stockEnVueloRef.current) {
        let intentos = 0;
        while (stockEnVueloRef.current && intentos < 25) {
          await new Promise(r => setTimeout(r, 80));
          intentos += 1;
        }
      }

      stockEnVueloRef.current = true;
      ultimoRefrescoStockTs = Date.now();

      try {
        const res = await fetch(`/api/productos/stock?ids=${encodeURIComponent(ids.join(','))}`, {
          cache: 'no-store'
        });
        if (!res.ok || signal.aborted) return { ok: false, productos: [] };

        const payload = await res.json().catch(() => ({}));
        const listaStock = Array.isArray(payload.productos) ? payload.productos : [];
        const porClave = payload.porClave || {};
        const clavesModificadas = new Set();

        for (const p of PRODUCTOS) {
          const hit =
            porClave[String(p.id)] ||
            (p.id_db ? porClave[String(p.id_db)] : null);
          if (!hit) continue;

          const nuevoStock = hit.disponible ? Number(hit.stock_web || 0) : 0;
          const cambioStock = Number(p.stock ?? 0) !== nuevoStock;
          const cambioActivo = (p.activoWeb !== false) !== Boolean(hit.activo && hit.publicado_web);
          const cambioPrecio = Number(p.precio || 0) !== Number(hit.precio_unitario || 0);

          p.stock = nuevoStock;
          p.activoWeb = Boolean(hit.activo && hit.publicado_web);
          p.es_transaccional = hit.es_transaccional !== false;
          p.tope = Number(hit.tope_maximo_compra || p.tope || 20);
          if (Number(hit.precio_unitario || 0) > 0) {
            p.precio = Number(hit.precio_unitario);
            p.antes = hit.precio_antes ?? null;
            p.descuentoPct = Number(hit.descuento_pct || 0);
          }

          if (cambioStock || cambioActivo || cambioPrecio) {
            clavesModificadas.add(String(p.id));
          }
        }

        if (clavesModificadas.size > 0) {
          actualizarTarjetasVisiblesStock(clavesModificadas);
          // Actualiza referencias de stock en el buscador en vivo sin interrumpir el texto ni cerrar el desplegable
          setDatosBusqueda(prev => ({
            ...prev,
            productos: [...PRODUCTOS]
          }));

          // Actualiza ficha de producto si está abierta para uno de los artículos modificados (sin mover scroll)
          if (
            !esVistaExterna &&
            !$('#vista-producto')?.hidden &&
            productoFichaActivoRef.current &&
            clavesModificadas.has(String(productoFichaActivoRef.current))
          ) {
            const prodFicha = PRODUCTOS.find(x => String(x.id) === String(productoFichaActivoRef.current));
            if (prodFicha) {
              pintarFicha(prodFicha, { preservarEstado: true });
            }
          }

          // Refresca carrito y resumen de checkout si contienen alguno de los productos afectados
          const afectaCarrito = Object.keys(pedido).some(k => clavesModificadas.has(String(k)));
          if (afectaCarrito) {
            pintarCarrito();
            if ($('#pago')?.open) {
              pintarResumen();
            }
          }
        }

        if (emitirEvento && listaStock.length > 0) {
          notificarStockActualizado(listaStock);
        }

        return { ok: true, productos: listaStock };
      } catch (_) {
        return { ok: false, productos: [] };
      } finally {
        stockEnVueloRef.current = false;
      }
    }

    /** Contexto activo del modal ligero de sustitución de un producto agotado en el carrito. */
    let contextoSustitucion = null;

    /**
     * Cierra el modal de sustitución del carrito (`<dialog id="sustituir-modal">`) preservando
     * los datos del formulario de entrega si se abrió desde `Finalizar compra`.
     */
    function cerrarModalSustituirCarrito() {
      const modalSust = $('#sustituir-modal');
      contextoSustitucion = null;
      if (modalSust?.open) modalSust.close();
      if (!carritoAbierto() && !$('#pago')?.open && !$('#cuenta')?.open) {
        document.body.style.overflow = '';
      }
    }

    /**
     * Abre el modal de sustitución explícita para reemplazar un producto agotado directamente en el
     * carrito (sin cerrar ni perder los datos de `Finalizar compra` si se invoca desde el resumen).
     * Calcula hasta 3 alternativas disponibles en `O(n)` usando `calcularRecomendacionesSimilares`.
     *
     * @param {string} idAgotado - Clave `p.id` del producto sin stock en `pedido`.
     * @param {{ desdeCheckout?: boolean }} [opciones]
     */
    function abrirModalSustituirCarrito(idAgotado, { desdeCheckout = false } = {}) {
      const prodAgotado = PRODUCTOS.find(x => String(x.id) === String(idAgotado));
      const modalSust = $('#sustituir-modal');
      if (!prodAgotado || !modalSust) return;

      const excluidos = new Set();
      Object.keys(pedido).forEach(k => {
        const pr = PRODUCTOS.find(x => String(x.id) === String(k));
        excluidos.add(String(k).trim().toLowerCase());
        if (pr?.nombre) excluidos.add(String(pr.nombre).trim().toLowerCase());
      });

      const sugerencias = calcularRecomendacionesSimilares(
        PRODUCTOS,
        prodAgotado,
        prodAgotado.nombre,
        excluidos,
        Number(prodAgotado.precio || 0)
      );

      contextoSustitucion = {
        idAgotado: String(prodAgotado.id),
        cantidadPrevia: Math.max(1, Number(pedido[prodAgotado.id] || 1)),
        desdeCheckout
      };

      const subEl = $('#sust-sub');
      if (subEl) {
        subEl.textContent = `Reemplaza "${prodAgotado.nombre}" por una opción disponible con existencia real hoy:`;
      }

      const listaEl = $('#sust-lista');
      if (listaEl) {
        if (sugerencias.length === 0) {
          listaEl.innerHTML = `<p class="sust-vacio">Por ahora no encontramos alternativas disponibles similares. Puedes quitar este artículo de tu carrito para continuar.</p>`;
        } else {
          listaEl.innerHTML = sugerencias.map(s => {
            const stockS = Math.max(1, Number(s.stock || 1));
            const estSust = obtenerEstadoStock(stockS);
            const cantSug = Math.min(contextoSustitucion.cantidadPrevia, s.tope || 20, stockS);
            const badgeDisp = estSust.esBajo
              ? `<span class="sust-card__disp sust-card__disp--bajo"><i class="stock-bajo-dot" aria-hidden="true"></i>${escapar(estSust.etiquetaCorta)}</span>`
              : `<span class="sust-card__disp">Disponible</span>`;
            return `
            <article class="sust-card">
              <div class="sust-card__foto">
                <img src="${escapar(imgDe(s))}" alt="${escapar(s.nombre)}" loading="lazy" onerror="this.src='/img/ICONO.png'">
              </div>
              <div class="sust-card__info">
                <div class="sust-card__top">
                  <b class="sust-card__precio">${dinero(s.precio)}</b>
                  ${badgeDisp}
                </div>
                <p class="sust-card__nom">${escapar(s.nombre)}</p>
                <p class="sust-card__uni">${escapar(s.unidad || 'Pieza')}${s.marca ? ` · ${escapar(s.marca)}` : ''}</p>
                <button
                  type="button"
                  class="btn btn--primario btn--sm sust-card__btn"
                  data-elegir-sustituto="${s.id}"
                  data-sust-cant="${cantSug}"
                >
                  Sustituir (${cantSug} ${cantSug === 1 ? 'pza' : 'pzas'})
                </button>
              </div>
            </article>`;
          }).join('');
        }
      }

      if (!modalSust.open) {
        modalSust.showModal();
        document.body.style.overflow = 'hidden';
      }
    }

    /**
     * Reconstruye el `Set` de códigos/nombres favoritos en memoria a partir de `localStorage`
     * y actualiza el badge del encabezado (con rebote visual cuando fue acción directa del usuario).
     *
     * @param {{ porAccionUsuario?: boolean }} [opciones]
     */
    function recalcularEstadoFavoritos({ porAccionUsuario = false } = {}) {
      if (!usuario?.id_cliente) {
        idsFavoritos = new Set();
        totalGuardadosListas = 0;
        pintarBadgeFavoritosHeader();
        prevFavCountRef.current = 0;
        return;
      }
      const listas = leerListasCliente(usuario.id_cliente);
      const favLista = listas.find(l => l.esFavoritos || l.id === 'favoritos');
      const nuevoSet = new Set();
      (favLista?.items || []).forEach(it => {
        if (it.codigo_barras) nuevoSet.add(String(it.codigo_barras).trim().toLowerCase());
        if (it.nombre_dulce) nuevoSet.add(String(it.nombre_dulce).trim().toLowerCase());
      });
      idsFavoritos = nuevoSet;
      totalGuardadosListas = listas.reduce((acc, l) => acc + (l.items?.length || 0), 0);
      pintarBadgeFavoritosHeader();

      const anterior = prevFavCountRef.current;
      if (porAccionUsuario && anterior !== null && totalGuardadosListas > anterior) {
        dispararReboteBadge(
          $('#fav-head-n'),
          timerFavPopRef,
          $('#abrir-tus-productos .ico-heart')
        );
      }
      prevFavCountRef.current = totalGuardadosListas;
    }

    function pintarBadgeFavoritosHeader() {
      const badge = $('#fav-head-n');
      if (badge) {
        badge.textContent = totalGuardadosListas;
        badge.hidden = !usuario || totalGuardadosListas <= 0;
      }
      const ddFav = $('#dd-fav-txt');
      if (ddFav) {
        ddFav.textContent = totalGuardadosListas > 0 ? String(totalGuardadosListas) : '';
        ddFav.hidden = totalGuardadosListas <= 0;
      }
    }

    function esProductoFavorito(p) {
      if (!p || idsFavoritos.size === 0) return false;
      const cod = String(p.id || '').trim().toLowerCase();
      const nom = String(p.nombre || '').trim().toLowerCase();
      return (cod && idsFavoritos.has(cod)) || (nom && idsFavoritos.has(nom));
    }

    function actualizarCorazonesEnDOM() {
      $$('[data-fav]').forEach(btn => {
        const idProd = btn.dataset.fav;
        const p = PRODUCTOS.find(x => String(x.id) === String(idProd));
        const activo = esProductoFavorito(p);
        btn.classList.toggle('on', activo);
        btn.setAttribute('aria-pressed', String(activo));
        btn.setAttribute(
          'aria-label',
          activo ? `Quitar ${p?.nombre || 'producto'} de favoritos` : `Guardar ${p?.nombre || 'producto'} en favoritos`
        );
        btn.title = activo ? 'Guardado en Mis favoritos' : 'Guardar en Mis favoritos';
      });
    }

function dispararAnimacionLike(el) {
      if (!el || quieto()) return;
      el.classList.remove('like-burst');
      void el.offsetWidth;
      el.classList.add('like-burst');
      setTimeout(() => el.classList.remove('like-burst'), 650);
    }

    /**
     * Alterna el estado de favorito de un producto desde tarjetas o ficha con UI optimista
     * y sincronización asíncrona contra `PUT /api/clientes/perfil`.
     * Requiere sesión activa; si el comprador no ha iniciado sesión, abre el modal de acceso.
     *
     * Por qué (`silenciarEventoListas`): `alternarFavoritoCliente` despacha
     * `EVENTO_LISTAS_ACTUALIZADAS`; silenciarlo temporalmente evita recomputar dos veces
     * el DOM local mientras se refleja el rebote del corazón.
     *
     * @param {string} idProd - Identificador/código de barras del producto en `PRODUCTOS`.
     * @param {HTMLElement|null} [btnEl=null] - Botón de corazón pulsado para animar `like-burst`.
     */
    async function alternarFavoritoEnTienda(idProd, btnEl = null) {
      const p = PRODUCTOS.find(x => String(x.id) === String(idProd));
      if (!p) return;

      if (!usuario?.id_cliente) {
        notificarTienda({
          titulo: 'Inicia sesión para guardar favoritos',
          mensaje: 'Crea listas y accede a tus dulces desde cualquier dispositivo.',
          tipo: 'marca',
          icono: 'favorito'
        });
        abrirCuenta('entrar', false);
        return;
      }

      const payloadProd = {
        id_producto: p.id_db || null,
        codigo_barras: String(p.id),
        nombre_dulce: p.nombre,
        presentacion: p.unidad || 'Pieza',
        precio_unitario: Number(p.precio || 0),
        imagen_url: imgDe(p),
        cantidad: 1
      };

      silenciarEventoListas = true;
      let agregado = false;
      try {
        ({ agregado } = alternarFavoritoCliente(usuario.id_cliente, payloadProd));
      } finally {
        silenciarEventoListas = false;
      }
      recalcularEstadoFavoritos({ porAccionUsuario: true });
      actualizarCorazonesEnDOM();

      if (agregado) {
        dispararAnimacionLike(btnEl);
      }

      notificarTienda({
        titulo: agregado ? 'Guardado en Mis favoritos' : 'Quitado de Mis favoritos',
        mensaje: p.nombre,
        tipo: agregado ? 'marca' : 'neutro',
        icono: agregado ? 'favorito' : 'favorito-off'
      });

      try {
        const { data: sess } = await supabase.auth.getSession();
        const token = sess?.session?.access_token;
        if (!token) return;

        const res = await fetch('/api/clientes/perfil', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            accion: 'alternar_item',
            id_lista: 'favoritos',
            producto: payloadProd
          })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && Array.isArray(data.listas)) {
          guardarListasCliente(usuario.id_cliente, data.listas);
          recalcularEstadoFavoritos();
          actualizarCorazonesEnDOM();
        }
      } catch (err) {
        console.error('[Favoritos Sync]:', err);
      }
    }

    window.addEventListener(
      EVENTO_LISTAS_ACTUALIZADAS,
      () => {
        if (silenciarEventoListas) return;
        recalcularEstadoFavoritos();
        actualizarCorazonesEnDOM();
      },
      { signal }
    );

    /**
     * Adaptador heredado que traduce avisos cortos con emoji al sistema unificado
     * `notificarTienda(...)` (escuchado por `<TiendaToastHost />`).
     *
     * @param {string} msg - Título del aviso.
     * @param {string} [ico='🍬'] - Emoji guía para derivar ícono SVG y variante semántica.
     * @param {string} [subtitulo=''] - Texto secundario opcional.
     */
function avisar(msg, ico = '🍬', subtitulo = '') {
      let tipo = 'marca';
      let icono = 'check';

      if (ico === '🛒') {
        icono = 'carrito';
      } else if (ico === '❤️') {
        icono = 'favorito';
      } else if (ico === '🤍') {
        icono = 'favorito-off';
        tipo = 'neutro';
      } else if (ico === '⚠️') {
        icono = 'alerta';
        tipo = 'alerta';
      } else if (ico === '🔒' || ico === '💜') {
        icono = 'lock';
      } else if (ico === '🎉' || ico === '🪅' || ico === '🎁') {
        icono = 'pinata';
      } else if (ico === '👋' || ico === '📋') {
        icono = 'check';
        tipo = 'exito';
      }

      notificarTienda({
        titulo: msg,
        mensaje: subtitulo,
        tipo,
        icono
      });
    }

    /* ─────────── CATÁLOGO Y FILTROS ─────────── */
    const filtro = { cat:'todos', marca:'', texto:'', rango:null, oferta:false, nuevo:false, temporada:null, orden:'relevancia', pagina:1 };

    /**
     * Evalúa si un producto cumple todos los filtros activos distintos al texto libre
     * (temporada, categoría, marca, oferta, etiqueta "nuevo" y rango de precio).
     *
     * @param {Object} p - Producto del catálogo en memoria.
     * @returns {boolean} `true` si el producto pasa todos los filtros estructurados.
     */
    function coincideSinTexto(p){
      if (filtro.temporada) {
        const temps = Array.isArray(p.temporadas) ? p.temporadas : [];
        const objetivo = String(filtro.temporada).trim().toLowerCase();
        if (!temps.some(t => String(t).trim().toLowerCase() === objetivo)) return false;
      }
      if (filtro.cat !== 'todos' && p.cat !== filtro.cat) return false;
      if (filtro.marca && slugMarca(p.marca) !== slugMarca(filtro.marca)) return false;
      if (filtro.oferta && !p.antes) return false;
      if (filtro.nuevo && p.etiqueta !== 'nuevo') return false;
      if (filtro.rango){
        const r = RANGOS.find(x=>x.id===filtro.rango);
        if (r && (p.precio < r.min || p.precio >= r.max)) return false;
      }
      return true;
    }

    /**
     * Ordena una copia del listado de productos según `filtro.orden`
     * (`menor`, `mayor`, `nombre` o `relevancia` comercial: top -> oferta -> nuevo -> resto).
     *
     * @param {Object[]} lista - Productos ya filtrados.
     * @returns {Object[]} Nueva lista ordenada.
     */
    function ordenar(lista){
      const l = [...lista];
      if (filtro.orden === 'menor')  return l.sort((a,b)=>a.precio-b.precio);
      if (filtro.orden === 'mayor')  return l.sort((a,b)=>b.precio-a.precio);
      if (filtro.orden === 'nombre') return l.sort((a,b)=>a.nombre.localeCompare(b.nombre,'es'));
      const peso = p => (p.etiqueta==='top'?0:p.antes?1:p.etiqueta==='nuevo'?2:3);
      return l.sort((a,b)=>peso(a)-peso(b));
    }

    /**
     * Ejecuta el pipeline completo de filtrado, búsqueda inteligente (`buscarProductosInteligente`),
     * ordenamiento y sugerencia de corrección ortográfica para la vista de catálogo.
     *
     * @returns {{ lista: Object[], esSoloFuzzy: boolean, hayResultadosDirectos: boolean, sugerencia: string|null }}
     */
    function evaluarCatalogo(){
      const base = PRODUCTOS.filter(coincideSinTexto);
      const texto = String(filtro.texto || '').trim();
      if (!texto) {
        return {
          lista: ordenar(base),
          esSoloFuzzy: false,
          hayResultadosDirectos: true,
          sugerencia: null
        };
      }
      const res = buscarProductosInteligente(base, texto, {
        obtenerNombreCategoria: nombreCat
      });
      const listaOrdenada = filtro.orden === 'relevancia' ? res.resultados : ordenar(res.resultados);
      const sugerencia = !res.hayResultadosDirectos
        ? obtenerSugerenciaCorreccion(PRODUCTOS, texto, obtenerCategoriasDisponibles())
        : null;
      return {
        lista: listaOrdenada,
        esSoloFuzzy: res.esSoloFuzzy,
        hayResultadosDirectos: res.hayResultadosDirectos,
        sugerencia
      };
    }

    const filtrados = () => evaluarCatalogo().lista;

    const timersAgregarTarjeta = new Map();
    function capasBotonAgregar(textoBase) {
      return `<span class="btn-add__capas">
        <span class="btn-add__capa btn-add__capa--base">${textoBase}</span>
        <span class="btn-add__capa btn-add__capa--ok" aria-hidden="true">
          <svg class="btn-add__ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
          <span>Agregado</span>
        </span>
      </span>`;
    }

    function tarjeta(p){
      const off = pctOff(p);
      const cinco = p.precio * (1 - CONFIG.descuentoPorProducto);
      const agotado = p.activoWeb === false || (p.stock !== undefined && p.stock <= 0);
      const estStock = obtenerEstadoStock(agotado ? 0 : p.stock);
      const soloCotizar = p.es_transaccional === false;
      const fav = esProductoFavorito(p);

      const sello = agotado ? `<span class="prod__badge prod__badge--agotado">Agotado</span>`
                  : off ? `<span class="prod__badge prod__badge--off"><svg class="prod__badge-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg><span>Rebaja</span></span>`
                  : p.etiqueta==='nuevo' ? `<span class="prod__badge prod__badge--nuevo">Nuevo</span>` : '';

      // Micro-píldora ámbar dentro del área de imagen (esquina inferior izquierda) para NO alterar la altura de la tarjeta
      const pillStockBajo = estStock.esBajo && !agotado
        ? `<span class="prod__stock-bajo"><i class="stock-bajo-dot" aria-hidden="true"></i><span>${escapar(estStock.etiquetaCorta)}</span></span>`
        : '';

      const botonAccion = agotado
        ? `<button type="button" class="btn btn--fantasma btn--bloque btn--sm" disabled>Agotado</button>`
        : soloCotizar
        ? `<a class="btn btn--wa btn--bloque btn--sm" data-wa-cotizar="${p.id}" href="${waLink(`¡Hola! Quiero cotizar por mayoreo: ${p.nombre}`)}" target="_blank" rel="noopener">Cotizar por WhatsApp</a>`
        : `<button type="button" class="btn btn--secundario btn--bloque btn--sm btn-add prod__add" data-add="${p.id}">${capasBotonAgregar('Agregar')}</button>`;

      return `
      <article class="prod${agotado ? ' prod--agotado' : ''}" data-prod-card="${p.id}" style="--c:${colorCat(p.cat)}">
        ${sello}
        <button
          type="button"
          class="prod__fav ${fav ? 'on' : ''}"
          data-fav="${p.id}"
          aria-pressed="${fav}"
          aria-label="${fav ? `Quitar ${escapar(p.nombre)} de favoritos` : `Guardar ${escapar(p.nombre)} en favoritos`}"
          title="${fav ? 'Guardado en Mis favoritos' : 'Guardar en Mis favoritos'}"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
        </button>
        <button class="prod__foto" data-ficha="${p.id}" aria-label="Ver ${escapar(p.nombre)}">
          <img src="${escapar(imgDe(p))}" alt="${escapar(p.nombre)}" loading="lazy" width="180" height="180" onerror="this.src='/img/ICONO.png'">
          ${pillStockBajo}
        </button>
        <div class="prod__cuerpo">
          <p class="prod__cat">${nombreCat(p.cat)}${p.marca ? ` · ${escapar(p.marca)}` : ''}</p>
          <a class="prod__nom" href="#/producto/${p.id}">${escapar(p.nombre)}</a>
          ${p.antes ? `<span class="prod__antes">${dinero(p.antes)}</span>` : ''}
          <p class="prod__precio">${dinero(p.precio)}${off?` <i>${off}% OFF</i>`:''}</p>
          <p class="prod__unidad">${escapar(p.unidad)}</p>
          <p class="prod__envio">Llevando ${CONFIG.piezasParaDescuento}+: ${dinero(cinco)} c/u</p>
          <div class="prod__cta">${botonAccion}</div>
        </div>
      </article>`;
    }

    function pintarCabeceraCategoria(total) {
      const cab = $('#cat-cabecera');
      if (!cab) return;

      const enTemporada = Boolean(filtro.temporada);
      const enCategoria = !enTemporada && filtro.cat !== 'todos';
      const enMarca = Boolean(filtro.marca);
      const marcaNom = enMarca ? nombreMarcaActual(filtro.marca) : '';
      const enOferta = !enTemporada && !enCategoria && !enMarca && filtro.oferta;
      const enNuevo = !enTemporada && !enCategoria && !enMarca && !enOferta && filtro.nuevo;

      const titulo = enTemporada
        ? `Temporada: ${nombreTemporada(filtro.temporada)}`
        : enCategoria && enMarca
        ? `${nombreCat(filtro.cat)} · ${marcaNom}`
        : enCategoria
        ? nombreCat(filtro.cat)
        : enMarca
        ? marcaNom
        : enOferta
        ? 'Ofertas'
        : enNuevo
        ? 'Novedades'
        : 'Todos los productos';
      const color = enCategoria ? colorCat(filtro.cat) : 'var(--marca)';
      const mostrarPunto = enCategoria || enMarca || enTemporada || enOferta || enNuevo;
      const mostrarVolver = enCategoria || enMarca || enTemporada || enOferta || enNuevo;
      const txtTotal = `${total} ${total === 1 ? 'producto' : 'productos'}`;

      const chevIzqSvg = `<svg class="accion-vertodo__ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>`;

      const leyendaOfertas = enOferta
        ? `<span style="width:100%;font-size:12.5px;color:#6B627B;font-weight:600;margin-top:2px;">Exclusivo para compra en línea; no acumulable en tiendas físicas.</span>`
        : '';

      cab.innerHTML = `
        <div class="cat-cab__izq" style="flex-wrap:wrap;">
          ${mostrarPunto ? `<span class="cat-cab__dot" style="background:${color}" aria-hidden="true"></span>` : ''}
          <h2 class="cat-cab__titulo">${escapar(titulo)}</h2>
          <span class="cat-cab__n">${txtTotal}</span>
          ${leyendaOfertas}
        </div>
        ${mostrarVolver ? `<button type="button" class="accion-vertodo accion-vertodo--izq" data-ir-cat="todos">${chevIzqSvg}<span>Ver todos los productos</span></button>` : ''}
      `;
    }

    function pintarMigasCatalogo() {
      const migas = $('#migas-catalogo');
      if (!migas) return;
      const partes = [`<a href="#/" data-ir-cat="todos">Inicio</a>`];
      if (filtro.temporada) {
        partes.push(`<span aria-hidden="true">›</span><span>${escapar(`Temporada: ${nombreTemporada(filtro.temporada)}`)}</span>`);
      } else if (filtro.cat !== 'todos' && filtro.marca) {
        partes.push(`<span aria-hidden="true">›</span><a href="#/" data-ir-cat="${escapar(filtro.cat)}">${escapar(nombreCat(filtro.cat))}</a>`);
        partes.push(`<span aria-hidden="true">›</span><span>${escapar(nombreMarcaActual(filtro.marca))}</span>`);
      } else if (filtro.cat !== 'todos') {
        partes.push(`<span aria-hidden="true">›</span><span>${escapar(nombreCat(filtro.cat))}</span>`);
      } else if (filtro.marca) {
        partes.push(`<span aria-hidden="true">›</span><span>${escapar(nombreMarcaActual(filtro.marca))}</span>`);
      } else if (filtro.oferta) {
        partes.push(`<span aria-hidden="true">›</span><span>Ofertas</span>`);
      } else if (filtro.nuevo) {
        partes.push(`<span aria-hidden="true">›</span><span>Novedades</span>`);
      } else {
        partes.push(`<span aria-hidden="true">›</span><span>Todos los productos</span>`);
      }
      migas.innerHTML = partes.join('');
    }

    function htmlEsqueletosCatalogo(cantidad = 8) {
      const total = Math.max(1, Math.min(CONFIG.porPagina, Number(cantidad) || 8));
      let html = '';
      for (let i = 0; i < total; i++) {
        html += `<div class="prod-skel" aria-hidden="true">
          <div class="prod-skel__foto-wrap"><div class="prod-skel__foto"></div></div>
          <div class="prod-skel__cuerpo">
            <div class="prod-skel__cat">
              <span class="prod-skel__dot"></span>
              <span class="prod-skel__l prod-skel__l--cat"></span>
            </div>
            <div class="prod-skel__nom">
              <span class="prod-skel__l prod-skel__l--nom1"></span>
              <span class="prod-skel__l prod-skel__l--nom2"></span>
            </div>
            <div class="prod-skel__precios">
              <span class="prod-skel__l prod-skel__l--precio"></span>
              <span class="prod-skel__l prod-skel__l--sub"></span>
              <span class="prod-skel__l prod-skel__l--vol"></span>
            </div>
            <span class="prod-skel__btn"></span>
          </div>
        </div>`;
      }
      return html;
    }

    function dispararBarraProgresoCatnav() {
      const barra = $('#catnav-progreso');
      if (!barra || quieto()) return;
      if (timerBarraProgresoRef.current) {
        clearTimeout(timerBarraProgresoRef.current);
        timerBarraProgresoRef.current = null;
      }
      barra.classList.remove('activo');
      void barra.offsetWidth;
      barra.classList.add('activo');
      timerBarraProgresoRef.current = setTimeout(() => {
        barra.classList.remove('activo');
        timerBarraProgresoRef.current = null;
      }, 390);
    }

    function cancelarTransicionCatalogo({ limpiarBarra = true } = {}) {
      if (timerTransicionCatRef.current) {
        clearTimeout(timerTransicionCatRef.current);
        timerTransicionCatRef.current = null;
      }
      if (timerScrollCatRef.current) {
        clearTimeout(timerScrollCatRef.current);
        timerScrollCatRef.current = null;
      }
      if (timerFavPopRef.current) {
        clearTimeout(timerFavPopRef.current);
        timerFavPopRef.current = null;
      }
      if (timerCartPopRef.current) {
        clearTimeout(timerCartPopRef.current);
        timerCartPopRef.current = null;
      }
      if (limpiarBarra && timerBarraProgresoRef.current) {
        clearTimeout(timerBarraProgresoRef.current);
        timerBarraProgresoRef.current = null;
        $('#catnav-progreso')?.classList.remove('activo');
      }
      const rej = $('#rejilla');
      if (rej) {
        rej.style.minHeight = '';
        rej.setAttribute('aria-busy', 'false');
      }
      $('#paginas')?.classList.remove('paginas--cargando');
    }

    let seccionNavActiva = null;

    function actualizarEstadoLinksCatnav() {
      const ruta = window.location.pathname || '/';
      const hash = window.location.hash || '';
      const enCuenta = esVistaCuenta || ruta.startsWith('/mi-cuenta') || hash.startsWith('#/cuenta');
      const enCandyPlus = !enCuenta && (esVistaCandyPlus || ruta.startsWith('/candy-plus'));
      const enProducto = !$('#vista-producto')?.hidden || hash.startsWith('#/producto/');
      const menuAbierto = Boolean($('#catnav-dd-panel')?.classList.contains('abierto'));
      const conCatOMarca = filtro.cat !== 'todos' || Boolean(filtro.marca) || Boolean(filtro.temporada);

      let claveActiva = null;
      if (enCuenta || enProducto) {
        claveActiva = null;
      } else if (enCandyPlus) {
        claveActiva = 'plus';
      } else if (seccionNavActiva === 'pinata') {
        claveActiva = 'pinata';
      } else if (conCatOMarca || menuAbierto) {
        claveActiva = null;
      } else if (filtro.oferta) {
        claveActiva = 'ofertas';
      } else if (filtro.nuevo) {
        claveActiva = 'novedades';
      } else if (ruta === '/' || ruta === '') {
        claveActiva = 'inicio';
      }

      $$('#catnav-links button').forEach(b => {
        let esActivo = false;
        if (b.dataset.irInicio) esActivo = claveActiva === 'inicio';
        else if (b.dataset.irOferta) esActivo = claveActiva === 'ofertas';
        else if (b.dataset.irNuevo) esActivo = claveActiva === 'novedades';
        else if (b.dataset.irSeccion === 'pinata') esActivo = claveActiva === 'pinata';
        else if (b.dataset.irPlus) esActivo = claveActiva === 'plus';

        if (esActivo) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
      });

      const triggerCat = $('#catnav-dd-btn');
      if (triggerCat) {
        triggerCat.classList.toggle('catnav__trigger--activo', !enCuenta && !enProducto && !enCandyPlus && conCatOMarca);
      }
    }
    actualizarNavRef.current = actualizarEstadoLinksCatnav;

    function marcarTransicionRuta(direccion) {
      try {
        sessionStorage.setItem('candy_nav_transicion', direccion);
      } catch (_) {}
      dispararBarraProgresoCatnav();
    }

    function irAInicio() {
      cerrarMenuCategorias();
      cerrarOrden();

      const ruta = window.location.pathname || '/';
      if (ruta !== '/' && ruta !== '') {
        marcarTransicionRuta('hacia-inicio');
        nextRouterRef.current.push('/');
        return;
      }

      const veniaDeOtraVista = !$('#vista-producto')?.hidden || $('#vista-tienda')?.hidden || (location.hash || '').startsWith('#/cuenta');
      const teniaEstado =
        veniaDeOtraVista ||
        seccionNavActiva !== null ||
        Boolean(location.hash && location.hash !== '#/') ||
        filtro.cat !== 'todos' ||
        Boolean(filtro.marca) ||
        Boolean(filtro.temporada) ||
        filtro.oferta ||
        filtro.nuevo ||
        Boolean(filtro.rango) ||
        Boolean(filtro.texto);

      seccionNavActiva = null;

      if (!teniaEstado) {
        actualizarEstadoLinksCatnav();
        window.scrollTo({ top: 0, behavior: quieto() ? 'auto' : 'smooth' });
        return;
      }

      Object.assign(filtro, {
        cat: 'todos',
        marca: '',
        texto: '',
        rango: null,
        oferta: false,
        nuevo: false,
        temporada: null,
        pagina: 1
      });
      establecerTextoBusqueda('');
      if (location.hash) {
        try {
          window.history.pushState({ categoria: 'todos', marca: '' }, '', '/');
        } catch (_) {
          location.hash = '';
        }
      } else {
        sincronizarUrlCategoria('todos', '', true);
      }
      router({ omitirTransicionVolver: true });
      transicionarSeccionCatalogo({ hacerScroll: false });
      window.scrollTo({ top: 0, behavior: quieto() ? 'auto' : 'smooth' });
    }

    function transicionarSeccionCatalogo({ hacerScroll = true } = {}) {
      cerrarMenuCategorias();
      cerrarOrden();
      cancelarTransicionCatalogo({ limpiarBarra: false });

      const lista = filtrados();

      if (quieto()) {
        pintarCatalogo({ animar: true, stagger: false, animarCabecera: false });
        if (hacerScroll) irArriba({ soloSiLejos: true });
        return;
      }

      if (lista.length === 0) {
        dispararBarraProgresoCatnav();
        pintarCatalogo({ animar: true, stagger: false, animarCabecera: true });
        if (hacerScroll) {
          timerScrollCatRef.current = setTimeout(() => {
            timerScrollCatRef.current = null;
            irArriba({ soloSiLejos: true });
          }, 20);
        }
        return;
      }

      dispararBarraProgresoCatnav();
      pintarFiltros();
      pintarMenuCategorias();
      actualizarEstadoLinksCatnav();
      $$('#rubros .rubro').forEach(b =>
        b.setAttribute('aria-current', String(b.dataset.irCat === filtro.cat && !filtro.temporada))
      );

      const rej = $('#rejilla');
      const pag = $('#paginas');
      if (pag) pag.classList.add('paginas--cargando');

      if (rej) {
        const altoPrevio = rej.offsetHeight;
        if (altoPrevio > 220) rej.style.minHeight = `${altoPrevio}px`;
        rej.setAttribute('aria-busy', 'true');
        rej.classList.remove('rejilla--entrada', 'rejilla--stagger');
        rej.innerHTML = htmlEsqueletosCatalogo(Math.min(lista.length, CONFIG.porPagina));
        $('#vacio').hidden = true;
      }

      if (hacerScroll) {
        timerScrollCatRef.current = setTimeout(() => {
          timerScrollCatRef.current = null;
          irArriba({ soloSiLejos: true });
        }, 20);
      }

      timerTransicionCatRef.current = setTimeout(() => {
        timerTransicionCatRef.current = null;
        if (rej) {
          rej.style.minHeight = '';
          rej.setAttribute('aria-busy', 'false');
        }
        if (pag) pag.classList.remove('paginas--cargando');
        pintarCatalogo({ animar: true, stagger: true, animarCabecera: true });
      }, 210);
    }

    /**
     * Renderiza la rejilla paginada del catálogo, chips de filtros activos, migas de pan,
     * pista de búsqueda aproximada/sin resultados y controles de paginación.
     *
     * @param {{ animar?: boolean, stagger?: boolean, animarCabecera?: boolean }} [opciones]
     */
    function pintarCatalogo({ animar = false, stagger = false, animarCabecera = false } = {}){
      const evalCat = evaluarCatalogo();
      const lista = evalCat.lista;
      const paginas = Math.max(1, Math.ceil(lista.length / CONFIG.porPagina));
      filtro.pagina = Math.min(filtro.pagina, paginas);

      const desde = (filtro.pagina - 1) * CONFIG.porPagina;
      const pagina = lista.slice(desde, desde + CONFIG.porPagina);

      const pistaEl = $('#busqueda-pista');
      if (pistaEl) {
        const textoBusq = String(filtro.texto || '').trim();
        const mostrarPista = Boolean(textoBusq) && (lista.length === 0 || evalCat.esSoloFuzzy);
        if (mostrarPista) {
          const msg = lista.length === 0
            ? `No encontramos coincidencias exactas para “${escapar(textoBusq)}”.`
            : `Mostrando resultados aproximados para “${escapar(textoBusq)}”.`;
          const btnSug = evalCat.sugerencia
            ? `<button type="button" class="busqueda-pista__sug" data-pista-corregir="${escapar(evalCat.sugerencia)}">¿Quisiste decir <strong>«${escapar(evalCat.sugerencia)}»</strong>?</button>`
            : '';
          const btnLimpiar = `<button type="button" class="busqueda-pista__limpiar" data-pista-limpiar="1">Limpiar búsqueda</button>`;
          pistaEl.innerHTML = `<span class="busqueda-pista__txt">${msg}</span><span class="busqueda-pista__acc">${btnSug}${btnLimpiar}</span>`;
          pistaEl.hidden = false;
        } else {
          pistaEl.innerHTML = '';
          pistaEl.hidden = true;
        }
      }

      const rej = $('#rejilla');
      if (rej) {
        rej.style.minHeight = '';
        rej.setAttribute('aria-busy', 'false');
        rej.classList.remove('rejilla--entrada', 'rejilla--stagger');
        rej.innerHTML = pagina.map(tarjeta).join('');
        if (animar && pagina.length > 0) {
          void rej.offsetWidth;
          if (stagger && !quieto()) {
            rej.classList.add('rejilla--stagger');
          } else {
            rej.classList.add('rejilla--entrada');
          }
        }
      }

      const vacioEl = $('#vacio');
      if (vacioEl) {
        vacioEl.hidden = lista.length > 0;
        if (lista.length === 0 && animar) {
          vacioEl.classList.remove('vacio--entrada');
          void vacioEl.offsetWidth;
          vacioEl.classList.add('vacio--entrada');
        }
      }

      pintarMigasCatalogo();
      pintarCabeceraCategoria(lista.length);

      $('#conteo').innerHTML = lista.length
        ? `<b>${lista.length}</b> ${lista.length===1?'producto':'productos'}` +
          (paginas>1 ? ` · página ${filtro.pagina} de ${paginas}` : '')
        : '';

      const chips = [];
      if (filtro.temporada) chips.push({k:'temporada', t:`Temporada: ${nombreTemporada(filtro.temporada)}`});
      if (filtro.texto)  chips.push({k:'texto', t:`“${filtro.texto}”`});
      if (filtro.cat!=='todos') chips.push({k:'cat', t:nombreCat(filtro.cat)});
      if (filtro.marca)  chips.push({k:'marca', t:nombreMarcaActual(filtro.marca)});
      if (filtro.rango)  chips.push({k:'rango', t:(RANGOS.find(r=>r.id===filtro.rango)||{}).nombre});
      if (filtro.oferta) chips.push({k:'oferta', t:'Con descuento'});
      if (filtro.nuevo)  chips.push({k:'nuevo', t:'Novedades'});

      const svgCerrarChip = `<svg class="chip__x" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
      const chipsCont = $('#chips-activos');
      if (chipsCont) {
        chipsCont.innerHTML = chips.map(c =>
          `<button type="button" class="chip" data-quitar="${c.k}"><span>${escapar(c.t)}</span>${svgCerrarChip}</button>`).join('');
      }

      if (animarCabecera && !quieto()) {
        [$('#migas-catalogo'), $('#cat-cabecera'), chipsCont].forEach(el => {
          if (!el) return;
          el.classList.remove('cat-cab--entrada');
          void el.offsetWidth;
          el.classList.add('cat-cab--entrada');
        });
      }

      pintarPaginas(paginas);
      $('#paginas')?.classList.remove('paginas--cargando');
      pintarFiltros();
      pintarMenuCategorias();
      actualizarEstadoLinksCatnav();
      $$('#rubros .rubro').forEach(b =>
        b.setAttribute('aria-current', String(b.dataset.irCat === filtro.cat && !filtro.temporada))
      );
    }

    function pintarPaginas(total){
      const cont = $('#paginas');
      if (!cont) return;
      if (total <= 1){ cont.innerHTML=''; return; }
      const act = filtro.pagina;
      const nums = new Set([1, total, act, act-1, act+1]);
      const orden = [...nums].filter(n=>n>=1&&n<=total).sort((a,b)=>a-b);
      const chevIzq = `<svg class="paginas__ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>`;
      const chevDer = `<svg class="paginas__ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>`;

      let html = `<button type="button" class="paginas__nav" data-pag="${act-1}" aria-label="Página anterior" ${act===1?'disabled':''}>${chevIzq}</button>`;
      let prev = 0;
      orden.forEach(n=>{
        if (prev && n - prev > 1) html += `<span class="paginas__dots" aria-hidden="true">…</span>`;
        html += `<button type="button" data-pag="${n}" aria-current="${n===act}">${n}</button>`;
        prev = n;
      });
      html += `<button type="button" class="paginas__nav" data-pag="${act+1}" aria-label="Página siguiente" ${act===total?'disabled':''}>${chevDer}</button>`;
      cont.innerHTML = html;
    }

    const OPCIONES_ORDEN = [
      { value: 'relevancia', label: 'Más relevantes' },
      { value: 'menor',      label: 'Menor precio' },
      { value: 'mayor',      label: 'Mayor precio' },
      { value: 'nombre',     label: 'Nombre A-Z' }
    ];

    function sincronizarOrdenUI() {
      const actual = OPCIONES_ORDEN.find(o => o.value === filtro.orden) || OPCIONES_ORDEN[0];
      const lbl = $('#orden-lbl');
      if (lbl) lbl.textContent = actual.label;
      $$('#orden-menu [role="option"]').forEach(opt => {
        const sel = opt.dataset.orden === actual.value;
        opt.setAttribute('aria-selected', String(sel));
      });
    }

    function pintarFiltros(){
      const chkPrecioSvg = `<svg class="fprecio__chk" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
      const ulPrecio = $('#f-precio');
      if (ulPrecio) {
        ulPrecio.innerHTML = RANGOS.map(r=>{
          const activo = filtro.rango === r.id;
          return `<li><button type="button" class="fprecio__btn" data-frango="${r.id}" aria-current="${activo}">
            <span>${r.nombre}</span>${activo ? chkPrecioSvg : ''}
          </button></li>`;
        }).join('');
      }

      const inpOferta = $('#f-oferta');
      const inpNuevo = $('#f-nuevo');
      if (inpOferta) inpOferta.checked = filtro.oferta;
      if (inpNuevo) inpNuevo.checked = filtro.nuevo;

      const hayActivos =
        filtro.cat !== 'todos' ||
        Boolean(filtro.marca) ||
        Boolean(filtro.rango) ||
        filtro.oferta ||
        filtro.nuevo ||
        Boolean(filtro.temporada) ||
        Boolean(filtro.texto);
      const btnLimpiar = $('#f-limpiar');
      if (btnLimpiar) btnLimpiar.hidden = !hayActivos;

      sincronizarOrdenUI();
    }

    function obtenerOffsetFijoCatalogo() {
      const head = $('.head');
      const catnav = $('.catnav');
      const headH = head ? head.getBoundingClientRect().height : 80;
      const catSticky = catnav && window.getComputedStyle(catnav).position === 'sticky';
      const catH = catSticky ? catnav.getBoundingClientRect().height : 0;
      return headH + catH + 14;
    }

    function irArriba({ soloSiLejos = false } = {}) {
      const el = $('#catalogo');
      if (!el) return;
      const offset = obtenerOffsetFijoCatalogo();
      const rect = el.getBoundingClientRect();
      if (soloSiLejos) {
        const porDebajo = rect.top < offset - 16;
        const muyPorArriba = rect.top > Math.min(offset + 140, window.innerHeight * 0.48);
        if (!porDebajo && !muyPorArriba) return;
      }
      const destinoY = Math.max(0, window.scrollY + rect.top - offset);
      window.scrollTo({ top: destinoY, behavior: quieto() ? 'auto' : 'smooth' });
    }

    const abrirVelo = () => {
      const v = $('#velo');
      if (!v) return;
      v.classList.add('abierto');
      v.setAttribute('aria-hidden', 'false');
    };
    const cerrarVelo = () => {
      const v = $('#velo');
      if (!v) return;
      v.classList.remove('abierto');
      v.setAttribute('aria-hidden', 'true');
    };
    const carritoAbierto = () => Boolean($('#carrito')?.classList.contains('abierto'));

    const abrirFiltros  = ()=>{ $('#filtros').classList.add('on'); abrirVelo(); };
    const cerrarFiltros = ()=>{
      $('#filtros').classList.remove('on');
      if (!carritoAbierto()) cerrarVelo();
    };

    $('#filtros').addEventListener('click', e=>{
      const r = e.target.closest('[data-frango]');
      if (r){
        seccionNavActiva = null;
        cancelarTransicionCatalogo();
        filtro.rango = filtro.rango===r.dataset.frango ? null : r.dataset.frango;
        filtro.pagina = 1;
        pintarCatalogo({ animar: true });
      }
    }, { signal });

    $('#f-oferta').addEventListener('change', e=>{ seccionNavActiva = null; cancelarTransicionCatalogo(); filtro.oferta=e.target.checked; filtro.pagina=1; pintarCatalogo({ animar: true }); }, { signal });
    $('#f-nuevo').addEventListener('change',  e=>{ seccionNavActiva = null; cancelarTransicionCatalogo(); filtro.nuevo =e.target.checked; filtro.pagina=1; pintarCatalogo({ animar: true }); }, { signal });
    $('#f-limpiar').addEventListener('click', ()=>{
      seccionNavActiva = null;
      const teniaSeccion = filtro.cat !== 'todos' || Boolean(filtro.marca) || Boolean(filtro.temporada);
      Object.assign(filtro,{cat:'todos',marca:'',texto:'',rango:null,oferta:false,nuevo:false,temporada:null,pagina:1});
      establecerTextoBusqueda(''); sincronizarUrlCategoria('todos', '', true); cerrarFiltros();
      if (teniaSeccion) transicionarSeccionCatalogo({ hacerScroll: false });
      else { cancelarTransicionCatalogo(); pintarCatalogo({ animar: true }); }
    }, { signal });

    const ordenWrap = $('#orden-wrap');
    const ordenBtn  = $('#orden-btn');
    const ordenMenu = $('#orden-menu');
    const ordenAbierto = () => ordenWrap?.classList.contains('abierto');
    const cerrarOrden = () => {
      ordenWrap?.classList.remove('abierto');
      ordenBtn?.setAttribute('aria-expanded', 'false');
    };
    const abrirOrden = (enfocarActual = false) => {
      cerrarSug();
      ordenWrap?.classList.add('abierto');
      ordenBtn?.setAttribute('aria-expanded', 'true');
      if (enfocarActual && ordenMenu) {
        const sel = ordenMenu.querySelector('[aria-selected="true"]') || ordenMenu.querySelector('[role="option"]');
        sel?.focus();
      }
    };
    const aplicarOrden = (val, devolverFoco = false) => {
      if (!OPCIONES_ORDEN.some(o => o.value === val)) return;
      cancelarTransicionCatalogo();
      filtro.orden = val;
      filtro.pagina = 1;
      cerrarOrden();
      if (devolverFoco) ordenBtn?.focus();
      pintarCatalogo({ animar: true });
    };

    ordenBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (ordenAbierto()) cerrarOrden();
      else abrirOrden(false);
    }, { signal });
    ordenBtn?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        abrirOrden(true);
      } else if (e.key === 'Escape' && ordenAbierto()) {
        e.preventDefault();
        cerrarOrden();
      }
    }, { signal });
    ordenMenu?.addEventListener('click', (e) => {
      const opt = e.target.closest('[role="option"]');
      if (!opt) return;
      aplicarOrden(opt.dataset.orden, false);
    }, { signal });
    ordenMenu?.addEventListener('keydown', (e) => {
      const opts = $$('[role="option"]', ordenMenu);
      const idx = opts.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        opts[(idx + 1) % opts.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        opts[(idx - 1 + opts.length) % opts.length]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        opts[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        opts[opts.length - 1]?.focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const actual = document.activeElement?.closest('[role="option"]');
        if (actual) aplicarOrden(actual.dataset.orden, true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cerrarOrden();
        ordenBtn?.focus();
      } else if (e.key === 'Tab') {
        cerrarOrden();
      }
    }, { signal });
    document.addEventListener('click', (e) => {
      if (ordenAbierto() && !e.target.closest('#orden-wrap')) cerrarOrden();
    }, { signal });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && ordenAbierto()) {
        cerrarOrden();
        ordenBtn?.focus();
      }
    }, { signal });
    $('#chips-activos').addEventListener('click', e=>{
      const b = e.target.closest('[data-quitar]');
      if (!b) return;
      seccionNavActiva = null;
      const k = b.dataset.quitar;
      const cambiaSeccion = k === 'cat' || k === 'marca' || k === 'temporada';
      if (k==='texto'){ filtro.texto=''; establecerTextoBusqueda(''); }
      else if (k==='cat'){ filtro.cat='todos'; sincronizarUrlCategoria('todos', filtro.marca, true); }
      else if (k==='marca'){ filtro.marca=''; sincronizarUrlCategoria(filtro.cat, '', true); }
      else if (k==='rango') filtro.rango=null;
      else if (k==='temporada') filtro.temporada=null;
      else filtro[k]=false;
      filtro.pagina=1;
      if (cambiaSeccion) transicionarSeccionCatalogo({ hacerScroll: false });
      else { cancelarTransicionCatalogo(); pintarCatalogo({ animar: true }); }
    }, { signal });
    $('#paginas').addEventListener('click', e=>{
      const b = e.target.closest('[data-pag]');
      if (!b || b.disabled) return;
      cancelarTransicionCatalogo();
      filtro.pagina = +b.dataset.pag;
      pintarCatalogo({ animar: true });
      irArriba();
    }, { signal });
    $('#abrir-filtros').addEventListener('click', abrirFiltros, { signal });
    $('#filtros-cerrar').addEventListener('click', ()=>{ cerrarFiltros(); }, { signal });

    /* ─────────── FICHA DE PRODUCTO ─────────── */
    let cantidadFicha = 1;
    /**
     * Renderiza la vista de detalle de producto (`#vista-producto`) con controles de cantidad,
     * cálculo de ahorro por volumen (>= 5 piezas = -5%), botón de favorito, productos
     * relacionados y registro único de métrica `vista_producto`.
     *
     * Por qué (`firmaFichaActivaRef` + `preservarEstado`): al llegar un evento Realtime mientras
     * el cliente ya mira la ficha, evita reconstruir innecesariamente el DOM ni reiniciar la cantidad elegida.
     *
     * @param {Object} p - Producto a mostrar.
     * @param {{ preservarEstado?: boolean }} [opciones]
     */
    function pintarFicha(p, { preservarEstado = false } = {}){
      const idActual = String(p.id);
      const esMismoProducto =
        String(productoFichaActivoRef.current || '') === idActual &&
        !$('#vista-producto')?.hidden;
      const topeMax = p.tope || 20;
      const fav = esProductoFavorito(p);
      const firma = JSON.stringify([
        idActual,
        p.nombre,
        p.marca || '',
        p.cat,
        p.unidad,
        p.precio,
        p.antes || null,
        p.stock ?? null,
        p.tope || 20,
        p.es_transaccional !== false,
        p.etiqueta || '',
        p.img || '',
        JSON.stringify(p.imagenes || []),
        p.desc || '',
        fav
      ]);

      if (preservarEstado && esMismoProducto && firmaFichaActivaRef.current === firma) {
        return;
      }

      if (preservarEstado && esMismoProducto) {
        cantidadFicha = Math.max(1, Math.min(cantidadFicha, topeMax));
      } else {
        cantidadFicha = 1;
      }

      const off = pctOff(p);
      const conDesc = p.precio * CONFIG.piezasParaDescuento * (1-CONFIG.descuentoPorProducto);
      const agotado = p.activoWeb === false || (p.stock !== undefined && p.stock <= 0);
      const estStockFicha = obtenerEstadoStock(agotado ? 0 : p.stock);
      const soloCotizar = p.es_transaccional === false;
      const descripcionFinal = p.desc && p.desc.trim()
        ? p.desc
        : `${p.nombre} en presentación ${p.unidad}. Disponible para compra en línea y recolección en sucursal.`;

      if (!esMismoProducto) {
        registrarVistaProductoUnica(supabase, {
          id_producto: p.id_db || null,
          codigo_barras: idActual,
          nombre_producto: p.nombre,
          categoria: nombreCat(p.cat),
          valor_texto: agotado ? 'agotado' : (off > 0 ? `oferta_${off}` : 'normal'),
          monto: Number(p.precio || 0),
          id_cliente: usuario?.id_cliente || null
        });
      }

      const botonesFicha = agotado
        ? `<button class="btn btn--fantasma ficha__add" disabled>Agotado</button>`
        : soloCotizar
        ? `<a class="btn btn--wa ficha__add" data-wa-cotizar="${p.id}" href="${waLink(`¡Hola! Quiero cotizar por mayoreo: ${p.nombre} (${p.unidad})`)}" target="_blank" rel="noopener">Cotizar por WhatsApp</a>`
        : `<button type="button" class="btn btn--primario btn-add ficha__add" id="f-add">${capasBotonAgregar('Agregar al carrito')}</button>`;

      const catColor = obtenerCategoriasDisponibles().find(c => c.id === p.cat)?.color || 'var(--marca)';
      const svgCamionFicha = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1" y="4" width="14" height="11" rx="2" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 8h4l3 3.5V15h-7V8z" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6" cy="18" r="2.2" stroke-width="1.9"/><circle cx="18.5" cy="18" r="2.2" stroke-width="1.9"/></svg>`;
      const svgTagFicha = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><line x1="7" y1="7" x2="7.01" y2="7" stroke-width="2.4" stroke-linecap="round"/></svg>`;
      const svgMenosFicha = `<svg viewBox="0 0 24 24" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12" stroke-width="2.2" stroke-linecap="round"/></svg>`;
      const svgMasFicha = `<svg viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" stroke-width="2.2" stroke-linecap="round"/><line x1="5" y1="12" x2="19" y2="12" stroke-width="2.2" stroke-linecap="round"/></svg>`;
      const svgTiendaFicha = `<svg class="ficha__meta-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9l1.5-5h15L21 9" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 11.5V20h14v-8.5" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      const svgTarjetaFicha = `<svg class="ficha__meta-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2.5" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><line x1="2" y1="10" x2="22" y2="10" stroke-width="1.85"/></svg>`;

      // Prepara la galería multi-imagen del producto (desde `tbl_producto_imagenes`, o portada única)
      const etiquetasVistaLabel = {
        frente: 'Frente',
        lado: 'Costado',
        atras: 'Atrás',
        detalle: 'Detalle'
      };
      const galeriaFicha = (Array.isArray(p.imagenes) && p.imagenes.length > 0
        ? p.imagenes
        : [{ url: imgDe(p), vista: 'frente' }]
      )
        .filter(item => item && item.url)
        .map((item, idx) => {
          const urlNorm =
            item.url.startsWith('http') ||
            item.url.startsWith('data:') ||
            item.url.startsWith('blob:') ||
            item.url.startsWith('/')
              ? item.url
              : `/${item.url}`;
          return {
            url: urlNorm,
            etiqueta: etiquetasVistaLabel[item.vista] || `Vista ${idx + 1}`
          };
        });
      const tieneMultiFotos = galeriaFicha.length > 1;
      const htmlMiniaturas = tieneMultiFotos
        ? `<div class="ficha__thumbs" role="tablist" aria-label="Vistas del producto">
            ${galeriaFicha
              .map(
                (foto, idx) => `<button
                  type="button"
                  class="ficha__thumb ${idx === 0 ? 'activo' : ''}"
                  data-ficha-img-idx="${idx}"
                  role="tab"
                  aria-selected="${idx === 0}"
                  aria-label="Ver ${escapar(foto.etiqueta)} de ${escapar(p.nombre)}"
                  title="${escapar(foto.etiqueta)}"
                >
                  <img src="${escapar(foto.url)}" alt="${escapar(`${p.nombre} — ${foto.etiqueta}`)}" loading="lazy" onerror="this.src='/img/ICONO.png'">
                  <span class="ficha__thumb-lbl">${escapar(foto.etiqueta)}</span>
                </button>`
              )
              .join('')}
          </div>`
        : '';

      $('#vista-producto').innerHTML = `
      <div class="ficha">
        <nav class="migas" aria-label="Ubicación">
          <a href="#/">Inicio</a><span aria-hidden="true">›</span>
          <a href="#/" data-ir-cat="${p.cat}">${nombreCat(p.cat)}</a>
          <span aria-hidden="true">›</span><span>${escapar(p.nombre)}</span>
        </nav>
        <div class="ficha__caja">
          <div class="ficha__galeria ${tieneMultiFotos ? 'ficha__galeria--multi' : ''}">
            <div class="ficha__galeria-main">
              ${
                tieneMultiFotos
                  ? `<button type="button" class="ficha__galeria-nav ficha__galeria-nav--prev" id="f-img-prev" aria-label="Foto anterior">‹</button>`
                  : ''
              }
              <img id="f-img-main" src="${escapar(galeriaFicha[0]?.url || imgDe(p))}" alt="${escapar(p.nombre)}" width="420" height="420" onerror="this.src='/img/ICONO.png'">
              ${
                tieneMultiFotos
                  ? `<button type="button" class="ficha__galeria-nav ficha__galeria-nav--next" id="f-img-next" aria-label="Siguiente foto">›</button>`
                  : ''
              }
            </div>
            ${htmlMiniaturas}
          </div>
          <div class="ficha__info">
            <div class="ficha__top">
              <p class="ficha__cat">
                <span class="ficha__cat-dot" style="background:${catColor}" aria-hidden="true"></span>
                <span>${nombreCat(p.cat)}${p.marca ? ` · ${escapar(p.marca)}` : ''}${p.etiqueta==='top'?' · Más vendido':''}</span>
              </p>
              <button
                type="button"
                class="prod__fav prod__fav--ficha ${fav ? 'on' : ''}"
                id="f-fav"
                data-fav="${p.id}"
                aria-pressed="${fav}"
                aria-label="${fav ? `Quitar ${escapar(p.nombre)} de favoritos` : `Guardar ${escapar(p.nombre)} en favoritos`}"
                title="${fav ? 'Guardado en Mis favoritos' : 'Guardar en Mis favoritos'}"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              </button>
            </div>
            <h1 class="ficha__nom">${escapar(p.nombre)}</h1>
            ${p.antes?`<p class="ficha__antes">${dinero(p.antes)}</p>`:''}
            <p class="ficha__precio"><span>${dinero(p.precio)}</span>${off?`<span class="ficha__off">${off}% OFF</span>`:''}</p>
            <div class="ficha__unidad-fila">
              <p class="ficha__unidad">Presentación: <b>${escapar(p.unidad)}</b></p>
              ${estStockFicha.esBajo && !agotado
                ? `<span class="ficha__stock-bajo"><i class="stock-bajo-dot" aria-hidden="true"></i><span>${escapar(estStockFicha.etiquetaLarga)}</span></span>`
                : ''}
            </div>
            <p class="ficha__envio">
              <span class="ficha__envio-ico" aria-hidden="true">${svgCamionFicha}</span>
              <span>Envío a domicilio en Puebla por ${dinero(CONFIG.costoEnvio)} · recoge gratis en sucursal</span>
            </p>
            <div class="ficha__vol" id="f-vol">
              <span class="ficha__vol-ico" aria-hidden="true">${svgTagFicha}</span>
              <span>Llevando <b>${CONFIG.piezasParaDescuento} o más piezas</b> de este producto,
              el precio baja a <b>${dinero(conDesc/CONFIG.piezasParaDescuento)}</b> cada una.</span>
            </div>
            <p class="ficha__desc">${escapar(descripcionFinal)}</p>
            <div class="ficha__compra">
              <div class="ficha__compra-fila">
                <div class="cantidad__ctrl">
                  <button type="button" id="f-menos" aria-label="Menos">${svgMenosFicha}</button>
                  <span id="f-cant">1</span>
                  <button type="button" id="f-mas" aria-label="Más">${svgMasFicha}</button>
                </div>
                ${botonesFicha}
              </div>
              <div class="ficha__progreso" id="f-progreso">
                <small class="ficha__nota" id="f-nota"></small>
                <span class="ficha__prog-bar" aria-hidden="true"><i id="f-prog-fill"></i></span>
              </div>
            </div>
            <div class="ficha__meta">
              <span class="ficha__meta-it">${svgTiendaFicha}<span>Recoge sin costo en cualquiera de nuestras 8 sucursales de entrega.</span></span>
              <span class="ficha__meta-it">${svgTarjetaFicha}<span>Paga con tarjeta o transferencia, o en efectivo al recoger en tienda.</span></span>
            </div>
          </div>
        </div>
      </div>`;

      $('#vista-tienda').hidden = true;
      $('#vista-producto').hidden = false;
      const debiaSubirAlTope = !esMismoProducto && !preservarEstado;
      productoFichaActivoRef.current = idActual;
      firmaFichaActivaRef.current = firma;
      if (debiaSubirAlTope) {
        window.scrollTo(0, 0);
      }

      const nota = ()=>{
        const aplicaVol = cantidadFicha >= CONFIG.piezasParaDescuento;
        const pct = Math.min(100, Math.round((cantidadFicha / CONFIG.piezasParaDescuento) * 100));
        $('#f-cant').textContent = cantidadFicha;
        $('#f-nota').textContent = aplicaVol
          ? `Aplica −5%: ${dinero(p.precio*cantidadFicha*(1-CONFIG.descuentoPorProducto))}`
          : `Faltan ${CONFIG.piezasParaDescuento-cantidadFicha} para el 5%`;
        $('#f-progreso')?.classList.toggle('ficha__progreso--ok', aplicaVol);
        $('#f-vol')?.classList.toggle('ficha__vol--activo', aplicaVol);
        const fill = $('#f-prog-fill');
        if (fill) fill.style.width = `${pct}%`;
      };
      const limiteFicha = Math.max(
        1,
        Math.min(p.tope || 20, p.stock !== undefined ? Math.max(1, Number(p.stock)) : 99)
      );
      if (cantidadFicha > limiteFicha) cantidadFicha = limiteFicha;
      nota();

      $('#f-menos').addEventListener('click', ()=>{ if(cantidadFicha>1) cantidadFicha--; nota(); });
      $('#f-mas').addEventListener('click',   ()=>{
        if (agotado) return;
        const maxActual = Math.max(1, Math.min(p.tope || 20, p.stock !== undefined ? Number(p.stock) : 99));
        if (cantidadFicha < maxActual) {
          cantidadFicha++;
          nota();
        } else if (p.stock !== undefined && Number(p.stock) < (p.tope || 20)) {
          avisar(`Solo quedan ${p.stock} ${Number(p.stock) === 1 ? 'pieza disponible' : 'piezas disponibles'}`, '⚠️');
        }
      });

      // Selector interactivo de galería cuando el producto cuenta con 2 o más fotografías
      if (tieneMultiFotos) {
        let idxFotoActiva = 0;
        const imgPrincipalEl = $('#f-img-main');
        const botonesThumb = $$('#vista-producto .ficha__thumb');

        const seleccionarFoto = (nuevoIdx) => {
          const total = galeriaFicha.length;
          idxFotoActiva = ((nuevoIdx % total) + total) % total;
          const elegida = galeriaFicha[idxFotoActiva];
          if (imgPrincipalEl && elegida) {
            imgPrincipalEl.src = elegida.url;
            imgPrincipalEl.alt = `${p.nombre} — ${elegida.etiqueta}`;
          }
          botonesThumb.forEach((btn, i) => {
            const esActiva = i === idxFotoActiva;
            btn.classList.toggle('activo', esActiva);
            btn.setAttribute('aria-selected', String(esActiva));
          });
        };

        botonesThumb.forEach(btn => {
          btn.addEventListener('click', () => {
            const i = Number(btn.getAttribute('data-ficha-img-idx'));
            if (Number.isFinite(i)) seleccionarFoto(i);
          });
        });

        $('#f-img-prev')?.addEventListener('click', () => seleccionarFoto(idxFotoActiva - 1));
        $('#f-img-next')?.addEventListener('click', () => seleccionarFoto(idxFotoActiva + 1));
      }

      const btnAdd = $('#f-add');
      if (btnAdd) {
        let timerAgregado = null;
        btnAdd.addEventListener('click', function() {
          if (!agregar(p.id, cantidadFicha, false, 'ficha')) return;
          if (timerAgregado) clearTimeout(timerAgregado);
          this.classList.add('btn-add--agregado');
          this.classList.remove('btn-add--pulso');
          void this.offsetWidth;
          this.classList.add('btn-add--pulso');
          timerAgregado = setTimeout(() => {
            this.classList.remove('btn-add--agregado', 'btn-add--pulso');
            timerAgregado = null;
          }, 1200);
        });
      }
    }

    /**
     * Enrutador interno basado en `location.hash` que coordina las vistas `#/cuenta/<sec>`,
     * `#/producto/<id>` y la tienda principal (`#vista-tienda`), respetando rutas externas
     * de Next.js (`/candy-plus` y `/mi-cuenta`) y protegiendo `#/cuenta` si no hay sesión.
     *
     * @param {{ omitirTransicionVolver?: boolean }} [opciones]
     */
    function router({ omitirTransicionVolver = false } = {}){
      const h = location.hash;
      const saliaDeProducto = !$('#vista-producto')?.hidden;
      const mCuenta = h.match(/^#\/cuenta(?:\/([a-z0-9_-]+))?$/i);
      if (mCuenta) {
        if (!usuario) {
          location.hash = '#/';
          abrirCuenta('entrar', false);
          return;
        }
        seccionNavActiva = null;
        cerrarMenuCategorias();
        cerrarOrden();
        $('#vista-tienda').hidden = true;
        $('#vista-producto').hidden = true;
        productoFichaActivoRef.current = null;
        firmaFichaActivaRef.current = '';
        setSeccionCuenta(mCuenta[1] || 'inicio');
        actualizarEstadoLinksCatnav();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      setSeccionCuenta(null);

      const m = h.match(/^#\/producto\/(.+)$/);
      if (m){
        const p = PRODUCTOS.find(x=>String(x.id)===String(m[1]));
        if (p){
          seccionNavActiva = null;
          cerrarMenuCategorias();
          cerrarOrden();
          pintarFicha(p);
          actualizarEstadoLinksCatnav();
          return;
        }
      }
      $('#vista-producto').hidden = true;
      productoFichaActivoRef.current = null;
      firmaFichaActivaRef.current = '';
      if (esVistaCuenta) {
        $('#vista-tienda').hidden = true;
        actualizarEstadoLinksCatnav();
        return;
      }
      if (esVistaCandyPlus) {
        $('#vista-tienda').hidden = true;
        actualizarEstadoLinksCatnav();
        return;
      }
      $('#vista-tienda').hidden = false;
      if (!omitirTransicionVolver && h === '#pinata') {
        seccionNavActiva = 'pinata';
      } else if (omitirTransicionVolver || (h && h !== '#/' && h !== '#pinata')) {
        seccionNavActiva = null;
      }
      actualizarEstadoLinksCatnav();
      if (saliaDeProducto && !omitirTransicionVolver && (!h || h === '#/' || h === '#catalogo')) {
        transicionarSeccionCatalogo({ hacerScroll: true });
        return;
      }
      if (!omitirTransicionVolver && h && h.length>1 && !h.startsWith('#/')){
        const el = document.getElementById(h.slice(1));
        if (el) {
          setTimeout(() => {
            if (h === '#pinata') {
              const offset = obtenerOffsetFijoCatalogo();
              const destinoY = Math.max(0, window.scrollY + el.getBoundingClientRect().top - offset);
              window.scrollTo({ top: destinoY, behavior: quieto() ? 'auto' : 'smooth' });
            } else {
              el.scrollIntoView({ behavior: quieto() ? 'auto' : 'smooth' });
            }
          }, 60);
        }
      }
    }
    /**
     * Sincroniza los parámetros de URL (`?categoria=&marca=`) con el filtro activo
     * mediante `history.pushState` o `replaceState` para soportar compartir enlaces y botón Atrás.
     *
     * @param {string} catId - Slug de categoría activa (`'todos'` elimina el parámetro).
     * @param {string} [marcaSlug=''] - Slug normalizado de marca.
     * @param {boolean} [push=true] - `true` agrega entrada al historial; `false` reemplaza la actual.
     */
    function sincronizarUrlCategoria(catId, marcaSlug = '', push = true) {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('cat');
        url.searchParams.delete('oferta');
        url.searchParams.delete('nuevo');
        url.searchParams.delete('q');
        if (catId && catId !== 'todos') {
          url.searchParams.set('categoria', catId);
        } else {
          url.searchParams.delete('categoria');
        }
        const mLimpia = slugMarca(marcaSlug);
        if (mLimpia) {
          url.searchParams.set('marca', mLimpia);
        } else {
          url.searchParams.delete('marca');
        }
        if (url.hash) {
          url.hash = '';
        }
        const destino = url.pathname + url.search;
        const actual = window.location.pathname + window.location.search + window.location.hash;
        if (destino === actual) return;
        if (push) {
          window.history.pushState({ categoria: catId || 'todos', marca: mLimpia }, '', destino);
        } else {
          window.history.replaceState({ categoria: catId || 'todos', marca: mLimpia }, '', destino);
        }
      } catch (_) {}
    }

    /**
     * Aplica una selección de categoría/marca limpiando filtros incompatibles (temporada, oferta,
     * nuevo). Si el usuario está en `/candy-plus` o `/mi-cuenta`, redirige con `nextRouter.push`
     * hacia `/?categoria=...` preservando la transición visual.
     *
     * @param {string} catId - Identificador de categoría o `'todos'`.
     * @param {{ marca?: string, pushHistory?: boolean, hacerScroll?: boolean }} [opciones]
     */
    function seleccionarCategoria(catId, { marca = '', pushHistory = true, hacerScroll = true } = {}) {
      const catFinal = catId || 'todos';
      const marcaFinal = slugMarca(marca);

      if (esVistaExterna) {
        cerrarMenuCategorias();
        cerrarOrden();
        marcarTransicionRuta('hacia-inicio');
        const qs = new URLSearchParams();
        if (catFinal && catFinal !== 'todos') qs.set('categoria', catFinal);
        if (marcaFinal) qs.set('marca', marcaFinal);
        const query = qs.toString();
        nextRouterRef.current.push(query ? `/?${query}` : '/');
        return;
      }

      const veniaDeOtraVista = !$('#vista-producto')?.hidden || $('#vista-tienda')?.hidden;
      const estabaEnPinata = seccionNavActiva === 'pinata';
      const cambioSeccion =
        veniaDeOtraVista ||
        estabaEnPinata ||
        filtro.cat !== catFinal ||
        filtro.marca !== marcaFinal ||
        Boolean(filtro.temporada) ||
        filtro.oferta ||
        filtro.nuevo;

      seccionNavActiva = null;
      cerrarMenuCategorias();
      cerrarOrden();

      if (!cambioSeccion) {
        actualizarEstadoLinksCatnav();
        if (hacerScroll) irArriba({ soloSiLejos: true });
        return;
      }

      filtro.cat = catFinal;
      filtro.marca = marcaFinal;
      filtro.temporada = null;
      filtro.oferta = false;
      filtro.nuevo = false;
      filtro.pagina = 1;

      sincronizarUrlCategoria(catFinal, marcaFinal, pushHistory);
      router({ omitirTransicionVolver: true });
      transicionarSeccionCatalogo({ hacerScroll });
    }

    window.addEventListener('hashchange', () => router(), { signal });
    window.addEventListener('popstate', () => {
      const qs = new URLSearchParams(window.location.search);
      const catUrl = qs.get('categoria') || qs.get('cat') || 'todos';
      const marcaUrl = slugMarca(qs.get('marca') || '');
      const veniaDeOtraVista = !$('#vista-producto')?.hidden || $('#vista-tienda')?.hidden;
      const cambio = veniaDeOtraVista || filtro.cat !== catUrl || filtro.marca !== marcaUrl || Boolean(filtro.temporada);
      seccionNavActiva = null;
      filtro.cat = catUrl;
      filtro.marca = marcaUrl;
      filtro.temporada = null;
      filtro.pagina = 1;
      cerrarMenuCategorias();
      cerrarOrden();
      router({ omitirTransicionVolver: cambio });
      if (cambio) transicionarSeccionCatalogo({ hacerScroll: false });
      else pintarCatalogo();
    }, { signal });

    /* ─────────── CARRITO ─────────── */
    const LLAVE = 'candy_pedido_v2';
    let pedido = {};

    /**
     * Restaura el carrito persistido en `localStorage` (`candy_pedido_v2`) filtrando cantidades válidas (> 0).
     */
    function cargarPedido(){
      try{
        const g = JSON.parse(localStorage.getItem(LLAVE)||'{}');
        Object.entries(g).forEach(([id,c])=>{ if(c>0) pedido[id]=c; });
      }catch(_){ pedido={}; }
    }

    /** Persiste el mapa `{ [idProducto]: cantidad }` del carrito en `localStorage`. */
    function guardarPedido(){ try{ localStorage.setItem(LLAVE, JSON.stringify(pedido)); }catch(_){} }

    /**
     * Calcula piezas totales, subtotal bruto, descuento automático por volumen
     * (5% sobre líneas con >= `CONFIG.piezasParaDescuento` piezas) y detalle por partida.
     *
     * @returns {{ piezas: number, subtotal: number, descuento: number, total: number, lineas: Object[], hayDescuento: boolean, conDescuento: number }}
     */
    function totales(){
      let piezas=0, subtotal=0, descuento=0;
      const lineas=[];
      Object.entries(pedido).forEach(([id,cant])=>{
        const p = PRODUCTOS.find(x=>String(x.id)===String(id));
        if(!p) return;
        const bruto  = Number((p.precio * cant).toFixed(2));
        const aplica = cant >= CONFIG.piezasParaDescuento;
        const ahorro = aplica ? Number((bruto * CONFIG.descuentoPorProducto).toFixed(2)) : 0;
        piezas+=cant; subtotal+=bruto; descuento+=ahorro;
        lineas.push({
          p, cant, bruto, aplica, ahorro,
          neto: Number((bruto - ahorro).toFixed(2)),
          faltan: aplica ? 0 : CONFIG.piezasParaDescuento - cant
        });
      });
      return {
        piezas,
        subtotal: Number(subtotal.toFixed(2)),
        descuento: Number(descuento.toFixed(2)),
        total: Number((subtotal - descuento).toFixed(2)),
        lineas,
        hayDescuento: descuento > 0,
        conDescuento: lineas.filter(l=>l.aplica).length
      };
    }

    /**
     * Suma piezas de un producto al carrito respetando el tope máximo configurable por artículo (`RN_S05`),
     * actualiza UI/localStorage y registra evento `agregar_carrito` en `tbl_metricas_web`.
     *
     * @param {string} id - Código de barras o identificador del producto.
     * @param {number} [cant=1] - Cantidad a sumar.
     * @param {boolean} [callado=false] - Si es `true`, omite el toast de confirmación.
     * @param {string} [origen='catalogo'] - Origen de la interacción para analítica web.
     * @returns {boolean} `true` si se agregó correctamente; `false` si no existe o rebasa el tope.
     */
    function agregar(id, cant=1, callado=false, origen='catalogo'){
      const p = PRODUCTOS.find(x=>String(x.id)===String(id));
      if(!p) return false;
      const stockDisp = p.stock !== undefined ? Math.max(0, Number(p.stock)) : Infinity;
      if (stockDisp <= 0) {
        avisar(`"${p.nombre}" está agotado por el momento`, '⚠️');
        return false;
      }
      const maxTope = p.tope || 20;
      const limiteReal = Math.min(maxTope, stockDisp);
      if ((pedido[id] || 0) + cant > limiteReal) {
        if (stockDisp < maxTope) {
          avisar(
            `Solo quedan ${stockDisp} ${stockDisp === 1 ? 'pieza disponible' : 'piezas disponibles'} de este producto`,
            '⚠️'
          );
        } else {
          avisar(`Máximo ${maxTope} piezas por pedido de este artículo`, '⚠️');
        }
        return false;
      }
      const yaEstaba = Boolean(pedido[id]);
      pedido[id] = (pedido[id]||0) + cant;
      guardarPedido();
      pintarCarrito({
        idModificado: String(id),
        tipoAccion: yaEstaba ? (origen === 'ajuste_carrito' ? 'sumar' : 'sumar-existente') : 'nuevo'
      });
      if(!callado) avisar(`${p.nombre} agregado`, '🛒');

      if (origen !== 'ajuste_carrito') {
        registrarMetricaWeb(supabase, {
          tipo_evento: 'agregar_carrito',
          id_producto: p.id_db || null,
          codigo_barras: String(p.id),
          nombre_producto: p.nombre,
          categoria: nombreCat(p.cat),
          valor_texto: origen,
          cantidad: cant,
          monto: Number((p.precio * cant).toFixed(2)),
          id_cliente: usuario?.id_cliente || null
        });
      }

      dispararReboteBadge($('#cart-n'), timerCartPopRef);
      return true;
    }

    const svgTrashItem = `<svg class="item__x-ico" viewBox="0 0 24 24" aria-hidden="true"><polyline points="3 6 5 6 21 6" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 11v6M14 11v6" stroke-width="1.9" stroke-linecap="round"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const svgCheckItem = `<svg class="item__hint-ico" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const svgAlertaStock = `<svg class="stock-alerta__ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><line x1="12" y1="9" x2="12" y2="13" stroke-width="2" stroke-linecap="round"/><line x1="12" y1="17" x2="12.01" y2="17" stroke-width="2.4" stroke-linecap="round"/></svg>`;
    const timersEliminarItem = new Set();
    const timersAnimCarrito = new Set();
    const timersClasePorNodo = new WeakMap();
    const estadoValorReel = new WeakMap();
    let carritoInicializado = false;

    /**
     * Cancela el temporizador de limpieza de una animación vertical tipo tarjeta en curso sobre un nodo.
     *
     * @param {HTMLElement|null} el - Nodo DOM cuyo reel de valor se desea cancelar.
     */
    function cancelarValorReel(el) {
      if (!el) return;
      const st = estadoValorReel.get(el);
      if (st?.timer) {
        clearTimeout(st.timer);
        timersAnimCarrito.delete(st.timer);
        st.timer = null;
      }
    }

    /**
     * Actualiza un precio, total o contador de piezas usando una animación vertical direccional
     * tipo tarjeta 100% CSS GPU (`transform` + `opacity`) con máscara `overflow: hidden`:
     * - Si `valorNum > previo`: el valor anterior sube y se desvanece (`0 -> -90%`) mientras el nuevo entra desde abajo (`90% -> 0`).
     * - Si `valorNum < previo`: invierte la dirección (`0 -> 90%` saliente, `-90% -> 0` entrante).
     * - Sin animación en el primer render, sin cambio real, al abrir el drawer en seco o con `prefers-reduced-motion`.
     * - Ante clics rápidos consecutivos cancela el temporizador previo y reemplaza el contenido sin encimar montos.
     *
     * @param {HTMLElement|null} el - Elemento DOM destino.
     * @param {number} valorNum - Valor numérico exacto para determinar la dirección (sube o baja).
     * @param {string} textoNuevo - Cadena ya formateada a mostrar (ej. `$1,558.00` o `88 piezas`).
     * @param {{ animar?: boolean, alinear?: 'end'|'center' }} [opciones]
     */
    function actualizarValorDeslizante(el, valorNum, textoNuevo, { animar = false, alinear = 'end' } = {}) {
      if (!el) return;
      const num = Number.isFinite(Number(valorNum)) ? Number(valorNum) : 0;
      const previo = estadoValorReel.get(el);

      if (
        !previo ||
        !animar ||
        quieto() ||
        textoNuevo === previo.texto ||
        Math.abs(num - previo.valor) < 0.005
      ) {
        cancelarValorReel(el);
        estadoValorReel.set(el, { valor: num, texto: textoNuevo, timer: null });
        if (el.textContent !== textoNuevo || el.childElementCount > 0) {
          el.textContent = textoNuevo;
        }
        return;
      }

      cancelarValorReel(el);

      const sube = num > previo.valor;
      const dirClase = sube ? 'valor-reel--sube' : 'valor-reel--baja';
      const alinClase = alinear === 'center' ? ' valor-reel--centro' : '';
      const textoPrevio = previo.texto;

      el.innerHTML = `<span class="valor-reel ${dirClase}${alinClase}"><span class="valor-reel__out" aria-hidden="true">${escapar(textoPrevio)}</span><span class="valor-reel__in">${escapar(textoNuevo)}</span></span>`;

      const timer = setTimeout(() => {
        timersAnimCarrito.delete(timer);
        const stActual = estadoValorReel.get(el);
        if (stActual && stActual.timer === timer) {
          stActual.timer = null;
          el.textContent = stActual.texto;
        }
      }, 225);

      timersAnimCarrito.add(timer);
      estadoValorReel.set(el, { valor: num, texto: textoNuevo, timer });
    }

    /**
     * Aplica una clase CSS de animación temporal de forma 100% interrumpible sobre un nodo DOM,
     * cancelando cualquier temporizador previo asociado a esa misma clase en el nodo.
     *
     * @param {HTMLElement|null} el - Elemento DOM destino.
     * @param {string} clase - Nombre de la clase CSS animada.
     * @param {number} duracionMs - Tiempo en milisegundos tras el cual se retira la clase.
     */
    function dispararClaseAnimCarrito(el, clase, duracionMs) {
      if (!el || quieto()) return;
      let mapaClases = timersClasePorNodo.get(el);
      if (!mapaClases) {
        mapaClases = new Map();
        timersClasePorNodo.set(el, mapaClases);
      }
      const previo = mapaClases.get(clase);
      if (previo) {
        clearTimeout(previo);
        timersAnimCarrito.delete(previo);
      }
      el.classList.remove(clase);
      void el.offsetWidth;
      el.classList.add(clase);
      const t = setTimeout(() => {
        timersAnimCarrito.delete(t);
        mapaClases.delete(clase);
        el.classList.remove(clase);
      }, duracionMs);
      mapaClases.set(clase, t);
      timersAnimCarrito.add(t);
    }

    /**
     * Construye el nodo `<li>` inicial de una línea del carrito con estructura estable para
     * permitir actualizaciones dirigidas in-place sin destruir el DOM ni perder el scroll.
     *
     * @param {Object} linea - Línea calculada por `totales()`.
     * @param {{ prob: Object|null, estLinea: Object, ratioMeta: number }} estadoLinea - Estado de stock y meta -5%.
     * @returns {HTMLLIElement} Nodo `<li>` listo para insertarse en `#carrito-lista`.
     */
    function crearNodoItemCarrito(linea, { prob, estLinea, ratioMeta }) {
      const { p, cant, bruto, aplica, neto, faltan } = linea;
      const esAgotado = prob?.tipo === 'agotado';
      const esInsuf = prob?.tipo === 'insuficiente';
      const tpl = document.createElement('template');
      tpl.innerHTML = `
        <li class="item${esAgotado ? ' item--agotado' : esInsuf ? ' item--insuficiente' : ''}" data-item-id="${p.id}">
          <div class="item__foto"><img src="${escapar(imgDe(p))}" alt="" loading="lazy" onerror="this.src='/img/ICONO.png'"></div>
          <div class="item__info">
            <p class="item__n">${escapar(p.nombre)}</p>
            <p class="item__u" data-item-u>${escapar(p.unidad)} · ${dinero(p.precio)} c/u</p>
            <div class="item__stock-slot" data-stock-slot hidden></div>
            <div class="item__ctrl" data-item-ctrl${esAgotado ? ' hidden' : ''}>
              <div class="item__q">
                <button type="button" data-menos="${p.id}" aria-label="Quitar uno">−</button>
                <span class="item__q-num" data-item-cant>${cant}</span>
                <button type="button" data-mas="${p.id}" aria-label="Agregar uno"${p.stock !== undefined && cant >= Number(p.stock) ? ' disabled' : ''}>+</button>
              </div>
              <span class="item__stock-bajo" data-item-bajo hidden></span>
            </div>
            <div class="item__desc-slot" data-desc-slot${esAgotado ? ' hidden' : ''}>
              <span class="item__hint item__hint--on" data-badge-off${aplica ? '' : ' hidden'}>${svgCheckItem}<span>−5% aplicado</span></span>
              <div class="item__prog" data-prog-box${aplica ? ' hidden' : ''}>
                <p class="item__hint" data-prog-txt>Faltan ${faltan} para −5%</p>
                <span class="item__prog-bar" aria-hidden="true"><i data-prog-fill style="transform:scaleX(${ratioMeta})"></i></span>
              </div>
            </div>
          </div>
          <div class="item__der">
            <button type="button" class="item__x" data-borrar="${p.id}" aria-label="Eliminar ${escapar(p.nombre)}">${svgTrashItem}</button>
            <div class="item__precios">
              <span class="item__antes${aplica && !esAgotado ? ' item__antes--visible' : ''}" data-precio-antes aria-hidden="${aplica && !esAgotado ? 'false' : 'true'}">${dinero(bruto)}</span>
              <span class="item__p${aplica && !esAgotado ? ' item__p--off' : ''}" data-precio-neto>${dinero(aplica ? neto : bruto)}</span>
            </div>
          </div>
        </li>`.trim();
      const li = tpl.content.firstElementChild;
      li.dataset.cantPrev = String(cant);
      li.dataset.aplicaPrev = aplica ? '1' : '0';
      li.dataset.stockSig = '';
      // Inicializa referencia previa del valor deslizante sin animar la primera aparición
      actualizarValorDeslizante($('[data-precio-neto]', li), aplica ? neto : bruto, dinero(aplica ? neto : bruto), { animar: false });
      actualizarValorDeslizante($('[data-precio-antes]', li), bruto, dinero(bruto), { animar: false });
      // Aplica pills iniciales de stock (agotado / insuficiente / bajo)
      const pillBajo = $('[data-item-bajo]', li);
      if (pillBajo && !esAgotado && !esInsuf && estLinea.esBajo) {
        pillBajo.innerHTML = `<i class="stock-bajo-dot" aria-hidden="true"></i>${escapar(estLinea.etiquetaCarrito)}`;
        pillBajo.hidden = false;
      }
      return li;
    }

    /**
     * Evalúa todas las líneas actuales del carrito frente a las existencias vigentes en `PRODUCTOS`
     * para clasificar artículos agotados (`stock <= 0`) o con stock insuficiente (`0 < stock < cant`).
     *
     * @returns {{ agotados: Array<Object>, insuficientes: Array<Object>, porId: Map<string, Object>, hayProblemas: boolean }}
     */
    function evaluarProblemasStockCarrito() {
      const { lineas } = totales();
      const agotados = [];
      const insuficientes = [];
      const porId = new Map();

      for (const l of lineas) {
        const { p, cant } = l;
        const stockReal = p.stock !== undefined ? Math.max(0, Number(p.stock)) : Infinity;
        const inactivo = p.activoWeb === false || p.es_transaccional === false;
        if (inactivo || stockReal <= 0) {
          const info = { tipo: 'agotado', p, cant, stock: 0 };
          agotados.push(info);
          porId.set(String(p.id), info);
        } else if (cant > stockReal) {
          const info = { tipo: 'insuficiente', p, cant, stock: stockReal };
          insuficientes.push(info);
          porId.set(String(p.id), info);
        }
      }

      return {
        agotados,
        insuficientes,
        porId,
        hayProblemas: agotados.length > 0 || insuficientes.length > 0
      };
    }

    /**
     * Redacta un resumen breve y claro para banners y toasts cuando el carrito tiene
     * artículos agotados o con existencias insuficientes.
     *
     * @param {{ agotados: Array<Object>, insuficientes: Array<Object> }} evalStock
     * @returns {string} Mensaje conciso en español de México.
     */
    function redactarResumenStock(evalStock) {
      const partes = [];
      if (evalStock.agotados.length === 1) {
        partes.push(`"${evalStock.agotados[0].p.nombre}" se agotó`);
      } else if (evalStock.agotados.length > 1) {
        partes.push(`${evalStock.agotados.length} productos se agotaron`);
      }
      if (evalStock.insuficientes.length === 1) {
        const it = evalStock.insuficientes[0];
        partes.push(`de "${it.p.nombre}" solo quedan ${it.stock}`);
      } else if (evalStock.insuficientes.length > 1) {
        partes.push(`${evalStock.insuficientes.length} productos exceden el stock disponible`);
      }
      return partes.length > 0
        ? `Actualiza tu carrito para continuar: ${partes.join(' y ')}.`
        : '';
    }

    /**
     * Reconcilia de forma dirigida los nodos del drawer `Mi carrito` (`data-item-id`) sin reconstruir
     * el `innerHTML` completo, preservando la posición de scroll y habilitando transiciones fluidas
     * de barra `scaleX`, cambio a `−5% aplicado`, interpolación `requestAnimationFrame` de montos,
     * micro-deslizamiento de cantidad y entrada/resalte de tarjetas.
     *
     * @param {{ idModificado?: string, tipoAccion?: 'nuevo'|'sumar'|'sumar-existente'|'restar'|'ajustar', silencioso?: boolean }} [meta={}]
     */
    function pintarCarrito(meta = {}){
      const { piezas, subtotal, descuento, total, lineas, hayDescuento } = totales();
      const evalStock = evaluarProblemasStockCarrito();
      const animarTransicion = carritoInicializado && !meta.silencioso && !quieto();

      const alertaCarrito = $('#carrito-alerta-stock');
      if (alertaCarrito) {
        if (evalStock.hayProblemas) {
          alertaCarrito.innerHTML = `${svgAlertaStock}<span>${escapar(redactarResumenStock(evalStock))}</span>`;
          alertaCarrito.hidden = false;
        } else {
          alertaCarrito.hidden = true;
          alertaCarrito.innerHTML = '';
        }
      }

      const listaEl = $('#carrito-lista');
      if (listaEl) {
        const mapaExistentes = new Map();
        Array.from(listaEl.children).forEach(node => {
          const idNodo = node.dataset?.itemId;
          if (idNodo && node.dataset.eliminando !== '1') {
            mapaExistentes.set(String(idNodo), node);
          }
        });

        const idsActivos = new Set(lineas.map(l => String(l.p.id)));
        // Retira nodos que ya no existen en `pedido` (p. ej. tras vaciar checkout o sustituir)
        mapaExistentes.forEach((nodo, idNodo) => {
          if (!idsActivos.has(idNodo)) {
            cancelarValorReel($('[data-precio-neto]', nodo));
            cancelarValorReel($('[data-precio-antes]', nodo));
            nodo.remove();
            mapaExistentes.delete(idNodo);
          }
        });

        lineas.forEach((linea, idx) => {
          const { p, cant, bruto, aplica, neto, faltan } = linea;
          const idClave = String(p.id);
          const ratioMeta = Math.min(1, cant / CONFIG.piezasParaDescuento);
          const prob = evalStock.porId.get(idClave) || null;
          const esAgotado = prob?.tipo === 'agotado';
          const esInsuf = prob?.tipo === 'insuficiente';
          const estLinea = obtenerEstadoStock(esAgotado ? 0 : p.stock, cant);

          const stockSig = esAgotado
            ? 'agotado'
            : esInsuf
            ? `insuf:${prob.stock}`
            : '';

          let li = mapaExistentes.get(idClave);
          const esNuevoNodo = !li;

          if (esNuevoNodo) {
            li = crearNodoItemCarrito(linea, { prob, estLinea, ratioMeta });
            listaEl.insertBefore(li, listaEl.children[idx] || null);
            if (animarTransicion) {
              dispararClaseAnimCarrito(li, 'item--entrando', 260);
            }
          } else {
            // Reordena únicamente si cambió de índice para no interrumpir foco ni transiciones
            if (listaEl.children[idx] !== li) {
              listaEl.insertBefore(li, listaEl.children[idx] || null);
            }
          }

          // 1. Clases de estado de stock y bloque inline de acciones (`Sustituir` / `Ajustar a X` / `Quitar`)
          li.classList.toggle('item--agotado', esAgotado);
          li.classList.toggle('item--insuficiente', esInsuf);

          if (li.dataset.stockSig !== stockSig) {
            li.dataset.stockSig = stockSig;
            const slotStock = $('[data-stock-slot]', li);
            if (slotStock) {
              if (esAgotado) {
                slotStock.innerHTML = `<div class="item__stock-aviso item__stock-aviso--agotado">
                   <span class="item__stock-pill item__stock-pill--agotado">Agotado</span>
                   <div class="item__stock-acts">
                     <button type="button" class="item__act-btn item__act-btn--sust" data-sustituir-carrito="${p.id}">Sustituir</button>
                     <button type="button" class="item__act-btn item__act-btn--quitar" data-borrar="${p.id}">Quitar</button>
                   </div>
                 </div>`;
                slotStock.hidden = false;
              } else if (esInsuf) {
                slotStock.innerHTML = `<div class="item__stock-aviso item__stock-aviso--insuf">
                   <span class="item__stock-pill item__stock-pill--insuf">Solo quedan ${prob.stock} ${prob.stock === 1 ? 'disponible' : 'disponibles'}</span>
                   <div class="item__stock-acts">
                     <button type="button" class="item__act-btn item__act-btn--ajustar" data-ajustar-stock="${p.id}" data-stock-max="${prob.stock}">Ajustar a ${prob.stock}</button>
                     <button type="button" class="item__act-btn item__act-btn--quitar" data-borrar="${p.id}">Quitar</button>
                   </div>
                 </div>`;
                slotStock.hidden = false;
              } else {
                slotStock.innerHTML = '';
                slotStock.hidden = true;
              }
            }
          }

          // 2. Precio unitario en subtítulo (por si se revalidó precio en vivo)
          const elUnidad = $('[data-item-u]', li);
          const txtUnidad = `${p.unidad} · ${dinero(p.precio)} c/u`;
          if (elUnidad && elUnidad.textContent !== txtUnidad) {
            elUnidad.textContent = txtUnidad;
          }

          // 3. Controles `- cantidad +` y micro-píldora ámbar de stock bajo
          const ctrlEl = $('[data-item-ctrl]', li);
          if (ctrlEl) ctrlEl.hidden = esAgotado;
          const descSlot = $('[data-desc-slot]', li);
          if (descSlot) descSlot.hidden = esAgotado;

          const btnMas = $('[data-mas]', li);
          if (btnMas) {
            btnMas.disabled = p.stock !== undefined && cant >= Number(p.stock);
          }

          const pillBajo = $('[data-item-bajo]', li);
          if (pillBajo) {
            if (!esAgotado && !esInsuf && estLinea.esBajo) {
              const htmlBajo = `<i class="stock-bajo-dot" aria-hidden="true"></i>${escapar(estLinea.etiquetaCarrito)}`;
              if (pillBajo.innerHTML !== htmlBajo) pillBajo.innerHTML = htmlBajo;
              pillBajo.hidden = false;
            } else {
              pillBajo.hidden = true;
            }
          }

          // 4. Actualización dirigida en nodos existentes (sin recrear el `<li>`)
          const cantPrev = Number(li.dataset.cantPrev || cant);
          const aplicaPrev = li.dataset.aplicaPrev === '1';
          const precioActualMostrar = aplica ? neto : bruto;

          if (!esNuevoNodo) {
            const elCant = $('[data-item-cant]', li);
            if (elCant && cant !== cantPrev) {
              elCant.textContent = String(cant);
              if (animarTransicion) {
                elCant.classList.remove('item__q-num--up', 'item__q-num--down');
                dispararClaseAnimCarrito(
                  elCant,
                  cant > cantPrev ? 'item__q-num--up' : 'item__q-num--down',
                  170
                );
              }
            }

            const badgeOff = $('[data-badge-off]', li);
            const progBox = $('[data-prog-box]', li);
            const progTxt = $('[data-prog-txt]', li);
            const progFill = $('[data-prog-fill]', li);

            if (progTxt) {
              progTxt.textContent = `Faltan ${faltan} para −5%`;
            }

            if (aplica && !aplicaPrev) {
              // Alcanzó 5 piezas: transiciona de la barra a la pastilla `✓ −5% aplicado` con micro-pulso único
              if (progFill) progFill.style.transform = 'scaleX(1)';
              if (progBox) progBox.hidden = true;
              if (badgeOff) {
                badgeOff.hidden = false;
                if (animarTransicion) {
                  dispararClaseAnimCarrito(badgeOff, 'item__hint--entrando', 320);
                }
              }
            } else if (!aplica && aplicaPrev) {
              // Bajó de 5 a 4: regresa suavemente la barra desde 100% hacia el ratio real (80%)
              if (badgeOff) badgeOff.hidden = true;
              if (progBox) {
                progBox.hidden = false;
                if (animarTransicion) {
                  dispararClaseAnimCarrito(progBox, 'item__prog--entrando', 240);
                }
              }
              if (progFill) {
                if (animarTransicion) {
                  progFill.style.transition = 'none';
                  progFill.style.transform = 'scaleX(1)';
                  void progFill.offsetWidth;
                  progFill.style.transition = '';
                  requestAnimationFrame(() => {
                    if (!signal.aborted) progFill.style.transform = `scaleX(${ratioMeta})`;
                  });
                } else {
                  progFill.style.transform = `scaleX(${ratioMeta})`;
                }
              }
            } else if (!aplica && progFill) {
              // Avance o retroceso continuo 1 <-> 2 <-> 3 <-> 4 vía transform: scaleX(...)
              progFill.style.transform = `scaleX(${ratioMeta})`;
            }

            // Precios del producto: deslizamiento vertical direccional tipo tarjeta + color verde suave
            const elPrecioNeto = $('[data-precio-neto]', li);
            const elPrecioAntes = $('[data-precio-antes]', li);
            if (elPrecioNeto) {
              elPrecioNeto.classList.toggle('item__p--off', aplica && !esAgotado);
              actualizarValorDeslizante(elPrecioNeto, precioActualMostrar, dinero(precioActualMostrar), {
                animar: animarTransicion,
                alinear: 'end'
              });
            }
            if (elPrecioAntes) {
              const mostrarAntes = aplica && !esAgotado;
              elPrecioAntes.classList.toggle('item__antes--visible', mostrarAntes);
              elPrecioAntes.setAttribute('aria-hidden', mostrarAntes ? 'false' : 'true');
              actualizarValorDeslizante(elPrecioAntes, bruto, dinero(bruto), {
                animar: animarTransicion && mostrarAntes && aplicaPrev,
                alinear: 'end'
              });
            }

            // Resalte breve y sutil cuando se agregó una pieza desde catálogo/ficha a un producto que ya estaba
            if (
              animarTransicion &&
              meta.tipoAccion === 'sumar-existente' &&
              String(meta.idModificado) === idClave
            ) {
              dispararClaseAnimCarrito(li, 'item--pulso', 380);
            }
          }

          li.dataset.cantPrev = String(cant);
          li.dataset.aplicaPrev = aplica ? '1' : '0';
        });
      }

      // Badge superior `XX piezas` con deslizamiento vertical direccional
      const badgePiezas = $('#carrito-piezas-badge');
      if (badgePiezas) {
        badgePiezas.hidden = piezas === 0;
        const txtPiezas = `${piezas} ${piezas === 1 ? 'pieza' : 'piezas'}`;
        actualizarValorDeslizante(badgePiezas, piezas, txtPiezas, {
          animar: animarTransicion && piezas > 0,
          alinear: 'center'
        });
      }

      // Pie del carrito: `Productos`, fila desplegable `Descuento 5%` y `Total` con deslizamiento vertical
      $('#carrito-vacio').hidden = piezas > 0;
      const elSub = $('#c-sub');
      const elOff = $('#c-off');
      const filaOff = $('#fila-off');
      const elTotal = $('#c-total');

      actualizarValorDeslizante(elSub, subtotal, dinero(subtotal), {
        animar: animarTransicion,
        alinear: 'end'
      });
      actualizarValorDeslizante(elOff, descuento, '−' + dinero(descuento), {
        animar: animarTransicion && hayDescuento,
        alinear: 'end'
      });
      if (filaOff) {
        filaOff.hidden = false;
        filaOff.classList.toggle('fila--off-oculta', !hayDescuento);
        filaOff.setAttribute('aria-hidden', hayDescuento ? 'false' : 'true');
      }
      actualizarValorDeslizante(elTotal, total, dinero(total), {
        animar: animarTransicion,
        alinear: 'end'
      });

      if ($('#pagar')?.dataset.validando !== '1') {
        $('#pagar').disabled = piezas === 0;
      }

      $('#cart-n').textContent = piezas;
      $('#cart-total-head').textContent = dinero(total);
      $('#movil-n').textContent = `${piezas} ${piezas===1?'producto':'productos'}`;
      $('#movil-total').textContent = dinero(total);

      const movil = $('#movil');
      movil.hidden = piezas===0;
      movil.classList.toggle('on', piezas>0);
      document.body.classList.toggle('con-pedido', piezas>0);

      carritoInicializado = true;

      guardarPedido();
    }

    const abrirCarrito = () => {
      cerrarSug();
      cerrarMenuCategorias();
      cerrarOrden();
      cerrarMenuCuenta();
      const c = $('#carrito');
      if (c) {
        c.inert = false;
        c.classList.add('abierto');
        c.setAttribute('aria-hidden', 'false');
      }
      abrirVelo();
      document.body.style.overflow = 'hidden';
      $('#carrito-cerrar')?.focus({ preventScroll: true });
      // Revalida existencias en vivo al abrir el drawer sin bloquear la animación
      const idsEnCarrito = Object.keys(pedido);
      if (idsEnCarrito.length > 0) {
        sincronizarStockEnVivo(idsEnCarrito, { forzar: true });
      }
    };
    const cerrarCarrito = () => {
      const c = $('#carrito');
      if (c) {
        c.classList.remove('abierto');
        c.setAttribute('aria-hidden', 'true');
        c.inert = true;
      }
      if (!$('#filtros')?.classList.contains('on')) cerrarVelo();
      document.body.style.overflow = '';
    };
    if ($('#carrito')) $('#carrito').inert = true;

    $('#abrir-carrito').addEventListener('click', abrirCarrito, { signal });
    $('#movil-abrir').addEventListener('click', abrirCarrito, { signal });
    $('#carrito-cerrar').addEventListener('click', cerrarCarrito, { signal });
    $('#carrito-ir').addEventListener('click', ()=>{
      cerrarCarrito();
      if (location.hash.startsWith('#/')) location.hash = '#/';
      setTimeout(irArriba, 60);
    }, { signal });
    $('#velo').addEventListener('click', ()=>{ cerrarCarrito(); cerrarFiltros(); }, { signal });
    $('#pagar').addEventListener('click', async ()=>{
      const btnPagar = $('#pagar');
      const idsCarrito = Object.keys(pedido);
      if (idsCarrito.length === 0 || btnPagar?.dataset.validando === '1') return;

      const htmlPrevio = btnPagar.innerHTML;
      btnPagar.dataset.validando = '1';
      btnPagar.disabled = true;
      btnPagar.innerHTML = `<span class="giro" aria-hidden="true"></span><span>Validando existencias…</span>`;

      try {
        await sincronizarStockEnVivo(idsCarrito, { forzar: true });
        pintarCarrito();
        const evalStock = evaluarProblemasStockCarrito();
        if (evalStock.hayProblemas) {
          const cuerpoCarrito = $('#carrito .carrito__cuerpo');
          if (cuerpoCarrito) cuerpoCarrito.scrollTo({ top: 0, behavior: quieto() ? 'auto' : 'smooth' });
          notificarAlertaStockUnica(redactarResumenStock(evalStock));
          return;
        }
        cerrarCarrito();
        abrirPago();
      } finally {
        btnPagar.dataset.validando = '';
        btnPagar.innerHTML = htmlPrevio;
        btnPagar.disabled = totales().piezas === 0;
      }
    }, { signal });

    const modalSustituirEl = $('#sustituir-modal');
    if (modalSustituirEl) {
      modalSustituirEl.addEventListener('click', e => {
        if (e.target === modalSustituirEl || e.target.closest('[data-cerrar-sustituir]')) {
          cerrarModalSustituirCarrito();
          return;
        }
        const btnElegir = e.target.closest('[data-elegir-sustituto]');
        if (btnElegir && contextoSustitucion) {
          const idSust = String(btnElegir.dataset.elegirSustituto || '');
          const sustProd = PRODUCTOS.find(x => String(x.id) === idSust);
          if (!sustProd || (sustProd.stock !== undefined && Number(sustProd.stock) <= 0)) {
            notificarAlertaStockUnica('Ese producto ya se agotó. Elige otra alternativa.');
            return;
          }
          const cantNueva = Math.max(
            1,
            Math.min(
              Number(btnElegir.dataset.sustCant || 1),
              sustProd.tope || 20,
              sustProd.stock !== undefined ? Number(sustProd.stock) : 99
            )
          );
          delete pedido[contextoSustitucion.idAgotado];
          pedido[idSust] = cantNueva;
          const veniaDeCheckout = contextoSustitucion.desdeCheckout;
          guardarPedido();
          pintarCarrito();
          if (veniaDeCheckout || $('#pago')?.open) {
            pintarResumen();
            const avisoMet = $('#pago-metodo .cuenta__aviso');
            if (avisoMet && !evaluarProblemasStockCarrito().hayProblemas) {
              avisoMet.hidden = true;
            }
          }
          cerrarModalSustituirCarrito();
          notificarTienda({
            titulo: 'Producto sustituido',
            mensaje: `${sustProd.nombre} (${cantNueva} ${cantNueva === 1 ? 'pza' : 'pzas'})`,
            tipo: 'exito',
            icono: 'carrito',
            duracion: 3200
          });
        }
      }, { signal });
      modalSustituirEl.addEventListener('cancel', e => {
        e.preventDefault();
        cerrarModalSustituirCarrito();
      }, { signal });
    }

    document.addEventListener('keydown', e=>{
      if(e.key!=='Escape') return;
      cerrarMenuCuenta();
      if(carritoAbierto()) cerrarCarrito();
      else if($('#filtros').classList.contains('on')){ cerrarFiltros(); }
    }, { signal });

    document.addEventListener('click', e=>{
      if (!e.target.closest('.cuenta-menu-wrap')) {
        cerrarMenuCuenta();
      }

    const btnFav = e.target.closest('[data-fav]');
      if (btnFav) {
        e.preventDefault();
        e.stopPropagation();
        alternarFavoritoEnTienda(btnFav.dataset.fav, btnFav);
        return;
      }

      const btnWaCotizar = e.target.closest('[data-wa-cotizar]');
      if (btnWaCotizar) {
        const refId = btnWaCotizar.dataset.waCotizar;
        const prod = PRODUCTOS.find(x => String(x.id) === String(refId));
        registrarMetricaWeb(supabase, {
          tipo_evento: 'clic_whatsapp_cotizar',
          id_producto: prod?.id_db || null,
          codigo_barras: prod ? String(prod.id) : 'no_encontrado',
          nombre_producto: prod?.nombre || (filtro.texto ? `Búsqueda: ${filtro.texto}` : 'Consulta producto no listado'),
          categoria: prod ? nombreCat(prod.cat) : 'Sin resultado',
          valor_texto: prod ? 'mayoreo_producto' : 'producto_no_encontrado',
          monto: Number(prod?.precio || 0),
          id_cliente: usuario?.id_cliente || null
        });
        return;
      }

      const btnBanner = e.target.closest('[data-banner-destino]');
      if (btnBanner) {
        e.preventDefault();
        const dest = btnBanner.dataset.bannerDestino || '#catalogo';
        const tituloBanner = btnBanner.closest('.banner')?.querySelector('h2')?.textContent?.trim() || dest;

        registrarMetricaWeb(supabase, {
          tipo_evento: 'clic_banner',
          valor_texto: `${tituloBanner} (${dest})`,
          id_cliente: usuario?.id_cliente || null
        });

        location.hash = '#/';

        if (dest === '#pinata' || dest === '#aguinaldos') {
          cambiarModo(dest === '#aguinaldos' ? 'bolsa' : 'pinata');
          setTimeout(() => document.getElementById('pinata')?.scrollIntoView({ behavior: 'smooth' }), 60);
          return;
        }

        Object.assign(filtro, { cat: 'todos', marca: '', texto: '', rango: null, oferta: false, nuevo: false, temporada: null, pagina: 1 });
        establecerTextoBusqueda('');

        if (dest === '#oferta') {
          filtro.oferta = true;
        } else if (dest.startsWith('#temporada:')) {
          filtro.temporada = dest.slice(11);
        } else if (dest.startsWith('#cat:')) {
          filtro.cat = dest.slice(5);
        } else if (dest.startsWith('#marca:')) {
          const marcaObjetivo = dest.slice(7);
          filtro.texto = marcaObjetivo;
          establecerTextoBusqueda(marcaObjetivo);
        }

        pintarCatalogo();
        setTimeout(irArriba, 60);
        return;
      }

      if (e.target.closest('[data-abrir-cuenta]')) {
        cerrarCarrito();
        abrirCuenta('entrar', false);
        return;
      }

      const a = e.target.closest('[data-add]');
      if(a){
        const idProd = String(a.dataset.add);
        if (!agregar(idProd, 1, false, 'catalogo')) return;
        const previo = timersAgregarTarjeta.get(idProd);
        if (previo) {
          clearTimeout(previo.timer);
          if (previo.btn && previo.btn !== a) {
            previo.btn.classList.remove('btn-add--agregado', 'btn-add--pulso');
          }
        }
        a.classList.add('btn-add--agregado');
        a.classList.remove('btn-add--pulso');
        void a.offsetWidth;
        a.classList.add('btn-add--pulso');
        const timer = setTimeout(() => {
          a.classList.remove('btn-add--agregado', 'btn-add--pulso');
          if (timersAgregarTarjeta.get(idProd)?.timer === timer) {
            timersAgregarTarjeta.delete(idProd);
          }
        }, 1200);
        timersAgregarTarjeta.set(idProd, { timer, btn: a });
        return;
      }
      const m = e.target.closest('[data-mas]');
      if(m){ agregar(m.dataset.mas, 1, true, 'ajuste_carrito'); return; }
      const eliminarItemConAnim = (id, filaEl) => {
        if (!filaEl || quieto()) {
          delete pedido[id];
          guardarPedido();
          pintarCarrito();
          return;
        }
        if (filaEl.dataset.eliminando === '1') return;
        filaEl.dataset.eliminando = '1';
        cancelarValorReel($('[data-precio-neto]', filaEl));
        cancelarValorReel($('[data-precio-antes]', filaEl));
        // Fija la altura medida para colapsar suavemente hacia 0 sin provocar saltos en el resto de la lista
        const altoActual = filaEl.getBoundingClientRect().height;
        filaEl.style.height = `${altoActual}px`;
        filaEl.style.overflow = 'hidden';
        void filaEl.offsetHeight;
        filaEl.classList.add('item--saliendo');
        filaEl.style.height = '0px';
        const t = setTimeout(() => {
          timersEliminarItem.delete(t);
          if (signal.aborted) return;
          filaEl.remove();
          delete pedido[id];
          guardarPedido();
          pintarCarrito();
        }, 210);
        timersEliminarItem.add(t);
      };
      const n = e.target.closest('[data-menos]');
      if(n){
        const id = n.dataset.menos;
        if ((pedido[id] || 0) <= 1) {
          eliminarItemConAnim(id, n.closest('.item'));
          return;
        }
        pedido[id]--;
        guardarPedido();
        pintarCarrito({ idModificado: String(id), tipoAccion: 'restar' });
        return;
      }
      const btnAjustarStock = e.target.closest('[data-ajustar-stock]');
      if (btnAjustarStock) {
        const idAj = String(btnAjustarStock.dataset.ajustarStock || '');
        const maxAj = Math.max(1, Number(btnAjustarStock.dataset.stockMax || 1));
        if (idAj && pedido[idAj]) {
          pedido[idAj] = maxAj;
          guardarPedido();
          pintarCarrito();
          if ($('#pago')?.open) {
            pintarResumen();
            const avisoMet = $('#pago-metodo .cuenta__aviso');
            if (avisoMet && !evaluarProblemasStockCarrito().hayProblemas) {
              avisoMet.hidden = true;
            }
          }
          notificarTienda({
            titulo: 'Cantidad ajustada al stock disponible',
            mensaje: `Ahora llevas ${maxAj} ${maxAj === 1 ? 'pieza' : 'piezas'}`,
            tipo: 'exito',
            icono: 'check',
            duracion: 2800
          });
        }
        return;
      }

      const btnSustituir = e.target.closest('[data-sustituir-carrito]');
      if (btnSustituir) {
        const idSust = String(btnSustituir.dataset.sustituirCarrito || '');
        if (idSust) {
          abrirModalSustituirCarrito(idSust, {
            desdeCheckout: Boolean(btnSustituir.closest('#pago'))
          });
        }
        return;
      }

      const x = e.target.closest('[data-borrar]');
      if(x){
        if (x.closest('#pago')) {
          delete pedido[x.dataset.borrar];
          guardarPedido();
          pintarCarrito();
          pintarResumen();
          const avisoMet = $('#pago-metodo .cuenta__aviso');
          if (avisoMet && !evaluarProblemasStockCarrito().hayProblemas) {
            avisoMet.hidden = true;
          }
          return;
        }
        eliminarItemConAnim(x.dataset.borrar, x.closest('.item'));
        return;
      }
      const f = e.target.closest('[data-ficha]');
      if(f){ location.hash = `#/producto/${f.dataset.ficha}`; return; }
      const ini = e.target.closest('[data-ir-inicio]');
      if(ini){
        e.preventDefault();
        irAInicio();
        return;
      }
      const ic = e.target.closest('[data-ir-cat]');
      if(ic){
        e.preventDefault();
        seleccionarCategoria(ic.dataset.irCat, { marca: ic.dataset.irMarca || '', pushHistory: true, hacerScroll: true });
        return;
      }
      const io = e.target.closest('[data-ir-oferta]');
      if(io){
        e.preventDefault();
        if (esVistaExterna) {
          cerrarMenuCategorias();
          cerrarOrden();
          marcarTransicionRuta('hacia-inicio');
          nextRouterRef.current.push('/?oferta=1');
          return;
        }
        const veniaDeOtraVista = !$('#vista-producto')?.hidden || $('#vista-tienda')?.hidden;
        const estabaEnPinata = seccionNavActiva === 'pinata' || location.hash === '#pinata';
        const yaEnOfertas = !veniaDeOtraVista && !estabaEnPinata && filtro.oferta && filtro.cat === 'todos' && !filtro.marca && !filtro.temporada && !filtro.nuevo;
        seccionNavActiva = null;
        cerrarMenuCategorias();
        cerrarOrden();
        if (yaEnOfertas) {
          actualizarEstadoLinksCatnav();
          irArriba({ soloSiLejos: true });
          return;
        }
        filtro.oferta=true; filtro.nuevo=false; filtro.cat='todos'; filtro.marca=''; filtro.temporada=null; filtro.pagina=1;
        sincronizarUrlCategoria('todos', '', true);
        router({ omitirTransicionVolver: true });
        transicionarSeccionCatalogo({ hacerScroll: true });
        return;
      }
      const inuevo = e.target.closest('[data-ir-nuevo]');
      if(inuevo){
        e.preventDefault();
        if (esVistaExterna) {
          cerrarMenuCategorias();
          cerrarOrden();
          marcarTransicionRuta('hacia-inicio');
          nextRouterRef.current.push('/?nuevo=1');
          return;
        }
        const veniaDeOtraVista = !$('#vista-producto')?.hidden || $('#vista-tienda')?.hidden;
        const estabaEnPinata = seccionNavActiva === 'pinata' || location.hash === '#pinata';
        const yaEnNovedades = !veniaDeOtraVista && !estabaEnPinata && filtro.nuevo && filtro.cat === 'todos' && !filtro.marca && !filtro.oferta && !filtro.temporada;
        seccionNavActiva = null;
        cerrarMenuCategorias();
        cerrarOrden();
        if (yaEnNovedades) {
          actualizarEstadoLinksCatnav();
          irArriba({ soloSiLejos: true });
          return;
        }
        filtro.nuevo=true; filtro.oferta=false; filtro.cat='todos'; filtro.marca=''; filtro.temporada=null; filtro.pagina=1;
        sincronizarUrlCategoria('todos', '', true);
        router({ omitirTransicionVolver: true });
        transicionarSeccionCatalogo({ hacerScroll: true });
        return;
      }
      const isec = e.target.closest('[data-ir-seccion]');
      if(isec){
        e.preventDefault();
        cerrarMenuCategorias();
        cerrarOrden();
        const destino = isec.dataset.irSeccion;
        const ruta = window.location.pathname || '/';
        if (esVistaExterna || (ruta !== '/' && ruta !== '')) {
          marcarTransicionRuta('hacia-inicio');
          nextRouterRef.current.push(`/#${destino}`);
          return;
        }
        seccionNavActiva = destino === 'pinata' || destino === 'recetas' ? destino : null;
        if (location.hash.startsWith('#/')) location.hash = '#/';
        router({ omitirTransicionVolver: true });
        actualizarEstadoLinksCatnav();
        setTimeout(() => {
          const targetEl = document.getElementById(destino);
          if (!targetEl) return;
          const offset = obtenerOffsetFijoCatalogo();
          const destinoY = Math.max(0, window.scrollY + targetEl.getBoundingClientRect().top - offset);
          window.scrollTo({ top: destinoY, behavior: quieto() ? 'auto' : 'smooth' });
        }, 60);
        return;
      }
      const iplus = e.target.closest('[data-ir-plus]');
      if(iplus){
        e.preventDefault();
        seccionNavActiva = null;
        cerrarMenuCategorias();
        cerrarOrden();
        if (esVistaCandyPlus || window.location.pathname === '/candy-plus') {
          window.scrollTo({ top: 0, behavior: quieto() ? 'auto' : 'smooth' });
          return;
        }
        marcarTransicionRuta('hacia-plus');
        nextRouterRef.current.push('/candy-plus');
        return;
      }
      if (esVistaExterna) {
        const anclaPie = e.target.closest('footer.pie a[href^="#"]');
        if (anclaPie) {
          const destinoHash = anclaPie.getAttribute('href');
          if (destinoHash && destinoHash.length > 1) {
            e.preventDefault();
            nextRouterRef.current.push(`/${destinoHash}`);
            return;
          }
        }
      }
    }, { signal });

    /* ─────────── BUSCADOR INTELIGENTE (PUENTE REACT <-> CATÁLOGO) ─────────── */
    function establecerTextoBusqueda(valor) {
      setQueryBusqueda(String(valor || ''));
    }

    function cerrarSug() {
      if (!sugAbiertoRef.current) return;
      sugAbiertoRef.current = false;
      setSugAbierto(false);
      setSugIndiceActivo(-1);
    }

    /**
     * Aplica una consulta confirmada desde el buscador React sobre el catálogo (o redirige
     * a `/?q=...` si el comprador está en `/candy-plus` o `/mi-cuenta`), limpiando hashes
     * de ficha/cuenta para mostrar directamente los resultados.
     *
     * @param {string} termino - Texto buscado confirmado por el usuario.
     */
    function ejecutarBusquedaConfirmada(termino) {
      const textoQ = String(termino || '').replace(/\s+/g, ' ').trim();
      establecerTextoBusqueda(textoQ);
      cerrarSug();

      if (esVistaExterna) {
        marcarTransicionRuta('hacia-inicio');
        nextRouterRef.current.push(textoQ ? `/?q=${encodeURIComponent(textoQ)}` : '/');
        return;
      }
      seccionNavActiva = null;
      filtro.texto = textoQ;
      filtro.pagina = 1;
      if (location.hash.startsWith('#/producto/') || location.hash.startsWith('#/cuenta')) {
        try {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch (_) {
          location.hash = '';
        }
        router({ omitirTransicionVolver: true });
      } else if (location.hash === '#/') {
        try {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch (_) {}
      }
      pintarCatalogo({ animar: true });
      setTimeout(irArriba, 60);
    }

    accionesBusquedaRef.current = {
      cerrarMenusExternos: () => {
        cerrarMenuCategorias();
        cerrarOrden();
        cerrarMenuCuenta();
      },
      aplicarTextoEnVivo: (valor) => {
        clearTimeout(busquedaTimer);
        const textoBuscado = String(valor || '').trim();
        if (textoBuscado.length >= 3) {
          busquedaTimer = setTimeout(() => {
            if (signal.aborted) return;
            const qNorm = normalizarTexto(textoBuscado);
            if (!qNorm) return;
            const res = buscarProductosInteligente(PRODUCTOS, textoBuscado, {
              obtenerNombreCategoria: nombreCat
            });
            if (res.total === 0 && qNorm !== ultimaBusquedaSinResultado) {
              ultimaBusquedaSinResultado = qNorm;
              registrarMetricaWeb(supabase, {
                tipo_evento: 'busqueda_sin_resultados',
                valor_texto: textoBuscado,
                id_cliente: usuario?.id_cliente || null
              });
            }
          }, 1200);
        }
      },
      ejecutarBusquedaConfirmada,
      abrirProducto: (idProd) => {
        if (esVistaExterna) {
          marcarTransicionRuta('hacia-inicio');
          nextRouterRef.current.push(`/#/producto/${encodeURIComponent(idProd)}`);
          return;
        }
        location.hash = `#/producto/${idProd}`;
      },
      seleccionarFaceta: (faceta) => {
        if (!faceta) return;
        if (esVistaExterna) {
          marcarTransicionRuta('hacia-inicio');
          if (faceta.tipo === 'categoria') {
            nextRouterRef.current.push(`/?categoria=${encodeURIComponent(faceta.id)}`);
          } else {
            nextRouterRef.current.push(`/?marca=${encodeURIComponent(faceta.id)}`);
          }
          return;
        }
        seccionNavActiva = null;
        Object.assign(filtro, {
          cat: faceta.tipo === 'categoria' ? faceta.id : 'todos',
          marca: faceta.tipo === 'marca' ? faceta.id : '',
          texto: '',
          temporada: null,
          oferta: false,
          nuevo: false,
          pagina: 1
        });
        if (location.hash.startsWith('#/')) location.hash = '#/';
        sincronizarUrlCategoria(filtro.cat, filtro.marca, true);
        transicionarSeccionCatalogo({ hacerScroll: true });
      },
      limpiarTextoEnCatalogo: () => {
        if (!esVistaExterna && filtro.texto) {
          const catEl = $('#catalogo');
          const catRect = catEl ? catEl.getBoundingClientRect() : null;
          const estaDebajoCatalogo = Boolean(catRect && catRect.bottom < 0);
          const estaFueraCatalogo = Boolean(catRect && (catRect.bottom < 0 || catRect.top > window.innerHeight));
          const prevScrollHeight = document.documentElement.scrollHeight;
          const prevScrollY = window.scrollY;
          filtro.texto = '';
          filtro.pagina = 1;
          pintarCatalogo({ animar: !estaFueraCatalogo });
          if (estaDebajoCatalogo) {
            const delta = document.documentElement.scrollHeight - prevScrollHeight;
            if (delta !== 0) {
              window.scrollTo({ top: Math.max(0, prevScrollY + delta), behavior: 'instant' });
            }
          }
        }
      }
    };

    $('#busqueda-pista')?.addEventListener('click', (e) => {
      const btnSug = e.target.closest('[data-pista-corregir]');
      if (btnSug) {
        const termino = btnSug.dataset.pistaCorregir || '';
        if (termino) {
          const clave = normalizarTexto(termino);
          setRecientesBusqueda(prev => {
            const base = prev.length > 0 ? prev : leerRecientesStorage();
            const siguiente = [termino, ...base.filter(x => normalizarTexto(x) !== clave)].slice(0, MAX_RECIENTES_BUSQUEDA);
            guardarRecientesStorage(siguiente);
            return siguiente;
          });
          ejecutarBusquedaConfirmada(termino);
        }
        return;
      }
      if (e.target.closest('[data-pista-limpiar]')) {
        filtro.texto = '';
        filtro.pagina = 1;
        establecerTextoBusqueda('');
        pintarCatalogo({ animar: true });
      }
    }, { signal });

    document.addEventListener('click', e => {
      if (!e.target.closest('.buscador')) cerrarSug();
    }, { signal });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && sugAbiertoRef.current) cerrarSug();
    }, { signal });

    /* ─────────── BANNERS ─────────── */
    let banner = 0, bannerTimer;
    function pintarBanners(){
      $('#banners').innerHTML = BANNERS.map(b => {
        const url = b.imagen_banner_url || '';
        const tieneImagenFondo =
          url.startsWith('http') ||
          url.startsWith('data:') ||
          url.startsWith('/img/') ||
          url.startsWith('img/');

        const rutaLimpia = url.startsWith('img/') ? `/${url}` : url;
        const estiloFondo = tieneImagenFondo
          ? `style="background-image: linear-gradient(90deg, rgba(20, 8, 32, 0.72) 0%, rgba(20, 8, 32, 0.28) 65%, rgba(20, 8, 32, 0.15) 100%), url('${rutaLimpia}'); background-size: cover; background-position: center;"`
          : '';

        const destino = b.destino || '#catalogo';

        return `
        <article class="banner ${b.clase}" ${estiloFondo}>
          <span class="banner__tag">${escapar(b.tag)}</span>
          <h2>${escapar(b.titulo)}</h2>
          <p>${escapar(b.texto)}</p>
          <a class="btn" href="${escapar(destino)}" data-banner-destino="${escapar(destino)}">${escapar(b.cta)}</a>
        </article>`;
      }).join('');

      $('#banner-dots').innerHTML = BANNERS.map((_,i)=>
        `<button data-b="${i}" aria-current="${i===banner}" aria-label="Promoción ${i+1}"></button>`).join('');
    }
    function irBanner(i){
      banner = (i+BANNERS.length)%BANNERS.length;
      $('#banners').style.transform = `translateX(-${banner*100}%)`;
      $$('#banner-dots button').forEach((d,n)=>d.setAttribute('aria-current', n===banner));
    }
    function autoBanner(){
      clearInterval(bannerTimer);
      if(!quieto()) bannerTimer = setInterval(()=>irBanner(banner+1), 6500);
    }
    $('#banner-prev').addEventListener('click', ()=>{ irBanner(banner-1); autoBanner(); }, { signal });
    $('#banner-next').addEventListener('click', ()=>{ irBanner(banner+1); autoBanner(); }, { signal });
    $('#banner-dots').addEventListener('click', e=>{ const b=e.target.closest('[data-b]'); if(b){ irBanner(+b.dataset.b); autoBanner(); } }, { signal });

    function pintarEstantes(){
      const conVentas = PRODUCTOS
        .filter(p => Number(p.ventasReales || 0) > 0)
        .sort((a, b) => Number(b.ventasReales) - Number(a.ventasReales));

      const idsYaIncluidos = new Set(conVentas.map(p => String(p.id)));
      const respaldo = PRODUCTOS.filter(
        p => !idsYaIncluidos.has(String(p.id)) && (p.etiqueta === 'top' || p.antes)
      );

      const top = [...conVentas, ...respaldo].slice(0, 10);
      const off = PRODUCTOS.filter(p => p.antes).slice(0, 10);
      $('#e-top').innerHTML = top.map(tarjeta).join('');
      $('#e-off').innerHTML = off.map(tarjeta).join('');
    }

    $$('[data-scroll]').forEach(b=>b.addEventListener('click',()=>{
      const pista = document.getElementById(b.dataset.scroll);
      pista.scrollBy({left: (+b.dataset.dir) * pista.clientWidth * .8, behavior:'smooth'});
    }, { signal }));

    function imagenRubro(c) {
      if (c.img) return c.img;
      const conFoto = PRODUCTOS.find(p => p.cat === c.id && p.img);
      if (conFoto) return imgDe(conFoto);
      return '/img/ICONO.png';
    }

    function pintarRubros(){
      const cont = $('#rubros');
      if (!cont) return;
      const cats = obtenerCategoriasDisponibles();
      cont.innerHTML = cats.map(c=>{
        const n = PRODUCTOS.filter(p=>p.cat===c.id).length;
        const activa = filtro.cat === c.id && !filtro.temporada;
        const imgSrc = imagenRubro(c);
        return `<button type="button" class="rubro" data-ir-cat="${escapar(c.id)}" aria-current="${activa}" style="--c:${c.color}">
          <span class="rubro__disco"><img src="${escapar(imgSrc)}" alt="" loading="lazy" width="52" height="52" onerror="this.src='/img/ICONO.png'"></span>
          <span class="rubro__n"><span class="rubro__dot" aria-hidden="true"></span><span>${escapar(c.nombre)}</span></span>
          <small>${n} ${n === 1 ? 'producto' : 'productos'}</small>
        </button>`;
      }).join('');
    }

    let catResaltadaMenu = 'todos';
    let catAcordeonMovil = null;

    function htmlListaMarcas(catId) {
      const marcas = obtenerMarcasPorCategoria(catId);
      if (marcas.length === 0) {
        return `<p class="catnav__dd-vacio">Todas las presentaciones disponibles en esta categoría.</p>`;
      }
      const marcaAct = slugMarca(filtro.marca);
      const esTresCol = catId === 'todos' && marcas.length > 8;
      return `<div class="catnav__dd-marcas${esTresCol ? ' catnav__dd-marcas--3col' : ''}">` +
        marcas.map(m => {
          const activa = filtro.cat === catId && marcaAct === m.slug && !filtro.temporada;
          return `<button type="button" class="catnav__dd-marca" role="menuitem" data-ir-cat="${escapar(catId)}" data-ir-marca="${escapar(m.slug)}" aria-current="${activa}">
            <span class="catnav__dd-marca-nom">${escapar(m.nombre)}</span>
            <span class="catnav__dd-marca-n">${m.total}</span>
          </button>`;
        }).join('') +
        `</div>`;
    }

    function pintarSubpanelMarcas(catId, animar = false) {
      const sub = $('#catnav-dd-subpanel');
      if (!sub) return;
      catResaltadaMenu = catId || 'todos';

      $$('#catnav-dd-panel [data-dd-hover]').forEach(btn => {
        btn.classList.toggle('resaltado', btn.dataset.ddHover === catResaltadaMenu);
      });

      const esTodos = catResaltadaMenu === 'todos';
      const titulo = esTodos ? 'Todos los productos' : nombreCat(catResaltadaMenu);
      const color = esTodos ? 'var(--marca)' : colorCat(catResaltadaMenu);
      const textoVerTodo = esTodos ? 'Ver todo el catálogo' : `Ver todo en ${titulo}`;
      const tituloMarcas = esTodos ? 'Explorar por marca' : 'Por marca';
      const chevDerSvg = `<svg class="accion-vertodo__ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>`;

      sub.innerHTML = `
        <div class="catnav__dd-subin${animar && !quieto() ? ' catnav__dd-subin--anim' : ''}">
          <div class="catnav__dd-subhead">
            <div class="catnav__dd-subtit-wrap">
              ${!esTodos ? `<span class="catnav__dd-dot catnav__dd-dot--lg" style="background:${color}" aria-hidden="true"></span>` : ''}
              <h3 class="catnav__dd-subtit">${escapar(titulo)}</h3>
            </div>
            <button type="button" class="accion-vertodo accion-vertodo--der" role="menuitem" data-ir-cat="${escapar(catResaltadaMenu)}"><span>${escapar(textoVerTodo)}</span>${chevDerSvg}</button>
          </div>
          <p class="catnav__dd-sublabel">${tituloMarcas}</p>
          ${htmlListaMarcas(catResaltadaMenu)}
        </div>
      `;
    }

    function pintarMenuCategorias(){
      const panel = $('#catnav-dd-panel');
      if (!panel) return;
      const cuenta = id => PRODUCTOS.filter(p => id === 'todos' || p.cat === id).length;
      const catsDisponibles = obtenerCategoriasDisponibles();
      const todosActivo = filtro.cat === 'todos' && !filtro.marca && !filtro.temporada && !filtro.oferta && !filtro.nuevo;
      const chevSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>`;

      if (catResaltadaMenu !== 'todos' && !catsDisponibles.some(c => c.id === catResaltadaMenu)) {
        catResaltadaMenu = 'todos';
      }

      const filaTodos = `
        <div class="catnav__dd-fila${catAcordeonMovil === 'todos' ? ' expandido' : ''}">
          <button type="button" class="catnav__dd-all${catResaltadaMenu === 'todos' ? ' resaltado' : ''}" role="menuitem" data-dd-hover="todos" data-ir-cat="todos" aria-current="${todosActivo}">
            <span class="catnav__dd-txt">Ver todos los productos</span>
            <span class="catnav__dd-n">${PRODUCTOS.length}</span>
            <span class="catnav__dd-arr" aria-hidden="true">${chevSvg}</span>
          </button>
          <button type="button" class="catnav__dd-acord-btn" data-dd-acord="todos" aria-expanded="${catAcordeonMovil === 'todos'}" aria-label="Explorar marcas de todo el catálogo">${chevSvg}</button>
          <div class="catnav__dd-movil-sub" ${catAcordeonMovil === 'todos' ? '' : 'hidden'}>
            <p class="catnav__dd-sublabel">Explorar por marca</p>
            ${htmlListaMarcas('todos')}
          </div>
        </div>`;

      const filasCats = catsDisponibles.map(c => {
        const activo = filtro.cat === c.id && !filtro.temporada;
        const expandido = catAcordeonMovil === c.id;
        return `
          <div class="catnav__dd-fila${expandido ? ' expandido' : ''}">
            <button type="button" class="catnav__dd-item${catResaltadaMenu === c.id ? ' resaltado' : ''}" role="menuitem" data-dd-hover="${escapar(c.id)}" data-ir-cat="${escapar(c.id)}" aria-current="${activo}">
              <span class="catnav__dd-dot" style="background:${c.color}" aria-hidden="true"></span>
              <span class="catnav__dd-txt">${escapar(c.nombre)}</span>
              <span class="catnav__dd-n">${cuenta(c.id)}</span>
              <span class="catnav__dd-arr" aria-hidden="true">${chevSvg}</span>
            </button>
            <button type="button" class="catnav__dd-acord-btn" data-dd-acord="${escapar(c.id)}" aria-expanded="${expandido}" aria-label="Ver marcas en ${escapar(c.nombre)}">${chevSvg}</button>
            <div class="catnav__dd-movil-sub" ${expandido ? '' : 'hidden'}>
              <p class="catnav__dd-sublabel">Por marca</p>
              ${htmlListaMarcas(c.id)}
            </div>
          </div>`;
      }).join('');

      panel.innerHTML = `
        <div class="catnav__dd-grid">
          <div class="catnav__dd-izq">
            ${filaTodos}
            <div class="catnav__dd-div" role="separator"></div>
            <div class="catnav__dd-lista">${filasCats}</div>
          </div>
          <div class="catnav__dd-der" id="catnav-dd-subpanel"></div>
        </div>
      `;

      pintarSubpanelMarcas(catResaltadaMenu, false);
    }

    function pintarPieCategorias(){
      const cont = $('#pie-cats');
      if (!cont) return;
      const rapidos = [
        `<button type="button" data-ir-cat="todos">Ver todos</button>`,
        `<button type="button" data-ir-oferta="1">Ofertas</button>`,
        `<button type="button" data-ir-nuevo="1">Novedades</button>`
      ];
      const cats = obtenerCategoriasDisponibles().map(
        c => `<button type="button" data-ir-cat="${escapar(c.id)}">${escapar(c.nombre)}</button>`
      );
      cont.innerHTML = [...rapidos, ...cats].join('');
    }

    function pintarCatnav(){
      $('#catnav-links').innerHTML =
        `<button type="button" data-ir-inicio="1" aria-current="page">Inicio</button>` +
        `<button type="button" data-ir-oferta="1">Ofertas</button>` +
        `<button type="button" data-ir-nuevo="1">Novedades</button>` +
        `<button type="button" data-ir-seccion="pinata">Llenar Piñata</button>` +
        `<button type="button" data-ir-seccion="recetas">Recetas</button>` +
        `<button type="button" data-ir-plus="1">Candy Plus</button>`;
      pintarPieCategorias();
      pintarMenuCategorias();
      actualizarEstadoLinksCatnav();
    }

    function pintarMarcas(){
      const uno = MARCAS.map(m=>`
        <span class="marca" style="--c:${m.color}">
          <img src="/img/${encodeURIComponent(m.archivo)}" alt="${escapar(m.nombre)}" decoding="async"
               onerror="this.closest('.marca').classList.add('sin-foto');this.remove()">
          <b>${escapar(m.nombre)}</b>
        </span>`).join('');
      $('#marcas').innerHTML = uno + uno;
    }

    /* ─────────── LLENA TU PIÑATA + MODO AGUINALDOS ─────────── */
    const META_PINATA  = 60;
    const META_BOLSA   = 10;
    const CELOFAN      = 'fie-06';
    const LLAVE_PINATA = 'candy_pinata_v2';
    const LLAVE_BOLSA  = 'candy_aguinaldo_v1';
    const LLAVE_MODO   = 'candy_relleno_modo';
    const ALTO_RELLENO = 152;

    let modo = 'pinata';
    let pinata = {};
    let bolsa = {};
    let nBolsas = 20;

    const enBolsa   = () => modo === 'bolsa';
    const objetivo  = () => {
      if (enBolsa()) return $('#bolsa-img');
      const img = $('#pinata-img');
      return img && img.dataset.roto === '1' ? $('#pinata-svg-fallback') : img;
    };
    const contenido = () => enBolsa() ? bolsa : pinata;
    const sumar     = o => Object.values(o).reduce((a,b)=>a+b,0);
    const sirveParaBolsa = p => p.cat !== 'fiesta' && Number(p.piezas) > 0;

    /**
     * Renderiza la parrilla de dulces seleccionables en "Llena tu piñata / Arma tus aguinaldos",
     * excluyendo artículos de categoría `fiesta`, productos agotados (`stock === 0`) y,
     * en modo aguinaldo, artículos sin conteo de piezas por paquete (`piezas > 0`).
     */
    function pintarDulces(){
      const lista = PRODUCTOS.filter(p => (enBolsa() ? sirveParaBolsa(p) : p.cat !== 'fiesta') && (p.stock === undefined || p.stock > 0));
      $('#dulces').innerHTML = lista.map(p=>`
        <button class="dulce" data-pinata="${p.id}" aria-label="Echar ${escapar(p.nombre)}">
          <img src="${escapar(imgDe(p))}" alt="" loading="lazy" width="46" height="46" onerror="this.src='/img/ICONO.png'">
          <span>${escapar(p.nombre)}</span>
          <b>${enBolsa() ? dinero(p.precio / p.piezas) + ' c/u' : dinero(p.precio)}</b>
        </button>`).join('');
    }

    function sacudir(){
      if(quieto()) return;
      objetivo()?.animate(enBolsa() ? [
        {transform:'scale(1)'},{transform:'scale(1.06,.95)'},
        {transform:'scale(.97,1.04)'},{transform:'scale(1)'}
      ] : [
        {transform:'rotate(0) scale(1)'},{transform:'rotate(-7deg) scale(1.05)'},
        {transform:'rotate(6deg) scale(1.03)'},{transform:'rotate(0) scale(1)'}
      ], {duration:480, easing:'ease-out'});
    }

    /**
     * Anima con Web Animations API una trayectoria parabólica del dulce desde la parrilla
     * hasta la piñata o bolsita de aguinaldo, respetando `prefers-reduced-motion`.
     *
     * @param {HTMLElement|null} origen - Imagen del botón pulsado.
     * @param {string} src - URL de la imagen del dulce a animar.
     */
    function volar(origen, src){
      if(quieto() || !origen || !objetivo()) return sacudir();
      const o = origen.getBoundingClientRect();
      const d = objetivo().getBoundingClientRect();

      const v = document.createElement('div');
      v.className = 'vuelo';
      v.innerHTML = `<img src="${escapar(src)}" alt="">`;
      v.style.left = (o.left + o.width / 2) + 'px';
      v.style.top  = (o.top + o.height / 2) + 'px';
      document.body.appendChild(v);

      const dx = (d.left + d.width / 2) - (o.left + o.width / 2);
      const dy = (d.top + d.height * (enBolsa() ? .2 : .4)) - (o.top + o.height / 2);

      v.animate([
        {transform:'translate(-50%,-50%) scale(1) rotate(0deg)', opacity:1},
        {transform:`translate(calc(-50% + ${dx*.5}px), calc(-50% + ${dy*.5-100}px)) scale(1.25) rotate(200deg)`, opacity:1, offset:.55},
        {transform:`translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(.2) rotate(440deg)`, opacity:0}
      ], {duration:760, easing:'cubic-bezier(.42,0,.58,1)'}).onfinish = ()=>{ v.remove(); sacudir(); };
    }

    /**
     * Convierte la selección actual de piñata o aguinaldos en paquetes comprables del catálogo.
     * En modo `bolsa` (aguinaldos), calcula `Math.ceil((piezasPorBolsa * nBolsas) / piezasPorPaquete)`
     * e incluye automáticamente los paquetes necesarios de bolsitas de celofán (`CELOFAN`).
     *
     * @returns {Record<string, number>} Mapa `{ [idProducto]: cantidadPaquetes }`.
     */
    function paquetes(){
      if(!enBolsa()) return {...pinata};
      const r = {};
      Object.entries(bolsa).forEach(([id,c])=>{
        const p = PRODUCTOS.find(x=>String(x.id)===String(id));
        if(p && p.piezas > 0) r[id] = Math.ceil((c * nBolsas) / p.piezas);
      });
      if(Object.keys(r).length){
        const cel = PRODUCTOS.find(x=>String(x.id)===CELOFAN);
        if(cel && cel.piezas > 0) r[CELOFAN] = Math.ceil(nBolsas / cel.piezas);
      }
      return r;
    }

    const importeDe = paq => Object.entries(paq).reduce((s,[id,c])=>{
      const p = PRODUCTOS.find(x=>String(x.id)===String(id));
      return s + (p ? p.precio * c : 0);
    }, 0);

    /**
     * Actualiza la vista interactiva de piñata/aguinaldos (barra de llenado, desglose de
     * paquetes, costo estimado por bolsita, estado de botones) y persiste en `localStorage`.
     */
    function pintarPinata(){
      const cont = contenido();
      const ids = Object.keys(cont).filter(id => PRODUCTOS.some(x=>String(x.id)===String(id)));
      const piezas = ids.reduce((a,id)=>a + cont[id], 0);
      const paq = paquetes();
      const importe = importeDe(paq);
      const meta = enBolsa() ? META_BOLSA : META_PINATA;
      const frac = Math.min(1, piezas / meta);

      $('#pinata-n').textContent = piezas;
      $('#pinata-fill').style.width = (frac * 100) + '%';
      const relleno = $('#bolsa-relleno');
      if (relleno) relleno.style.transform = `translateY(${ALTO_RELLENO * (1 - frac)}px)`;

      if(enBolsa()){
        $('#pinata-estado').textContent = piezas===0 ? 'Tu bolsita está vacía'
          : `${piezas} ${piezas===1?'dulce':'dulces'} por bolsita` + (piezas>=meta ? ' · ¡bien surtida!' : '');
      } else {
        $('#pinata-estado').textContent = piezas===0 ? 'Todavía está vacía'
          : piezas>=meta ? `¡Bien llena! ${piezas} dulces · ${dinero(importe)}`
          : `${piezas} ${piezas===1?'dulce':'dulces'} adentro · ${dinero(importe)}`;
      }

      const svgSacar = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
      $('#pinata-lista').innerHTML = ids.map(id=>{
        const p = PRODUCTOS.find(x=>String(x.id)===String(id));
        const detalle = enBolsa() ? `<small>${paq[id]} × ${escapar(p.unidad)}</small>` : '';
        return `<li class="pieza">
          <span class="pieza__thumb"><img src="${escapar(imgDe(p))}" alt="" loading="lazy" onerror="this.src='/img/ICONO.png'"></span>
          <span class="pieza__info"><b>${escapar(p.nombre)}</b>${detalle}</span>
          <span class="pieza__qty">${cont[id]}${enBolsa()?' c/u':''}</span>
          <button type="button" class="pieza__del" data-sacar="${id}" aria-label="Sacar ${escapar(p.nombre)}">${svgSacar}</button></li>`;
      }).join('');

      const res = $('#bolsa-resumen');
      res.hidden = !enBolsa() || piezas===0;
      if(enBolsa() && piezas){
        const cel = PRODUCTOS.find(x=>String(x.id)===CELOFAN);
        const totalPaq = sumar(paq);
        res.innerHTML =
          `<div class="pinata__resumen-top">`
          + `<strong>${dinero(importe)}</strong>`
          + `<small class="pinata__resumen-unit">Aprox. ${dinero(importe / nBolsas)} por bolsita</small>`
          + `</div>`
          + `<p class="pinata__resumen-det">Para <b>${nBolsas} bolsitas</b> necesitas <b>${totalPaq} paquetes</b>`
          + (cel && paq[CELOFAN] ? ` (incluye ${paq[CELOFAN]} de ${escapar(cel.nombre.toLowerCase())})` : '')
          + `</p>`;
      }

      const listaHead = $('#pinata-lista-head');
      if (listaHead) listaHead.hidden = piezas === 0;
      $('#pinata-add').disabled = piezas===0;
      $('#pinata-vaciar').hidden = piezas===0;
      $('#pinata-comprar').disabled = piezas===0;

      guardarJSON(LLAVE_PINATA, pinata);
      guardarJSON(LLAVE_BOLSA, { items: bolsa, n: nBolsas });
    }

    /**
     * Alterna entre el modo `'pinata'` y el modo `'bolsa'` (aguinaldos), actualizando textos,
     * ilustración activa, controles de número de bolsitas y preferencia en `localStorage`.
     *
     * @param {'pinata'|'bolsa'} nuevo - Modo seleccionado.
     */
    function cambiarModo(nuevo){
      modo = nuevo === 'bolsa' ? 'bolsa' : 'pinata';
      const b = enBolsa();
      $$('.modo').forEach(x=>x.setAttribute('aria-pressed', String(x.dataset.modo === modo)));
      $('#pinata-titulo').textContent = b ? 'Arma tus aguinaldos' : 'Llena tu piñata';
      $('#pinata-txt').textContent = b
        ? 'Arma una bolsita dulce por dulce y dinos cuántas necesitas. Te calculamos cuántos paquetes comprar, con todo y bolsitas de celofán.'
        : 'Toca dulces y míralos caer dentro. Cuando quedes conforme, pásalo a tu pedido o cómpralo de una vez.';
      $('#dulces-tip').textContent = b ? 'Toca un dulce para meterlo a la bolsita' : 'Toca un dulce para echarlo';
      const lblLista = $('#pinata-lista-titulo');
      if (lblLista) lblLista.textContent = b ? 'En tu bolsita' : 'En tu piñata';
      const lblVaciar = $('#pinata-vaciar-txt');
      if (lblVaciar) lblVaciar.textContent = b ? 'Vaciar la bolsita' : 'Vaciar la piñata';
      const imgPin = $('#pinata-img');
      const svgPin = $('#pinata-svg-fallback');
      const pinRota = imgPin?.dataset.roto === '1';
      if (imgPin) imgPin.hidden = b || pinRota;
      if (svgPin) svgPin.toggleAttribute('hidden', b || !pinRota);
      $('#bolsa-img').toggleAttribute('hidden', !b);
      $('#bolsa-cuantas').hidden = !b;
      const boxPlantillas = $('#aguinaldo-plantillas');
      if (boxPlantillas) boxPlantillas.hidden = !b || plantillasAguinaldoPublicas.length === 0;
      $('#bolsa-n').value = nBolsas;
      try{ localStorage.setItem(LLAVE_MODO, modo); }catch(_){}
      pintarDulces();
      pintarPinata();
    }

    function fijarBolsas(n){
      nBolsas = Math.max(1, Math.min(1000, Math.round(Number(n)) || 1));
      $('#bolsa-n').value = nBolsas;
      pintarPinata();
    }

    $$('.modo').forEach(b=>b.addEventListener('click', ()=>cambiarModo(b.dataset.modo), { signal }));
    $$('[data-bolsas]').forEach(b=>b.addEventListener('click', ()=>fijarBolsas(nBolsas + Number(b.dataset.bolsas)), { signal }));
    $('#bolsa-n').addEventListener('change', e=>fijarBolsas(e.target.value), { signal });

    $('#dulces').addEventListener('click', e=>{
      const b = e.target.closest('[data-pinata]');
      if(!b) return;
      const p = PRODUCTOS.find(x=>String(x.id)===String(b.dataset.pinata));
      if(!p) return;
      const cont = contenido();
      cont[p.id] = (cont[p.id]||0) + 1;
      volar($('img', b), imgDe(p));
      pintarPinata();

      const piezas = sumar(cont);
      const meta = enBolsa() ? META_BOLSA : META_PINATA;
      if(piezas === meta){
        avisar(enBolsa() ? '¡Tu bolsita ya va bien surtida!' : '¡Tu piñata ya está bien llena!', '🎉');
      }
    }, { signal });

    $('#pinata-lista').addEventListener('click', e=>{
      const x = e.target.closest('[data-sacar]');
      if(x){ delete contenido()[x.dataset.sacar]; pintarPinata(); }
    }, { signal });
    $('#pinata-vaciar').addEventListener('click', ()=>{
      if(enBolsa()){ bolsa={}; avisar('Bolsita vacía','🎁'); }
      else{ pinata={}; avisar('Piñata vacía','🪅'); }
      pintarPinata();
    }, { signal });

    /**
     * Vuelca los paquetes calculados de la piñata o los aguinaldos al carrito principal
     * y registra el evento `conversion_pinata` en `tbl_metricas_web`.
     */
    /* ─────────── RECETAS INTERACTIVAS Y 3 PLANTILLAS DE AGUINALDOS (EN VIVO) ─────────── */
    let recetasPublicas = [];
    let plantillasAguinaldoPublicas = [];
    let seqMarketing = 0;

    /**
     * Resuelve un producto del catálogo en memoria por `id_producto` o `codigo_barras`.
     *
     * @param {number|null} idProd ID numérico en `tbl_productos`.
     * @param {string|null} cod Código de barras.
     * @returns {Object|null} Producto en `PRODUCTOS` o `null`.
     */
    function buscarProductoLocal(idProd, cod) {
      const codLimpio = String(cod || '').trim();
      return (
        PRODUCTOS.find(
          (p) =>
            (idProd && Number(p.id_db) === Number(idProd)) ||
            (codLimpio && String(p.id) === codLimpio)
        ) || null
      );
    }

    /**
     * Renderiza las 3 plantillas fijas de aguinaldos dentro del modo "Arma tus aguinaldos".
     */
    function pintarPlantillasAguinaldo() {
      const cont = $('#aguinaldo-plantillas');
      const grid = $('#aguinaldo-plantillas-grid');
      if (!cont || !grid) return;

      if (plantillasAguinaldoPublicas.length === 0) {
        cont.hidden = true;
        grid.innerHTML = '';
        return;
      }

      cont.hidden = !enBolsa();
      grid.innerHTML = plantillasAguinaldoPublicas
        .map((pl) => {
          const totalPzas = (pl.items || []).reduce((acc, i) => acc + Number(i.piezas_por_bolsa || 0), 0);
          return `
          <div class="aguinaldo-tpl">
            <div class="aguinaldo-tpl__top">
              ${pl.etiqueta_badge ? `<span class="aguinaldo-tpl__badge">${escapar(pl.etiqueta_badge)}</span>` : ''}
              <small>${pl.bolsas_sugeridas} bolsitas · ~${pl.peso_estimado_gr} g</small>
            </div>
            <strong>${escapar(pl.nombre)}</strong>
            ${pl.subtitulo ? `<p>${escapar(pl.subtitulo)}</p>` : ''}
            <div class="aguinaldo-tpl__meta">${totalPzas} dulces/bolsa · ${(pl.items || []).length} variedades</div>
            <button type="button" class="btn btn--secundario aguinaldo-tpl__btn" data-usar-plantilla="${pl.id_plantilla}">
              Usar esta plantilla
            </button>
          </div>`;
        })
        .join('');
    }

    /**
     * Renderiza la sección pública de Recetas Interactivas con estado de existencias,
     * sustituto automático ante agotados y botón "Agregar todos los ingredientes al carrito".
     */
    function pintarRecetasPublicas() {
      const sec = $('#recetas');
      const grid = $('#recetas-grid');
      if (!sec || !grid) return;

      if (recetasPublicas.length === 0) {
        sec.hidden = true;
        grid.innerHTML = '';
        return;
      }

      sec.hidden = false;
      grid.innerHTML = recetasPublicas
        .map((rec) => {
          const ings = Array.isArray(rec.ingredientes) ? rec.ingredientes : [];
          let disponiblesCount = 0;
          const itemsHtml = ings
            .map((ing) => {
              const usarSustituto = !ing.disponible && ing.sustituto_vivo?.disponible;
              if (ing.disponible || usarSustituto) disponiblesCount += 1;

              if (ing.disponible && ing.producto_vivo) {
                return `
                <li class="receta-ing receta-ing--ok">
                  <span><b>${ing.cantidad}×</b> ${escapar(ing.producto_vivo.nombre)}${ing.nota ? ` <small>(${escapar(ing.nota)})</small>` : ''}</span>
                  <strong>${dinero(ing.producto_vivo.precio * ing.cantidad)}</strong>
                </li>`;
              }
              if (usarSustituto) {
                return `
                <li class="receta-ing receta-ing--sust">
                  <span>
                    <del>${escapar(ing.nombre_producto)}</del>
                    <em>Sustituto disponible:</em> <b>${ing.cantidad}× ${escapar(ing.sustituto_vivo.nombre)}</b>
                  </span>
                  <strong>${dinero(ing.sustituto_vivo.precio * ing.cantidad)}</strong>
                </li>`;
              }
              return `
              <li class="receta-ing receta-ing--off">
                <span>${ing.cantidad}× ${escapar(ing.nombre_producto)}</span>
                <small>Agotado temporalmente</small>
              </li>`;
            })
            .join('');

          const pasosHtml = Array.isArray(rec.pasos) && rec.pasos.length > 0
            ? `<details class="receta-pasos">
                 <summary>Ver pasos de preparación (${rec.pasos.length})</summary>
                 <ol>${rec.pasos.map((p) => `<li>${escapar(p)}</li>`).join('')}</ol>
               </details>`
            : '';

          return `
          <article class="receta-card">
            <div class="receta-card__head">
              <span class="receta-card__cat">${escapar(rec.categoria || 'Receta Candy')}</span>
              <span class="receta-card__meta">${rec.tiempo_minutos || 20} min · ${escapar(rec.porciones || '10 porciones')} · ${escapar(rec.dificultad || 'Fácil')}</span>
            </div>
            <h3 class="receta-card__tit">${escapar(rec.titulo)}</h3>
            ${rec.descripcion ? `<p class="receta-card__desc">${escapar(rec.descripcion)}</p>` : ''}
            <ul class="receta-ings">${itemsHtml}</ul>
            ${pasosHtml}
            <button
              type="button"
              class="btn btn--primario receta-card__cta"
              data-receta-carrito="${rec.id_receta}"
              ${disponiblesCount === 0 ? 'disabled' : ''}
            >
              ${disponiblesCount > 0 ? 'Agregar todos los ingredientes al carrito' : 'Ingredientes temporalmente agotados'}
            </button>
          </article>`;
        })
        .join('');
    }

    /**
     * Consulta `GET /api/marketing/publico` sin caché para mantener sincronizadas en vivo
     * las recetas interactivas y las 3 plantillas fijas de aguinaldos.
     */
    async function cargarMarketingPublicoEnVivo() {
      const miSeq = ++seqMarketing;
      try {
        const res = await fetch('/api/marketing/publico', { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (miSeq !== seqMarketing || !res.ok) return;
        recetasPublicas = Array.isArray(data.recetas) ? data.recetas : [];
        plantillasAguinaldoPublicas = Array.isArray(data.plantillas) ? data.plantillas : [];
        pintarPlantillasAguinaldo();
        pintarRecetasPublicas();
      } catch {
        // Reintento automático en el siguiente evento de foco o Realtime.
      }
    }

    $('#aguinaldo-plantillas-grid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-usar-plantilla]');
      if (!btn) return;
      const pl = plantillasAguinaldoPublicas.find(
        (x) => String(x.id_plantilla) === String(btn.dataset.usarPlantilla)
      );
      if (!pl) return;

      const nuevaBolsa = {};
      let cargados = 0;
      for (const it of pl.items || []) {
        const prodLocal = buscarProductoLocal(it.id_producto, it.codigo_barras);
        if (prodLocal && Number(prodLocal.stock || 0) > 0) {
          nuevaBolsa[prodLocal.id] = Number(it.piezas_por_bolsa || 1);
          cargados += 1;
        }
      }

      if (cargados === 0) {
        notificarTienda({
          titulo: 'Sin existencias en esta plantilla',
          mensaje: 'Puedes armar tu bolsita manualmente con los dulces disponibles abajo.',
          tipo: 'alerta',
          icono: 'alerta',
        });
        return;
      }

      bolsa = nuevaBolsa;
      fijarBolsas(pl.bolsas_sugeridas || 25);
      notificarTienda({
        titulo: `Plantilla "${pl.nombre}" cargada`,
        mensaje: `Ajustada para ${pl.bolsas_sugeridas || 25} bolsitas. Puedes modificar cantidades a tu gusto.`,
        tipo: 'exito',
        icono: 'pinata',
      });
    }, { signal });

    $('#recetas-grid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-receta-carrito]');
      if (!btn) return;
      const rec = recetasPublicas.find((r) => String(r.id_receta) === String(btn.dataset.recetaCarrito));
      if (!rec) return;

      let agregados = 0;
      let sustituidos = 0;
      for (const ing of rec.ingredientes || []) {
        let elegido = null;
        if (ing.disponible && ing.producto_vivo) {
          elegido = buscarProductoLocal(ing.producto_vivo.id_producto, ing.producto_vivo.codigo_barras);
        } else if (!ing.disponible && ing.sustituto_vivo?.disponible) {
          elegido = buscarProductoLocal(ing.sustituto_vivo.id_producto, ing.sustituto_vivo.codigo_barras);
          if (elegido) sustituidos += 1;
        }

        if (elegido) {
          const cantAdd = Math.max(1, Number(ing.cantidad || 1));
          const maxStock = Number(elegido.stock || 999);
          pedido[elegido.id] = Math.min(maxStock, (pedido[elegido.id] || 0) + cantAdd);
          agregados += 1;
        }
      }

      if (agregados === 0) {
        notificarTienda({
          titulo: 'Ingredientes sin existencias',
          mensaje: 'Por el momento los ingredientes de esta receta están agotados.',
          tipo: 'alerta',
          icono: 'alerta',
        });
        return;
      }

      guardarPedido();
      pintarCarrito();
      notificarTienda({
        titulo: 'Ingredientes agregados al carrito',
        mensaje:
          sustituidos > 0
            ? `Se añadieron ${agregados} artículos (${sustituidos} con sustituto automático disponible).`
            : `Se añadieron ${agregados} artículos de "${rec.titulo}".`,
        tipo: 'exito',
        icono: 'carrito',
        accion: { texto: 'Ver carrito', onClick: () => abrirCarrito() },
      });
    }, { signal });

    cargarMarketingPublicoEnVivo();

    function pinataAlPedido(){
      const paq = paquetes();
      Object.entries(paq).forEach(([id,c])=>{ pedido[id]=(pedido[id]||0)+c; });
      guardarPedido(); pintarCarrito();

      registrarMetricaWeb(supabase, {
        tipo_evento: 'conversion_pinata',
        valor_texto: enBolsa() ? `aguinaldos_${nBolsas}` : 'pinata',
        cantidad: sumar(paq),
        monto: Number(importeDe(paq).toFixed(2)),
        id_cliente: usuario?.id_cliente || null
      });
    }
    $('#pinata-comprar').addEventListener('click', ()=>{ pinataAlPedido(); abrirPago(); }, { signal });
    $('#pinata-add').addEventListener('click', ()=>{
      pinataAlPedido();
      avisar(enBolsa() ? `Tus ${nBolsas} aguinaldos pasaron al pedido` : 'Tu piñata pasó al pedido','🎉');
      abrirCarrito();
    }, { signal });

    /* ─────────── PREGUNTAS, MENÚ MÓVIL Y WHATSAPP ─────────── */
    $$('.qa__q').forEach(b=>b.addEventListener('click',()=>{
      const bloque = b.closest('.qa');
      const abierto = bloque.classList.contains('on');
      $$('.qa').forEach(q=>{ q.classList.remove('on'); $('.qa__q',q).setAttribute('aria-expanded','false'); });
      if(!abierto){ bloque.classList.add('on'); b.setAttribute('aria-expanded','true'); }
    }, { signal }));

    const menuCategoriasAbierto = () => $('#catnav-dd-panel')?.classList.contains('abierto');
    const actualizarPosicionCatnav = () => {
      const nav = $('#catnav');
      if (!nav) return;
      const bottom = Math.max(0, Math.round(nav.getBoundingClientRect().bottom));
      document.documentElement.style.setProperty('--catnav-bottom', `${bottom}px`);
    };
    const cerrarMenuCategorias = () => {
      $('#catnav-dd-panel')?.classList.remove('abierto');
      $('#catnav-overlay')?.classList.remove('abierto');
      $('#catnav-dd-btn')?.classList.remove('abierto');
      $('#catnav-dd-btn')?.setAttribute('aria-expanded', 'false');
      $('#burger')?.setAttribute('aria-expanded', 'false');
      actualizarEstadoLinksCatnav();
    };
    const abrirMenuCategorias = () => {
      cerrarSug();
      cerrarOrden();
      actualizarPosicionCatnav();
      catResaltadaMenu = filtro.cat || 'todos';
      catAcordeonMovil = filtro.cat && filtro.cat !== 'todos' ? filtro.cat : null;
      pintarMenuCategorias();
      $('#catnav-dd-panel')?.classList.add('abierto');
      $('#catnav-overlay')?.classList.add('abierto');
      $('#catnav-dd-btn')?.classList.add('abierto');
      $('#catnav-dd-btn')?.setAttribute('aria-expanded', 'true');
      $('#burger')?.setAttribute('aria-expanded', 'true');
      actualizarEstadoLinksCatnav();
    };
    const toggleMenuCategorias = () => {
      if (menuCategoriasAbierto()) cerrarMenuCategorias();
      else abrirMenuCategorias();
    };

    const panelCatnav = $('#catnav-dd-panel');
    panelCatnav?.addEventListener('mouseover', (e) => {
      if (window.innerWidth <= 760) return;
      const btn = e.target.closest('[data-dd-hover]');
      if (!btn || btn.dataset.ddHover === catResaltadaMenu) return;
      pintarSubpanelMarcas(btn.dataset.ddHover, true);
    }, { signal });
    panelCatnav?.addEventListener('focusin', (e) => {
      if (window.innerWidth <= 760) return;
      const btn = e.target.closest('[data-dd-hover]');
      if (!btn || btn.dataset.ddHover === catResaltadaMenu) return;
      pintarSubpanelMarcas(btn.dataset.ddHover, true);
    }, { signal });
    panelCatnav?.addEventListener('click', (e) => {
      const btnAcord = e.target.closest('[data-dd-acord]');
      if (!btnAcord) return;
      e.preventDefault();
      e.stopPropagation();
      const id = btnAcord.dataset.ddAcord;
      catAcordeonMovil = catAcordeonMovil === id ? null : id;
      pintarMenuCategorias();
    }, { signal });

    $('#catnav-dd-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleMenuCategorias();
    }, { signal });
    $('#catnav-overlay')?.addEventListener('click', cerrarMenuCategorias, { signal });
    $('#burger')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleMenuCategorias();
    }, { signal });
    window.addEventListener('scroll', () => { if (menuCategoriasAbierto()) actualizarPosicionCatnav(); }, { passive: true, signal });
    window.addEventListener('resize', () => { if (menuCategoriasAbierto()) actualizarPosicionCatnav(); }, { signal });
    document.addEventListener('click', e => {
      if (menuCategoriasAbierto() && !e.target.closest('.catnav__dd-wrap, #burger')) {
        cerrarMenuCategorias();
      }
    }, { signal });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && menuCategoriasAbierto()) {
        cerrarMenuCategorias();
        $('#catnav-dd-btn')?.focus();
      }
    }, { signal });

    const M_GENERAL = '¡Hola! 👋 Vi su tienda en línea y me gustaría más información.';
    $('#wa-head').href  = waLink(M_GENERAL);
    $('#wa-pie').href   = waLink('¡Hola! 👋 Vengo de su página web. ¿Me apoyan con una cotización?');
    $('#wa-cta').href   = waLink(M_GENERAL);
    $('#wa-nohay').href = waLink('¡Hola! 👋 Busqué un producto en su tienda en línea y no lo encontré. ¿Lo manejan?');
    $('#wa-fab').href   = waLink(M_GENERAL);
    if ($('#wa-dd-ayuda')) $('#wa-dd-ayuda').href = waLink('¡Hola! 👋 Necesito ayuda con mi cuenta o pedido.');

    /* ─────────── MI CUENTA (SUPABASE AUTH + tbl_clientes) ─────────── */
    const LLAVE_SESION  = 'candy_sesion_v1';
    const LLAVE_ENTREGA = 'candy_entrega_v1';

    let configPlus = { ...CONFIG_PLUS_BASE };
    let pendienteIrAPlus = false;

    /**
     * Obtiene de Supabase (`tbl_config_clientes`, fila `id = 1`) los parámetros globales
     * vigentes de Candy Plus (meta de pedidos, monto mínimo, envío gratis y descuento extra)
     * para mantener sincronizados checkout y `/candy-plus`.
     */
    async function cargarConfigPlus() {
      try {
        const { data } = await supabase
          .from('tbl_config_clientes')
          .select('*')
          .eq('id', 1)
          .maybeSingle();
        if (data && !signal.aborted) {
          configPlus = normalizarConfigPlus(data);
          setConfigPlusEstado(configPlus);
        }
      } catch (_) {}
    }

    /**
     * Descarga desde `GET /api/clientes/perfil` las listas y favoritos canónicos del cliente
     * autenticado y los sincroniza hacia `localStorage` y los botones de corazón en DOM.
     *
     * @param {string|null} [tokenActivo=null] - JWT Bearer opcional ya recuperado de sesión.
     */
    async function sincronizarListasDesdeServidor(tokenActivo = null) {
      if (!usuario?.id_cliente) return;
      try {
        let token = tokenActivo;
        if (!token) {
          const { data: sess } = await supabase.auth.getSession();
          token = sess?.session?.access_token;
        }
        if (!token) return;
        const res = await fetch('/api/clientes/perfil', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store'
        });
        const payload = await res.json().catch(() => ({}));
        if (res.ok && Array.isArray(payload.listas) && !signal.aborted) {
          guardarListasCliente(usuario.id_cliente, payload.listas);
          recalcularEstadoFavoritos();
          actualizarCorazonesEnDOM();
          if (Array.isArray(payload.mensajesDB)) {
            const noLeidos = payload.mensajesDB.filter(m => !m.leido).length;
            pintarIndicadorMensajes(noLeidos);
            notificarMensajesActualizados(noLeidos, payload.mensajesDB);
            procesarAvisosReabastecimientoDB(payload.mensajesDB);
          }
          ultimoRefrescoMensajesTs = Date.now();
          programarIntervaloMensajes();
        }
      } catch (_) {}
    }

    /**
     * Normaliza un registro de `tbl_clientes` al formato compacto guardado en `candy_sesion_v1`.
     *
     * @param {Object} cli - Registro de `tbl_clientes` o payload de sesión local.
     * @returns {{ id_cliente: string|null, nombre: string, correo: string, tel: string, tipo_cliente: string, es_miembro_plus: boolean, saldo_a_favor: number, acepta_promos_wa: boolean }}
     */
    function mapearClienteSesion(cli) {
      return {
        id_cliente: cli.id_cliente || null,
        nombre: cli.nombre_completo || cli.nombre || '',
        correo: cli.correo || '',
        tel: cli.telefono || cli.tel || '',
        tipo_cliente: cli.tipo_cliente || 'menudeo',
        es_miembro_plus: Boolean(cli.es_miembro_plus),
        saldo_a_favor: Number(cli.saldo_a_favor || 0),
        acepta_promos_wa: Boolean(cli.acepta_promos_wa)
      };
    }

    /**
     * Fachada de autenticación del comprador (Supabase Auth + `tbl_clientes`).
     * - `iniciar`: autentica credenciales, bloquea cuentas con `activo === false` y asegura
     *   expediente en `tbl_clientes` (creando registro base con `upsert` si faltara).
     * - `registrar`: delega el alta atómica a `POST /api/clientes/registro` y abre sesión automática.
     * - `recuperar` / `salir`: restablecimiento por correo y cierre de sesión en Supabase Auth.
     */
    const API = {
      async iniciar({ correo, clave }) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: correo,
          password: clave
        });
        if (error) {
          if (/invalid login/i.test(error.message)) {
            throw new Error('Correo o contraseña incorrectos.');
          }
          if (/email not confirmed/i.test(error.message)) {
            throw new Error('Confirma tu correo electrónico antes de iniciar sesión.');
          }
          throw new Error(error.message);
        }

        const authUser = data.user;
        const accessToken = data.session?.access_token;

        // Consultar vía API Route autenticada (evita bloqueos RLS en tbl_clientes y trae saldo_a_favor real)
        if (accessToken) {
          try {
            const resPerfil = await fetch('/api/clientes/perfil', {
              headers: { Authorization: `Bearer ${accessToken}` },
              cache: 'no-store'
            });
            const payloadPerfil = await resPerfil.json().catch(() => ({}));
            if (resPerfil.status === 403 && payloadPerfil?.error) {
              await supabase.auth.signOut();
              throw new Error(payloadPerfil.error);
            }
            if (resPerfil.ok && payloadPerfil?.cliente) {
              const clienteDB = payloadPerfil.cliente;
              if (clienteDB.activo === false) {
                await supabase.auth.signOut();
                throw new Error('Tu cuenta se encuentra desactivada. Escríbenos por WhatsApp para recibir apoyo.');
              }
              if (clienteDB.direccion_calle || clienteDB.sucursal_preferida) {
                guardarJSON(LLAVE_ENTREGA, {
                  nombre: clienteDB.nombre_completo,
                  correo: clienteDB.correo,
                  tel: clienteDB.telefono || '',
                  calle: clienteDB.direccion_calle || '',
                  colonia: clienteDB.direccion_colonia || '',
                  cp: clienteDB.direccion_cp || '',
                  ref: clienteDB.direccion_referencias || '',
                  sucursal: clienteDB.sucursal_preferida || ''
                });
              }
              return mapearClienteSesion(clienteDB);
            }
          } catch (errPerfil) {
            if (/desactivada/i.test(errPerfil?.message || '')) throw errPerfil;
          }
        }

        const nombreFallback = authUser.user_metadata?.nombre_completo || correo.split('@')[0];
        const telFallback = authUser.user_metadata?.telefono || '';
        return mapearClienteSesion({
          id_cliente: authUser.id,
          nombre_completo: nombreFallback,
          correo: authUser.email,
          telefono: telFallback
        });
      },

      async registrar({ nombre, correo, tel, clave, promos }) {
        const res = await fetch('/api/clientes/registro', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nombre, correo, tel, clave, promos })
        });
        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          throw new Error(payload.error || 'No se pudo crear tu cuenta en este momento.');
        }

        const { data: loginData, error: errLogin } = await supabase.auth.signInWithPassword({
          email: correo,
          password: clave
        });
        if (errLogin) {
          if (/email not confirmed|confirm/i.test(errLogin.message)) {
            return {
              requiere_confirmacion: true,
              correo,
              nombre
            };
          }
          throw new Error('Tu cuenta se creó, pero no pudimos iniciar sesión automáticamente. Intenta entrar con tu correo y contraseña.');
        }
        if (!loginData?.session) {
          return {
            requiere_confirmacion: true,
            correo,
            nombre
          };
        }

        return {
          ...mapearClienteSesion(payload.cliente || { nombre_completo: nombre, correo, telefono: tel }),
          correo_enviado: Boolean(payload.correo_enviado),
          requiere_confirmacion: false
        };
      },

      async recuperar(correo) {
        const { error } = await supabase.auth.resetPasswordForEmail(correo, {
          redirectTo: `${window.location.origin}/mi-cuenta?modo=nueva-clave`
        });
        if (error) throw new Error(error.message);
      },

      async salir() {
        await supabase.auth.signOut();
      }
    };

    let usuario = (() => {
      const u = leerJSON(LLAVE_SESION, null);
      return u && u.nombre && u.correo ? mapearClienteSesion(u) : null;
    })();

    const dlg = $('#cuenta');
    const VISTAS = {
      entrar:    { panel:'#form-entrar',    tabs:true,  t:'¡Qué gusto verte!',
                   s:'Entra y tus datos se llenan solos al pagar.' },
      crear:     { panel:'#form-crear',     tabs:true,  t:'Crea tu cuenta',
                   s:'Toma un minuto y podrás finalizar tu compra y dar seguimiento a tus pedidos.' },
      recuperar: { panel:'#form-recuperar', tabs:false, t:'Recupera tu contraseña',
                   s:'Escribe tu correo y te mandamos un enlace para crear una nueva.' },
      perfil:    { panel:'#cuenta-perfil',  tabs:false, t:'', s:'Esta es tu cuenta de Dulcerías Candy.' }
    };

    const primerNombre = n => String(n).trim().split(/\s+/)[0];
    const inicial      = n => String(n).trim().charAt(0).toUpperCase();
    const telBonito    = t => String(t).replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3');
    const soloDigitos  = v => String(v).replace(/\D/g, '');

    const REGLAS = {
      nombre: v => (v.trim().length >= 2 && /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ'.\s]+$/.test(v.trim())) || 'Escribe tu nombre completo (solo letras, mínimo 2 caracteres).',
      correo: v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) || 'Revisa tu correo, parece incompleto (ej. nombre@correo.com).',
      tel:    v => /^\d{10}$/.test(soloDigitos(v))                || 'Escribe exactamente los 10 dígitos de tu celular (solo números).',
      clave:  v => (v.length >= 8 && v.trim().length >= 8)        || 'La contraseña necesita al menos 8 caracteres.'
    };
    const revisar = inp => { const r = REGLAS[inp.dataset.regla](inp.value); return r === true ? '' : r; };

    function marcar(inp, msg){
      inp.setAttribute('aria-invalid', msg ? 'true' : 'false');
      const err = document.getElementById(inp.id + '-err');
      if (err) err.textContent = msg;
    }
    function limpiarErrores(form){
      $$('input[data-regla]', form).forEach(i => {
        i.removeAttribute('aria-invalid');
        const e = document.getElementById(i.id + '-err'); if (e) e.textContent = '';
      });
      const a = $('.cuenta__aviso', form);
      if (a){ a.hidden = true; a.textContent = ''; }
    }
    function validar(form){
      let primero = null;
      const datos = {};
      $$('input[data-regla]', form).forEach(inp => {
        if (inp.closest('[hidden]')) return;
        const msg = revisar(inp);
        marcar(inp, msg);
        datos[inp.name] = inp.value;
        if (msg && !primero) primero = inp;
      });
      if (primero){ primero.focus(); return null; }
      return datos;
    }

    async function conEspera(form, tarea){
      const btn = $('button[type="submit"]', form);
      const txt = btn.innerHTML;
      const aviso = $('.cuenta__aviso', form);
      const esCrear = form.id === 'form-crear';
      if (esCrear) {
        setEnviandoCrear(true);
      } else {
        btn.disabled = true;
        btn.innerHTML = `<span class="giro" aria-hidden="true"></span>${btn.dataset.cargando || 'Un momento…'}`;
      }
      aviso.hidden = true;
      try{
        return { ok:true, valor: await tarea() };
      }catch(err){
        aviso.textContent = (err && err.message) || 'Algo salió mal. Intenta de nuevo.';
        aviso.hidden = false;
        return { ok:false };
      }finally{
        if (esCrear) {
          setEnviandoCrear(false);
        } else {
          btn.disabled = false;
          btn.innerHTML = txt;
        }
      }
    }

    const legalOverlay = $('#cuenta-legal');
    const legalTitulo = $('#cuenta-legal-titulo');
    const legalAviso = $('#cuenta-legal-aviso');
    const legalCuerpo = $('#cuenta-legal-cuerpo');
    let ultimoTriggerLegal = null;
    let timerCerrarCuenta = null;

    const legalAbierto = () => Boolean(legalOverlay?.classList.contains('abierto'));

    function limpiarErrorTerminos() {
      const wrap = $('#c-terminos-wrap');
      const err = $('#c-terminos-err');
      const chk = $('#c-terminos');
      wrap?.classList.remove('chk-candy--err');
      if (err) err.textContent = '';
      chk?.removeAttribute('aria-invalid');
    }

    function abrirVisorLegal(tipo, triggerEl = null) {
      const doc = TEXTOS_LEGALES_BORRADOR[tipo] || TEXTOS_LEGALES_BORRADOR.terminos;
      if (!legalOverlay || !doc) return;
      ultimoTriggerLegal = triggerEl || document.activeElement;
      if (legalTitulo) legalTitulo.textContent = doc.titulo;
      if (legalAviso) legalAviso.textContent = doc.aviso;
      if (legalCuerpo) {
        legalCuerpo.innerHTML = doc.secciones.map(s => `
          <section class="cuenta-legal__sec">
            <h4>${escapar(s.titulo)}</h4>
            <p>${escapar(s.texto)}</p>
          </section>`).join('');
        legalCuerpo.scrollTop = 0;
      }
      legalOverlay.inert = false;
      legalOverlay.classList.add('abierto');
      legalOverlay.setAttribute('aria-hidden', 'false');
      $('#cuenta-legal-cerrar')?.focus({ preventScroll: true });
    }

    function cerrarVisorLegal(devolverFoco = true) {
      if (!legalOverlay || !legalAbierto()) return;
      legalOverlay.classList.remove('abierto');
      legalOverlay.setAttribute('aria-hidden', 'true');
      legalOverlay.inert = true;
      if (devolverFoco && ultimoTriggerLegal && typeof ultimoTriggerLegal.focus === 'function') {
        ultimoTriggerLegal.focus({ preventScroll: true });
      }
      ultimoTriggerLegal = null;
    }

    if (legalOverlay) legalOverlay.inert = true;

    function cerrarCuentaModal() {
      cerrarVisorLegal(false);
      if (!dlg.open || dlg.classList.contains('cuenta--cerrando')) return;
      if (quieto()) {
        dlg.close();
        return;
      }
      dlg.classList.add('cuenta--cerrando');
      if (timerCerrarCuenta) clearTimeout(timerCerrarCuenta);
      timerCerrarCuenta = setTimeout(() => {
        timerCerrarCuenta = null;
        dlg.classList.remove('cuenta--cerrando');
        if (dlg.open) dlg.close();
      }, 190);
    }

    function vistaCuenta(v, { animar = true } = {}){
      const cfg = VISTAS[v];
      cerrarVisorLegal(false);
      limpiarErrorTerminos();
      Object.entries(VISTAS).forEach(([k, c]) => { $(c.panel).hidden = k !== v; });
      const tabsEl = $('#cuenta-tabs');
      if (tabsEl) {
        tabsEl.hidden = !cfg.tabs;
        tabsEl.dataset.activa = v === 'crear' ? 'crear' : 'entrar';
      }
      $('#cuenta-nota').hidden = !cfg.tabs;
      $$('#cuenta-tabs [role="tab"]').forEach(b => {
        const on = b.dataset.vista === v;
        b.setAttribute('aria-selected', on);
        b.tabIndex = on ? 0 : -1;
      });
      $('#cuenta-t').hidden = false;
      $('#cuenta-sub').hidden = false;
      $('#cuenta-t').textContent =
        v === 'perfil'
          ? `Hola, ${primerNombre(usuario.nombre)}`
          : pendienteIrAPlus && (v === 'entrar' || v === 'crear')
          ? (v === 'crear' ? 'Crea tu cuenta para activar Candy Plus' : 'Inicia sesión para ver tu tarjeta')
          : pendienteIrAPago && (v === 'entrar' || v === 'crear')
          ? (v === 'crear' ? 'Crea tu cuenta para continuar' : 'Inicia sesión para finalizar tu compra')
          : cfg.t;

      $('#cuenta-sub').textContent =
        pendienteIrAPlus && (v === 'entrar' || v === 'crear')
          ? (v === 'crear'
              ? 'Regístrate en un minuto y te llevaremos directo a tu tarjeta digital Candy Plus.'
              : 'Entra con tu cuenta para consultar tu avance y tu tarjeta Candy Plus.')
          : pendienteIrAPago && (v === 'entrar' || v === 'crear')
          ? (v === 'crear'
              ? 'Regístrate en un minuto y enseguida te llevamos a concluir tu pedido.'
              : 'Tu carrito está guardado. Entra con tu cuenta o regístrate para completar tu compra.')
          : cfg.s;

      $$('form', dlg).forEach(limpiarErrores);
      if (v === 'recuperar'){
        $('#recuperar-pasos').hidden = false;
        const okEl = $('#recuperar-ok');
        okEl.hidden = true;
        okEl.classList.remove('rec-modal-ok--in');
      }
      if (v === 'perfil') pintarPerfil();

      const cuerpoCuenta = $('.cuenta__cuerpo', dlg);
      if (cuerpoCuenta) cuerpoCuenta.scrollTop = 0;

      if (animar && !quieto()) {
        const panelActivo = $(cfg.panel);
        if (panelActivo) {
          panelActivo.classList.remove('cuenta-vista-in');
          void panelActivo.offsetWidth;
          panelActivo.classList.add('cuenta-vista-in');
        }
      }

      if (dlg.open && matchMedia('(pointer:fine)').matches){
        const primero = $(`${cfg.panel} input, ${cfg.panel} button`);
        if (primero) primero.focus({ preventScroll: true });
      }
    }

    function cerrarMenuCuenta() {
      const dd = $('#cuenta-dropdown');
      if (dd) dd.hidden = true;
      $('#abrir-cuenta')?.setAttribute('aria-expanded', 'false');
    }

    function abrirCuenta(v = 'entrar', desdeCheckout = false){
      if (usuario) {
        const dd = $('#cuenta-dropdown');
        if (dd) {
          const abrir = dd.hidden;
          dd.hidden = !abrir;
          $('#abrir-cuenta')?.setAttribute('aria-expanded', String(abrir));
          const ddSaldo = $('#dd-saldo-txt');
          if (ddSaldo) ddSaldo.textContent = dinero(usuario.saldo_a_favor || 0);
          pintarBadgeFavoritosHeader();
          if (abrir) refrescarCuentaClienteEnVivo();
        } else {
          location.hash = '#/cuenta/inicio';
        }
        return;
      }
      if (!desdeCheckout) pendienteIrAPago = false;
      dlg.classList.remove('cuenta--cerrando');
      if (!dlg.open){ dlg.showModal(); document.body.style.overflow = 'hidden'; }
      vistaCuenta(v, { animar: false });
    }

    function redirigirATarjetaPlus() {
      if (redirigiendoPlusRef.current) return;
      redirigiendoPlusRef.current = true;
      setRedirigiendoPlus(true);
      if (timerFailsafeNavRef.current) clearTimeout(timerFailsafeNavRef.current);
      timerFailsafeNavRef.current = setTimeout(() => {
        redirigiendoPlusRef.current = false;
        setRedirigiendoPlus(false);
        timerFailsafeNavRef.current = null;
      }, 3500);
      const qs = new URLSearchParams(window.location.search);
      const destino = validarRutaInternaSegura(qs.get('next') || '/mi-cuenta?tab=plus', '/mi-cuenta?tab=plus');
      nextRouterRef.current.push(destino);
    }

    async function ejecutarCerrarSesion(silencioso = false) {
      const idSalida = usuario?.id_cliente || null;
      const nombreSalida = usuario?.nombre ? primerNombre(usuario.nombre) : '';
      cerrarMenuCuenta();
      await API.salir();
      usuario = null;
      setUsuarioPlusEstado(null);
      pendienteIrAPlus = false;
      try { localStorage.removeItem(LLAVE_SESION); } catch (_) {}
      detenerIntervaloMensajes();
      mensajesDiferidosPorPago = null;
      ultimoRefrescoMensajesTs = 0;
      limpiarEstadoReabastecimientoSesion(idSalida);
      limpiarColaToasts();
      recalcularEstadoFavoritos();
      actualizarCorazonesEnDOM();
      pintarIndicadorMensajes(0);
      notificarMensajesActualizados(0);
      pintarCuenta();
      if (dlg.open) dlg.close();
      if (!silencioso) {
        notificarTienda({
          titulo: nombreSalida ? `¡Hasta pronto, ${nombreSalida}!` : 'Sesión cerrada correctamente',
          tipo: 'neutro',
          icono: 'logout',
          duracion: 3200,
          persistirNavegacion: Boolean(esVistaCuenta)
        });
      }
      if (esVistaCuenta) {
        nextRouterRef.current.push('/');
      } else if (location.hash.startsWith('#/cuenta')) {
        location.hash = '#/';
      }
    }

    accionesCuentaRef.current = {
      agregarAlCarrito: (codigo, nombre, cant = 1) => {
        agregar(codigo, cant, false, 'mi_cuenta');
      },
      actualizarUsuario: cli => {
        if (!cli) return;
        usuario = mapearClienteSesion(cli);
        setUsuarioPlusEstado({ es_miembro_plus: usuario.es_miembro_plus });
        guardarJSON(LLAVE_SESION, usuario);
        pintarCuenta();
      },
      cerrarSesion: ejecutarCerrarSesion,
      verMiTarjetaPlus: () => {
        if (verificandoSesionRef.current || redirigiendoPlusRef.current) return;
        cerrarMenuCategorias();
        cerrarOrden();
        cerrarMenuCuenta();
        if (usuario) {
          redirigirATarjetaPlus();
          return;
        }
        pendienteIrAPlus = true;
        pendienteIrAPago = false;
        abrirCuenta('entrar', false);
      }
    };

    dlg.addEventListener('cancel', (e) => {
      if (legalAbierto()) {
        e.preventDefault();
        cerrarVisorLegal(true);
        return;
      }
      e.preventDefault();
      cerrarCuentaModal();
    }, { signal });

    dlg.addEventListener('close', () => {
      if (timerCerrarCuenta) {
        clearTimeout(timerCerrarCuenta);
        timerCerrarCuenta = null;
      }
      dlg.classList.remove('cuenta--cerrando');
      cerrarVisorLegal(false);
      limpiarErrorTerminos();
      pendienteIrAPago = false;
      pendienteIrAPlus = false;
      if (!carritoAbierto() && !dlgPago.open) document.body.style.overflow = '';
    }, { signal });

    function pintarPerfil(){
      $('#perfil-avatar').textContent = inicial(usuario.nombre);
      $('#perfil-nombre').textContent = usuario.nombre;
      $('#perfil-correo').textContent = usuario.correo;
      $('#perfil-tel').textContent    = usuario.tel ? telBonito(usuario.tel) : '—';
      if ($('#perfil-saldo')) $('#perfil-saldo').textContent = dinero(usuario.saldo_a_favor || 0);
      if ($('#perfil-nivel')) {
        const etiquetas = [];
        if (usuario.es_miembro_plus) etiquetas.push('⭐ Miembro Plus');
        etiquetas.push(usuario.tipo_cliente === 'mayorista' ? 'Cliente Mayorista' : 'Cliente Menudeo');
        $('#perfil-nivel').textContent = etiquetas.join(' · ');
      }
    }

    function pintarCuenta(){
      $('#cuenta-saludo').textContent = usuario ? `Hola, ${primerNombre(usuario.nombre)}` : 'Hola, inicia sesión';
      $('#cuenta-ico').toggleAttribute('hidden', !!usuario);
      $('#cuenta-avatar').hidden = !usuario;
      if (usuario) $('#cuenta-avatar').textContent = inicial(usuario.nombre);
      $('#abrir-cuenta').setAttribute('aria-label',
        usuario ? `Mi cuenta (${usuario.nombre})` : 'Iniciar sesión o crear cuenta');

      const ddSaldo = $('#dd-saldo-txt');
      if (ddSaldo) ddSaldo.textContent = dinero(usuario?.saldo_a_favor || 0);
      const perfilSaldo = $('#perfil-saldo');
      if (perfilSaldo) perfilSaldo.textContent = dinero(usuario?.saldo_a_favor || 0);
      pintarBadgeFavoritosHeader();

      const badgeSaldo = usuario && Number(usuario.saldo_a_favor || 0) > 0
        ? ` · Saldo a favor: <b>${dinero(usuario.saldo_a_favor)}</b>`
        : '';

      const svgUsuarioCarrito = `<svg class="carrito__cuenta-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="7" r="4" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      const svgEstrellaPlus = `<svg class="carrito__plus-ico" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      const badgePlus = usuario?.es_miembro_plus
        ? ` <span class="carrito__plus-pill">${svgEstrellaPlus}Plus</span>`
        : '';

      $('#carrito-cuenta').innerHTML = usuario
        ? `${svgUsuarioCarrito}<span class="carrito__cuenta-txt">Pedido a nombre de <b>${escapar(usuario.nombre)}</b>${badgePlus}${badgeSaldo}</span>`
        : `${svgUsuarioCarrito}<span class="carrito__cuenta-txt">Para finalizar tu compra te pediremos <button type="button" class="link" data-abrir-cuenta>iniciar sesión o crear una cuenta</button>.</span>`;
    }

    function entrar(u, saludo){
      usuario = mapearClienteSesion(u);
      setUsuarioPlusEstado({ es_miembro_plus: usuario.es_miembro_plus });
      guardarJSON(LLAVE_SESION, usuario);
      recalcularEstadoFavoritos();
      actualizarCorazonesEnDOM();
      pintarCuenta();
      sincronizarListasDesdeServidor();

      const continuarPago = pendienteIrAPago;
      const continuarPlus = pendienteIrAPlus;
      pendienteIrAPago = false;
      pendienteIrAPlus = false;
      dlg.close();

      notificarTienda({
        titulo: saludo,
        tipo: 'marca',
        icono: 'cuenta',
        prioridad: 'bienvenida',
        duracion: 3400,
        persistirNavegacion: Boolean(continuarPlus)
      });

      if (continuarPlus) {
        redirigirATarjetaPlus();
        return;
      }

      if (continuarPago && totales().piezas > 0) {
        setTimeout(() => abrirPago(), 120);
      }
    }

    $('#abrir-cuenta').addEventListener('click', () => {
      pendienteIrAPlus = false;
      abrirCuenta('entrar', false);
    }, { signal });

    $('#abrir-tus-productos')?.addEventListener('click', () => {
      cerrarMenuCuenta();
      if (!usuario) {
        pendienteIrAPlus = false;
        avisar('Inicia sesión para ver tus favoritos y compras anteriores', '💜');
        abrirCuenta('entrar', false);
        return;
      }
      if (esVistaExterna) {
        if (esVistaCuenta) {
          setSeccionCuenta('favoritos');
          window.history.replaceState({}, '', '/mi-cuenta?tab=favoritos');
          return;
        }
        nextRouterRef.current.push('/mi-cuenta?tab=favoritos');
        return;
      }
      location.hash = '#/cuenta/favoritos';
    }, { signal });

    $('#cuenta-dropdown')?.addEventListener('click', e => {
      const btnSec = e.target.closest('[data-cuenta-sec]');
      if (btnSec) {
        cerrarMenuCuenta();
        const secNorm = normalizarSeccionCuenta(btnSec.dataset.cuentaSec);
        if (esVistaCuenta) {
          setSeccionCuenta(secNorm);
          window.history.replaceState({}, '', `/mi-cuenta?tab=${encodeURIComponent(secNorm)}`);
          return;
        }
        if (esVistaCandyPlus) {
          nextRouterRef.current.push(`/mi-cuenta?tab=${encodeURIComponent(secNorm)}`);
          return;
        }
        location.hash = `#/cuenta/${secNorm}`;
        return;
      }
      if (e.target.closest('#dd-salir')) {
        ejecutarCerrarSesion(false);
        return;
      }
      if (e.target.closest('a')) {
        cerrarMenuCuenta();
      }
    }, { signal });

    dlg.addEventListener('click', e => {
      const abrirLegal = e.target.closest('[data-abrir-legal]');
      if (abrirLegal) {
        e.preventDefault();
        e.stopPropagation();
        abrirVisorLegal(abrirLegal.dataset.abrirLegal, abrirLegal);
        return;
      }
      if (e.target.closest('[data-cerrar-legal]') || e.target.classList?.contains('cuenta-legal__velo')) {
        e.preventDefault();
        e.stopPropagation();
        cerrarVisorLegal(true);
        return;
      }
      if (e.target === dlg) {
        if (legalAbierto()) {
          cerrarVisorLegal(true);
          return;
        }
        cerrarCuentaModal();
        return;
      }
      if (e.target.closest('[data-cerrar-cuenta]')) {
        cerrarCuentaModal();
        return;
      }
      const ver = e.target.closest('.ver-clave');
      if (ver){
        const inp = ver.previousElementSibling;
        const mostrar = inp.type === 'password';
        inp.type = mostrar ? 'text' : 'password';
        ver.classList.toggle('ver-clave--visible', mostrar);
        ver.setAttribute('aria-pressed', String(mostrar));
        ver.setAttribute('aria-label', mostrar ? 'Ocultar contraseña' : 'Ver contraseña');
        return;
      }
      const v = e.target.closest('[data-vista]');
      if (v) vistaCuenta(v.dataset.vista);
    }, { signal });

    $('#cuenta-tabs').addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const v = $('#tab-entrar').getAttribute('aria-selected') === 'true' ? 'crear' : 'entrar';
      vistaCuenta(v);
      $(`#cuenta-tabs [data-vista="${v}"]`).focus();
    }, { signal });

    dlg.addEventListener('input', e => {
      const inp = e.target;
      if (inp.dataset.regla && inp.getAttribute('aria-invalid') === 'true' && !revisar(inp)) marcar(inp, '');
    }, { signal });
    dlg.addEventListener('focusout', e => {
      const inp = e.target;
      if (inp.dataset && inp.dataset.regla && inp.value) marcar(inp, revisar(inp));
    }, { signal });

    $('#form-entrar').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.currentTarget;
      const d = validar(f); if (!d) return;
      const r = await conEspera(f, () => API.iniciar({ correo: d.correo.trim(), clave: d.clave }));
      if (r.ok){
        f.reset();
        entrar(r.valor, `¡Bienvenido de vuelta, ${primerNombre(r.valor.nombre)}!`);
      }
    }, { signal });

    $('#form-crear').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.currentTarget;
      const d = validar(f);
      const chkTerminos = $('#c-terminos');
      const aceptoTerminos = Boolean(chkTerminos?.checked);
      if (!aceptoTerminos) {
        $('#c-terminos-wrap')?.classList.add('chk-candy--err');
        chkTerminos?.setAttribute('aria-invalid', 'true');
        const errTerminos = $('#c-terminos-err');
        if (errTerminos) {
          errTerminos.textContent = 'Debes aceptar los Términos y Condiciones y el Aviso de Privacidad para crear tu cuenta.';
        }
        if (d) chkTerminos?.focus();
        return;
      }
      limpiarErrorTerminos();
      if (!d) return;
      // TODO: al aprobar los textos legales finales, enviar aquí terminos_aceptados_at y terminos_version
      const r = await conEspera(f, () => API.registrar({
        nombre: d.nombre.trim(),
        correo: d.correo.trim(),
        tel:    soloDigitos(d.tel),
        clave:  d.clave,
        promos: $('#c-promos').checked
      }));
      if (r.ok){
        f.reset();
        setAceptoTerminosCrear(false);
        if (r.valor?.requiere_confirmacion) {
          pendienteIrAPlus = false;
          pendienteIrAPago = false;
          dlg.close();
          notificarTienda({
            titulo: 'Revisa tu correo para confirmar tu cuenta',
            mensaje: 'Te enviamos un enlace de verificación. Al confirmarlo podrás iniciar sesión y consultar tu tarjeta Candy Plus.',
            tipo: 'marca',
            icono: 'cuenta'
          });
          return;
        }
        entrar(
          r.valor,
          `¡Bienvenido a Dulcerías Candy, ${primerNombre(r.valor.nombre)}!`
        );
      }
    }, { signal });

    // Envío del enlace de recuperación en `<dialog id="cuenta">`:
    // Por qué: oculta el encabezado previo (`#cuenta-t` / `#cuenta-sub`) al mostrar `#recuperar-ok`
    // para evitar repetir instrucciones y dispara una entrada animada limpia sin alterar el flujo de Auth.
    $('#form-recuperar').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.currentTarget;
      const d = validar(f); if (!d) return;
      const r = await conEspera(f, () => API.recuperar(d.correo.trim()));
      if (r.ok){
        $('#recuperar-correo').textContent = d.correo.trim();
        $('#cuenta-t').hidden = true;
        $('#cuenta-sub').hidden = true;
        $('#recuperar-pasos').hidden = true;
        const okEl = $('#recuperar-ok');
        okEl.hidden = false;
        if (!quieto()) {
          okEl.classList.remove('rec-modal-ok--in');
          void okEl.offsetWidth;
          okEl.classList.add('rec-modal-ok--in');
        }
        f.reset();
      }
    }, { signal });

    $('#perfil-pedido').addEventListener('click', () => { dlg.close(); abrirCarrito(); }, { signal });
    $('#cerrar-sesion').addEventListener('click', () => ejecutarCerrarSesion(false), { signal });

    // Hidratación inicial de sesión del comprador al cargar la tienda:
    // Por qué: valida que el JWT de Supabase Auth siga vigente y reconcilia `tbl_clientes`
    // mediante `GET /api/clientes/perfil`; si la cuenta fue desactivada o expiró la sesión,
    // limpia caché local y redirige desde `/mi-cuenta` al modal de acceso.
    (async () => {
      cargarConfigPlus();
      try {
        const { data: sessData } = await supabase.auth.getSession();
        if (signal.aborted) return;

        const token = sessData?.session?.access_token;
        if (!token) {
          if (usuario) {
            usuario = null;
            try { localStorage.removeItem(LLAVE_SESION); } catch (_) {}
            recalcularEstadoFavoritos();
            actualizarCorazonesEnDOM();
            pintarCuenta();
            if (esVistaCuenta) {
              nextRouterRef.current.push('/?cuenta=entrar');
            } else if (location.hash.startsWith('#/cuenta')) {
              location.hash = '#/';
            }
          } else if (esVistaCuenta) {
            nextRouterRef.current.push('/?cuenta=entrar');
          }
          verificandoSesionRef.current = false;
          setUsuarioPlusEstado(null);
          setVerificandoSesionPlus(false);
          const qs = new URLSearchParams(window.location.search);
          const vista = qs.get('cuenta');
          if (!esVistaCuenta && (vista === 'entrar' || vista === 'crear')) {
            window.history.replaceState({}, '', window.location.pathname + window.location.hash);
            setTimeout(() => abrirCuenta(vista, false), 120);
          }
          return;
        }

        // Sesión local confirmada: alinear el botón "Ver mi tarjeta" de inmediato con el encabezado
        if (usuario) {
          verificandoSesionRef.current = false;
          setUsuarioPlusEstado({ es_miembro_plus: usuario.es_miembro_plus });
          setVerificandoSesionPlus(false);
        }

        const res = await fetch('/api/clientes/perfil', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store'
        });
        const payload = await res.json().catch(() => ({}));
        if (signal.aborted) return;

        if (!res.ok || !payload.cliente) {
          if (res.status === 401 || res.status === 403) {
            await supabase.auth.signOut();
            usuario = null;
            try { localStorage.removeItem(LLAVE_SESION); } catch (_) {}
            recalcularEstadoFavoritos();
            actualizarCorazonesEnDOM();
            pintarCuenta();
            if (esVistaCuenta) {
              nextRouterRef.current.push('/?cuenta=entrar');
            } else if (location.hash.startsWith('#/cuenta')) {
              location.hash = '#/';
            }
          }
          return;
        }

        usuario = mapearClienteSesion(payload.cliente);
        setUsuarioPlusEstado({ es_miembro_plus: usuario.es_miembro_plus });
        guardarJSON(LLAVE_SESION, usuario);
        if (Array.isArray(payload.listas)) {
          guardarListasCliente(usuario.id_cliente, payload.listas);
        }
        if (Array.isArray(payload.mensajesDB)) {
          const noLeidos = payload.mensajesDB.filter(m => !m.leido).length;
          pintarIndicadorMensajes(noLeidos);
          notificarMensajesActualizados(noLeidos, payload.mensajesDB);
          procesarAvisosReabastecimientoDB(payload.mensajesDB);
        }
        ultimoRefrescoMensajesTs = Date.now();
        programarIntervaloMensajes();
        recalcularEstadoFavoritos();
        actualizarCorazonesEnDOM();
        pintarCuenta();
      } catch (_) {} finally {
        if (!signal.aborted) {
          verificandoSesionRef.current = false;
          setUsuarioPlusEstado(usuario ? { es_miembro_plus: usuario.es_miembro_plus } : null);
          setVerificandoSesionPlus(false);
        }
      }
    })();

    /* ─────────── FINALIZAR COMPRA (tbl_pedidos y tbl_detalle_pedidos) ─────────── */
    const SUCURSALES = [
      { zona:'Central de Abasto', lista:['Corporativo Candy'] },
      { zona:'Centro Histórico',  lista:['12 Poniente 114, Junior','12 Poniente 119','8 Poniente 318',
                                         '10 Poniente 109','2 Norte y 8 Oriente','14 Poniente 310-B'] },
      { zona:'Sur de Puebla',     lista:['11 Sur 9515, Club de Golf'] }
    ];

    const DATOS_SPEI = {
      banco:        'Banco por definir',
      clabe:        '000 000 00000000000 0',
      beneficiario: 'Dulcerías Candy'
    };

    /**
     * Identifica la red de tarjeta (`amex`, `visa`, `mc`) a partir del BIN inicial.
     *
     * @param {string} num - Número de tarjeta con o sin espacios.
     * @returns {'amex'|'visa'|'mc'|''} Código interno de marca.
     */
    function marcaTarjeta(num){
      const n = soloDigitos(num);
      if (/^3[47]/.test(n))           return 'amex';
      if (/^4/.test(n))               return 'visa';
      if (/^(5[1-5]|2[2-7])/.test(n)) return 'mc';
      return '';
    }
    const NOMBRE_MARCA = { visa:'Visa', mc:'Mastercard', amex:'American Express' };

    /**
     * Valida la integridad del número de tarjeta mediante el algoritmo de Luhn (módulo 10).
     *
     * @param {string} n - Cadena solo dígitos de la tarjeta.
     * @returns {boolean} `true` si el dígito verificador es válido.
     */
    function luhn(n){
      let suma = 0, doble = false;
      for (let i = n.length - 1; i >= 0; i--){
        let d = +n[i];
        if (doble){ d *= 2; if (d > 9) d -= 9; }
        suma += d; doble = !doble;
      }
      return suma % 10 === 0;
    }

    Object.assign(REGLAS, {
      cel:     v => /^\d{10}$/.test(soloDigitos(v)) || 'Escribe los 10 dígitos de tu celular.',
      calle:   v => v.trim().length >= 4            || 'Escribe la calle y el número.',
      colonia: v => v.trim().length >= 3            || 'Escribe la colonia.',
      cp: v => {
        const n = soloDigitos(v);
        if (n.length !== 5) return 'El código postal tiene 5 dígitos.';
        if (!/^72\d{3}$/.test(n)) return 'Por ahora solo enviamos dentro de Puebla. Puedes recoger en sucursal.';
        return true;
      },
      tarjeta: v => {
        const n = soloDigitos(v), m = marcaTarjeta(n);
        if (!m) return 'Aceptamos Visa, Mastercard y American Express.';
        if (n.length !== (m === 'amex' ? 15 : 16) || !luhn(n)) return 'Revisa el número de tu tarjeta.';
        return true;
      },
      titular: v => v.trim().length >= 3 || 'Escribe el nombre tal como aparece en la tarjeta.',
      venc: v => {
        const m = /^(\d{2})\/(\d{2})$/.exec(v.trim());
        if (!m || +m[1] < 1 || +m[1] > 12) return 'Usa el formato MM/AA.';
        const fin = new Date(2000 + +m[2], +m[1], 1);
        if (fin <= new Date()) return 'Esta tarjeta ya venció.';
        return true;
      },
      cvv: v => {
        const largo = marcaTarjeta($('#t-num').value) === 'amex' ? 4 : 3;
        return new RegExp(`^\\d{${largo}}$`).test(v) || `El CVV tiene ${largo} dígitos.`;
      }
    });

    /**
     * Envía el pedido al servidor mediante `POST /api/checkout` (validación estricta de stock real,
     * recálculo íntegro de precios, Candy Plus y `saldo_a_favor`). Si el servidor devuelve `409 Conflict`
     * por productos agotados o con stock insuficiente, actualiza existencias locales y refresca el
     * resumen del checkout sin perder los datos de entrega que el cliente ya llenó.
     *
     * @param {{ cliente: Object, metodo: string, resumen: Object, tarjeta?: Object }} params
     * @returns {Promise<{ folio: string, codigo_qr: string, turno_surtido: string, metodoFinal: string, marca: string|null, ultimos: string|null, subioAPlus: boolean }>}
     */
    async function enviarPedido({ cliente, metodo, resumen, tarjeta }) {
      if (!usuario) {
        throw new Error('Debes iniciar sesión o crear tu cuenta para confirmar el pedido.');
      }

      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) {
        throw new Error('Tu sesión expiró. Inicia sesión nuevamente para confirmar tu compra.');
      }

      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          cliente,
          metodo,
          usar_saldo: Boolean(resumen.usarSaldo),
          cupon_codigo: resumen.cuponCodigo || null,
          tarjeta,
          lineas: resumen.lineas.map(l => ({
            id: String(l.p.id),
            id_db: l.p.id_db || null,
            codigo_barras: String(l.p.id),
            nombre: l.p.nombre,
            unidad: l.p.unidad || 'Pieza',
            cant: l.cant,
            precio: l.p.precio
          }))
        })
      });

      const payload = await res.json().catch(() => ({}));

      if (res.status === 409) {
        // Sincroniza de inmediato las existencias devueltas por el servidor en `PRODUCTOS`
        const ajustes = [
          ...(Array.isArray(payload.agotados) ? payload.agotados : []),
          ...(Array.isArray(payload.insuficientes) ? payload.insuficientes : [])
        ];
        const clavesAfectadas = new Set();
        for (const item of ajustes) {
          const prod = PRODUCTOS.find(
            x =>
              String(x.id) === String(item.id) ||
              String(x.id) === String(item.codigo_barras) ||
              (item.id_producto && Number(x.id_db) === Number(item.id_producto))
          );
          if (prod) {
            prod.stock = Math.max(0, Number(item.stock_disponible ?? 0));
            clavesAfectadas.add(String(prod.id));
          }
        }
        actualizarTarjetasVisiblesStock(clavesAfectadas);
        pintarCarrito();
        pintarResumen();
        if ($('#pago-resumen')) $('#pago-resumen').open = true;
        notificarAlertaStockUnica(
          payload.error || 'Algunos productos cambiaron de disponibilidad. Revísalos en el resumen.'
        );
        const err409 = new Error(
          payload.error || 'Algunos productos de tu pedido ya no tienen suficiente stock.'
        );
        err409.codigo = 'STOCK_CONFLICTO';
        throw err409;
      }

      if (!res.ok) {
        throw new Error(payload?.error || 'No pudimos registrar tu pedido. Intenta de nuevo.');
      }

      if (usuario.id_cliente) {
        const nuevoSaldo =
          typeof payload.nuevoSaldo === 'number'
            ? payload.nuevoSaldo
            : Number(usuario.saldo_a_favor || 0);
        usuario = {
          ...usuario,
          tel: cliente.tel,
          saldo_a_favor: nuevoSaldo,
          es_miembro_plus: usuario.es_miembro_plus || Boolean(payload.subioAPlus)
        };
        guardarJSON(LLAVE_SESION, usuario);
        pintarCuenta();
        publicarPingCuentaCliente(usuario.id_cliente, 'saldo');
      }

      return {
        folio: payload.folio,
        codigo_qr: payload.codigo_qr,
        turno_surtido: payload.turno_surtido,
        metodoFinal: payload.metodoFinal || metodo,
        marca: payload.marca || null,
        ultimos: payload.ultimos || null,
        subioAPlus: Boolean(payload.subioAPlus)
      };
    }

    const dlgPago = $('#pago');
    let entregaActual = null;
    let cuponAplicado = null;

    const tipoEntrega = () => ($('input[name="entrega"]:checked', dlgPago) || {}).value || 'domicilio';
    const metodoPago  = () => ($('input[name="metodo"]:checked',  dlgPago) || {}).value || 'tarjeta';

    /**
     * Limpia el cupón promocional aplicado en el modal de checkout y actualiza la UI.
     */
    function limpiarCuponCheckout() {
      cuponAplicado = null;
      if ($('#p-cupon-input')) {
        $('#p-cupon-input').value = '';
        $('#p-cupon-input').disabled = false;
      }
      if ($('#p-cupon-aplicar')) $('#p-cupon-aplicar').hidden = false;
      if ($('#p-cupon-quitar')) $('#p-cupon-quitar').hidden = true;
      if ($('#p-cupon-msg')) {
        $('#p-cupon-msg').hidden = true;
        $('#p-cupon-msg').textContent = '';
      }
    }

    /**
     * Valida el código promocional escrito por el cliente contra `POST /api/marketing/publico`
     * aplicando vigencia automática hasta las 23:59:59 hrs Puebla y mínimo de compra.
     */
    async function aplicarCuponCheckout() {
      const inp = $('#p-cupon-input');
      const msgEl = $('#p-cupon-msg');
      const btnAplicar = $('#p-cupon-aplicar');
      const codigo = String(inp?.value || '').trim().toUpperCase();
      if (!codigo) {
        if (msgEl) {
          msgEl.hidden = false;
          msgEl.style.color = '#B91C1C';
          msgEl.textContent = 'Escribe un código de cupón para validarlo.';
        }
        return;
      }

      const prevCupon = cuponAplicado;
      cuponAplicado = null;
      const baseEval = cuentas();
      if (btnAplicar) btnAplicar.disabled = true;

      try {
        const res = await fetch('/api/marketing/publico', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            codigo,
            subtotal_productos: baseEval.baseTrasPlus,
            costo_envio: baseEval.envioBase,
            es_miembro_plus: baseEval.esPlus,
            tipo_entrega: tipoEntrega(),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.valido || !data.cupon) {
          cuponAplicado = prevCupon;
          if (msgEl) {
            msgEl.hidden = false;
            msgEl.style.color = '#B91C1C';
            msgEl.textContent = data.error || 'Cupón no válido o expirado.';
          }
          pintarResumen();
          return;
        }

        cuponAplicado = data.cupon;
        if (inp) {
          inp.value = cuponAplicado.codigo;
          inp.disabled = true;
        }
        if ($('#p-cupon-aplicar')) $('#p-cupon-aplicar').hidden = true;
        if ($('#p-cupon-quitar')) $('#p-cupon-quitar').hidden = false;
        if (msgEl) {
          msgEl.hidden = false;
          msgEl.style.color = '#047857';
          msgEl.textContent = cuponAplicado.envio_gratis
            ? `Cupón ${cuponAplicado.codigo} aplicado: envío a domicilio gratis.`
            : `Cupón ${cuponAplicado.codigo} aplicado (${cuponAplicado.titulo}).`;
        }
        pintarResumen();
        pintarMetodo({ animar: false });
      } catch {
        cuponAplicado = prevCupon;
        if (msgEl) {
          msgEl.hidden = false;
          msgEl.style.color = '#B91C1C';
          msgEl.textContent = 'No pudimos validar tu cupón. Intenta de nuevo.';
        }
      } finally {
        if (btnAplicar) btnAplicar.disabled = false;
      }
    }

    $('#p-cupon-aplicar')?.addEventListener('click', () => aplicarCuponCheckout(), { signal });
    $('#p-cupon-quitar')?.addEventListener('click', () => {
      limpiarCuponCheckout();
      pintarResumen();
      pintarMetodo({ animar: false });
    }, { signal });
    $('#p-cupon-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        aplicarCuponCheckout();
      }
    }, { signal });

    /**
     * Calcula el desglose financiero final del checkout integrando:
     * subtotal del carrito, descuento -5% por volumen, descuento porcentual Candy Plus,
     * cupón promocional vigente (`23:59:59 hrs`), envío gratis y Saldo a Favor disponible (`RN_03_03`).
     *
     * @returns {Object} Resumen consolidado con `aPagar`, `envio`, `descuentoPlus`, `descuentoCupon` y `saldoAplicado`.
     */
    function cuentas(){
      const t = totales();
      const esPlus = Boolean(usuario?.es_miembro_plus);
      const pctPlus = esPlus ? Number(configPlus.plus_descuento_pct || 0) : 0;
      const descuentoPlus = pctPlus > 0 ? Number((t.total * (pctPlus / 100)).toFixed(2)) : 0;
      const baseTrasPlus = Number(Math.max(0, t.total - descuentoPlus).toFixed(2));

      const esDomicilio = tipoEntrega() === 'domicilio';
      const aplicaEnvioGratisPlus =
        esDomicilio &&
        esPlus &&
        Boolean(configPlus.plus_envio_gratis) &&
        baseTrasPlus >= Number(configPlus.plus_envio_gratis_minimo || 0);

      const envioBase = !esDomicilio || aplicaEnvioGratisPlus ? 0 : CONFIG.costoEnvio;

      // Recalcular dinámicamente el cupón aplicado si cumple mínimo vigente
      let descuentoCupon = 0;
      let envioGratisCupon = false;
      let cuponCodigo = null;

      if (cuponAplicado && baseTrasPlus >= Number(cuponAplicado.monto_minimo || 0)) {
        cuponCodigo = cuponAplicado.codigo;
        if (cuponAplicado.tipo_descuento === 'porcentaje') {
          descuentoCupon = Number((baseTrasPlus * (Number(cuponAplicado.valor_descuento || 0) / 100)).toFixed(2));
          if (cuponAplicado.descuento_maximo != null && Number(cuponAplicado.descuento_maximo) > 0) {
            descuentoCupon = Math.min(descuentoCupon, Number(cuponAplicado.descuento_maximo));
          }
          descuentoCupon = Math.min(descuentoCupon, baseTrasPlus);
        } else if (cuponAplicado.tipo_descuento === 'monto_fijo') {
          descuentoCupon = Math.min(baseTrasPlus, Number(cuponAplicado.valor_descuento || 0));
          descuentoCupon = Number(descuentoCupon.toFixed(2));
        } else if (cuponAplicado.tipo_descuento === 'envio_gratis' && esDomicilio && envioBase > 0) {
          envioGratisCupon = true;
        }
      }

      const envio = envioGratisCupon ? 0 : envioBase;
      const baseTrasCupon = Number(Math.max(0, baseTrasPlus - descuentoCupon).toFixed(2));
      const totalAntesSaldo = Number((baseTrasCupon + envio).toFixed(2));

      const saldoDisponible = Math.max(0, Number(usuario?.saldo_a_favor || 0));
      const usarSaldo = Boolean($('#p-usar-saldo')?.checked) && saldoDisponible > 0;
      const saldoAplicado = usarSaldo ? Number(Math.min(saldoDisponible, totalAntesSaldo).toFixed(2)) : 0;
      const aPagar = Number(Math.max(0, totalAntesSaldo - saldoAplicado).toFixed(2));

      return {
        ...t,
        esPlus,
        pctPlus,
        descuentoPlus,
        baseTrasPlus,
        aplicaEnvioGratisPlus,
        envioBase,
        cuponCodigo,
        descuentoCupon,
        envioGratisCupon,
        envio,
        totalAntesSaldo,
        saldoDisponible,
        usarSaldo,
        saldoAplicado,
        aPagar
      };
    }

    function pintarResumen(){
      const c = cuentas();
      const evalStock = evaluarProblemasStockCarrito();

      const alertaResumen = $('#pr-alerta-stock');
      if (alertaResumen) {
        if (evalStock.hayProblemas) {
          alertaResumen.innerHTML = `${svgAlertaStock}<span>${escapar(redactarResumenStock(evalStock))}</span>`;
          alertaResumen.hidden = false;
        } else {
          alertaResumen.hidden = true;
          alertaResumen.innerHTML = '';
        }
      }

      $('#pr-lista').innerHTML = c.lineas.map(({p, cant, bruto, aplica, neto}) => {
        const prob = evalStock.porId.get(String(p.id)) || null;
        const esAg = prob?.tipo === 'agotado';
        const esIns = prob?.tipo === 'insuficiente';
        const claseAlerta = esAg ? ' pr__item--agotado' : esIns ? ' pr__item--insuf' : '';
        const bloqueAccion = esAg
          ? `<div class="pr__stock-box">
               <span class="item__stock-pill item__stock-pill--agotado">Agotado</span>
               <div class="pr__stock-acts">
                 <button type="button" class="item__act-btn item__act-btn--sust" data-sustituir-carrito="${p.id}">Sustituir</button>
                 <button type="button" class="item__act-btn item__act-btn--quitar" data-borrar="${p.id}">Quitar</button>
               </div>
             </div>`
          : esIns
          ? `<div class="pr__stock-box">
               <span class="item__stock-pill item__stock-pill--insuf">Solo quedan ${prob.stock}</span>
               <div class="pr__stock-acts">
                 <button type="button" class="item__act-btn item__act-btn--ajustar" data-ajustar-stock="${p.id}" data-stock-max="${prob.stock}">Ajustar a ${prob.stock}</button>
                 <button type="button" class="item__act-btn item__act-btn--quitar" data-borrar="${p.id}">Quitar</button>
               </div>
             </div>`
          : '';

        return `
        <li class="pr__item${claseAlerta}">
          <span class="pr__foto"><img src="${escapar(imgDe(p))}" alt="" loading="lazy" onerror="this.src='/img/ICONO.png'"><b>${cant}</b></span>
          <span class="pr__n">${escapar(p.nombre)}<small>${escapar(p.unidad)}</small>${bloqueAccion}</span>
          <span class="pr__p">${dinero(aplica ? neto : bruto)}</span>
        </li>`;
      }).join('');
      $('#pr-n').textContent         = `(${c.piezas} ${c.piezas === 1 ? 'pieza' : 'piezas'})`;
      $('#pr-sub').textContent       = dinero(c.subtotal);
      $('#pr-off').textContent       = '−' + dinero(c.descuento);
      $('#pr-fila-off').hidden       = !c.hayDescuento;

      if ($('#pr-fila-plus')) {
        $('#pr-fila-plus').hidden = !(c.descuentoPlus > 0);
        $('#pr-plus-lbl').textContent = `Descuento Miembro Plus (${c.pctPlus}%)`;
        $('#pr-plus').textContent = '−' + dinero(c.descuentoPlus);
      }

      if ($('#pr-fila-cupon')) {
        $('#pr-fila-cupon').hidden = !(c.descuentoCupon > 0);
        $('#pr-cupon-lbl').textContent = c.cuponCodigo ? `Cupón ${c.cuponCodigo}` : 'Cupón';
        $('#pr-cupon').textContent = '−' + dinero(c.descuentoCupon);
      }

      if ($('#pr-fila-saldo')) {
        $('#pr-fila-saldo').hidden = !(c.saldoAplicado > 0);
        $('#pr-saldo').textContent = '−' + dinero(c.saldoAplicado);
      }

      $('#pr-envio').textContent = c.envio
        ? dinero(c.envio)
        : (c.envioGratisCupon ? `Gratis (${c.cuponCodigo})` : (c.aplicaEnvioGratisPlus ? 'Gratis (Plus)' : 'Gratis'));
      $('#pr-envio').classList.toggle('gratis', !c.envio);
      $('#pr-total').textContent     = dinero(c.aPagar);
      $('#pr-total-sum').textContent = dinero(c.aPagar);

      if (c.esPlus && configPlus.plus_envio_gratis) {
        $('#op-envio-txt').textContent =
          `Gratis Miembro Plus desde ${dinero(configPlus.plus_envio_gratis_minimo)} · si no, ${dinero(CONFIG.costoEnvio)}`;
      } else {
        $('#op-envio-txt').textContent = `${dinero(CONFIG.costoEnvio)} · ciudad de Puebla`;
      }

      pintarBloqueSaldo(c);
      if ($('#pago-btn')) {
        $('#pago-btn').disabled = c.piezas === 0;
      }
      pintarBotonPago();
    }

    function pintarBloqueSaldo(c) {
      const bloque = $('#bloque-saldo-favor');
      if (!bloque) return;
      bloque.hidden = !(c.saldoDisponible > 0);
      if (c.saldoDisponible > 0) {
        $('#p-saldo-disp').textContent = dinero(c.saldoDisponible);
        $('#p-saldo-nota').textContent = c.usarSaldo
          ? `Se descontarán ${dinero(c.saldoAplicado)} de tu pedido.`
          : 'Activa esta casilla para aplicarlo a tu compra actual.';
      }
    }

    function pintarBotonPago(){
      const btn = $('#pago-btn');
      if (!btn || btn.disabled) return;
      const c = cuentas();
      let texto = '';
      if (c.aPagar <= 0 && c.saldoAplicado > 0) {
        texto = 'Confirmar pedido con Saldo a Favor';
      } else {
        texto = metodoPago() === 'tarjeta'
          ? `Pagar ${dinero(c.aPagar)}`
          : 'Confirmar pedido';
      }
      const lbl = $('#pago-btn-txt', btn);
      if (lbl) lbl.textContent = texto;
      else btn.textContent = texto;
    }

    function animarBloquePago(el, clase = 'pago-anim-in') {
      if (!el || quieto()) return;
      el.classList.remove(clase);
      void el.offsetWidth;
      el.classList.add(clase);
    }

    const sucDdWrap = $('#suc-dd-wrap');
    const sucDdBtn  = $('#suc-dd-btn');
    const sucDdMenu = $('#suc-dd-menu');
    const sucDdLbl  = $('#suc-dd-lbl');
    const sucDdAbierto = () => Boolean(sucDdWrap?.classList.contains('abierto'));

    function sincronizarSelectorSucursal() {
      const sel = $('#p-suc');
      if (!sel) return;
      const val = sel.value || SUCURSALES[0]?.lista?.[0] || '';
      if (val && sel.value !== val) sel.value = val;
      if (sucDdLbl) sucDdLbl.textContent = val || 'Selecciona una sucursal';
      if (sucDdMenu) {
        $$('[role="option"]', sucDdMenu).forEach(opt => {
          opt.setAttribute('aria-selected', String(opt.dataset.suc === val));
        });
      }
    }

    function cerrarSucDd(devolverFoco = false) {
      if (!sucDdWrap) return;
      sucDdWrap.classList.remove('abierto', 'suc-dd--arriba');
      sucDdBtn?.setAttribute('aria-expanded', 'false');
      if (devolverFoco) sucDdBtn?.focus({ preventScroll: true });
    }

    function abrirSucDd(enfocarActual = false) {
      if (!sucDdWrap || !sucDdBtn || !sucDdMenu) return;
      const cuerpo = $('.pago__cuerpo', dlgPago);
      const btnRect = sucDdBtn.getBoundingClientRect();
      const contRect = cuerpo ? cuerpo.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
      const espacioAbajo = Math.min(contRect.bottom, window.innerHeight) - btnRect.bottom;
      const espacioArriba = btnRect.top - Math.max(contRect.top, 0);
      sucDdWrap.classList.toggle('suc-dd--arriba', espacioAbajo < 250 && espacioArriba > espacioAbajo);
      sucDdWrap.classList.add('abierto');
      sucDdBtn.setAttribute('aria-expanded', 'true');
      if (enfocarActual) {
        const sel = sucDdMenu.querySelector('[aria-selected="true"]') || sucDdMenu.querySelector('[role="option"]');
        sel?.focus({ preventScroll: true });
      }
    }

    function seleccionarSucursalCustom(valor, devolverFoco = false) {
      const sel = $('#p-suc');
      if (sel) sel.value = valor;
      sincronizarSelectorSucursal();
      cerrarSucDd(devolverFoco);
    }

    function irPaso(n, { animar = true } = {}){
      cerrarSucDd(false);
      $('#pago-entrega').hidden = n !== 1;
      $('#pago-metodo').hidden  = n !== 2;
      $('#pago-listo').hidden   = n !== 3;
      $('#pago-resumen').hidden = n === 3;
      dlgPago.classList.toggle('pago--listo', n === 3);
      $$('.pago__pasos li', dlgPago).forEach(li => {
        const p = +li.dataset.paso;
        li.classList.toggle('hecho', p < n);
        if (p === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      });
      if (animar) {
        const destinoEl = n === 1 ? $('#pago-entrega') : n === 2 ? $('#pago-metodo') : $('#pago-listo');
        animarBloquePago(destinoEl, 'pago-paso-in');
      }
      const cuerpo = $('.pago__cuerpo', dlgPago);
      if (cuerpo) cuerpo.scrollTop = 0;
      dlgPago.scrollTop = 0;
    }

    function pintarEntrega({ animar = false } = {}){
      const suc = tipoEntrega() === 'sucursal';
      $('#bloque-domicilio').hidden = suc;
      $('#bloque-sucursal').hidden  = !suc;
      if (!suc) cerrarSucDd(false);
      if (animar) {
        animarBloquePago(suc ? $('#bloque-sucursal') : $('#bloque-domicilio'));
      }
      pintarResumen();
    }

    function pintarMetodo({ animar = false } = {}){
      const c = cuentas();
      const cubierto100 = c.aPagar <= 0 && c.saldoAplicado > 0;
      if ($('#bloque-metodos-pago')) $('#bloque-metodos-pago').hidden = cubierto100;
      if ($('#info-saldo-total')) $('#info-saldo-total').hidden = !cubierto100;

      const m = metodoPago();
      $('#bloque-tarjeta').hidden = cubierto100 || m !== 'tarjeta';
      $('#info-spei').hidden      = cubierto100 || m !== 'spei';
      $('#info-efectivo').hidden  = cubierto100 || m !== 'efectivo';
      if (animar && !cubierto100) {
        const panelActivo = m === 'tarjeta' ? $('#bloque-tarjeta') : m === 'spei' ? $('#info-spei') : $('#info-efectivo');
        animarBloquePago(panelActivo);
      }
      pintarBotonPago();
    }

    const svgCheckSuc = `<svg class="suc-dd__chk" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    function llenarSucursales(){
      $('#p-suc').innerHTML = SUCURSALES.map(g =>
        `<optgroup label="${escapar(g.zona)}">${g.lista.map(s =>
          `<option value="${escapar(s)}">${escapar(s)}</option>`).join('')}</optgroup>`).join('');
      if (sucDdMenu) {
        sucDdMenu.innerHTML = SUCURSALES.map(g => `
          <div class="suc-dd__grupo" role="group" aria-label="${escapar(g.zona)}">
            <p class="suc-dd__zona">${escapar(g.zona)}</p>
            ${g.lista.map(s => `
              <button type="button" class="suc-dd__opt" role="option" tabindex="-1" data-suc="${escapar(s)}" aria-selected="false">
                <span>${escapar(s)}</span>
                ${svgCheckSuc}
              </button>`).join('')}
          </div>`).join('');
      }
      sincronizarSelectorSucursal();
    }

    sucDdBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (sucDdAbierto()) cerrarSucDd(false);
      else abrirSucDd(false);
    }, { signal });
    sucDdBtn?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        abrirSucDd(true);
      } else if (e.key === 'Escape' && sucDdAbierto()) {
        e.preventDefault();
        e.stopPropagation();
        cerrarSucDd(true);
      }
    }, { signal });
    sucDdMenu?.addEventListener('click', (e) => {
      const opt = e.target.closest('[role="option"]');
      if (!opt) return;
      seleccionarSucursalCustom(opt.dataset.suc, true);
    }, { signal });
    sucDdMenu?.addEventListener('keydown', (e) => {
      const opts = $$('[role="option"]', sucDdMenu);
      if (!opts.length) return;
      const idx = opts.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        opts[(idx + 1) % opts.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        opts[(idx - 1 + opts.length) % opts.length]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        opts[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        opts[opts.length - 1]?.focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const actual = document.activeElement?.closest('[role="option"]');
        if (actual) seleccionarSucursalCustom(actual.dataset.suc, true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cerrarSucDd(true);
      } else if (e.key === 'Tab') {
        cerrarSucDd(false);
      }
    }, { signal });

    function precargar(){
      const guardado = leerJSON(LLAVE_ENTREGA, {}) || {};
      const datos = { ...guardado };
      if (usuario){
        datos.nombre = usuario.nombre || datos.nombre;
        datos.correo = usuario.correo || datos.correo;
        datos.tel    = usuario.tel    || datos.tel;
      }
      const f = $('#pago-entrega');
      ['nombre','correo','tel','calle','colonia','cp','ref'].forEach(k => {
        const inp = f.elements[k];
        if (inp && !inp.value && datos[k]) inp.value = datos[k];
      });
      if (datos.sucursal) f.elements.sucursal.value = datos.sucursal;
      sincronizarSelectorSucursal();
      if (datos.tipo){
        const r = $(`input[name="entrega"][value="${datos.tipo}"]`, f);
        if (r) r.checked = true;
      }
    }

    /**
     * Inicia el flujo de checkout en 3 pasos (`<dialog id="pago">`).
     * - Aplica la regla `RN_03_02` / `RN_S02`: bloquea compras anónimas abriendo el modal de
     *   acceso con bandera `pendienteIrAPago = true` para retomar el pago al autenticarse.
     * - Refresca desde `tbl_clientes` y `tbl_config_clientes` el saldo a favor, estatus
     *   Candy Plus y vigencia activa antes de calcular importes.
     */
    async function abrirPago(){
      const t = totales();
      if (t.piezas === 0){ avisar('Tu pedido está vacío', '🛒'); return; }

      if (!usuario) {
        pendienteIrAPago = true;
        registrarMetricaWeb(supabase, {
          tipo_evento: 'checkout_requiere_login',
          valor_texto: 'Solicitó cuenta antes de pagar',
          cantidad: t.piezas,
          monto: t.total
        });
        avisar('Inicia sesión o crea tu cuenta para finalizar tu compra', '🔒');
        abrirCuenta('entrar', true);
        return;
      }

      if (usuario.id_cliente) {
        try {
          const { data: sessPago } = await supabase.auth.getSession();
          const tokenPago = sessPago?.session?.access_token;
          if (tokenPago) {
            const resFresh = await fetch('/api/clientes/perfil', {
              headers: { Authorization: `Bearer ${tokenPago}` },
              cache: 'no-store'
            });
            const dataFresh = await resFresh.json().catch(() => ({}));
            if (resFresh.ok && dataFresh?.cliente) {
              const cliFresh = dataFresh.cliente;
              if (cliFresh.activo === false) {
                avisar('Tu cuenta fue desactivada. Contáctanos por WhatsApp.', '⚠️');
                return;
              }
              if (dataFresh.configPlus) {
                configPlus = {
                  ...configPlus,
                  plus_min_pedidos: Number(dataFresh.configPlus.plus_min_pedidos ?? 10),
                  plus_min_monto: Number(dataFresh.configPlus.plus_min_monto ?? 5000),
                  plus_envio_gratis: Boolean(dataFresh.configPlus.plus_envio_gratis ?? true),
                  plus_envio_gratis_minimo: Number(dataFresh.configPlus.plus_envio_gratis_minimo ?? 400),
                  plus_descuento_pct: Number(dataFresh.configPlus.plus_descuento_pct ?? 0)
                };
              }
              usuario = {
                ...usuario,
                saldo_a_favor: Number(cliFresh.saldo_a_favor || 0),
                es_miembro_plus: Boolean(cliFresh.es_miembro_plus),
                tipo_cliente: cliFresh.tipo_cliente || usuario.tipo_cliente
              };
              guardarJSON(LLAVE_SESION, usuario);
              pintarCuenta();
            }
          }
        } catch (_) {}
      }

      if ($('#p-usar-saldo')) $('#p-usar-saldo').checked = false;

      registrarMetricaWeb(supabase, {
        tipo_evento: 'inicio_checkout',
        cantidad: t.piezas,
        monto: t.total,
        id_cliente: usuario.id_cliente || null
      });

      limpiarCuponCheckout();
      precargar();
      $$('form', dlgPago).forEach(limpiarErrores);
      pintarEntrega({ animar: false });
      pintarMetodo({ animar: false });
      irPaso(1, { animar: false });
      $('#pago-resumen').open = matchMedia('(min-width: 861px)').matches;
      dlgPago.classList.remove('pago--cerrando');
      if (!dlgPago.open){ dlgPago.showModal(); document.body.style.overflow = 'hidden'; }
    }

    let timerCerrarPago = null;
    function cerrarPago() {
      cerrarSucDd(false);
      if (!dlgPago.open || dlgPago.classList.contains('pago--cerrando')) return;
      if (quieto()) {
        dlgPago.close();
        return;
      }
      dlgPago.classList.add('pago--cerrando');
      if (timerCerrarPago) clearTimeout(timerCerrarPago);
      timerCerrarPago = setTimeout(() => {
        timerCerrarPago = null;
        dlgPago.classList.remove('pago--cerrando');
        if (dlgPago.open) dlgPago.close();
      }, 190);
    }

    dlgPago.addEventListener('cancel', (e) => {
      if (sucDdAbierto()) {
        e.preventDefault();
        cerrarSucDd(true);
        return;
      }
      if ($('#pago-btn')?.disabled) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      cerrarPago();
    }, { signal });

    dlgPago.addEventListener('close', () => {
      if (timerCerrarPago) {
        clearTimeout(timerCerrarPago);
        timerCerrarPago = null;
      }
      dlgPago.classList.remove('pago--cerrando');
      cerrarSucDd(false);
      if (!carritoAbierto() && !dlg.open) document.body.style.overflow = '';
      if (!$('#pago-listo').hidden) irPaso(1, { animar: false });
      if (mensajesDiferidosPorPago && usuario?.id_cliente) {
        const diferidos = mensajesDiferidosPorPago;
        mensajesDiferidosPorPago = null;
        procesarAvisosReabastecimientoDB(diferidos);
      }
    }, { signal });

    dlgPago.addEventListener('click', e => {
      if (sucDdAbierto() && !e.target.closest('#suc-dd-wrap')) {
        cerrarSucDd(false);
      }
      if (e.target === dlgPago || e.target.closest('[data-cerrar-pago]')){
        if (!$('#pago-btn').disabled) cerrarPago();
        return;
      }
      if (e.target.closest('a[href^="#/cuenta"]')) {
        cerrarPago();
        return;
      }
      const ir = e.target.closest('[data-paso-ir]');
      if (ir) irPaso(+ir.dataset.pasoIr);
    }, { signal });

    matchMedia('(min-width: 861px)').addEventListener('change', e => { if (e.matches) $('#pago-resumen').open = true; }, { signal });

    dlgPago.addEventListener('change', e => {
      if (e.target.name === 'entrega') pintarEntrega({ animar: true });
      if (e.target.name === 'metodo')  pintarMetodo({ animar: true });
      if (e.target.id === 'p-usar-saldo') {
        pintarResumen();
        pintarMetodo({ animar: true });
      }
    }, { signal });

    dlgPago.addEventListener('input', e => {
      const inp = e.target;
      if (inp.dataset.regla && inp.getAttribute('aria-invalid') === 'true' && !revisar(inp)) marcar(inp, '');
    }, { signal });
    dlgPago.addEventListener('focusout', e => {
      const inp = e.target;
      if (inp.dataset && inp.dataset.regla && inp.value) marcar(inp, revisar(inp));
    }, { signal });

    $('#pago-entrega').addEventListener('submit', e => {
      e.preventDefault();
      const f = e.currentTarget;
      const d = validar(f); if (!d) return;

      const tipo = tipoEntrega();
      entregaActual = {
        tipo,
        nombre: d.nombre.trim(), correo: d.correo.trim(), tel: soloDigitos(d.tel),
        calle: (d.calle||'').trim(), colonia: (d.colonia||'').trim(), cp: soloDigitos(d.cp||''),
        ref: f.elements.ref.value.trim(),
        sucursal: f.elements.sucursal.value
      };

      const svgTiendaPago = `<svg class="pago__ico-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9l1.5-5h15L21 9" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 11.5V20h14v-8.5" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M9.5 20v-5h5v5" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      const svgCamionPago = `<svg class="pago__ico-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="1" y="4" width="14" height="11" rx="2" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 8h4l3 3.5V15h-7V8z" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6" cy="18" r="2.2" stroke-width="1.9"/><circle cx="18.5" cy="18" r="2.2" stroke-width="1.9"/></svg>`;

      $('#pago-entrega-res').innerHTML = tipo === 'sucursal'
        ? `<span class="pago__entrega-ico" aria-hidden="true">${svgTiendaPago}</span><div><small>Recoges en</small><b>Sucursal ${escapar(entregaActual.sucursal)}</b></div>`
        : `<span class="pago__entrega-ico" aria-hidden="true">${svgCamionPago}</span><div><small>Enviamos a</small><b>${escapar(entregaActual.calle)}, ${escapar(entregaActual.colonia)}, C.P. ${escapar(entregaActual.cp)}</b></div>`;
      $('#pago-entrega-res').insertAdjacentHTML('beforeend',
        '<button type="button" class="pago__cambiar-btn" data-paso-ir="1">Cambiar</button>');

      const suc = tipo === 'sucursal';
      const efectivo = $('input[name="metodo"][value="efectivo"]', dlgPago);
      efectivo.disabled = !suc;
      if (!suc && efectivo.checked) $('input[name="metodo"][value="tarjeta"]', dlgPago).checked = true;
      $('#op-efectivo-s').textContent = suc
        ? 'Pagas en caja cuando pases por tu pedido'
        : 'Solo disponible si recoges en sucursal';
      $('#info-efectivo').textContent =
        `Apartamos tu pedido y lo pagas en la sucursal ${entregaActual.sucursal} al recogerlo.`;
      pintarResumen();
      pintarMetodo();
      irPaso(2);
    }, { signal });

    const tNum = $('#t-num'), tNom = $('#t-nombre'), tVen = $('#t-venc'), tCvv = $('#t-cvv');

    function pintarTarjeta(){
      const n = soloDigitos(tNum.value), m = marcaTarjeta(n);
      const grupos = m === 'amex' ? [4,6,5] : [4,4,4,4];
      let i = 0;
      const visible = grupos.map(g => { const t = n.slice(i, i+g).padEnd(g, '•'); i += g; return t; }).join(' ');
      $('#tv-num').textContent    = visible;
      $('#tv-nombre').textContent = tNom.value.trim().toUpperCase() || 'TU NOMBRE';
      $('#tv-venc').textContent   = tVen.value || 'MM/AA';
      $('#tv-cvv').textContent    = tCvv.value.replace(/./g, '•') || (m === 'amex' ? '••••' : '•••');
      $('#tv-marca').textContent  = m ? (m === 'mc' ? '' : NOMBRE_MARCA[m].toUpperCase()) : '';
      $('#tv-marca').className    = 'tarjeta__marca' + (m ? ` tarjeta__marca--${m}` : '');
      $('#tarjeta-vista').dataset.marca = m;
      tCvv.placeholder = m === 'amex' ? '4 dígitos' : '3 dígitos';
    }

    tNum.addEventListener('input', () => {
      const n = soloDigitos(tNum.value).slice(0, 16);
      const amex = marcaTarjeta(n) === 'amex';
      const corte = amex ? [4,10] : [4,8,12];
      let txt = '';
      [...n.slice(0, amex ? 15 : 16)].forEach((d, i) => { if (corte.includes(i)) txt += ' '; txt += d; });
      tNum.value = txt;
      pintarTarjeta();
    }, { signal });
    tVen.addEventListener('input', e => {
      let n = soloDigitos(tVen.value).slice(0, 4);
      if (n.length === 1 && +n > 1) n = '0' + n;
      tVen.value = n.length > 2 || (n.length === 2 && e.inputType !== 'deleteContentBackward')
        ? n.slice(0,2) + '/' + n.slice(2) : n;
      pintarTarjeta();
    }, { signal });
    tCvv.addEventListener('input', () => { tCvv.value = soloDigitos(tCvv.value).slice(0, 4); pintarTarjeta(); }, { signal });
    tNom.addEventListener('input', pintarTarjeta, { signal });
    tNum.addEventListener('focus', () => $('#tarjeta-vista').classList.add('foco-num'), { signal });
    tNum.addEventListener('blur',  () => $('#tarjeta-vista').classList.remove('foco-num'), { signal });
    tNom.addEventListener('focus', () => $('#tarjeta-vista').classList.add('foco-nombre'), { signal });
    tNom.addEventListener('blur',  () => $('#tarjeta-vista').classList.remove('foco-nombre'), { signal });
    tVen.addEventListener('focus', () => $('#tarjeta-vista').classList.add('foco-venc'), { signal });
    tVen.addEventListener('blur',  () => $('#tarjeta-vista').classList.remove('foco-venc'), { signal });
    tCvv.addEventListener('focus', () => $('#tarjeta-vista').classList.add('volteada'), { signal });
    tCvv.addEventListener('blur',  () => $('#tarjeta-vista').classList.remove('volteada'), { signal });

    $('#pago-metodo').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.currentTarget;
      const cInicial = cuentas();
      if (cInicial.piezas === 0) {
        const avisoVacio = $('.cuenta__aviso', f);
        if (avisoVacio) {
          avisoVacio.textContent = 'Tu carrito quedó vacío. Agrega productos antes de pagar.';
          avisoVacio.hidden = false;
        }
        return;
      }

      const cubierto100 = cInicial.aPagar <= 0 && cInicial.saldoAplicado > 0;
      const metodo = cubierto100 ? 'saldo_a_favor' : metodoPago();
      const d = validar(f); if (!d) return;

      // Pre-validación fresca en servidor justo antes de enviar el pago (sin perder datos de entrega)
      const r = await conEspera(f, async () => {
        await sincronizarStockEnVivo(Object.keys(pedido), { forzar: true });
        pintarResumen();
        const evalPre = evaluarProblemasStockCarrito();
        if (evalPre.hayProblemas) {
          if ($('#pago-resumen')) $('#pago-resumen').open = true;
          const msgStock = redactarResumenStock(evalPre);
          notificarAlertaStockUnica(msgStock);
          const errPre = new Error(msgStock);
          errPre.codigo = 'STOCK_CONFLICTO';
          throw errPre;
        }

        const cVigente = cuentas();
        const datos = {
          cliente: entregaActual,
          metodo: cVigente.aPagar <= 0 && cVigente.saldoAplicado > 0 ? 'saldo_a_favor' : metodo,
          resumen: cVigente,
          tarjeta: !(cVigente.aPagar <= 0 && cVigente.saldoAplicado > 0) && metodo === 'tarjeta'
            ? { num: d.num, titular: d.titular, venc: d.venc, cvv: d.cvv }
            : null
        };
        return { pedidoRes: await enviarPedido(datos), resumenFinal: cVigente };
      });

      if (!r.ok) {
        pintarBotonPago();
        return;
      }

      [tNum, tNom, tVen, tCvv].forEach(i => { i.value = ''; i.removeAttribute('aria-invalid'); });
      pintarTarjeta();
      terminar(r.valor.pedidoRes, r.valor.pedidoRes.metodoFinal || metodo, r.valor.resumenFinal);
    }, { signal });

    /**
     * Cierra el checkout tras confirmar un pedido exitoso: guarda preferencias de entrega,
     * vacía el carrito, pinta el comprobante del paso 3 (folio, turno de surtido, resumen de
     * pago/SPEI y celebración si se desbloqueó Candy Plus) y prepara enlace de seguimiento por WhatsApp.
     *
     * @param {{ folio: string, codigo_qr: string, turno_surtido: string, metodoFinal: string, marca: string|null, ultimos: string|null, subioAPlus: boolean }} resultado
     * @param {string} metodo - Método elegido en el paso 2 (`tarjeta`, `spei`, `efectivo`).
     * @param {Object} c - Snapshot financiero devuelto por `cuentas()`.
     */
    function terminar({ folio, codigo_qr, turno_surtido, metodoFinal, marca, ultimos, subioAPlus }, metodo, c){
      const ent = entregaActual;
      guardarJSON(LLAVE_ENTREGA, { ...ent });

      Object.keys(pedido).forEach(k => delete pedido[k]);
      guardarPedido();
      pintarCarrito();

      $('#listo-t').textContent = `¡Gracias, ${primerNombre(ent.nombre)}!`;
      $('#listo-folio').textContent = folio;

      const svgSaldoListo = `<svg class="listo__det-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2.5" stroke-width="1.9"/><path d="M16 10h6v4h-6a2 2 0 0 1 0-4z" stroke-width="1.9"/></svg>`;
      const svgTarjetaListo = `<svg class="listo__det-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2.5" stroke-width="1.9"/><line x1="2" y1="10" x2="22" y2="10" stroke-width="1.9"/></svg>`;
      const svgEfectivoListo = `<svg class="listo__det-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2" stroke-width="1.9"/><circle cx="12" cy="12" r="2.6" stroke-width="1.9"/></svg>`;
      const svgPlusListo = `<svg class="listo__det-ico" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" stroke-width="1.9" stroke-linejoin="round"/></svg>`;
      const svgTiendaListo = `<svg class="listo__det-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9l1.5-5h15L21 9" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 11.5V20h14v-8.5" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      const svgCamionListo = `<svg class="listo__det-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="1" y="4" width="14" height="11" rx="2" stroke-width="1.9" stroke-linejoin="round"/><path d="M15 8h4l3 3.5V15h-7V8z" stroke-width="1.9" stroke-linejoin="round"/><circle cx="6" cy="18" r="2.2" stroke-width="1.9"/><circle cx="18.5" cy="18" r="2.2" stroke-width="1.9"/></svg>`;
      const svgRelojListo = `<svg class="listo__det-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke-width="1.9"/><path d="M12 7.5v4.8l3 1.8" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      const svgRayoListo = `<svg class="listo__det-ico" viewBox="0 0 24 24" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" stroke-width="1.9" stroke-linejoin="round"/></svg>`;

      const mFinal = metodoFinal || metodo;
      let pagoHtml = '';
      if (mFinal === 'saldo_a_favor') {
        pagoHtml = `<p><span class="listo__det-badge" aria-hidden="true">${svgSaldoListo}</span><span>Cubriste el total de tu pedido usando <b>${dinero(c.saldoAplicado)}</b> de tu <b>Saldo a Favor</b>.</span></p>`;
      } else if (mFinal === 'tarjeta'){
        pagoHtml = `<p><span class="listo__det-badge" aria-hidden="true">${svgTarjetaListo}</span><span>Cobramos <b>${dinero(c.aPagar)}</b> a tu ${escapar(NOMBRE_MARCA[marca] || 'tarjeta')}${ultimos ? ` terminación <b>${escapar(ultimos)}</b>` : ''}.</span></p>`;
      } else if (mFinal === 'spei'){
        pagoHtml = `<div class="spei">
          <p class="spei__t">Transfiere <b>${dinero(c.aPagar)}</b> en las próximas 24 horas:</p>
          <dl>
            <div><dt>Banco</dt><dd>${escapar(DATOS_SPEI.banco)}</dd></div>
            <div><dt>CLABE</dt><dd><span id="spei-clabe">${escapar(DATOS_SPEI.clabe)}</span>
              <button type="button" class="pago__cambiar-btn" id="copiar-clabe">Copiar</button></dd></div>
            <div><dt>Beneficiario</dt><dd>${escapar(DATOS_SPEI.beneficiario)}</dd></div>
            <div><dt>Concepto</dt><dd>${escapar(folio)}</dd></div>
          </dl></div>`;
      } else {
        pagoHtml = `<p><span class="listo__det-badge" aria-hidden="true">${svgEfectivoListo}</span><span>Pagas <b>${dinero(c.aPagar)}</b> en efectivo al recoger en la sucursal.</span></p>`;
      }

      const saldoParcialHtml = c.saldoAplicado > 0 && mFinal !== 'saldo_a_favor'
        ? `<p><span class="listo__det-badge" aria-hidden="true">${svgSaldoListo}</span><span>Se descontaron <b>${dinero(c.saldoAplicado)}</b> de tu Saldo a Favor.</span></p>`
        : '';

      const plusNuevoHtml = subioAPlus
        ? `<p><span class="listo__det-badge listo__det-badge--plus" aria-hidden="true">${svgPlusListo}</span><span><b>¡Felicidades! Alcanzaste el nivel Miembro Plus.</b> Consulta tu tarjeta digital y beneficios en <a href="#/cuenta/plus" class="link">Candy Plus</a>.</span></p>`
        : '';

      const entregaHtml = ent.tipo === 'sucursal'
        ? `<p><span class="listo__det-badge" aria-hidden="true">${svgTiendaListo}</span><span>Recógelo en la sucursal <b>${escapar(ent.sucursal)}</b> presentando tu código de entrega <b>${escapar(codigo_qr)}</b> (también disponible en <a href="#/cuenta/pedidos" class="link">Mis Pedidos</a>).</span></p>`
        : `<p><span class="listo__det-badge" aria-hidden="true">${svgCamionListo}</span><span>Lo llevamos a <b>${escapar(ent.calle)}, ${escapar(ent.colonia)}</b>.</span></p>`;

      const corteHtml = turno_surtido === 'siguiente_dia'
        ? `<p><span class="listo__det-badge" aria-hidden="true">${svgRelojListo}</span><span>Tu pedido entró después del corte de las <b>4:30 PM</b>, por lo que se surtirá a primera hora del <b>siguiente día hábil</b>.</span></p>`
        : `<p><span class="listo__det-badge listo__det-badge--ok" aria-hidden="true">${svgRayoListo}</span><span>Tu pedido entró antes del corte de las <b>4:30 PM</b> y ya está en cola de surtido de hoy.</span></p>`;

      $('#listo-detalle').innerHTML = pagoHtml + saldoParcialHtml + plusNuevoHtml + entregaHtml + corteHtml +
        `<p class="listo__correo">Te mandamos la confirmación y comprobante a <b>${escapar(ent.correo)}</b>.</p>` +
        `<p class="listo__correo" style="margin-top:4px;">¿Requiere factura? <a href="/mi-cuenta?tab=facturas" class="link">Autofactura este pedido (CFDI 4.0)</a>.</p>`;
      $('#listo-ayuda').href = waLink(`¡Hola! 👋 Tengo una duda con mi pedido ${folio}.`);

      irPaso(3);
      $('#pago-listo').focus();
    }

    dlgPago.addEventListener('click', e => {
      if (!e.target.closest('#copiar-clabe')) return;
      const clabe = soloDigitos($('#spei-clabe').textContent);
      navigator.clipboard?.writeText(clabe).then(() => avisar('CLABE copiada', '📋'), () => {});
    }, { signal });

    /* ─────────── SINCRONIZACIÓN EN VIVO CON SUPABASE ─────────── */

    /**
     * Sincroniza catálogo, ventas reales, temporadas y banners promocionales desde Supabase
     * (`tbl_productos`, `vw_mas_vendidos`, `tbl_temporadas`, `tbl_promociones_banners`):
     * - Fusiona registros publicados de BD sobre `PRODUCTOS_BASE` y excluye productos con
     *   `activo = false` o `publicado_web = false`.
     * - Evalúa vigencias temporales de descuentos por producto y fechas de expiración de banners
     *   (`RN_02_02` / `RN_S04`), cayendo en `BANNERS_RESPALDO` si no hay promociones vigentes.
     * - Repinta banners, categorías, estantes, catálogo, buscador React, carrito, piñata y la
     *   ficha de producto si estuviera abierta (preservando la cantidad seleccionada).
     */
    // Secuencia monotónica para descartar respuestas atrasadas cuando llegan varios eventos Realtime seguidos
    let secuenciaSyncCatalogo = 0;

    async function sincronizarConSupabase() {
      const miSecuencia = ++secuenciaSyncCatalogo;
      try {
        const ahora = new Date();

        const [{ data: prodsDB }, { data: imgsDB }, { data: ventasDB }, { data: tempsDB }] = await Promise.all([
          supabase
            .from('tbl_productos')
            .select('*, tbl_categorias(slug)')
            .order('id_producto'),
          supabase
            .from('tbl_producto_imagenes')
            .select('id_producto, url, etiqueta_vista, orden')
            .order('orden', { ascending: true }),
          supabase
            .from('vw_mas_vendidos')
            .select('id_producto, codigo_barras, total_vendido'),
          supabase
            .from('tbl_temporadas')
            .select('clave, nombre')
            .order('fecha_inicio', { ascending: false })
        ]);

        if (signal.aborted || miSecuencia !== secuenciaSyncCatalogo) return;

        const mapaImagenes = new Map();
        if (imgsDB) {
          imgsDB.forEach(img => {
            if (!img?.id_producto || !img?.url) return;
            if (!mapaImagenes.has(img.id_producto)) mapaImagenes.set(img.id_producto, []);
            mapaImagenes.get(img.id_producto).push({
              url: img.url,
              vista: img.etiqueta_vista || 'detalle'
            });
          });
        }

        if (tempsDB) {
          const mapaTemp = {};
          tempsDB.forEach(t => {
            const k = String(t.clave || '').trim().toLowerCase();
            if (k && !mapaTemp[k]) {
              mapaTemp[k] = String(t.nombre || '').replace(/\s*\b20\d{2}\b\s*/g, ' ').trim() || t.nombre;
            }
          });
          TEMPORADAS_MAP = mapaTemp;
        }

        const mapaVentas = new Map();
        if (ventasDB) {
          ventasDB.forEach(v => {
            const total = Number(v.total_vendido || 0);
            if (v.id_producto) mapaVentas.set(`id:${v.id_producto}`, total);
            if (v.codigo_barras) mapaVentas.set(`cod:${String(v.codigo_barras).trim()}`, total);
          });
        }

        if (prodsDB && prodsDB.length > 0) {
          const catalogoReconstruido = PRODUCTOS_BASE.map(item => ({ ...item }));
          const idsOcultosWeb = new Set();
          const nombresOcultosWeb = new Set();

          prodsDB.forEach(db => {
            const idProd = db.codigo_barras || String(db.id_producto);
            const nombreNorm = (db.nombre_dulce || '').trim().toLowerCase();

            if (db.activo === false || db.publicado_web === false) {
              idsOcultosWeb.add(idProd);
              if (nombreNorm) nombresOcultosWeb.add(nombreNorm);
              return;
            }

            let descPct = Number(db.porcentaje_descuento || 0);
            if (descPct > 0) {
              const inicio = db.descuento_inicio ? new Date(db.descuento_inicio) : null;
              const fin = db.descuento_fin ? new Date(db.descuento_fin) : null;
              if ((inicio && ahora < inicio) || (fin && ahora > fin)) {
                descPct = 0;
              }
            }

            const precioBase = Number(db.precio_unitario || 0);
            const precioConDescuento = descPct > 0
              ? Number((precioBase * (1 - descPct / 100)).toFixed(2))
              : precioBase;
            const precioAntes = descPct > 0 ? precioBase : null;

            const idx = catalogoReconstruido.findIndex(
              p => p.id === idProd || p.nombre.toLowerCase() === nombreNorm
            );
            const piezasBase = idx >= 0 ? catalogoReconstruido[idx].piezas : 0;

            const marcaLimpia =
              db.marca && db.marca !== 'Sin marca / Genérico'
                ? db.marca
                : '';

            const etiquetaReal =
              db.etiqueta_web && db.etiqueta_web !== 'normal'
                ? db.etiqueta_web
                : null;

            const imgsProd = mapaImagenes.get(db.id_producto) || [];
            const portadaFinal = imgsProd[0]?.url || db.imagen_url || null;
            const galeriaFinal =
              imgsProd.length > 0
                ? imgsProd
                : db.imagen_url
                  ? [{ url: db.imagen_url, vista: 'frente' }]
                  : [];

            const itemMapeado = {
              id_db: db.id_producto,
              id: idProd,
              nombre: db.nombre_dulce,
              marca: marcaLimpia,
              unidad: db.presentacion || 'Pieza',
              precio: precioConDescuento,
              antes: precioAntes,
              descuentoPct: descPct,
              cat: db.tbl_categorias?.slug || 'gomitas',
              etiqueta: etiquetaReal,
              temporadas: Array.isArray(db.temporadas) ? db.temporadas : [],
              ventasReales:
                mapaVentas.get(`id:${db.id_producto}`) ??
                mapaVentas.get(`cod:${String(idProd).trim()}`) ??
                0,
              piezas: Number(db.piezas_por_paquete) > 0 ? Number(db.piezas_por_paquete) : piezasBase,
              stock: db.stock_web,
              tope: db.tope_maximo_compra || 20,
              es_transaccional: db.es_transaccional,
              img: portadaFinal,
              imagenes: galeriaFinal,
              desc: db.descripcion || ''
            };

            if (idx >= 0) {
              catalogoReconstruido[idx] = {
                ...catalogoReconstruido[idx],
                ...itemMapeado,
                desc: itemMapeado.desc || catalogoReconstruido[idx].desc || ''
              };
            } else {
              catalogoReconstruido.unshift(itemMapeado);
            }
          });

          PRODUCTOS = catalogoReconstruido.filter(
            p => !idsOcultosWeb.has(String(p.id)) && !nombresOcultosWeb.has(p.nombre.toLowerCase())
          );
        }

        const { data: bannersDB } = await supabase
          .from('tbl_promociones_banners')
          .select('*')
          .eq('estado', 'Activo')
          .order('id_promocion');

        if (signal.aborted) return;

        if (bannersDB) {
          const bannersVigentes = bannersDB.filter(b => {
            const inicio = b.fecha_inicio ? new Date(b.fecha_inicio) : null;
            const fin = b.fecha_expiracion ? new Date(b.fecha_expiracion) : null;
            if (inicio && ahora < inicio) return false;
            if (fin && ahora > fin) return false;
            return true;
          });

          if (bannersVigentes.length > 0) {
            BANNERS = bannersVigentes.map((b, i) => {
              const partes = (b.leyenda_exclusividad || '').split('|').map(s => s.trim());
              const destinoGuardado =
                partes[2] ||
                (b.clave_temporada
                  ? `#temporada:${b.clave_temporada}`
                  : b.imagen_banner_url?.startsWith('#')
                  ? b.imagen_banner_url
                  : '#catalogo');

              return {
                clase: `banner--${(i % 3) + 1}`,
                tag: partes[0] || 'Promoción',
                titulo: b.titulo,
                texto: partes[1] || b.leyenda_exclusividad || '',
                cta: 'Ver promoción',
                destino: destinoGuardado,
                imagen_banner_url: b.imagen_banner_url || ''
              };
            });
          } else {
            BANNERS = [...BANNERS_RESPALDO];
          }
        }

        if (banner >= BANNERS.length) banner = 0;

        pintarBanners();
        pintarRubros();
        pintarPieCategorias();
        pintarEstantes();
        pintarDulces();
        pintarCatalogo();
        if (!signal.aborted) {
          setDatosBusqueda({
            productos: [...PRODUCTOS],
            categorias: obtenerCategoriasDisponibles()
          });
        }
        pintarCarrito();
        pintarPinata();
        actualizarCorazonesEnDOM();

        const m = location.hash.match(/^#\/producto\/(.+)$/);
        if (m) {
          const prodAbierto = PRODUCTOS.find(x => String(x.id) === String(m[1]));
          if (prodAbierto) {
            pintarFicha(prodAbierto, { preservarEstado: true });
          } else {
            location.hash = '#/';
          }
        }
      } catch (err) {
        console.error('[TiendaCandy Sync]:', err);
      }
    }

    /* ─────────── ARRANQUE INICIAL ─────────── */
    recalcularEstadoFavoritos();
    // Escucha actualizaciones del buzón desde MiCuentaPanel para sincronizar el indicador al instante
    window.addEventListener(
      EVENTO_MENSAJES_ACTUALIZADOS,
      e => {
        const noLeidos = Number(e?.detail?.noLeidos ?? 0);
        pintarIndicadorMensajes(noLeidos);
      },
      { signal }
    );

    // Revalidación automática sin F5: al volver a la pestaña, recuperar foco o recibir ping de SIGE Candy
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'visible') {
          programarIntervaloMensajes();
          programarIntervaloStock();
          refrescarMensajesSilencioso();
          sincronizarStockEnVivo();
        } else {
          detenerIntervaloMensajes();
          detenerIntervaloStock();
        }
      },
      { signal }
    );

    window.addEventListener(
      'focus',
      () => {
        if (document.visibilityState === 'visible') {
          refrescarMensajesSilencioso();
          sincronizarStockEnVivo();
        }
      },
      { signal }
    );

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        canalSyncReabastecimiento = new BroadcastChannel(CANAL_SYNC_REABASTECIMIENTO);
        canalSyncReabastecimiento.onmessage = (ev) => {
          const tipo = ev?.data?.tipo;
          if (tipo === 'reabastecimiento') {
            refrescarMensajesSilencioso({ forzar: true });
            sincronizarStockEnVivo(recolectarIdsStockRelevantes(), { forzar: true });
          } else if (tipo === 'stock_actualizado') {
            const idsPing = Array.isArray(ev?.data?.ids) ? ev.data.ids : [];
            sincronizarStockEnVivo(recolectarIdsStockRelevantes(idsPing), { forzar: true });
          }
        };
      }
    } catch (_) {}

    programarIntervaloStock();

    llenarSucursales();
    pintarTarjeta();
    pintarCatnav();
    pintarRubros();
    pintarBanners();
    irBanner(0);
    autoBanner();
    pintarEstantes();
    pintarMarcas();
    cargarPedido();
    pintarCarrito({ silencioso: true });
    pintarCuenta();

    const qsInicial = new URLSearchParams(window.location.search);
    const vistaCuentaInicial = qsInicial.get('cuenta');
    const catInicial = qsInicial.get('categoria') || qsInicial.get('cat');
    const marcaInicial = slugMarca(qsInicial.get('marca') || '');
    const qInicial = qsInicial.get('q');
    const ofertaInicial = qsInicial.get('oferta');
    const nuevoInicial = qsInicial.get('nuevo');
    const abrirInicial = qsInicial.get('abrir');

    if (catInicial) filtro.cat = catInicial;
    if (marcaInicial) filtro.marca = marcaInicial;
    if (qInicial) {
      filtro.texto = qInicial;
    }
    const timerHidratarBusqueda = setTimeout(() => {
      if (signal.aborted) return;
      setRecientesBusqueda(leerRecientesStorage());
      setDatosBusqueda({
        productos: [...PRODUCTOS],
        categorias: obtenerCategoriasDisponibles()
      });
      if (qInicial) setQueryBusqueda(qInicial);
    }, 0);
    if (ofertaInicial === '1') filtro.oferta = true;
    if (nuevoInicial === '1') filtro.nuevo = true;

    if (!esVistaExterna && (qsInicial.has('cat') || qInicial || ofertaInicial || nuevoInicial || abrirInicial || vistaCuentaInicial)) {
      sincronizarUrlCategoria(filtro.cat, filtro.marca, false);
    }

    if (!usuario && (vistaCuentaInicial === 'entrar' || vistaCuentaInicial === 'crear')) {
      setTimeout(() => abrirCuenta(vistaCuentaInicial, false), 150);
    } else if (abrirInicial === 'carrito') {
      setTimeout(() => abrirCarrito(), 150);
    }

    try{
      const g = JSON.parse(localStorage.getItem(LLAVE_PINATA)||'{}');
      Object.entries(g).forEach(([id,c])=>{ if(PRODUCTOS.some(p=>p.id===id)&&c>0) pinata[id]=c; });
      const gb = JSON.parse(localStorage.getItem(LLAVE_BOLSA)||'{}');
      Object.entries(gb.items||{}).forEach(([id,c])=>{ const p=PRODUCTOS.find(x=>x.id===id); if(p&&sirveParaBolsa(p)&&c>0) bolsa[id]=c; });
      if(gb.n>0) nBolsas = Math.min(1000, Math.round(gb.n));
      modo = localStorage.getItem(LLAVE_MODO)==='bolsa' ? 'bolsa' : 'pinata';
    }catch(_){}
    cambiarModo(modo);

    pintarCatalogo();
    router();
    registrarVisitaUnica(supabase, usuario?.id_cliente || null);

    try {
      const transPendiente = sessionStorage.getItem('candy_nav_transicion');
      if (transPendiente) sessionStorage.removeItem('candy_nav_transicion');
      if (esVistaCandyPlus) {
        dispararBarraProgresoCatnav();
      } else if (!esVistaExterna && transPendiente === 'hacia-inicio') {
        dispararBarraProgresoCatnav();
        const vistaTiendaEl = $('#vista-tienda');
        if (vistaTiendaEl) {
          vistaTiendaEl.classList.remove('tienda--entrada-ruta');
          void vistaTiendaEl.offsetWidth;
          vistaTiendaEl.classList.add('tienda--entrada-ruta');
          if (timerEntradaRutaRef.current) clearTimeout(timerEntradaRutaRef.current);
          timerEntradaRutaRef.current = setTimeout(() => {
            vistaTiendaEl.classList.remove('tienda--entrada-ruta');
            timerEntradaRutaRef.current = null;
          }, 320);
        }
      }
    } catch (_) {}

    let pasosObserver = null;
    const listaPasos = $('.pasos__lista');
    if (listaPasos) {
      if (!quieto() && 'IntersectionObserver' in window) {
        listaPasos.classList.add('pasos__lista--obs');
        pasosObserver = new IntersectionObserver((entries) => {
          entries.forEach(entry => {
            if (entry.isIntersecting) {
              listaPasos.classList.add('pasos__lista--visible');
              pasosObserver?.disconnect();
            }
          });
        }, { threshold: 0.16 });
        pasosObserver.observe(listaPasos);
      } else {
        listaPasos.classList.add('pasos__lista--visible');
      }
    }

    /**
     * Revalida en segundo plano `saldo_a_favor`, `es_miembro_plus`, `tipo_cliente` y estatus
     * del comprador autenticado (y reglas Candy Plus) vía `GET /api/clientes/perfil` sin recargar
     * la página; si el modal de checkout o el perfil están abiertos, recalcula en sitio el Saldo a Favor.
     *
     * @returns {Promise<void>}
     */
    let seqCuentaCliente = 0;
    async function refrescarCuentaClienteEnVivo() {
      if (!usuario?.id_cliente || signal.aborted) return;
      const miSeq = ++seqCuentaCliente;
      try {
        const { data: sessVivo } = await supabase.auth.getSession();
        const tokenVivo = sessVivo?.session?.access_token;
        if (!tokenVivo || signal.aborted || miSeq !== seqCuentaCliente) return;

        const resVivo = await fetch('/api/clientes/perfil', {
          headers: { Authorization: `Bearer ${tokenVivo}` },
          cache: 'no-store'
        });
        const dataVivo = await resVivo.json().catch(() => ({}));
        if (signal.aborted || miSeq !== seqCuentaCliente) return;

        if (resVivo.status === 403) {
          avisar('Tu cuenta fue desactivada. Contáctanos por WhatsApp.', '⚠️');
          await ejecutarCerrarSesion(true);
          return;
        }
        if (!resVivo.ok || !dataVivo?.cliente) return;

        const cliFresh = dataVivo.cliente;
        if (cliFresh.activo === false) {
          avisar('Tu cuenta fue desactivada. Contáctanos por WhatsApp.', '⚠️');
          await ejecutarCerrarSesion(true);
          return;
        }

        if (dataVivo.configPlus) {
          configPlus = {
            ...configPlus,
            plus_min_pedidos: Number(dataVivo.configPlus.plus_min_pedidos ?? 10),
            plus_min_monto: Number(dataVivo.configPlus.plus_min_monto ?? 5000),
            plus_envio_gratis: Boolean(dataVivo.configPlus.plus_envio_gratis ?? true),
            plus_envio_gratis_minimo: Number(dataVivo.configPlus.plus_envio_gratis_minimo ?? 400),
            plus_descuento_pct: Number(dataVivo.configPlus.plus_descuento_pct ?? 0)
          };
        }

        const saldoPrevio = Number(usuario.saldo_a_favor || 0);
        const saldoNuevo = Number(cliFresh.saldo_a_favor || 0);

        usuario = {
          ...usuario,
          nombre: cliFresh.nombre_completo || usuario.nombre,
          tel: cliFresh.telefono || usuario.tel,
          saldo_a_favor: saldoNuevo,
          es_miembro_plus: Boolean(cliFresh.es_miembro_plus),
          tipo_cliente: cliFresh.tipo_cliente || usuario.tipo_cliente
        };
        setUsuarioPlusEstado({ es_miembro_plus: usuario.es_miembro_plus });
        guardarJSON(LLAVE_SESION, usuario);
        pintarCuenta();

        // Si el comprador tiene abierto el checkout, actualizamos en vivo Saldo a Favor y métodos
        if (dlgPago?.open) {
          if (saldoNuevo <= 0 && $('#p-usar-saldo')) {
            $('#p-usar-saldo').checked = false;
          }
          pintarResumen();
          pintarMetodo({ animar: false });
        }

        // Si no estamos dentro de MiCuentaPanel (que ya muestra su aviso), notificamos el cambio de saldo
        const enMiCuenta = /^#\/cuenta/i.test(location.hash) || esVistaCuenta;
        if (!enMiCuenta && Math.abs(saldoNuevo - saldoPrevio) > 0.001) {
          notificarTienda({
            titulo: 'Saldo a Favor actualizado',
            mensaje: `Nuevo disponible: ${dinero(saldoNuevo)}`,
            tipo: saldoNuevo > saldoPrevio ? 'exito' : 'marca',
            icono: 'check',
            duracion: 3400
          });
        }
      } catch (_) {}
    }

    sincronizarRef.current = sincronizarConSupabase;
    refrescarCuentaClienteRef.current = refrescarCuentaClienteEnVivo;
    refrescarMarketingRef.current = cargarMarketingPublicoEnVivo;
    sincronizarConSupabase();

    return () => {
      pasosObserver?.disconnect();
      clearInterval(bannerTimer);
      clearTimeout(busquedaTimer);
      clearTimeout(timerHidratarBusqueda);
      if (timerCerrarCuenta) clearTimeout(timerCerrarCuenta);
      if (timerCerrarPago) clearTimeout(timerCerrarPago);
      if (timerTransicionCatRef.current) {
        clearTimeout(timerTransicionCatRef.current);
        timerTransicionCatRef.current = null;
      }
      if (timerBarraProgresoRef.current) {
        clearTimeout(timerBarraProgresoRef.current);
        timerBarraProgresoRef.current = null;
      }
      if (timerScrollCatRef.current) {
        clearTimeout(timerScrollCatRef.current);
        timerScrollCatRef.current = null;
      }
      if (timerFavPopRef.current) {
        clearTimeout(timerFavPopRef.current);
        timerFavPopRef.current = null;
      }
      if (timerCartPopRef.current) {
        clearTimeout(timerCartPopRef.current);
        timerCartPopRef.current = null;
      }
      if (timerFailsafeNavRef.current) {
        clearTimeout(timerFailsafeNavRef.current);
        timerFailsafeNavRef.current = null;
      }
      if (timerEntradaRutaRef.current) {
        clearTimeout(timerEntradaRutaRef.current);
        timerEntradaRutaRef.current = null;
      }
      redirigiendoPlusRef.current = false;
      actualizarNavRef.current = null;
      timersAgregarTarjeta.forEach(({ timer }) => clearTimeout(timer));
      timersAgregarTarjeta.clear();
      timersEliminarItem.forEach(t => clearTimeout(t));
      timersEliminarItem.clear();
      timersAnimCarrito.forEach(t => clearTimeout(t));
      timersAnimCarrito.clear();
      detenerIntervaloMensajes();
      detenerIntervaloStock();
      mensajesDiferidosPorPago = null;
      contextoSustitucion = null;
      refrescoMensajesEnVueloRef.current = false;
      stockEnVueloRef.current = false;
      try {
        canalSyncReabastecimiento?.close();
      } catch (_) {}
      canalSyncReabastecimiento = null;
      ac.abort();
      sincronizarRef.current = null;
      refrescarCuentaClienteRef.current = null;
      refrescarMarketingRef.current = null;
    };
  }, [esVistaCandyPlus, esVistaCuenta, esVistaExterna]);

  // Suscripción Supabase Realtime + BroadcastChannel (mismo navegador) + respaldo por temporizador (30 s):
  // Por qué: refleja sin recargar la página (F5) cualquier alta, edición, reordenamiento o eliminación
  // de fotografías, precios, stock PEPS, temporadas o banners publicados desde SIGE Candy.
  // El debounce de 180 ms agrupa escrituras multi-fila de galerías (DELETE + INSERT 1..N + UPDATE)
  // en una sola recarga limpia sin parpadeos intermedios.
  useEffect(() => {
    const supabase = createClient();
    let timerDebounce = null;
    let timerDebounceCuenta = null;
    let timerDebounceMarketing = null;
    let canalBroadcast = null;
    let canalBroadcastCuenta = null;
    let canalBroadcastMarketing = null;

    const dispararSync = () => {
      if (timerDebounce) clearTimeout(timerDebounce);
      timerDebounce = setTimeout(() => {
        timerDebounce = null;
        if (sincronizarRef.current) sincronizarRef.current();
        if (refrescarMarketingRef.current) refrescarMarketingRef.current();
      }, 180);
    };

    const dispararSyncMarketing = () => {
      if (timerDebounceMarketing) clearTimeout(timerDebounceMarketing);
      timerDebounceMarketing = setTimeout(() => {
        timerDebounceMarketing = null;
        if (refrescarMarketingRef.current) refrescarMarketingRef.current();
      }, 120);
    };

    const dispararSyncCuenta = (inmediato = false) => {
      if (timerDebounceCuenta) clearTimeout(timerDebounceCuenta);
      timerDebounceCuenta = setTimeout(
        () => {
          timerDebounceCuenta = null;
          if (refrescarCuentaClienteRef.current) refrescarCuentaClienteRef.current();
        },
        inmediato ? 60 : 180
      );
    };

    const canalRealtime = supabase
      .channel('cambios-erp-tienda')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_productos' }, () => dispararSync())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_producto_imagenes' }, () => dispararSync())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_promociones_banners' }, () => dispararSync())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_temporadas' }, () => dispararSync())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_cupones' }, () => dispararSyncMarketing())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_recetas' }, () => dispararSyncMarketing())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_plantillas_aguinaldo' }, () => dispararSyncMarketing())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_clientes' }, () => dispararSyncCuenta())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_movimientos_saldo' }, () => dispararSyncCuenta())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_config_clientes' }, () => dispararSyncCuenta())
      .subscribe((status) => {
        console.log('[TiendaCandy Realtime]:', status);
      });

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        canalBroadcast = new BroadcastChannel(CANAL_SYNC_CATALOGO);
        canalBroadcast.onmessage = () => dispararSync();
        canalBroadcastCuenta = new BroadcastChannel(CANAL_SYNC_CUENTA_CLIENTE);
        canalBroadcastCuenta.onmessage = () => dispararSyncCuenta(true);
        canalBroadcastMarketing = new BroadcastChannel(CANAL_SYNC_MARKETING);
        canalBroadcastMarketing.onmessage = () => dispararSyncMarketing();
      }
    } catch (_) {}

    const verificadorVigenciaTimer = setInterval(dispararSync, 30000);
    let ultimoSyncFoco = 0;
    const alVolverAPestana = () => {
      if (document.visibilityState !== 'visible') return;
      const ahora = Date.now();
      if (ahora - ultimoSyncFoco < 1500) return;
      ultimoSyncFoco = ahora;
      dispararSync();
      dispararSyncCuenta(true);
      dispararSyncMarketing();
    };
    document.addEventListener('visibilitychange', alVolverAPestana);
    window.addEventListener('focus', alVolverAPestana);

    return () => {
      if (timerDebounce) clearTimeout(timerDebounce);
      if (timerDebounceCuenta) clearTimeout(timerDebounceCuenta);
      if (timerDebounceMarketing) clearTimeout(timerDebounceMarketing);
      clearInterval(verificadorVigenciaTimer);
      document.removeEventListener('visibilitychange', alVolverAPestana);
      window.removeEventListener('focus', alVolverAPestana);
      try {
        canalBroadcast?.close();
        canalBroadcastCuenta?.close();
        canalBroadcastMarketing?.close();
      } catch (_) {}
      supabase.removeChannel(canalRealtime);
    };
  }, []);

  return (
    <>
      <a className="skip" href="#principal">Saltar al contenido</a>

      {/* CINTA DE AVISOS */}
      <div className="cinta" aria-label="Avisos de la tienda">
        <div className="cinta__pista">
          <div className="cinta__grupo">
            <span><b>Envío a domicilio</b> en la ciudad de Puebla</span><i aria-hidden="true">✳</i>
            <span><b>5% de descuento</b> desde 5 piezas del mismo producto</span><i aria-hidden="true">✳</i>
            <span><b>Paga con tarjeta</b>, transferencia o efectivo</span><i aria-hidden="true">✳</i>
            <span><b>12 sucursales</b> en Puebla</span><i aria-hidden="true">✳</i>
            <span>Surtimos tu negocio, tu fiesta y tu piñata</span><i aria-hidden="true">✳</i>
            <span><b>Desde 1974</b> endulzando Puebla</span><i aria-hidden="true">✳</i>
          </div>
          <div className="cinta__grupo" aria-hidden="true">
            <span><b>Envío a domicilio</b> en la ciudad de Puebla</span><i>✳</i>
            <span><b>5% de descuento</b> desde 5 piezas del mismo producto</span><i>✳</i>
            <span><b>Paga con tarjeta</b>, transferencia o efectivo</span><i>✳</i>
            <span><b>12 sucursales</b> en Puebla</span><i>✳</i>
            <span>Surtimos tu negocio, tu fiesta y tu piñata</span><i>✳</i>
            <span><b>Desde 1974</b> endulzando Puebla</span><i>✳</i>
          </div>
        </div>
      </div>

      {/* ENCABEZADO */}
      <header className="head">
        <div className="head__in">
          <Link
            href="/"
            className="logo"
            data-ir-inicio="1"
            aria-label="Dulcerías Candy, inicio"
            title="Ir al inicio"
          >
            <img
              src="/img/LOGO%20CANDY.png"
              alt="Dulcerías Candy"
              onError={(e) => { e.currentTarget.src = '/img/ICONO.png'; }}
            />
          </Link>

          <div className="buscador">
            <form
              className="buscador__caja"
              id="form-busqueda"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                confirmarBusquedaReact(queryBusqueda);
              }}
            >
              <label className="sr" htmlFor="q">Buscar productos</label>
              <input
                ref={inputBusquedaRef}
                type="search"
                id="q"
                value={queryBusqueda}
                onChange={handleInputBusquedaChange}
                onFocus={abrirSugReact}
                onKeyDown={handleKeyDownBusqueda}
                placeholder="Buscar gomitas, chocolates, mazapán, piñatas…"
                autoComplete="off"
                role="combobox"
                aria-expanded={sugAbierto}
                aria-controls="sugerencias"
                aria-autocomplete="list"
                aria-activedescendant={
                  sugAbierto && sugIndiceActivo >= 0 && resultadoSugerencias.opcionesTeclado[sugIndiceActivo]
                    ? resultadoSugerencias.opcionesTeclado[sugIndiceActivo].id
                    : undefined
                }
              />
              <button
                type="button"
                className={`buscador__limpiar${queryBusqueda.length > 0 ? ' visible' : ''}`}
                id="btn-limpiar-q"
                aria-label="Limpiar búsqueda"
                aria-hidden={queryBusqueda.length === 0}
                tabIndex={queryBusqueda.length > 0 ? 0 : -1}
                onClick={handleLimpiarBusquedaReact}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" strokeWidth="2.2" strokeLinecap="round" />
                  <line x1="6" y1="6" x2="18" y2="18" strokeWidth="2.2" strokeLinecap="round" />
                </svg>
              </button>
              <button type="submit" className="buscador__btn" aria-label="Buscar">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="11" cy="11" r="6.8" strokeWidth="2.2" />
                  <path d="M16.2 16.2L20.5 20.5" strokeWidth="2.2" strokeLinecap="round" />
                </svg>
              </button>
            </form>
            <div
              ref={sugPanelRef}
              className={`sug${sugAbierto ? ' on' : ''}`}
              id="sugerencias"
              role="listbox"
              aria-label="Sugerencias de búsqueda"
            >
              <div
                key={
                  resultadoSugerencias.modo === 'vacio'
                    ? 'vacio'
                    : resultadoSugerencias.productosTop.length > 0 || resultadoSugerencias.facetas.length > 0
                      ? 'resultados'
                      : 'sin-resultados'
                }
                className="sug__body"
              >
              {resultadoSugerencias.modo === 'vacio' ? (
                <>
                  {resultadoSugerencias.recientes.length > 0 && (
                    <div className="sug__sec">
                      <div className="sug__head">
                        <p className="sug__t">Búsquedas recientes</p>
                        <button
                          type="button"
                          className="sug__borrar-todo"
                          onClick={(e) => {
                            e.stopPropagation();
                            borrarTodosRecientesReact();
                            inputBusquedaRef.current?.focus({ preventScroll: true });
                          }}
                        >
                          Borrar todo
                        </button>
                      </div>
                      <div className="sug__rec-lista">
                        {resultadoSugerencias.recientes.map((rec, idx) => {
                          const optId = `sug-opt-rec-${idx}`;
                          const optIdx = resultadoSugerencias.opcionesTeclado.findIndex(o => o.id === optId);
                          const activo = optIdx >= 0 && sugIndiceActivo === optIdx;
                          return (
                            <div
                              key={optId}
                              className={`sug__rec-row${activo ? ' on' : ''}`}
                              onMouseEnter={() => setSugIndiceActivo(optIdx)}
                            >
                              <button
                                id={optId}
                                type="button"
                                role="option"
                                aria-selected={activo}
                                className="sug__rec-btn"
                                onClick={() => confirmarBusquedaReact(rec)}
                              >
                                <svg className="sug__rec-ico" viewBox="0 0 24 24" aria-hidden="true">
                                  <circle cx="12" cy="12" r="9" strokeWidth="1.85" />
                                  <path d="M12 7.5v4.8l3 1.8" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
                                </svg>
                                <span>{rec}</span>
                              </button>
                              <button
                                type="button"
                                className="sug__rec-del"
                                aria-label={`Eliminar ${rec} de búsquedas recientes`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  eliminarRecienteReact(normalizarTexto(rec));
                                  inputBusquedaRef.current?.focus({ preventScroll: true });
                                }}
                              >
                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                  <line x1="18" y1="6" x2="6" y2="18" strokeWidth="2.1" strokeLinecap="round" />
                                  <line x1="6" y1="6" x2="18" y2="18" strokeWidth="2.1" strokeLinecap="round" />
                                </svg>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {resultadoSugerencias.frecuentes.length > 0 && (
                    <div className="sug__sec">
                      <div className="sug__head">
                        <p className="sug__t">Búsquedas frecuentes</p>
                      </div>
                      <div className="sug__chips">
                        {resultadoSugerencias.frecuentes.map((frec, idx) => {
                          const optId = `sug-opt-frec-${idx}`;
                          const optIdx = resultadoSugerencias.opcionesTeclado.findIndex(o => o.id === optId);
                          const activo = optIdx >= 0 && sugIndiceActivo === optIdx;
                          return (
                            <button
                              key={optId}
                              id={optId}
                              type="button"
                              role="option"
                              aria-selected={activo}
                              className={`sug__chip${activo ? ' on' : ''}`}
                              onMouseEnter={() => setSugIndiceActivo(optIdx)}
                              onClick={() => confirmarBusquedaReact(frec)}
                            >
                              <svg className="sug__chip-ico" viewBox="0 0 24 24" aria-hidden="true">
                                <circle cx="11" cy="11" r="6.5" strokeWidth="2" />
                                <path d="M16 16l4 4" strokeWidth="2" strokeLinecap="round" />
                              </svg>
                              <span>{frec}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  {resultadoSugerencias.sugerencia && resultadoSugerencias.total > 0 && (
                    <div className="sug__didyoumean">
                      <svg className="sug__didyoumean-ico" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                        <path d="M19 16l.85 2.15L22 19l-2.15.85L19 22l-.85-2.15L16 19l2.15-.85L19 16z" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      <span className="sug__didyoumean-txt">
                        ¿Quisiste decir{' '}
                        <button
                          id="sug-opt-dym"
                          type="button"
                          role="option"
                          aria-selected={
                            resultadoSugerencias.opcionesTeclado[sugIndiceActivo]?.id === 'sug-opt-dym'
                          }
                          className={`sug__didyoumean-btn${
                            resultadoSugerencias.opcionesTeclado[sugIndiceActivo]?.id === 'sug-opt-dym' ? ' on' : ''
                          }`}
                          onMouseEnter={() => {
                            const idx = resultadoSugerencias.opcionesTeclado.findIndex(o => o.id === 'sug-opt-dym');
                            if (idx >= 0) setSugIndiceActivo(idx);
                          }}
                          onClick={() => aplicarSugerenciaBorradorReact(resultadoSugerencias.sugerencia)}
                        >
                          {resultadoSugerencias.sugerencia}
                        </button>
                        ?
                      </span>
                    </div>
                  )}

                  {resultadoSugerencias.facetas.length > 0 && (
                    <div className="sug__sec">
                      <div className="sug__head">
                        <p className="sug__t">Categorías y marcas</p>
                      </div>
                      <div className="sug__facetas">
                        {resultadoSugerencias.facetas.map((fac, idx) => {
                          const optId = `sug-opt-fac-${idx}`;
                          const optIdx = resultadoSugerencias.opcionesTeclado.findIndex(o => o.id === optId);
                          const activo = optIdx >= 0 && sugIndiceActivo === optIdx;
                          return (
                            <button
                              key={`${fac.tipo}-${fac.id}`}
                              id={optId}
                              type="button"
                              role="option"
                              aria-selected={activo}
                              className={`sug__faceta${activo ? ' on' : ''}`}
                              onMouseEnter={() => setSugIndiceActivo(optIdx)}
                              onClick={() => seleccionarFacetaSugReact(fac)}
                            >
                              <span
                                className="sug__faceta-dot"
                                style={{ backgroundColor: fac.color }}
                                aria-hidden="true"
                              />
                              <span className="sug__faceta-nom">{fac.nombre}</span>
                              <span className="sug__faceta-tipo">
                                {fac.tipo === 'categoria' ? 'Categoría' : 'Marca'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {resultadoSugerencias.productosTop.length > 0 ? (
                    <div className="sug__sec">
                      <div className="sug__head">
                        <p className="sug__t">Productos sugeridos</p>
                      </div>
                      <div className="sug__lista">
                        {resultadoSugerencias.productosTop.map((p, idx) => {
                          const optId = `sug-opt-prod-${idx}`;
                          const optIdx = resultadoSugerencias.opcionesTeclado.findIndex(o => o.id === optId);
                          const activo = optIdx >= 0 && sugIndiceActivo === optIdx;
                          const agotado = p.activoWeb === false || (p.stock !== undefined && p.stock <= 0);
                          const estSug = obtenerEstadoStock(agotado ? 0 : p.stock);
                          const tieneRebaja = !agotado && Boolean(p.antes && p.antes > p.precio);
                          const meta = [p.marca || resultadoSugerencias.obtenerNombreCat(p.cat), p.unidad]
                            .filter(Boolean)
                            .join(' · ');
                          return (
                            <button
                              key={p.id}
                              id={optId}
                              type="button"
                              role="option"
                              aria-selected={activo}
                              className={`sug__it${activo ? ' on' : ''}`}
                              onMouseEnter={() => setSugIndiceActivo(optIdx)}
                              onClick={() => seleccionarProductoSugReact(p)}
                            >
                              <span className="sug__thumb">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={resolverImgBusqueda(p, datosBusqueda.categorias)}
                                  alt=""
                                  loading="lazy"
                                  onError={(e) => { e.currentTarget.src = '/img/ICONO.png'; }}
                                />
                              </span>
                              <span className="sug__it-info">
                                <span className="sug__n">
                                  {segmentarResaltado(p.nombre, resultadoSugerencias.qTrim).map((seg, sIdx) =>
                                    seg.resaltado ? (
                                      <mark key={sIdx} className="sug__hl">{seg.texto}</mark>
                                    ) : (
                                      <span key={sIdx}>{seg.texto}</span>
                                    )
                                  )}
                                </span>
                                <span className="sug__c">{meta}</span>
                              </span>
                              <span className="sug__it-der">
                                <span className="sug__p">{formatearPrecioBusqueda(p.precio)}</span>
                                {agotado ? (
                                  <span className="sug__badge sug__badge--agotado">Agotado</span>
                                ) : estSug.esBajo ? (
                                  <span className="sug__badge sug__badge--bajo">
                                    <i className="stock-bajo-dot" aria-hidden="true" />
                                    {estSug.etiquetaCorta}
                                  </span>
                                ) : tieneRebaja ? (
                                  <span className="sug__badge sug__badge--off">Rebaja</span>
                                ) : null}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="sug__pie">
                        <button
                          id="sug-opt-ver-todos"
                          type="button"
                          role="option"
                          aria-selected={
                            resultadoSugerencias.opcionesTeclado[sugIndiceActivo]?.id === 'sug-opt-ver-todos'
                          }
                          className={`sug__ver-todos${
                            resultadoSugerencias.opcionesTeclado[sugIndiceActivo]?.id === 'sug-opt-ver-todos' ? ' on' : ''
                          }`}
                          onMouseEnter={() => {
                            const idx = resultadoSugerencias.opcionesTeclado.findIndex(o => o.id === 'sug-opt-ver-todos');
                            if (idx >= 0) setSugIndiceActivo(idx);
                          }}
                          onClick={() => confirmarBusquedaReact(resultadoSugerencias.qTrim)}
                        >
                          <span className="sug__ver-txt">
                            {resultadoSugerencias.total === 1 ? (
                              <>Ver <strong>1</strong> resultado para «<strong>{resultadoSugerencias.qTrim}</strong>»</>
                            ) : (
                              <>Ver los <strong>{resultadoSugerencias.total}</strong> resultados para «<strong>{resultadoSugerencias.qTrim}</strong>»</>
                            )}
                          </span>
                          <svg className="sug__ver-ico" viewBox="0 0 24 24" aria-hidden="true">
                            <polyline points="9 18 15 12 9 6" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="sug__sec">
                      <p className="sug__nada">
                        No encontramos resultados para “{resultadoSugerencias.qTrim}”. Prueba revisando la ortografía o elige una búsqueda frecuente.
                      </p>
                      {resultadoSugerencias.sugerencia && (
                        <div className="sug__didyoumean sug__didyoumean--vacio">
                          <svg className="sug__didyoumean-ico" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <path d="M19 16l.85 2.15L22 19l-2.15.85L19 22l-.85-2.15L16 19l2.15-.85L19 16z" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                          <span className="sug__didyoumean-txt">
                            ¿Quisiste decir{' '}
                            <button
                              id="sug-opt-dym"
                              type="button"
                              role="option"
                              aria-selected={
                                resultadoSugerencias.opcionesTeclado[sugIndiceActivo]?.id === 'sug-opt-dym'
                              }
                              className={`sug__didyoumean-btn${
                                resultadoSugerencias.opcionesTeclado[sugIndiceActivo]?.id === 'sug-opt-dym' ? ' on' : ''
                              }`}
                              onMouseEnter={() => {
                                const idx = resultadoSugerencias.opcionesTeclado.findIndex(o => o.id === 'sug-opt-dym');
                                if (idx >= 0) setSugIndiceActivo(idx);
                              }}
                              onClick={() => aplicarSugerenciaBorradorReact(resultadoSugerencias.sugerencia)}
                            >
                              {resultadoSugerencias.sugerencia}
                            </button>
                            ?
                          </span>
                        </div>
                      )}
                      {resultadoSugerencias.frecuentes.length > 0 && (
                        <div className="sug__sec">
                          <div className="sug__head">
                            <p className="sug__t">Búsquedas frecuentes</p>
                          </div>
                          <div className="sug__chips">
                            {resultadoSugerencias.frecuentes.map((frec, idx) => {
                              const optId = `sug-opt-frec-${idx}`;
                              const optIdx = resultadoSugerencias.opcionesTeclado.findIndex(o => o.id === optId);
                              const activo = optIdx >= 0 && sugIndiceActivo === optIdx;
                              return (
                                <button
                                  key={optId}
                                  id={optId}
                                  type="button"
                                  role="option"
                                  aria-selected={activo}
                                  className={`sug__chip${activo ? ' on' : ''}`}
                                  onMouseEnter={() => setSugIndiceActivo(optIdx)}
                                  onClick={() => confirmarBusquedaReact(frec)}
                                >
                                  <svg className="sug__chip-ico" viewBox="0 0 24 24" aria-hidden="true">
                                    <circle cx="11" cy="11" r="6.5" strokeWidth="2" />
                                    <path d="M16 16l4 4" strokeWidth="2" strokeLinecap="round" />
                                  </svg>
                                  <span>{frec}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
              </div>
            </div>
          </div>

          <div className="head__acc">
            <a className="acc" id="wa-head" href="#" target="_blank" rel="noopener">
              <svg className="ico-wa" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51a12.8 12.8 0 0 0-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884a9.82 9.82 0 0 1 6.988 2.896 9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893A11.821 11.821 0 0 0 20.465 3.488"/></svg>
              <span className="acc__txt"><small>¿Dudas?</small><b>Escríbenos</b></span>
            </a>

           <button
              type="button"
              className="acc acc--fav"
              id="abrir-tus-productos"
              aria-label="Mis favoritos y tus productos"
            >
              <span className="acc__ico" aria-hidden="true">
                <svg className="ico-heart" viewBox="0 0 24 24"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
                <b className="acc__n" id="fav-head-n" hidden>0</b>
              </span>
              <span className="acc__txt"><small>Mis favoritos</small><b>Tus productos</b></span>
            </button>

            <div className="cuenta-menu-wrap" style={{ position: 'relative' }}>
              <button
                className="acc"
                id="abrir-cuenta"
                aria-haspopup="menu"
                aria-expanded="false"
                aria-label="Iniciar sesión o crear cuenta"
              >
                <span className="acc__avatar-wrap">
                  <svg className="ico-user" id="cuenta-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a5 5 0 100-10 5 5 0 000 10zm0 2c-4.4 0-8 2.24-8 5v3h16v-3c0-2.76-3.6-5-8-5z"/></svg>
                  <span className="acc__avatar" id="cuenta-avatar" aria-hidden="true" hidden></span>
                  <b className="acc__msg-badge" id="cuenta-msg-badge" aria-label="Mensajes sin leer" hidden>0</b>
                </span>
                <span className="acc__txt"><small id="cuenta-saludo">Hola, inicia sesión</small><b>Mi cuenta</b></span>
              </button>

              <div className="cuenta-dd" id="cuenta-dropdown" role="menu" hidden>
                <button type="button" className="cuenta-dd__it" data-cuenta-sec="pedidos" role="menuitem">
                  <svg className="cuenta-dd__svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" y1="22.08" x2="12" y2="12" /></svg>
                  <span>Pedidos</span>
                </button>

                <button type="button" className="cuenta-dd__it" data-cuenta-sec="mensajes" role="menuitem">
                  <svg className="cuenta-dd__svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" /><polyline points="22,6 12,13 2,6" /></svg>
                  <span>Mensajes</span>
                  <b id="dd-msg-txt" className="cuenta-dd__fav" hidden>0</b>
                </button>

                <button type="button" className="cuenta-dd__it" data-cuenta-sec="favoritos" role="menuitem">
                  <svg className="cuenta-dd__svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" /></svg>
                  <span>Listas y favoritos</span>
                  <b id="dd-fav-txt" className="cuenta-dd__fav" hidden>0</b>
                </button>

                <button type="button" className="cuenta-dd__it" data-cuenta-sec="plus" role="menuitem">
                  <svg className="cuenta-dd__svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" /></svg>
                  <span>Candy Plus</span>
                </button>

                <button type="button" className="cuenta-dd__it" data-cuenta-sec="saldo" role="menuitem">
                  <svg className="cuenta-dd__svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="2.5" /><path d="M16 10h6v4h-6a2 2 0 0 1 0-4z" /></svg>
                  <span>Saldo a Favor</span>
                  <b id="dd-saldo-txt" className="cuenta-dd__saldo">$0.00</b>
                </button>

                <button type="button" className="cuenta-dd__it" data-cuenta-sec="inicio" role="menuitem">
                  <svg className="cuenta-dd__svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
                  <span>Mi cuenta</span>
                </button>

                <a id="wa-dd-ayuda" className="cuenta-dd__it" href="#" target="_blank" rel="noopener noreferrer" role="menuitem">
                  <svg className="cuenta-dd__svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>
                  <span>Ayuda</span>
                </a>

                <div className="cuenta-dd__sep" />

                <button type="button" id="dd-salir" className="cuenta-dd__it cuenta-dd__it--salir" role="menuitem">
                  <svg className="cuenta-dd__svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></svg>
                  <span>Cerrar sesión</span>
                </button>
              </div>
            </div>

            <button
              type="button"
              className="acc acc--cart"
              id="abrir-carrito"
              aria-label="Mi carrito"
              title="Mi carrito"
            >
              <span className="acc__ico" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M7 4h-3v2h2l2.6 8.6a2 2 0 001.9 1.4h7.4a2 2 0 001.9-1.4L22 8H7.3L7 4zm2.5 15a1.5 1.5 0 100 3 1.5 1.5 0 000-3zm8 0a1.5 1.5 0 100 3 1.5 1.5 0 000-3z"/></svg>
                <b className="acc__n" id="cart-n">0</b>
              </span>
              <span className="acc__txt"><small>Mi carrito</small><b id="cart-total-head">$0.00</b></span>
            </button>

            <button className="burger" id="burger" aria-label="Abrir menú" aria-expanded="false" aria-controls="catnav">
              <span></span><span></span><span></span>
            </button>
          </div>
        </div>
      </header>

      <nav className="catnav" id="catnav" aria-label="Categorías">
        <div className="catnav__wrap">
          <div className="catnav__dd-wrap">
            <button
              type="button"
              className="catnav__trigger"
              id="catnav-dd-btn"
              aria-expanded="false"
              aria-haspopup="menu"
              aria-controls="catnav-dd-panel"
            >
              <svg className="catnav__trigger-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
                <rect x="14" y="14" width="7" height="7" rx="1.5" />
              </svg>
              <span>Categorías</span>
              <svg className="catnav__trigger-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            <div className="catnav__dd" id="catnav-dd-panel" role="menu" aria-label="Todas las categorías"></div>
          </div>

          <span className="catnav__sep" aria-hidden="true"></span>
          <div className="catnav__in" id="catnav-links"></div>
        </div>
        <div className="catnav__progreso" id="catnav-progreso" aria-hidden="true"><span></span></div>
      </nav>
      <div className="catnav__overlay" id="catnav-overlay" aria-hidden="true"></div>

      <main id="principal">
        <div id="vista-tienda" hidden={esVistaExterna}>
          <section className="portada" aria-label="Promociones">
            <div className="banners">
              <div className="banners__viewport" id="banners"></div>
              <button className="banners__nav banners__nav--prev" id="banner-prev" aria-label="Anterior">‹</button>
              <button className="banners__nav banners__nav--next" id="banner-next" aria-label="Siguiente">›</button>
              <div className="banners__dots" id="banner-dots"></div>
            </div>
          </section>

          <div className="banda banda--crema">
            <section className="marcas" aria-label="Marcas que manejamos">
              <p className="marcas__t">Manejamos las mejores marcas</p>
              <div className="marcas__viewport"><div className="marcas__pista" id="marcas"></div></div>
            </section>

            <section className="estante" aria-labelledby="e1">
              <div className="estante__head">
                <h2 id="e1">Los más vendidos</h2>
                <button type="button" className="accion-vertodo accion-vertodo--der" data-ir-cat="todos">
                  <span>Ver todo</span>
                  <svg className="accion-vertodo__ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              </div>
              <div className="estante__wrap">
                <button className="estante__nav estante__nav--prev" data-scroll="e-top" data-dir="-1" aria-label="Anterior">‹</button>
                <div className="estante__pista" id="e-top"></div>
                <button className="estante__nav estante__nav--next" data-scroll="e-top" data-dir="1" aria-label="Siguiente">›</button>
              </div>
            </section>
          </div>

          <div className="banda banda--lavanda">
            <section className="pasos" id="como-comprar">
              <div className="centrado">
                <p className="antetitulo">
                  <svg className="antetitulo__ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" /><line x1="3" y1="6" x2="21" y2="6" /><path d="M16 10a4 4 0 0 1-8 0" />
                  </svg>
                  <span>Sin complicaciones</span>
                </p><br />
                <h2 className="titulo">Comprar aquí es fácil</h2>
                <p className="subtitulo">Cuatro pasos y tu pedido queda pagado y apartado.</p>
              </div>
              <ol className="pasos__lista">
                <li className="paso" data-n="1" style={{ '--c': '#EC008C' }}>
                  <span className="paso__n">Paso 01</span>
                  <span className="paso__ico" aria-hidden="true">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                  </span>
                  <h3>Busca lo que necesitas</h3>
                  <p>Explora desde Categorías por producto o marca, o usa el buscador de arriba.</p>
                </li>
                <li className="paso" data-n="2" style={{ '--c': '#0085CA' }}>
                  <span className="paso__n">Paso 02</span>
                  <span className="paso__ico" aria-hidden="true">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" /><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
                    </svg>
                  </span>
                  <h3>Agrégalo a tu carrito</h3>
                  <p>Ajusta cantidades. Desde 5 piezas del mismo producto baja 5%.</p>
                </li>
                <li className="paso" data-n="3" style={{ '--c': '#00A650' }}>
                  <span className="paso__n">Paso 03</span>
                  <span className="paso__ico" aria-hidden="true">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="2" y="5" width="20" height="14" rx="2" /><line x1="2" y1="10" x2="22" y2="10" />
                    </svg>
                  </span>
                  <h3>Paga seguro</h3>
                  <p>Con tarjeta de crédito o débito, transferencia SPEI o efectivo al recoger.</p>
                </li>
                <li className="paso" data-n="4" style={{ '--c': '#F7941D' }}>
                  <span className="paso__n">Paso 04</span>
                  <span className="paso__ico" aria-hidden="true">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" y1="22.08" x2="12" y2="12" />
                    </svg>
                  </span>
                  <h3>Recibe o recoge</h3>
                  <p>Te lo llevamos a casa en Puebla o lo recoges en cualquiera de nuestras 8 sucursales de entrega.</p>
                </li>
              </ol>
            </section>

            <div className="sep-seccion" aria-hidden="true"></div>

            <section className="rubros">
              <div className="centrado">
                <p className="antetitulo">
                  <svg className="antetitulo__ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" />
                  </svg>
                  <span>Elige tu antojo</span>
                </p><br />
                <h2 className="titulo">Compra por categoría</h2>
                <p className="subtitulo">Toca una categoría para explorar sus productos al instante.</p>
              </div>
              <div className="rubros__in" id="rubros"></div>
            </section>
          </div>

          <div className="banda banda--blanca">
            <section className="tienda" id="catalogo">
              <nav className="migas" id="migas-catalogo" aria-label="Ubicación">
                <a href="#/" data-ir-cat="todos">Inicio</a><span aria-hidden="true">›</span><span id="migas-cat">Todos los productos</span>
              </nav>

              <div className="cat-cab" id="cat-cabecera"></div>

              <div className="tienda__grid">
                <aside className="filtros" id="filtros" aria-label="Filtros de productos">
                  <button type="button" className="filtros__cerrar" id="filtros-cerrar" aria-label="Cerrar filtros">✕</button>
                  <div className="filtros__head">
                    <svg className="filtros__head-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <line x1="4" y1="6" x2="20" y2="6" />
                      <line x1="7" y1="12" x2="17" y2="12" />
                      <line x1="10" y1="18" x2="14" y2="18" />
                    </svg>
                    <span>Filtros</span>
                  </div>
                  <div className="fbloque"><h3>Precio</h3><ul id="f-precio"></ul></div>
                  <div className="fbloque fbloque--ultimo">
                    <h3>Opciones</h3>
                    <label className="fcheck">
                      <input type="checkbox" className="fcheck__inp" id="f-oferta" />
                      <span className="fcheck__box" aria-hidden="true">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                      </span>
                      <span className="fcheck__txt">Solo con descuento</span>
                    </label>
                    <label className="fcheck">
                      <input type="checkbox" className="fcheck__inp" id="f-nuevo" />
                      <span className="fcheck__box" aria-hidden="true">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                      </span>
                      <span className="fcheck__txt">Solo novedades</span>
                    </label>
                  </div>
                  <button type="button" className="filtros__limpiar" id="f-limpiar" hidden>Limpiar filtros</button>
                </aside>

                <div className="resultados">
                  <div className="barra">
                    <p className="barra__n" id="conteo" role="status"></p>
                    <div className="barra__acc">
                      <button type="button" className="btn btn--fantasma btn--sm" id="abrir-filtros">Filtros</button>
                      <div className="orden-dd" id="orden-wrap">
                        <button
                          type="button"
                          className="orden-dd__btn"
                          id="orden-btn"
                          aria-haspopup="listbox"
                          aria-expanded="false"
                          aria-controls="orden-menu"
                        >
                          <span className="sr">Ordenar por:</span>
                          <span id="orden-lbl">Más relevantes</span>
                          <svg className="orden-dd__chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                        </button>
                        <div className="orden-dd__menu" id="orden-menu" role="listbox" aria-label="Ordenar por">
                          {[
                            { value: 'relevancia', label: 'Más relevantes' },
                            { value: 'menor', label: 'Menor precio' },
                            { value: 'mayor', label: 'Mayor precio' },
                            { value: 'nombre', label: 'Nombre A-Z' }
                          ].map(op => (
                            <button
                              key={op.value}
                              type="button"
                              className="orden-dd__opt"
                              role="option"
                              tabIndex={-1}
                              data-orden={op.value}
                              aria-selected={op.value === 'relevancia' ? 'true' : 'false'}
                            >
                              <span>{op.label}</span>
                              <svg className="orden-dd__chk" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="chips" id="chips-activos"></div>
                  <div className="busqueda-pista" id="busqueda-pista" hidden></div>
                  <div className="rejilla" id="rejilla"></div>

                  <div className="vacio" id="vacio" hidden>
                    <p className="vacio__ico" aria-hidden="true">🔍</p>
                    <h3>No encontramos ese producto</h3>
                    <p>Manejamos más de mil productos en tienda y no todos están en línea todavía.</p>
                    <a className="btn btn--wa" id="wa-nohay" data-wa-cotizar="no_encontrado" href="#" target="_blank" rel="noopener">Preguntar por WhatsApp</a>
                  </div>

                  <nav className="paginas" id="paginas" aria-label="Páginas de resultados"></nav>
                </div>
              </div>
            </section>

            <section className="estante" aria-labelledby="e2">
              <div className="estante__head">
                <h2 id="e2">Con descuento esta semana</h2>
                <button type="button" className="accion-vertodo accion-vertodo--der" data-ir-oferta="1">
                  <span>Ver todo</span>
                  <svg className="accion-vertodo__ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              </div>
              <div className="estante__wrap">
                <button className="estante__nav estante__nav--prev" data-scroll="e-off" data-dir="-1" aria-label="Anterior">‹</button>
                <div className="estante__pista" id="e-off"></div>
                <button className="estante__nav estante__nav--next" data-scroll="e-off" data-dir="1" aria-label="Siguiente">›</button>
              </div>
            </section>
          </div>

          {/* BANDA MENTA: PIÑATA + AGUINALDOS + GARANTÍAS + SUCURSALES + FAQ */}
          <div className="banda banda--menta">
            <div className="sep-seccion sep-seccion--top" aria-hidden="true"></div>

            <section className="pinata" id="pinata">
              <div className="pinata__head">
                <span className="pinata__head-ico" aria-hidden="true">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 2l2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4L12 2z" />
                  </svg>
                </span>
                <h2 className="pinata__head-t">Arma tu piñata y aguinaldos</h2>
              </div>

              <div className="pinata__in">
                <div className="pinata__lado pinata__lado--ctrl">
                  <p className="etiqueta">Herramienta gratis</p>

                  <div className="modos" role="group" aria-label="¿Qué quieres llenar?">
                    <button type="button" className="modo" data-modo="pinata" aria-pressed="true">
                      <svg className="modo__ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                      <span>Piñata</span>
                    </button>
                    <button type="button" className="modo" data-modo="bolsa" aria-pressed="false">
                      <svg className="modo__ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="20 12 20 22 4 22 4 12" />
                        <rect x="2" y="7" width="20" height="5" />
                        <line x1="12" y1="22" x2="12" y2="7" />
                        <path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z" />
                        <path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z" />
                      </svg>
                      <span>Aguinaldos</span>
                    </button>
                  </div>

                  <h3 className="pinata__subt" id="pinata-titulo">Llena tu piñata</h3>
                  <p className="pinata__txt" id="pinata-txt">
                    Toca dulces y míralos caer dentro. Cuando quedes conforme, pásalo a tu pedido o cómpralo de una vez.
                  </p>

                  <div className="pinata__escena">
                    <img
                      src="/img/pinata.png"
                      alt="Piñata de estrella"
                      id="pinata-img"
                      className="pinata__obj"
                      width="220"
                      height="220"
                      onError={(e) => {
                        e.currentTarget.dataset.roto = '1';
                        e.currentTarget.hidden = true;
                        const fb = document.getElementById('pinata-svg-fallback');
                        if (fb) fb.hidden = false;
                      }}
                    />

                    <svg className="pinata__obj pinata__svg-fb" id="pinata-svg-fallback" viewBox="0 0 220 220" role="img" aria-label="Piñata de estrella" hidden>
                      <line x1="110" y1="6" x2="110" y2="32" stroke="rgba(255,255,255,.7)" strokeWidth="3" strokeLinecap="round" />
                      <polygon points="110,24 134,76 190,64 156,110 190,156 134,144 110,196 86,144 30,156 64,110 30,64 86,76" fill="rgba(255,255,255,.16)" stroke="rgba(255,255,255,.92)" strokeWidth="3" strokeLinejoin="round" />
                      <polygon points="110,24 126,64 94,64" fill="#FEDD00" />
                      <polygon points="190,64 154,78 168,100" fill="#EC008C" />
                      <polygon points="190,156 168,120 154,142" fill="#00A650" />
                      <polygon points="110,196 94,156 126,156" fill="#0085CA" />
                      <polygon points="30,156 66,142 52,120" fill="#F7941D" />
                      <polygon points="30,64 52,100 66,78" fill="#EC008C" />
                      <circle cx="110" cy="110" r="36" fill="#EC008C" stroke="rgba(255,255,255,.9)" strokeWidth="3" />
                      <circle cx="110" cy="110" r="22" fill="#FEDD00" />
                      <circle cx="110" cy="110" r="9" fill="#3C1053" />
                    </svg>

                    <svg className="pinata__obj bolsa" id="bolsa-img" viewBox="0 0 200 240" role="img" aria-label="Bolsita de aguinaldo" hidden>
                      <defs>
                        <clipPath id="bolsa-forma">
                          <path d="M72 78C58 98 30 116 28 164C26 206 44 228 100 228C156 228 174 206 172 164C170 116 142 98 128 78Z"/>
                        </clipPath>
                        <pattern id="confites" width="34" height="30" patternUnits="userSpaceOnUse">
                          <rect width="34" height="30" fill="#FFD9EC"/>
                          <circle cx="7" cy="7" r="6" fill="#EC008C"/>
                          <circle cx="24" cy="10" r="5" fill="#FEDD00"/>
                          <rect x="12" y="17" width="12" height="8" rx="3" fill="#0085CA"/>
                          <circle cx="30" cy="25" r="5" fill="#00A650"/>
                          <circle cx="5" cy="24" r="4" fill="#F04E23"/>
                        </pattern>
                      </defs>
                      <path d="M72 80L52 18L74 36L86 10L100 32L114 10L126 36L148 18L128 80Z"
                            fill="rgba(255,255,255,.28)" stroke="rgba(255,255,255,.85)" strokeWidth="2.5" strokeLinejoin="round"/>
                      <g clipPath="url(#bolsa-forma)">
                        <rect id="bolsa-relleno" x="0" y="78" width="200" height="152" fill="url(#confites)"/>
                      </g>
                      <path d="M72 78C58 98 30 116 28 164C26 206 44 228 100 228C156 228 174 206 172 164C170 116 142 98 128 78Z"
                            fill="rgba(255,255,255,.16)" stroke="rgba(255,255,255,.9)" strokeWidth="3"/>
                      <path d="M50 130C42 150 42 180 52 202" fill="none" stroke="rgba(255,255,255,.7)" strokeWidth="5" strokeLinecap="round"/>
                      <path d="M100 80C82 62 60 66 66 82C72 96 92 86 100 80Z" fill="#E4002B"/>
                      <path d="M100 80C118 62 140 66 134 82C128 96 108 86 100 80Z" fill="#E4002B"/>
                      <path d="M96 84L84 116L92 112L96 120Z M104 84L116 116L108 112L104 120Z" fill="#B8001F"/>
                      <rect x="64" y="74" width="72" height="10" rx="5" fill="#E4002B"/>
                      <circle cx="100" cy="80" r="8" fill="#FEDD00"/>
                    </svg>

                    <span className="pinata__n" id="pinata-n" aria-hidden="true">0</span>
                  </div>

                  <p className="pinata__estado" id="pinata-estado" role="status">Todavía está vacía</p>
                  <div className="pinata__barra"><i id="pinata-fill"></i></div>

                  <div className="cuantas" id="bolsa-cuantas" hidden>
                    <label htmlFor="bolsa-n">¿Cuántas bolsitas vas a armar?</label>
                    <div className="cuantas__ctl">
                      <button type="button" data-bolsas="-5" aria-label="Cinco bolsitas menos">−</button>
                      <input type="number" id="bolsa-n" min="1" max="1000" defaultValue={20} inputMode="numeric" />
                      <button type="button" data-bolsas="5" aria-label="Cinco bolsitas más">+</button>
                    </div>
                  </div>

                  <div className="pinata__lista-head" id="pinata-lista-head" hidden>
                    <span className="pinata__lista-tit" id="pinata-lista-titulo">En tu piñata</span>
                    <button type="button" className="pinata__vaciar" id="pinata-vaciar" hidden>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                        <path d="M10 11v6" />
                        <path d="M14 11v6" />
                        <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                      </svg>
                      <span id="pinata-vaciar-txt">Vaciar la piñata</span>
                    </button>
                  </div>

                  <ul className="pinata__lista" id="pinata-lista"></ul>
                  <div className="pinata__resumen" id="bolsa-resumen" hidden></div>

                  <div className="pinata__cta">
                    <button type="button" className="btn btn--primario pinata__btn" id="pinata-add" disabled>
                      <svg className="pinata__btn-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
                        <line x1="3" y1="6" x2="21" y2="6" />
                        <path d="M16 10a4 4 0 0 1-8 0" />
                      </svg>
                      <span>Pasar a mi pedido</span>
                    </button>
                    <button type="button" className="btn btn--amarillo pinata__btn" id="pinata-comprar" disabled>Comprar ahora</button>
                  </div>
                </div>

                <div className="pinata__lado pinata__lado--dulces">
                  <div className="aguinaldo-tpls" id="aguinaldo-plantillas" hidden>
                    <p className="etiqueta">Plantillas recomendadas de aguinaldos</p>
                    <div className="aguinaldo-tpls__grid" id="aguinaldo-plantillas-grid"></div>
                  </div>
                  <p className="etiqueta" id="dulces-tip">Toca un dulce para echarlo</p>
                  <div className="pinata__dulces-wrap">
                    <div className="dulces" id="dulces"></div>
                  </div>
                </div>
              </div>
            </section>

            {/* ══════════ RECETAS INTERACTIVAS CON CARRITO 1 CLIC ══════════ */}
            <section className="recetas-sec" id="recetas" aria-labelledby="recetas-titulo" hidden>
              <div className="recetas-sec__in">
                <header className="recetas-sec__head">
                  <span className="recetas-sec__pill">Recetario Dulcerías Candy</span>
                  <h2 id="recetas-titulo">Ideas y recetas listas para tu mesa de dulces</h2>
                  <p>Cada receta vincula sus dulces con existencias en vivo y sustituye automáticamente cualquier artículo agotado.</p>
                </header>
                <div className="recetas-grid" id="recetas-grid"></div>
              </div>
            </section>

            <section className="garantias" aria-label="Por qué comprarnos">
              <div className="garantias__in">
                <div className="gar" style={{ '--c': '#00A650' }}>
                  <span className="gar__ico" aria-hidden="true">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="1" y="3" width="15" height="13" rx="1" /><polygon points="16 8 20 8 23 11 23 16 16 16 16 8" /><circle cx="5.5" cy="18.5" r="2.5" /><circle cx="18.5" cy="18.5" r="2.5" />
                    </svg>
                  </span>
                  <div className="gar__txt"><b>Envío a domicilio</b><small>Dentro de la ciudad de Puebla</small></div>
                </div>
                <div className="gar" style={{ '--c': '#EC008C' }}>
                  <span className="gar__ico" aria-hidden="true">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><line x1="7" y1="7" x2="7.01" y2="7" />
                    </svg>
                  </span>
                  <div className="gar__txt"><b>5% desde 5 piezas</b><small>Por producto, sin monto mínimo</small></div>
                </div>
                <div className="gar" style={{ '--c': '#0085CA' }}>
                  <span className="gar__ico" aria-hidden="true">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 9l1.5-5h15L21 9" /><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" /><path d="M5 12v8h14v-8" /><path d="M10 20v-5h4v5" />
                    </svg>
                  </span>
                  <div className="gar__txt"><b>12 sucursales</b><small>8 para recoger tu pedido</small></div>
                </div>
                <div className="gar" style={{ '--c': '#F7941D' }}>
                  <span className="gar__ico" aria-hidden="true">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><polyline points="9 12 11 14 15 10" />
                    </svg>
                  </span>
                  <div className="gar__txt"><b>Pago seguro</b><small>Tarjeta, SPEI o efectivo</small></div>
                </div>
              </div>
            </section>

            <div className="sep-seccion" aria-hidden="true"></div>

            <section className="sucursales" id="sucursales">
              <div className="centrado">
                <p className="antetitulo">
                  <svg className="antetitulo__ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" />
                  </svg>
                  <span>Cerca de ti</span>
                </p><br />
                <h2 className="titulo">Dónde estamos</h2>
                <p className="subtitulo">Doce sucursales en Puebla. Todas surten menudeo y mayoreo.</p>
              </div>
              <div className="sucursales__grid">
                <article className="suc">
                  <div className="suc__mapa">
                    <iframe src="https://www.google.com/maps/d/embed?mid=1KMS5gdyd6QrzdtKlLMFcFz3vwW3DQwwE" loading="lazy" title="Sucursales en Central de Abasto" referrerPolicy="no-referrer-when-downgrade"></iframe>
                  </div>
                  <div className="suc__cuerpo">
                    <h3>Central de Abasto</h3>
                    <ul><li>Matriz</li><li>Azúcar</li><li>Chocolate</li><li>Central de Abasto</li><li>Corporativo Candy</li></ul>
                  </div>
                </article>
                <article className="suc">
                  <div className="suc__mapa">
                    <iframe src="https://www.google.com/maps/d/u/0/embed?mid=1DnJ98G6ABRwZpBWsYC3aYUXNx4j0Z2Kv" loading="lazy" title="Sucursales en Centro Histórico" referrerPolicy="no-referrer-when-downgrade"></iframe>
                  </div>
                  <div className="suc__cuerpo">
                    <h3>Centro Histórico</h3>
                    <ul>
                      <li>12 Poniente 114, Junior</li><li>12 Poniente 119</li><li>8 Poniente 318</li>
                      <li>10 Poniente 109</li><li>2 Norte y 8 Oriente</li>
                      <li>14 Poniente 310-B <span className="nueva">Nueva</span></li>
                    </ul>
                  </div>
                </article>
                <article className="suc">
                  <div className="suc__mapa">
                    <iframe src="https://www.google.com/maps/d/embed?mid=1xMw3fhrslNzi7KTvOSpyIG870di8y420" loading="lazy" title="Sucursal Sur de Puebla" referrerPolicy="no-referrer-when-downgrade"></iframe>
                  </div>
                  <div className="suc__cuerpo">
                    <h3>Sur de Puebla</h3>
                    <ul><li>11 Sur 9515, Club de Golf</li></ul>
                  </div>
                </article>
              </div>
            </section>

            <div className="sep-seccion" aria-hidden="true"></div>

            <section className="faq" id="preguntas">
              <div className="centrado">
                <p className="antetitulo">
                  <svg className="antetitulo__ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                  <span>Dudas comunes</span>
                </p><br />
                <h2 className="titulo">Preguntas frecuentes</h2>
              </div>
              <div className="faq__lista">
                <article className="qa">
                  <h3>
                    <button type="button" className="qa__q" aria-expanded="false">
                      <span>¿Cómo funciona el descuento del 5%?</span>
                      <span className="qa__i" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                      </span>
                    </button>
                  </h3>
                  <div className="qa__a"><div className="qa__a-in"><p>Se aplica producto por producto, no sobre el total: si llevas 5 o más piezas del mismo producto, esa línea baja 5%. Puedes tener unos productos con descuento y otros sin él en el mismo pedido.</p></div></div>
                </article>
                <article className="qa">
                  <h3>
                    <button type="button" className="qa__q" aria-expanded="false">
                      <span>¿Hacen envíos?</span>
                      <span className="qa__i" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                      </span>
                    </button>
                  </h3>
                  <div className="qa__a"><div className="qa__a-in"><p>Sí, dentro de la ciudad de Puebla. El envío cuesta $59 sin importar el monto de tu compra y lo ves en el total antes de pagar. Si prefieres, recoge gratis en sucursal. Por ahora el envío a domicilio es solo dentro de la ciudad; si estás fuera, recoge en sucursal o escríbenos.</p></div></div>
                </article>
                <article className="qa">
                  <h3>
                    <button type="button" className="qa__q" aria-expanded="false">
                      <span>¿Cómo puedo pagar?</span>
                      <span className="qa__i" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                      </span>
                    </button>
                  </h3>
                  <div className="qa__a"><div className="qa__a-in"><p>Al finalizar tu compra eliges: tarjeta de crédito o débito (Visa, Mastercard o American Express), transferencia SPEI, o efectivo en la sucursal al recoger tu pedido. El efectivo no está disponible para envíos a domicilio.</p></div></div>
                </article>
                <article className="qa">
                  <h3>
                    <button type="button" className="qa__q" aria-expanded="false">
                      <span>¿Es seguro pagar con tarjeta?</span>
                      <span className="qa__i" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                      </span>
                    </button>
                  </h3>
                  <div className="qa__a"><div className="qa__a-in"><p>Sí. El cobro lo procesa una plataforma de pagos certificada y los datos de tu tarjeta viajan cifrados directo a ella: nosotros nunca vemos ni guardamos el número completo.</p></div></div>
                </article>
                <article className="qa">
                  <h3>
                    <button type="button" className="qa__q" aria-expanded="false">
                      <span>¿Con cuánto tiempo debo pedir?</span>
                      <span className="qa__i" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                      </span>
                    </button>
                  </h3>
                  <div className="qa__a"><div className="qa__a-in"><p>De 24 a 48 horas antes si necesitas envío o es pedido grande para evento. Pedidos chicos para recoger en sucursal casi siempre salen el mismo día.</p></div></div>
                </article>
                <article className="qa">
                  <h3>
                    <button type="button" className="qa__q" aria-expanded="false">
                      <span>¿Arman paquetes para piñata?</span>
                      <span className="qa__i" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                      </span>
                    </button>
                  </h3>
                  <div className="qa__a"><div className="qa__a-in"><p>Sí, y también bolsitas de aguinaldo. Usa la herramienta &ldquo;Llena tu piñata&rdquo; de esta página (tiene modo para aguinaldos) o dinos cuántos niños y qué presupuesto traes, y te armamos el surtido.</p></div></div>
                </article>
              </div>
            </section>
          </div>
        </div>

        <div id="vista-producto" hidden></div>

        {esVistaCandyPlus && !seccionCuenta && (
          <CandyPlusLanding
            configPlus={configPlusEstado}
            verificandoSesion={verificandoSesionPlus}
            usuarioActual={usuarioPlusEstado}
            redirigiendo={redirigiendoPlus}
            onVerMiTarjeta={() => accionesCuentaRef.current.verMiTarjetaPlus?.()}
          />
        )}

        {seccionCuenta && (
          <MiCuentaPanel
            seccion={seccionCuenta}
            onCambiarSeccion={sec => {
              const secNorm = normalizarSeccionCuenta(sec);
              if (esVistaCuenta) {
                setSeccionCuenta(secNorm);
                window.history.replaceState({}, '', `/mi-cuenta?tab=${encodeURIComponent(secNorm)}`);
                return;
              }
              window.location.hash = `#/cuenta/${secNorm}`;
            }}
            onAgregarCarrito={(codigo, nombre, cant) => {
              accionesCuentaRef.current.agregarAlCarrito?.(codigo, nombre, cant);
            }}
            onActualizarUsuario={cli => {
              accionesCuentaRef.current.actualizarUsuario?.(cli);
            }}
            onCerrarSesion={silencioso => {
              accionesCuentaRef.current.cerrarSesion?.(silencioso);
            }}
            onIrATienda={hashDestino => {
              if (esVistaCuenta) {
                const dest = hashDestino && hashDestino.startsWith('#') && hashDestino !== '#/' ? `/${hashDestino}` : '/';
                nextRouterRef.current.push(dest);
                return;
              }
              window.location.hash = hashDestino || '#/';
            }}
          />
        )}
      </main>

      {/* PIE DE PÁGINA */}
      <footer className="pie">
        <div className="pie__cta">
          <div className="pie__cta-in">
            <div className="pie__cta-txt">
              <h2>¿Ya sabes qué quieres?</h2>
              <p>Compra en línea y paga con tarjeta, o escríbenos si tienes dudas.</p>
            </div>
            <div className="pie__cta-btns">
              <a className="pie__cta-btn pie__cta-btn--primario" href="#catalogo">
                <svg className="pie__cta-ico" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 7h12l-1 13H7L6 7z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M9 7V6a3 3 0 0 1 6 0v1" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>Ver el catálogo</span>
                <svg className="pie__cta-ico pie__cta-ico--desliza" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M9 6l6 6-6 6" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </a>
              <a className="pie__cta-btn pie__cta-btn--glass" id="wa-cta" href="#" target="_blank" rel="noopener">
                <svg className="pie__cta-ico pie__cta-ico--wa" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51a12.8 12.8 0 0 0-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884a9.82 9.82 0 0 1 6.988 2.896 9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893A11.821 11.821 0 0 0 20.465 3.488" />
                </svg>
                <span>Escríbenos</span>
              </a>
            </div>
          </div>
        </div>

        <div className="pie__in">
          <div className="pie__col pie__col--marca">
            <span className="pie__logo">
              <img src="/img/LOGO%20CANDY.png" alt="Dulcerías Candy" onError={(e) => { e.currentTarget.src = '/img/ICONO.png'; }} />
            </span>
            <p>Dulces, chocolates y artículos de fiesta en Puebla desde 1974. Surtimos tu negocio, tu fiesta y tu piñata.</p>
            <p className="pie__rotulo">Síguenos</p>
            <div className="pie__redes">
              <a href="https://www.facebook.com/DulceriaCandy" target="_blank" rel="noopener" aria-label="Facebook">
                <svg className="pie__red-ico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M13.5 21v-7.5h2.5l.4-3h-2.9V8.6c0-.87.24-1.46 1.49-1.46H16.6V4.45c-.28-.04-1.24-.12-2.36-.12-2.34 0-3.94 1.43-3.94 4.05V10.5H7.8v3h2.5V21h3.2z" />
                </svg>
                <span>Facebook</span>
              </a>
              <a href="https://www.instagram.com/dulcerias_candy/" target="_blank" rel="noopener" aria-label="Instagram">
                <svg className="pie__red-ico pie__red-ico--linea" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="3" y="3" width="18" height="18" rx="5" strokeWidth="1.9" />
                  <circle cx="12" cy="12" r="4" strokeWidth="1.9" />
                  <circle cx="17.3" cy="6.7" r="1.1" fill="currentColor" stroke="none" />
                </svg>
                <span>Instagram</span>
              </a>
              <a href="https://www.tiktok.com/@dulceriacandyoficial" target="_blank" rel="noopener" aria-label="TikTok">
                <svg className="pie__red-ico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1V8.84a6.33 6.33 0 0 0-.79-.05A6.34 6.34 0 0 0 3.15 15.13 6.34 6.34 0 0 0 9.49 21.47a6.34 6.34 0 0 0 6.34-6.34V8.56a8.27 8.27 0 0 0 4.76 1.5V6.69h-1z" />
                </svg>
                <span>TikTok</span>
              </a>
            </div>
          </div>

          <div className="pie__col">
            <h4>Comprar</h4>
            <div id="pie-cats" className="pie__cats"></div>
          </div>

          <div className="pie__col">
            <h4>Ayuda</h4>
            <a href="#como-comprar">Cómo comprar</a>
            <a href="#preguntas">Preguntas frecuentes</a>
            <a href="#sucursales">Sucursales y horarios</a>
            <a href="#pinata">Piñata y aguinaldos</a>
          </div>

          <div className="pie__col pie__col--contacto">
            <h4>Contacto</h4>
            <a id="wa-pie" href="#" target="_blank" rel="noopener" className="pie__tel">
              <span className="pie__tel-ico" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.58 2.81.7A2 2 0 0 1 22 16.92z" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <span className="pie__tel-txt">
                <b>221 434 9590</b>
                <small>WhatsApp y teléfono</small>
              </span>
            </a>

            <div className="pie__horarios">
              <span className="pie__horarios-ico" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <circle cx="12" cy="12" r="9" strokeWidth="1.8" />
                  <path d="M12 7v5l3 2" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <div className="pie__horarios-txt">
                <p className="pie__horario"><b>Lunes a sábado</b><span>9:00 a 19:00</span></p>
                <p className="pie__horario"><b>Domingo</b><span>9:00 a 19:00</span></p>
              </div>
            </div>
          </div>
        </div>

        <div className="pie__pago">
          <div className="pie__pago-in">
            <div className="pie__pago-grupo">
              <span className="pie__pago-lbl">Formas de pago</span>
              <div className="pie__pago-items" aria-label="Visa, Mastercard, American Express, SPEI y Efectivo">
                <span className="marcas-pago">
                  <span className="mp mp--visa" aria-hidden="true">VISA</span>
                  <span className="mp mp--mc" aria-hidden="true"><i></i><i></i></span>
                  <span className="mp mp--amex" aria-hidden="true">AMEX</span>
                  <span className="mp mp--spei" aria-hidden="true">SPEI</span>
                  <span className="mp mp--efectivo" aria-hidden="true">
                    <svg viewBox="0 0 24 24">
                      <rect x="2.5" y="6" width="19" height="12" rx="2" strokeWidth="1.8" />
                      <circle cx="12" cy="12" r="2.5" strokeWidth="1.8" />
                      <path d="M6 9.5h.01M18 14.5h.01" strokeWidth="2.2" strokeLinecap="round" />
                    </svg>
                    <span>Efectivo</span>
                  </span>
                </span>
              </div>
            </div>

            <div className="pie__pago-grupo">
              <span className="pie__pago-lbl">Entrega</span>
              <div className="pie__pago-items pie__entrega-lista">
                <span className="pie__entrega-item">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M3 7h11v9H3z" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M14 10h4l3 3v3h-7v-6z" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    <circle cx="7.5" cy="17.5" r="1.5" strokeWidth="1.8" />
                    <circle cx="17.5" cy="17.5" r="1.5" strokeWidth="1.8" />
                  </svg>
                  <span>Envío en Puebla</span>
                </span>
                <span className="pie__entrega-dot" aria-hidden="true">·</span>
                <span className="pie__entrega-item">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M3 10l1.5-5h15L21 10" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M4 10h16v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-9z" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M9.5 20v-5h5v5" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>Recoge en 8 sucursales</span>
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="pie__legal">
          <div className="pie__legal-in">
            <p className="pie__copy">© 2026 Dulcerías Candy México · Puebla. Todos los derechos reservados.</p>
            {/* Acceso temporal para desarrollo/pruebas; se puede eliminar sin afectar el centrado del copyright */}
            <a href="/login" className="pie__acceso">Acceso Personal (SIGE Candy)</a>
          </div>
        </div>
      </footer>

      {/* BARRA MÓVIL */}
      <div className="movil" id="movil" hidden>
        <div><b id="movil-n">0 productos</b><span id="movil-total">$0.00</span></div>
        <button type="button" className="btn btn--primario btn--sm" id="movil-abrir" aria-label="Abrir mi carrito" title="Mi carrito">Mi carrito</button>
      </div>

      {/* CARRITO */}
      <div className="velo" id="velo" aria-hidden="true"></div>

      <aside className="carrito" id="carrito" role="dialog" aria-modal="true" aria-labelledby="carrito-t" aria-hidden="true">
        <header className="carrito__head">
          <div className="carrito__head-izq">
            <h2 id="carrito-t">Mi carrito</h2>
            <span className="carrito__badge" id="carrito-piezas-badge" hidden>0 piezas</span>
          </div>
          <button type="button" className="carrito__cerrar" id="carrito-cerrar" aria-label="Cerrar carrito">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" strokeWidth="2.1" strokeLinecap="round" />
              <line x1="6" y1="6" x2="18" y2="18" strokeWidth="2.1" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="carrito__cuerpo">
          <div className="carrito__alerta-stock" id="carrito-alerta-stock" role="alert" hidden></div>
          <ul className="carrito__lista" id="carrito-lista"></ul>
          <div className="carrito__vacio" id="carrito-vacio">
            <div className="carrito__vacio-ico" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <circle cx="9" cy="21" r="1.5" strokeWidth="1.9" />
                <circle cx="20" cy="21" r="1.5" strokeWidth="1.9" />
                <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <h3>Tu carrito está vacío</h3>
            <p>Agrega productos del catálogo y aparecerán aquí.</p>
            <button type="button" className="btn btn--primario" id="carrito-ir">Ver el catálogo</button>
          </div>
        </div>
        <footer className="carrito__pie">
          <div className="fila"><span>Productos</span><span id="c-sub">$0.00</span></div>
          <div className="fila fila--off fila--off-oculta" id="fila-off" aria-hidden="true"><span>Descuento 5%</span><span id="c-off">−$0.00</span></div>
          <div className="fila fila--total"><span>Total</span><span id="c-total">$0.00</span></div>
          <p className="carrito__nota">Envío a domicilio o recoger gratis en sucursal: lo eliges en el siguiente paso.</p>
          <p className="carrito__cuenta" id="carrito-cuenta"></p>
          <button type="button" className="btn btn--primario btn--bloque btn--pagar" id="pagar" disabled>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="4" y="11" width="16" height="10" rx="2.5" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>Ir a pagar</span>
          </button>
          <div className="carrito__pagos">
            <span className="marcas-pago" aria-label="Visa, Mastercard, American Express y SPEI">
              <span className="mp mp--visa" aria-hidden="true">VISA</span>
              <span className="mp mp--mc" aria-hidden="true"><i></i><i></i></span>
              <span className="mp mp--amex" aria-hidden="true">AMEX</span>
              <span className="mp mp--spei" aria-hidden="true">SPEI</span>
            </span>
            <small>o efectivo al recoger</small>
          </div>
        </footer>
      </aside>

      <a className="fab" id="wa-fab" href="#" target="_blank" rel="noopener" aria-label="Escríbenos por WhatsApp">
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51a12.8 12.8 0 0 0-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884a9.82 9.82 0 0 1 6.988 2.896 9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893A11.821 11.821 0 0 0 20.465 3.488"/></svg>
        <span className="fab__globo">¿Dudas? Escríbenos</span>
      </a>

      <TiendaToastHost />

      {/* ══════════ MODAL: SUSTITUIR PRODUCTO AGOTADO EN CARRITO / CHECKOUT ══════════ */}
      <dialog className="sust-modal" id="sustituir-modal" aria-labelledby="sust-t">
        <div className="sust-modal__caja">
          <header className="sust-modal__head">
            <div>
              <span className="sust-modal__eyebrow">Opciones con stock hoy</span>
              <h3 id="sust-t">Sustituir producto agotado</h3>
              <p className="sust-modal__sub" id="sust-sub"></p>
            </div>
            <button type="button" className="carrito__cerrar" data-cerrar-sustituir aria-label="Cerrar sugerencias">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" strokeWidth="2.1" strokeLinecap="round" />
                <line x1="6" y1="6" x2="18" y2="18" strokeWidth="2.1" strokeLinecap="round" />
              </svg>
            </button>
          </header>
          <div className="sust-modal__grid" id="sust-lista"></div>
          <footer className="sust-modal__pie">
            <button type="button" className="btn btn--fantasma" data-cerrar-sustituir>Cerrar</button>
          </footer>
        </div>
      </dialog>

      {/* ══════════ MODAL: MI CUENTA (SUPABASE AUTH + tbl_clientes) ══════════ */}
      <dialog className="cuenta" id="cuenta" aria-labelledby="cuenta-t">
        <div className="cuenta__caja">
          <button type="button" className="cuenta__cerrar" data-cerrar-cuenta aria-label="Cerrar">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" strokeWidth="2.1" strokeLinecap="round" />
              <line x1="6" y1="6" x2="18" y2="18" strokeWidth="2.1" strokeLinecap="round" />
            </svg>
          </button>

          <aside className="cuenta__lado">
            <img className="cuenta__dulce cuenta__dulce--1" src="/img/Gomita.png" alt="" aria-hidden="true" />
            <img className="cuenta__dulce cuenta__dulce--2" src="/img/Paleta.png" alt="" aria-hidden="true" />
            <img className="cuenta__dulce cuenta__dulce--3" src="/img/Chocolate.png" alt="" aria-hidden="true" />
            <img className="cuenta__dulce cuenta__dulce--4" src="/img/Caramelo.png" alt="" aria-hidden="true" />

            <img
              className="cuenta__logo"
              src="/img/LOGO%20CANDY.png"
              alt="Dulcerías Candy"
              onError={(e) => { e.currentTarget.src = '/img/ICONO.png'; }}
            />
            <p className="cuenta__lema">Tu cuenta <span>más dulce</span></p>
            <ul className="cuenta__beneficios">
              <li>
                <span className="cuenta__ben-ico" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
                <span>Pide más rápido: tus datos van solos en cada pedido</span>
              </li>
              <li>
                <span className="cuenta__ben-ico" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <rect x="2" y="5" width="20" height="14" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <line x1="2" y1="10" x2="22" y2="10" strokeWidth="1.9" />
                  </svg>
                </span>
                <span>Paga en segundos con tarjeta o transferencia</span>
              </li>
              <li>
                <span className="cuenta__ben-ico" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <polyline points="20 12 20 22 4 22 4 12" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <rect x="2" y="7" width="20" height="5" rx="1" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <line x1="12" y1="22" x2="12" y2="7" strokeWidth="1.9" />
                    <path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
                <span>Entérate primero de promociones y temporada de aguinaldos</span>
              </li>
            </ul>
          </aside>

          <div className="cuenta__cuerpo">
            <h2 className="cuenta__t" id="cuenta-t">¡Qué gusto verte!</h2>
            <p className="cuenta__sub" id="cuenta-sub"></p>

            <div className="cuenta__tabs" id="cuenta-tabs" data-activa="entrar" role="tablist" aria-label="Acceso">
              <span className="cuenta__tabs-ind" aria-hidden="true"></span>
              <button type="button" role="tab" id="tab-entrar" data-vista="entrar" aria-controls="form-entrar" aria-selected="true">Iniciar sesión</button>
              <button type="button" role="tab" id="tab-crear"  data-vista="crear"  aria-controls="form-crear"  aria-selected="false" tabIndex={-1}>Crear cuenta</button>
            </div>

            <form className="cuenta__form" id="form-entrar" role="tabpanel" aria-labelledby="tab-entrar" noValidate>
              <p className="cuenta__aviso" role="alert" hidden></p>

              <div className="campo">
                <label htmlFor="e-correo">Correo electrónico</label>
                <div className="campo__in">
                  <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="3" y="5" width="18" height="14" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <polyline points="3 7 12 13 21 7" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <input id="e-correo" name="correo" type="email" autoComplete="email" inputMode="email"
                         placeholder="tucorreo@ejemplo.com" data-regla="correo" aria-describedby="e-correo-err" />
                </div>
                <p className="campo__err" id="e-correo-err"></p>
              </div>

              <div className="campo">
                <label htmlFor="e-clave">Contraseña</label>
                <div className="campo__in campo__clave">
                  <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="4" y="11" width="16" height="10" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M8 11V7a4 4 0 0 1 8 0v4" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <input id="e-clave" name="clave" type="password" autoComplete="current-password"
                         placeholder="Tu contraseña" data-regla="clave" aria-describedby="e-clave-err" />
                  <button type="button" className="ver-clave" aria-label="Ver contraseña" aria-pressed="false">
                    <svg className="ver-clave__ico ver-clave__ico--ver" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <circle cx="12" cy="12" r="3" strokeWidth="1.9" />
                    </svg>
                    <svg className="ver-clave__ico ver-clave__ico--ocultar" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.77 21.77 0 0 1 5.06-5.94" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-2.16 3.19" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <line x1="2" y1="2" x2="22" y2="22" strokeWidth="1.9" strokeLinecap="round" />
                    </svg>
                  </button>
                </div>
                <p className="campo__err" id="e-clave-err"></p>
              </div>

              <div className="cuenta__fila">
                <button type="button" className="cuenta__olvide" data-vista="recuperar">¿Olvidaste tu contraseña?</button>
              </div>

              <button type="submit" className="btn btn--primario btn--bloque cuenta__cta" data-cargando="Entrando…">Entrar</button>
            </form>

            <form className="cuenta__form" id="form-crear" role="tabpanel" aria-labelledby="tab-crear" noValidate hidden>
              <p className="cuenta__aviso" role="alert" hidden></p>

              <div className="campo">
                <label htmlFor="c-nombre">Nombre completo <span className="campo__req" aria-hidden="true">*</span></label>
                <div className="campo__in">
                  <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <circle cx="12" cy="7" r="4" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <input
                    id="c-nombre"
                    name="nombre"
                    type="text"
                    autoComplete="name"
                    maxLength={80}
                    required
                    aria-required="true"
                    placeholder="¿Cómo te llamas?"
                    data-regla="nombre"
                    aria-describedby="c-nombre-err"
                    onInput={e => {
                      const limpio = e.currentTarget.value
                        .replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ'.\s]/g, '')
                        .replace(/^\s+/, '')
                        .replace(/\s{2,}/g, ' ');
                      if (e.currentTarget.value !== limpio) e.currentTarget.value = limpio;
                    }}
                  />
                </div>
                <p className="campo__err" id="c-nombre-err"></p>
              </div>

              <div className="campo">
                <label htmlFor="c-correo">Correo electrónico <span className="campo__req" aria-hidden="true">*</span></label>
                <div className="campo__in">
                  <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="3" y="5" width="18" height="14" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <polyline points="3 7 12 13 21 7" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <input
                    id="c-correo"
                    name="correo"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    maxLength={120}
                    required
                    aria-required="true"
                    placeholder="tucorreo@ejemplo.com"
                    data-regla="correo"
                    aria-describedby="c-correo-err"
                    onInput={e => {
                      const limpio = e.currentTarget.value.replace(/\s+/g, '');
                      if (e.currentTarget.value !== limpio) e.currentTarget.value = limpio;
                    }}
                  />
                </div>
                <p className="campo__err" id="c-correo-err"></p>
              </div>

              <div className="campo">
                <label htmlFor="c-tel">Celular <span className="campo__req" aria-hidden="true">*</span></label>
                <div className="campo__in">
                  <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <input
                    id="c-tel"
                    name="tel"
                    type="tel"
                    autoComplete="tel-national"
                    inputMode="numeric"
                    pattern="[0-9]{10}"
                    maxLength={10}
                    required
                    aria-required="true"
                    placeholder="10 dígitos (solo números)"
                    data-regla="tel"
                    aria-describedby="c-tel-ayuda c-tel-err"
                    onKeyDown={e => {
                      if (e.ctrlKey || e.metaKey || e.altKey) return;
                      const permitidas = ['Backspace', 'Delete', 'Tab', 'Escape', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
                      if (permitidas.includes(e.key)) return;
                      if (!/^[0-9]$/.test(e.key)) {
                        e.preventDefault();
                      }
                    }}
                    onInput={e => {
                      const soloNum = e.currentTarget.value.replace(/\D/g, '').slice(0, 10);
                      if (e.currentTarget.value !== soloNum) e.currentTarget.value = soloNum;
                    }}
                  />
                </div>
                <p className="campo__ayuda" id="c-tel-ayuda">Por si necesitamos avisarte algo de tu entrega.</p>
                <p className="campo__err" id="c-tel-err"></p>
              </div>

              <div className="campo">
                <label htmlFor="c-clave">Contraseña <span className="campo__req" aria-hidden="true">*</span></label>
                <div className="campo__in campo__clave">
                  <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="4" y="11" width="16" height="10" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M8 11V7a4 4 0 0 1 8 0v4" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <input
                    id="c-clave"
                    name="clave"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={72}
                    required
                    aria-required="true"
                    placeholder="Mínimo 8 caracteres"
                    data-regla="clave"
                    aria-describedby="c-clave-ayuda c-clave-err"
                  />
                  <button type="button" className="ver-clave" aria-label="Ver contraseña" aria-pressed="false">
                    <svg className="ver-clave__ico ver-clave__ico--ver" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <circle cx="12" cy="12" r="3" strokeWidth="1.9" />
                    </svg>
                    <svg className="ver-clave__ico ver-clave__ico--ocultar" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.77 21.77 0 0 1 5.06-5.94" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-2.16 3.19" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <line x1="2" y1="2" x2="22" y2="22" strokeWidth="1.9" strokeLinecap="round" />
                    </svg>
                  </button>
                </div>
                <p className="campo__ayuda" id="c-clave-ayuda">Mínimo 8 caracteres.</p>
                <p className="campo__err" id="c-clave-err"></p>
              </div>

              <div className="cuenta__checks">
                <label className="chk-candy">
                  <input type="checkbox" className="chk-candy__inp" id="c-promos" name="promos" />
                  <span className="chk-candy__box" aria-hidden="true">
                    <svg viewBox="0 0 24 24">
                      <polyline points="20 6 9 17 4 12" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                  <span className="chk-candy__txt">Quiero recibir promociones por WhatsApp</span>
                </label>

                <div className="cuenta__legal-campo">
                  <label className="chk-candy" id="c-terminos-wrap">
                    <input
                      type="checkbox"
                      className="chk-candy__inp"
                      id="c-terminos"
                      name="terminos"
                      checked={aceptoTerminosCrear}
                      onChange={e => {
                        const marcado = e.target.checked;
                        setAceptoTerminosCrear(marcado);
                        if (marcado) {
                          document.getElementById('c-terminos-wrap')?.classList.remove('chk-candy--err');
                          const errEl = document.getElementById('c-terminos-err');
                          if (errEl) errEl.textContent = '';
                          e.target.removeAttribute('aria-invalid');
                        }
                      }}
                      required
                      aria-required="true"
                      aria-describedby="c-terminos-err"
                    />
                    <span className="chk-candy__box" aria-hidden="true">
                      <svg viewBox="0 0 24 24">
                        <polyline points="20 6 9 17 4 12" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                    <span className="chk-candy__txt">
                      Acepto los{' '}
                      <button type="button" className="chk-candy__link" data-abrir-legal="terminos">Términos y Condiciones</button>
                      {' '}y el{' '}
                      <span className="chk-candy__nowrap">
                        <button type="button" className="chk-candy__link" data-abrir-legal="privacidad">Aviso de Privacidad</button>
                        <span className="campo__req" aria-hidden="true">*</span>
                      </span>
                    </span>
                  </label>
                  <p className="campo__err" id="c-terminos-err" role="alert"></p>
                </div>
              </div>

              <button
                type="submit"
                id="btn-crear-cuenta"
                disabled={!aceptoTerminosCrear || enviandoCrear}
                aria-disabled={!aceptoTerminosCrear || enviandoCrear}
                className="btn btn--primario btn--bloque cuenta__cta"
                data-cargando="Creando tu cuenta…"
              >
                {enviandoCrear ? (
                  <>
                    <span className="giro" aria-hidden="true" />
                    Creando tu cuenta…
                  </>
                ) : (
                  'Crear mi cuenta'
                )}
              </button>
            </form>

            <form className="cuenta__form" id="form-recuperar" noValidate hidden>
              <p className="cuenta__aviso" role="alert" hidden></p>

              <div id="recuperar-pasos">
                <div className="campo">
                  <label htmlFor="r-correo">Correo electrónico</label>
                  <div className="campo__in">
                    <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="3" y="5" width="18" height="14" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <polyline points="3 7 12 13 21 7" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <input id="r-correo" name="correo" type="email" autoComplete="email" inputMode="email"
                           placeholder="tucorreo@ejemplo.com" data-regla="correo" aria-describedby="r-correo-err" />
                  </div>
                  <p className="campo__err" id="r-correo-err"></p>
                </div>
                <button type="submit" className="btn btn--primario btn--bloque cuenta__cta" data-cargando="Enviando…">Mandar enlace</button>

                <button type="button" className="pago__volver cuenta__volver" data-vista="entrar">
                  <svg className="pago__volver-ico" viewBox="0 0 24 24" aria-hidden="true">
                    <polyline points="15 18 9 12 15 6" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>Volver a iniciar sesión</span>
                </button>
              </div>

              <div className="rec-modal-ok" id="recuperar-ok" role="status" aria-live="polite" hidden>
                <div className="rec-modal-ok__emblema" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <path d="M22 10.5V7a2.5 2.5 0 0 0-2.5-2.5h-15A2.5 2.5 0 0 0 2 7v10a2.5 2.5 0 0 0 2.5 2.5H13" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <polyline points="3 6.5 12 12.5 21 6.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <polyline points="16 17.5 18 19.5 22 15" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
                <h3 className="rec-modal-ok__t">Revisa tu correo</h3>
                <p className="rec-modal-ok__msg">
                  Si <span className="rec-modal-ok__correo" id="recuperar-correo"></span> tiene una cuenta, te llegará un enlace para crear una contraseña nueva.
                </p>
                <p className="rec-modal-ok__spam">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="12" r="9.5" strokeWidth="1.9" />
                    <line x1="12" y1="16" x2="12" y2="12" strokeWidth="1.9" strokeLinecap="round" />
                    <line x1="12" y1="8.5" x2="12.01" y2="8.5" strokeWidth="2.2" strokeLinecap="round" />
                  </svg>
                  <span>Si no lo ves en unos minutos, revisa tu carpeta de spam o correo no deseado.</span>
                </p>
                <button type="button" className="btn btn--primario btn--bloque cuenta__cta rec-modal-ok__btn" data-vista="entrar">
                  <svg className="rec-modal-ok__chev" viewBox="0 0 24 24" aria-hidden="true">
                    <polyline points="15 18 9 12 15 6" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>Volver a iniciar sesión</span>
                </button>
              </div>
            </form>

            <div id="cuenta-perfil" hidden>
              <div className="perfil">
                <span className="perfil__avatar" id="perfil-avatar" aria-hidden="true"></span>
                <dl className="perfil__datos">
                  <div><dt>Nombre</dt><dd id="perfil-nombre"></dd></div>
                  <div><dt>Correo</dt><dd id="perfil-correo"></dd></div>
                  <div><dt>Celular</dt><dd id="perfil-tel"></dd></div>
                  <div><dt>Membresía</dt><dd id="perfil-nivel">Cliente Menudeo</dd></div>
                  <div><dt>Saldo a favor</dt><dd id="perfil-saldo" style={{ fontWeight: 800, color: '#007A3B' }}>$0.00</dd></div>
                </dl>
              </div>
              <p className="cuenta__ok">Consulta tu historial de pedidos, código QR de entrega, direcciones y tarjeta Plus en tu perfil.</p>
              <div className="cuenta__acciones">
                <a href="#/cuenta/inicio" className="btn btn--primario btn--bloque cuenta__cta" onClick={() => document.getElementById('cuenta')?.close()}>Ir a Mi Cuenta completa</a>
                <button type="button" className="btn btn--secundario btn--bloque" id="perfil-pedido">Ver mi pedido</button>
                <button type="button" className="btn btn--fantasma btn--bloque" id="cerrar-sesion">Cerrar sesión</button>
              </div>
            </div>

            <p className="cuenta__nota" id="cuenta-nota">Necesitas una cuenta para finalizar tu compra y dar seguimiento a tus pedidos.</p>
          </div>

          {/* Visor interno de documentos legales (borrador) dentro del mismo top-layer de <dialog> */}
          <div className="cuenta-legal" id="cuenta-legal" role="dialog" aria-modal="true" aria-labelledby="cuenta-legal-titulo" aria-hidden="true">
            <div className="cuenta-legal__velo"></div>
            <div className="cuenta-legal__panel">
              <header className="cuenta-legal__head">
                <div className="cuenta-legal__head-txt">
                  <span className="cuenta-legal__pill">Borrador · En revisión legal</span>
                  <h3 id="cuenta-legal-titulo">Términos y Condiciones</h3>
                </div>
                <button type="button" className="cuenta-legal__cerrar" id="cuenta-legal-cerrar" data-cerrar-legal aria-label="Cerrar documento">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" strokeWidth="2.1" strokeLinecap="round" />
                    <line x1="6" y1="6" x2="18" y2="18" strokeWidth="2.1" strokeLinecap="round" />
                  </svg>
                </button>
              </header>
              <p className="cuenta-legal__aviso" id="cuenta-legal-aviso"></p>
              <div className="cuenta-legal__cuerpo" id="cuenta-legal-cuerpo"></div>
              <footer className="cuenta-legal__pie">
                <button type="button" className="btn btn--primario cuenta__cta cuenta-legal__ok" data-cerrar-legal>Entendido</button>
              </footer>
            </div>
          </div>
        </div>
      </dialog>

      {/* ══════════ MODAL: FINALIZAR COMPRA (3 PASOS -> tbl_pedidos / tbl_detalle_pedidos) ══════════ */}
      <dialog className="pago" id="pago" aria-labelledby="pago-t">
        <div className="pago__caja">
          <header className="pago__head">
            <img
              src="/img/LOGO%20CANDY.png"
              alt="Dulcerías Candy"
              className="pago__logo"
              onError={(e) => { e.currentTarget.src = '/img/ICONO.png'; }}
            />
            <div className="pago__head-txt">
              <h2 id="pago-t">Finalizar compra</h2>
              <span className="pago__seguro">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="4" y="11" width="16" height="10" rx="2.5" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>Pago seguro y cifrado</span>
              </span>
            </div>
            <button type="button" className="pago__cerrar" data-cerrar-pago aria-label="Cerrar">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" strokeWidth="2.1" strokeLinecap="round" />
                <line x1="6" y1="6" x2="18" y2="18" strokeWidth="2.1" strokeLinecap="round" />
              </svg>
            </button>
          </header>

          <ol className="pago__pasos" aria-label="Pasos de la compra">
            <li data-paso="1" aria-current="step">
              <b>
                <span className="pago__paso-num">1</span>
                <svg className="pago__paso-chk" viewBox="0 0 24 24" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </b>
              <span>Entrega</span>
            </li>
            <li data-paso="2">
              <b>
                <span className="pago__paso-num">2</span>
                <svg className="pago__paso-chk" viewBox="0 0 24 24" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </b>
              <span>Pago</span>
            </li>
            <li data-paso="3">
              <b>
                <span className="pago__paso-num">3</span>
                <svg className="pago__paso-chk" viewBox="0 0 24 24" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </b>
              <span>¡Listo!</span>
            </li>
          </ol>

          <div className="pago__cuerpo">
            <div className="pago__grid">
              <details className="pago__resumen" id="pago-resumen">
                <summary><span>Tu carrito <small id="pr-n"></small></span><b id="pr-total-sum"></b></summary>
                <div className="pr__alerta-stock" id="pr-alerta-stock" role="alert" hidden></div>
                <ul className="pr__lista" id="pr-lista"></ul>
                <div className="pr__filas">
                  <div className="fila"><span>Productos</span><span id="pr-sub"></span></div>
                  <div className="fila fila--off" id="pr-fila-off" hidden><span>Descuento 5%</span><span id="pr-off"></span></div>
                  <div className="fila fila--off" id="pr-fila-plus" hidden><span id="pr-plus-lbl">Descuento Miembro Plus</span><span id="pr-plus"></span></div>
                  <div className="fila fila--off" id="pr-fila-cupon" hidden><span id="pr-cupon-lbl">Cupón</span><span id="pr-cupon"></span></div>
                  <div className="fila"><span>Envío</span><span id="pr-envio"></span></div>
                  <div className="fila fila--off" id="pr-fila-saldo" hidden><span>Saldo a favor aplicado</span><span id="pr-saldo"></span></div>
                  <div className="fila fila--total"><span>Total</span><span id="pr-total"></span></div>
                </div>
              </details>

              <div className="pago__main">
                {/* Paso 1: Entrega */}
                <form className="pago__form" id="pago-entrega" noValidate>
                  <p className="cuenta__aviso" role="alert" hidden></p>

                  <fieldset className="pago__bloque">
                    <legend>¿Cómo quieres recibirlo?</legend>
                    <div className="opciones">
                      <label className="opcion">
                        <input type="radio" name="entrega" value="domicilio" defaultChecked />
                        <span className="opcion__ico opcion__ico--rosa" aria-hidden="true">
                          <svg viewBox="0 0 24 24">
                            <rect x="1" y="4" width="14" height="11" rx="2" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <path d="M15 8h4l3 3.5V15h-7V8z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <circle cx="6" cy="18" r="2.2" strokeWidth="1.9" />
                            <circle cx="18.5" cy="18" r="2.2" strokeWidth="1.9" />
                          </svg>
                        </span>
                        <span className="opcion__txt"><b>Envío a domicilio</b><small id="op-envio-txt">Ciudad de Puebla</small></span>
                        <span className="opcion__radio" aria-hidden="true"></span>
                      </label>
                      <label className="opcion">
                        <input type="radio" name="entrega" value="sucursal" />
                        <span className="opcion__ico opcion__ico--uva" aria-hidden="true">
                          <svg viewBox="0 0 24 24">
                            <path d="M3 9l1.5-5h15L21 9" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <path d="M5 11.5V20h14v-8.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <path d="M9.5 20v-5h5v5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </span>
                        <span className="opcion__txt"><b>Recoger en sucursal</b><small>Gratis · 8 sucursales</small></span>
                        <span className="opcion__radio" aria-hidden="true"></span>
                      </label>
                    </div>
                  </fieldset>

                  <fieldset className="pago__bloque">
                    <legend>Tus datos</legend>
                    <div className="campo">
                      <label htmlFor="p-nombre">Nombre completo</label>
                      <input id="p-nombre" name="nombre" type="text" autoComplete="name" data-regla="nombre" aria-describedby="p-nombre-err" />
                      <p className="campo__err" id="p-nombre-err"></p>
                    </div>
                    <div className="campos2">
                      <div className="campo">
                        <label htmlFor="p-correo">Correo</label>
                        <input id="p-correo" name="correo" type="email" autoComplete="email" inputMode="email" placeholder="Ahí te llega tu comprobante" data-regla="correo" aria-describedby="p-correo-err" />
                        <p className="campo__err" id="p-correo-err"></p>
                      </div>
                      <div className="campo">
                        <label htmlFor="p-tel">Celular</label>
                        <input id="p-tel" name="tel" type="tel" autoComplete="tel-national" inputMode="numeric" placeholder="10 dígitos" maxLength={14} data-regla="cel" aria-describedby="p-tel-err" />
                        <p className="campo__err" id="p-tel-err"></p>
                      </div>
                    </div>
                  </fieldset>

                  <fieldset className="pago__bloque" id="bloque-domicilio">
                    <legend>Dirección de entrega</legend>
                    <div className="campo">
                      <label htmlFor="p-calle">Calle y número</label>
                      <input id="p-calle" name="calle" type="text" autoComplete="address-line1" placeholder="Ej. 5 de Mayo 1204, int. 3" data-regla="calle" aria-describedby="p-calle-err" />
                      <p className="campo__err" id="p-calle-err"></p>
                    </div>
                    <div className="campos2">
                      <div className="campo">
                        <label htmlFor="p-colonia">Colonia</label>
                        <input id="p-colonia" name="colonia" type="text" autoComplete="address-level3" data-regla="colonia" aria-describedby="p-colonia-err" />
                        <p className="campo__err" id="p-colonia-err"></p>
                      </div>
                      <div className="campo">
                        <label htmlFor="p-cp">Código postal</label>
                        <input id="p-cp" name="cp" type="text" autoComplete="postal-code" inputMode="numeric" maxLength={5} placeholder="72000" data-regla="cp" aria-describedby="p-cp-err" />
                        <p className="campo__err" id="p-cp-err"></p>
                      </div>
                    </div>
                    <div className="campo">
                      <label htmlFor="p-ref">Referencias <span className="opc">(opcional)</span></label>
                      <input id="p-ref" name="ref" type="text" placeholder="Portón verde, entre calles…" />
                    </div>
                  </fieldset>

                  <fieldset className="pago__bloque" id="bloque-sucursal" hidden>
                    <legend>Sucursal</legend>
                    <div className="campo">
                      <label id="p-suc-label" htmlFor="suc-dd-btn">¿En cuál lo recoges?</label>
                      <select id="p-suc" name="sucursal" className="sr" tabIndex={-1} aria-hidden="true"></select>
                      <div className="suc-dd" id="suc-dd-wrap">
                        <button
                          type="button"
                          className="suc-dd__btn"
                          id="suc-dd-btn"
                          role="combobox"
                          aria-labelledby="p-suc-label suc-dd-lbl"
                          aria-haspopup="listbox"
                          aria-expanded="false"
                          aria-controls="suc-dd-menu"
                        >
                          <span className="suc-dd__pin" aria-hidden="true">
                            <svg viewBox="0 0 24 24">
                              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                              <circle cx="12" cy="10" r="3" strokeWidth="1.9" />
                            </svg>
                          </span>
                          <span id="suc-dd-lbl" className="suc-dd__lbl">Corporativo Candy</span>
                          <svg className="suc-dd__chev" viewBox="0 0 24 24" aria-hidden="true">
                            <polyline points="6 9 12 15 18 9" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>
                        <div className="suc-dd__menu" id="suc-dd-menu" role="listbox" aria-labelledby="p-suc-label"></div>
                      </div>
                      <p className="campo__ayuda">Te avisamos por correo cuando esté listo, normalmente el mismo día.</p>
                    </div>
                  </fieldset>

                  <button type="submit" className="btn btn--primario btn--bloque btn--grande pago__cta">
                    <span>Continuar al pago</span>
                    <svg className="pago__cta-chev" viewBox="0 0 24 24" aria-hidden="true">
                      <polyline points="9 18 15 12 9 6" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                </form>

                {/* Paso 2: Pago */}
                <form className="pago__form" id="pago-metodo" noValidate hidden>
                  <p className="cuenta__aviso" role="alert" hidden></p>

                  <div className="pago__entrega-res" id="pago-entrega-res"></div>

                  <div
                    id="bloque-cupon-pago"
                    style={{
                      background: '#FFF8FC',
                      border: '1px solid #F2CCE0',
                      borderRadius: 14,
                      padding: '12px 14px',
                      marginBottom: 14
                    }}
                  >
                    <label
                      htmlFor="p-cupon-input"
                      style={{ display: 'block', fontSize: 13, fontWeight: 700, color: '#3B0D54', marginBottom: 8 }}
                    >
                      ¿Tienes un cupón promocional?
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        id="p-cupon-input"
                        type="text"
                        placeholder="Ej. DULCE15"
                        style={{
                          flex: 1,
                          padding: '9px 12px',
                          borderRadius: 10,
                          border: '1px solid #E2D5EA',
                          fontSize: 13,
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          fontFamily: 'monospace',
                          background: '#FFFFFF'
                        }}
                      />
                      <button
                        type="button"
                        id="p-cupon-aplicar"
                        className="btn btn--secundario"
                        style={{ padding: '9px 16px', fontSize: 13, whiteSpace: 'nowrap' }}
                      >
                        Aplicar
                      </button>
                      <button
                        type="button"
                        id="p-cupon-quitar"
                        className="btn btn--fantasma"
                        hidden
                        style={{ padding: '9px 14px', fontSize: 13, color: '#B91C1C', whiteSpace: 'nowrap' }}
                      >
                        Quitar
                      </button>
                    </div>
                    <p id="p-cupon-msg" hidden style={{ margin: '7px 0 0', fontSize: 12.5, fontWeight: 600 }}></p>
                    <p style={{ margin: '6px 0 0', fontSize: 11.5, color: '#6E627B' }}>
                      Exclusivo para compra en línea; no acumulable en tiendas físicas.
                    </p>
                  </div>

                  <div
                    id="bloque-saldo-favor"
                    hidden
                    style={{
                      background: '#F4EFFA',
                      border: '1px solid #DEC8EA',
                      borderRadius: 14,
                      padding: '12px 14px',
                      marginBottom: 14
                    }}
                  >
                    <label className="fcheck" style={{ margin: 0 }}>
                      <input type="checkbox" id="p-usar-saldo" />
                      <span>
                        Usar mi <b>Saldo a Favor (<span id="p-saldo-disp">$0.00</span>)</b>
                      </span>
                    </label>
                    <p id="p-saldo-nota" style={{ margin: '5px 0 0 26px', fontSize: 12, color: '#5A5363' }}></p>
                  </div>

                  <div className="pago__info" id="info-saldo-total" hidden>
                    Tu Saldo a Favor cubre el 100% de este pedido. Solo haz clic en confirmar para generar tu folio.
                  </div>

                  <fieldset className="pago__bloque" id="bloque-metodos-pago">
                    <legend>¿Cómo quieres pagar?</legend>
                    <div className="opciones opciones--lista">
                      <label className="opcion">
                        <input type="radio" name="metodo" value="tarjeta" defaultChecked />
                        <span className="opcion__ico opcion__ico--rosa" aria-hidden="true">
                          <svg viewBox="0 0 24 24">
                            <rect x="2" y="5" width="20" height="14" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <line x1="2" y1="10" x2="22" y2="10" strokeWidth="1.9" />
                            <line x1="6" y1="15" x2="10" y2="15" strokeWidth="1.9" strokeLinecap="round" />
                          </svg>
                        </span>
                        <span className="opcion__txt"><b>Tarjeta de crédito o débito</b><small>Visa, Mastercard y American Express</small></span>
                        <span className="marcas-pago marcas-pago--mini" aria-hidden="true"><span className="mp mp--visa">VISA</span><span className="mp mp--mc"><i></i><i></i></span><span className="mp mp--amex">AMEX</span></span>
                        <span className="opcion__radio" aria-hidden="true"></span>
                      </label>
                      <label className="opcion">
                        <input type="radio" name="metodo" value="spei" />
                        <span className="opcion__ico opcion__ico--azul" aria-hidden="true">
                          <svg viewBox="0 0 24 24">
                            <polygon points="12 3 2 8 22 8 12 3" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <line x1="5" y1="11" x2="5" y2="18" strokeWidth="1.9" strokeLinecap="round" />
                            <line x1="10" y1="11" x2="10" y2="18" strokeWidth="1.9" strokeLinecap="round" />
                            <line x1="14" y1="11" x2="14" y2="18" strokeWidth="1.9" strokeLinecap="round" />
                            <line x1="19" y1="11" x2="19" y2="18" strokeWidth="1.9" strokeLinecap="round" />
                            <line x1="3" y1="20" x2="21" y2="20" strokeWidth="1.9" strokeLinecap="round" />
                          </svg>
                        </span>
                        <span className="opcion__txt"><b>Transferencia SPEI</b><small>Te damos la CLABE y apartamos tu pedido 24 horas</small></span>
                        <span className="opcion__radio" aria-hidden="true"></span>
                      </label>
                      <label className="opcion">
                        <input type="radio" name="metodo" value="efectivo" />
                        <span className="opcion__ico opcion__ico--verde" aria-hidden="true">
                          <svg viewBox="0 0 24 24">
                            <rect x="2" y="6" width="20" height="12" rx="2.2" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <circle cx="12" cy="12" r="2.7" strokeWidth="1.9" />
                            <path d="M6 12h.01M18 12h.01" strokeWidth="2.2" strokeLinecap="round" />
                          </svg>
                        </span>
                        <span className="opcion__txt"><b id="op-efectivo-t">Efectivo en tienda</b><small id="op-efectivo-s">Pagas en caja cuando pases por tu pedido</small></span>
                        <span className="opcion__radio" aria-hidden="true"></span>
                      </label>
                    </div>
                  </fieldset>

                  <div className="tarjeta-bloque" id="bloque-tarjeta">
                    <div className="tarjeta" id="tarjeta-vista" aria-hidden="true">
                      <div className="tarjeta__cara tarjeta__frente">
                        <div className="tarjeta__top"><span className="tarjeta__chip"></span><span className="tarjeta__marca" id="tv-marca"></span></div>
                        <div className="tarjeta__num" id="tv-num">•••• •••• •••• ••••</div>
                        <div className="tarjeta__pie">
                          <div className="tarjeta__campo-nom"><small>Titular</small><span id="tv-nombre">TU NOMBRE</span></div>
                          <div className="tarjeta__campo-venc"><small>Vence</small><span id="tv-venc">MM/AA</span></div>
                        </div>
                      </div>
                      <div className="tarjeta__cara tarjeta__reverso">
                        <div className="tarjeta__banda"></div>
                        <div className="tarjeta__firma"><span id="tv-cvv">•••</span></div>
                      </div>
                    </div>

                    <div className="campo">
                      <label htmlFor="t-num">Número de tarjeta</label>
                      <input id="t-num" name="num" type="text" autoComplete="cc-number" inputMode="numeric" placeholder="1234 5678 9012 3456" maxLength={23} data-regla="tarjeta" aria-describedby="t-num-err" />
                      <p className="campo__err" id="t-num-err"></p>
                    </div>
                    <div className="campo">
                      <label htmlFor="t-nombre">Nombre como aparece en la tarjeta</label>
                      <input id="t-nombre" name="titular" type="text" autoComplete="cc-name" data-regla="titular" aria-describedby="t-nombre-err" />
                      <p className="campo__err" id="t-nombre-err"></p>
                    </div>
                    <div className="campos2">
                      <div className="campo">
                        <label htmlFor="t-venc">Vencimiento</label>
                        <input id="t-venc" name="venc" type="text" autoComplete="cc-exp" inputMode="numeric" placeholder="MM/AA" maxLength={5} data-regla="venc" aria-describedby="t-venc-err" />
                        <p className="campo__err" id="t-venc-err"></p>
                      </div>
                      <div className="campo">
                        <label htmlFor="t-cvv">CVV</label>
                        <input id="t-cvv" name="cvv" type="password" autoComplete="cc-csc" inputMode="numeric" placeholder="3 dígitos" maxLength={4} data-regla="cvv" aria-describedby="t-cvv-err" />
                        <p className="campo__err" id="t-cvv-err"></p>
                      </div>
                    </div>
                  </div>

                  <div className="pago__info" id="info-spei" hidden>
                    Al confirmar te mostramos la CLABE y la referencia. Tu pedido queda apartado 24 horas y lo preparamos en cuanto se refleje el pago.
                  </div>
                  <div className="pago__info" id="info-efectivo" hidden></div>

                  <button type="submit" className="btn btn--primario btn--bloque btn--grande pago__cta" id="pago-btn" data-cargando="Procesando pago…">
                    <svg className="pago__cta-lock" viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="4" y="11" width="16" height="10" rx="2.5" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M8 11V7a4 4 0 0 1 8 0v4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span id="pago-btn-txt">Pagar</span>
                  </button>
                  <button type="button" className="pago__volver" data-paso-ir="1">
                    <svg className="pago__volver-ico" viewBox="0 0 24 24" aria-hidden="true">
                      <polyline points="15 18 9 12 15 6" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Cambiar datos de entrega</span>
                  </button>
                </form>

                {/* Paso 3: ¡Listo! */}
                <div className="pago__listo" id="pago-listo" hidden tabIndex={-1}>
                  <div className="listo__ico" aria-hidden="true">
                    <svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-16"/></svg>
                  </div>
                  <h3 id="listo-t">¡Gracias por tu compra!</h3>
                  <p className="listo__folio">Pedido <b id="listo-folio"></b></p>
                  <div className="listo__detalle" id="listo-detalle"></div>
                  <button type="button" className="btn btn--primario btn--bloque btn--grande pago__cta" data-cerrar-pago>
                    <span>Seguir comprando</span>
                  </button>
                  <a className="link listo__ayuda" id="listo-ayuda" href="#" target="_blank" rel="noopener">¿Dudas con tu pedido? Escríbenos</a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </dialog>

      <style>{`
        /* Botón de corazón con animación tipo "Me gusta" en tarjetas del catálogo y estantes */
        .prod {
          position: relative;
        }
        .prod__fav {
          position: absolute;
          top: 10px;
          right: 10px;
          z-index: 4;
          width: 35px;
          height: 35px;
          border-radius: 50%;
          border: 1px solid #ECE2F4;
          background: rgba(255, 255, 255, 0.95);
          color: #5A5068;
          display: grid;
          place-items: center;
          cursor: pointer;
          overflow: visible;
          box-shadow: 0 4px 10px rgba(42, 12, 62, 0.08);
          transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1),
                      color 0.18s ease,
                      border-color 0.18s ease,
                      background 0.18s ease,
                      box-shadow 0.18s ease;
        }
        .prod__fav svg {
          width: 17px;
          height: 17px;
          fill: none;
          stroke: currentColor;
          stroke-width: 2;
          stroke-linecap: round;
          stroke-linejoin: round;
          transition: transform 0.2s ease;
        }
        .prod__fav:hover {
          transform: scale(1.1);
          color: #EC008C;
          border-color: #F5B8DC;
          background: #FFF2F9;
        }
        .prod__fav:active {
          transform: scale(0.9);
        }
        .prod__fav.on {
          color: #EC008C;
          border-color: #F5B8DC;
          background: #FFF2F9;
          box-shadow: 0 6px 14px rgba(236, 0, 140, 0.22);
        }
        .prod__fav.on svg {
          fill: currentColor;
        }

        /* Onda circular y chispas al dar "Me gusta" */
        .prod__fav::after {
          content: '';
          position: absolute;
          inset: -2px;
          border-radius: 50%;
          border: 2px solid #EC008C;
          opacity: 0;
          transform: scale(0.6);
          pointer-events: none;
        }
        .prod__fav::before {
          content: '';
          position: absolute;
          top: 50%;
          left: 50%;
          width: 4px;
          height: 4px;
          border-radius: 50%;
          opacity: 0;
          pointer-events: none;
          transform: translate(-50%, -50%) scale(0.4);
          box-shadow:
            0 -22px 0 0 #EC008C,
            19px -11px 0 0 #FEDD00,
            19px 11px 0 0 #EC008C,
            0 22px 0 0 #F7941D,
            -19px 11px 0 0 #EC008C,
            -19px -11px 0 0 #FEDD00;
        }
        .prod__fav.like-burst svg {
          animation: candyHeartBurst 0.52s cubic-bezier(0.17, 0.89, 0.32, 1.49);
        }
        .prod__fav.like-burst::after {
          animation: candyHeartRing 0.52s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .prod__fav.like-burst::before {
          animation: candyHeartSparks 0.56s cubic-bezier(0.22, 1, 0.36, 1);
        }

        /* Posicionamiento del botón circular de favoritos en la ficha de producto */
        .ficha__top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 6px;
        }
        .ficha__top .ficha__cat {
          margin-bottom: 0;
          min-width: 0;
        }
        .prod__fav--ficha {
          position: relative;
          top: auto;
          right: auto;
          flex-shrink: 0;
        }

        @keyframes candyHeartBurst {
          0%   { transform: scale(1); }
          25%  { transform: scale(0.72); }
          55%  { transform: scale(1.38); }
          80%  { transform: scale(0.92); }
          100% { transform: scale(1); }
        }
        @keyframes candyHeartRing {
          0%   { opacity: 0.75; transform: scale(0.75); }
          100% { opacity: 0; transform: scale(1.75); }
        }
        @keyframes candyHeartSparks {
          0%   { opacity: 0; transform: translate(-50%, -50%) scale(0.35); }
          25%  { opacity: 1; }
          100% { opacity: 0; transform: translate(-50%, -50%) scale(1.35); }
        }
        @media (prefers-reduced-motion: reduce) {
          .prod__fav.like-burst svg,
          .prod__fav.like-burst::after,
          .prod__fav.like-burst::before {
            animation: none;
          }
        }

        /* Ícono corazón en header (Tus productos) */
        .acc--fav .ico-heart {
          width: 22px;
          height: 22px;
          fill: none;
          stroke: currentColor;
          stroke-width: 2;
          stroke-linecap: round;
          stroke-linejoin: round;
        }
        @media (max-width: 980px) {
          .acc--fav .acc__txt {
            display: none;
          }
        }

        .cuenta-dd {
          position: absolute;
          top: calc(100% + 12px);
          right: 0;
          width: 244px;
          background: #FFFFFF;
          color: #22182C;
          border-radius: 16px;
          border: 1px solid #EAE0F2;
          padding: 8px;
          box-shadow: 0 18px 42px rgba(42, 12, 62, 0.22);
          z-index: 150;
          transform-origin: top right;
          animation: cuentaDdIn 0.18s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .cuenta-dd[hidden] { display: none; }
        .cuenta-dd::before {
          content: '';
          position: absolute;
          top: -6px;
          right: 28px;
          width: 12px;
          height: 12px;
          background: #FFFFFF;
          border-left: 1px solid #EAE0F2;
          border-top: 1px solid #EAE0F2;
          transform: rotate(45deg);
        }
        @keyframes cuentaDdIn {
          from { opacity: 0; transform: translateY(-6px) scale(0.96); }
          to   { opacity: 1; transform: translateY(0) scale(1); }
        }
        .cuenta-dd__it {
          width: 100%;
          border: none;
          background: transparent;
          color: #2E243A;
          padding: 10px 12px;
          border-radius: 10px;
          font-size: 13.5px;
          font-weight: 600;
          text-decoration: none;
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 11px;
          text-align: left;
          transition: background 0.14s ease, color 0.14s ease, transform 0.14s ease;
        }
        .cuenta-dd__it:hover {
          background: #FFF2F9;
          color: #EC008C;
          transform: translateX(2px);
        }
        .cuenta-dd__svg,
        .cuenta-dd__svg * {
          fill: none !important;
          stroke: currentColor !important;
          flex-shrink: 0;
        }
        .cuenta-dd__saldo {
          margin-left: auto;
          font-size: 11.5px;
          font-weight: 800;
          color: #007A3B;
          background: #E8F7EF;
          padding: 2px 8px;
          border-radius: 99px;
        }
        .cuenta-dd__fav {
          margin-left: auto;
          font-size: 11.5px;
          font-weight: 800;
          color: #EC008C;
          background: #FFF2F9;
          padding: 2px 8px;
          border-radius: 99px;
        }
        .cuenta-dd__sep {
          height: 1px;
          background: #EFE7F5;
          margin: 6px 4px;
        }
        .cuenta-dd__it--salir:hover {
          background: #FFF3F1;
          color: #C8320A;
        }
      `}</style>
    </>
  );
}