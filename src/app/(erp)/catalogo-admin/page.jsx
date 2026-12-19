'use client';

/**
 * @module src/app/(erp)/catalogo-admin/page.jsx
 * @description Centro Maestro de Gestión de Catálogo, Borradores, Descuentos Masivos
 * y Banners Promocionales de SIGE Candy (`CUS_02`).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Módulo operativo exclusivo para el rol `admin`.
 *
 * Arquitectura de pestañas (sincronizadas con URL `?tab=banners` y evento `sige-catalogo-tab`):
 * 1. `productos` (En Tienda): administración de SKUs publicados (`activo !== false && publicado_web !== false`)
 *    con 3 vistas (Directorio por Categorías, Cuadrícula y Tabla), panel de descuentos masivos
 *    programables, alta individual e importación masiva desde Excel (`<ErpImportarExcel>`).
 * 2. `borradores`: bandeja de preparación (`publicado_web === false`) para completar fotografías
 *    (carga directa o drag & drop), validar existencias, previsualizar ficha y publicar o eliminar en lote.
 * 3. `bajas`: productos archivados mediante baja lógica (`activo === false`) con motivo,
 *    responsable y opción de reactivación inmediata conservando trazabilidad.
 * 4. `banners`: gestor de banners de portada (`tbl_promociones_banners`) con filtros por vigencia,
 *    modal de vista previa en tienda y drawer lateral de creación/configuración vía `createPortal`,
 *    destinos dinámicos (`#oferta`, `#catalogo`, `#pinata`, `#aguinaldos`, `#temporada:*`, `#cat:*`, `#marca:*`),
 *    carga de imágenes a Supabase Storage (`multimedia-candy`) y expiración exacta a las 23:59:59.
 *
 * Auditoría inmutable:
 * - Todas las operaciones del catálogo continúan insertando eventos en `tbl_bitacora_auditoria`
 *   vía `registrarEnBitacora`; la consulta histórica vive exclusivamente en **Bitácora y Accesos** (`/auditoria`).
 *
 * Reglas de negocio implementadas:
 * - Separación **Borradores vs. Publicados** (`publicado_web`) para evitar exponer productos sin foto o incompletos.
 * - Catálogo transaccional (`RN_02_01` / `RN_S03` / `RN_S05`): control de `es_transaccional`
 *   (checkout vs. cotización WhatsApp), `tope_maximo_compra` configurable (base 20 pzas) y
 *   cálculo automático de precio de mayoreo −5% (`precio_mayoreo_5_mas`).
 * - Promociones y banners (`RN_02_02` / `RN_02_03` / `RN_S04`): vigencia programada en hora de
 *   Puebla (`-06:00`) que expira automáticamente a las `23:59:59`.
 * - Protección operativa del SKU del sistema `fie-06` (bolsa de celofán para el armador de Aguinaldos).
 *
 * Tablas de Supabase y Storage:
 * - `tbl_productos`, `tbl_producto_imagenes`, `tbl_categorias`, `tbl_temporadas`,
 *   `tbl_promociones_banners`, `tbl_bitacora_auditoria`, `tbl_perfiles_usuarios` y bucket Storage `multimedia-candy`.
 */

import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { notificarExito, notificarError } from '@/lib/erp/notificaciones';
import {
  publicarPingCatalogo,
  publicarPingReabastecimiento,
  publicarPingStock
} from '@/lib/ecommerce/notificacionesTienda';
import { UMBRAL_STOCK_BAJO, obtenerEstadoStock } from '@/lib/ecommerce/stockEstado';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpDatePicker from '@/components/erp/ErpDatePicker';
import ErpImageUpload from '@/components/erp/ErpImageUpload';
import ErpImageGalleryUpload from '@/components/erp/ErpImageGalleryUpload';
import ErpSubidaMasivaFotos from '@/components/erp/ErpSubidaMasivaFotos';
import {
  obtenerHeadersAuthErp,
  obtenerPermisosCatalogo
} from '@/lib/erp/permisosCatalogo';
import ErpImportarExcel from '@/components/erp/ErpImportarExcel';
import ErpConfirmDelete from '@/components/erp/ErpConfirmDelete';
import {
  analizarNombreFotoProducto,
  eliminarArchivoStorageProducto,
  sincronizarGaleriaProducto,
  subirImagenProductoWebp
} from '@/lib/erp/imagenesProducto';

/* ─────────── CONSTANTES DE CATÁLOGO, MARCAS Y ETIQUETAS ─────────── */

const FONDOS_ORIGINALES = [
  'linear-gradient(125deg, #EC008C 0%, #C6007E 55%, #7A1E86 100%)',
  'linear-gradient(125deg, #0085CA 0%, #0066A6 55%, #3C1053 100%)',
  'linear-gradient(125deg, #F7941D 0%, #EC008C 60%, #3C1053 100%)'
];

const SIN_MARCA = 'Sin marca / Genérico';

const MARCAS_DISPONIBLES_BASE = [
  'Alteño',
  'Anáhuac',
  'Arcor',
  'Barcel',
  'Betamex',
  "Canel's",
  'Chupa Chups',
  'Cooltoons',
  'Cuétara',
  'De la Rosa',
  'Dulcerías Candy',
  'Ferrero',
  'Gamesa',
  'Gapsa',
  "Hershey's",
  'Kalú',
  'Kipi',
  'La Botanera',
  'La Perla',
  'La Poblana',
  "Mac'ma",
  'Marinela',
  'Mars',
  'Ricolino',
  'Sabritas',
  'Salsa Valentina',
  'Tutsi Pop',
  'Vero'
];

const OPCIONES_ETIQUETA_WEB = [
  { value: 'normal', label: 'Estándar (Sin etiqueta especial)' },
  { value: 'nuevo', label: 'Novedad (Sello "Nuevo" y filtro Novedades)' },
  { value: 'top', label: 'Más vendido (Respaldo en estante principal)' }
];

const MOTIVOS_BAJA = [
  'Fin de temporada',
  'Desabasto temporal con proveedor',
  'Baja rotación de ventas',
  'Cambio de presentación o gramaje',
  'Descontinuado por la marca',
  'Revisión de calidad o empaque'
];

const CLAVE_MAPA_PREFIJOS_EXCEL = 'sige_candy_mapa_prefijos_excel_v1';

/**
 * Lee de forma segura el mapa `prefijoNormalizado -> codigo_barras` guardado en `localStorage`
 * tras una importación previa de Excel, tolerando SSR y navegación privada.
 *
 * @returns {Map<string, string>|null} Mapa restaurado o `null` si no hay prefijos persistidos.
 */
function leerMapaPrefijosExcelGuardado() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CLAVE_MAPA_PREFIJOS_EXCEL);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    const entradas = Object.entries(obj).filter(([k, v]) => k && v);
    return entradas.length > 0 ? new Map(entradas) : null;
  } catch {
    return null;
  }
}

/**
 * Persiste o elimina el mapa de `Prefijo_Foto` en `localStorage` sin tocar tablas de Supabase.
 *
 * @param {Map<string, string>|null} mapa Mapa a guardar (`null` o vacío elimina la clave).
 * @returns {void}
 */
function persistirMapaPrefijosExcel(mapa) {
  if (typeof window === 'undefined') return;
  try {
    if (!mapa || mapa.size === 0) {
      window.localStorage.removeItem(CLAVE_MAPA_PREFIJOS_EXCEL);
    } else {
      window.localStorage.setItem(CLAVE_MAPA_PREFIJOS_EXCEL, JSON.stringify(Object.fromEntries(mapa)));
    }
  } catch {
    // Ignorar errores de cuota o modo privado
  }
}

const PORCENTAJES_RAPIDOS = [0, 5, 10, 15, 20, 25, 30, 50];

/* ─────────── HELPERS DE NORMALIZACIÓN, BANNERS Y VIGENCIAS (23:59:59) ─────────── */

/**
 * Normaliza la marca comercial de un producto devolviendo la etiqueta genérica `SIN_MARCA`
 * cuando el campo viene vacío o nulo.
 *
 * @param {string|null|undefined} valor Marca almacenada o capturada.
 * @returns {string} Marca limpia o `SIN_MARCA`.
 */
function normalizarMarca(valor) {
  const m = String(valor || '').trim();
  if (!m || m === SIN_MARCA) {
    return SIN_MARCA;
  }
  return m;
}

/**
 * Convierte la marca seleccionada en UI al valor persistible en `tbl_productos.marca`
 * (`null` cuando corresponde a `Sin marca / Genérico`).
 *
 * @param {string|null|undefined} valor Marca seleccionada en el formulario.
 * @returns {string|null} Marca lista para guardar en PostgreSQL.
 */
function marcaParaDB(valor) {
  const m = normalizarMarca(valor);
  return m === SIN_MARCA ? null : m;
}

/**
 * Limpia, convierte a minúsculas y deduplica el arreglo de claves de temporada asignadas a un producto.
 *
 * @param {unknown} valor Arreglo crudo de `tbl_productos.temporadas`.
 * @returns {string[]} Lista única y normalizada de claves de temporada.
 */
function normalizarTemporadasArray(valor) {
  if (!Array.isArray(valor)) return [];
  return Array.from(
    new Set(
      valor
        .map(t => String(t || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

/**
 * Indica si un producto tiene una fotografía real cargada y no el ícono genérico de respaldo.
 *
 * @param {object} prod Registro de `tbl_productos`.
 * @returns {boolean} `true` si cuenta con imagen propia lista para publicación web.
 */
function tieneFotoReal(prod) {
  const url = String(prod?.imagen_url || '').trim();
  if (!url) return false;
  const lower = url.toLowerCase();
  if (lower === 'img/icono.png' || lower === '/img/icono.png') return false;
  return true;
}

/**
 * Descompone el campo estructurado `leyenda_exclusividad` (`tag | descripción | destino`)
 * de `tbl_promociones_banners` para editar y previsualizar el banner de forma independiente.
 *
 * @param {string} [leyenda=''] Cadena compuesta almacenada en BD.
 * @param {string} [urlImg=''] URL de fondo o destino legado del banner.
 * @param {string} [claveTemporada=''] Clave de temporada vinculada si aplica.
 * @returns {{ tag: string, desc: string, destino: string }} Partes editables del banner.
 */
function descomponerLeyendaBanner(leyenda = '', urlImg = '', claveTemporada = '') {
  const partes = String(leyenda || '').split('|').map(s => s.trim());
  const tag = partes[0] || 'Promoción';
  const desc = partes[1] || '';
  let destino = partes[2] || '';
  if (!destino) {
    if (claveTemporada) destino = `#temporada:${claveTemporada}`;
    else destino = urlImg && urlImg.startsWith('#') ? urlImg : '#catalogo';
  }
  return { tag, desc, destino };
}

/**
 * Empaqueta el badge corto, texto descriptivo y destino de clic de un banner en el formato
 * `tag | descripción | destino` consumido por el carrusel de la Tienda en Línea.
 *
 * @param {string} tag Etiqueta corta promocional.
 * @param {string} desc Descripción visible del banner.
 * @param {string} destino Ancla/filtro destino (ej. `#oferta`, `#temporada:navidad`, `#catalogo`).
 * @returns {string} Cadena compuesta para guardar en `leyenda_exclusividad`.
 */
function componerLeyendaBanner(tag, desc, destino) {
  return `${(tag || '').trim()} | ${(desc || '').trim()} | ${(destino || '#catalogo').trim()}`;
}

/**
 * Convierte una fecha ISO a formato `YYYY-MM-DD` en zona horaria `America/Mexico_City`
 * para inicializar selectores `<ErpDatePicker>`.
 *
 * @param {string|null|undefined} isoStr Marca de tiempo ISO.
 * @returns {string} Fecha `YYYY-MM-DD` o cadena vacía.
 */
function isoAFechaInput(isoStr) {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Mexico_City',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(d);
  } catch {
    return '';
  }
}

/**
 * Convierte una fecha de calendario (`YYYY-MM-DD`) a marca ISO con huso horario `-06:00` (Puebla),
 * fijando inicio a `00:00:00` o expiración exacta a `23:59:59` (`RN_02_02` / `RN_S04`).
 *
 * @param {string} fechaStr Fecha `YYYY-MM-DD`.
 * @param {boolean} [esFinDeDia=false] Si es `true`, asigna `23:59:59-06:00`.
 * @returns {string|null} Cadena ISO con zona horaria o `null` si no hay fecha.
 */
function fechaInputAIso(fechaStr, esFinDeDia = false) {
  if (!fechaStr) return null;
  return esFinDeDia
    ? `${fechaStr}T23:59:59-06:00`
    : `${fechaStr}T00:00:00-06:00`;
}

/**
 * Evalúa el estado efectivo del descuento de un producto comparando la hora actual contra
 * `descuento_inicio` y `descuento_fin` (`sin_descuento`, `programado`, `vencido`, `vigente_temporal` o `permanente`).
 *
 * @param {object} prod Registro de `tbl_productos`.
 * @returns {{ activoEnTienda: boolean, pctEfectivo: number, estado: string, etiqueta: string }} Estado comercial del descuento.
 */
function evaluarVigenciaDescuento(prod) {
  const pct = Number(prod?.porcentaje_descuento || 0);
  if (pct <= 0) {
    return { activoEnTienda: false, pctEfectivo: 0, estado: 'sin_descuento', etiqueta: 'Precio regular' };
  }

  const ahora = new Date();
  const inicio = prod.descuento_inicio ? new Date(prod.descuento_inicio) : null;
  const fin = prod.descuento_fin ? new Date(prod.descuento_fin) : null;

  if (inicio && ahora < inicio) {
    return {
      activoEnTienda: false,
      pctEfectivo: 0,
      estado: 'programado',
      etiqueta: `Programado (-${pct}% inicia ${isoAFechaInput(prod.descuento_inicio)})`
    };
  }

  if (fin && ahora > fin) {
    return {
      activoEnTienda: false,
      pctEfectivo: 0,
      estado: 'vencido',
      etiqueta: `Vencido (Regresó a precio normal)`
    };
  }

  return {
    activoEnTienda: true,
    pctEfectivo: pct,
    estado: fin ? 'vigente_temporal' : 'permanente',
    etiqueta: fin ? `-${pct}% (Vence ${isoAFechaInput(prod.descuento_fin)} 23:59)` : `-${pct}% activo`
  };
}

/**
 * Evalúa si un banner promocional está visible actualmente en portada verificando su estado
 * manual (`Activo`) y la ventana temporal `fecha_inicio`..`fecha_expiracion` (`RN_S04`).
 *
/**
 * Formatea una fecha ISO (`YYYY-MM-DD...`) a texto breve en español de México sin desfase UTC
 * (ej. `'2026-11-19'` → `'19 nov 2026'`).
 *
 * @param {string|null|undefined} isoStr Cadena ISO o `YYYY-MM-DD`.
 * @param {boolean} [incluirAnio=true] Si se omite, devuelve solo día y mes (`'19 nov'`).
 * @returns {string} Fecha formateada o cadena vacía si no es válida.
 */
function formatearFechaCortaBanner(isoStr, incluirAnio = true) {
  const fechaInput = isoAFechaInput(isoStr);
  if (!fechaInput) return '';
  const [anio, mes, dia] = fechaInput.split('-').map(Number);
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  if (!anio || !mes || !dia || !meses[mes - 1]) return fechaInput;
  return incluirAnio ? `${dia} ${meses[mes - 1]} ${anio}` : `${dia} ${meses[mes - 1]}`;
}

/**
 * Construye una cadena legible para el rango de vigencia de un banner promocional
 * (ej. `'19 nov – 28 nov 2026'` o `'12 nov 2026 – 12 nov 2027'`).
 *
 * @param {string|null|undefined} inicioIso Fecha ISO de inicio.
 * @param {string|null|undefined} finIso Fecha ISO de expiración.
 * @returns {string} Rango legible en español natural.
 */
function formatearRangoVigenciaBanner(inicioIso, finIso) {
  const iniStr = isoAFechaInput(inicioIso);
  const finStr = isoAFechaInput(finIso);
  if (!iniStr && !finStr) return 'Sin límite definido';
  if (iniStr && !finStr) return `Desde ${formatearFechaCortaBanner(iniStr)}`;
  if (!iniStr && finStr) return `Hasta ${formatearFechaCortaBanner(finStr)}`;
  const mismoAnio = iniStr.slice(0, 4) === finStr.slice(0, 4);
  return `${formatearFechaCortaBanner(iniStr, !mismoAnio)} – ${formatearFechaCortaBanner(finStr, true)}`;
}

/**
 * Evalúa si un banner promocional es visible hoy en la portada de la tienda según su estado
 * manual y rango de fechas (`fecha_inicio` / `fecha_expiracion` con vencimiento a las 23:59).
 *
 * @param {object} ban Registro de `tbl_promociones_banners`.
 * @returns {{ visibleEnWeb: boolean, categoriaEstado: 'vigente'|'programado'|'vencido', etiquetaCorta: string, etiqueta: string, clase: string, avisoOculto: string }} Estado de vigencia y metadatos visuales.
 */
function evaluarVigenciaBanner(ban) {
  if (ban.estado !== 'Activo') {
    return {
      visibleEnWeb: false,
      categoriaEstado: 'vencido',
      etiquetaCorta: 'Inhabilitado',
      etiqueta: 'Inhabilitado manualmente',
      clase: 'erp-badge--peligro',
      avisoOculto: 'Este banner está inhabilitado manualmente y actualmente no se muestra en la portada.'
    };
  }

  const ahora = new Date();
  const inicio = ban.fecha_inicio ? new Date(ban.fecha_inicio) : null;
  const fin = ban.fecha_expiracion ? new Date(ban.fecha_expiracion) : null;

  if (inicio && ahora < inicio) {
    const fechaIni = formatearFechaCortaBanner(ban.fecha_inicio);
    return {
      visibleEnWeb: false,
      categoriaEstado: 'programado',
      etiquetaCorta: 'Programado',
      etiqueta: `Programado · Inicia ${fechaIni}`,
      clase: 'erp-badge--uva',
      avisoOculto: `Este banner está programado para iniciar el ${fechaIni} y aún no se muestra en la portada.`
    };
  }

  if (fin && ahora > fin) {
    const fechaFin = formatearFechaCortaBanner(ban.fecha_expiracion);
    return {
      visibleEnWeb: false,
      categoriaEstado: 'vencido',
      etiquetaCorta: 'Vencido',
      etiqueta: `Vencido · ${fechaFin}`,
      clase: 'erp-badge--peligro',
      avisoOculto: 'Este banner está vencido y actualmente no se muestra en la portada.'
    };
  }

  return {
    visibleEnWeb: true,
    categoriaEstado: 'vigente',
    etiquetaCorta: 'Vigente',
    etiqueta: fin ? `Vigente · Hasta ${formatearFechaCortaBanner(ban.fecha_expiracion)}` : 'Vigente en portada',
    clase: 'erp-badge--exito',
    avisoOculto: ''
  };
}

/* ─────────── COMPONENTE PRINCIPAL DE ADMINISTRACIÓN DE CATÁLOGO ─────────── */

/**
 * Pantalla maestra de gestión del catálogo, borradores, bajas lógicas y promociones/banners
 * en SIGE Candy (`admin`). La escritura de eventos de auditoría se mantiene activa hacia
 * `tbl_bitacora_auditoria` y su consulta vive exclusivamente en `/auditoria`.
 *
 * @returns {JSX.Element} Interfaz administrativa multi-pestaña con inspector lateral y modales.
 */
export default function CatalogoAdminPage() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();

  const hoyStr = isoAFechaInput(new Date().toISOString());

  const [usuarioActual, setUsuarioActual] = useState({
    id_usuario: null,
    nombre: 'Colaborador',
    correo: '',
    rol: ''
  });
  const [accesoValidado, setAccesoValidado] = useState(false);
  const permisos = useMemo(
    () => obtenerPermisosCatalogo(usuarioActual.rol),
    [usuarioActual.rol]
  );

  /**
   * Invoca `/api/erp/catalogo` adjuntando credenciales de sesión de SIGE Candy para que
   * todas las escrituras del módulo pasen por la validación RBAC y whitelist en servidor.
   *
   * @param {'POST'|'PATCH'|'DELETE'} metodo Verbo HTTP.
   * @param {object} payload Cuerpo JSON con `accion` y parámetros.
   * @returns {Promise<object>} Respuesta JSON confirmada.
   */
  async function llamarApiCatalogo(metodo, payload) {
    const authHeaders = await obtenerHeadersAuthErp(supabase);
    const res = await fetch('/api/erp/catalogo', {
      method: metodo,
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || 'No tienes permiso o no se pudo completar la operación.');
    }
    return data;
  }

  const [tab, setTab] = useState('productos'); // 'productos' | 'borradores' | 'bajas' | 'banners'

  /**
   * Cambia la pestaña activa del módulo, sincroniza la URL (`/catalogo-admin?tab=banners`
   * cuando corresponde) y emite el evento `sige-catalogo-tab` para actualizar el resaltado del sidebar.
   *
   * @param {'productos'|'borradores'|'bajas'|'banners'} nuevoTab Pestaña destino.
   * @returns {void}
   */
  function cambiarTabCatalogo(nuevoTab) {
    const tabSeguro = nuevoTab === 'banners' && !permisos.puedeGestionarBanners ? 'productos' : nuevoTab;
    setTab(tabSeguro);
    if (typeof window !== 'undefined') {
      const url = tabSeguro === 'banners' ? '/catalogo-admin?tab=banners' : '/catalogo-admin';
      window.history.replaceState(null, '', url);
      window.dispatchEvent(new CustomEvent('sige-catalogo-tab', { detail: tabSeguro }));
    }
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const tabsValidas = ['productos', 'borradores', 'bajas', 'banners'];

    /**
     * Redirige enlaces legados (`?tab=bitacora` / `?tab=auditoria`) al módulo dedicado
     * **Bitácora y Accesos** (`/auditoria`) cuando la sesión activa tiene permiso `admin`;
     * en caso contrario limpia el parámetro y muestra la pestaña principal del catálogo.
     */
    const manejarRedireccionBitacoraLegada = () => {
      let rolLocal = null;
      try {
        const raw = window.localStorage.getItem('candy_erp_sesion');
        if (raw) rolLocal = JSON.parse(raw)?.rol || null;
      } catch {
        rolLocal = null;
      }
      if (rolLocal === 'admin') {
        router.replace('/auditoria');
      } else {
        setTab('productos');
        window.history.replaceState(null, '', '/catalogo-admin');
      }
    };

    const sincronizarDesdeUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const t = params.get('tab');
      if (t === 'bitacora' || t === 'auditoria') {
        manejarRedireccionBitacoraLegada();
        return;
      }
      if (t && tabsValidas.includes(t)) {
        setTab(t);
      } else {
        setTab(prev => (prev === 'banners' ? 'productos' : prev));
      }
    };
    const manejarEventoMenu = e => {
      if (e.detail === 'bitacora' || e.detail === 'auditoria') {
        manejarRedireccionBitacoraLegada();
        return;
      }
      if (e.detail && tabsValidas.includes(e.detail)) {
        setTab(e.detail);
      }
    };
    sincronizarDesdeUrl();
    window.addEventListener('popstate', sincronizarDesdeUrl);
    window.addEventListener('sige-catalogo-tab', manejarEventoMenu);
    return () => {
      window.removeEventListener('popstate', sincronizarDesdeUrl);
      window.removeEventListener('sige-catalogo-tab', manejarEventoMenu);
    };
  }, [router]);
  const [modoVista, setModoVista] = useState('categorias');
  const [productos, setProductos] = useState([]);
  const [categorias, setCategorias] = useState([]);
  const [temporadas, setTemporadas] = useState([]);
  const [banners, setBanners] = useState([]);
  const [cargando, setCargando] = useState(true);

  // Filtros de productos publicados en Tienda Web
  const [busqueda, setBusqueda] = useState('');
  const [filtroCat, setFiltroCat] = useState('todas');
  const [filtroMarca, setFiltroMarca] = useState('todas');
  const [filtroTemporada, setFiltroTemporada] = useState('todas');
  const [filtroStock, setFiltroStock] = useState('todos');
  const [filtroOferta, setFiltroOferta] = useState('todos');
  const [ordenPor, setOrdenPor] = useState('categoria');
  const [masFiltrosAbierto, setMasFiltrosAbierto] = useState(false);
  const [paginaActual, setPaginaActual] = useState(1);
  const [porPagina, setPorPagina] = useState(24);
  const [categoriasExpandidas, setCategoriasExpandidas] = useState({});

  // Estado y filtros de pestaña Borradores
  const [busquedaBorradores, setBusquedaBorradores] = useState('');
  const [filtroCatBorradores, setFiltroCatBorradores] = useState('todas');
  const [filtroTempBorradores, setFiltroTempBorradores] = useState('todas');
  const [filtroCalidadBorradores, setFiltroCalidadBorradores] = useState('todos');
  const [paginaBorradores, setPaginaBorradores] = useState(1);
  const [porPaginaBorradores, setPorPaginaBorradores] = useState(24);
  const [seleccionBorradores, setSeleccionBorradores] = useState([]);
  const [subiendoFotoId, setSubiendoFotoId] = useState(null);
  const [dragOverBorradorId, setDragOverBorradorId] = useState(null);
  const [publicandoMasivo, setPublicandoMasivo] = useState(false);
  const [eliminandoBorradores, setEliminandoBorradores] = useState(false);
  const [prodPreviewWeb, setProdPreviewWeb] = useState(null);
  const [cerrandoPreview, setCerrandoPreview] = useState(false);

  // Filtros y estado de reactivación para productos dados de baja
  const [busquedaBajas, setBusquedaBajas] = useState('');
  const [filtroMotivoBaja, setFiltroMotivoBaja] = useState('todos');
  const [reactivandoId, setReactivandoId] = useState(null);

  // Paneles desplegables superiores ('descuentos_masivos' | 'importar_excel' | 'subida_fotos' | null),
  // drawer lateral de Alta de Producto y modales/drawers de Promociones y Banners (vía createPortal)
  const [panelAbierto, setPanelAbierto] = useState(null);
  const [altaAbierta, setAltaAbierta] = useState(false);
  const [cerrandoAlta, setCerrandoAlta] = useState(false);
  const [guardandoNuevoProd, setGuardandoNuevoProd] = useState(false);
  const [busquedaBanners, setBusquedaBanners] = useState('');
  const [filtroEstadoBanners, setFiltroEstadoBanners] = useState('todos'); // 'todos' | 'vigente' | 'programado' | 'vencido'
  const [bannerPreviewId, setBannerPreviewId] = useState(null);
  const [cerrandoBannerPreview, setCerrandoBannerPreview] = useState(false);
  const [bannerDrawerModo, setBannerDrawerModo] = useState(null); // null | 'nuevo' | 'editar'
  const [cerrandoBannerDrawer, setCerrandoBannerDrawer] = useState(false);
  const [bannerEditandoId, setBannerEditandoId] = useState(null);
  const [eliminandoBannerId, setEliminandoBannerId] = useState(null);

  // Galerías multi-imagen (tbl_producto_imagenes) y mapa opcional de Prefijo_Foto leído de Excel
  const [imagenesPorProducto, setImagenesPorProducto] = useState({});
  const [galeriaNuevoProd, setGaleriaNuevoProd] = useState([]);
  const [galeriaInspector, setGaleriaInspector] = useState([]);
  const [subiendoGaleria, setSubiendoGaleria] = useState(false);
  const [mapaPrefijosExcel, setMapaPrefijosExcel] = useState(null);

  // Motor de Descuentos Masivos con Vigencia Programada y Temporadas
  const [descMasivo, setDescMasivo] = useState({
    alcance: 'categoria',
    id_categoria: '',
    marca: 'Ricolino',
    temporada: '',
    porcentaje: 10,
    modalidadVigencia: 'programado',
    fecha_inicio: hoyStr,
    fecha_fin: ''
  });
  const [aplicandoDescuento, setAplicandoDescuento] = useState(false);

  // Inspector lateral de producto
  const [prodSeleccionado, setProdSeleccionado] = useState(null);
  const [cerrandoInspector, setCerrandoInspector] = useState(false);
  const [guardandoDetalle, setGuardandoDetalle] = useState(false);
  const [mostrarConfirmarBaja, setMostrarConfirmarBaja] = useState(false);
  const [datosBaja, setDatosBaja] = useState({
    motivo: MOTIVOS_BAJA[0],
    comentario: ''
  });

  const [subiendoBanner, setSubiendoBanner] = useState(false);

  const [nuevoProd, setNuevoProd] = useState({
    codigo_barras: '',
    nombre_dulce: '',
    descripcion: '',
    id_categoria: 1,
    marca: 'Ricolino',
    temporadas: [],
    presentacion: 'Bolsa 1 kg',
    piezas_por_paquete: 0,
    etiqueta_web: 'normal',
    precio_unitario: '',
    porcentaje_descuento: 0,
    descuento_inicio: '',
    descuento_fin: '',
    tope_maximo_compra: 20,
    stock_web: 0,
    es_transaccional: true,
    publicado_web: false,
    imagen_url: ''
  });

  const [nuevoBanner, setNuevoBanner] = useState({
    titulo: '¡Gran Fiesta del Dulce!',
    porcentaje_descuento: 10,
    tag_corto: 'Promoción exclusiva',
    descripcion_banner: 'Aprovecha descuentos especiales en tus dulces favoritos por tiempo limitado.',
    destino: '#oferta',
    clave_temporada: '',
    fecha_inicio: hoyStr,
    fecha_expiracion: '',
    imagen_banner_url: '',
    estado: 'Activo'
  });
  const [archivoBannerNuevo, setArchivoBannerNuevo] = useState(null);
  const [previewBannerNuevo, setPreviewBannerNuevo] = useState('');
  const [archivosBannersEdit, setArchivosBannersEdit] = useState({});
  const [previewsBannersEdit, setPreviewsBannersEdit] = useState({});

  useEffect(() => {
    const rafInit = requestAnimationFrame(() => {
      const prefijosGuardados = leerMapaPrefijosExcelGuardado();
      if (prefijosGuardados) setMapaPrefijosExcel(prefijosGuardados);
      identificarUsuarioSesion();
      cargarDatos();
    });
    return () => cancelAnimationFrame(rafInit);
  }, []);

  /**
   * Fusiona y persiste en `localStorage` el mapa `Prefijo_Foto -> SKU` leído desde Excel
   * para mantener emparejamiento exacto en Subida Masiva incluso si se recarga la página.
   *
   * @param {Map<string, string>} mapaNuevo Entradas detectadas en el archivo Excel recién cargado.
   * @returns {void}
   */
  function manejarPrefijosExcelDetectados(mapaNuevo) {
    if (!mapaNuevo || mapaNuevo.size === 0) return;
    setMapaPrefijosExcel(prev => {
      const combinado = new Map(prev ? prev.entries() : []);
      mapaNuevo.forEach((sku, prefijo) => {
        combinado.set(prefijo, sku);
      });
      persistirMapaPrefijosExcel(combinado);
      return combinado;
    });
  }

  /**
   * Limpia los prefijos `Prefijo_Foto` persistidos en `localStorage` y en estado local.
   *
   * @returns {void}
   */
  function limpiarPrefijosExcelGuardados() {
    persistirMapaPrefijosExcel(null);
    setMapaPrefijosExcel(null);
    notificarExito('Prefijos limpiados', 'Se borraron los prefijos de Excel guardados en este navegador.');
  }

  useEffect(() => {
    const raf = requestAnimationFrame(() => setPaginaActual(1));
    return () => cancelAnimationFrame(raf);
  }, [busqueda, filtroCat, filtroMarca, filtroTemporada, filtroStock, filtroOferta, ordenPor, porPagina]);

  useEffect(() => {
    const raf = requestAnimationFrame(() => setPaginaBorradores(1));
    return () => cancelAnimationFrame(raf);
  }, [busquedaBorradores, filtroCatBorradores, filtroTempBorradores, filtroCalidadBorradores, porPaginaBorradores]);

  /**
   * Cierra el drawer de Alta de Producto respetando la animación de salida (200 ms)
   * y bloquea cierres accidentales mientras hay una operación de guardado en curso.
   *
   * @returns {void}
   */
  function cerrarDrawerAlta() {
    if (cerrandoAlta || guardandoNuevoProd) return;
    setCerrandoAlta(true);
    setTimeout(() => {
      setAltaAbierta(false);
      setCerrandoAlta(false);
    }, 200);
  }

  /**
   * Cierra el modal de Vista previa en tienda respetando su animación CSS de salida (200 ms).
   *
   * @returns {void}
   */
  function cerrarModalPreview() {
    if (cerrandoPreview) return;
    setCerrandoPreview(true);
    setTimeout(() => {
      setProdPreviewWeb(null);
      setCerrandoPreview(false);
    }, 200);
  }

  /**
   * Abre el modal `"Vista previa en tienda"` para un banner existente sin alterar el scroll de la página.
   *
   * @param {number|string} idPromocion Identificador del banner en `tbl_promociones_banners`.
   * @returns {void}
   */
  function abrirPreviewBanner(idPromocion) {
    setCerrandoBannerPreview(false);
    setBannerPreviewId(idPromocion);
  }

  /**
   * Cierra el modal de vista previa de banner respetando su animación de salida (200 ms).
   *
   * @returns {void}
   */
  function cerrarPreviewBanner() {
    if (cerrandoBannerPreview) return;
    setCerrandoBannerPreview(true);
    setTimeout(() => {
      setBannerPreviewId(null);
      setCerrandoBannerPreview(false);
    }, 200);
  }

  /**
   * Abre el drawer lateral en modo creación para registrar un nuevo banner promocional.
   *
   * @returns {void}
   */
  function abrirDrawerNuevoBanner() {
    setBannerEditandoId(null);
    setCerrandoBannerDrawer(false);
    setBannerDrawerModo('nuevo');
  }

  /**
   * Abre el drawer lateral en modo edición para configurar un banner existente.
   *
   * @param {number|string} idPromocion Identificador del banner a configurar.
   * @returns {void}
   */
  function abrirDrawerEditarBanner(idPromocion) {
    setBannerEditandoId(idPromocion);
    setCerrandoBannerDrawer(false);
    setBannerDrawerModo('editar');
  }

  /**
   * Cierra el drawer de creación/edición de banner respetando su transición de salida (200 ms)
   * y protegiendo operaciones de guardado o eliminación en curso.
   *
   * @returns {void}
   */
  function cerrarDrawerBanner() {
    if (cerrandoBannerDrawer || subiendoBanner || eliminandoBannerId) return;
    setCerrandoBannerDrawer(true);
    setTimeout(() => {
      setBannerDrawerModo(null);
      setBannerEditandoId(null);
      setCerrandoBannerDrawer(false);
    }, 200);
  }

  useEffect(() => {
    const hayOverlayAbierto = Boolean(
      prodSeleccionado || prodPreviewWeb || altaAbierta || bannerPreviewId || bannerDrawerModo
    );
    if (hayOverlayAbierto) {
      document.body.style.overflow = 'hidden';
      const alEscape = e => {
        if (e.key !== 'Escape') return;
        if (bannerPreviewId) {
          cerrarPreviewBanner();
        } else if (bannerDrawerModo) {
          cerrarDrawerBanner();
        } else if (prodPreviewWeb) {
          cerrarModalPreview();
        } else if (altaAbierta) {
          cerrarDrawerAlta();
        } else if (prodSeleccionado) {
          cerrarInspector();
        }
      };
      document.addEventListener('keydown', alEscape);
      return () => {
        document.body.style.overflow = '';
        document.removeEventListener('keydown', alEscape);
      };
    }
    document.body.style.overflow = '';
    return undefined;
  }, [prodSeleccionado, prodPreviewWeb, altaAbierta, bannerPreviewId, bannerDrawerModo]);

  /* ─────────── SESIÓN, BITÁCORA, INSPECTOR Y CARGA DE CATÁLOGO ─────────── */

  /**
   * Identifica al colaborador en sesión combinando `localStorage.candy_erp_sesion` con
   * `tbl_perfiles_usuarios` para atribuir responsablemente cada alta, edición, baja y registro en bitácora.
   *
   * @returns {Promise<void>}
   */
  async function identificarUsuarioSesion() {
    let perfilFinal = {
      id_usuario: null,
      nombre: 'Colaborador',
      correo: '',
      rol: ''
    };

    try {
      const guardada = localStorage.getItem('candy_erp_sesion');
      if (guardada) {
        const parsed = JSON.parse(guardada);
        perfilFinal = {
          id_usuario: parsed.id_usuario || null,
          nombre: parsed.nombre || parsed.nombre_completo || 'Colaborador',
          correo: parsed.correo || parsed.email || '',
          rol: String(parsed.rol || '').trim()
        };
      }
    } catch (_) {}

    try {
      const { data: authData } = await supabase.auth.getUser();
      if (authData?.user) {
        const { data: perfilDB } = await supabase
          .from('tbl_perfiles_usuarios')
          .select('*')
          .eq('id_usuario', authData.user.id)
          .single();

        if (perfilDB) {
          perfilFinal = {
            id_usuario: authData.user.id,
            nombre: perfilDB.nombre_completo || authData.user.email,
            correo: authData.user.email,
            rol: String(perfilDB.rol || '').trim()
          };
          localStorage.setItem('candy_erp_sesion', JSON.stringify(perfilFinal));
        }
      }
    } catch (_) {}

    const permsResueltos = obtenerPermisosCatalogo(perfilFinal.rol);
    if (!permsResueltos.puedeVerCatalogo) {
      router.replace('/inicio');
      return;
    }

    setUsuarioActual(perfilFinal);
    setAccesoValidado(true);

    // Si un rol sin acceso a banners (ej. asesor_crm) entra directo a `?tab=banners`, redirigir limpiamente
    if (typeof window !== 'undefined' && !permsResueltos.puedeGestionarBanners) {
      const params = new URLSearchParams(window.location.search);
      if (params.get('tab') === 'banners') {
        setTab('productos');
        router.replace('/catalogo-admin', { scroll: false });
        window.dispatchEvent(new CustomEvent('sige-catalogo-tab', { detail: 'productos' }));
      }
    }
  }

  /**
   * Inserta un evento inmutable en `tbl_bitacora_auditoria` bajo el módulo `'Catálogo y Precios'`
   * registrando referencia, descripción del cambio y valores anterior/nuevo.
   *
   * @param {object} entrada Datos del evento a auditar.
   * @returns {Promise<void>}
   */
  async function registrarEnBitacora({
    tipo_accion,
    id_referencia = '',
    nombre_referencia,
    descripcion_cambio,
    valor_anterior = null,
    valor_nuevo = null
  }) {
    await supabase.from('tbl_bitacora_auditoria').insert([{
      modulo: 'Catálogo y Precios',
      tipo_accion,
      id_referencia: String(id_referencia || ''),
      nombre_referencia,
      descripcion_cambio,
      valor_anterior,
      valor_nuevo,
      usuario_id: usuarioActual.id_usuario || null,
      usuario_nombre: usuarioActual.nombre,
      usuario_correo: usuarioActual.correo || null,
      usuario_rol: usuarioActual.rol || 'admin'
    }]);
  }

  /**
   * Abre el panel inspector lateral de un producto precargando sus campos normalizados,
   * fechas de vigencia convertidas a `YYYY-MM-DD` y datos de baja previos.
   *
   * @param {object} prod Registro de `tbl_productos` a inspeccionar o editar.
   * @returns {void}
   */
  function abrirInspectorProducto(prod) {
    setCerrandoInspector(false);
    setMostrarConfirmarBaja(false);
    setDatosBaja({
      motivo: prod.motivo_baja || MOTIVOS_BAJA[0],
      comentario: prod.comentario_baja || ''
    });
    setProdSeleccionado({
      ...prod,
      marca: normalizarMarca(prod.marca),
      temporadas: normalizarTemporadasArray(prod.temporadas),
      piezas_por_paquete: Number(prod.piezas_por_paquete || 0),
      etiqueta_web: prod.etiqueta_web || 'normal',
      publicado_web: prod.publicado_web !== false,
      _fechaInicioInput: isoAFechaInput(prod.descuento_inicio),
      _fechaFinInput: isoAFechaInput(prod.descuento_fin)
    });

    // Inicializamos la galería del inspector desde `tbl_producto_imagenes`; si el producto
    // aún solo tiene `imagen_url` heredada, la mostramos como vista 'frente' para conservar compatibilidad.
    const galGuardada = imagenesPorProducto[prod.id_producto] || [];
    if (galGuardada.length > 0) {
      setGaleriaInspector(
        galGuardada.map((img, idx) => ({
          ...img,
          orden: idx + 1,
          es_principal: idx === 0
        }))
      );
    } else if (tieneFotoReal(prod)) {
      setGaleriaInspector([
        {
          id_local: `legacy-${prod.id_producto}`,
          url: prod.imagen_url,
          storage_path: null,
          etiqueta_vista: 'frente',
          orden: 1,
          es_principal: true,
          alt_text: prod.nombre_dulce || ''
        }
      ]);
    } else {
      setGaleriaInspector([]);
    }
  }

  // Salto directo desde el buscador global Ctrl + K (?ver=<id_producto> o evento sige-ver-registro)
  useEffect(() => {
    if (cargando || typeof window === 'undefined') return;

    const abrirPorId = verId => {
      if (!verId) return;
      const encontrado = productos.find(p => String(p.id_producto) === String(verId));
      if (encontrado) {
        if (encontrado.activo === false) {
          setTab('bajas');
        } else if (encontrado.publicado_web === false) {
          setTab('borradores');
        } else {
          setTab('productos');
        }
        abrirInspectorProducto(encontrado);
      }
      router.replace('/catalogo-admin', { scroll: false });
    };

    const rafDeepLink = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.search);
      const ver = params.get('ver');
      if (ver) abrirPorId(ver);
    });

    const alEventoRegistro = e => {
      if (e.detail?.ruta === '/catalogo-admin' && e.detail?.ver) {
        abrirPorId(e.detail.ver);
      }
    };

    window.addEventListener('sige-ver-registro', alEventoRegistro);
    return () => {
      cancelAnimationFrame(rafDeepLink);
      window.removeEventListener('sige-ver-registro', alEventoRegistro);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cargando, productos, router]);

  /**
   * Cierra el panel inspector lateral respetando la animación CSS de salida (250 ms).
   *
   * @returns {void}
   */
  function cerrarInspector() {
    setCerrandoInspector(true);
    setTimeout(() => {
      setProdSeleccionado(null);
      setCerrandoInspector(false);
      setMostrarConfirmarBaja(false);
    }, 250);
  }

  /**
   * Carga en paralelo categorías, productos, galería multi-foto, banners y temporadas
   * desde Supabase, depurando automáticamente la selección de borradores ya publicados o eliminados.
   *
   * @returns {Promise<void>}
   */
  async function cargarDatos() {
    setCargando(true);
    const [{ data: cats }, { data: prods }, { data: imgs }, { data: bans }, { data: temps }] = await Promise.all([
      supabase.from('tbl_categorias').select('*').order('id_categoria'),
      supabase.from('tbl_productos').select('*, tbl_categorias(nombre_categoria, slug)').order('id_producto'),
      supabase.from('tbl_producto_imagenes').select('*').order('orden', { ascending: true }),
      supabase.from('tbl_promociones_banners').select('*').order('id_promocion'),
      supabase.from('tbl_temporadas').select('*').order('fecha_inicio', { ascending: false })
    ]);

    if (cats) {
      setCategorias(cats);
      if (!descMasivo.id_categoria && cats.length > 0) {
        setDescMasivo(prev => ({ ...prev, id_categoria: String(cats[0].id_categoria) }));
      }
    }

    if (temps) {
      setTemporadas(temps);
      if (!descMasivo.temporada && temps.length > 0) {
        setDescMasivo(prev => ({ ...prev, temporada: temps[0].clave }));
      }
    }

    if (prods) {
      setProductos(prods);
      const idsBorradoresVigentes = new Set(
        prods.filter(p => p.activo !== false && p.publicado_web === false).map(p => p.id_producto)
      );
      setSeleccionBorradores(prev => prev.filter(id => idsBorradoresVigentes.has(id)));
    }
    if (imgs) {
      const agrupadas = {};
      imgs.forEach(img => {
        if (!agrupadas[img.id_producto]) agrupadas[img.id_producto] = [];
        agrupadas[img.id_producto].push(img);
      });
      setImagenesPorProducto(agrupadas);
    }
    if (bans) {
      setBanners(bans);
    }
    setCargando(false);
  }

  // Series únicas de temporadas creadas en /metricas
  const seriesTemporadas = useMemo(() => {
    const mapa = new Map();
    temporadas.forEach(t => {
      const clave = String(t.clave || '').trim().toLowerCase();
      if (!clave) return;
      const nombreLimpio = String(t.nombre || '').replace(/\s*\b20\d{2}\b\s*/g, ' ').trim() || t.nombre;
      if (!mapa.has(clave)) {
        mapa.set(clave, {
          clave,
          nombre: nombreLimpio,
          etiqueta: `${nombreLimpio} (${t.anio})`,
          color_hex: t.color_hex || '#3C1053'
        });
      }
    });
    return Array.from(mapa.values());
  }, [temporadas]);

  const nombreTemporada = clave => {
    const k = String(clave || '').trim().toLowerCase();
    const found = seriesTemporadas.find(s => s.clave === k);
    return found ? found.nombre : clave;
  };

  // Segmentación limpia del catálogo
  const productosPublicados = productos.filter(p => p.activo !== false && p.publicado_web !== false);
  const productosBorradores = productos.filter(p => p.activo !== false && p.publicado_web === false);
  const productosInactivos = productos.filter(p => p.activo === false);

  // Marcas comerciales
  const marcasComerciales = useMemo(() => {
    const limpias = productos
      .map(p => normalizarMarca(p.marca))
      .filter(m => m !== SIN_MARCA);

    return Array.from(new Set([...MARCAS_DISPONIBLES_BASE, ...limpias])).sort((a, b) =>
      a.localeCompare(b, 'es')
    );
  }, [productos]);

  // Destinos de banners dinámicos (incluye #temporada:clave)
  const destinosBanner = useMemo(() => {
    const base = [
      { valor: '#oferta', etiqueta: 'Promoción: Productos con descuento activo (Buen Fin / Ofertas)' },
      { valor: '#catalogo', etiqueta: 'Catálogo completo (Todos los productos)' },
      { valor: '#pinata', etiqueta: 'Sección: Armador de Piñata interactivo' },
      { valor: '#aguinaldos', etiqueta: 'Sección: Armador de Aguinaldos (Bolsitas)' }
    ];

    const deTemporadas = seriesTemporadas.map(s => ({
      valor: `#temporada:${s.clave}`,
      etiqueta: `Temporada: ${s.nombre}`
    }));

    const deCategorias = categorias.map(c => ({
      valor: `#cat:${c.slug || c.nombre_categoria.toLowerCase()}`,
      etiqueta: `Categoría: ${c.nombre_categoria}`
    }));

    const deMarcas = marcasComerciales.map(m => ({
      valor: `#marca:${m}`,
      etiqueta: `Marca: ${m}`
    }));

    return [...base, ...deTemporadas, ...deCategorias, ...deMarcas];
  }, [categorias, marcasComerciales, seriesTemporadas]);

  const opcionesDestinoBanner = useMemo(
    () => destinosBanner.map(d => ({ value: d.valor, label: d.etiqueta })),
    [destinosBanner]
  );

  const opcionesTemporadaConTodas = useMemo(
    () => [
      { value: 'todas', label: 'Todas las temporadas' },
      { value: '__sin_temporada__', label: 'Solo línea regular (sin temporada)' },
      ...seriesTemporadas.map(s => ({
        value: s.clave,
        label: s.nombre
      }))
    ],
    [seriesTemporadas]
  );

  const opcionesTemporadaSimple = useMemo(
    () =>
      seriesTemporadas.map(s => ({
        value: s.clave,
        label: s.nombre
      })),
    [seriesTemporadas]
  );

  const resolverImagenProducto = url => {
    if (!url) return '/img/ICONO.png';
    if (url.startsWith('blob:') || url.startsWith('http') || url.startsWith('data:')) return url;
    return `/${url.replace(/^\//, '')}`;
  };

  const esUrlImagenFondo = url => {
    if (!url) return false;
    return (
      url.startsWith('http') ||
      url.startsWith('blob:') ||
      url.startsWith('data:') ||
      url.startsWith('/img/') ||
      url.startsWith('img/')
    );
  };

  const construirEstiloFondoBanner = (urlImagen, indice = 0) => {
    if (esUrlImagenFondo(urlImagen)) {
      const rutaLimpia = urlImagen.startsWith('img/') ? `/${urlImagen}` : urlImagen;
      return {
        backgroundImage: `linear-gradient(90deg, rgba(20, 8, 32, 0.72) 0%, rgba(20, 8, 32, 0.28) 65%, rgba(20, 8, 32, 0.15) 100%), url("${rutaLimpia}")`,
        backgroundSize: 'cover',
        backgroundPosition: 'center'
      };
    }
    return {
      backgroundImage: FONDOS_ORIGINALES[indice % FONDOS_ORIGINALES.length]
    };
  };

  /* ─────────── FILTRADO DE PRODUCTOS EN TIENDA WEB ─────────── */
  const productosFiltrados = productosPublicados
    .filter(p => {
      if (filtroCat !== 'todas' && String(p.id_categoria) !== String(filtroCat)) return false;

      const marcaNorm = normalizarMarca(p.marca);
      if (filtroMarca !== 'todas' && marcaNorm.toLowerCase() !== filtroMarca.toLowerCase()) return false;

      const tempsProd = normalizarTemporadasArray(p.temporadas);
      if (filtroTemporada !== 'todas') {
        if (filtroTemporada === '__sin_temporada__' && tempsProd.length > 0) return false;
        if (filtroTemporada !== '__sin_temporada__' && !tempsProd.includes(filtroTemporada)) return false;
      }

      const stock = Number(p.stock_web || 0);
      if (filtroStock === 'disponible' && stock <= 0) return false;
      if (filtroStock === 'bajo' && (stock <= 0 || stock > 10)) return false;
      if (filtroStock === 'agotado' && stock > 0) return false;

      const vig = evaluarVigenciaDescuento(p);
      const piezas = Number(p.piezas_por_paquete || 0);
      const slugCat = p.tbl_categorias?.slug || '';

      if (filtroOferta === 'con_descuento' && !vig.activoEnTienda) return false;
      if (filtroOferta === 'sin_descuento' && vig.activoEnTienda) return false;
      if (filtroOferta === 'vencidos' && vig.estado !== 'vencido') return false;
      if (filtroOferta === 'aguinaldos' && !(piezas > 0 && slugCat !== 'fiesta')) return false;
      if (filtroOferta === 'sin_piezas' && piezas > 0) return false;
      if (filtroOferta === 'top' && p.etiqueta_web !== 'top') return false;
      if (filtroOferta === 'nuevo' && p.etiqueta_web !== 'nuevo') return false;

      if (busqueda.trim()) {
        const texto = `${p.codigo_barras} ${p.nombre_dulce} ${marcaNorm} ${p.presentacion || ''} ${tempsProd.join(' ')}`.toLowerCase();
        if (!texto.includes(busqueda.trim().toLowerCase())) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (ordenPor === 'nombre') return a.nombre_dulce.localeCompare(b.nombre_dulce, 'es');
      if (ordenPor === 'precio_asc') return Number(a.precio_unitario) - Number(b.precio_unitario);
      if (ordenPor === 'precio_desc') return Number(b.precio_unitario) - Number(a.precio_unitario);
      if (ordenPor === 'stock_asc') return Number(a.stock_web) - Number(b.stock_web);
      if (ordenPor === 'descuento_desc') return Number(b.porcentaje_descuento || 0) - Number(a.porcentaje_descuento || 0);
      return Number(a.id_categoria) - Number(b.id_categoria) || a.id_producto - b.id_producto;
    });

  const totalPaginas = Math.max(1, Math.ceil(productosFiltrados.length / porPagina));
  const pagSegura = Math.min(paginaActual, totalPaginas);
  const indiceInicio = (pagSegura - 1) * porPagina;
  const productosPaginados = productosFiltrados.slice(indiceInicio, indiceInicio + porPagina);

  const hayFiltrosActivos =
    busqueda !== '' ||
    filtroCat !== 'todas' ||
    filtroMarca !== 'todas' ||
    filtroTemporada !== 'todas' ||
    filtroStock !== 'todos' ||
    filtroOferta !== 'todos';

  /**
   * Restablece todos los filtros, ordenamiento y paginación de la pestaña de productos publicados.
   *
   * @returns {void}
   */
  function limpiarFiltros() {
    setBusqueda('');
    setFiltroCat('todas');
    setFiltroMarca('todas');
    setFiltroTemporada('todas');
    setFiltroStock('todos');
    setFiltroOferta('todos');
    setOrdenPor('categoria');
    setPaginaActual(1);
  }

  /* ─────────── FILTRADO Y MÉTRICAS DE BORRADORES ─────────── */
  const resumenBorradores = useMemo(() => {
    let listos = 0;
    let conFoto = 0;
    let sinFoto = 0;
    let sinStock = 0;

    productosBorradores.forEach(p => {
      const foto = tieneFotoReal(p);
      const stock = Number(p.stock_web || 0) > 0;
      if (foto) conFoto++;
      else sinFoto++;
      if (!stock) sinStock++;
      if (foto && stock) listos++;
    });

    return { listos, conFoto, sinFoto, sinStock };
  }, [productosBorradores]);

  const borradoresFiltrados = productosBorradores
    .filter(p => {
      if (filtroCatBorradores !== 'todas' && String(p.id_categoria) !== String(filtroCatBorradores)) return false;

      const tempsProd = normalizarTemporadasArray(p.temporadas);
      if (filtroTempBorradores !== 'todas') {
        if (filtroTempBorradores === '__sin_temporada__' && tempsProd.length > 0) return false;
        if (filtroTempBorradores !== '__sin_temporada__' && !tempsProd.includes(filtroTempBorradores)) return false;
      }

      const foto = tieneFotoReal(p);
      const stock = Number(p.stock_web || 0) > 0;

      if (filtroCalidadBorradores === 'listos' && !(foto && stock)) return false;
      if (filtroCalidadBorradores === 'con_foto' && !foto) return false;
      if (filtroCalidadBorradores === 'sin_foto' && foto) return false;
      if (filtroCalidadBorradores === 'sin_stock' && stock) return false;

      if (busquedaBorradores.trim()) {
        const marcaNorm = normalizarMarca(p.marca);
        const txt = `${p.codigo_barras} ${p.nombre_dulce} ${marcaNorm} ${p.presentacion || ''}`.toLowerCase();
        if (!txt.includes(busquedaBorradores.trim().toLowerCase())) return false;
      }
      return true;
    })
    .sort((a, b) => b.id_producto - a.id_producto);

  const totalPagBorradores = Math.max(1, Math.ceil(borradoresFiltrados.length / porPaginaBorradores));
  const pagBorrSegura = Math.min(paginaBorradores, totalPagBorradores);
  const inicioBorradores = (pagBorrSegura - 1) * porPaginaBorradores;
  const borradoresPaginados = borradoresFiltrados.slice(inicioBorradores, inicioBorradores + porPaginaBorradores);

  /**
   * Alterna la selección individual de un borrador para acciones masivas (publicar o eliminar).
   *
   * @param {number} idProducto Identificador `id_producto` del borrador.
   * @returns {void}
   */
  function toggleSeleccionBorrador(idProducto) {
    setSeleccionBorradores(prev =>
      prev.includes(idProducto) ? prev.filter(x => x !== idProducto) : [...prev, idProducto]
    );
  }

  /**
   * Selecciona en lote un subconjunto rápido de borradores filtrados (`ninguno`, `todos_filtrados`,
   * `con_foto` o `listos` con fotografía y stock PEPS mayor a 0).
   *
   * @param {'ninguno'|'todos_filtrados'|'con_foto'|'listos'} tipo Criterio de selección masiva.
   * @returns {void}
   */
  function seleccionarGrupoBorradores(tipo) {
    if (tipo === 'ninguno') {
      setSeleccionBorradores([]);
      return;
    }
    if (tipo === 'todos_filtrados') {
      setSeleccionBorradores(borradoresFiltrados.map(p => p.id_producto));
      return;
    }
    if (tipo === 'con_foto') {
      const ids = borradoresFiltrados.filter(p => tieneFotoReal(p)).map(p => p.id_producto);
      setSeleccionBorradores(ids);
      if (ids.length === 0) notificarError('Sin coincidencias', 'Ningún borrador filtrado tiene fotografía todavía.');
      return;
    }
    if (tipo === 'listos') {
      const ids = borradoresFiltrados
        .filter(p => tieneFotoReal(p) && Number(p.stock_web || 0) > 0)
        .map(p => p.id_producto);
      setSeleccionBorradores(ids);
      if (ids.length === 0) notificarError('Sin coincidencias', 'Aún no hay borradores con foto y stock PEPS mayor a 0.');
    }
  }

  /**
   * Publica uno o varios productos desde la bandeja de Borradores hacia la Tienda en Línea
   * cambiando `publicado_web = true` en `tbl_productos` y registrando el evento `VISIBILIDAD_WEB`.
   *
   * @param {Array<object>} listaProductos Productos a publicar.
   * @returns {Promise<void>}
   */
  async function publicarBorradores(listaProductos) {
    if (!listaProductos || listaProductos.length === 0) return;

    setPublicandoMasivo(true);
    const ids = listaProductos.map(p => p.id_producto);

    try {
      await llamarApiCatalogo('PATCH', {
        accion: 'publicar_borradores',
        ids
      });
    } catch (errPub) {
      setPublicandoMasivo(false);
      notificarError('Error al publicar', errPub.message);
      return;
    }

    setPublicandoMasivo(false);

    const esUno = listaProductos.length === 1;
    await registrarEnBitacora({
      tipo_accion: 'VISIBILIDAD_WEB',
      id_referencia: esUno ? (listaProductos[0].codigo_barras || listaProductos[0].id_producto) : 'lote_borradores',
      nombre_referencia: esUno ? listaProductos[0].nombre_dulce : `${ids.length} productos publicados`,
      descripcion_cambio: esUno
        ? `Publicó "${listaProductos[0].nombre_dulce}" desde Borradores hacia la Tienda Web`
        : `Publicó en la Tienda Web ${ids.length} productos desde la bandeja de Borradores`,
      valor_anterior: 'Borrador (Solo SIGE Candy)',
      valor_nuevo: 'Publicado en Tienda Web'
    });

    setSeleccionBorradores(prev => prev.filter(id => !ids.includes(id)));
    if (prodPreviewWeb && ids.includes(prodPreviewWeb.id_producto)) {
      setProdPreviewWeb(null);
    }

    notificarExito(
      esUno ? 'Producto publicado' : 'Borradores publicados',
      esUno
        ? `"${listaProductos[0].nombre_dulce}" ya está visible en la tienda en línea.`
        : `${ids.length} productos publicados en la tienda en línea.`
    );
    cargarDatos();
  }

  /**
   * Elimina físicamente de `tbl_productos` los borradores seleccionados (`publicado_web = false`)
   * que aún no poseen historial referenciado en almacén o pedidos, auditando la eliminación.
   *
   * @returns {Promise<void>}
   */
  async function eliminarBorradoresSeleccionados() {
    if (seleccionBorradores.length === 0) return;

    setEliminandoBorradores(true);
    const ids = [...seleccionBorradores];
    const nombresRef = productosBorradores
      .filter(p => ids.includes(p.id_producto))
      .slice(0, 3)
      .map(p => p.nombre_dulce)
      .join(', ');

    try {
      await llamarApiCatalogo('DELETE', {
        accion: 'eliminar_borradores',
        ids
      });
    } catch (errElim) {
      setEliminandoBorradores(false);
      notificarError(
        'No se pudieron eliminar',
        errElim.message || 'Algunos borradores tienen historial en almacén o pedidos. Usa "Dar de baja" en su lugar.'
      );
      return;
    }

    setEliminandoBorradores(false);

    await registrarEnBitacora({
      tipo_accion: 'ELIMINACION_BORRADOR',
      id_referencia: 'borradores',
      nombre_referencia: `${ids.length} borrador(es) eliminados`,
      descripcion_cambio: `Eliminó ${ids.length} producto(s) sin publicar desde Borradores (${nombresRef}${ids.length > 3 ? '...' : ''})`,
      valor_anterior: 'Borrador (Solo SIGE Candy)',
      valor_nuevo: 'Eliminado'
    });

    setSeleccionBorradores([]);
    notificarExito('Borradores eliminados', `${ids.length} borrador(es) eliminados correctamente.`);
    cargarDatos();
  }

  /**
   * Sube una fotografía rápida directamente sobre una tarjeta de borrador (clic o drag & drop),
   * actualiza `imagen_url` en `tbl_productos` y refleja el cambio de manera optimista en el estado local.
   *
   * @param {File} archivo Archivo de imagen seleccionado o soltado.
   * @param {object} prod Borrador objetivo.
   * @returns {Promise<void>}
   */
  async function subirFotoRapidaBorrador(archivo, prod) {
    if (!archivo || !prod) return;
    setSubiendoFotoId(prod.id_producto);

    try {
      // Comprime automáticamente a .webp en el navegador y sincroniza portada + tbl_producto_imagenes
      const subida = await subirImagenProductoWebp(supabase, archivo, {
        codigoBarras: prod.codigo_barras || String(prod.id_producto),
        orden: 1,
        etiquetaVista: 'frente'
      });
      const ahoraIso = new Date().toISOString();
      const secundariasPrevias = (imagenesPorProducto[prod.id_producto] || []).slice(1);
      const nuevaGaleria = [
        {
          url: subida.url,
          storage_path: subida.storage_path,
          etiqueta_vista: 'frente',
          orden: 1,
          es_principal: true,
          alt_text: `${prod.nombre_dulce} (frente)`
        },
        ...secundariasPrevias.map((img, i) => ({
          ...img,
          orden: i + 2,
          es_principal: false
        }))
      ];

      await sincronizarGaleriaProducto(supabase, prod.id_producto, nuevaGaleria, {
        nombreDulce: prod.nombre_dulce,
        usuarioNombre: usuarioActual.nombre
      });

      setProductos(prev =>
        prev.map(item =>
          item.id_producto === prod.id_producto
            ? {
                ...item,
                imagen_url: subida.url,
                ultima_modificacion_por: usuarioActual.nombre,
                fecha_ultima_modificacion: ahoraIso
              }
            : item
        )
      );
      setImagenesPorProducto(prev => ({
        ...prev,
        [prod.id_producto]: nuevaGaleria
      }));

      await registrarEnBitacora({
        tipo_accion: 'EDICION_PRECIO_DATOS',
        id_referencia: prod.codigo_barras || prod.id_producto,
        nombre_referencia: prod.nombre_dulce,
        descripcion_cambio: 'Subió fotografía rápida optimizada (.webp) desde la bandeja de Borradores',
        valor_anterior: prod.imagen_url ? 'Fotografía previa' : 'Sin fotografía',
        valor_nuevo: 'Fotografía cargada (.webp)'
      });

      notificarExito('Fotografía guardada', `Se optimizó y actualizó la imagen de "${prod.nombre_dulce}".`);
    } catch (err) {
      notificarError('Error al subir foto', err.message);
    } finally {
      setSubiendoFotoId(null);
    }
  }

  /* ─────────── DESCUENTOS MASIVOS ─────────── */
  const obtenerProductosObjetivoDescuento = () => {
    if (descMasivo.alcance === 'todos') return productosPublicados;
    if (descMasivo.alcance === 'filtrados') return productosFiltrados;
    if (descMasivo.alcance === 'categoria') {
      return productosPublicados.filter(p => String(p.id_categoria) === String(descMasivo.id_categoria));
    }
    if (descMasivo.alcance === 'marca') {
      return productosPublicados.filter(p => normalizarMarca(p.marca).toLowerCase() === descMasivo.marca.toLowerCase());
    }
    if (descMasivo.alcance === 'temporada') {
      const tSel = String(descMasivo.temporada || '').trim().toLowerCase();
      if (!tSel) return [];
      return productosPublicados.filter(p => normalizarTemporadasArray(p.temporadas).includes(tSel));
    }
    return [];
  };

  const productosObjetivo = obtenerProductosObjetivoDescuento();

  /**
   * Aplica o revierte (`porcentajeExplicito = 0`) un descuento masivo sobre los productos
   * publicados objetivo (por categoría, marca, temporada, filtro actual o catálogo completo),
   * programando expiración automática a las `23:59:59` (Puebla) y registrando auditoría.
   *
   * @param {number|null} [porcentajeExplicito=null] Porcentaje forzado (ej. `0` para restaurar) o `null` para usar el formulario.
   * @returns {Promise<void>}
   */
  async function ejecutarDescuentoMasivo(porcentajeExplicito = null) {
    const pct = porcentajeExplicito !== null
      ? Number(porcentajeExplicito)
      : Math.max(0, Math.min(90, Number(descMasivo.porcentaje || 0)));

    if (productosObjetivo.length === 0) {
      notificarError('Sin productos objetivo', 'No hay productos publicados dentro del criterio seleccionado.');
      return;
    }

    if (pct > 0 && descMasivo.modalidadVigencia === 'programado' && !descMasivo.fecha_fin) {
      notificarError('Fecha límite requerida', 'Selecciona la fecha límite en que finalizará la promoción a las 23:59 hrs.');
      return;
    }

    setAplicandoDescuento(true);
    const idsObjetivo = productosObjetivo.map(p => p.id_producto);

    const isoInicio = pct > 0 && descMasivo.modalidadVigencia === 'programado' && descMasivo.fecha_inicio
      ? fechaInputAIso(descMasivo.fecha_inicio, false)
      : null;
    const isoFin = pct > 0 && descMasivo.modalidadVigencia === 'programado' && descMasivo.fecha_fin
      ? fechaInputAIso(descMasivo.fecha_fin, true)
      : null;

    let error = null;
    try {
      await llamarApiCatalogo('PATCH', {
        accion: 'descuento_masivo',
        ids: idsObjetivo,
        porcentaje_descuento: pct,
        descuento_inicio: isoInicio,
        descuento_fin: isoFin
      });
    } catch (errDesc) {
      error = errDesc;
    }

    setAplicandoDescuento(false);

    if (error) {
      notificarError('Error al aplicar descuento', error.message);
    } else {
      let etiquetaGrupo = 'Todo el catálogo publicado';
      if (descMasivo.alcance === 'categoria') {
        const c = categorias.find(x => String(x.id_categoria) === String(descMasivo.id_categoria));
        etiquetaGrupo = `Categoría ${c?.nombre_categoria || ''}`;
      } else if (descMasivo.alcance === 'marca') {
        etiquetaGrupo = `Marca ${descMasivo.marca}`;
      } else if (descMasivo.alcance === 'temporada') {
        etiquetaGrupo = `Temporada ${nombreTemporada(descMasivo.temporada)}`;
      } else if (descMasivo.alcance === 'filtrados') {
        etiquetaGrupo = 'Filtro personalizado';
      }

      const detalleVigencia = isoFin
        ? ` (Vigente hasta ${descMasivo.fecha_fin} a las 23:59 hrs)`
        : ' (Vigencia permanente)';

      await registrarEnBitacora({
        tipo_accion: 'DESCUENTO_MASIVO',
        id_referencia: descMasivo.alcance === 'temporada' ? descMasivo.temporada : descMasivo.alcance,
        nombre_referencia: `${etiquetaGrupo} (${idsObjetivo.length} productos)`,
        descripcion_cambio: pct === 0
          ? `Restauró precios a regular (0% descuento) en ${idsObjetivo.length} productos`
          : `Aplicó descuento del ${pct}% a ${idsObjetivo.length} productos${detalleVigencia}`,
        valor_anterior: 'Precio regular',
        valor_nuevo: pct === 0 ? '0% descuento' : `-${pct}%${isoFin ? ` hasta ${descMasivo.fecha_fin} 23:59` : ''}`
      });

      notificarExito(
        pct === 0 ? 'Precios restaurados' : 'Descuento aplicado',
        pct === 0
          ? `Se restauró el precio original en ${idsObjetivo.length} productos.`
          : `Descuento del ${pct}% guardado en ${idsObjetivo.length} productos${detalleVigencia}.`
      );
      cargarDatos();
    }
  }

  /**
   * Preconfigura el panel de descuentos masivos apuntando a una categoría específica y lo despliega.
   *
   * @param {number|string} idCat Identificador de la categoría objetivo.
   * @returns {void}
   */
  function abrirDescuentoParaCategoria(idCat) {
    setDescMasivo(prev => ({
      ...prev,
      alcance: 'categoria',
      id_categoria: String(idCat),
      porcentaje: prev.porcentaje || 10
    }));
    setPanelAbierto('descuentos_masivos');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ─────────── GUARDAR / BAJA / REACTIVAR / CREAR PRODUCTO ─────────── */
  /**
   * Persiste las ediciones de un producto desde el inspector lateral, calcula automáticamente
   * `precio_mayoreo_5_mas` (−5%), detecta campo por campo las diferencias contra el estado original
   * y registra un diff auditable en `tbl_bitacora_auditoria`.
   *
   * @param {object} prod Estado editado del producto en el inspector.
   * @returns {Promise<void>}
   */
  async function guardarCambiosProducto(prod) {
    setGuardandoDetalle(true);
    const original = productos.find(item => item.id_producto === prod.id_producto) || {};
    const precioMayoreo = Number((Number(prod.precio_unitario) * 0.95).toFixed(2));
    const ahoraIso = new Date().toISOString();

    const pctNum = Number(prod.porcentaje_descuento || 0);
    const piezasNum = Math.max(0, Math.round(Number(prod.piezas_por_paquete || 0)));
    const etiquetaNueva = prod.etiqueta_web || 'normal';
    const marcaNueva = normalizarMarca(prod.marca);
    const marcaOriginal = normalizarMarca(original.marca);
    const tempsNuevas = normalizarTemporadasArray(prod.temporadas);
    const tempsOriginales = normalizarTemporadasArray(original.temporadas);
    const publicadoNuevo = prod.publicado_web !== false;
    const publicadoOriginal = original.publicado_web !== false;

    const isoInicio = pctNum > 0 && prod._fechaInicioInput ? fechaInputAIso(prod._fechaInicioInput, false) : null;
    const isoFin = pctNum > 0 && prod._fechaFinInput ? fechaInputAIso(prod._fechaFinInput, true) : null;

    const cambiosDetectados = [];
    const valoresAntes = [];
    const valoresNuevos = [];

    if (Number(original.precio_unitario) !== Number(prod.precio_unitario)) {
      cambiosDetectados.push('Precio unitario');
      valoresAntes.push(`Precio: $${Number(original.precio_unitario).toFixed(2)}`);
      valoresNuevos.push(`Precio: $${Number(prod.precio_unitario).toFixed(2)}`);
    }
    if (Number(original.porcentaje_descuento || 0) !== pctNum) {
      cambiosDetectados.push('% Descuento');
      valoresAntes.push(`Desc: ${original.porcentaje_descuento || 0}%`);
      valoresNuevos.push(`Desc: ${pctNum}%`);
    }
    if (isoAFechaInput(original.descuento_fin) !== (prod._fechaFinInput || '')) {
      cambiosDetectados.push('Vigencia de oferta');
      valoresAntes.push(original.descuento_fin ? `Vencía: ${isoAFechaInput(original.descuento_fin)}` : 'Sin fecha límite');
      valoresNuevos.push(prod._fechaFinInput ? `Vence: ${prod._fechaFinInput} 23:59` : 'Permanente');
    }
    if (Number(original.piezas_por_paquete || 0) !== piezasNum) {
      cambiosDetectados.push('Piezas por paquete (Aguinaldos)');
      valoresAntes.push(`${original.piezas_por_paquete || 0} pzas`);
      valoresNuevos.push(`${piezasNum} pzas`);
    }
    if ((original.etiqueta_web || 'normal') !== etiquetaNueva) {
      cambiosDetectados.push('Destacado en tienda');
      valoresAntes.push(`Etiqueta: ${original.etiqueta_web || 'normal'}`);
      valoresNuevos.push(`Etiqueta: ${etiquetaNueva}`);
    }
    if (tempsOriginales.join(',') !== tempsNuevas.join(',')) {
      cambiosDetectados.push('Temporadas');
      valoresAntes.push(tempsOriginales.length ? tempsOriginales.join(', ') : 'Línea regular');
      valoresNuevos.push(tempsNuevas.length ? tempsNuevas.join(', ') : 'Línea regular');
    }
    if (publicadoOriginal !== publicadoNuevo) {
      cambiosDetectados.push('Visibilidad en tienda web');
      valoresAntes.push(publicadoOriginal ? 'Publicado en web' : 'Borrador (Solo SIGE)');
      valoresNuevos.push(publicadoNuevo ? 'Publicado en web' : 'Borrador (Solo SIGE)');
    }
    if (Number(original.stock_web || 0) !== Number(prod.stock_web || 0)) {
      cambiosDetectados.push('Existencia web');
      valoresAntes.push(`Stock: ${original.stock_web || 0}`);
      valoresNuevos.push(`Stock: ${prod.stock_web || 0}`);
    }
    if ((original.nombre_dulce || '') !== (prod.nombre_dulce || '')) {
      cambiosDetectados.push('Nombre');
      valoresAntes.push(original.nombre_dulce);
      valoresNuevos.push(prod.nombre_dulce);
    }
    if (marcaOriginal !== marcaNueva) {
      cambiosDetectados.push('Marca');
      valoresAntes.push(`Marca: ${marcaOriginal}`);
      valoresNuevos.push(`Marca: ${marcaNueva}`);
    }
    if ((original.presentacion || '') !== (prod.presentacion || '')) {
      cambiosDetectados.push('Presentación');
      valoresAntes.push(original.presentacion);
      valoresNuevos.push(prod.presentacion);
    }
    if ((original.descripcion || '') !== (prod.descripcion || '')) {
      cambiosDetectados.push('Descripción');
      valoresAntes.push('Descripción previa');
      valoresNuevos.push('Descripción actualizada');
    }
    if (Boolean(original.es_transaccional) !== Boolean(prod.es_transaccional)) {
      cambiosDetectados.push('Modalidad de venta');
      valoresAntes.push(original.es_transaccional ? 'Checkout en línea' : 'Cotización');
      valoresNuevos.push(prod.es_transaccional ? 'Checkout en línea' : 'Cotización');
    }
    const imagenPortada = galeriaInspector[0]?.url || prod.imagen_url || null;
    const firmaGalOriginal = (imagenesPorProducto[prod.id_producto] || [])
      .map(g => `${g.url}|${g.etiqueta_vista}|${g.orden}`)
      .join('||');
    const firmaGalNueva = galeriaInspector
      .map((g, idx) => `${g.url}|${g.etiqueta_vista || 'detalle'}|${idx + 1}`)
      .join('||');
    const cambioGaleria = firmaGalOriginal !== firmaGalNueva;

    if ((original.imagen_url || '') !== (imagenPortada || '') || cambioGaleria) {
      cambiosDetectados.push(`Galería (${galeriaInspector.length} foto${galeriaInspector.length === 1 ? '' : 's'})`);
    }

    let error = null;

    if (permisos.puedeGestionarComercial) {
      try {
        await llamarApiCatalogo('PATCH', {
          accion: 'editar_producto',
          id_producto: prod.id_producto,
          datos: {
            codigo_barras: prod.codigo_barras,
            nombre_dulce: prod.nombre_dulce,
            descripcion: prod.descripcion || '',
            id_categoria: Number(prod.id_categoria),
            marca: marcaParaDB(prod.marca),
            temporadas: tempsNuevas,
            presentacion: prod.presentacion,
            piezas_por_paquete: piezasNum,
            etiqueta_web: etiquetaNueva,
            publicado_web: publicadoNuevo,
            precio_unitario: Number(prod.precio_unitario),
            precio_mayoreo_5_mas: precioMayoreo,
            porcentaje_descuento: pctNum,
            descuento_inicio: isoInicio,
            descuento_fin: isoFin,
            tope_maximo_compra: Number(prod.tope_maximo_compra || 20),
            stock_web: Number(prod.stock_web || 0),
            es_transaccional: prod.es_transaccional,
            ...(permisos.puedeGestionarFotos ? { imagen_url: imagenPortada } : {})
          }
        });
      } catch (errEd) {
        error = errEd;
      }
    }

    if (!error && permisos.puedeGestionarFotos && (cambioGaleria || !permisos.puedeGestionarComercial)) {
      try {
        await sincronizarGaleriaProducto(supabase, prod.id_producto, galeriaInspector, {
          nombreDulce: prod.nombre_dulce,
          usuarioNombre: usuarioActual.nombre
        });
      } catch (errGal) {
        if (!permisos.puedeGestionarComercial) {
          error = errGal;
        } else {
          notificarError('Aviso en galería', `Los datos se guardaron, pero falló sincronizar las vistas: ${errGal.message}`);
        }
      }
    }

    setGuardandoDetalle(false);

    if (error) {
      notificarError('Error al guardar cambios', error.message);
    } else {
      publicarPingCatalogo('edicion_producto');
      if (cambiosDetectados.length > 0) {
        await registrarEnBitacora({
          tipo_accion: cambiosDetectados.length === 1 && cambiosDetectados[0] === 'Visibilidad en tienda web'
            ? 'VISIBILIDAD_WEB'
            : 'EDICION_PRECIO_DATOS',
          id_referencia: prod.codigo_barras || prod.id_producto,
          nombre_referencia: prod.nombre_dulce,
          descripcion_cambio: `Actualizó ${cambiosDetectados.join(', ')}`,
          valor_anterior: valoresAntes.join(' · ') || 'Valores previos',
          valor_nuevo: valoresNuevos.join(' · ') || 'Valores actualizados'
        });
      }

      // Aviso no bloqueante de reabastecimiento para clientes con este dulce en Favoritos/Listas.
      // Alinea encabezados con `/api/admin/*`: envía `Bearer` si existe y `x-erp-demo-admin` desde
      // `candy_erp_sesion` como respaldo local cuando otra pestaña de `localhost` usa sesión de cliente web.
      const stockPrevio = Number(original.stock_web || 0);
      const stockNuevo = Number(prod.stock_web || 0);
      // Cualquier cambio de existencias (baja a 0, reducción o aumento) avisa al instante a pestañas abiertas de la tienda
      if (stockPrevio !== stockNuevo || Boolean(original.publicado_web) !== Boolean(prod.publicado_web)) {
        publicarPingStock([prod.id_producto, prod.codigo_barras]);
      }
      if (stockPrevio <= 0 && stockNuevo > 0) {
        try {
          const headersReab = { 'Content-Type': 'application/json' };
          const { data: sess } = await supabase.auth.getSession();
          if (sess?.session?.access_token) {
            headersReab.Authorization = `Bearer ${sess.session.access_token}`;
          }
          try {
            const sesionLocal = JSON.parse(localStorage.getItem('candy_erp_sesion') || 'null');
            const correoSige = sesionLocal?.correo || sesionLocal?.email;
            if (correoSige && sesionLocal?.rol) {
              headersReab['x-erp-demo-admin'] = correoSige;
            }
          } catch (_) {}

          if (headersReab.Authorization || headersReab['x-erp-demo-admin']) {
            fetch('/api/admin/reabastecimiento', {
              method: 'POST',
              headers: headersReab,
              body: JSON.stringify({
                id_producto: prod.id_producto,
                codigo_barras: prod.codigo_barras,
                nombre_dulce: prod.nombre_dulce,
                stock_anterior: stockPrevio,
                stock_nuevo: stockNuevo
              })
            })
              .then(async (resReab) => {
                const payloadReab = await resReab.json().catch(() => ({}));
                if (!resReab.ok) {
                  console.warn(
                    `[Catálogo] Aviso de reabastecimiento rechazado (${resReab.status}):`,
                    payloadReab?.error || 'Sin detalle'
                  );
                  return;
                }
                // Ping ligero del mismo origen para actualizar pestañas abiertas de la tienda sin esperar al intervalo
                if (Number(payloadReab?.clientesNotificados || 0) > 0) {
                  publicarPingReabastecimiento();
                }
              })
              .catch(errReab => console.warn('[Catálogo] Aviso de reabastecimiento omitido:', errReab));
          }
        } catch (errReab) {
          console.warn('[Catálogo] Error no crítico al disparar aviso de reabastecimiento:', errReab);
        }
      }

      notificarExito('Cambios guardados', `Se actualizó "${prod.nombre_dulce}" correctamente.`);
      cerrarInspector();
      cargarDatos();
    }
  }

  /**
   * Ejecuta la baja lógica de un producto (`activo = false`) guardando motivo, comentario,
   * fecha y responsable para ocultarlo de la tienda sin destruir su historial comercial o PEPS.
   *
   * @param {object} prod Producto a archivar.
   * @returns {Promise<void>}
   */
  async function confirmarBajaProducto(prod) {
    if (!datosBaja.motivo) {
      notificarError('Motivo requerido', 'Selecciona un motivo para dar de baja el producto.');
      return;
    }

    setGuardandoDetalle(true);

    let error = null;
    try {
      await llamarApiCatalogo('PATCH', {
        accion: 'baja_producto',
        id_producto: prod.id_producto,
        motivo_baja: datosBaja.motivo,
        comentario_baja: datosBaja.comentario.trim() || null
      });
    } catch (errBaja) {
      error = errBaja;
    }

    setGuardandoDetalle(false);

    if (error) {
      notificarError('Error al dar de baja', error.message);
    } else {
      await registrarEnBitacora({
        tipo_accion: 'BAJA_LOGICA',
        id_referencia: prod.codigo_barras || prod.id_producto,
        nombre_referencia: prod.nombre_dulce,
        descripcion_cambio: `Dio de baja del catálogo por: ${datosBaja.motivo}${datosBaja.comentario ? ` (${datosBaja.comentario.trim()})` : ''}`,
        valor_anterior: prod.publicado_web === false ? 'Estado: Borrador' : 'Estado: En Tienda Web',
        valor_nuevo: `Baja (${datosBaja.motivo})`
      });

      publicarPingStock([prod.id_producto, prod.codigo_barras]);
      notificarExito('Producto dado de baja', `"${prod.nombre_dulce}" se movió a Dados de Baja.`);
      cerrarInspector();
      cargarDatos();
    }
  }

  /**
   * Reactiva un producto dado de baja (`activo = true`), limpiando los metadatos de archivo
   * y devolviéndolo a Tienda en Línea o Borradores según su bandera `publicado_web`.
   * Protege contra doble envío usando `reactivandoId` durante la actualización.
   *
   * @param {object} prod Producto archivado a reactivar.
   * @param {boolean} [desdeDrawer=false] Si es `true`, cierra el inspector lateral al terminar.
   * @returns {Promise<void>}
   */
  async function reactivarProducto(prod, desdeDrawer = false) {
    if (!prod || reactivandoId === prod.id_producto) return;
    setReactivandoId(prod.id_producto);

    try {
      let error = null;
      try {
        await llamarApiCatalogo('PATCH', {
          accion: 'reactivar_producto',
          id_producto: prod.id_producto
        });
      } catch (errReact) {
        error = errReact;
      }

      if (error) {
        notificarError('Error al reactivar', error.message);
      } else {
        await registrarEnBitacora({
          tipo_accion: 'REACTIVACION',
          id_referencia: prod.codigo_barras || prod.id_producto,
          nombre_referencia: prod.nombre_dulce,
          descripcion_cambio: `Reactivó el producto (Precio: $${Number(prod.precio_unitario).toFixed(2)})`,
          valor_anterior: `Inactivo (${prod.motivo_baja || 'Archivado'})`,
          valor_nuevo: prod.publicado_web === false ? 'Activo en Borradores' : 'Activo en Tienda en Línea'
        });

        publicarPingStock([prod.id_producto, prod.codigo_barras]);
        notificarExito(
          'Producto reactivado',
          prod.publicado_web === false
            ? `"${prod.nombre_dulce}" regresó a Borradores.`
            : `"${prod.nombre_dulce}" volvió a la Tienda en Línea.`
        );
        if (desdeDrawer) cerrarInspector();
        cargarDatos();
      }
    } finally {
      setReactivandoId(null);
    }
  }

  const archivoADataUrl = file =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  /**
   * Sube una imagen al bucket público `multimedia-candy` de Supabase Storage; si el upload falla
   * (por permisos o conectividad), utiliza Data URL como respaldo para no interrumpir la captura.
   *
   * @param {File} archivo Archivo de imagen a almacenar.
   * @param {string} [carpeta='productos'] Subcarpeta destino dentro del bucket (`productos` o `banners`).
   * @returns {Promise<string>} URL pública en Storage o Data URL de respaldo.
   */
  async function subirArchivoStorageConRespaldo(archivo, carpeta = 'productos') {
    const ext = archivo.name.split('.').pop();
    const carpetaLimpia = carpeta === 'banners' ? 'banners' : 'productos';
    const nombreArchivo = `${carpetaLimpia}/media_${Date.now()}.${ext}`;

    const authHeaders = await obtenerHeadersAuthErp(supabase);
    const formData = new FormData();
    formData.append('file', archivo);
    formData.append('storagePath', nombreArchivo);
    formData.append('carpeta', carpetaLimpia);
    formData.append('bustCache', 'false');

    const res = await fetch('/api/erp/catalogo/multimedia', {
      method: 'POST',
      headers: authHeaders,
      body: formData
    });

    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) {
      throw new Error(data?.error || 'No tienes permiso para subir archivos multimedia.');
    }
    if (res.ok && data?.url) {
      return data.url;
    }
    return await archivoADataUrl(archivo);
  }

  /**
   * Procesa y asigna la fotografía recién cargada ya sea al producto abierto en el inspector
   * o al formulario de alta de nuevo producto.
   *
   * @param {File} archivo Imagen seleccionada.
   * @param {boolean} [esInspector=false] `true` si se invoca desde el inspector lateral.
   * @returns {Promise<void>}
   */
  async function subirFotoProducto(archivo, esInspector = false) {
    if (!archivo) return;

    try {
      const urlPublica = await subirArchivoStorageConRespaldo(archivo, 'productos');
      if (esInspector && prodSeleccionado) {
        setProdSeleccionado(prev => ({ ...prev, imagen_url: urlPublica }));
        notificarExito('Fotografía cargada', 'Presiona "Guardar Cambios" para aplicarla.');
      } else {
        setNuevoProd(prev => ({ ...prev, imagen_url: urlPublica }));
        notificarExito('Fotografía lista', 'Quedará asignada al guardar el producto.');
      }
    } catch (err) {
      notificarError('Error al procesar imagen', err.message);
    }
  }

  /**
   * Persiste de inmediato la galería de un producto ya existente (desde el inspector lateral)
   * en `tbl_producto_imagenes` + `tbl_productos.imagen_url`, sincronizando el estado local y
   * reflejando el cambio en la tienda pública en tiempo real sin necesidad de recargar la página.
   *
   * Por qué: evita imágenes rotas al borrar archivos de Storage y garantiza que cargar, reordenar,
   * cambiar portada, etiquetar o eliminar fotos se refleje al instante en el e-commerce.
   *
   * @param {Array<object>} listaNormalizada Lista ordenada de imágenes (posición 0 = portada).
   * @returns {Promise<void>}
   */
  async function persistirGaleriaInspectorEnVivo(listaNormalizada) {
    if (!prodSeleccionado?.id_producto) return;
    const idProd = prodSeleccionado.id_producto;
    const portada = listaNormalizada[0]?.url || null;
    const ahoraIso = new Date().toISOString();

    try {
      await sincronizarGaleriaProducto(supabase, idProd, listaNormalizada, {
        nombreDulce: prodSeleccionado.nombre_dulce || '',
        usuarioNombre: usuarioActual.nombre
      });
      setImagenesPorProducto(prev => ({
        ...prev,
        [idProd]: listaNormalizada
      }));
      setProductos(prev =>
        prev.map(item =>
          item.id_producto === idProd
            ? {
                ...item,
                imagen_url: portada,
                ultima_modificacion_por: usuarioActual.nombre,
                fecha_ultima_modificacion: ahoraIso
              }
            : item
        )
      );
    } catch (err) {
      notificarError('Error al sincronizar galería en vivo', err.message);
    }
  }

  /**
   * Comprime y sube uno o varios archivos de imagen a Supabase Storage (`.webp`) para anexarlos
   * a la galería multi-foto del inspector lateral (con publicación en vivo en tienda) o del
   * formulario de alta de producto.
   *
   * @param {File[]} archivos Lista ordenada de archivos válidos seleccionados por el usuario.
   * @param {boolean} [esInspector=false] `true` si se invoca desde el inspector de edición.
   * @returns {Promise<void>}
   */
  async function agregarFotosAGaleria(archivos, esInspector = false) {
    if (!archivos || archivos.length === 0) return;
    setSubiendoGaleria(true);

    try {
      const listaActual = esInspector ? galeriaInspector : galeriaNuevoProd;
      const skuBase = esInspector
        ? prodSeleccionado?.codigo_barras || String(prodSeleccionado?.id_producto || 'producto')
        : nuevoProd.codigo_barras || nuevoProd.nombre_dulce || `nuevo-${Date.now()}`;

      const nuevasSubidas = [];
      for (let i = 0; i < archivos.length; i += 1) {
        const archivo = archivos[i];
        const analisis = analizarNombreFotoProducto(archivo.name);
        const ordenFinal = listaActual.length + i + 1;
        // Por qué: respetar `etiqueta_vista` real cuando el archivo trae sufijo (`_lado`, `_atras`, `_1.._8`);
        // solo si no trajo sufijo explícito, asignar `'frente'` a la #1 y `'detalle'` a las siguientes.
        const vista = analisis.tieneSufijoExplicito
          ? analisis.etiqueta_vista
          : (ordenFinal === 1 ? 'frente' : 'detalle');

        const subida = await subirImagenProductoWebp(supabase, archivo, {
          codigoBarras: skuBase,
          orden: ordenFinal,
          etiquetaVista: vista,
          sufijoUnico: true
        });

        nuevasSubidas.push({
          id_local: `img-${Date.now()}-${i}`,
          url: subida.url,
          storage_path: subida.storage_path,
          etiqueta_vista: vista,
          orden: ordenFinal,
          es_principal: false,
          alt_text: `${esInspector ? prodSeleccionado?.nombre_dulce || '' : nuevoProd.nombre_dulce || ''} (${vista})`.trim()
        });
      }

      // Si la galería estaba vacía, respetamos el orden natural (frente -> lado -> atrás)
      const combinada = [...listaActual, ...nuevasSubidas].map((img, idx) => ({
        ...img,
        orden: idx + 1,
        es_principal: idx === 0
      }));

      await actualizarGaleria(combinada, esInspector);
      notificarExito(
        archivos.length === 1 ? 'Fotografía publicada (.webp)' : `${archivos.length} fotografías publicadas (.webp)`,
        esInspector
          ? 'Ya se refleja automáticamente en la tienda en línea.'
          : 'Quedarán vinculadas al guardar el producto.'
      );
    } catch (err) {
      notificarError('Error al subir fotografías', err.message);
    } finally {
      setSubiendoGaleria(false);
    }
  }

  /**
   * Actualiza la galería en estado local, mantiene sincronizada la URL de portada (`imagen_url`)
   * con el primer elemento (`orden === 1`) y, si corresponde a un producto existente en el
   * inspector, guarda inmediatamente en BD para reflejar el cambio en vivo en la tienda.
   *
   * @param {Array<object>} nuevaLista Lista normalizada de fotografías.
   * @param {boolean} [esInspector=false] `true` para actualizar el inspector lateral.
   * @returns {Promise<void>}
   */
  async function actualizarGaleria(nuevaLista, esInspector = false) {
    const portada = nuevaLista[0]?.url || '';
    if (esInspector) {
      setGaleriaInspector(nuevaLista);
      setProdSeleccionado(prev => (prev ? { ...prev, imagen_url: portada } : prev));
      await persistirGaleriaInspectorEnVivo(nuevaLista);
    } else {
      setGaleriaNuevoProd(nuevaLista);
      setNuevoProd(prev => ({ ...prev, imagen_url: portada }));
    }
  }

  /**
   * Quita una fotografía de la galería activa, limpia su objeto en Supabase Storage si existe
   * `storage_path` y sincroniza en vivo con la tienda si se edita un producto existente.
   *
   * @param {object} img Registro de imagen a retirar.
   * @param {number} indice Índice actual dentro de la galería.
   * @param {boolean} [esInspector=false] `true` si se invoca desde el inspector lateral.
   * @returns {Promise<void>}
   */
  async function eliminarFotoDeGaleria(img, indice, esInspector = false) {
    if (img?.storage_path) {
      await eliminarArchivoStorageProducto(supabase, img.storage_path);
    }
    const listaActual = esInspector ? galeriaInspector : galeriaNuevoProd;
    const restante = listaActual
      .filter((_, idx) => idx !== indice)
      .map((item, idx) => ({
        ...item,
        orden: idx + 1,
        es_principal: idx === 0
      }));
    await actualizarGaleria(restante, esInspector);
    if (esInspector) {
      notificarExito('Fotografía eliminada', 'El cambio ya se reflejó en la tienda en línea.');
    }
  }

  /**
   * Registra un nuevo SKU en `tbl_productos` (por defecto en Borradores o publicado en web),
   * sincroniza su galería en `tbl_producto_imagenes`, calcula su precio de mayoreo (−5%),
   * programa vigencia de descuento si aplica y audita `ALTA_PRODUCTO`.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario de alta.
   * @returns {Promise<void>}
   */
  async function crearProducto(e) {
    e.preventDefault();
    if (guardandoNuevoProd) return;
    setGuardandoNuevoProd(true);

    try {
      const precioUnit = Number(nuevoProd.precio_unitario);
      const pctNum = Number(nuevoProd.porcentaje_descuento || 0);
      const piezasNum = Math.max(0, Math.round(Number(nuevoProd.piezas_por_paquete || 0)));
      const tempsArr = normalizarTemporadasArray(nuevoProd.temporadas);
      const publicadoWeb = nuevoProd.publicado_web !== false;
      const imagenPortada = permisos.puedeGestionarFotos
        ? galeriaNuevoProd[0]?.url || nuevoProd.imagen_url || null
        : null;

      let creado = null;
      let error = null;
      try {
        const resp = await llamarApiCatalogo('POST', {
          accion: 'crear_producto',
          datos: {
            codigo_barras: nuevoProd.codigo_barras,
            nombre_dulce: nuevoProd.nombre_dulce,
            descripcion: nuevoProd.descripcion,
            id_categoria: nuevoProd.id_categoria,
            marca: marcaParaDB(nuevoProd.marca),
            temporadas: tempsArr,
            presentacion: nuevoProd.presentacion,
            piezas_por_paquete: piezasNum,
            etiqueta_web: nuevoProd.etiqueta_web || 'normal',
            publicado_web: publicadoWeb,
            precio_unitario: precioUnit,
            precio_mayoreo_5_mas: Number((precioUnit * 0.95).toFixed(2)),
            porcentaje_descuento: pctNum,
            descuento_inicio: pctNum > 0 && nuevoProd.descuento_inicio ? fechaInputAIso(nuevoProd.descuento_inicio, false) : null,
            descuento_fin: pctNum > 0 && nuevoProd.descuento_fin ? fechaInputAIso(nuevoProd.descuento_fin, true) : null,
            tope_maximo_compra: Number(nuevoProd.tope_maximo_compra),
            stock_web: Number(nuevoProd.stock_web),
            es_transaccional: nuevoProd.es_transaccional,
            ...(permisos.puedeGestionarFotos ? { imagen_url: imagenPortada } : {})
          }
        });
        creado = resp?.producto || null;
      } catch (errCrear) {
        error = errCrear;
      }

      if (error) {
        notificarError('Error al crear producto', error.message);
      } else {
        if (creado?.id_producto && permisos.puedeGestionarFotos && galeriaNuevoProd.length > 0) {
          try {
            await sincronizarGaleriaProducto(supabase, creado.id_producto, galeriaNuevoProd, {
              nombreDulce: nuevoProd.nombre_dulce,
              usuarioNombre: usuarioActual.nombre
            });
          } catch (errGal) {
            notificarError('Aviso en galería', `El producto se creó, pero no se guardaron todas las vistas: ${errGal.message}`);
          }
        } else {
          publicarPingCatalogo('alta_producto');
        }

        await registrarEnBitacora({
          tipo_accion: 'ALTA_PRODUCTO',
          id_referencia: nuevoProd.codigo_barras,
          nombre_referencia: nuevoProd.nombre_dulce,
          descripcion_cambio: `Registró nuevo producto (${normalizarMarca(nuevoProd.marca)} · ${nuevoProd.presentacion}${galeriaNuevoProd.length ? ` · ${galeriaNuevoProd.length} ${galeriaNuevoProd.length === 1 ? 'foto' : 'fotos'}` : ''}${tempsArr.length ? ` · Temps: ${tempsArr.join(', ')}` : ''}${publicadoWeb ? ' · Publicado en tienda' : ' · Borrador Solo SIGE Candy'})`,
          valor_anterior: 'Nuevo registro',
          valor_nuevo: `Precio: $${precioUnit.toFixed(2)} · Stock: ${nuevoProd.stock_web}`
        });

        notificarExito(
          publicadoWeb ? 'Producto publicado' : 'Guardado en Borradores',
          publicadoWeb
            ? `"${nuevoProd.nombre_dulce}" ya está en la Tienda en Línea.`
            : `"${nuevoProd.nombre_dulce}" quedó listo en Borradores.`
        );
        setCerrandoAlta(true);
        setTimeout(() => {
          setAltaAbierta(false);
          setCerrandoAlta(false);
        }, 200);
        setGaleriaNuevoProd([]);
        setNuevoProd({
          codigo_barras: '',
          nombre_dulce: '',
          descripcion: '',
          id_categoria: categorias[0]?.id_categoria || 1,
          marca: 'Ricolino',
          temporadas: [],
          presentacion: 'Bolsa 1 kg',
          piezas_por_paquete: 0,
          etiqueta_web: 'normal',
          precio_unitario: '',
          porcentaje_descuento: 0,
          descuento_inicio: '',
          descuento_fin: '',
          tope_maximo_compra: 20,
          stock_web: 0,
          es_transaccional: true,
          publicado_web: false,
          imagen_url: ''
        });
        cargarDatos();
      }
    } finally {
      setGuardandoNuevoProd(false);
    }
  }

  /* ─────────── BANNERS ─────────── */
  /**
   * Crea una vista previa local inmediata (`URL.createObjectURL`) al seleccionar una imagen de fondo
   * para un banner nuevo o existente y enfoca el simulador superior de portada.
   *
   * @param {File} archivo Imagen de fondo seleccionada.
   * @param {number|null} [idPromocion=null] ID del banner en edición o `null` si es un banner nuevo.
   * @returns {void}
   */
  function seleccionarFondoBannerLocal(archivo, idPromocion = null) {
    if (!archivo) return;

    const urlTemporal = URL.createObjectURL(archivo);

    if (idPromocion === null) {
      setArchivoBannerNuevo(archivo);
      setPreviewBannerNuevo(urlTemporal);
      notificarExito('Vista previa actualizada', 'La imagen se aplicó en la vista previa del banner.');
    } else {
      setArchivosBannersEdit(prev => ({ ...prev, [idPromocion]: archivo }));
      setPreviewsBannersEdit(prev => ({ ...prev, [idPromocion]: urlTemporal }));
      notificarExito('Vista previa lista', 'Presiona "Guardar banner" para aplicar el nuevo fondo.');
    }
  }

  /**
   * Publica un nuevo banner promocional en `tbl_promociones_banners`, sube su imagen de fondo
   * (si se adjuntó), fija expiración a las `23:59:59` (`RN_S04`) y registra `EDICION_BANNER` en bitácora.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario de nuevo banner.
   * @returns {Promise<void>}
   */
  async function crearBanner(e) {
    e.preventDefault();
    setSubiendoBanner(true);

    try {
      const claveTemp =
        nuevoBanner.clave_temporada ||
        (nuevoBanner.destino?.startsWith('#temporada:') ? nuevoBanner.destino.slice(11) : null);

      let urlFondo = nuevoBanner.destino || '#catalogo';
      if (archivoBannerNuevo) {
        urlFondo = await subirArchivoStorageConRespaldo(archivoBannerNuevo, 'banners');
      }

      const unAnio = new Date();
      unAnio.setFullYear(unAnio.getFullYear() + 1);

      const isoInicio = nuevoBanner.fecha_inicio
        ? fechaInputAIso(nuevoBanner.fecha_inicio, false)
        : new Date().toISOString();

      const isoExpira = nuevoBanner.fecha_expiracion
        ? fechaInputAIso(nuevoBanner.fecha_expiracion, true)
        : unAnio.toISOString();

      const leyendaCompleta = componerLeyendaBanner(
        nuevoBanner.tag_corto,
        nuevoBanner.descripcion_banner,
        nuevoBanner.destino
      );

      const { banner: insertado } = await llamarApiCatalogo('POST', {
        accion: 'crear_banner',
        datos: {
          titulo: nuevoBanner.titulo,
          porcentaje_descuento: Number(nuevoBanner.porcentaje_descuento || 0),
          imagen_banner_url: urlFondo,
          leyenda_exclusividad: leyendaCompleta,
          clave_temporada: claveTemp || null,
          fecha_inicio: isoInicio,
          fecha_expiracion: isoExpira,
          estado: nuevoBanner.estado
        }
      });

      const nombreDestino = destinosBanner.find(d => d.valor === nuevoBanner.destino)?.etiqueta || nuevoBanner.destino;

      await registrarEnBitacora({
        tipo_accion: 'EDICION_BANNER',
        id_referencia: insertado?.id_promocion || '',
        nombre_referencia: nuevoBanner.titulo,
        descripcion_cambio: `Publicó nuevo banner${claveTemp ? ` (Temporada: ${nombreTemporada(claveTemp)})` : ''} · Vence: ${nuevoBanner.fecha_expiracion ? `${nuevoBanner.fecha_expiracion} 23:59` : 'Anual'}`,
        valor_anterior: 'Nuevo banner',
        valor_nuevo: `${nuevoBanner.titulo} → ${nombreDestino}`
      });

      publicarPingCatalogo('nuevo_banner');
      notificarExito('Banner publicado', `"${nuevoBanner.titulo}" ya está disponible en portada.`);
      setArchivoBannerNuevo(null);
      setPreviewBannerNuevo('');
      setBannerDrawerModo(null);
      setCerrandoBannerDrawer(false);
      cargarDatos();
    } catch (err) {
      notificarError('Error al publicar banner', err.message);
    } finally {
      setSubiendoBanner(false);
    }
  }

  /**
   * Actualiza los datos, imagen de fondo, destino, temporada y vigencia de un banner existente
   * en `tbl_promociones_banners` y registra el cambio en `tbl_bitacora_auditoria`.
   *
   * @param {object} ban Registro editado del banner.
   * @returns {Promise<void>}
   */
  async function actualizarBanner(ban) {
    setSubiendoBanner(true);
    try {
      let urlFondo = ban.imagen_banner_url;
      const archivoPendiente = archivosBannersEdit[ban.id_promocion];

      if (archivoPendiente) {
        urlFondo = await subirArchivoStorageConRespaldo(archivoPendiente, 'banners');
      }

      const { destino } = descomponerLeyendaBanner(ban.leyenda_exclusividad, ban.imagen_banner_url, ban.clave_temporada);
      if (!esUrlImagenFondo(urlFondo)) {
        urlFondo = destino || '#catalogo';
      }

      const claveTemp =
        ban.clave_temporada ||
        (destino?.startsWith('#temporada:') ? destino.slice(11) : null);

      await llamarApiCatalogo('PATCH', {
        accion: 'editar_banner',
        id_promocion: ban.id_promocion,
        datos: {
          titulo: ban.titulo,
          porcentaje_descuento: Number(ban.porcentaje_descuento || 0),
          leyenda_exclusividad: ban.leyenda_exclusividad,
          clave_temporada: claveTemp || null,
          imagen_banner_url: urlFondo,
          fecha_inicio: ban.fecha_inicio,
          fecha_expiracion: ban.fecha_expiracion,
          estado: ban.estado
        }
      });

      await registrarEnBitacora({
        tipo_accion: 'EDICION_BANNER',
        id_referencia: ban.id_promocion,
        nombre_referencia: ban.titulo,
        descripcion_cambio: `Actualizó banner y su vigencia (Expira: ${isoAFechaInput(ban.fecha_expiracion)} 23:59)`,
        valor_anterior: 'Configuración previa',
        valor_nuevo: `${ban.titulo} (${ban.estado})`
      });

      publicarPingCatalogo('edicion_banner');
      notificarExito('Banner actualizado', `Cambios guardados en "${ban.titulo}".`);
      setArchivosBannersEdit(prev => {
        const copia = { ...prev };
        delete copia[ban.id_promocion];
        return copia;
      });
      setBannerDrawerModo(null);
      setBannerEditandoId(null);
      setCerrandoBannerDrawer(false);
      cargarDatos();
    } catch (err) {
      notificarError('Error al actualizar banner', err.message);
    } finally {
      setSubiendoBanner(false);
    }
  }

  /**
   * Elimina permanentemente un banner de `tbl_promociones_banners` y deja registro `ELIMINACION_BANNER`.
   *
   * @param {object} ban Registro del banner a eliminar.
   * @returns {Promise<void>}
   */
  async function eliminarBanner(ban) {
    setEliminandoBannerId(ban.id_promocion);
    try {
      await llamarApiCatalogo('DELETE', {
        accion: 'eliminar_banner',
        id_promocion: ban.id_promocion
      });

      await registrarEnBitacora({
        tipo_accion: 'ELIMINACION_BANNER',
        id_referencia: ban.id_promocion,
        nombre_referencia: ban.titulo,
        descripcion_cambio: `Eliminó el banner promocional del sistema`,
        valor_anterior: ban.titulo,
        valor_nuevo: 'Eliminado'
      });

      publicarPingCatalogo('eliminacion_banner');
      notificarExito('Banner eliminado', `Se eliminó "${ban.titulo}" correctamente.`);
      if (bannerPreviewId === ban.id_promocion) {
        setBannerPreviewId(null);
        setCerrandoBannerPreview(false);
      }
      if (bannerEditandoId === ban.id_promocion) {
        setBannerDrawerModo(null);
        setBannerEditandoId(null);
        setCerrandoBannerDrawer(false);
      }
      await cargarDatos();
    } catch (err) {
      notificarError('Error al eliminar banner', err.message);
    } finally {
      setEliminandoBannerId(null);
    }
  }

  /**
   * Quita la imagen personalizada de un banner y restablece su degradado corporativo original
   * conservando su destino de navegación.
   *
   * @param {object} ban Registro del banner a restaurar.
   * @returns {Promise<void>}
   */
  async function restaurarColorOriginalBanner(ban) {
    setPreviewsBannersEdit(prev => {
      const copia = { ...prev };
      delete copia[ban.id_promocion];
      return copia;
    });
    setArchivosBannersEdit(prev => {
      const copia = { ...prev };
      delete copia[ban.id_promocion];
      return copia;
    });

    const { destino } = descomponerLeyendaBanner(ban.leyenda_exclusividad, ban.imagen_banner_url, ban.clave_temporada);

    try {
      await llamarApiCatalogo('PATCH', {
        accion: 'editar_destino_banner',
        id_promocion: ban.id_promocion,
        imagen_banner_url: destino || '#catalogo'
      });
      notificarExito('Fondo restaurado', 'Se volvió al degradado corporativo original.');
      cargarDatos();
    } catch (errRest) {
      notificarError('Error al restaurar fondo', errRest.message);
    }
  }

  /* ─────────── OPCIONES PARA ErpSelect ─────────── */
  const opcionesCatConTodas = [
    { value: 'todas', label: `Todas (${categorias.length})`, badge: productosPublicados.length },
    ...categorias.map(c => ({
      value: String(c.id_categoria),
      label: c.nombre_categoria,
      badge: productosPublicados.filter(p => Number(p.id_categoria) === Number(c.id_categoria)).length
    }))
  ];

  const opcionesCatBorradores = [
    { value: 'todas', label: `Todas (${categorias.length})`, badge: productosBorradores.length },
    ...categorias.map(c => ({
      value: String(c.id_categoria),
      label: c.nombre_categoria,
      badge: productosBorradores.filter(p => Number(p.id_categoria) === Number(c.id_categoria)).length
    }))
  ];

  const opcionesCatSimples = categorias.map(c => ({
    value: String(c.id_categoria),
    label: c.nombre_categoria,
    badge: productosPublicados.filter(p => Number(p.id_categoria) === Number(c.id_categoria)).length
  }));

  const opcionesMarcaConTodas = [
    { value: 'todas', label: 'Todas las marcas' },
    ...marcasComerciales.map(m => ({
      value: m,
      label: m,
      badge: productosPublicados.filter(p => normalizarMarca(p.marca).toLowerCase() === m.toLowerCase()).length
    })),
    {
      value: SIN_MARCA,
      label: SIN_MARCA,
      badge: productosPublicados.filter(p => normalizarMarca(p.marca) === SIN_MARCA).length
    }
  ];

  const opcionesMarcaProducto = [
    ...marcasComerciales.map(m => ({
      value: m,
      label: m,
      badge: productosPublicados.filter(p => normalizarMarca(p.marca).toLowerCase() === m.toLowerCase()).length
    })),
    {
      value: SIN_MARCA,
      label: SIN_MARCA,
      badge: productosPublicados.filter(p => normalizarMarca(p.marca) === SIN_MARCA).length
    }
  ];

  /**
   * Renderiza los badges de temporadas vinculadas a un producto si pertenece a alguna campaña.
   *
   * @param {object} prod Registro de `tbl_productos`.
   * @returns {JSX.Element|null} Fragmento con insignias de temporada o `null`.
   */
  function renderBadgesTemporadas(prod) {
    const temps = normalizarTemporadasArray(prod.temporadas);
    if (!temps.length) return null;
    return (
      <>
        {temps.map(clave => (
          <span
            key={clave}
            className="erp-badge erp-badge--marca"
            style={{ fontSize: 9.5, padding: '1px 6px' }}
          >
            {nombreTemporada(clave)}
          </span>
        ))}
      </>
    );
  }

  /* ─────────── RENDER DE TARJETAS DE PRODUCTOS PUBLICADOS ─────────── */
  /**
   * Renderiza una tarjeta horizontal compacta de producto para la vista Directorio por Categorías.
   * Muestra la imagen contenida (`60×60` sin recortes), identificador `SKU · Marca` en una sola línea,
   * presentación sin duplicar conteo de piezas, precios alineados en `tabular-nums`, micro-píldora
   * de stock basada en `obtenerEstadoStock` y un chevron deslizante que invita a abrir `"Editar detalles"`.
   *
   * @param {object} p Registro de `tbl_productos`.
   * @returns {JSX.Element} Tarjeta interactiva clicable que abre el inspector lateral.
   */
  function renderTarjetaProductoCompacta(p) {
    const vig = evaluarVigenciaDescuento(p);
    const precioBase = Number(p.precio_unitario || 0);
    const precioFinal = vig.activoEnTienda
      ? (precioBase * (1 - vig.pctEfectivo / 100)).toFixed(2)
      : precioBase.toFixed(2);
    const mayoreo = (precioBase * 0.95).toFixed(2);
    const stockNum = Number(p.stock_web || 0);
    const estadoStock = obtenerEstadoStock(stockNum);
    const marcaTxt = normalizarMarca(p.marca);
    const badgesTemporadas = renderBadgesTemporadas(p);
    const piezas = Number(p.piezas_por_paquete || 0);
    const presentacionTxt = p.presentacion || 'Pieza';
    // Evita duplicar "20 pzas" cuando la presentación ya menciona ese conteo (ej. "Caja 20 pzas").
    const piezasYaEnPresentacion =
      piezas > 0 && new RegExp(`\\b${piezas}\\s*(pzas?|piezas?|pz)\\b`, 'i').test(presentacionTxt);
    const modalidadTxt =
      vig.estado === 'vencido'
        ? 'Oferta finalizada'
        : p.es_transaccional
        ? 'Compra en tienda'
        : 'Cotización WhatsApp';

    const stockClase = estadoStock.esAgotado
      ? 'erp-prod-row-card__stock--agotado'
      : estadoStock.esBajo
      ? 'erp-prod-row-card__stock--bajo'
      : 'erp-prod-row-card__stock--ok';
    const stockDotColor = estadoStock.esAgotado
      ? 'var(--erp-danger-text)'
      : estadoStock.esBajo
      ? 'var(--erp-amber-accent)'
      : '#10B981';
    const stockTexto = estadoStock.esAgotado
      ? 'Agotado'
      : stockNum === 1
      ? '¡Último!'
      : estadoStock.esBajo
      ? `Stock bajo (${stockNum})`
      : `${stockNum} disp.`;

    return (
      <article
        key={p.id_producto}
        className="erp-prod-row-card"
        onClick={() => abrirInspectorProducto(p)}
        title="Haz clic para editar detalles"
      >
        <div className="erp-prod-row-card__thumb">
          <img
            src={resolverImagenProducto(p.imagen_url)}
            alt={p.nombre_dulce}
            onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
          />
        </div>

        <div className="erp-prod-row-card__info">
          <div className="erp-prod-row-card__meta">
            <span className="erp-prod-row-card__meta-id">
              <span className="erp-prod-row-card__code">{p.codigo_barras}</span>
              {marcaTxt !== SIN_MARCA && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="erp-prod-row-card__brand" title={marcaTxt}>{marcaTxt}</span>
                </>
              )}
            </span>
            {(p.etiqueta_web === 'top' || p.etiqueta_web === 'nuevo' || badgesTemporadas) && (
              <span className="erp-prod-row-card__tags">
                {p.etiqueta_web === 'top' && (
                  <span className="erp-badge erp-badge--amarillo" style={{ fontSize: 9.5, padding: '1px 7px' }}>Más vendido</span>
                )}
                {p.etiqueta_web === 'nuevo' && (
                  <span className="erp-badge erp-badge--uva" style={{ fontSize: 9.5, padding: '1px 7px' }}>Nuevo</span>
                )}
                {badgesTemporadas}
              </span>
            )}
          </div>

          <h3 className="erp-prod-row-card__name" title={p.nombre_dulce}>
            {p.nombre_dulce}
          </h3>

          <div className="erp-prod-row-card__pres">
            {presentacionTxt}
            {piezas > 0 && !piezasYaEnPresentacion ? ` · ${piezas} pzas/paq` : ''}
            {' · '}
            {modalidadTxt}
          </div>
        </div>

        <div className="erp-prod-row-card__right">
          <div className="erp-prod-row-card__price">
            {vig.activoEnTienda && (
              <span className="erp-prod-row-card__disc">-{vig.pctEfectivo}%</span>
            )}
            <span>${precioFinal}</span>
          </div>
          <small className="erp-prod-row-card__wholesale">
            Mayoreo: ${mayoreo}
          </small>
          <span className={`erp-prod-row-card__stock ${stockClase}`}>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: stockDotColor,
                flexShrink: 0
              }}
            />
            {stockTexto}
          </span>
        </div>

        <span className="erp-prod-row-card__chev" aria-hidden="true">
          <ErpIcon name="chevron-right" size={15} />
        </span>
      </article>
    );
  }

  /**
   * Renderiza una tarjeta detallada y uniforme de SKU para el modo de vista en Cuadrícula.
   * Coloca las insignias de stock/oferta en una franja superior limpia fuera del área fotográfica,
   * muestra el empaque completo con `object-fit: contain` dentro de un marco uniforme de 176 px
   * y mantiene alineados metadatos, métricas de precio y pie (`Editar detalles ›`) en toda la fila.
   *
   * @param {object} p Registro de `tbl_productos`.
   * @returns {JSX.Element} Tarjeta uniforme con fotografía completa, precios base/mayoreo, oferta y stock.
   */
  function renderTarjetaCuadricula(p) {
    const vig = evaluarVigenciaDescuento(p);
    const precioBase = Number(p.precio_unitario || 0);
    const precioConOferta = vig.activoEnTienda ? (precioBase * (1 - vig.pctEfectivo / 100)).toFixed(2) : null;
    const mayoreo = (precioBase * 0.95).toFixed(2);
    const stockNum = Number(p.stock_web || 0);
    const agotado = stockNum <= 0;
    const stockBajo = !agotado && stockNum <= UMBRAL_STOCK_BAJO;
    const marcaTxt = normalizarMarca(p.marca);
    const piezas = Number(p.piezas_por_paquete || 0);

    const claseBadgeStock = agotado
      ? 'erp-badge--peligro'
      : stockBajo
      ? 'erp-badge--alerta'
      : 'erp-badge--exito';

    const textoStock = agotado
      ? 'Agotado (0)'
      : stockNum === 1
      ? 'Última pieza'
      : stockBajo
      ? `Stock bajo (${stockNum})`
      : `${stockNum} en stock`;

    return (
      <article
        key={p.id_producto}
        className="erp-sku-card"
        onClick={() => abrirInspectorProducto(p)}
      >
        {/* Franja superior limpia fuera de la foto: estado de stock y promoción/destacado */}
        <div className="erp-sku-card__head">
          <span className={`erp-badge ${claseBadgeStock}`}>
            <span className="erp-badge__dot" />
            {textoStock}
          </span>
          {vig.activoEnTienda ? (
            <span className="erp-badge erp-badge--marca">-{vig.pctEfectivo}%</span>
          ) : p.etiqueta_web === 'top' ? (
            <span className="erp-badge erp-badge--uva">Más vendido</span>
          ) : p.etiqueta_web === 'nuevo' ? (
            <span className="erp-badge erp-badge--uva">Nuevo</span>
          ) : (
            <span className="erp-sku-card__code">{p.codigo_barras}</span>
          )}
        </div>

        {/* Escenario limpio de imagen completa (sin insignias encima ni recortes) */}
        <div className="erp-sku-card__media">
          <img
            src={resolverImagenProducto(p.imagen_url)}
            alt={p.nombre_dulce}
            onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
          />
        </div>

        {/* Cuerpo estructurado de altura uniforme */}
        <div className="erp-sku-card__body">
          <div className="erp-sku-card__meta-row">
            <div className="erp-sku-card__meta-tags">
              <span className="erp-badge erp-badge--uva" style={{ fontSize: 10.5, padding: '2px 8px' }}>
                {p.tbl_categorias?.nombre_categoria || 'General'}
              </span>
              {marcaTxt !== SIN_MARCA && (
                <span className="erp-badge erp-badge--neutro" style={{ fontSize: 10.5, padding: '2px 8px' }}>
                  {marcaTxt}
                </span>
              )}
            </div>
            {(vig.activoEnTienda || p.etiqueta_web === 'top' || p.etiqueta_web === 'nuevo') && (
              <span className="erp-sku-card__code">{p.codigo_barras}</span>
            )}
          </div>

          <h3 className="erp-sku-card__title" title={p.nombre_dulce}>
            {p.nombre_dulce}
          </h3>

          <p className="erp-sku-card__pres">
            {p.presentacion || 'Pieza'}
            {piezas > 0 ? ` · ${piezas} pzas/paq` : ''}
            {` · Tope: ${p.tope_maximo_compra}`}
          </p>

          <div className="erp-sku-card__metrics">
            <div>
              <small style={{ fontSize: 10.5, color: 'var(--erp-text-muted)', display: 'block' }}>Precio Base</small>
              <b style={{ fontSize: 14, color: 'var(--erp-text)' }}>${precioBase.toFixed(2)}</b>
            </div>
            <div>
              <small style={{ fontSize: 10.5, color: 'var(--erp-text-muted)', display: 'block' }}>Mayoreo (5+)</small>
              <b style={{ fontSize: 13.5, color: 'var(--erp-success-text)' }}>${mayoreo}</b>
            </div>
            <div>
              <small style={{ fontSize: 10.5, color: 'var(--erp-text-muted)', display: 'block' }}>Oferta</small>
              <b style={{ fontSize: 12.5, color: vig.activoEnTienda ? 'var(--erp-magenta)' : 'var(--erp-text-2)' }}>
                {vig.activoEnTienda
                  ? `$${precioConOferta}`
                  : vig.estado === 'vencido'
                  ? 'Vencida'
                  : 'Regular'}
              </b>
            </div>
          </div>
        </div>

        <div className="erp-sku-card__foot">
          <span style={{ fontSize: 11.5, color: 'var(--erp-text-2)', fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {p.descuento_fin && vig.activoEnTienda
              ? `Vence: ${isoAFechaInput(p.descuento_fin)} 23:59`
              : p.es_transaccional
              ? 'Compra en línea'
              : 'Cotización WhatsApp'}
          </span>
          <span className="erp-sku-card__cta">
            <span>Editar detalles</span>
            <span className="erp-sku-card__cta-chev" aria-hidden="true">
              <ErpIcon name="chevron-right" size={14} />
            </span>
          </span>
        </div>
      </article>
    );
  }

  /**
   * Renderiza el control reutilizable de paginación (selector 24/48/96 y navegación de páginas)
   * compartido entre las pestañas de Productos Publicados y Borradores.
   *
   * @param {number} totalItems Total de elementos filtrados.
   * @param {number} pagActual Página activa (base 1).
   * @param {number} totalPags Cantidad total de páginas.
   * @param {number} itemsPorPag Elementos mostrados por página.
   * @param {Function} setPag Setter de página actual.
   * @param {Function} setItemsPorPag Setter de tamaño de página.
   * @returns {JSX.Element|null} Barra de paginación o `null` si todo cabe en una página.
   */
  function renderPaginacionGenerica(totalItems, pagActual, totalPags, itemsPorPag, setPag, setItemsPorPag) {
    if (totalItems <= itemsPorPag) return null;
    const inicio = (pagActual - 1) * itemsPorPag;

    return (
      <div className="erp-pagination">
        <span style={{ fontSize: 12.5, color: 'var(--texto-2)' }}>
          Mostrando <b>{inicio + 1}</b> – <b>{Math.min(inicio + itemsPorPag, totalItems)}</b> de <b>{totalItems}</b> productos
        </span>

        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <span style={{ color: 'var(--texto-2)' }}>Mostrar:</span>
            <div style={{ width: 84 }}>
              <ErpSelect
                compact
                searchable={false}
                value={String(itemsPorPag)}
                onChange={val => setItemsPorPag(Number(val))}
                options={[
                  { value: '24', label: '24' },
                  { value: '48', label: '48' },
                  { value: '96', label: '96' }
                ]}
              />
            </div>
          </div>

          <div className="erp-pagination__btns">
            <button
              type="button"
              disabled={pagActual === 1}
              onClick={() => setPag(pagActual - 1)}
              className="erp-page-btn"
            >
              Anterior
            </button>
            {Array.from({ length: totalPags }, (_, i) => i + 1)
              .filter(n => n === 1 || n === totalPags || Math.abs(n - pagActual) <= 1)
              .map(n => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setPag(n)}
                  className={`erp-page-btn ${n === pagActual ? 'activo' : ''}`}
                >
                  {n}
                </button>
              ))}
            <button
              type="button"
              disabled={pagActual === totalPags}
              onClick={() => setPag(pagActual + 1)}
              className="erp-page-btn"
            >
              Siguiente
            </button>
          </div>
        </div>
      </div>
    );
  }

  const gruposPorCategoria = categorias
    .map(cat => {
      const items = productosFiltrados.filter(p => Number(p.id_categoria) === Number(cat.id_categoria));
      const conDescuento = items.filter(i => evaluarVigenciaDescuento(i).activoEnTienda).length;
      const agotados = items.filter(i => Number(i.stock_web) <= 0).length;
      return { ...cat, items, conDescuento, agotados };
    })
    .filter(g => g.items.length > 0);

  const bajasFiltradas = productosInactivos.filter(p => {
    if (filtroMotivoBaja !== 'todos' && (p.motivo_baja || 'Sin motivo') !== filtroMotivoBaja) return false;
    if (busquedaBajas.trim()) {
      const txt = `${p.codigo_barras} ${p.nombre_dulce} ${normalizarMarca(p.marca)} ${p.motivo_baja || ''} ${p.comentario_baja || ''}`.toLowerCase();
      if (!txt.includes(busquedaBajas.trim().toLowerCase())) return false;
    }
    return true;
  });

  // Contadores de estado y listado filtrado para Promociones y Banners
  const conteoBannersEstado = useMemo(() => {
    const conteo = { todos: banners.length, vigente: 0, programado: 0, vencido: 0 };
    banners.forEach(b => {
      const cat = evaluarVigenciaBanner(b).categoriaEstado;
      if (conteo[cat] !== undefined) conteo[cat] += 1;
    });
    return conteo;
  }, [banners]);

  const bannersFiltrados = (() => {
    const q = busquedaBanners.trim().toLowerCase();
    return banners
      .map((b, idxOriginal) => ({ banner: b, idxOriginal }))
      .filter(({ banner: b }) => {
        const vig = evaluarVigenciaBanner(b);
        if (filtroEstadoBanners !== 'todos' && vig.categoriaEstado !== filtroEstadoBanners) {
          return false;
        }
        if (q) {
          const { tag, desc, destino } = descomponerLeyendaBanner(
            b.leyenda_exclusividad,
            b.imagen_banner_url,
            b.clave_temporada
          );
          const nomDest = destinosBanner.find(d => d.valor === destino)?.etiqueta || '';
          const nomTemp = b.clave_temporada ? nombreTemporada(b.clave_temporada) : '';
          const txt = `${b.titulo || ''} ${tag} ${desc} ${nomDest} ${nomTemp} ${vig.etiqueta}`.toLowerCase();
          if (!txt.includes(q)) return false;
        }
        return true;
      });
  })();

  const esBolsaCelofanSistema =
    prodSeleccionado && String(prodSeleccionado.codigo_barras || '').toLowerCase() === 'fie-06';

  const costoPorPiezaInspector =
    prodSeleccionado &&
    Number(prodSeleccionado.piezas_por_paquete) > 0 &&
    Number(prodSeleccionado.precio_unitario) > 0
      ? (Number(prodSeleccionado.precio_unitario) / Number(prodSeleccionado.piezas_por_paquete)).toFixed(2)
      : null;

  const borradoresSeleccionadosObjs = productosBorradores.filter(p =>
    seleccionBorradores.includes(p.id_producto)
  );

  // Conteo de filtros secundarios para badge en botón "Más filtros" y chips removibles
  const filtrosSecundariosActivos =
    (filtroMarca !== 'todas' ? 1 : 0) +
    (filtroTemporada !== 'todas' ? 1 : 0) +
    (filtroOferta !== 'todos' ? 1 : 0) +
    (ordenPor !== 'categoria' ? 1 : 0);

  const etiquetasStockFiltro = {
    disponible: 'Disponibles (> 0)',
    bajo: 'Existencia baja (≤ 10)',
    agotado: 'Agotados (0)'
  };
  const etiquetasOfertaFiltro = {
    con_descuento: 'Con descuento vigente',
    sin_descuento: 'Precio regular (0%)',
    vencidos: 'Ofertas vencidas',
    aguinaldos: 'Aptos Aguinaldos',
    sin_piezas: 'Sin piezas/paq (= 0)',
    top: 'Más vendidos',
    nuevo: 'Novedades'
  };
  const etiquetasOrdenFiltro = {
    nombre: 'Nombre (A–Z)',
    precio_asc: 'Menor precio',
    precio_desc: 'Mayor precio',
    stock_asc: 'Menor existencia',
    descuento_desc: 'Mayor descuento'
  };

  const chipsFiltrosActivos = [];
  if (busqueda.trim()) {
    chipsFiltrosActivos.push({
      id: 'busqueda',
      etiqueta: `Busca: "${busqueda.trim()}"`,
      quitar: () => setBusqueda('')
    });
  }
  if (filtroCat !== 'todas') {
    const catNombre = categorias.find(c => String(c.id_categoria) === String(filtroCat))?.nombre_categoria || 'Categoría';
    chipsFiltrosActivos.push({
      id: 'cat',
      etiqueta: `Categoría: ${catNombre}`,
      quitar: () => setFiltroCat('todas')
    });
  }
  if (filtroStock !== 'todos') {
    chipsFiltrosActivos.push({
      id: 'stock',
      etiqueta: etiquetasStockFiltro[filtroStock] || filtroStock,
      quitar: () => setFiltroStock('todos')
    });
  }
  if (filtroMarca !== 'todas') {
    chipsFiltrosActivos.push({
      id: 'marca',
      etiqueta: `Marca: ${filtroMarca}`,
      quitar: () => setFiltroMarca('todas')
    });
  }
  if (filtroTemporada !== 'todas') {
    const tempNombre = seriesTemporadas.find(t => t.clave === filtroTemporada)?.nombre || filtroTemporada;
    chipsFiltrosActivos.push({
      id: 'temporada',
      etiqueta: `Temporada: ${tempNombre}`,
      quitar: () => setFiltroTemporada('todas')
    });
  }
  if (filtroOferta !== 'todos') {
    chipsFiltrosActivos.push({
      id: 'oferta',
      etiqueta: etiquetasOfertaFiltro[filtroOferta] || filtroOferta,
      quitar: () => setFiltroOferta('todos')
    });
  }
  if (ordenPor !== 'categoria') {
    chipsFiltrosActivos.push({
      id: 'orden',
      etiqueta: `Orden: ${etiquetasOrdenFiltro[ordenPor] || ordenPor}`,
      quitar: () => setOrdenPor('categoria')
    });
  }

  const precioBaseNuevoNum = Number(nuevoProd.precio_unitario || 0);
  const mayoreoNuevoPreview = precioBaseNuevoNum > 0 ? `$${(precioBaseNuevoNum * 0.95).toFixed(2)}` : '—';

  if (!accesoValidado) return null;

  const vistaBannersActiva = tab === 'banners' && permisos.puedeGestionarBanners;

  return (
    <div>
      {/* ENCABEZADO CORPORATIVO SEPARADO: PROMOCIONES Y BANNERS vs. CATÁLOGO Y PRECIOS */}
      <div className="erp-page-header erp-anim-1" style={{ flexDirection: vistaBannersActiva ? 'row' : 'column', alignItems: vistaBannersActiva ? 'flex-end' : 'stretch', gap: 12 }}>
        {vistaBannersActiva ? (
          <>
            <div>
              <h1 className="erp-page-title">Promociones y Banners</h1>
              <p className="erp-page-subtitle">
                Administra los banners de portada, sus enlaces de destino y fechas de vigencia (vencen a las 23:59 hrs).
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => cambiarTabCatalogo('productos')}
                className="erp-btn erp-btn--secundario erp-btn--pill"
              >
                <ErpIcon name="tag" size={14} />
                <span>Ir a Catálogo y Precios</span>
              </button>
              <button
                type="button"
                onClick={abrirDrawerNuevoBanner}
                className="erp-btn erp-btn--primario erp-btn--pill"
              >
                <ErpIcon name="plus" size={15} />
                <span>Nuevo Banner</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h1 className="erp-page-title">Catálogo y Precios</h1>
                <p className="erp-page-subtitle">
                  Control de productos publicados en Tienda en Línea, bandeja de borradores y bajas del catálogo.
                </p>
              </div>
              {permisos.puedeGestionarComercial && (
                <button
                  type="button"
                  onClick={() => {
                    setPanelAbierto(null);
                    setAltaAbierta(true);
                  }}
                  className="erp-btn erp-btn--primario erp-btn--pill"
                >
                  <ErpIcon name="plus" size={15} />
                  <span>Agregar Producto</span>
                </button>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div className="erp-segmented" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={tab === 'productos' ? 'activo' : ''}
                  onClick={() => cambiarTabCatalogo('productos')}
                >
                  <ErpIcon name="store" size={15} />
                  <span>En Tienda ({productosPublicados.length})</span>
                </button>

                <button
                  type="button"
                  className={tab === 'borradores' ? 'activo' : ''}
                  onClick={() => cambiarTabCatalogo('borradores')}
                >
                  <ErpIcon name="clipboard" size={15} />
                  <span>Borradores ({productosBorradores.length})</span>
                </button>

                <button
                  type="button"
                  className={tab === 'bajas' ? 'activo' : ''}
                  onClick={() => cambiarTabCatalogo('bajas')}
                >
                  <ErpIcon name="folder" size={15} />
                  <span>Dados de Baja ({productosInactivos.length})</span>
                </button>
              </div>

              {tab === 'productos' && productosBorradores.length > 0 && (
                <button
                  type="button"
                  onClick={() => cambiarTabCatalogo('borradores')}
                  className="erp-badge erp-badge--alerta"
                  style={{ cursor: 'pointer', padding: '5px 11px', fontSize: 11.5 }}
                  title="Abrir bandeja de Borradores"
                >
                  <span className="erp-badge__dot" />
                  <span>
                    {productosBorradores.length} {productosBorradores.length === 1 ? 'borrador pendiente' : 'borradores pendientes'}
                  </span>
                  <ErpIcon name="chevron-right" size={12} />
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {/* PANEL COMPARTIDO DE IMPORTACIÓN DESDE EXCEL */}
      {permisos.puedeGestionarComercial && (tab === 'productos' || tab === 'borradores') && (
        <div className={`erp-collapse ${panelAbierto === 'importar_excel' ? 'abierto' : ''}`}>
          <div className="erp-collapse__inner">
            <ErpImportarExcel
              supabase={supabase}
              categorias={categorias}
              productosExistentes={productos}
              usuarioActual={usuarioActual}
              onPrefijosDetectados={manejarPrefijosExcelDetectados}
              onImportSuccess={() => {
                cargarDatos();
              }}
              onNotificar={(txt, tipo) =>
                tipo === 'error' ? notificarError('Error en importación', txt) : notificarExito('Importación completada', txt)
              }
              onCerrar={() => setPanelAbierto(null)}
            />
          </div>
        </div>
      )}

      {/* PANEL COMPARTIDO DE SUBIDA MASIVA DE CARPETA DE FOTOS (800+ IMÁGENES) */}
      {permisos.puedeGestionarFotos && (tab === 'productos' || tab === 'borradores') && (
        <div className={`erp-collapse ${panelAbierto === 'subida_fotos' ? 'abierto' : ''}`}>
          <div className="erp-collapse__inner">
            <ErpSubidaMasivaFotos
              supabase={supabase}
              productos={productos}
              imagenesPorProducto={imagenesPorProducto}
              usuarioActual={usuarioActual}
              mapaPrefijosExcel={mapaPrefijosExcel}
              onLimpiarPrefijosExcel={limpiarPrefijosExcelGuardados}
              onCompletado={() => {
                cargarDatos();
              }}
              onCerrar={() => setPanelAbierto(null)}
            />
          </div>
        </div>
      )}

      {/* ══════════ PESTAÑA 1: PRODUCTOS PUBLICADOS EN TIENDA EN LÍNEA ══════════ */}
      {tab === 'productos' && (
        <div key="tab-productos" className="erp-view-switch">
          {/* BARRA DE TRABAJO UNIFICADA: VISTA + HERRAMIENTAS + BÚSQUEDA + MÁS FILTROS */}
          <div className="erp-workbar">
            <div className="erp-workbar__top">
              <div className="erp-segmented">
                <button
                  type="button"
                  className={modoVista === 'categorias' ? 'activo' : ''}
                  onClick={() => setModoVista('categorias')}
                >
                  <ErpIcon name="folder" size={14} />
                  <span>Directorio por Categorías</span>
                </button>
                <button
                  type="button"
                  className={modoVista === 'tarjetas' ? 'activo' : ''}
                  onClick={() => setModoVista('tarjetas')}
                >
                  <ErpIcon name="dashboard" size={14} />
                  <span>Cuadrícula</span>
                </button>
                <button
                  type="button"
                  className={modoVista === 'tabla' ? 'activo' : ''}
                  onClick={() => setModoVista('tabla')}
                >
                  <ErpIcon name="clipboard" size={14} />
                  <span>Tabla de Datos</span>
                </button>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {permisos.puedeGestionarComercial && (
                  <button
                    type="button"
                    onClick={() => setPanelAbierto(panelAbierto === 'importar_excel' ? null : 'importar_excel')}
                    className={`erp-btn erp-btn--sm erp-btn--pill ${panelAbierto === 'importar_excel' ? 'erp-btn--uva' : 'erp-btn--secundario'}`}
                  >
                    <ErpIcon name="clipboard" size={14} />
                    <span>{panelAbierto === 'importar_excel' ? 'Cerrar Excel' : 'Importar Excel'}</span>
                  </button>
                )}

                {permisos.puedeGestionarFotos && (
                  <button
                    type="button"
                    onClick={() => setPanelAbierto(panelAbierto === 'subida_fotos' ? null : 'subida_fotos')}
                    className={`erp-btn erp-btn--sm erp-btn--pill ${panelAbierto === 'subida_fotos' ? 'erp-btn--uva' : 'erp-btn--secundario'}`}
                  >
                    <ErpIcon name="image" size={14} />
                    <span>{panelAbierto === 'subida_fotos' ? 'Cerrar Fotos' : 'Subida Masiva'}</span>
                  </button>
                )}

                {permisos.puedeGestionarComercial && (
                  <button
                    type="button"
                    onClick={() => setPanelAbierto(panelAbierto === 'descuentos_masivos' ? null : 'descuentos_masivos')}
                    className={`erp-btn erp-btn--sm erp-btn--pill ${panelAbierto === 'descuentos_masivos' ? 'erp-btn--uva' : 'erp-btn--secundario'}`}
                  >
                    <ErpIcon name="tag" size={14} />
                    <span>{panelAbierto === 'descuentos_masivos' ? 'Cerrar Descuentos' : 'Descuentos'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="erp-workbar__filters">
              <div className="erp-workbar__search">
                <input
                  className="erp-input"
                  placeholder="Buscar por código, nombre, marca o presentación..."
                  value={busqueda}
                  onChange={e => setBusqueda(e.target.value)}
                />
                <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--erp-text-muted)', pointerEvents: 'none', display: 'inline-flex' }}>
                  <ErpIcon name="search" size={15} />
                </span>
              </div>

              <div className="erp-workbar__select">
                <ErpSelect
                  compact
                  value={filtroCat}
                  onChange={setFiltroCat}
                  searchPlaceholder="Buscar categoría..."
                  options={opcionesCatConTodas}
                />
              </div>

              <div className="erp-workbar__select">
                <ErpSelect
                  compact
                  value={filtroStock}
                  onChange={setFiltroStock}
                  options={[
                    { value: 'todos', label: 'Todo el inventario' },
                    { value: 'disponible', label: 'Disponibles (> 0)' },
                    { value: 'bajo', label: 'Existencia baja (≤ 10)' },
                    { value: 'agotado', label: 'Agotados (0)' }
                  ]}
                />
              </div>

              <button
                type="button"
                aria-expanded={masFiltrosAbierto}
                onClick={() => setMasFiltrosAbierto(prev => !prev)}
                className={`erp-btn erp-btn--sm erp-btn--pill ${masFiltrosAbierto || filtrosSecundariosActivos > 0 ? 'erp-btn--uva' : 'erp-btn--secundario'}`}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="4" y1="6" x2="20" y2="6" />
                  <line x1="7" y1="12" x2="17" y2="12" />
                  <line x1="10" y1="18" x2="14" y2="18" />
                </svg>
                <span>Más filtros</span>
                {filtrosSecundariosActivos > 0 && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minWidth: 18,
                      height: 18,
                      padding: '0 5px',
                      borderRadius: 999,
                      background: 'var(--erp-magenta)',
                      color: '#FFFFFF',
                      fontSize: 10.5,
                      fontWeight: 700,
                      fontVariantNumeric: 'tabular-nums'
                    }}
                  >
                    {filtrosSecundariosActivos}
                  </span>
                )}
              </button>
            </div>

            {/* Micro-bandeja desplegable GPU de filtros secundarios */}
            <div className={`erp-workbar__more-wrap ${masFiltrosAbierto ? 'abierto' : ''}`} aria-hidden={!masFiltrosAbierto}>
              <div className="erp-workbar__more-inner">
                <div className="erp-workbar__more-grid">
                  <div>
                    <label className="erp-label">Marca</label>
                    <ErpSelect
                      compact
                      value={filtroMarca}
                      onChange={setFiltroMarca}
                      searchPlaceholder="Buscar marca..."
                      options={opcionesMarcaConTodas}
                    />
                  </div>

                  <div>
                    <label className="erp-label">Temporada</label>
                    <ErpSelect
                      compact
                      value={filtroTemporada}
                      onChange={setFiltroTemporada}
                      searchPlaceholder="Buscar temporada..."
                      options={opcionesTemporadaConTodas}
                    />
                  </div>

                  <div>
                    <label className="erp-label">Promoción / Destacado</label>
                    <ErpSelect
                      compact
                      value={filtroOferta}
                      onChange={setFiltroOferta}
                      options={[
                        { value: 'todos', label: 'Todos los publicados' },
                        { value: 'con_descuento', label: 'Con descuento vigente' },
                        { value: 'sin_descuento', label: 'Precio regular (0%)' },
                        { value: 'vencidos', label: 'Ofertas vencidas' },
                        { value: 'aguinaldos', label: 'Aptos para Aguinaldos (pzas > 0)' },
                        { value: 'sin_piezas', label: 'Sin piezas por paquete (= 0)' },
                        { value: 'top', label: 'Destacados: Más vendidos' },
                        { value: 'nuevo', label: 'Destacados: Novedades' }
                      ]}
                    />
                  </div>

                  <div>
                    <label className="erp-label">Ordenar por</label>
                    <ErpSelect
                      compact
                      value={ordenPor}
                      onChange={setOrdenPor}
                      options={[
                        { value: 'categoria', label: 'Categoría' },
                        { value: 'nombre', label: 'Nombre (A - Z)' },
                        { value: 'precio_asc', label: 'Menor precio primero' },
                        { value: 'precio_desc', label: 'Mayor precio primero' },
                        { value: 'stock_asc', label: 'Menor existencia primero' },
                        { value: 'descuento_desc', label: 'Mayor descuento' }
                      ]}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Chips removibles cuando hay filtros activos */}
            {chipsFiltrosActivos.length > 0 && (
              <div className="erp-workbar__active-strip">
                <div className="erp-filter-chips">
                  <span style={{ fontSize: 12, color: 'var(--erp-text-2)', marginRight: 4, fontVariantNumeric: 'tabular-nums' }}>
                    <b>{productosFiltrados.length}</b> de {productosPublicados.length}:
                  </span>
                  {chipsFiltrosActivos.map(chip => (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={chip.quitar}
                      className="erp-filter-chip"
                      title={`Quitar filtro: ${chip.etiqueta}`}
                    >
                      <span>{chip.etiqueta}</span>
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={limpiarFiltros}
                    className="erp-btn erp-btn--ghost erp-btn--sm erp-btn--pill"
                    style={{ color: 'var(--erp-danger-text)', height: 26, fontSize: 11.5 }}
                  >
                    Limpiar filtros
                  </button>
                </div>

                {hayFiltrosActivos && (
                  <button
                    type="button"
                    onClick={() => {
                      setDescMasivo(prev => ({ ...prev, alcance: 'filtrados' }));
                      setPanelAbierto('descuentos_masivos');
                    }}
                    className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                    style={{ height: 28, fontSize: 11.5 }}
                  >
                    <ErpIcon name="tag" size={12} />
                    <span>Descuento a estos {productosFiltrados.length}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* ACORDEÓN 1: DESCUENTOS MASIVOS */}
          <div className={`erp-collapse ${panelAbierto === 'descuentos_masivos' ? 'abierto' : ''}`}>
            <div className="erp-collapse__inner">
              <div className="erp-card" style={{ margin: 0, border: '1px solid var(--erp-border-strong)', background: 'var(--erp-surface)' }}>
                <div className="erp-card__header">
                  <div className="erp-card__title">
                    <ErpIcon name="tag" size={17} style={{ color: 'var(--erp-uva)' }} />
                    <span>Motor de Descuentos Masivos y Vigencia Automática (23:59 hrs)</span>
                  </div>
                  <span className="erp-badge erp-badge--uva">
                    {productosObjetivo.length} productos publicados seleccionados
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, alignItems: 'end' }}>
                  <div>
                    <label className="erp-label">1. Aplicar descuento por:</label>
                    <ErpSelect
                      value={descMasivo.alcance}
                      onChange={val => setDescMasivo({ ...descMasivo, alcance: val })}
                      options={[
                        { value: 'categoria', label: 'Categoría completa' },
                        { value: 'marca', label: 'Marca comercial' },
                        { value: 'temporada', label: 'Temporada / Evento' },
                        { value: 'todos', label: 'Todos los publicados en Tienda en Línea', badge: productosPublicados.length },
                        { value: 'filtrados', label: 'Productos filtrados actualmente', badge: productosFiltrados.length }
                      ]}
                    />
                  </div>

                  {descMasivo.alcance === 'categoria' && (
                    <div>
                      <label className="erp-label">2. Categoría objetivo:</label>
                      <ErpSelect
                        value={descMasivo.id_categoria}
                        onChange={val => setDescMasivo({ ...descMasivo, id_categoria: val })}
                        searchPlaceholder="Buscar categoría..."
                        options={opcionesCatSimples}
                      />
                    </div>
                  )}

                  {descMasivo.alcance === 'marca' && (
                    <div>
                      <label className="erp-label">2. Marca objetivo:</label>
                      <ErpSelect
                        value={descMasivo.marca}
                        onChange={val => setDescMasivo({ ...descMasivo, marca: val })}
                        searchPlaceholder="Buscar marca..."
                        options={opcionesMarcaProducto}
                      />
                    </div>
                  )}

                  {descMasivo.alcance === 'temporada' && (
                    <div>
                      <label className="erp-label">2. Temporada objetivo:</label>
                      <ErpSelect
                        value={descMasivo.temporada}
                        onChange={val => setDescMasivo({ ...descMasivo, temporada: val })}
                        searchPlaceholder="Buscar temporada..."
                        options={opcionesTemporadaSimple}
                      />
                    </div>
                  )}

                  <div>
                    <label className="erp-label">3. Porcentaje de descuento (%):</label>
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      <input
                        type="number"
                        min="0"
                        max="90"
                        className="erp-input"
                        style={{ width: 78, fontWeight: 800, fontSize: 15, textAlign: 'center' }}
                        value={descMasivo.porcentaje}
                        onChange={e => setDescMasivo({ ...descMasivo, porcentaje: e.target.value })}
                      />
                      <div className="erp-preset-chips">
                        {PORCENTAJES_RAPIDOS.map(pct => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => setDescMasivo({ ...descMasivo, porcentaje: pct })}
                            className={`erp-preset-chip ${Number(descMasivo.porcentaje) === pct ? 'activo' : ''}`}
                          >
                            {pct === 0 ? '0%' : `${pct}%`}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div style={{ marginTop: 16, padding: 14, background: '#FAF8FC', borderRadius: 10, border: '1px solid var(--linea)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14, alignItems: 'end' }}>
                  <div>
                    <label className="erp-label">4. Duración de la promoción:</label>
                    <ErpSelect
                      value={descMasivo.modalidadVigencia}
                      onChange={val => setDescMasivo({ ...descMasivo, modalidadVigencia: val })}
                      options={[
                        { value: 'programado', label: 'Programar fechas (Regresa a precio normal 00:00)' },
                        { value: 'permanente', label: 'Permanente (Hasta retirarlo manualmente)' }
                      ]}
                    />
                  </div>

                  {descMasivo.modalidadVigencia === 'programado' && (
                    <>
                      <div>
                        <label className="erp-label">Fecha de inicio (00:00 hrs):</label>
                        <ErpDatePicker
                          value={descMasivo.fecha_inicio}
                          onChange={val => setDescMasivo({ ...descMasivo, fecha_inicio: val })}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Fecha límite (Termina a las 23:59 hrs) *:</label>
                        <ErpDatePicker
                          value={descMasivo.fecha_fin}
                          min={descMasivo.fecha_inicio || hoyStr}
                          onChange={val => setDescMasivo({ ...descMasivo, fecha_fin: val })}
                        />
                      </div>
                    </>
                  )}
                </div>

                <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--linea)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                  <span style={{ fontSize: 12.5, color: 'var(--texto-2)' }}>
                    {descMasivo.modalidadVigencia === 'programado' && descMasivo.fecha_fin
                      ? `Al llegar el ${descMasivo.fecha_fin} a las 23:59 hrs, los ${productosObjetivo.length} productos volverán automáticamente a su precio original.`
                      : `Se actualizarán ${productosObjetivo.length} productos a nombre de ${usuarioActual.nombre}.`}
                  </span>

                  <div style={{ display: 'flex', gap: 10 }}>
                    <button
                      type="button"
                      disabled={aplicandoDescuento || productosObjetivo.length === 0}
                      onClick={() => ejecutarDescuentoMasivo(0)}
                      className="erp-btn erp-btn--secundario erp-btn--pill"
                    >
                      Restaurar a precio regular (0%)
                    </button>
                    <button
                      type="button"
                      disabled={aplicandoDescuento || productosObjetivo.length === 0}
                      onClick={() => ejecutarDescuentoMasivo(null)}
                      className="erp-btn erp-btn--primario erp-btn--pill"
                    >
                      <ErpIcon name="check" size={15} />
                      <span>
                        {aplicandoDescuento
                          ? 'Programando...'
                          : `Aplicar ${descMasivo.porcentaje}% a ${productosObjetivo.length} productos`}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* CONTENIDO DE PRODUCTOS PUBLICADOS (con transición fluida al cambiar de vista) */}
          {cargando ? (
            <div className="erp-card" style={{ textAlign: 'center', padding: 48, color: 'var(--erp-text-2)' }}>
              Cargando catálogo de productos...
            </div>
          ) : productosFiltrados.length === 0 ? (
            <div className="erp-card" style={{ textAlign: 'center', padding: 48, color: 'var(--erp-text-muted)' }}>
              No se encontraron productos publicados con los filtros seleccionados.
            </div>
          ) : modoVista === 'categorias' ? (
            <div key="vista-categorias" className="erp-cat-workspace erp-view-switch">
              <aside className="erp-cat-directory" aria-label="Navegación por categorías">
                <div className="erp-cat-directory__head">
                  Categorías ({categorias.length})
                </div>

                <div className="erp-cat-directory__list">
                  <button
                    type="button"
                    onClick={() => setFiltroCat('todas')}
                    className={`erp-cat-dir-btn ${filtroCat === 'todas' ? 'activo' : ''}`}
                  >
                    <span>Todas las categorías</span>
                    <span className="erp-cat-dir-count">{productosPublicados.length}</span>
                  </button>

                  {categorias.map(c => {
                    const prodsCat = productosPublicados.filter(p => Number(p.id_categoria) === Number(c.id_categoria));
                    const ofertasCat = prodsCat.filter(p => evaluarVigenciaDescuento(p).activoEnTienda).length;
                    const activa = String(filtroCat) === String(c.id_categoria);
                    const sinProductos = prodsCat.length === 0;

                    return (
                      <button
                        key={c.id_categoria}
                        type="button"
                        onClick={() => setFiltroCat(activa ? 'todas' : String(c.id_categoria))}
                        className={`erp-cat-dir-btn ${activa ? 'activo' : ''} ${sinProductos ? 'erp-cat-dir-btn--vacia' : ''}`}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {c.nombre_categoria}
                          </div>
                          {ofertasCat > 0 && (
                            <small className="erp-cat-dir-offer">
                              {ofertasCat} en oferta vigente
                            </small>
                          )}
                        </div>
                        <span className="erp-cat-dir-count">{prodsCat.length}</span>
                      </button>
                    );
                  })}
                </div>
              </aside>

              <div key={`dir-cat-${filtroCat}`} className="erp-view-switch">
                {filtroCat !== 'todas' ? (
                  <div className="erp-cat-panel" style={{ marginBottom: 0 }}>
                    <div className="erp-cat-panel__head">
                      <div className="erp-cat-panel__title">
                        <h2>
                          {categorias.find(c => String(c.id_categoria) === String(filtroCat))?.nombre_categoria || 'Categoría'}
                        </h2>
                        <span className="erp-badge erp-badge--uva">
                          {productosFiltrados.length} {productosFiltrados.length === 1 ? 'producto' : 'productos'}
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        {permisos.puedeGestionarComercial && (
                          <button
                            type="button"
                            onClick={() => abrirDescuentoParaCategoria(filtroCat)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-cat-action-btn"
                          >
                            <ErpIcon name="tag" size={13} />
                            <span>Descuento a categoría</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setFiltroCat('todas')}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                        >
                          <ErpIcon name="chevron-left" size={13} />
                          <span>Todas las categorías</span>
                        </button>
                      </div>
                    </div>

                    <div className="erp-dense-grid">
                      {productosPaginados.map(p => renderTarjetaProductoCompacta(p))}
                    </div>
                  </div>
                ) : (
                  gruposPorCategoria.map(grupo => {
                    const expandida = Boolean(categoriasExpandidas[grupo.id_categoria]);
                    const limiteVista = expandida ? grupo.items.length : 6;
                    const visibles = grupo.items.slice(0, limiteVista);
                    const ocultos = grupo.items.length - visibles.length;

                    return (
                      <section key={grupo.id_categoria} className="erp-cat-panel">
                        <header className="erp-cat-panel__head">
                          <div className="erp-cat-panel__title">
                            <button
                              type="button"
                              className="erp-cat-panel__title-btn"
                              onClick={() => setFiltroCat(String(grupo.id_categoria))}
                              title={`Filtrar solo ${grupo.nombre_categoria}`}
                            >
                              <h2>{grupo.nombre_categoria}</h2>
                              <span className="erp-cat-panel__title-chev" aria-hidden="true">
                                <ErpIcon name="chevron-right" size={15} />
                              </span>
                            </button>
                            <div className="erp-cat-panel__meta">
                              <span>
                                <strong style={{ color: 'var(--erp-text)', fontWeight: 700 }}>{grupo.items.length}</strong>{' '}
                                {grupo.items.length === 1 ? 'producto' : 'productos'}
                              </span>
                              {grupo.conDescuento > 0 && (
                                <span style={{ color: 'var(--erp-magenta)', fontWeight: 600 }}>
                                  · {grupo.conDescuento} en oferta
                                </span>
                              )}
                              {grupo.agotados > 0 && (
                                <span style={{ color: 'var(--erp-danger-text)', fontWeight: 600 }}>
                                  · {grupo.agotados} {grupo.agotados === 1 ? 'agotado' : 'agotados'}
                                </span>
                              )}
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            {permisos.puedeGestionarComercial && (
                              <button
                                type="button"
                                onClick={() => abrirDescuentoParaCategoria(grupo.id_categoria)}
                                className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-cat-action-btn"
                              >
                                <ErpIcon name="tag" size={13} />
                                <span>Descuento a categoría</span>
                              </button>
                            )}
                            {ocultos > 0 && (
                              <button
                                type="button"
                                onClick={() => setFiltroCat(String(grupo.id_categoria))}
                                className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                              >
                                <span>Ver todos ({grupo.items.length})</span>
                                <ErpIcon name="chevron-right" size={13} />
                              </button>
                            )}
                          </div>
                        </header>

                        <div className="erp-dense-grid">
                          {visibles.map(p => renderTarjetaProductoCompacta(p))}
                        </div>

                        {grupo.items.length > 6 && (
                          <div style={{ padding: '10px 20px', background: '#FCFBFE', borderTop: '1px solid var(--erp-divider)', textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() =>
                                setCategoriasExpandidas(prev => ({
                                  ...prev,
                                  [grupo.id_categoria]: !prev[grupo.id_categoria]
                                }))
                              }
                              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                            >
                              {expandida
                                ? 'Mostrar menos productos'
                                : `Mostrar ${ocultos} ${ocultos === 1 ? 'producto adicional' : 'productos adicionales'} de ${grupo.nombre_categoria}`}
                            </button>
                          </div>
                        )}
                      </section>
                    );
                  })
                )}

                {filtroCat !== 'todas' &&
                  renderPaginacionGenerica(
                    productosFiltrados.length,
                    pagSegura,
                    totalPaginas,
                    porPagina,
                    setPaginaActual,
                    setPorPagina
                  )}
              </div>
            </div>
          ) : modoVista === 'tarjetas' ? (
            <div key="vista-tarjetas" className="erp-view-switch">
              <div className="erp-catalog-grid">
                {productosPaginados.map(p => renderTarjetaCuadricula(p))}
              </div>
              {renderPaginacionGenerica(
                productosFiltrados.length,
                pagSegura,
                totalPaginas,
                porPagina,
                setPaginaActual,
                setPorPagina
              )}
            </div>
          ) : (
            <div key="vista-tabla" className="erp-view-switch">
              <div className="erp-tabla-wrap">
                <table className="erp-tabla">
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th>Categoría</th>
                      <th>Marca</th>
                      <th>Piezas / Paq.</th>
                      <th>Precio Unitario</th>
                      <th>Disponibilidad</th>
                      <th style={{ textAlign: 'right' }}>Detalle</th>
                    </tr>
                  </thead>
                  <tbody>
                    {productosPaginados.map(p => {
                      const vig = evaluarVigenciaDescuento(p);
                      const stockNum = Number(p.stock_web || 0);
                      const agotado = stockNum <= 0;
                      const stockBajo = !agotado && stockNum <= UMBRAL_STOCK_BAJO;
                      const piezas = Number(p.piezas_por_paquete || 0);
                      const marcaTxt = normalizarMarca(p.marca);
                      return (
                        <tr
                          key={p.id_producto}
                          onClick={() => abrirInspectorProducto(p)}
                          style={{ cursor: 'pointer' }}
                        >
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                              <img
                                src={resolverImagenProducto(p.imagen_url)}
                                alt=""
                                style={{ width: 40, height: 40, objectFit: 'contain', background: 'var(--erp-surface-subtle)', borderRadius: 8, padding: 4, border: '1px solid var(--erp-border)', flexShrink: 0 }}
                                onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                              />
                              <div>
                                <b style={{ display: 'block', fontSize: 13, color: 'var(--erp-text)' }}>{p.nombre_dulce}</b>
                                <small style={{ fontFamily: 'monospace', color: 'var(--erp-text-muted)', fontSize: 11 }}>
                                  {p.codigo_barras} · {p.presentacion}
                                </small>
                              </div>
                            </div>
                          </td>
                          <td>
                            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)' }}>
                              {p.tbl_categorias?.nombre_categoria || 'Catálogo'}
                            </span>
                          </td>
                          <td>
                            <span style={{ fontSize: 12.5, color: marcaTxt === SIN_MARCA ? 'var(--erp-text-muted)' : 'var(--erp-text-2)', fontWeight: 500 }}>
                              {marcaTxt}
                            </span>
                          </td>
                          <td className="erp-tabla__num">
                            <span style={{ fontSize: 12, fontWeight: 600, color: piezas > 0 ? 'var(--erp-uva)' : 'var(--erp-text-muted)' }}>
                              {piezas > 0 ? `${piezas} pzas` : '—'}
                            </span>
                          </td>
                          <td className="erp-tabla__num">
                            <b style={{ fontSize: 13.5, color: 'var(--erp-text)' }}>${Number(p.precio_unitario).toFixed(2)}</b>
                            {vig.activoEnTienda && (
                              <span className="erp-badge erp-badge--marca" style={{ marginLeft: 6, fontSize: 10.5, padding: '1px 7px' }}>
                                -{vig.pctEfectivo}%
                              </span>
                            )}
                          </td>
                          <td>
                            <span className={`erp-badge ${agotado ? 'erp-badge--peligro' : stockBajo ? 'erp-badge--alerta' : 'erp-badge--exito'}`}>
                              <span className="erp-badge__dot" />
                              {agotado
                                ? 'Agotado (0)'
                                : stockNum === 1
                                ? 'Última pieza'
                                : stockBajo
                                ? `Stock bajo (${stockNum})`
                                : `${stockNum} disp.`}
                            </span>
                          </td>
                          <td className="erp-tabla__actions">
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                abrirInspectorProducto(p);
                              }}
                              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                            >
                              <span>Editar</span>
                              <ErpIcon name="chevron-right" size={13} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {renderPaginacionGenerica(
                productosFiltrados.length,
                pagSegura,
                totalPaginas,
                porPagina,
                setPaginaActual,
                setPorPagina
              )}
            </div>
          )}
        </div>
      )}

      {/* ══════════ PESTAÑA 2: BORRADORES (BANDEJA DE PREPARACIÓN) ══════════ */}
      {tab === 'borradores' && (
        <div key="tab-borradores" className="erp-view-switch">
          {/* 4 Tarjetas KPI clicables alineadas a --erp-* (valores en 0 siempre en gris neutro) */}
          <div className="erp-kpi-filter-grid">
            <button
              type="button"
              onClick={() => setFiltroCalidadBorradores('todos')}
              className={`erp-kpi-filter ${filtroCalidadBorradores === 'todos' ? 'activo' : ''}`}
            >
              <span className="erp-kpi-filter__label">Total Borradores</span>
              <b className={`erp-kpi-filter__val ${productosBorradores.length === 0 ? 'erp-kpi-filter__val--neutro' : ''}`}>
                {productosBorradores.length}
              </b>
              <span className="erp-kpi-filter__sub">Aún no visibles en la tienda</span>
            </button>

            <button
              type="button"
              onClick={() => setFiltroCalidadBorradores(filtroCalidadBorradores === 'listos' ? 'todos' : 'listos')}
              className={`erp-kpi-filter ${filtroCalidadBorradores === 'listos' ? 'activo' : ''}`}
            >
              <span className="erp-kpi-filter__label">Listos para Publicar</span>
              <b className={`erp-kpi-filter__val ${resumenBorradores.listos > 0 ? 'erp-kpi-filter__val--verde' : 'erp-kpi-filter__val--neutro'}`}>
                {resumenBorradores.listos}
              </b>
              <span className="erp-kpi-filter__sub">Con foto y existencias</span>
            </button>

            <button
              type="button"
              onClick={() => setFiltroCalidadBorradores(filtroCalidadBorradores === 'sin_foto' ? 'todos' : 'sin_foto')}
              className={`erp-kpi-filter ${filtroCalidadBorradores === 'sin_foto' ? 'activo' : ''}`}
            >
              <span className="erp-kpi-filter__label">Sin Fotografía</span>
              <b className={`erp-kpi-filter__val ${resumenBorradores.sinFoto > 0 ? 'erp-kpi-filter__val--ambar' : 'erp-kpi-filter__val--neutro'}`}>
                {resumenBorradores.sinFoto}
              </b>
              <span className="erp-kpi-filter__sub">Arrastra la foto en su tarjeta</span>
            </button>

            <button
              type="button"
              onClick={() => setFiltroCalidadBorradores(filtroCalidadBorradores === 'sin_stock' ? 'todos' : 'sin_stock')}
              className={`erp-kpi-filter ${filtroCalidadBorradores === 'sin_stock' ? 'activo' : ''}`}
            >
              <span className="erp-kpi-filter__label">Sin Existencias</span>
              <b className={`erp-kpi-filter__val ${resumenBorradores.sinStock > 0 ? 'erp-kpi-filter__val--peligro' : 'erp-kpi-filter__val--neutro'}`}>
                {resumenBorradores.sinStock}
              </b>
              <span className="erp-kpi-filter__sub">Falta registrar entrada en Almacén</span>
            </button>
          </div>

          {/* Barra unificada de herramientas y filtros (idéntica a En Tienda) */}
          <div className="erp-workbar">
            <div className="erp-workbar__top">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {permisos.puedeGestionarComercial ? (
                  <>
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--erp-text-2)' }}>Selección rápida:</span>
                    <button
                      type="button"
                      disabled={borradoresFiltrados.length === 0}
                      onClick={() => seleccionarGrupoBorradores('todos_filtrados')}
                      className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                    >
                      Todos ({borradoresFiltrados.length})
                    </button>
                    <button
                      type="button"
                      disabled={borradoresFiltrados.length === 0}
                      onClick={() => seleccionarGrupoBorradores('con_foto')}
                      className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                    >
                      Con foto
                    </button>
                    <button
                      type="button"
                      disabled={borradoresFiltrados.length === 0}
                      onClick={() => seleccionarGrupoBorradores('listos')}
                      className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                    >
                      Listos para publicar
                    </button>
                    {seleccionBorradores.length > 0 && (
                      <button
                        type="button"
                        onClick={() => seleccionarGrupoBorradores('ninguno')}
                        className="erp-btn erp-btn--ghost erp-btn--sm erp-btn--pill"
                        style={{ color: 'var(--erp-danger-text)' }}
                      >
                        Quitar selección ({seleccionBorradores.length})
                      </button>
                    )}
                  </>
                ) : (
                  <span style={{ fontSize: 12, color: 'var(--erp-text-2)', fontWeight: 500 }}>
                    Modo Marketing: carga y revisa fotografías de los borradores pendientes.
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {permisos.puedeGestionarFotos && (
                  <button
                    type="button"
                    onClick={() => setPanelAbierto(panelAbierto === 'subida_fotos' ? null : 'subida_fotos')}
                    className={`erp-btn erp-btn--sm erp-btn--pill ${panelAbierto === 'subida_fotos' ? 'erp-btn--uva' : 'erp-btn--secundario'}`}
                  >
                    <ErpIcon name="image" size={14} />
                    <span>{panelAbierto === 'subida_fotos' ? 'Cerrar Fotos' : 'Subida Masiva de Fotos'}</span>
                  </button>
                )}

                {permisos.puedeGestionarComercial && (
                  <button
                    type="button"
                    onClick={() => setPanelAbierto(panelAbierto === 'importar_excel' ? null : 'importar_excel')}
                    className={`erp-btn erp-btn--sm erp-btn--pill ${panelAbierto === 'importar_excel' ? 'erp-btn--uva' : 'erp-btn--secundario'}`}
                  >
                    <ErpIcon name="clipboard" size={14} />
                    <span>{panelAbierto === 'importar_excel' ? 'Cerrar Excel' : 'Importar Excel'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="erp-workbar__filters">
              <div className="erp-workbar__search">
                <input
                  className="erp-input"
                  placeholder="Código, nombre o marca..."
                  value={busquedaBorradores}
                  onChange={e => setBusquedaBorradores(e.target.value)}
                />
                <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--erp-text-muted)', pointerEvents: 'none', display: 'inline-flex' }}>
                  <ErpIcon name="search" size={15} />
                </span>
              </div>

              <div className="erp-workbar__select">
                <ErpSelect
                  compact
                  value={filtroCatBorradores}
                  onChange={setFiltroCatBorradores}
                  searchPlaceholder="Buscar categoría..."
                  options={opcionesCatBorradores}
                />
              </div>

              <div className="erp-workbar__select">
                <ErpSelect
                  compact
                  value={filtroTempBorradores}
                  onChange={setFiltroTempBorradores}
                  searchPlaceholder="Buscar temporada..."
                  options={opcionesTemporadaConTodas}
                />
              </div>

              <div className="erp-workbar__select" style={{ width: 215 }}>
                <ErpSelect
                  compact
                  value={filtroCalidadBorradores}
                  onChange={setFiltroCalidadBorradores}
                  options={[
                    { value: 'todos', label: 'Todos los borradores', badge: productosBorradores.length },
                    { value: 'listos', label: 'Listos para publicar', badge: resumenBorradores.listos },
                    { value: 'con_foto', label: 'Con fotografía cargada', badge: resumenBorradores.conFoto },
                    { value: 'sin_foto', label: 'Sin fotografía', badge: resumenBorradores.sinFoto },
                    { value: 'sin_stock', label: 'Sin existencias', badge: resumenBorradores.sinStock }
                  ]}
                />
              </div>
            </div>

            {permisos.puedeGestionarFotos && borradoresFiltrados.length > 0 && (
              <div style={{ padding: '8px 18px', borderTop: '1px solid var(--erp-divider)', display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, color: 'var(--erp-uva)' }}>
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="16" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12.01" y2="8" />
                </svg>
                <span>Arrastra una imagen directo sobre la foto de cualquier borrador para guardarla al instante.</span>
              </div>
            )}
          </div>

          {permisos.puedeGestionarComercial && seleccionBorradores.length > 0 && (
            <div
              className="erp-card erp-view-switch"
              style={{
                padding: '12px 18px',
                marginBottom: 16,
                border: '1px solid var(--erp-border-strong)',
                background: '#FCF9FE',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className="erp-badge erp-badge--uva" style={{ fontSize: 12 }}>
                  {seleccionBorradores.length} {seleccionBorradores.length === 1 ? 'seleccionado' : 'seleccionados'}
                </span>
                <span style={{ fontSize: 12.5, color: 'var(--erp-text-2)' }}>
                  {borradoresSeleccionadosObjs.filter(p => !tieneFotoReal(p)).length > 0
                    ? `Aviso: ${borradoresSeleccionadosObjs.filter(p => !tieneFotoReal(p)).length} aún no tienen fotografía.`
                    : 'Todos los seleccionados tienen fotografía lista.'}
                </span>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <ErpConfirmDelete
                  etiqueta={`Eliminar (${seleccionBorradores.length})`}
                  pregunta={`¿Eliminar ${seleccionBorradores.length} ${seleccionBorradores.length === 1 ? 'borrador' : 'borradores'}?`}
                  textoConfirmar="Sí, eliminar"
                  nota="Se eliminarán los borradores seleccionados sin publicar."
                  cargando={eliminandoBorradores}
                  disabled={publicandoMasivo}
                  onConfirm={eliminarBorradoresSeleccionados}
                />
                <button
                  type="button"
                  disabled={publicandoMasivo || eliminandoBorradores}
                  onClick={() => publicarBorradores(borradoresSeleccionadosObjs)}
                  className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                >
                  <ErpIcon name="check" size={14} />
                  <span>
                    {publicandoMasivo
                      ? 'Publicando...'
                      : `Publicar ${seleccionBorradores.length} en Tienda`}
                  </span>
                </button>
              </div>
            </div>
          )}

          {cargando ? (
            <div className="erp-card" style={{ textAlign: 'center', padding: 48, color: 'var(--erp-text-2)' }}>
              Cargando bandeja de borradores...
            </div>
          ) : productosBorradores.length === 0 ? (
            <div className="erp-card" style={{ textAlign: 'center', padding: 48 }}>
              <b style={{ display: 'block', fontSize: 16, color: 'var(--erp-text)', marginBottom: 6 }}>
                Tu bandeja de borradores está al día
              </b>
              <p style={{ fontSize: 13, color: 'var(--erp-text-2)', marginBottom: 16 }}>
                Todos tus productos activos ya están publicados en la tienda. Cuando importes un Excel o registres un borrador, aparecerá aquí para revisarlo y cargarle fotografía.
              </p>
              <button
                type="button"
                onClick={() => setPanelAbierto('importar_excel')}
                className="erp-btn erp-btn--primario erp-btn--pill"
              >
                <ErpIcon name="clipboard" size={15} />
                <span>Importar productos desde Excel</span>
              </button>
            </div>
          ) : borradoresFiltrados.length === 0 ? (
            <div className="erp-card" style={{ textAlign: 'center', padding: 44, color: 'var(--erp-text-muted)' }}>
              No hay borradores que coincidan con este filtro.
            </div>
          ) : (
            <div key={`borradores-${filtroCalidadBorradores}`} className="erp-view-switch">
              <div className="erp-draft-grid">
                {borradoresPaginados.map(p => {
                  const fotoOk = tieneFotoReal(p);
                  const stockNum = Number(p.stock_web || 0);
                  const estadoStock = obtenerEstadoStock(stockNum);
                  const stockOk = !estadoStock.esAgotado;
                  const piezasNum = Number(p.piezas_por_paquete || 0);
                  const listo = fotoOk && stockOk;
                  const seleccionado = seleccionBorradores.includes(p.id_producto);
                  const subiendoEste = subiendoFotoId === p.id_producto;
                  const dragSobreEste = dragOverBorradorId === p.id_producto;
                  const marcaTxt = normalizarMarca(p.marca);
                  const precioBase = Number(p.precio_unitario || 0);
                  const mayoreo = (precioBase * 0.95).toFixed(2);

                  return (
                    <article
                      key={p.id_producto}
                      className={`erp-draft-card ${seleccionado ? 'seleccionado' : ''}`}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: permisos.puedeGestionarComercial ? 'pointer' : 'default', minWidth: 0 }}>
                          {permisos.puedeGestionarComercial && (
                            <input
                              type="checkbox"
                              checked={seleccionado}
                              onChange={() => toggleSeleccionBorrador(p.id_producto)}
                              style={{ width: 16, height: 16, accentColor: 'var(--erp-uva)', cursor: 'pointer' }}
                            />
                          )}
                          <span className="erp-sku-card__code">{p.codigo_barras}</span>
                        </label>

                        <span className={`erp-badge ${listo ? 'erp-badge--exito' : 'erp-badge--alerta'}`}>
                          <span className="erp-badge__dot" />
                          {listo ? 'Listo para publicar' : 'En preparación'}
                        </span>
                      </div>

                      <div style={{ display: 'flex', gap: 13, alignItems: 'stretch' }}>
                        {permisos.puedeGestionarFotos ? (
                          <label
                            onDragOver={e => {
                              e.preventDefault();
                              setDragOverBorradorId(p.id_producto);
                            }}
                            onDragLeave={() => setDragOverBorradorId(null)}
                            onDrop={e => {
                              e.preventDefault();
                              setDragOverBorradorId(null);
                              const f = e.dataTransfer?.files?.[0];
                              if (f && f.type.startsWith('image/')) subirFotoRapidaBorrador(f, p);
                            }}
                            title="Haz clic o arrastra una fotografía aquí"
                            className={`erp-draft-card__drop ${!fotoOk ? 'vacio' : ''} ${dragSobreEste ? 'arrastrando' : ''}`}
                          >
                            <input
                              type="file"
                              accept="image/*"
                              hidden
                              onChange={e => {
                                const f = e.target.files?.[0];
                                if (f) subirFotoRapidaBorrador(f, p);
                                e.target.value = '';
                              }}
                            />

                            {subiendoEste ? (
                              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--erp-uva)', textAlign: 'center' }}>
                                Subiendo...
                              </span>
                            ) : fotoOk ? (
                              <>
                                <img
                                  src={resolverImagenProducto(p.imagen_url)}
                                  alt={p.nombre_dulce}
                                  onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                                />
                                <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--erp-uva)', marginTop: 2 }}>
                                  Cambiar foto
                                </span>
                              </>
                            ) : (
                              <div style={{ textAlign: 'center', color: 'var(--erp-amber-text)' }}>
                                <ErpIcon name="plus" size={18} />
                                <span style={{ display: 'block', fontSize: 10.5, fontWeight: 700, marginTop: 3, lineHeight: 1.2 }}>
                                  Subir foto
                                </span>
                              </div>
                            )}
                          </label>
                        ) : (
                          <div
                            className={`erp-draft-card__drop ${!fotoOk ? 'vacio' : ''}`}
                            style={{ cursor: 'default' }}
                            title="La carga de fotografías corresponde a Marketing y Publicidad"
                          >
                            {fotoOk ? (
                              <img
                                src={resolverImagenProducto(p.imagen_url)}
                                alt={p.nombre_dulce}
                                onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                              />
                            ) : (
                              <div style={{ textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                                <ErpIcon name="image" size={18} />
                                <span style={{ display: 'block', fontSize: 10, fontWeight: 600, marginTop: 3, lineHeight: 1.2 }}>
                                  Sin foto
                                </span>
                              </div>
                            )}
                          </div>
                        )}

                        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                          <div>
                            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center', marginBottom: 4 }}>
                              <span className="erp-badge erp-badge--uva" style={{ fontSize: 10.5, padding: '2px 8px' }}>
                                {p.tbl_categorias?.nombre_categoria || 'General'}
                              </span>
                              {marcaTxt !== SIN_MARCA && (
                                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--erp-text-2)' }}>
                                  {marcaTxt}
                                </span>
                              )}
                              {renderBadgesTemporadas(p)}
                            </div>

                            <h3
                              style={{
                                fontSize: 14.5,
                                fontWeight: 700,
                                color: 'var(--erp-text)',
                                margin: '0 0 2px',
                                lineHeight: 1.28
                              }}
                            >
                              {p.nombre_dulce}
                            </h3>

                            <p style={{ fontSize: 12, color: 'var(--erp-text-2)', margin: 0 }}>
                              {p.presentacion || 'Pieza'} · {p.es_transaccional ? 'Compra en tienda' : 'Cotización WhatsApp'}
                            </p>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 6, fontVariantNumeric: 'tabular-nums' }}>
                            <b style={{ fontSize: 16, color: 'var(--erp-text)' }}>${precioBase.toFixed(2)}</b>
                            <small style={{ fontSize: 11.5, color: 'var(--erp-success-text)', fontWeight: 600 }}>
                              Mayoreo 5+: ${mayoreo}
                            </small>
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <span className={`erp-badge ${fotoOk ? 'erp-badge--exito' : 'erp-badge--alerta'}`}>
                          {fotoOk ? 'Foto lista' : 'Falta foto'}
                        </span>

                        <span className={`erp-badge ${estadoStock.esAgotado ? 'erp-badge--peligro' : estadoStock.esBajo ? 'erp-badge--alerta' : 'erp-badge--exito'}`}>
                          {estadoStock.esAgotado
                            ? 'Sin existencias'
                            : estadoStock.esBajo
                            ? `Stock bajo (${stockNum})`
                            : `${stockNum} disponibles`}
                        </span>

                        <span className="erp-badge erp-badge--neutro">
                          {piezasNum > 0 ? `${piezasNum} pzas/paq` : 'Sin piezas/paq'}
                        </span>
                      </div>

                      <div style={{ display: 'flex', gap: 8, paddingTop: 10, borderTop: '1px solid var(--erp-divider)' }}>
                        <button
                          type="button"
                          onClick={() => setProdPreviewWeb(p)}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          title="Ver cómo aparecerá en la tienda"
                        >
                          <ErpIcon name="eye" size={14} />
                          <span>Vista previa</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => abrirInspectorProducto(p)}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          style={permisos.puedeGestionarComercial ? undefined : { flex: 1 }}
                        >
                          {permisos.puedeGestionarComercial ? 'Editar' : 'Gestionar fotos'}
                        </button>

                        {permisos.puedeGestionarComercial && (
                          <button
                            type="button"
                            disabled={publicandoMasivo}
                            onClick={() => publicarBorradores([p])}
                            className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                            style={{ flex: 1 }}
                          >
                            <ErpIcon name="check" size={14} />
                            <span>Publicar</span>
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>

              {renderPaginacionGenerica(
                borradoresFiltrados.length,
                pagBorrSegura,
                totalPagBorradores,
                porPaginaBorradores,
                setPaginaBorradores,
                setPorPaginaBorradores
              )}
            </div>
          )}
        </div>
      )}

      {/* ══════════ PESTAÑA 3: PRODUCTOS DADOS DE BAJA ══════════ */}
      {tab === 'bajas' && (() => {
        const hayFiltrosBajas = Boolean(busquedaBajas.trim()) || filtroMotivoBaja !== 'todos';
        const limpiarFiltrosBajas = () => {
          setBusquedaBajas('');
          setFiltroMotivoBaja('todos');
        };

        return (
          <div key="tab-bajas" className="erp-view-switch">
            {/* Barra unificada de búsqueda, filtro por motivo e indicador de historial */}
            <div className="erp-workbar">
              <div className="erp-workbar__filters">
                <div className="erp-workbar__search" style={{ maxWidth: 420 }}>
                  <input
                    className="erp-input"
                    style={{ paddingRight: busquedaBajas ? 34 : 14 }}
                    placeholder="Buscar por código, nombre o marca..."
                    value={busquedaBajas}
                    onChange={e => setBusquedaBajas(e.target.value)}
                    aria-label="Buscar productos dados de baja"
                  />
                  <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--erp-text-muted)', pointerEvents: 'none', display: 'inline-flex' }}>
                    <ErpIcon name="search" size={15} />
                  </span>
                  {busquedaBajas && (
                    <button
                      type="button"
                      className="erp-workbar__search-clear"
                      onClick={() => setBusquedaBajas('')}
                      aria-label="Limpiar búsqueda"
                      title="Limpiar búsqueda"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  )}
                </div>

                <div className="erp-workbar__select" style={{ width: 245 }}>
                  <ErpSelect
                    compact
                    value={filtroMotivoBaja}
                    onChange={setFiltroMotivoBaja}
                    options={[
                      { value: 'todos', label: 'Todos los motivos de baja' },
                      ...MOTIVOS_BAJA.map(m => ({ value: m, label: m }))
                    ]}
                  />
                </div>

                <div className="erp-archived-summary">
                  <span className="erp-archived-summary__count">
                    {productosInactivos.length} {productosInactivos.length === 1 ? 'producto retirado' : 'productos retirados'}
                  </span>
                  <span className="erp-archived-summary__pill">
                    <ErpIcon name="shield" size={12} style={{ color: 'var(--erp-uva)' }} />
                    <span>Historial conservado</span>
                  </span>
                </div>
              </div>

              {hayFiltrosBajas && (
                <div className="erp-workbar__active-strip">
                  <div className="erp-filter-chips">
                    {busquedaBajas.trim() && (
                      <button
                        type="button"
                        className="erp-filter-chip"
                        onClick={() => setBusquedaBajas('')}
                      >
                        <span>Búsqueda: &ldquo;{busquedaBajas.trim()}&rdquo;</span>
                        <span aria-hidden="true">×</span>
                      </button>
                    )}
                    {filtroMotivoBaja !== 'todos' && (
                      <button
                        type="button"
                        className="erp-filter-chip"
                        onClick={() => setFiltroMotivoBaja('todos')}
                      >
                        <span>Motivo: {filtroMotivoBaja}</span>
                        <span aria-hidden="true">×</span>
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={limpiarFiltrosBajas}
                    className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                  >
                    Limpiar filtros
                  </button>
                </div>
              )}
            </div>

            {bajasFiltradas.length === 0 ? (
              <div className="erp-empty-state erp-view-switch">
                <div className="erp-empty-state__icon" aria-hidden="true">
                  <ErpIcon name={productosInactivos.length === 0 ? 'folder' : 'search'} size={22} />
                </div>
                <h3 className="erp-empty-state__title">
                  {productosInactivos.length === 0
                    ? 'No hay productos dados de baja'
                    : 'Sin coincidencias con el filtro actual'}
                </h3>
                <p className="erp-empty-state__desc">
                  {productosInactivos.length === 0
                    ? 'Cuando retires un producto del catálogo aparecerá aquí con su historial y datos intactos para reactivarlo cuando lo necesites.'
                    : 'Prueba con otro término de búsqueda o restablece los filtros activos para ver todos los productos retirados.'}
                </p>
                {hayFiltrosBajas && (
                  <button
                    type="button"
                    onClick={limpiarFiltrosBajas}
                    className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                    style={{ marginTop: 6 }}
                  >
                    Limpiar filtros
                  </button>
                )}
              </div>
            ) : (
              <div key={`bajas-grid-${filtroMotivoBaja}`} className="erp-archived-grid erp-view-switch">
                {bajasFiltradas.map(p => {
                  const marcaTxt = normalizarMarca(p.marca);
                  const marcaVisible = marcaTxt === SIN_MARCA ? 'Sin marca' : marcaTxt;
                  const estaReactivando = reactivandoId === p.id_producto;
                  const fechaBajaTxt = p.fecha_baja ? new Date(p.fecha_baja).toLocaleDateString('es-MX') : '';

                  return (
                    <article key={p.id_producto} className="erp-archived-card">
                      {/* Cabecera: motivo legible + SKU discreto */}
                      <div className="erp-archived-card__head">
                        <span className="erp-badge erp-badge--naranja">
                          {p.motivo_baja || 'Baja temporal'}
                        </span>
                        <span className="erp-archived-card__sku">
                          {p.codigo_barras}
                        </span>
                      </div>

                      {/* Bloque del producto: miniatura contenida + título + metadatos + precio */}
                      <div className="erp-archived-card__body">
                        <div className="erp-archived-card__thumb">
                          <img
                            src={resolverImagenProducto(p.imagen_url)}
                            alt={p.nombre_dulce}
                            onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                          />
                        </div>
                        <div className="erp-archived-card__info">
                          <h3 className="erp-archived-card__title">{p.nombre_dulce}</h3>
                          <p className="erp-archived-card__meta">
                            {marcaVisible}{p.presentacion ? ` · ${p.presentacion}` : ''}
                          </p>
                          <div className="erp-archived-card__price">
                            ${Number(p.precio_unitario || 0).toFixed(2)}
                          </div>
                        </div>
                      </div>

                      {/* Separador limpio de auditoría (sin caja gris anidada) */}
                      <div className="erp-archived-card__audit">
                        <div className="erp-archived-card__audit-meta">
                          <span className="erp-archived-card__audit-by">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                              <circle cx="12" cy="7" r="4" />
                            </svg>
                            <span>
                              Retirado por <strong style={{ color: 'var(--erp-text)', fontWeight: 600 }}>{p.baja_por || 'Administrador'}</strong>
                            </span>
                          </span>
                          {fechaBajaTxt && (
                            <span className="erp-archived-card__audit-date">
                              <svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                                <line x1="16" y1="2" x2="16" y2="6" />
                                <line x1="8" y1="2" x2="8" y2="6" />
                                <line x1="3" y1="10" x2="21" y2="10" />
                              </svg>
                              <span>{fechaBajaTxt}</span>
                            </span>
                          )}
                        </div>
                        {p.comentario_baja ? (
                          <p className="erp-archived-card__note">
                            &ldquo;{p.comentario_baja}&rdquo;
                          </p>
                        ) : (
                          <p className="erp-archived-card__note erp-archived-card__note--empty">
                            Sin observaciones
                          </p>
                        )}
                      </div>

                      {/* Pie fijo abajo para mantener altura uniforme entre tarjetas */}
                      <div className="erp-archived-card__foot">
                        <button
                          type="button"
                          onClick={() => abrirInspectorProducto(p)}
                          disabled={estaReactivando}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          style={{ flex: 1 }}
                        >
                          {permisos.puedeGestionarComercial ? 'Editar detalles' : 'Ver ficha / fotos'}
                        </button>
                        {permisos.puedeGestionarComercial && (
                          <button
                            type="button"
                            onClick={() => reactivarProducto(p, false)}
                            disabled={estaReactivando}
                            className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                            style={{ flex: 1 }}
                          >
                            <ErpIcon name="check" size={14} />
                            <span>{estaReactivando ? 'Reactivando...' : 'Reactivar'}</span>
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* ══════════ PESTAÑA 4: PROMOCIONES Y BANNERS ══════════ */}
      {vistaBannersActiva && (() => {
        const hayFiltrosBanners = Boolean(busquedaBanners.trim()) || filtroEstadoBanners !== 'todos';
        const limpiarFiltrosBanners = () => {
          setBusquedaBanners('');
          setFiltroEstadoBanners('todos');
        };
        const etiquetasEstadoBanners = {
          vigente: 'Vigentes',
          programado: 'Programados',
          vencido: 'Vencidos'
        };

        return (
          <div key="tab-banners" className="erp-view-switch">
            {/* Barra compacta de búsqueda y filtros por vigencia (escala a 20+ banners) */}
            <div className="erp-workbar">
              <div className="erp-workbar__filters" style={{ justifyContent: 'space-between' }}>
                <div className="erp-workbar__search" style={{ maxWidth: 440 }}>
                  <input
                    className="erp-input"
                    style={{ paddingRight: busquedaBanners ? 34 : 14 }}
                    placeholder="Buscar por título, etiqueta, temporada o destino..."
                    value={busquedaBanners}
                    onChange={e => setBusquedaBanners(e.target.value)}
                    aria-label="Buscar promociones y banners"
                  />
                  <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--erp-text-muted)', pointerEvents: 'none', display: 'inline-flex' }}>
                    <ErpIcon name="search" size={15} />
                  </span>
                  {busquedaBanners && (
                    <button
                      type="button"
                      className="erp-workbar__search-clear"
                      onClick={() => setBusquedaBanners('')}
                      aria-label="Limpiar búsqueda de banners"
                      title="Limpiar búsqueda"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  )}
                </div>

                <div className="erp-segmented" style={{ flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums' }}>
                  <button
                    type="button"
                    className={filtroEstadoBanners === 'todos' ? 'activo' : ''}
                    onClick={() => setFiltroEstadoBanners('todos')}
                  >
                    <span>Todos ({conteoBannersEstado.todos})</span>
                  </button>
                  <button
                    type="button"
                    className={filtroEstadoBanners === 'vigente' ? 'activo' : ''}
                    onClick={() => setFiltroEstadoBanners('vigente')}
                  >
                    <span>Vigentes ({conteoBannersEstado.vigente})</span>
                  </button>
                  <button
                    type="button"
                    className={filtroEstadoBanners === 'programado' ? 'activo' : ''}
                    onClick={() => setFiltroEstadoBanners('programado')}
                  >
                    <span>Programados ({conteoBannersEstado.programado})</span>
                  </button>
                  <button
                    type="button"
                    className={filtroEstadoBanners === 'vencido' ? 'activo' : ''}
                    onClick={() => setFiltroEstadoBanners('vencido')}
                  >
                    <span>Vencidos ({conteoBannersEstado.vencido})</span>
                  </button>
                </div>
              </div>

              {hayFiltrosBanners && (
                <div className="erp-workbar__active-strip">
                  <div className="erp-filter-chips">
                    {busquedaBanners.trim() && (
                      <button
                        type="button"
                        className="erp-filter-chip"
                        onClick={() => setBusquedaBanners('')}
                      >
                        <span>Búsqueda: &ldquo;{busquedaBanners.trim()}&rdquo;</span>
                        <span aria-hidden="true">×</span>
                      </button>
                    )}
                    {filtroEstadoBanners !== 'todos' && (
                      <button
                        type="button"
                        className="erp-filter-chip"
                        onClick={() => setFiltroEstadoBanners('todos')}
                      >
                        <span>Estado: {etiquetasEstadoBanners[filtroEstadoBanners]}</span>
                        <span aria-hidden="true">×</span>
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={limpiarFiltrosBanners}
                    className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                  >
                    Limpiar filtros
                  </button>
                </div>
              )}
            </div>

            {bannersFiltrados.length === 0 ? (
              <div className="erp-empty-state erp-view-switch">
                <div className="erp-empty-state__icon" aria-hidden="true">
                  <ErpIcon name={banners.length === 0 ? 'megaphone' : 'search'} size={22} />
                </div>
                <h3 className="erp-empty-state__title">
                  {banners.length === 0
                    ? 'Aún no hay banners promocionales'
                    : 'No hay banners que coincidan con este filtro'}
                </h3>
                <p className="erp-empty-state__desc">
                  {banners.length === 0
                    ? 'Crea el primer banner para destacar promociones, temporadas o categorías en la portada de la tienda.'
                    : 'Prueba con otro texto de búsqueda o cambia el filtro de vigencia para revisar todos los banners.'}
                </p>
                <div style={{ marginTop: 6 }}>
                  {hayFiltrosBanners ? (
                    <button
                      type="button"
                      onClick={limpiarFiltrosBanners}
                      className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                    >
                      Limpiar filtros
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={abrirDrawerNuevoBanner}
                      className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                    >
                      <ErpIcon name="plus" size={14} />
                      <span>Nuevo Banner</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div key={`banners-${filtroEstadoBanners}`} className="erp-banner-list erp-view-switch">
                {bannersFiltrados.map(({ banner: b, idxOriginal }) => {
                  const { tag: tagActual, desc: descActual, destino: destinoActual } = descomponerLeyendaBanner(
                    b.leyenda_exclusividad,
                    b.imagen_banner_url,
                    b.clave_temporada
                  );

                  const urlFondoActiva = previewsBannersEdit[b.id_promocion] || b.imagen_banner_url;
                  const estiloMiniatura = construirEstiloFondoBanner(urlFondoActiva, idxOriginal);
                  const tieneCambioSinGuardar = Boolean(archivosBannersEdit[b.id_promocion]);
                  const vigenciaBan = evaluarVigenciaBanner(b);
                  const nombreDestino = destinosBanner.find(d => d.valor === destinoActual)?.etiqueta || 'Catálogo completo';
                  const rangoVigenciaTxt = formatearRangoVigenciaBanner(b.fecha_inicio, b.fecha_expiracion);

                  return (
                    <article key={b.id_promocion} className="erp-banner-card">
                      <div className="erp-banner-card__summary">
                        <div
                          className="erp-banner-card__thumb"
                          style={estiloMiniatura}
                          onClick={() => abrirPreviewBanner(b.id_promocion)}
                          title="Haz clic para abrir la vista previa en tienda"
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <span className="erp-banner-card__num">#{idxOriginal + 1}</span>
                            {tieneCambioSinGuardar && (
                              <span style={{ fontSize: 10, fontWeight: 800, background: '#FEDD00', color: '#3C1053', padding: '2px 7px', borderRadius: 999 }}>
                                Sin guardar
                              </span>
                            )}
                          </div>
                          <div className="erp-banner-card__thumb-title">{b.titulo}</div>
                        </div>

                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', marginBottom: 7 }}>
                            <span className="erp-badge erp-badge--uva">{tagActual}</span>
                            {b.clave_temporada && (
                              <span className="erp-badge erp-badge--marca">
                                {nombreTemporada(b.clave_temporada)}
                              </span>
                            )}
                            <span className={`erp-badge ${vigenciaBan.clase}`}>
                              <span className="erp-badge__dot" />
                              <span>{vigenciaBan.etiquetaCorta}</span>
                            </span>
                          </div>

                          <h3 className="erp-banner-card__title">{b.titulo}</h3>
                          <p className="erp-banner-card__desc">{descActual}</p>

                          <div className="erp-banner-card__footline">
                            <span className="erp-banner-card__footitem">
                              <ErpIcon name="arrow-right" size={12.5} style={{ color: 'var(--erp-magenta)' }} />
                              <span>
                                Destino: <strong>{nombreDestino}</strong>
                              </span>
                            </span>
                            <span className="erp-banner-card__footitem">
                              <ErpIcon name="clock" size={12.5} style={{ color: 'var(--erp-uva)' }} />
                              <span>
                                Vigencia: <strong>{rangoVigenciaTxt}</strong>
                              </span>
                            </span>
                          </div>
                        </div>

                        <div className="erp-banner-card__actions">
                          <button
                            type="button"
                            onClick={() => abrirPreviewBanner(b.id_promocion)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          >
                            <ErpIcon name="eye" size={14} />
                            <span>Previsualizar</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => abrirDrawerEditarBanner(b.id_promocion)}
                            className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                          >
                            <span>Configurar</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* ══════════ MODAL: VISTA PREVIA EN TIENDA (RÉPLICA FIEL DE TARJETA PÚBLICA) ══════════ */}
      {prodPreviewWeb && typeof document !== 'undefined' && createPortal((() => {
        const p = prodPreviewWeb;
        const vig = evaluarVigenciaDescuento(p);
        const precioBase = Number(p.precio_unitario || 0);
        const precioFinal = vig.activoEnTienda
          ? Number((precioBase * (1 - vig.pctEfectivo / 100)).toFixed(2))
          : precioBase;
        const precioMayoreo = (precioFinal * 0.95).toFixed(2);
        const fotoOk = tieneFotoReal(p);
        const stockNum = Number(p.stock_web || 0);
        const estadoStock = obtenerEstadoStock(stockNum);
        const marcaTxt = normalizarMarca(p.marca);

        let avisoStockTexto = '';
        if (estadoStock.esAgotado) {
          avisoStockTexto = !fotoOk
            ? 'Sin fotografía ni existencias: saldrá como Agotado hasta registrar entrada en Almacén'
            : 'Sin existencias: saldrá como Agotado hasta registrar entrada en Almacén';
        } else if (estadoStock.esBajo) {
          avisoStockTexto = !fotoOk
            ? `Falta foto y stock bajo (${stockNum}): saldrá con aviso de pocas piezas en tienda`
            : `Stock bajo (${stockNum}): se mostrará con aviso de pocas piezas en tienda`;
        } else if (!fotoOk) {
          avisoStockTexto = 'Falta subir fotografía del producto antes de publicar';
        }

        return (
          <div
            className={`erp-modal-overlay ${cerrandoPreview ? 'saliendo' : ''}`}
            onClick={cerrarModalPreview}
            role="dialog"
            aria-modal="true"
            aria-label="Vista previa en tienda"
          >
            <div
              className={`erp-modal erp-modal--sm erp-modal--accent ${cerrandoPreview ? 'saliendo' : ''}`}
              onClick={e => e.stopPropagation()}
            >
              <div className="erp-modal__head" style={{ background: '#FCFBFE' }}>
                <div className="erp-modal__title">
                  <div>
                    <span className="erp-badge erp-badge--uva">Vista previa en tienda</span>
                    <div style={{ fontSize: 15.5, fontWeight: 700, color: 'var(--erp-text)', marginTop: 4 }}>
                      Así se verá en la tienda
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={cerrarModalPreview}
                  className="erp-modal__close"
                  aria-label="Cerrar vista previa"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>

              <div className="erp-modal__body" style={{ paddingTop: 20, paddingBottom: 18 }}>
                {/* Tarjeta estática fiel a la tienda pública */}
                <div className="erp-store-preview-card" aria-hidden="true">
                  <div className="erp-store-preview-card__stage">
                    {vig.activoEnTienda && (
                      <span className="erp-store-preview-card__rebaja">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="12" y1="5" x2="12" y2="19" />
                          <polyline points="19 12 12 19 5 12" />
                        </svg>
                        <span>Rebaja</span>
                      </span>
                    )}

                    <span className="erp-store-preview-card__fav">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                      </svg>
                    </span>

                    <img
                      src={resolverImagenProducto(p.imagen_url)}
                      alt={p.nombre_dulce}
                      onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                    />

                    {(estadoStock.esAgotado || estadoStock.esBajo) && (
                      <span
                        className={`erp-store-preview-card__stock ${
                          estadoStock.esAgotado
                            ? 'erp-store-preview-card__stock--agotado'
                            : 'erp-store-preview-card__stock--bajo'
                        }`}
                      >
                        <span className="erp-store-preview-card__stock-dot" />
                        <span>{estadoStock.etiquetaCorta}</span>
                      </span>
                    )}
                  </div>

                  <div className="erp-store-preview-card__body">
                    <div className="erp-store-preview-card__meta">
                      <span className="erp-store-preview-card__meta-dot" />
                      <span>
                        {p.tbl_categorias?.nombre_categoria || 'Catálogo'}
                        {marcaTxt !== SIN_MARCA ? ` · ${marcaTxt}` : ''}
                      </span>
                    </div>

                    <h4 className="erp-store-preview-card__title">{p.nombre_dulce}</h4>

                    {vig.activoEnTienda && (
                      <span className="erp-store-preview-card__price-old">
                        ${precioBase.toFixed(2)}
                      </span>
                    )}

                    <div className="erp-store-preview-card__price-row">
                      <span className="erp-store-preview-card__price">${precioFinal.toFixed(2)}</span>
                      {vig.activoEnTienda && (
                        <span className="erp-store-preview-card__off">{vig.pctEfectivo}% OFF</span>
                      )}
                    </div>

                    <p className="erp-store-preview-card__pres">{p.presentacion || 'Pieza'}</p>

                    <p className="erp-store-preview-card__mayoreo">
                      Llevando 5+: ${precioMayoreo} c/u
                    </p>

                    <div
                      className={`erp-store-preview-card__cta ${
                        estadoStock.esAgotado
                          ? 'erp-store-preview-card__cta--agotado'
                          : 'erp-store-preview-card__cta--activo'
                      }`}
                    >
                      {estadoStock.esAgotado
                        ? 'Agotado'
                        : p.es_transaccional
                        ? 'Agregar'
                        : 'Cotizar por WhatsApp'}
                    </div>
                  </div>
                </div>

                {/* Aviso de existencias / foto en píldora ámbar limpia */}
                {avisoStockTexto && (
                  <div className="erp-preview-alert-pill" role="status">
                    <ErpIcon name="alert" size={14} style={{ flexShrink: 0 }} />
                    <span>{avisoStockTexto}</span>
                  </div>
                )}
              </div>

              <div className="erp-modal__foot">
                <button
                  type="button"
                  onClick={() => {
                    const copia = p;
                    setProdPreviewWeb(null);
                    setCerrandoPreview(false);
                    abrirInspectorProducto(copia);
                  }}
                  className="erp-btn erp-btn--secundario erp-btn--pill"
                >
                  {permisos.puedeGestionarComercial ? 'Editar datos' : 'Gestionar fotos'}
                </button>
                {permisos.puedeGestionarComercial && (
                  <button
                    type="button"
                    disabled={publicandoMasivo}
                    onClick={() => publicarBorradores([p])}
                    className="erp-btn erp-btn--primario erp-btn--pill"
                  >
                    <ErpIcon name="check" size={14} />
                    <span>{publicandoMasivo ? 'Publicando...' : 'Publicar en Tienda'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })(), document.body)}

      {/* ══════════ DRAWER LATERAL: REGISTRAR NUEVO PRODUCTO (PORTAL SOBRE DOCUMENT.BODY) ══════════ */}
      {permisos.puedeGestionarComercial && altaAbierta && typeof document !== 'undefined' && createPortal(
        <div
          className={`erp-drawer-backdrop ${cerrandoAlta ? 'cerrando' : ''}`}
          onClick={cerrarDrawerAlta}
          role="dialog"
          aria-modal="true"
          aria-labelledby="erp-drawer-alta-titulo"
        >
          <form
            onSubmit={crearProducto}
            onClick={e => e.stopPropagation()}
            className={`erp-drawer erp-drawer--wide ${cerrandoAlta ? 'cerrando' : ''}`}
          >
            <header className="erp-drawer__head">
              <div style={{ minWidth: 0 }}>
                <span className="erp-badge erp-badge--uva">Nuevo Producto</span>
                <h2
                  id="erp-drawer-alta-titulo"
                  style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '5px 0 2px', lineHeight: 1.25 }}
                >
                  Registrar Producto en el Catálogo
                </h2>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--erp-text-muted)' }}>
                  Responsable: {usuarioActual.nombre}
                </p>
              </div>
              <button
                type="button"
                disabled={guardandoNuevoProd}
                onClick={cerrarDrawerAlta}
                className="erp-modal__close"
                aria-label="Cerrar registro de producto"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </header>

            <div className="erp-drawer__body">
              {/* SECCIÓN 01 — IDENTIDAD DEL PRODUCTO */}
              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">01</span>
                  <h3 className="erp-form-section__title">Identidad del Producto</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>

                <div className="erp-form-row-2-1">
                  <div>
                    <label className="erp-label">Nombre del Dulce *</label>
                    <input
                      required
                      disabled={guardandoNuevoProd}
                      className="erp-input"
                      placeholder="Ej. Mazapán Gigante De la Rosa"
                      value={nuevoProd.nombre_dulce}
                      onChange={e => setNuevoProd({ ...nuevoProd, nombre_dulce: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Código / SKU *</label>
                    <input
                      required
                      disabled={guardandoNuevoProd}
                      className="erp-input"
                      placeholder="Código o SKU"
                      value={nuevoProd.codigo_barras}
                      onChange={e => setNuevoProd({ ...nuevoProd, codigo_barras: e.target.value })}
                    />
                  </div>
                </div>

                <div className="erp-form-row-3">
                  <div>
                    <label className="erp-label">Categoría *</label>
                    <ErpSelect
                      disabled={guardandoNuevoProd}
                      value={String(nuevoProd.id_categoria)}
                      onChange={val => setNuevoProd({ ...nuevoProd, id_categoria: Number(val) })}
                      searchPlaceholder="Buscar categoría..."
                      options={opcionesCatSimples}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Marca</label>
                    <ErpSelect
                      disabled={guardandoNuevoProd}
                      value={nuevoProd.marca}
                      onChange={val => setNuevoProd({ ...nuevoProd, marca: val })}
                      searchPlaceholder="Buscar marca..."
                      options={opcionesMarcaProducto}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Presentación *</label>
                    <input
                      required
                      disabled={guardandoNuevoProd}
                      className="erp-input"
                      placeholder="Bolsa 1 kg, caja 30 pzas..."
                      value={nuevoProd.presentacion}
                      onChange={e => setNuevoProd({ ...nuevoProd, presentacion: e.target.value })}
                    />
                  </div>
                </div>

                <div>
                  <label className="erp-label">Descripción para la Tienda</label>
                  <textarea
                    rows={2}
                    disabled={guardandoNuevoProd}
                    className="erp-input"
                    style={{ resize: 'vertical', fontFamily: 'inherit', minHeight: 66 }}
                    placeholder="Reseña breve del dulce, sabores o usos recomendados..."
                    value={nuevoProd.descripcion}
                    onChange={e => setNuevoProd({ ...nuevoProd, descripcion: e.target.value })}
                  />
                </div>
              </section>

              {/* SECCIÓN 02 — PRECIOS E INVENTARIO INICIAL */}
              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">02</span>
                  <h3 className="erp-form-section__title">Precios e Inventario Inicial</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>

                <div className="erp-price-strip">
                  <div className="erp-form-row-3">
                    <div>
                      <label className="erp-label">Precio Base ($ MXN) *</label>
                      <input
                        required
                        disabled={guardandoNuevoProd}
                        type="number"
                        step="0.01"
                        min="0"
                        className="erp-input"
                        style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
                        placeholder="0.00"
                        value={nuevoProd.precio_unitario}
                        onChange={e => setNuevoProd({ ...nuevoProd, precio_unitario: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="erp-label">Mayoreo 5+ (−5%)</label>
                      <input
                        disabled
                        className="erp-input"
                        style={{
                          background: precioBaseNuevoNum > 0 ? 'var(--erp-success-bg)' : 'var(--erp-surface)',
                          color: precioBaseNuevoNum > 0 ? 'var(--erp-success-text)' : 'var(--erp-text-muted)',
                          borderColor: precioBaseNuevoNum > 0 ? 'var(--erp-success-border)' : 'var(--erp-border)',
                          fontWeight: 700,
                          fontVariantNumeric: 'tabular-nums'
                        }}
                        value={mayoreoNuevoPreview}
                      />
                    </div>
                    <div>
                      <label className="erp-label">% Descuento Inicial</label>
                      <input
                        disabled={guardandoNuevoProd}
                        type="number"
                        min="0"
                        max="90"
                        className="erp-input"
                        style={{ fontVariantNumeric: 'tabular-nums' }}
                        value={nuevoProd.porcentaje_descuento}
                        onChange={e => setNuevoProd({ ...nuevoProd, porcentaje_descuento: e.target.value })}
                      />
                    </div>
                  </div>
                </div>

                <div className="erp-form-row-2">
                  <div>
                    <label className="erp-label">Existencia Inicial</label>
                    <input
                      disabled={guardandoNuevoProd}
                      type="number"
                      min="0"
                      className="erp-input"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      value={nuevoProd.stock_web}
                      onChange={e => setNuevoProd({ ...nuevoProd, stock_web: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Piezas por paquete (Aguinaldos)</label>
                    <input
                      disabled={guardandoNuevoProd}
                      type="number"
                      min="0"
                      className="erp-input"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      placeholder="0 si no aplica"
                      value={nuevoProd.piezas_por_paquete}
                      onChange={e => setNuevoProd({ ...nuevoProd, piezas_por_paquete: e.target.value })}
                    />
                  </div>
                </div>
              </section>

              {/* SECCIÓN 03 — PUBLICACIÓN Y TEMPORADAS */}
              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">03</span>
                  <h3 className="erp-form-section__title">Publicación y Temporadas</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>

                <div className="erp-form-row-2">
                  <div>
                    <label className="erp-label">Destino al guardar</label>
                    <ErpSelect
                      disabled={guardandoNuevoProd}
                      value={nuevoProd.publicado_web !== false ? 'web' : 'borrador'}
                      onChange={val => setNuevoProd({ ...nuevoProd, publicado_web: val === 'web' })}
                      options={[
                        { value: 'borrador', label: 'Guardar en Borradores (Solo SIGE)' },
                        { value: 'web', label: 'Publicar directo en Tienda en Línea' }
                      ]}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Destacado en Tienda</label>
                    <ErpSelect
                      disabled={guardandoNuevoProd}
                      value={nuevoProd.etiqueta_web}
                      onChange={val => setNuevoProd({ ...nuevoProd, etiqueta_web: val })}
                      options={OPCIONES_ETIQUETA_WEB}
                    />
                  </div>
                </div>

                {seriesTemporadas.length > 0 && (
                  <div>
                    <label className="erp-label" style={{ marginBottom: 7 }}>
                      Temporadas o eventos aplicables (opcional)
                    </label>
                    <div className="erp-preset-chips">
                      {seriesTemporadas.map(s => {
                        const activa = normalizarTemporadasArray(nuevoProd.temporadas).includes(s.clave);
                        return (
                          <button
                            key={s.clave}
                            type="button"
                            disabled={guardandoNuevoProd}
                            onClick={() => {
                              const actual = normalizarTemporadasArray(nuevoProd.temporadas);
                              const sig = activa ? actual.filter(x => x !== s.clave) : [...actual, s.clave];
                              setNuevoProd({ ...nuevoProd, temporadas: sig });
                            }}
                            className={`erp-preset-chip ${activa ? 'activo' : ''}`}
                          >
                            {activa ? '✓ ' : '+ '}{s.nombre}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>

              {/* SECCIÓN 04 — GALERÍA DEL PRODUCTO */}
              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">04</span>
                  <h3 className="erp-form-section__title">Galería del Producto</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>
                <ErpImageGalleryUpload
                  imagenes={galeriaNuevoProd}
                  subiendo={subiendoGaleria}
                  soloLectura={!permisos.puedeGestionarFotos}
                  titulo="Fotografías del Producto (Frente, Lado, Atrás...)"
                  onAgregarArchivos={archivos => agregarFotosAGaleria(archivos, false)}
                  onChange={nuevaLista => actualizarGaleria(nuevaLista, false)}
                  onEliminarImagen={(img, idx) => eliminarFotoDeGaleria(img, idx, false)}
                />
              </section>
            </div>

            <footer className="erp-drawer__foot">
              <button
                type="button"
                disabled={guardandoNuevoProd}
                onClick={cerrarDrawerAlta}
                className="erp-btn erp-btn--secundario erp-btn--pill"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={guardandoNuevoProd || subiendoGaleria}
                className="erp-btn erp-btn--primario erp-btn--pill"
              >
                <ErpIcon name="check" size={15} />
                <span>
                  {guardandoNuevoProd
                    ? 'Guardando...'
                    : nuevoProd.publicado_web !== false
                    ? 'Registrar y Publicar'
                    : 'Guardar en Borradores'}
                </span>
              </button>
            </footer>
          </form>
        </div>,
        document.body
      )}

      {/* ══════════ PANEL INSPECTOR LATERAL DE PRODUCTO (PORTAL SOBRE DOCUMENT.BODY) ══════════ */}
      {prodSeleccionado && typeof document !== 'undefined' && createPortal(
        <div
          className={`erp-drawer-backdrop ${cerrandoInspector ? 'cerrando' : ''}`}
          onClick={cerrarInspector}
          role="dialog"
          aria-modal="true"
          aria-label={`Editar producto ${prodSeleccionado.nombre_dulce}`}
        >
          <aside
            className={`erp-drawer erp-drawer--wide ${cerrandoInspector ? 'cerrando' : ''}`}
            onClick={e => e.stopPropagation()}
          >
            <header className="erp-drawer__head">
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="erp-badge erp-badge--uva">Detalle del Producto</span>
                  {prodSeleccionado.codigo_barras && (
                    <span className="erp-sku-card__code">SKU: {prodSeleccionado.codigo_barras}</span>
                  )}
                  {prodSeleccionado.publicado_web === false && prodSeleccionado.activo !== false && (
                    <span className="erp-badge erp-badge--alerta">Borrador (Solo SIGE)</span>
                  )}
                  {prodSeleccionado.activo === false && (
                    <span className="erp-badge erp-badge--peligro">Dado de Baja</span>
                  )}
                </div>
                <h2 style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '5px 0 0', lineHeight: 1.25 }}>
                  {prodSeleccionado.nombre_dulce}
                </h2>
              </div>
              <button
                type="button"
                onClick={cerrarInspector}
                className="erp-modal__close"
                aria-label="Cerrar detalle del producto"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </header>

            <div className="erp-drawer__body">
              {esBolsaCelofanSistema && (
                <div style={{ background: 'var(--erp-amber-bg)', border: '1px solid var(--erp-amber-border)', borderRadius: 10, padding: '10px 12px', fontSize: 12, color: 'var(--erp-amber-text)', lineHeight: 1.45 }}>
                  <b>Artículo vinculado al calculador de Aguinaldos (<code>fie-06</code>):</b> La tienda suma este producto automáticamente para las bolsitas vacías. Mantén sus piezas por paquete mayores a 0 y el producto publicado para no afectar el cálculo.
                </div>
              )}

              {prodSeleccionado.activo === false && (
                <div style={{ background: 'var(--erp-danger-bg)', border: '1px solid var(--erp-danger-border)', borderRadius: 12, padding: '12px 14px', display: 'grid', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <b style={{ fontSize: 12.5, color: 'var(--erp-danger-text)' }}>
                      Motivo de baja: {prodSeleccionado.motivo_baja || 'Retirado del catálogo'}
                    </b>
                    <span style={{ fontSize: 11, color: 'var(--erp-danger-text)', fontWeight: 600 }}>
                      Por: {prodSeleccionado.baja_por || 'Administrador'}
                    </span>
                  </div>
                  {prodSeleccionado.comentario_baja && (
                    <p style={{ fontSize: 12, margin: 0, color: 'var(--erp-text)' }}>
                      Nota: “{prodSeleccionado.comentario_baja}”
                    </p>
                  )}
                </div>
              )}

              {!permisos.puedeGestionarComercial && (
                <div className="erp-rbac-notice" role="status">
                  <ErpIcon name="shield" size={15} />
                  <span>
                    <b>Solo lectura en datos comerciales:</b> precios, descuentos y configuración de SKU corresponden a Dirección o Ejecutivo Comercial CRM. Puedes editar libremente la <b>Galería del Producto</b> abajo.
                  </span>
                </div>
              )}

              <fieldset
                className={`erp-fieldset-reset ${!permisos.puedeGestionarComercial ? 'erp-fieldset-readonly' : ''}`}
                disabled={!permisos.puedeGestionarComercial}
              >
                {/* SECCIÓN 01 — IDENTIDAD DEL PRODUCTO */}
                <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">01</span>
                  <h3 className="erp-form-section__title">Identidad del Producto</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>

                <div className="erp-form-row-2-1">
                  <div>
                    <label className="erp-label">Nombre Comercial del Dulce</label>
                    <input
                      className="erp-input"
                      style={{ fontWeight: 600 }}
                      value={prodSeleccionado.nombre_dulce}
                      onChange={e => setProdSeleccionado({ ...prodSeleccionado, nombre_dulce: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Código / SKU</label>
                    <input
                      className="erp-input"
                      value={prodSeleccionado.codigo_barras || ''}
                      onChange={e => setProdSeleccionado({ ...prodSeleccionado, codigo_barras: e.target.value })}
                    />
                  </div>
                </div>

                <div className="erp-form-row-3">
                  <div>
                    <label className="erp-label">Categoría</label>
                    <ErpSelect
                      value={String(prodSeleccionado.id_categoria)}
                      onChange={val => setProdSeleccionado({ ...prodSeleccionado, id_categoria: Number(val) })}
                      searchPlaceholder="Buscar categoría..."
                      options={opcionesCatSimples}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Marca Comercial</label>
                    <ErpSelect
                      value={normalizarMarca(prodSeleccionado.marca)}
                      onChange={val => setProdSeleccionado({ ...prodSeleccionado, marca: val })}
                      searchPlaceholder="Buscar marca..."
                      options={opcionesMarcaProducto}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Presentación</label>
                    <input
                      className="erp-input"
                      value={prodSeleccionado.presentacion || ''}
                      onChange={e => setProdSeleccionado({ ...prodSeleccionado, presentacion: e.target.value })}
                    />
                  </div>
                </div>

                <div>
                  <label className="erp-label">Descripción para la Tienda</label>
                  <textarea
                    rows={2}
                    className="erp-input"
                    style={{ resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.45, minHeight: 66 }}
                    placeholder="Describe el producto para los clientes de la tienda en línea..."
                    value={prodSeleccionado.descripcion || ''}
                    onChange={e => setProdSeleccionado({ ...prodSeleccionado, descripcion: e.target.value })}
                  />
                </div>
              </section>

              {/* SECCIÓN 02 — PRECIOS E INVENTARIO */}
              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">02</span>
                  <h3 className="erp-form-section__title">Precios e Inventario</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                  {Number(prodSeleccionado.porcentaje_descuento) > 0 && (
                    <span className="erp-badge erp-badge--marca" style={{ fontSize: 10.5 }}>
                      Final: ${(Number(prodSeleccionado.precio_unitario || 0) * (1 - Number(prodSeleccionado.porcentaje_descuento) / 100)).toFixed(2)}
                    </span>
                  )}
                </div>

                <div className="erp-price-strip">
                  <div className="erp-form-row-3">
                    <div>
                      <label className="erp-label">Precio Base ($)</label>
                      <input
                        type="number"
                        step="0.50"
                        className="erp-input"
                        style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
                        value={prodSeleccionado.precio_unitario}
                        onChange={e => setProdSeleccionado({ ...prodSeleccionado, precio_unitario: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="erp-label">Mayoreo 5+ (−5%)</label>
                      <input
                        disabled
                        className="erp-input"
                        style={{
                          background: 'var(--erp-success-bg)',
                          color: 'var(--erp-success-text)',
                          borderColor: 'var(--erp-success-border)',
                          fontWeight: 700,
                          fontVariantNumeric: 'tabular-nums'
                        }}
                        value={`$${(Number(prodSeleccionado.precio_unitario || 0) * 0.95).toFixed(2)}`}
                      />
                    </div>
                    <div>
                      <label className="erp-label">% Descuento</label>
                      <input
                        type="number"
                        min="0"
                        max="90"
                        className="erp-input"
                        style={{ fontVariantNumeric: 'tabular-nums' }}
                        value={prodSeleccionado.porcentaje_descuento || 0}
                        onChange={e => setProdSeleccionado({ ...prodSeleccionado, porcentaje_descuento: e.target.value })}
                      />
                    </div>
                  </div>

                  {Number(prodSeleccionado.porcentaje_descuento) > 0 && (
                    <div style={{ paddingTop: 10, borderTop: '1px dashed var(--erp-border-strong)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <small style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--erp-uva)' }}>
                          Vigencia del descuento (expira automáticamente a las 23:59 hrs):
                        </small>
                        {(prodSeleccionado._fechaInicioInput || prodSeleccionado._fechaFinInput) && (
                          <button
                            type="button"
                            onClick={() => setProdSeleccionado({ ...prodSeleccionado, _fechaInicioInput: '', _fechaFinInput: '' })}
                            className="erp-btn erp-btn--ghost erp-btn--sm erp-btn--pill"
                            style={{ height: 24, fontSize: 11, color: 'var(--erp-uva)' }}
                          >
                            Dejar permanente
                          </button>
                        )}
                      </div>
                      <div className="erp-form-row-2">
                        <div>
                          <label className="erp-label">Inicia (00:00 hrs)</label>
                          <ErpDatePicker
                            value={prodSeleccionado._fechaInicioInput || ''}
                            onChange={val => setProdSeleccionado({ ...prodSeleccionado, _fechaInicioInput: val })}
                          />
                        </div>
                        <div>
                          <label className="erp-label">Termina (23:59 hrs)</label>
                          <ErpDatePicker
                            value={prodSeleccionado._fechaFinInput || ''}
                            min={prodSeleccionado._fechaInicioInput || ''}
                            onChange={val => setProdSeleccionado({ ...prodSeleccionado, _fechaFinInput: val })}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="erp-form-row-3">
                  <div>
                    <label className="erp-label">Existencia Disponible</label>
                    <input
                      type="number"
                      className="erp-input"
                      style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
                      value={prodSeleccionado.stock_web}
                      onChange={e => setProdSeleccionado({ ...prodSeleccionado, stock_web: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Tope Máximo por Pedido</label>
                    <input
                      type="number"
                      className="erp-input"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      value={prodSeleccionado.tope_maximo_compra}
                      onChange={e => setProdSeleccionado({ ...prodSeleccionado, tope_maximo_compra: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Piezas por paquete (Aguinaldos)</label>
                    <input
                      type="number"
                      min="0"
                      className="erp-input"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      value={prodSeleccionado.piezas_por_paquete ?? 0}
                      onChange={e => setProdSeleccionado({ ...prodSeleccionado, piezas_por_paquete: e.target.value })}
                    />
                  </div>
                </div>

                <div style={{ fontSize: 11.5, color: costoPorPiezaInspector ? 'var(--erp-success-text)' : 'var(--erp-text-muted)', fontWeight: costoPorPiezaInspector ? 600 : 500 }}>
                  {costoPorPiezaInspector
                    ? `Apto para armador de Aguinaldos · Costo aprox. por pieza: $${costoPorPiezaInspector} MXN`
                    : 'Con 0 piezas no aparecerá en el armador de Aguinaldos (solo catálogo y Piñata).'}
                </div>
              </section>

              {/* SECCIÓN 03 — PUBLICACIÓN Y TEMPORADAS */}
              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">03</span>
                  <h3 className="erp-form-section__title">Publicación y Temporadas</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>

                <div className="erp-form-row-2">
                  <div>
                    <label className="erp-label">Visibilidad en Tienda</label>
                    <ErpSelect
                      value={prodSeleccionado.publicado_web !== false ? 'web' : 'borrador'}
                      onChange={val => setProdSeleccionado({ ...prodSeleccionado, publicado_web: val === 'web' })}
                      options={[
                        { value: 'web', label: 'Publicado — Visible en Tienda en Línea' },
                        { value: 'borrador', label: 'Borrador — Oculto en bandeja SIGE' }
                      ]}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Modalidad de Compra</label>
                    <ErpSelect
                      value={prodSeleccionado.es_transaccional ? 'carrito' : 'cotizar'}
                      onChange={val => setProdSeleccionado({ ...prodSeleccionado, es_transaccional: val === 'carrito' })}
                      options={[
                        { value: 'carrito', label: 'Compra directa en tienda' },
                        { value: 'cotizar', label: 'Bulto / Mayoreo — Cotización WhatsApp' }
                      ]}
                    />
                  </div>
                </div>

                <div className="erp-form-row-2" style={{ alignItems: 'end' }}>
                  <div>
                    <label className="erp-label">Destacado en Tienda</label>
                    <ErpSelect
                      value={prodSeleccionado.etiqueta_web || 'normal'}
                      onChange={val => setProdSeleccionado({ ...prodSeleccionado, etiqueta_web: val })}
                      options={OPCIONES_ETIQUETA_WEB}
                    />
                  </div>
                  {seriesTemporadas.length > 0 && (
                    <div>
                      <label className="erp-label" style={{ marginBottom: 7 }}>
                        Temporadas o eventos (opcional)
                      </label>
                      <div className="erp-preset-chips">
                        {seriesTemporadas.map(s => {
                          const tempsActuales = normalizarTemporadasArray(prodSeleccionado.temporadas);
                          const activa = tempsActuales.includes(s.clave);
                          return (
                            <button
                              key={s.clave}
                              type="button"
                              onClick={() => {
                                const sig = activa
                                  ? tempsActuales.filter(x => x !== s.clave)
                                  : [...tempsActuales, s.clave];
                                setProdSeleccionado({ ...prodSeleccionado, temporadas: sig });
                              }}
                              className={`erp-preset-chip ${activa ? 'activo' : ''}`}
                            >
                              {activa ? '✓ ' : '+ '}{s.nombre}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </section>
              </fieldset>

              {/* SECCIÓN 04 — GALERÍA DEL PRODUCTO */}
              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">04</span>
                  <h3 className="erp-form-section__title">Galería del Producto</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>
                <ErpImageGalleryUpload
                  imagenes={galeriaInspector}
                  subiendo={subiendoGaleria}
                  soloLectura={!permisos.puedeGestionarFotos}
                  titulo="Fotografías en Tienda en Línea (Frente, Lado, Atrás...)"
                  onAgregarArchivos={archivos => agregarFotosAGaleria(archivos, true)}
                  onChange={nuevaLista => actualizarGaleria(nuevaLista, true)}
                  onEliminarImagen={(img, idx) => eliminarFotoDeGaleria(img, idx, true)}
                />
              </section>

              {/* Panel desplegable de confirmación de baja (activado desde el botón discreto del pie) */}
              {permisos.puedeGestionarComercial && prodSeleccionado.activo !== false && mostrarConfirmarBaja && (
                <div id="erp-baja-confirm-panel" className="erp-baja-confirm-box erp-view-switch">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <b style={{ fontSize: 13, color: 'var(--erp-danger-text)' }}>Confirmar baja del catálogo activo</b>
                    <button
                      type="button"
                      onClick={() => setMostrarConfirmarBaja(false)}
                      className="erp-btn erp-btn--ghost erp-btn--sm erp-btn--pill"
                      style={{ height: 24, fontSize: 11.5 }}
                    >
                      Cancelar
                    </button>
                  </div>

                  {esBolsaCelofanSistema && (
                    <p style={{ margin: 0, fontSize: 12, color: 'var(--erp-danger-text)', fontWeight: 600 }}>
                      Atención: dar de baja <code>fie-06</code> quitará las bolsitas automáticas del modo Aguinaldos.
                    </p>
                  )}

                  <div className="erp-form-row-2">
                    <div>
                      <label className="erp-label">Motivo de la baja *</label>
                      <ErpSelect
                        value={datosBaja.motivo}
                        onChange={val => setDatosBaja({ ...datosBaja, motivo: val })}
                        options={MOTIVOS_BAJA.map(m => ({ value: m, label: m }))}
                      />
                    </div>
                    <div>
                      <label className="erp-label">Nota adicional (Opcional)</label>
                      <input
                        className="erp-input"
                        placeholder="Cuándo reactivar o nota para el equipo..."
                        value={datosBaja.comentario}
                        onChange={e => setDatosBaja({ ...datosBaja, comentario: e.target.value })}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <small style={{ fontSize: 11.5, color: 'var(--erp-text-2)' }}>
                      Responsable: <b>{usuarioActual.nombre}</b> · Conserva su historial completo.
                    </small>
                    <button
                      type="button"
                      disabled={guardandoDetalle}
                      onClick={() => confirmarBajaProducto(prodSeleccionado)}
                      className="erp-btn erp-btn--sm erp-btn--pill"
                      style={{ background: '#B91C1C', color: '#FFFFFF', border: 'none' }}
                    >
                      <ErpIcon name="check" size={14} />
                      <span>Confirmar Baja</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Nota tipográfica discreta de última auditoría */}
              <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4 }}>
                <span>Última edición por <b style={{ color: 'var(--erp-text-2)' }}>{prodSeleccionado.ultima_modificacion_por || usuarioActual.nombre}</b></span>
                {prodSeleccionado.fecha_ultima_modificacion && (
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>{new Date(prodSeleccionado.fecha_ultima_modificacion).toLocaleDateString('es-MX')}</span>
                )}
              </div>
            </div>

            <footer className="erp-drawer__foot erp-drawer__foot--split">
              <div>
                {permisos.puedeGestionarComercial && (
                  prodSeleccionado.activo !== false ? (
                    <button
                      type="button"
                      onClick={() => {
                        const siguiente = !mostrarConfirmarBaja;
                        setMostrarConfirmarBaja(siguiente);
                        if (siguiente) {
                          requestAnimationFrame(() => {
                            document.getElementById('erp-baja-confirm-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                          });
                        }
                      }}
                      className="erp-btn erp-btn--peligro erp-btn--sm erp-btn--pill"
                    >
                      <ErpIcon name="trash" size={14} />
                      <span>{mostrarConfirmarBaja ? 'Ocultar baja' : 'Dar de baja'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={guardandoDetalle || reactivandoId === prodSeleccionado?.id_producto}
                      onClick={() => reactivarProducto(prodSeleccionado, true)}
                      className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                      style={{ color: 'var(--erp-success-text)', borderColor: 'var(--erp-success-border)' }}
                    >
                      <ErpIcon name="check" size={14} />
                      <span>{reactivandoId === prodSeleccionado?.id_producto ? 'Reactivando...' : 'Reactivar'}</span>
                    </button>
                  )
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  onClick={cerrarInspector}
                  className="erp-btn erp-btn--secundario erp-btn--pill"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={guardandoDetalle || subiendoGaleria}
                  onClick={() => guardarCambiosProducto(prodSeleccionado)}
                  className="erp-btn erp-btn--primario erp-btn--pill"
                >
                  <ErpIcon name="check" size={15} />
                  <span>
                    {guardandoDetalle
                      ? 'Guardando...'
                      : permisos.puedeGestionarComercial
                        ? 'Guardar Cambios'
                        : 'Guardar Fotografías'}
                  </span>
                </button>
              </div>
            </footer>
          </aside>
        </div>,
        document.body
      )}

      {/* ══════════ MODAL: VISTA PREVIA EN TIENDA DE BANNER (PORTAL) ══════════ */}
      {bannerPreviewId !== null && typeof document !== 'undefined' && createPortal((() => {
        const idx = banners.findIndex(item => item.id_promocion === bannerPreviewId);
        const b = idx >= 0 ? banners[idx] : null;
        if (!b) return null;

        const { tag, desc, destino } = descomponerLeyendaBanner(
          b.leyenda_exclusividad,
          b.imagen_banner_url,
          b.clave_temporada
        );
        const urlActiva = previewsBannersEdit[b.id_promocion] || b.imagen_banner_url;
        const estiloFondo = construirEstiloFondoBanner(urlActiva, idx);
        const vigenciaBan = evaluarVigenciaBanner(b);
        const nombreDestino = destinosBanner.find(d => d.valor === destino)?.etiqueta || 'Catálogo completo';
        const rangoVigenciaTxt = formatearRangoVigenciaBanner(b.fecha_inicio, b.fecha_expiracion);

        return (
          <div
            className={`erp-modal-overlay ${cerrandoBannerPreview ? 'saliendo' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="erp-modal-banner-preview-titulo"
            onClick={cerrarPreviewBanner}
          >
            <div
              onClick={e => e.stopPropagation()}
              className={`erp-modal erp-modal--xl erp-modal--accent ${cerrandoBannerPreview ? 'saliendo' : ''}`}
            >
              <header className="erp-modal__head">
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', marginBottom: 5 }}>
                    <span className="erp-badge erp-badge--uva">Vista previa en tienda</span>
                    <span className={`erp-badge ${vigenciaBan.clase}`}>
                      <span className="erp-badge__dot" />
                      <span>{vigenciaBan.etiquetaCorta}</span>
                    </span>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--erp-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                      Banner #{idx + 1}
                    </span>
                  </div>
                  <h2 id="erp-modal-banner-preview-titulo" className="erp-modal__title">
                    {b.titulo}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={cerrarPreviewBanner}
                  className="erp-modal__close"
                  aria-label="Cerrar vista previa del banner"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </header>

              <div className="erp-modal__body">
                <div className="erp-banner-stage" style={estiloFondo}>
                  <span className="erp-banner-stage__tag">{tag}</span>
                  <h3 className="erp-banner-stage__title">{b.titulo}</h3>
                  <p className="erp-banner-stage__desc">{desc}</p>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <span className="erp-banner-stage__btn">Ver promoción</span>
                  </div>
                </div>

                <div className="erp-banner-modal-meta">
                  <span className="erp-banner-modal-pill">
                    <ErpIcon name="arrow-right" size={13} style={{ color: 'var(--erp-magenta)' }} />
                    <span>
                      Destino al hacer clic: <strong>{nombreDestino}</strong>
                    </span>
                  </span>

                  <span className="erp-banner-modal-pill">
                    <ErpIcon name="clock" size={13} style={{ color: 'var(--erp-uva)' }} />
                    <span>
                      Vigencia: <strong>{rangoVigenciaTxt}</strong> (23:59 hrs)
                    </span>
                  </span>

                  {b.clave_temporada && (
                    <span className="erp-banner-modal-pill">
                      <ErpIcon name="tag" size={13} style={{ color: 'var(--erp-magenta)' }} />
                      <span>
                        Temporada: <strong>{nombreTemporada(b.clave_temporada)}</strong>
                      </span>
                    </span>
                  )}
                </div>

                {!vigenciaBan.visibleEnWeb && vigenciaBan.avisoOculto && (
                  <div
                    className={`erp-banner-modal-alert ${
                      vigenciaBan.categoriaEstado === 'programado' ? 'erp-banner-modal-alert--programado' : ''
                    }`}
                  >
                    <ErpIcon name="alert" size={15} />
                    <span>{vigenciaBan.avisoOculto}</span>
                  </div>
                )}
              </div>

              <footer className="erp-modal__foot">
                <button
                  type="button"
                  onClick={cerrarPreviewBanner}
                  className="erp-btn erp-btn--secundario erp-btn--pill"
                >
                  Cerrar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const idObjetivo = b.id_promocion;
                    setBannerPreviewId(null);
                    setCerrandoBannerPreview(false);
                    abrirDrawerEditarBanner(idObjetivo);
                  }}
                  className="erp-btn erp-btn--primario erp-btn--pill"
                >
                  <span>Configurar banner</span>
                </button>
              </footer>
            </div>
          </div>
        );
      })(), document.body)}

      {/* ══════════ DRAWER LATERAL: NUEVO BANNER / CONFIGURAR BANNER (PORTAL) ══════════ */}
      {bannerDrawerModo !== null && typeof document !== 'undefined' && createPortal((() => {
        const esNuevo = bannerDrawerModo === 'nuevo';
        const idxEdit = esNuevo ? -1 : banners.findIndex(item => item.id_promocion === bannerEditandoId);
        const banEdit = !esNuevo && idxEdit >= 0 ? banners[idxEdit] : null;
        if (!esNuevo && !banEdit) return null;

        const datosDescompuestos = banEdit
          ? descomponerLeyendaBanner(banEdit.leyenda_exclusividad, banEdit.imagen_banner_url, banEdit.clave_temporada)
          : null;

        const tituloPrev = esNuevo ? (nuevoBanner.titulo || 'Título del Banner') : (banEdit.titulo || 'Título del Banner');
        const tagPrev = esNuevo ? (nuevoBanner.tag_corto || 'PROMOCIÓN EXCLUSIVA') : datosDescompuestos.tag;
        const descPrev = esNuevo ? (nuevoBanner.descripcion_banner || 'Descripción de la promoción.') : datosDescompuestos.desc;
        const urlFondoActiva = esNuevo
          ? previewBannerNuevo
          : (previewsBannersEdit[banEdit.id_promocion] || banEdit.imagen_banner_url);
        const estiloFondoPrev = construirEstiloFondoBanner(urlFondoActiva, esNuevo ? banners.length : idxEdit);
        const tieneImagenPersonalizada = !esNuevo && esUrlImagenFondo(urlFondoActiva);
        const tieneCambioSinGuardar = !esNuevo && Boolean(archivosBannersEdit[banEdit.id_promocion]);

        const manejarSubmitDrawerBanner = e => {
          e.preventDefault();
          if (esNuevo) {
            crearBanner(e);
          } else {
            actualizarBanner(banEdit);
          }
        };

        return (
          <div
            className={`erp-drawer-backdrop ${cerrandoBannerDrawer ? 'cerrando' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="erp-drawer-banner-titulo"
            onClick={cerrarDrawerBanner}
          >
            <form
              onSubmit={manejarSubmitDrawerBanner}
              onClick={e => e.stopPropagation()}
              className={`erp-drawer erp-drawer--wide ${cerrandoBannerDrawer ? 'cerrando' : ''}`}
              style={{ width: 'min(780px, 94vw)' }}
            >
              <header className="erp-drawer__head">
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="erp-badge erp-badge--uva">
                      {esNuevo ? 'Nuevo Banner' : 'Configurar Banner'}
                    </span>
                    {!esNuevo && (
                      <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--erp-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                        Banner #{idxEdit + 1}
                      </span>
                    )}
                  </div>
                  <h2
                    id="erp-drawer-banner-titulo"
                    style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '5px 0 2px', lineHeight: 1.25 }}
                  >
                    {esNuevo ? 'Crear Banner Promocional' : banEdit.titulo}
                  </h2>
                  <p style={{ margin: 0, fontSize: 12, color: 'var(--erp-text-muted)' }}>
                    {esNuevo
                      ? 'Define el mensaje, fondo visual, destino del clic y fechas de vigencia.'
                      : 'Ajusta el diseño, enlace de destino, temporada o periodo activo en portada.'}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={subiendoBanner || Boolean(eliminandoBannerId)}
                  onClick={cerrarDrawerBanner}
                  className="erp-modal__close"
                  aria-label="Cerrar panel de banner"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </header>

              <div className="erp-drawer__body">
                {/* Vista previa compacta en tiempo real dentro del drawer */}
                <div style={{ marginBottom: 4 }}>
                  <div className="erp-banner-preview-bar">
                    <span className="erp-banner-preview-bar__label">Vista previa del banner</span>
                    <span className="erp-banner-preview-bar__hint">Deja de mostrarse al vencer (23:59 hrs)</span>
                  </div>
                  <div className="erp-banner-stage erp-banner-stage--compact" style={estiloFondoPrev}>
                    <span className="erp-banner-stage__tag">{tagPrev}</span>
                    <h3 className="erp-banner-stage__title">{tituloPrev}</h3>
                    <p className="erp-banner-stage__desc">{descPrev}</p>
                    <span className="erp-banner-stage__btn">Ver promoción</span>
                  </div>
                </div>

                {/* SECCIÓN 01 — CONTENIDO Y FONDO VISUAL */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">01</span>
                    <h3 className="erp-form-section__title">Contenido y Fondo Visual</h3>
                    <span className="erp-form-section__rule" aria-hidden="true" />
                  </div>

                  <div className="erp-form-row-2-1">
                    <div>
                      <label className="erp-label">Título Principal *</label>
                      <input
                        required
                        className="erp-input"
                        style={{ fontWeight: 600 }}
                        placeholder="Ej. ¡Gran Fiesta del Dulce!"
                        value={esNuevo ? nuevoBanner.titulo : banEdit.titulo}
                        onChange={e => {
                          const valor = e.target.value;
                          if (esNuevo) {
                            setNuevoBanner(prev => ({ ...prev, titulo: valor }));
                          } else {
                            setBanners(prev => prev.map((item, i) => (i === idxEdit ? { ...item, titulo: valor } : item)));
                          }
                        }}
                      />
                    </div>

                    <div>
                      <label className="erp-label">Etiqueta Superior *</label>
                      <input
                        required
                        className="erp-input"
                        placeholder="Ej. Promoción exclusiva"
                        value={esNuevo ? nuevoBanner.tag_corto : datosDescompuestos.tag}
                        onChange={e => {
                          const valor = e.target.value;
                          if (esNuevo) {
                            setNuevoBanner(prev => ({ ...prev, tag_corto: valor }));
                          } else {
                            setBanners(prev =>
                              prev.map((item, i) =>
                                i === idxEdit
                                  ? {
                                      ...item,
                                      leyenda_exclusividad: componerLeyendaBanner(valor, datosDescompuestos.desc, datosDescompuestos.destino)
                                    }
                                  : item
                              )
                            );
                          }
                        }}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="erp-label">Descripción del Banner *</label>
                    <input
                      required
                      className="erp-input"
                      placeholder="Mensaje breve que explica el beneficio o la promoción..."
                      value={esNuevo ? nuevoBanner.descripcion_banner : datosDescompuestos.desc}
                      onChange={e => {
                        const valor = e.target.value;
                        if (esNuevo) {
                          setNuevoBanner(prev => ({ ...prev, descripcion_banner: valor }));
                        } else {
                          setBanners(prev =>
                            prev.map((item, i) =>
                              i === idxEdit
                                ? {
                                    ...item,
                                    leyenda_exclusividad: componerLeyendaBanner(datosDescompuestos.tag, valor, datosDescompuestos.destino)
                                  }
                                : item
                            )
                          );
                        }
                      }}
                    />
                  </div>

                  <div>
                    <label className="erp-label">Imagen de Fondo (Opcional)</label>
                    {esNuevo ? (
                      <ErpImageUpload
                        compact
                        previewUrl={previewBannerNuevo}
                        title={archivoBannerNuevo ? 'Fondo personalizado listo' : 'Imagen panorámica de fondo'}
                        subtitle="Arrastra o elige una imagen · Si la dejas vacía usa el degradado corporativo"
                        buttonLabel={archivoBannerNuevo ? 'Cambiar fondo' : 'Subir fondo'}
                        onFileSelect={archivo => seleccionarFondoBannerLocal(archivo, null)}
                        onReset={archivoBannerNuevo ? () => {
                          setArchivoBannerNuevo(null);
                          setPreviewBannerNuevo('');
                        } : null}
                        resetLabel="Quitar"
                      />
                    ) : (
                      <ErpImageUpload
                        compact
                        previewUrl={tieneImagenPersonalizada ? resolverImagenProducto(urlFondoActiva) : ''}
                        title={tieneCambioSinGuardar ? 'Nueva imagen de fondo lista' : 'Imagen de fondo personalizada'}
                        subtitle={
                          tieneImagenPersonalizada
                            ? 'Haz clic o arrastra para reemplazar la imagen actual'
                            : 'Usando degradado corporativo · Arrastra una foto si deseas cambiarlo'
                        }
                        buttonLabel="Cambiar fondo"
                        onFileSelect={archivo => seleccionarFondoBannerLocal(archivo, banEdit.id_promocion)}
                        onReset={tieneImagenPersonalizada ? () => restaurarColorOriginalBanner(banEdit) : null}
                        resetLabel="Usar degradado"
                      />
                    )}
                  </div>
                </section>

                {/* SECCIÓN 02 — DESTINO, TEMPORADA Y VIGENCIA */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">02</span>
                    <h3 className="erp-form-section__title">Destino, Temporada y Vigencia</h3>
                    <span className="erp-form-section__rule" aria-hidden="true" />
                  </div>

                  <div className={seriesTemporadas.length > 0 ? 'erp-form-row-2' : undefined}>
                    <div>
                      <label className="erp-label">Destino al hacer clic *</label>
                      <ErpSelect
                        value={esNuevo ? nuevoBanner.destino : datosDescompuestos.destino}
                        onChange={val => {
                          if (esNuevo) {
                            const tempDetectada = val.startsWith('#temporada:') ? val.slice(11) : nuevoBanner.clave_temporada;
                            setNuevoBanner(prev => ({ ...prev, destino: val, clave_temporada: tempDetectada }));
                          } else {
                            const tempAuto = val.startsWith('#temporada:') ? val.slice(11) : banEdit.clave_temporada;
                            setBanners(prev =>
                              prev.map((item, i) =>
                                i === idxEdit
                                  ? {
                                      ...item,
                                      clave_temporada: tempAuto || null,
                                      leyenda_exclusividad: componerLeyendaBanner(datosDescompuestos.tag, datosDescompuestos.desc, val)
                                    }
                                  : item
                              )
                            );
                          }
                        }}
                        searchPlaceholder="Buscar destino, temporada, categoría o marca..."
                        options={opcionesDestinoBanner}
                      />
                    </div>

                    {seriesTemporadas.length > 0 && (
                      <div>
                        <label className="erp-label">Vincular a Temporada (opcional)</label>
                        <ErpSelect
                          value={esNuevo ? (nuevoBanner.clave_temporada || '') : (banEdit.clave_temporada || '')}
                          onChange={val => {
                            if (esNuevo) {
                              setNuevoBanner(prev => ({
                                ...prev,
                                clave_temporada: val,
                                destino: val && (!prev.destino || prev.destino === '#catalogo') ? `#temporada:${val}` : prev.destino
                              }));
                            } else {
                              setBanners(prev =>
                                prev.map((item, i) =>
                                  i === idxEdit
                                    ? {
                                        ...item,
                                        clave_temporada: val || null,
                                        leyenda_exclusividad:
                                          val && (!datosDescompuestos.destino || datosDescompuestos.destino === '#catalogo')
                                            ? componerLeyendaBanner(datosDescompuestos.tag, datosDescompuestos.desc, `#temporada:${val}`)
                                            : item.leyenda_exclusividad
                                      }
                                    : item
                                )
                              );
                            }
                          }}
                          options={[
                            { value: '', label: 'Sin temporada específica' },
                            ...opcionesTemporadaSimple
                          ]}
                        />
                      </div>
                    )}
                  </div>

                  <div className="erp-form-row-2">
                    <div>
                      <label className="erp-label">Inicia (00:00 hrs)</label>
                      <ErpDatePicker
                        value={esNuevo ? nuevoBanner.fecha_inicio : isoAFechaInput(banEdit.fecha_inicio)}
                        onChange={val => {
                          if (esNuevo) {
                            setNuevoBanner(prev => ({ ...prev, fecha_inicio: val }));
                          } else {
                            const iso = fechaInputAIso(val, false);
                            setBanners(prev => prev.map((item, i) => (i === idxEdit ? { ...item, fecha_inicio: iso } : item)));
                          }
                        }}
                      />
                    </div>

                    <div>
                      <label className="erp-label">Vence (23:59 hrs)</label>
                      <ErpDatePicker
                        value={esNuevo ? nuevoBanner.fecha_expiracion : isoAFechaInput(banEdit.fecha_expiracion)}
                        min={esNuevo ? (nuevoBanner.fecha_inicio || hoyStr) : isoAFechaInput(banEdit.fecha_inicio)}
                        onChange={val => {
                          if (esNuevo) {
                            setNuevoBanner(prev => ({ ...prev, fecha_expiracion: val }));
                          } else {
                            const iso = fechaInputAIso(val, true);
                            setBanners(prev => prev.map((item, i) => (i === idxEdit ? { ...item, fecha_expiracion: iso } : item)));
                          }
                        }}
                      />
                    </div>
                  </div>

                  {!esNuevo && (
                    <div className="erp-form-row-2">
                      <div>
                        <label className="erp-label">Visibilidad manual</label>
                        <ErpSelect
                          value={banEdit.estado}
                          onChange={val => {
                            setBanners(prev => prev.map((item, i) => (i === idxEdit ? { ...item, estado: val } : item)));
                          }}
                          options={[
                            { value: 'Activo', label: 'Habilitado (según fechas de vigencia)' },
                            { value: 'Inactivo_Expirado', label: 'Inhabilitado manualmente' }
                          ]}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'flex-end', paddingBottom: 8 }}>
                        <span style={{ fontSize: 12, color: 'var(--erp-text-muted)', lineHeight: 1.4 }}>
                          Los banners habilitados se ocultan automáticamente al cumplir las 23:59 hrs de su fecha límite.
                        </span>
                      </div>
                    </div>
                  )}
                </section>
              </div>

              <footer className={`erp-drawer__foot ${!esNuevo ? 'erp-drawer__foot--split' : ''}`}>
                {!esNuevo && (
                  <div style={{ display: 'flex', alignItems: 'center' }}>
                    <ErpConfirmDelete
                      etiqueta="Eliminar banner"
                      pregunta="¿Eliminar banner?"
                      textoConfirmar="Sí, eliminar"
                      nota={`Se eliminará "${banEdit.titulo}" de la portada.`}
                      cargando={eliminandoBannerId === banEdit.id_promocion}
                      onConfirm={() => eliminarBanner(banEdit)}
                    />
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button
                    type="button"
                    disabled={subiendoBanner}
                    onClick={cerrarDrawerBanner}
                    className="erp-btn erp-btn--secundario erp-btn--pill"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={subiendoBanner}
                    className="erp-btn erp-btn--primario erp-btn--pill"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>
                      {subiendoBanner
                        ? (esNuevo ? 'Publicando...' : 'Guardando...')
                        : (esNuevo ? 'Publicar Banner' : 'Guardar Banner')}
                    </span>
                  </button>
                </div>
              </footer>
            </form>
          </div>
        );
      })(), document.body)}
    </div>
  );
}