'use client';

/**
 * @module src/app/(erp)/metricas/page.jsx
 * @description Centro de Analítica Ejecutiva, Temporadas Comerciales y Reportes de SIGE Candy.
 * Consolida telemetría de la tienda en línea, comportamiento de clientes y productividad operativa
 * del equipo interno en un solo tablero alineado al sistema visual `--erp-*`.
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Exclusivo para el rol `admin`. Al montar, valida tanto `localStorage.candy_erp_sesion`
 *   como el perfil real en `tbl_perfiles_usuarios` mediante `supabase.auth.getUser()`.
 *
 * Estructura en 3 pestañas principales:
 * 1. `web` (Tienda y Catálogo): recorrido de compra (visitas → ficha → carrito/piñata
 *    → checkout/login wall `RN_S02` → pedidos concretados), rankings de productos (vistos,
 *    comprados, agregados sin compra, agotados y por temporada) con estado de existencia
 *    unificado vía `obtenerEstadoStock`, búsquedas sin resultado, clics en banners/WhatsApp,
 *    desempeño por categorías/marcas/sucursales y actividad por horario en Puebla.
 * 2. `clientes` (Clientes y Compras): segmentación automática (VIP, Recurrente, Comprador,
 *    Inactivo +30d, Prospecto), preferencia WhatsApp e inspector lateral de pedidos y dulces favoritos.
 * 3. `erp` (Operación y Equipo): actividad por colaborador y módulo, horarios operativos,
 *    cumplimiento de corte 4:30 PM (`mismo_dia` vs `siguiente_dia`), tasa de entrega y salud del catálogo.
 *
 * Temporadas, Realtime y Exportación:
 * - CRUD completo de temporadas comerciales en `tbl_temporadas` con comparativa interanual
 *   (YoY) contra ediciones previas de la misma `clave` o contra el periodo inmediato anterior.
 * - Suscripción Supabase Realtime (`sige-metricas-realtime`) con debounce de 2 segundos y
 *   pausa manual para evitar ráfagas de consultas.
 * - Exportación a Excel corporativo (`.xlsx` vía `exportarMetricasExcel`) y reporte PDF (`exportarMetricasPdf`).
 *
 * Tablas de Supabase:
 * - `tbl_metricas_web`, `tbl_pedidos`, `tbl_detalle_pedidos`, `tbl_productos`, `tbl_categorias`,
 *   `tbl_clientes`, `tbl_bitacora_auditoria`, `tbl_perfiles_usuarios` y `tbl_temporadas`.
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { exportarMetricasExcel } from '@/lib/erp/exportarMetricasExcel';
import { exportarMetricasPdf } from '@/lib/erp/exportarMetricasPdf';
import { MODULOS_AUDITORIA, registrarAuditoria } from '@/lib/erp/auditoria';
import { notificarExito, notificarError, notificarInfo } from '@/lib/erp/notificaciones';
import { obtenerEstadoStock } from '@/lib/ecommerce/stockEstado';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpDatePicker from '@/components/erp/ErpDatePicker';
import ErpConfirmDelete from '@/components/erp/ErpConfirmDelete';

/* ─────────── CONSTANTES Y HELPERS DE FECHA / FORMATO (PUEBLA) ─────────── */

const ETIQUETA_ROL = {
  admin: 'Administrador',
  marketing: 'Marketing y Publicidad',
  almacen_2norte: 'Almacén 2 Norte',
  cajero_sucursal: 'Cajero Sucursal',
  asesor_crm: 'Asesor CRM'
};

// Paleta sobria alineada 100% a la identidad corporativa de Dulcerías Candy
const COLORES_TEMPORADA = [
  { hex: '#3C1053', nombre: 'Uva Corporativo' },
  { hex: '#EC008C', nombre: 'Rosa Candy' },
  { hex: '#6D287A', nombre: 'Ciruela' },
  { hex: '#9D174D', nombre: 'Vino' }
];

/**
 * Formatea una cifra numérica como moneda mexicana (`$1,234.56`).
 *
 * @param {number|string} n Importe numérico.
 * @returns {string} Monto formateado en MXN.
 */
function dineroMX(n) {
  return '$' + Number(n || 0).toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Devuelve una cantidad acompañada de su sustantivo correctamente pluralizado en español.
 *
 * @param {number} cantidad Valor numérico.
 * @param {string} singular Forma singular (`cantidad === 1`).
 * @param {string} plural Forma plural (`0` o `>= 2`).
 * @returns {string} Cadena legible (ej. `"1 clic"`, `"2 vistas"`).
 */
function pluralizar(cantidad, singular, plural) {
  const n = Number(cantidad || 0);
  return `${n} ${n === 1 ? singular : plural}`;
}

/**
 * Separa el título legible de un banner de cualquier código de referencia interno entre paréntesis
 * (ej. `"Desde $399 (#temporada:candy_fiesta)"` → título `"Desde $399"`, referencia `"temporada:candy_fiesta"`).
 *
 * @param {string} texto Texto crudo registrado en el evento `clic_banner`.
 * @returns {{ titulo: string, referencia: string }} Título limpio y referencia opcional.
 */
function formatearEtiquetaBanner(texto) {
  const raw = String(texto || 'Banner promocional').trim();
  const match = raw.match(/^(.*?)\s*\(#([^)]+)\)\s*$/);
  if (match) {
    const tituloLimpio = match[1].trim() || 'Banner promocional';
    return { titulo: tituloLimpio, referencia: match[2].trim() };
  }
  return { titulo: raw, referencia: '' };
}

/**
 * Normaliza una fecha o ISO string a clave `YYYY-MM-DD` en zona horaria `America/Mexico_City`.
 * Si el valor ya viene como `YYYY-MM-DD`, lo devuelve intacto para evitar desplazamientos por UTC.
 *
 * @param {Date|string|null|undefined} input Fecha de entrada.
 * @returns {string} Clave de fecha `YYYY-MM-DD` o cadena vacía si es inválida.
 */
function fechaClaveMX(input) {
  if (!input) return '';
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim();
  }
  try {
    const d = input instanceof Date ? input : new Date(input);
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
 * Suma o resta días calendario sobre una fecha `YYYY-MM-DD` anclada a mediodía UTC
 * para evitar errores por cambios de horario o zonas horarias locales.
 *
 * @param {string} ymd Fecha base en formato `YYYY-MM-DD`.
 * @param {number} deltaDias Días a sumar (positivo) o restar (negativo).
 * @returns {string} Nueva fecha en formato `YYYY-MM-DD`.
 */
function sumarDiasYMD(ymd, deltaDias) {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDias, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

/**
 * Calcula la diferencia absoluta en días enteros entre dos claves `YYYY-MM-DD`.
 *
 * @param {string} inicioYmd Fecha inicial `YYYY-MM-DD`.
 * @param {string} finYmd Fecha final `YYYY-MM-DD`.
 * @returns {number} Número de días transcurridos (mínimo 0).
 */
function diffDiasYMD(inicioYmd, finYmd) {
  if (!inicioYmd || !finYmd) return 0;
  const [y1, m1, d1] = inicioYmd.split('-').map(Number);
  const [y2, m2, d2] = finYmd.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1, 12, 0, 0);
  const t2 = Date.UTC(y2, m2 - 1, d2, 12, 0, 0);
  return Math.max(0, Math.round((t2 - t1) / (24 * 60 * 60 * 1000)));
}

/**
 * Extrae la hora entera (0–23) en zona horaria `America/Mexico_City` de una marca ISO
 * para construir los histogramas de demanda web y operación interna.
 *
 * @param {string|null|undefined} isoStr Fecha ISO.
 * @returns {number|null} Hora de 0 a 23 o `null` si no es válida.
 */
function horaMX(isoStr) {
  if (!isoStr) return null;
  try {
    const h = Number(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Mexico_City',
        hour: '2-digit',
        hour12: false
      }).format(new Date(isoStr))
    );
    return isNaN(h) ? null : h;
  } catch {
    return null;
  }
}

/**
 * Devuelve la fecha `YYYY-MM-DD` correspondiente a hace `dias` días desde hoy (hora Puebla).
 *
 * @param {number} dias Cantidad de días a retroceder.
 * @returns {string} Clave de fecha resultante.
 */
function restarDiasMX(dias) {
  const hoy = fechaClaveMX(new Date());
  return sumarDiasYMD(hoy, -dias);
}

/**
 * Convierte una fecha ISO a texto de antigüedad relativa (`Ahora`, `Hace X min`, `Hace X h` o fecha corta).
 *
 * @param {string|null|undefined} isoStr Marca de tiempo ISO.
 * @returns {string} Texto legible para tablas e inspector lateral.
 */
function tiempoRelativo(isoStr) {
  if (!isoStr) return 'Sin registro';
  const fecha = new Date(isoStr);
  if (isNaN(fecha.getTime())) return 'Sin registro';
  const diffMin = Math.floor((Date.now() - fecha.getTime()) / 60000);
  if (diffMin < 1) return 'Ahora';
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `Hace ${diffHrs} h`;
  return fecha.toLocaleDateString('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

/**
 * Normaliza un correo electrónico para cruce confiable entre `tbl_clientes`, `tbl_pedidos` y bitácora.
 *
 * @param {string|null|undefined} c Correo electrónico crudo.
 * @returns {string} Correo en minúsculas sin espacios externos.
 */
function normalizarCorreo(c) {
  return String(c || '').trim().toLowerCase();
}

/**
 * Convierte un nombre de temporada en un slug técnico en minúsculas con guiones bajos
 * (máximo 40 caracteres) para vincular productos, banners y ediciones anuales YoY.
 *
 * @param {string|null|undefined} txt Nombre o clave de temporada.
 * @returns {string} Clave normalizada (ej. `dia_de_muertos`).
 */
function normalizarSlugClave(txt) {
  return String(txt || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

/**
 * Elimina cualquier carácter no numérico de un teléfono para generar enlaces directos de WhatsApp.
 *
 * @param {string|null|undefined} v Cadena de teléfono.
 * @returns {string} Solo dígitos.
 */
function soloDigitos(v) {
  return String(v || '').replace(/\D/g, '');
}

/**
 * Calcula la variación porcentual entre el periodo actual y su periodo de referencia anterior.
 *
 * @param {number} actual Valor del periodo activo.
 * @param {number} anterior Valor del periodo comparable anterior.
 * @returns {{ sube: boolean, pct: number, texto: string }|null} Delta formateado o `null` si ambos son 0.
 */
function calcularDelta(actual, anterior) {
  const a = Number(actual || 0);
  const b = Number(anterior || 0);
  if (b <= 0 && a <= 0) return null;
  if (b <= 0 && a > 0) return { sube: true, pct: 100, texto: '▲ Nuevo' };
  const pct = Math.round(((a - b) / b) * 100);
  return {
    sube: pct >= 0,
    pct,
    texto: `${pct >= 0 ? '▲ +' : '▼ '}${pct}%`
  };
}

/* ─────────── COMPONENTE PRINCIPAL DE ANALÍTICA Y TEMPORADAS ─────────── */

/**
 * Pantalla ejecutiva de Métricas de SIGE Candy (exclusiva para Dirección / `admin`).
 * Integra filtros globales de fecha/temporada, 3 pestañas analíticas, gestión de temporadas,
 * inspector lateral de clientes/productos, sincronización Realtime y exportación Excel/PDF.
 *
 * @returns {JSX.Element} Tablero completo de analítica o pantalla de acceso restringido.
 */
export default function MetricasPage() {
  const supabase = useMemo(() => createClient(), []);
  const hoyMX = fechaClaveMX(new Date());
  const [ahoraMs] = useState(() => Date.now());

  const [usuarioActual, setUsuarioActual] = useState(null);
  const [verificandoAcceso, setVerificandoAcceso] = useState(true);
  const [cargando, setCargando] = useState(true);
  const [exportandoExcel, setExportandoExcel] = useState(false);
  const [menuExcelAbierto, setMenuExcelAbierto] = useState(false);

  // Realtime
  const [realtimeActivo, setRealtimeActivo] = useState(true);
  const [ultimaSync, setUltimaSync] = useState('');
  const [sincronizandoVivo, setSincronizandoVivo] = useState(false);
  const debounceSyncRef = useRef(null);
  const realtimeActivoRef = useRef(true);
  const menuExcelRef = useRef(null);

  useEffect(() => {
    realtimeActivoRef.current = realtimeActivo;
  }, [realtimeActivo]);

  useEffect(() => {
    const cerrarClickFuera = e => {
      if (menuExcelRef.current && !menuExcelRef.current.contains(e.target)) {
        setMenuExcelAbierto(false);
      }
    };
    document.addEventListener('click', cerrarClickFuera);
    return () => document.removeEventListener('click', cerrarClickFuera);
  }, []);

  // Pestaña principal: 'web' | 'clientes' | 'erp'
  const [tab, setTab] = useState('web');

  // Rango global de fechas + Temporada activa
  const [presetPeriodo, setPresetPeriodo] = useState('30d');
  const [fechaDesde, setFechaDesde] = useState(restarDiasMX(29));
  const [fechaHasta, setFechaHasta] = useState(hoyMX);
  const [temporadaId, setTemporadaId] = useState('ninguna');

  // Modal de gestión de temporadas (con animación de entrada y salida simétrica)
  const [modalTemporada, setModalTemporada] = useState(false);
  const [cerrandoModalTemp, setCerrandoModalTemp] = useState(false);
  const [guardandoTemporada, setGuardandoTemporada] = useState(false);
  const [eliminandoTemp, setEliminandoTemp] = useState(false);
  const [claveEditadaManual, setClaveEditadaManual] = useState(false);
  const [serieBaseSeleccionada, setSerieBaseSeleccionada] = useState('__nueva__');
  const [formTemp, setFormTemp] = useState({
    id_temporada: null,
    nombre: '',
    clave: '',
    anio: new Date().getFullYear(),
    fecha_inicio: hoyMX,
    fecha_fin: sumarDiasYMD(hoyMX, 14),
    meta_ventas: '',
    color_hex: '#3C1053',
    descripcion: ''
  });

  // Inspector lateral (con animación de entrada y salida simétrica)
  const [inspector, setInspector] = useState(null);
  const [cerrandoInspector, setCerrandoInspector] = useState(false);

  // Sub-filtros Pestaña 1 (Web y Productos)
  const [vistaRanking, setVistaRanking] = useState('vistos');
  const [busquedaProd, setBusquedaProd] = useState('');
  const [tabDesgloseWeb, setTabDesgloseWeb] = useState('categorias');

  // Sub-filtros Pestaña 2 (Clientes y Compras)
  const [busquedaCliente, setBusquedaCliente] = useState('');
  const [minPiezas, setMinPiezas] = useState('');
  const [filtroCompraCliente, setFiltroCompraCliente] = useState('todos');
  const [filtroWaCliente, setFiltroWaCliente] = useState('todos');
  const [soloRegEnPeriodo, setSoloRegEnPeriodo] = useState(false);
  const [ordenClientes, setOrdenClientes] = useState('piezas_desc');

  // Datos crudos de Supabase
  const [datos, setDatos] = useState({
    eventosWeb: [],
    pedidos: [],
    detalles: [],
    productos: [],
    clientes: [],
    bitacora: [],
    perfiles: [],
    temporadas: []
  });

  /* ─────────── CARGA CONSOLIDADA, VERIFICACIÓN RBAC Y REALTIME ─────────── */

  /**
   * Descarga en paralelo las 8 fuentes de datos de Supabase que alimentan todas las pestañas
   * analíticas y actualiza la hora de última sincronización en horario de Puebla.
   *
   * @param {object} [opts] Opciones de refresco.
   * @param {boolean} [opts.silencioso=false] Si es `true`, refresca sin mostrar pantalla de carga bloqueante.
   * @param {boolean} [opts.mostrarToast=false] Si es `true`, notifica el resultado mediante toast.
   * @returns {Promise<void>}
   */
  const cargarTodo = useCallback(async ({ silencioso = false, mostrarToast = false } = {}) => {
    if (silencioso) setSincronizandoVivo(true);
    else setCargando(true);

    try {
      const [
        { data: eventosWeb },
        { data: pedidos },
        { data: detalles },
        { data: productos },
        { data: clientes },
        { data: bitacora },
        { data: perfiles },
        { data: temporadas }
      ] = await Promise.all([
        supabase.from('tbl_metricas_web').select('*').order('fecha_evento', { ascending: false }).limit(5000),
        supabase.from('tbl_pedidos').select('*').order('fecha_pedido', { ascending: false }).limit(2000),
        supabase.from('tbl_detalle_pedidos').select('*').limit(8000),
        supabase
          .from('tbl_productos')
          .select('id_producto, codigo_barras, nombre_dulce, marca, precio_unitario, stock_web, activo, publicado_web, imagen_url, temporadas, tbl_categorias(nombre_categoria)'),
        supabase.from('tbl_clientes').select('*'),
        supabase.from('tbl_bitacora_auditoria').select('*').order('fecha_registro', { ascending: false }).limit(2000),
        supabase.from('tbl_perfiles_usuarios').select('id_usuario, nombre_completo, email, rol, sucursal_asignada, activo'),
        supabase.from('tbl_temporadas').select('*').order('fecha_inicio', { ascending: false })
      ]);

      setDatos({
        eventosWeb: eventosWeb || [],
        pedidos: pedidos || [],
        detalles: detalles || [],
        productos: productos || [],
        clientes: clientes || [],
        bitacora: bitacora || [],
        perfiles: perfiles || [],
        temporadas: temporadas || []
      });

      const horaActualizada = new Intl.DateTimeFormat('es-MX', {
        timeZone: 'America/Mexico_City',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      }).format(new Date());

      setUltimaSync(horaActualizada);

      if (mostrarToast) {
        notificarExito('Métricas actualizadas', `Datos sincronizados a las ${horaActualizada}.`);
      }
    } catch (err) {
      console.warn('[SIGE Métricas]:', err);
      if (mostrarToast) {
        notificarError('Error al sincronizar', 'No se pudieron actualizar las métricas.');
      }
    } finally {
      setCargando(false);
      setSincronizandoVivo(false);
    }
  }, [supabase]);

  useEffect(() => {
    async function verificar() {
      let perfil = null;
      try {
        const raw = localStorage.getItem('candy_erp_sesion');
        if (raw) perfil = JSON.parse(raw);
      } catch (_) {}

      try {
        const { data: authData } = await supabase.auth.getUser();
        if (authData?.user) {
          const { data: dbPerfil } = await supabase
            .from('tbl_perfiles_usuarios')
            .select('*')
            .eq('id_usuario', authData.user.id)
            .single();
          if (dbPerfil) {
            perfil = {
              id_usuario: authData.user.id,
              nombre: dbPerfil.nombre_completo || authData.user.email,
              correo: authData.user.email,
              rol: dbPerfil.rol
            };
          }
        }
      } catch (_) {}

      setUsuarioActual(perfil);
      setVerificandoAcceso(false);

      if (perfil?.rol === 'admin') {
        cargarTodo({ silencioso: false });
      } else {
        setCargando(false);
      }
    }
    verificar();
  }, [supabase, cargarTodo]);

  // Suscripción Realtime con debounce de 2 segundos
  useEffect(() => {
    if (usuarioActual?.rol !== 'admin') return;

    const programarRefresco = () => {
      if (!realtimeActivoRef.current) return;
      clearTimeout(debounceSyncRef.current);
      debounceSyncRef.current = setTimeout(() => {
        cargarTodo({ silencioso: true });
      }, 2000);
    };

    const canal = supabase
      .channel('sige-metricas-realtime')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tbl_metricas_web' }, programarRefresco)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_pedidos' }, programarRefresco)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_clientes' }, programarRefresco)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_productos' }, programarRefresco)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tbl_bitacora_auditoria' }, programarRefresco)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_temporadas' }, programarRefresco)
      .subscribe();

    return () => {
      clearTimeout(debounceSyncRef.current);
      supabase.removeChannel(canal);
    };
  }, [supabase, usuarioActual, cargarTodo]);

  const temporadaActiva = useMemo(
    () => datos.temporadas.find(t => String(t.id_temporada) === String(temporadaId)) || null,
    [datos.temporadas, temporadaId]
  );

  // Series únicas de temporadas creadas por el usuario (se alimentan dinámicamente)
  const seriesTemporadasCreadas = useMemo(() => {
    const mapa = new Map();
    datos.temporadas.forEach(t => {
      const clave = normalizarSlugClave(t.clave);
      if (!clave) return;
      const nombreBase = String(t.nombre || '').replace(/\s*\b20\d{2}\b\s*/g, ' ').trim() || t.nombre;
      const existente = mapa.get(clave);
      if (!existente) {
        mapa.set(clave, {
          clave,
          nombreBase,
          color_hex: COLORES_TEMPORADA.some(c => c.hex === t.color_hex) ? t.color_hex : '#3C1053',
          ultimoAnio: Number(t.anio || new Date().getFullYear()),
          ediciones: 1
        });
      } else {
        existente.ediciones += 1;
        if (Number(t.anio || 0) > existente.ultimoAnio) {
          existente.ultimoAnio = Number(t.anio);
        }
      }
    });
    return Array.from(mapa.values());
  }, [datos.temporadas]);

  /* ─────────── SELECTORES DE PERIODO, TEMPORADAS Y MODALES ─────────── */

  /**
   * Aplica un rango rápido de fechas (`hoy`, `7d`, `30d`, `90d`, `todo`) y desactiva
   * cualquier temporada seleccionada previamente.
   *
   * @param {'hoy'|'7d'|'30d'|'90d'|'todo'} preset Clave del rango predefinido.
   * @returns {void}
   */
  function aplicarPreset(preset) {
    setTemporadaId('ninguna');
    if (vistaRanking === 'temporada') setVistaRanking('vistos');
    setPresetPeriodo(preset);
    if (preset === 'hoy') {
      setFechaDesde(hoyMX);
      setFechaHasta(hoyMX);
    } else if (preset === '7d') {
      setFechaDesde(restarDiasMX(6));
      setFechaHasta(hoyMX);
    } else if (preset === '30d') {
      setFechaDesde(restarDiasMX(29));
      setFechaHasta(hoyMX);
    } else if (preset === '90d') {
      setFechaDesde(restarDiasMX(89));
      setFechaHasta(hoyMX);
    } else if (preset === 'todo') {
      setFechaDesde('');
      setFechaHasta('');
    }
  }

  /**
   * Activa una temporada registrada en `tbl_temporadas` ajustando automáticamente el rango
   * global `fechaDesde` / `fechaHasta` a las fechas oficiales de esa edición.
   *
   * @param {string} idSel Identificador de temporada o `'ninguna'` para volver al preset 30d.
   * @returns {void}
   */
  function seleccionarTemporada(idSel) {
    setTemporadaId(idSel);
    if (idSel === 'ninguna') {
      if (vistaRanking === 'temporada') setVistaRanking('vistos');
      aplicarPreset('30d');
      return;
    }
    const found = datos.temporadas.find(t => String(t.id_temporada) === String(idSel));
    if (found) {
      setPresetPeriodo('temporada');
      setFechaDesde(fechaClaveMX(found.fecha_inicio));
      setFechaHasta(fechaClaveMX(found.fecha_fin));
    }
  }

  /**
   * Cierra el modal de gestión de temporadas respetando su animación CSS de salida (220 ms).
   *
   * @param {boolean} [forzar=false] Permite cerrar incluso mientras `guardandoTemporada` cambia.
   * @returns {void}
   */
  function cerrarModalTemporada(forzar = false) {
    if ((!forzar && guardandoTemporada) || cerrandoModalTemp) return;
    setCerrandoModalTemp(true);
    setTimeout(() => {
      setModalTemporada(false);
      setCerrandoModalTemp(false);
    }, 220);
  }

  /**
   * Cierra el panel inspector lateral de cliente/producto con animación suave de salida (220 ms).
   *
   * @returns {void}
   */
  function cerrarInspector() {
    if (cerrandoInspector) return;
    setCerrandoInspector(true);
    setTimeout(() => {
      setInspector(null);
      setCerrandoInspector(false);
    }, 220);
  }

  // Cerrar modal o inspector con Escape usando la misma animación de salida
  useEffect(() => {
    const alEscape = e => {
      if (e.key !== 'Escape') return;
      if (modalTemporada) cerrarModalTemporada(false);
      else if (inspector) cerrarInspector();
    };
    document.addEventListener('keydown', alEscape);
    return () => document.removeEventListener('keydown', alEscape);
  }, [modalTemporada, inspector, guardandoTemporada, cerrandoModalTemp, cerrandoInspector]);

  /**
   * Abre el modal de temporada en modo creación (sin argumentos) o edición (recibiendo una temporada existente).
   *
   * @param {object|null} [edicion=null] Registro de `tbl_temporadas` a editar o `null` para alta nueva.
   * @returns {void}
   */
  function abrirModalNuevaTemporada(edicion = null) {
    setCerrandoModalTemp(false);
    setSerieBaseSeleccionada('__nueva__');
    if (edicion) {
      setClaveEditadaManual(true);
      setFormTemp({
        id_temporada: edicion.id_temporada,
        nombre: edicion.nombre || '',
        clave: edicion.clave || '',
        anio: edicion.anio || new Date().getFullYear(),
        fecha_inicio: fechaClaveMX(edicion.fecha_inicio) || hoyMX,
        fecha_fin: fechaClaveMX(edicion.fecha_fin) || hoyMX,
        meta_ventas: edicion.meta_ventas ? String(edicion.meta_ventas) : '',
        color_hex: COLORES_TEMPORADA.some(c => c.hex === edicion.color_hex) ? edicion.color_hex : '#3C1053',
        descripcion: edicion.descripcion || ''
      });
    } else {
      setClaveEditadaManual(false);
      setFormTemp({
        id_temporada: null,
        nombre: '',
        clave: '',
        anio: new Date().getFullYear(),
        fecha_inicio: hoyMX,
        fecha_fin: sumarDiasYMD(hoyMX, 14),
        meta_ventas: '',
        color_hex: '#3C1053',
        descripcion: ''
      });
    }
    setModalTemporada(true);
  }

  /**
   * Precarga el formulario para crear una nueva edición anual de una serie de temporada
   * existente (reutilizando su `clave` y color para habilitar comparativas interanuales YoY).
   *
   * @param {string} val Clave de serie previa o `'__nueva__'` para iniciar desde cero.
   * @returns {void}
   */
  function seleccionarSerieBase(val) {
    setSerieBaseSeleccionada(val);
    if (val === '__nueva__') {
      setClaveEditadaManual(false);
      setFormTemp(prev => ({
        ...prev,
        nombre: '',
        clave: '',
        anio: new Date().getFullYear(),
        color_hex: '#3C1053'
      }));
      return;
    }
    const serie = seriesTemporadasCreadas.find(s => s.clave === val);
    if (!serie) return;
    const siguienteAnio = Math.max(new Date().getFullYear(), serie.ultimoAnio + 1);
    setClaveEditadaManual(true);
    setFormTemp(prev => ({
      ...prev,
      nombre: `${serie.nombreBase} ${siguienteAnio}`,
      clave: serie.clave,
      anio: siguienteAnio,
      color_hex: serie.color_hex
    }));
  }

  /**
   * Valida y guarda (alta o actualización) una temporada comercial en `tbl_temporadas`,
   * registra el movimiento en `tbl_bitacora_auditoria` y activa de inmediato la temporada en el tablero.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario de temporada.
   * @returns {Promise<void>}
   */
  async function guardarTemporada(e) {
    e.preventDefault();
    const nombreLimpio = formTemp.nombre.trim();
    const claveLimpia = normalizarSlugClave(formTemp.clave || nombreLimpio);
    if (!nombreLimpio || !claveLimpia) return;
    if (formTemp.fecha_fin < formTemp.fecha_inicio) {
      notificarError('Fechas inválidas', 'La fecha de cierre debe ser igual o posterior a la de inicio.');
      return;
    }

    const esEdicion = Boolean(formTemp.id_temporada);
    setGuardandoTemporada(true);
    const payload = {
      nombre: nombreLimpio,
      clave: claveLimpia,
      anio: Number(formTemp.anio || formTemp.fecha_inicio.slice(0, 4) || new Date().getFullYear()),
      fecha_inicio: formTemp.fecha_inicio,
      fecha_fin: formTemp.fecha_fin,
      meta_ventas: Math.max(0, Number(formTemp.meta_ventas || 0)),
      color_hex: formTemp.color_hex || '#3C1053',
      descripcion: formTemp.descripcion.trim() || null,
      creado_por: usuarioActual?.nombre || 'Administrador'
    };

    try {
      let idGuardado = formTemp.id_temporada;
      if (esEdicion) {
        const { error } = await supabase
          .from('tbl_temporadas')
          .update(payload)
          .eq('id_temporada', formTemp.id_temporada);
        if (error) throw error;
      } else {
        const { data: creada, error } = await supabase
          .from('tbl_temporadas')
          .insert([payload])
          .select('id_temporada')
          .single();
        if (error) throw error;
        idGuardado = creada?.id_temporada;
      }

      await registrarAuditoria(supabase, {
        modulo: MODULOS_AUDITORIA.CATALOGO,
        tipo_accion: 'EDICION_BANNER',
        id_referencia: claveLimpia,
        nombre_referencia: nombreLimpio,
        descripcion_cambio: esEdicion
          ? `Actualizó la temporada "${nombreLimpio}" (${payload.fecha_inicio} a ${payload.fecha_fin})`
          : `Registró la temporada "${nombreLimpio}" (${payload.fecha_inicio} a ${payload.fecha_fin})`,
        valor_nuevo: payload.meta_ventas > 0 ? `Meta: ${dineroMX(payload.meta_ventas)}` : 'Sin meta fijada',
        usuario: usuarioActual
      });

      await cargarTodo({ silencioso: true });
      if (idGuardado) {
        setTemporadaId(String(idGuardado));
        setPresetPeriodo('temporada');
        setFechaDesde(payload.fecha_inicio);
        setFechaHasta(payload.fecha_fin);
      }
      cerrarModalTemporada(true);
      notificarExito(
        esEdicion ? 'Temporada actualizada' : 'Temporada registrada',
        `"${nombreLimpio}" ya está activa y disponible para seguimiento.`
      );
    } catch (err) {
      notificarError('No se pudo guardar', err.message);
    } finally {
      setGuardandoTemporada(false);
    }
  }

  /**
   * Elimina una temporada de `tbl_temporadas` sin alterar productos ni historial de pedidos.
   *
   * @param {object} temp Registro de temporada a eliminar.
   * @returns {Promise<void>}
   */
  async function eliminarTemporada(temp) {
    setEliminandoTemp(true);
    try {
      const { error } = await supabase
        .from('tbl_temporadas')
        .delete()
        .eq('id_temporada', temp.id_temporada);
      if (error) throw error;

      if (String(temporadaId) === String(temp.id_temporada)) {
        aplicarPreset('30d');
      }
      await cargarTodo({ silencioso: true });
      notificarExito(
        'Temporada eliminada',
        `Se eliminó "${temp.nombre}". Tus productos y ventas siguen intactos.`
      );
    } catch (err) {
      notificarError('No se pudo eliminar', err.message);
    } finally {
      setEliminandoTemp(false);
    }
  }

  const enRangoPersonalizado = useCallback((isoStr, desde, hasta) => {
    if (!desde && !hasta) return true;
    const f = fechaClaveMX(isoStr);
    if (!f) return false;
    if (desde && f < desde) return false;
    if (hasta && f > hasta) return false;
    return true;
  }, []);

  const enRango = useCallback(
    isoStr => enRangoPersonalizado(isoStr, fechaDesde, fechaHasta),
    [enRangoPersonalizado, fechaDesde, fechaHasta]
  );

  const rangoAnterior = useMemo(() => {
    if (!fechaDesde || !fechaHasta) return null;
    const duracion = diffDiasYMD(fechaDesde, fechaHasta) + 1;
    const finPrev = sumarDiasYMD(fechaDesde, -1);
    const iniPrev = sumarDiasYMD(finPrev, -(duracion - 1));
    return { desde: iniPrev, hasta: finPrev, dias: duracion };
  }, [fechaDesde, fechaHasta]);

  /* ─────────── CÁLCULOS PESTAÑA 1: TIENDA WEB Y PRODUCTOS ─────────── */
  const metricasWeb = useMemo(() => {
    const eventos = datos.eventosWeb.filter(e => enRango(e.fecha_evento));
    const pedidosValidos = datos.pedidos.filter(p => {
      const est = String(p.estado_pedido || '').toLowerCase();
      if (est === 'cancelado' || est === 'rechazado') return false;
      return enRango(p.fecha_pedido || p.created_at);
    });

    const idsPedidosValidos = new Set(pedidosValidos.map(p => p.id_pedido));
    const detallesValidos = datos.detalles.filter(d => idsPedidosValidos.has(d.id_pedido));

    const sesionesTodas = new Map();
    const sesionesProducto = new Set();
    const sesionesCarrito = new Set();
    const sesionesLoginWall = new Set();
    const sesionesCheckout = new Set();

    let clicsWhatsapp = 0;
    let conversionesPinata = 0;
    let conversionesAguinaldo = 0;

    const mapaBusquedasSinRes = new Map();
    const mapaBanners = new Map();
    const mapaWhatsappProd = new Map();

    const mapaHorasWeb = new Map();
    for (let h = 8; h <= 22; h++) mapaHorasWeb.set(h, 0);

    const catalogoPorCod = new Map();
    const catalogoPorId = new Map();
    datos.productos.forEach(p => {
      if (p.codigo_barras) catalogoPorCod.set(String(p.codigo_barras), p);
      catalogoPorId.set(String(p.id_producto), p);
    });

    const tablaProductos = new Map();
    const asegurarProd = ({ cod, idProd, nombre, categoria }) => {
      const clave = String(cod || idProd || nombre || 'sin_ref');
      if (!tablaProductos.has(clave)) {
        const db = (cod && catalogoPorCod.get(String(cod))) || (idProd && catalogoPorId.get(String(idProd))) || null;
        tablaProductos.set(clave, {
          clave,
          id_producto: db?.id_producto || idProd || null,
          codigo: db?.codigo_barras || cod || '—',
          nombre: db?.nombre_dulce || nombre || 'Producto',
          categoria: db?.tbl_categorias?.nombre_categoria || categoria || 'Sin categoría',
          marca: db?.marca && db.marca !== 'Sin marca / Genérico' ? db.marca : 'Sin marca',
          temporadas: Array.isArray(db?.temporadas) ? db.temporadas : [],
          precio: Number(db?.precio_unitario || 0),
          stock: db ? Number(db.stock_web || 0) : null,
          imagen_url: db?.imagen_url || null,
          activo: db ? db.activo !== false && db.publicado_web !== false : true,
          vistas: 0,
          vistasAgotado: 0,
          alCarrito: 0,
          piezasCarrito: 0,
          clicsWa: 0,
          piezasVendidas: 0,
          pedidosConProd: new Set(),
          ingresos: 0
        });
      }
      return tablaProductos.get(clave);
    };

    datos.productos
      .filter(p => p.activo !== false && p.publicado_web !== false)
      .forEach(p => {
        asegurarProd({
          cod: p.codigo_barras,
          idProd: p.id_producto,
          nombre: p.nombre_dulce,
          categoria: p.tbl_categorias?.nombre_categoria
        });
      });

    eventos.forEach(ev => {
      const h = horaMX(ev.fecha_evento);
      if (h !== null && h >= 8 && h <= 22) {
        mapaHorasWeb.set(h, (mapaHorasWeb.get(h) || 0) + 1);
      }

      if (ev.session_id && !sesionesTodas.has(ev.session_id)) {
        sesionesTodas.set(ev.session_id, ev.dispositivo || 'escritorio');
      }

      if (ev.tipo_evento === 'vista_producto') {
        if (ev.session_id) sesionesProducto.add(ev.session_id);
        const item = asegurarProd({
          cod: ev.codigo_barras,
          idProd: ev.id_producto,
          nombre: ev.nombre_producto,
          categoria: ev.categoria
        });
        item.vistas += 1;
        if (ev.valor_texto === 'agotado') item.vistasAgotado += 1;
      } else if (ev.tipo_evento === 'agregar_carrito') {
        if (ev.session_id) sesionesCarrito.add(ev.session_id);
        const item = asegurarProd({
          cod: ev.codigo_barras,
          idProd: ev.id_producto,
          nombre: ev.nombre_producto,
          categoria: ev.categoria
        });
        item.alCarrito += 1;
        item.piezasCarrito += Number(ev.cantidad || 1);
      } else if (ev.tipo_evento === 'checkout_requiere_login') {
        if (ev.session_id) {
          sesionesLoginWall.add(ev.session_id);
          sesionesCheckout.add(ev.session_id);
        }
      } else if (ev.tipo_evento === 'inicio_checkout') {
        if (ev.session_id) sesionesCheckout.add(ev.session_id);
      } else if (ev.tipo_evento === 'busqueda_sin_resultados') {
        const termino = String(ev.valor_texto || '').trim().toLowerCase();
        if (termino) {
          const prev = mapaBusquedasSinRes.get(termino) || {
            termino: ev.valor_texto.trim(),
            veces: 0,
            ultima: ev.fecha_evento
          };
          prev.veces += 1;
          mapaBusquedasSinRes.set(termino, prev);
        }
      } else if (ev.tipo_evento === 'clic_banner') {
        const banner = String(ev.valor_texto || 'Banner').trim();
        mapaBanners.set(banner, (mapaBanners.get(banner) || 0) + 1);
      } else if (ev.tipo_evento === 'clic_whatsapp_cotizar') {
        clicsWhatsapp += 1;
        const nom = ev.nombre_producto || ev.valor_texto || 'Consulta general';
        mapaWhatsappProd.set(nom, (mapaWhatsappProd.get(nom) || 0) + 1);
        if (ev.codigo_barras && ev.codigo_barras !== 'no_encontrado') {
          const item = asegurarProd({
            cod: ev.codigo_barras,
            idProd: ev.id_producto,
            nombre: ev.nombre_producto,
            categoria: ev.categoria
          });
          item.clicsWa += 1;
        }
      } else if (ev.tipo_evento === 'conversion_pinata') {
        if (ev.session_id) sesionesCarrito.add(ev.session_id);
        if (String(ev.valor_texto || '').startsWith('aguinaldos')) conversionesAguinaldo += 1;
        else conversionesPinata += 1;
      }
    });

    detallesValidos.forEach(det => {
      const item = asegurarProd({
        cod: det.codigo_barras,
        idProd: det.id_producto,
        nombre: det.nombre_producto,
        categoria: null
      });
      item.piezasVendidas += Number(det.cantidad || 0);
      item.ingresos += Number(det.subtotal_linea || Number(det.precio_unitario || 0) * Number(det.cantidad || 0));
      item.pedidosConProd.add(det.id_pedido);
    });

    pedidosValidos.forEach(p => {
      const h = horaMX(p.fecha_pedido || p.created_at);
      if (h !== null && h >= 8 && h <= 22) {
        mapaHorasWeb.set(h, (mapaHorasWeb.get(h) || 0) + 1);
      }
    });

    let sesionesMovil = 0;
    sesionesTodas.forEach(disp => {
      if (disp === 'movil') sesionesMovil += 1;
    });
    const totalVisitas = sesionesTodas.size;
    const pctMovil = totalVisitas > 0 ? Math.round((sesionesMovil / totalVisitas) * 100) : 0;

    const totalPedidos = pedidosValidos.length;
    const ventasTotales = pedidosValidos.reduce((acc, p) => acc + Number(p.total || 0), 0);
    const tasaConversion = totalVisitas > 0 ? Number(((totalPedidos / totalVisitas) * 100).toFixed(1)) : 0;

    const listaProductos = Array.from(tablaProductos.values()).map(p => ({
      ...p,
      pedidosCount: p.pedidosConProd.size,
      convPct: p.vistas > 0 ? Number(((p.pedidosConProd.size / p.vistas) * 100).toFixed(1)) : 0
    }));

    const mapaCategorias = new Map();
    const mapaMarcas = new Map();

    listaProductos.forEach(p => {
      if (p.vistas === 0 && p.piezasVendidas === 0 && p.alCarrito === 0) return;

      const cCur = mapaCategorias.get(p.categoria) || { categoria: p.categoria, vistas: 0, piezas: 0, ingresos: 0 };
      cCur.vistas += p.vistas;
      cCur.piezas += p.piezasVendidas;
      cCur.ingresos += p.ingresos;
      mapaCategorias.set(p.categoria, cCur);

      const mCur = mapaMarcas.get(p.marca) || { marca: p.marca, vistas: 0, piezas: 0, ingresos: 0 };
      mCur.vistas += p.vistas;
      mCur.piezas += p.piezasVendidas;
      mCur.ingresos += p.ingresos;
      mapaMarcas.set(p.marca, mCur);
    });

    const categoriasLista = Array.from(mapaCategorias.values()).sort(
      (a, b) => b.ingresos - a.ingresos || b.vistas - a.vistas
    );
    const marcasLista = Array.from(mapaMarcas.values()).sort(
      (a, b) => b.ingresos - a.ingresos || b.vistas - a.vistas
    );

    const mapaSucursales = new Map();
    pedidosValidos.forEach(p => {
      const esSuc = String(p.tipo_entrega || '').toLowerCase() === 'sucursal';
      const nombreDestino = esSuc
        ? `Sucursal ${p.sucursal_recoleccion || 'Sin asignar'}`
        : 'Envío a Domicilio (Puebla)';
      const cur = mapaSucursales.get(nombreDestino) || {
        nombre: nombreDestino,
        esDomicilio: !esSuc,
        pedidos: 0,
        monto: 0
      };
      cur.pedidos += 1;
      cur.monto += Number(p.total || 0);
      mapaSucursales.set(nombreDestino, cur);
    });
    const sucursalesLista = Array.from(mapaSucursales.values()).sort(
      (a, b) => b.monto - a.monto || b.pedidos - a.pedidos
    );

    const horasRaw = Array.from(mapaHorasWeb.entries()).map(([hora, total]) => ({
      hora,
      etiqueta: `${String(hora).padStart(2, '0')}h`,
      total
    }));
    const maxHoraWeb = Math.max(...horasRaw.map(h => h.total), 1);
    const horasWebLista = horasRaw.map(h => ({
      ...h,
      esPico: h.total > 0 && h.total === maxHoraWeb
    }));

    const vistasAgotadosTotal = listaProductos.reduce((acc, p) => acc + p.vistasAgotado, 0);
    const busquedasSinResLista = Array.from(mapaBusquedasSinRes.values()).sort((a, b) => b.veces - a.veces);
    const bannersLista = Array.from(mapaBanners.entries())
      .map(([nombre, clics]) => ({ nombre, clics }))
      .sort((a, b) => b.clics - a.clics);
    const waLista = Array.from(mapaWhatsappProd.entries())
      .map(([nombre, clics]) => ({ nombre, clics }))
      .sort((a, b) => b.clics - a.clics);

    return {
      totalVisitas,
      sesionesMovil,
      pctMovil,
      vieronProducto: sesionesProducto.size,
      agregaronCarrito: sesionesCarrito.size,
      pasaronLoginWall: sesionesLoginWall.size,
      iniciaronCheckout: sesionesCheckout.size,
      totalPedidos,
      ventasTotales,
      tasaConversion,
      clicsWhatsapp,
      conversionesPinata,
      conversionesAguinaldo,
      vistasAgotadosTotal,
      totalBusquedasSinRes: busquedasSinResLista.reduce((acc, b) => acc + b.veces, 0),
      busquedasSinResLista,
      bannersLista,
      waLista,
      listaProductos,
      categoriasLista,
      marcasLista,
      sucursalesLista,
      horasWebLista,
      maxHoraWeb
    };
  }, [datos.eventosWeb, datos.pedidos, datos.detalles, datos.productos, enRango]);

  /* ─────────── CÁLCULOS DE TEMPORADA ACTIVA (YoY O 1.ª EDICIÓN) ─────────── */
  const metricasTemporada = useMemo(() => {
    if (!temporadaActiva) return null;

    const claveNorm = normalizarSlugClave(temporadaActiva.clave);
    const prodsTemporada = metricasWeb.listaProductos.filter(
      p => Array.isArray(p.temporadas) && p.temporadas.some(t => normalizarSlugClave(t) === claveNorm)
    );

    const ventasProductosTemporada = prodsTemporada.reduce((acc, p) => acc + Number(p.ingresos || 0), 0);
    const piezasVendidasTemporada = prodsTemporada.reduce((acc, p) => acc + Number(p.piezasVendidas || 0), 0);
    const vistasTemporada = prodsTemporada.reduce((acc, p) => acc + Number(p.vistas || 0), 0);
    const stockRemanente = prodsTemporada.reduce((acc, p) => acc + Math.max(0, Number(p.stock || 0)), 0);
    const skusAgotadosTemporada = prodsTemporada.filter(p => p.stock !== null && p.stock <= 0).length;

    const pctParticipacion =
      metricasWeb.ventasTotales > 0
        ? Math.round((ventasProductosTemporada / metricasWeb.ventasTotales) * 100)
        : 0;

    const meta = Number(temporadaActiva.meta_ventas || 0);
    const avanceMetaPct = meta > 0 ? Math.min(999, Math.round((metricasWeb.ventasTotales / meta) * 100)) : 0;

    const edicionAnterior = datos.temporadas
      .filter(
        t =>
          normalizarSlugClave(t.clave) === claveNorm &&
          Number(t.anio) < Number(temporadaActiva.anio)
      )
      .sort((a, b) => Number(b.anio) - Number(a.anio))[0] || null;

    const calcularVentasEnRango = (dIni, dFin) => {
      const peds = datos.pedidos.filter(p => {
        const est = String(p.estado_pedido || '').toLowerCase();
        if (est === 'cancelado' || est === 'rechazado') return false;
        return enRangoPersonalizado(p.fecha_pedido || p.created_at, dIni, dFin);
      });
      return {
        pedidos: peds.length,
        ventas: peds.reduce((acc, p) => acc + Number(p.total || 0), 0)
      };
    };

    let refVentas = 0;
    let refPedidos = 0;
    let detalleComparativa = '';
    const esPrimeraEdicion = !edicionAnterior;

    if (edicionAnterior) {
      const ref = calcularVentasEnRango(
        fechaClaveMX(edicionAnterior.fecha_inicio),
        fechaClaveMX(edicionAnterior.fecha_fin)
      );
      refVentas = ref.ventas;
      refPedidos = ref.pedidos;
      detalleComparativa = `${edicionAnterior.nombre}: ${dineroMX(refVentas)} (${refPedidos} ped.)`;
    } else if (rangoAnterior) {
      const ref = calcularVentasEnRango(rangoAnterior.desde, rangoAnterior.hasta);
      refVentas = ref.ventas;
      refPedidos = ref.pedidos;
      detalleComparativa = `${rangoAnterior.dias} días previos: ${dineroMX(refVentas)} (${refPedidos} ped.)`;
    }

    const delta = calcularDelta(metricasWeb.ventasTotales, refVentas);

    return {
      esPrimeraEdicion,
      edicionAnteriorNombre: edicionAnterior?.nombre || null,
      totalSkusTemporada: prodsTemporada.length,
      skusAgotadosTemporada,
      stockRemanente,
      ventasProductosTemporada,
      piezasVendidasTemporada,
      vistasTemporada,
      pctParticipacion,
      avanceMetaPct,
      variacionVentasTexto: delta ? delta.texto : 'Sin referencia',
      variacionSube: delta ? delta.sube : true,
      detalleComparativa
    };
  }, [temporadaActiva, metricasWeb, datos.temporadas, datos.pedidos, enRangoPersonalizado, rangoAnterior]);

  const rankingFiltrado = useMemo(() => {
    let base = metricasWeb.listaProductos;

    if (busquedaProd.trim()) {
      const q = busquedaProd.trim().toLowerCase();
      base = base.filter(p => `${p.codigo} ${p.nombre} ${p.categoria} ${p.marca}`.toLowerCase().includes(q));
    }

    if (vistaRanking === 'temporada' && temporadaActiva) {
      const claveNorm = normalizarSlugClave(temporadaActiva.clave);
      return [...base]
        .filter(p => Array.isArray(p.temporadas) && p.temporadas.some(t => normalizarSlugClave(t) === claveNorm))
        .sort((a, b) => b.ingresos - a.ingresos || b.vistas - a.vistas)
        .slice(0, 40);
    }

    if (vistaRanking === 'vistos') {
      return [...base]
        .filter(p => p.vistas > 0 || p.alCarrito > 0)
        .sort((a, b) => b.vistas - a.vistas || b.alCarrito - a.alCarrito)
        .slice(0, 30);
    }
    if (vistaRanking === 'comprados') {
      return [...base]
        .filter(p => p.piezasVendidas > 0)
        .sort((a, b) => b.piezasVendidas - a.piezasVendidas || b.ingresos - a.ingresos)
        .slice(0, 30);
    }
    if (vistaRanking === 'oportunidades') {
      return [...base]
        .filter(p => p.vistas > 0 && p.piezasVendidas === 0 && (p.stock === null || p.stock > 0))
        .sort((a, b) => b.vistas - a.vistas)
        .slice(0, 30);
    }
    return [...base]
      .filter(p => p.stock !== null && p.stock <= 0 && (p.vistas > 0 || p.vistasAgotado > 0))
      .sort((a, b) => b.vistas - a.vistas)
      .slice(0, 30);
  }, [metricasWeb.listaProductos, vistaRanking, busquedaProd, temporadaActiva]);

  /* ─────────── CÁLCULOS PESTAÑA 2: CLIENTES Y COMPRAS ─────────── */
  const analiticaClientes = useMemo(() => {
    const pedidosValidos = datos.pedidos.filter(p => {
      const est = String(p.estado_pedido || '').toLowerCase();
      return est !== 'cancelado' && est !== 'rechazado';
    });

    const detallesPorPedido = new Map();
    const piezasPorPedido = new Map();
    datos.detalles.forEach(d => {
      piezasPorPedido.set(d.id_pedido, (piezasPorPedido.get(d.id_pedido) || 0) + Number(d.cantidad || 0));
      const arr = detallesPorPedido.get(d.id_pedido) || [];
      arr.push(d);
      detallesPorPedido.set(d.id_pedido, arr);
    });

    const statsPorId = new Map();
    const statsPorCorreo = new Map();

    const sumarStats = (mapa, clave, ped, pzas, dets) => {
      if (!clave) return;
      const cur = mapa.get(clave) || {
        pedidos: 0,
        piezas: 0,
        gasto: 0,
        ultimaCompra: null,
        sucursales: new Map(),
        historialPedidos: [],
        dulcesFavoritos: new Map()
      };
      cur.pedidos += 1;
      cur.piezas += pzas;
      cur.gasto += Number(ped.total || 0);
      cur.historialPedidos.push(ped);

      dets.forEach(d => {
        const nom = d.nombre_producto || d.codigo_barras || 'Producto';
        cur.dulcesFavoritos.set(nom, (cur.dulcesFavoritos.get(nom) || 0) + Number(d.cantidad || 0));
      });

      const fechaPed = ped.fecha_pedido || ped.created_at;
      if (fechaPed && (!cur.ultimaCompra || new Date(fechaPed) > new Date(cur.ultimaCompra))) {
        cur.ultimaCompra = fechaPed;
      }
      if (ped.sucursal_recoleccion) {
        cur.sucursales.set(ped.sucursal_recoleccion, (cur.sucursales.get(ped.sucursal_recoleccion) || 0) + 1);
      }
      mapa.set(clave, cur);
    };

    pedidosValidos.forEach(ped => {
      const pzas = piezasPorPedido.get(ped.id_pedido) || 0;
      const dets = detallesPorPedido.get(ped.id_pedido) || [];
      if (ped.id_cliente) sumarStats(statsPorId, String(ped.id_cliente), ped, pzas, dets);
      const mail = normalizarCorreo(ped.cliente_correo);
      if (mail) sumarStats(statsPorCorreo, mail, ped, pzas, dets);
    });

    const hace30Dias = ahoraMs - 30 * 24 * 60 * 60 * 1000;

    const lista = datos.clientes.map(cli => {
      const mail = normalizarCorreo(cli.correo);
      const st = statsPorId.get(String(cli.id_cliente)) || statsPorCorreo.get(mail) || {
        pedidos: 0,
        piezas: 0,
        gasto: 0,
        ultimaCompra: null,
        sucursales: new Map(),
        historialPedidos: [],
        dulcesFavoritos: new Map()
      };

      const fechaRegistro = cli.created_at || cli.fecha_registro || null;
      let sucursalTop = cli.sucursal_preferida || '';
      if (!sucursalTop && st.sucursales.size > 0) {
        sucursalTop = Array.from(st.sucursales.entries()).sort((a, b) => b[1] - a[1])[0][0];
      }

      const esVip = st.pedidos >= 3 || st.piezas >= 15 || st.gasto >= 1000;
      const esDormido = st.pedidos > 0 && st.ultimaCompra && new Date(st.ultimaCompra).getTime() < hace30Dias;
      const segmentoLabel = esVip
        ? 'VIP'
        : esDormido
        ? 'Inactivo (+30d)'
        : st.pedidos >= 2
        ? 'Recurrente'
        : st.pedidos === 1
        ? 'Comprador'
        : 'Prospecto';

      const favoritos = Array.from(st.dulcesFavoritos.entries())
        .map(([nombre, piezas]) => ({ nombre, piezas }))
        .sort((a, b) => b.piezas - a.piezas)
        .slice(0, 6);

      return {
        id_cliente: cli.id_cliente,
        nombre: cli.nombre_completo || cli.correo || 'Cliente',
        correo: cli.correo || '',
        telefono: cli.telefono || '',
        acepta_promos_wa: Boolean(cli.acepta_promos_wa),
        sucursal: sucursalTop || 'Domicilio / Sin definir',
        fecha_registro: fechaRegistro,
        pedidos: st.pedidos,
        piezas: st.piezas,
        gasto: Number(st.gasto.toFixed(2)),
        ultima_compra: st.ultimaCompra,
        esVip,
        esDormido,
        segmentoLabel,
        favoritos,
        historialPedidos: st.historialPedidos.slice(0, 8)
      };
    });

    const totalRegistrados = lista.length;
    const nuevosEnPeriodo = lista.filter(c => c.fecha_registro && enRango(c.fecha_registro)).length;
    const conCompras = lista.filter(c => c.pedidos > 0);
    const totalVip = lista.filter(c => c.esVip).length;
    const totalDormidos = lista.filter(c => c.esDormido).length;
    const conPromosWa = lista.filter(c => c.acepta_promos_wa).length;
    const gastoTotalClientes = conCompras.reduce((acc, c) => acc + c.gasto, 0);
    const ticketMedioCliente = conCompras.length > 0 ? gastoTotalClientes / conCompras.length : 0;

    return {
      lista,
      totalRegistrados,
      nuevosEnPeriodo,
      totalCompradores: conCompras.length,
      totalVip,
      totalDormidos,
      tasaCompradores: totalRegistrados > 0 ? Math.round((conCompras.length / totalRegistrados) * 100) : 0,
      conPromosWa,
      ticketMedioCliente
    };
  }, [ahoraMs, datos.clientes, datos.pedidos, datos.detalles, enRango]);

  const clientesFiltrados = useMemo(() => {
    const minP = minPiezas === '' ? 0 : Math.max(0, Number(minPiezas || 0));

    return analiticaClientes.lista
      .filter(c => {
        if (soloRegEnPeriodo && (!c.fecha_registro || !enRango(c.fecha_registro))) return false;
        if (minP > 0 && c.piezas < minP) return false;

        if (filtroCompraCliente === 'con_compras' && c.pedidos === 0) return false;
        if (filtroCompraCliente === 'sin_compras' && c.pedidos > 0) return false;
        if (filtroCompraCliente === 'recurrentes' && c.pedidos < 2) return false;
        if (filtroCompraCliente === 'vip' && !c.esVip) return false;
        if (filtroCompraCliente === 'dormidos' && !c.esDormido) return false;

        if (filtroWaCliente === 'si' && !c.acepta_promos_wa) return false;
        if (filtroWaCliente === 'no' && c.acepta_promos_wa) return false;

        if (busquedaCliente.trim()) {
          const q = busquedaCliente.trim().toLowerCase();
          const heno = `${c.nombre} ${c.correo} ${c.telefono} ${c.sucursal}`.toLowerCase();
          if (!heno.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (ordenClientes === 'gasto_desc') return b.gasto - a.gasto || b.piezas - a.piezas;
        if (ordenClientes === 'pedidos_desc') return b.pedidos - a.pedidos || b.gasto - a.gasto;
        if (ordenClientes === 'recientes') {
          return new Date(b.fecha_registro || 0).getTime() - new Date(a.fecha_registro || 0).getTime();
        }
        return b.piezas - a.piezas || b.gasto - a.gasto;
      });
  }, [
    analiticaClientes.lista,
    soloRegEnPeriodo,
    minPiezas,
    filtroCompraCliente,
    filtroWaCliente,
    busquedaCliente,
    ordenClientes,
    enRango
  ]);

  /* ─────────── CÁLCULOS PESTAÑA 3: OPERACIÓN Y EQUIPO (ERP) ─────────── */
  const analiticaErp = useMemo(() => {
    const logs = datos.bitacora.filter(l => enRango(l.fecha_registro));
    const pedidosPeriodo = datos.pedidos.filter(p => {
      const est = String(p.estado_pedido || '').toLowerCase();
      if (est === 'cancelado' || est === 'rechazado') return false;
      return enRango(p.fecha_pedido || p.created_at);
    });

    const intentosFallidos = logs.filter(l => l.tipo_accion === 'INTENTO_FALLIDO').length;

    const mapaModulos = new Map();
    const mapaHoras = new Map();
    for (let h = 8; h <= 20; h++) mapaHoras.set(h, 0);

    const mapaEquipo = new Map();
    datos.perfiles.forEach(p => {
      const clave = normalizarCorreo(p.email) || String(p.id_usuario);
      mapaEquipo.set(clave, {
        clave,
        nombre: p.nombre_completo || p.email,
        correo: p.email || '',
        rol: p.rol || 'colaborador',
        rolEtiqueta: ETIQUETA_ROL[p.rol] || p.rol || 'Colaborador',
        activo: p.activo !== false,
        inicios: 0,
        cambiosCatalogo: 0,
        cambiosOperacion: 0,
        totalAcciones: 0,
        diasActivos: new Set(),
        ultimaActividad: null
      });
    });

    logs.forEach(reg => {
      const mod = reg.modulo || 'General';
      mapaModulos.set(mod, (mapaModulos.get(mod) || 0) + 1);

      const h = horaMX(reg.fecha_registro);
      if (h !== null && h >= 8 && h <= 20) {
        mapaHoras.set(h, (mapaHoras.get(h) || 0) + 1);
      }

      if (reg.tipo_accion === 'INTENTO_FALLIDO') return;

      const clave = normalizarCorreo(reg.usuario_correo) || String(reg.usuario_nombre || 'Sistema');
      if (!mapaEquipo.has(clave)) {
        mapaEquipo.set(clave, {
          clave,
          nombre: reg.usuario_nombre || 'Colaborador',
          correo: reg.usuario_correo || '',
          rol: reg.usuario_rol || 'admin',
          rolEtiqueta: ETIQUETA_ROL[reg.usuario_rol] || reg.usuario_rol || 'Admin',
          activo: true,
          inicios: 0,
          cambiosCatalogo: 0,
          cambiosOperacion: 0,
          totalAcciones: 0,
          diasActivos: new Set(),
          ultimaActividad: null
        });
      }

      const colab = mapaEquipo.get(clave);
      colab.totalAcciones += 1;
      if (reg.tipo_accion === 'INICIO_SESION') colab.inicios += 1;
      else if (mod === 'Catálogo y Precios') colab.cambiosCatalogo += 1;
      else if (mod !== 'Accesos y Seguridad') colab.cambiosOperacion += 1;

      const dKey = fechaClaveMX(reg.fecha_registro);
      if (dKey) colab.diasActivos.add(dKey);
      if (!colab.ultimaActividad || new Date(reg.fecha_registro) > new Date(colab.ultimaActividad)) {
        colab.ultimaActividad = reg.fecha_registro;
      }
    });

    const equipoLista = Array.from(mapaEquipo.values())
      .map(c => ({ ...c, diasActivosCount: c.diasActivos.size }))
      .sort((a, b) => b.totalAcciones - a.totalAcciones);

    const colaboradoresConActividad = equipoLista.filter(c => c.totalAcciones > 0).length;

    const modulosLista = Array.from(mapaModulos.entries())
      .map(([modulo, total]) => ({ modulo, total }))
      .sort((a, b) => b.total - a.total);
    const maxModulo = Math.max(...modulosLista.map(m => m.total), 1);

    const horasLista = Array.from(mapaHoras.entries()).map(([hora, total]) => ({
      hora,
      etiqueta: `${String(hora).padStart(2, '0')}h`,
      total
    }));
    const maxHora = Math.max(...horasLista.map(h => h.total), 1);

    const mismoDia = pedidosPeriodo.filter(p => p.turno_surtido !== 'siguiente_dia').length;
    const siguienteDia = pedidosPeriodo.length - mismoDia;
    const entregados = pedidosPeriodo.filter(p => {
      const e = String(p.estado_pedido || '').toLowerCase();
      return e === 'entregado' || e === 'completado';
    }).length;
    const tasaEntrega = pedidosPeriodo.length > 0 ? Math.round((entregados / pedidosPeriodo.length) * 100) : 0;

    const activosCat = datos.productos.filter(p => p.activo !== false);
    const pubCat = activosCat.filter(p => p.publicado_web !== false).length;
    const borrCat = activosCat.length - pubCat;

    return {
      totalMovimientos: logs.length,
      colaboradoresConActividad,
      intentosFallidos,
      equipoLista,
      modulosLista,
      maxModulo,
      horasLista,
      maxHora,
      pedidosPeriodo: pedidosPeriodo.length,
      mismoDia,
      siguienteDia,
      entregados,
      tasaEntrega,
      pubCat,
      borrCat
    };
  }, [datos.bitacora, datos.perfiles, datos.pedidos, datos.productos, enRango]);

  /* ─────────── COMPARATIVA VS PERIODO ANTERIOR ─────────── */
  const variaciones = useMemo(() => {
    if (!rangoAnterior) return {};
    const { desde, hasta } = rangoAnterior;

    const evPrev = datos.eventosWeb.filter(e => enRangoPersonalizado(e.fecha_evento, desde, hasta));
    const visitasPrev = new Set(evPrev.map(e => e.session_id).filter(Boolean)).size;

    const pedsPrev = datos.pedidos.filter(p => {
      const est = String(p.estado_pedido || '').toLowerCase();
      if (est === 'cancelado' || est === 'rechazado') return false;
      return enRangoPersonalizado(p.fecha_pedido || p.created_at, desde, hasta);
    });
    const ventasPrev = pedsPrev.reduce((acc, p) => acc + Number(p.total || 0), 0);

    const cliPrev = datos.clientes.filter(c =>
      enRangoPersonalizado(c.created_at || c.fecha_registro, desde, hasta)
    ).length;

    const movPrev = datos.bitacora.filter(l => enRangoPersonalizado(l.fecha_registro, desde, hasta)).length;

    return {
      visitas: calcularDelta(metricasWeb.totalVisitas, visitasPrev),
      ventas: calcularDelta(metricasWeb.ventasTotales, ventasPrev),
      pedidos: calcularDelta(metricasWeb.totalPedidos, pedsPrev.length),
      clientesNuevos: calcularDelta(analiticaClientes.nuevosEnPeriodo, cliPrev),
      movimientos: calcularDelta(analiticaErp.totalMovimientos, movPrev)
    };
  }, [
    rangoAnterior,
    datos.eventosWeb,
    datos.pedidos,
    datos.clientes,
    datos.bitacora,
    enRangoPersonalizado,
    metricasWeb.totalVisitas,
    metricasWeb.ventasTotales,
    metricasWeb.totalPedidos,
    analiticaClientes.nuevosEnPeriodo,
    analiticaErp.totalMovimientos
  ]);

  const periodoTexto = useMemo(() => {
    if (temporadaActiva) return `${temporadaActiva.nombre} (${fechaDesde} al ${fechaHasta})`;
    if (!fechaDesde && !fechaHasta) return 'Histórico completo';
    if (fechaDesde === fechaHasta) return `Día ${fechaDesde}`;
    return `${fechaDesde || 'Inicio'} al ${fechaHasta || hoyMX}`;
  }, [temporadaActiva, fechaDesde, fechaHasta, hoyMX]);

  /* ─────────── EXPORTACIÓN EJECUTIVA (EXCEL Y PDF) ─────────── */

  /**
   * Invoca el generador de Excel corporativo (`exportarMetricasExcel`) ya sea para el
   * reporte ejecutivo completo (4 hojas) o para la pestaña actualmente visible.
   *
   * @param {'completo'|'web'|'clientes'|'erp'} modoExport Alcance de hojas a exportar.
   * @returns {Promise<void>}
   */
  async function manejarExportarExcel(modoExport) {
    setMenuExcelAbierto(false);
    setExportandoExcel(true);
    try {
      await exportarMetricasExcel({
        modo: modoExport,
        periodoTexto,
        responsable: usuarioActual?.nombre || 'Administrador',
        temporadaActiva,
        metricasWeb,
        analiticaClientes,
        clientesFiltrados,
        analiticaErp,
        metricasTemporada
      });
      notificarExito(
        'Excel descargado',
        modoExport === 'completo'
          ? 'Se generó el Reporte Ejecutivo Completo con 4 hojas.'
          : 'Se exportó la vista actual con formato corporativo.'
      );
    } catch (err) {
      notificarError('Error al generar Excel', err.message);
    } finally {
      setExportandoExcel(false);
    }
  }

  /**
   * Abre la vista imprimible del Informe Ejecutivo PDF (`exportarMetricasPdf`) con los
   * indicadores, comparativas y resumen de temporada del rango activo.
   *
   * @returns {void}
   */
  function manejarExportarPdf() {
    exportarMetricasPdf({
      periodoTexto,
      responsable: usuarioActual?.nombre || 'Administrador',
      temporadaActiva,
      metricasTemporada,
      metricasWeb,
      analiticaClientes,
      analiticaErp,
      variaciones
    });
    notificarInfo('Informe PDF listo', 'Elige "Guardar como PDF" en la vista de impresión.');
  }

  if (verificandoAcceso) {
    return (
      <div className="erp-card" style={{ textAlign: 'center', padding: 48, color: 'var(--texto-2)' }}>
        Verificando permisos de administrador...
      </div>
    );
  }

  if (usuarioActual?.rol !== 'admin') {
    return (
      <div className="erp-card erp-anim-1" style={{ textAlign: 'center', padding: 48, maxWidth: 520, margin: '40px auto' }}>
        <div style={{ width: 52, height: 52, borderRadius: 14, background: '#FDECE8', color: '#C8320A', display: 'grid', placeItems: 'center', margin: '0 auto 14px' }}>
          <ErpIcon name="lock" size={24} />
        </div>
        <h2 style={{ fontSize: 18, fontWeight: 800, marginBottom: 6 }}>Acceso exclusivo para Dirección</h2>
        <p style={{ fontSize: 13.5, color: 'var(--texto-2)', marginBottom: 18 }}>
          El módulo de Métricas de SIGE Candy solo está disponible para el perfil de Administrador.
        </p>
        <Link href="/dashboard" className="erp-btn erp-btn--primario">
          Volver al Panel Ejecutivo
        </Link>
      </div>
    );
  }

  // Embudo en escala sobria corporativa (Uva -> Rosa Candy)
  const baseEmbudo = Math.max(metricasWeb.totalVisitas, 1);
  const etapasEmbudo = [
    {
      titulo: '1. Visitas a la tienda',
      valor: metricasWeb.totalVisitas,
      pct: metricasWeb.totalVisitas > 0 ? 100 : 0,
      color: '#2E0B40',
      nota: `${metricasWeb.pctMovil}% desde celular`
    },
    {
      titulo: '2. Vieron detalle de producto',
      valor: metricasWeb.vieronProducto,
      pct: Math.min(100, Math.round((metricasWeb.vieronProducto / baseEmbudo) * 100)),
      color: '#531870',
      nota: 'Abrieron ficha de producto'
    },
    {
      titulo: '3. Agregaron al carrito / piñata',
      valor: metricasWeb.agregaronCarrito,
      pct: Math.min(100, Math.round((metricasWeb.agregaronCarrito / baseEmbudo) * 100)),
      color: '#801B7D',
      nota: 'Intención directa de compra'
    },
    {
      titulo: '4. Llegaron a finalizar compra',
      valor: metricasWeb.iniciaronCheckout,
      pct: Math.min(100, Math.round((metricasWeb.iniciaronCheckout / baseEmbudo) * 100)),
      color: '#B81185',
      nota:
        metricasWeb.pasaronLoginWall > 0
          ? `${metricasWeb.pasaronLoginWall} pasaron por aviso de registro`
          : 'Entraron directo con sesión'
    },
    {
      titulo: '5. Pedidos concretados',
      valor: metricasWeb.totalPedidos,
      pct: Math.min(100, Math.round((metricasWeb.totalPedidos / baseEmbudo) * 100)),
      color: '#EC008C',
      nota: dineroMX(metricasWeb.ventasTotales)
    }
  ];

  const listaDesgloseWeb =
    tabDesgloseWeb === 'categorias'
      ? metricasWeb.categoriasLista.map(c => ({
          titulo: c.categoria,
          ingresos: c.ingresos,
          actividad: c.vistas,
          secundario: `${pluralizar(c.vistas, 'vista', 'vistas')} · ${pluralizar(c.piezas, 'pza', 'pzas')}`
        }))
      : tabDesgloseWeb === 'marcas'
      ? metricasWeb.marcasLista.map(m => ({
          titulo: m.marca,
          ingresos: m.ingresos,
          actividad: m.vistas,
          secundario: `${pluralizar(m.vistas, 'vista', 'vistas')} · ${pluralizar(m.piezas, 'pza', 'pzas')}`
        }))
      : metricasWeb.sucursalesLista.map(s => ({
          titulo: s.nombre,
          ingresos: s.monto,
          actividad: s.pedidos,
          secundario: pluralizar(s.pedidos, 'pedido', 'pedidos')
        }));

  // Por qué: si aún no hay ventas ($0), la barra escala proporcionalmente a vistas/pedidos
  // para reflejar demanda real; si un rubro tiene 0 vistas/pedidos (ej. Paletas), muestra 0%.
  const hayIngresosDesglose = listaDesgloseWeb.some(x => x.ingresos > 0);
  const maxDesgloseWeb = hayIngresosDesglose
    ? Math.max(...listaDesgloseWeb.map(x => x.ingresos || 0), 1)
    : Math.max(...listaDesgloseWeb.map(x => x.actividad || 0), 1);

  const totalInteraccionesWaPinata =
    metricasWeb.clicsWhatsapp + metricasWeb.conversionesPinata + metricasWeb.conversionesAguinaldo;

  return (
    <div className="met-root">
      <style>{`
        /* ── Sistema corporativo --erp-* y animaciones GPU para /metricas ── */
        .met-root {
          display: flex;
          flex-direction: column;
          gap: 16px;
        }
        @keyframes metFadeUp {
          from { opacity: 0; transform: translateY(6px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes metViewSwap {
          from { opacity: 0; transform: translateY(4px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes metGrowX {
          from { transform: scaleX(0); }
          to   { transform: scaleX(var(--bar-scale, 1)); }
        }
        @keyframes metGrowY {
          from { transform: scaleY(0); }
          to   { transform: scaleY(var(--bar-y, 1)); }
        }
        @keyframes metSpin {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }
        .met-stagger-1 { animation: metFadeUp 240ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) both; }
        .met-stagger-2 { animation: metFadeUp 240ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) 35ms both; }
        .met-stagger-3 { animation: metFadeUp 240ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) 70ms both; }
        .met-view-swap {
          animation: metViewSwap 180ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) both;
        }
        .met-spin {
          display: inline-flex;
          animation: metSpin 680ms linear infinite;
        }
        .met-num {
          font-variant-numeric: tabular-nums;
        }
        .met-chev {
          transition: transform 180ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1));
          flex-shrink: 0;
        }

        /* Cabecera horizontal equilibrada (1 fila en desktop) */
        .met-header {
          position: relative;
          z-index: 25;
          display: flex;
          align-items: flex-end;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 14px 20px;
          padding-bottom: 14px;
          border-bottom: 1px solid var(--erp-border, #EAE6F0);
        }
        .met-header__left {
          min-width: 0;
          flex: 1 1 360px;
        }
        .met-header__title-row {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 10px;
        }
        .met-header__title {
          font-size: 22px;
          font-weight: 800;
          letter-spacing: -0.02em;
          color: var(--erp-text, #181222);
          margin: 0;
          line-height: 1.2;
        }
        .met-header__sub {
          font-size: 13px;
          color: var(--erp-text-muted, #847A94);
          margin: 4px 0 0;
          line-height: 1.45;
        }
        .met-sync-chip {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 3px 10px;
          border-radius: 999px;
          border: 1px solid var(--erp-border, #EAE6F0);
          background: var(--erp-surface, #FFFFFF);
          color: var(--erp-text-2, #5A4F6B);
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          transition: border-color 160ms var(--erp-ease), background-color 160ms var(--erp-ease);
        }
        .met-sync-chip:hover {
          border-color: var(--erp-border-strong, #D8CDE6);
          background: var(--erp-surface-subtle, #FAF9FC);
        }
        .met-sync-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: #10B981;
          flex-shrink: 0;
        }
        .met-sync-chip.pausado .met-sync-dot {
          background: #9D93A8;
        }
        .met-header__actions {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 8px;
          flex-shrink: 0;
        }

        /* Botones píldora corporativos */
        .met-btn-pill {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 8.5px 15px;
          border-radius: 999px;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
          text-decoration: none;
          white-space: nowrap;
          border: 1px solid var(--erp-border, #EAE6F0);
          background: var(--erp-surface, #FFFFFF);
          color: var(--erp-text, #181222);
          box-shadow: var(--erp-shadow-card);
          transition: background-color 170ms var(--erp-ease), border-color 170ms var(--erp-ease), transform 170ms var(--erp-ease), box-shadow 170ms var(--erp-ease);
        }
        .met-btn-pill:hover:not(:disabled) {
          background: var(--erp-surface-subtle, #FAF9FC);
          border-color: var(--erp-border-strong, #D8CDE6);
          box-shadow: var(--erp-shadow-card-hover);
          transform: translateY(-1px);
        }
        .met-btn-pill:active:not(:disabled) {
          transform: translateY(0) scale(0.97);
        }
        .met-btn-pill:disabled {
          opacity: 0.65;
          cursor: default;
        }
        .met-btn-pill--primary {
          background: var(--erp-magenta, #EC008C);
          border-color: transparent;
          color: #FFFFFF;
        }
        .met-btn-pill--primary:hover:not(:disabled) {
          background: var(--erp-magenta-hover, #D6007F);
          border-color: transparent;
          box-shadow: 0 10px 20px -8px rgba(236, 0, 140, 0.55);
        }
        .met-btn-pill--sm {
          padding: 7px 13px;
          font-size: 12px;
        }

        /* Controles segmentados en píldora (999px) */
        .met-pills {
          display: inline-flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 3px;
          padding: 3px;
          border-radius: 999px;
          background: #F3F0F7;
          border: 1px solid var(--erp-border, #EAE6F0);
        }
        .met-pill {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          border: none;
          background: transparent;
          color: var(--erp-text-2, #5A4F6B);
          font-size: 12px;
          font-weight: 600;
          padding: 6px 13px;
          border-radius: 999px;
          cursor: pointer;
          white-space: nowrap;
          transition: background-color 200ms var(--erp-ease), color 200ms var(--erp-ease), box-shadow 200ms var(--erp-ease), transform 160ms var(--erp-ease);
        }
        .met-pill:hover:not(.activo) {
          color: var(--erp-text, #181222);
        }
        .met-pill:active {
          transform: scale(0.97);
        }
        .met-pill.activo {
          background: #FFFFFF;
          color: var(--erp-uva, #3C1053);
          font-weight: 700;
          box-shadow: 0 2px 6px rgba(36, 11, 48, 0.09);
        }
        .met-pill--sm {
          font-size: 11.5px;
          padding: 5px 11px;
        }

        /* KPIs homogéneos --erp-* (sin arcoíris) */
        .met-kpi-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 14px;
        }
        @media (max-width: 1120px) {
          .met-kpi-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }
        @media (max-width: 620px) {
          .met-kpi-grid {
            grid-template-columns: 1fr;
          }
        }
        .met-kpi-card {
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 10px;
          padding: 18px 20px;
          background: var(--erp-surface, #FFFFFF);
          border: 1px solid var(--erp-border, #EAE6F0);
          border-radius: 14px;
          box-shadow: var(--erp-shadow-card);
          transition: transform 200ms var(--erp-ease), border-color 200ms var(--erp-ease), box-shadow 200ms var(--erp-ease);
        }
        .met-kpi-card:hover {
          transform: translateY(-2px);
          border-color: var(--erp-border-strong, #D8CDE6);
          box-shadow: var(--erp-shadow-card-hover);
        }
        .met-kpi-card__top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 8px;
        }
        .met-kpi-card__label {
          font-size: 12px;
          font-weight: 600;
          color: var(--erp-text-2, #5A4F6B);
        }
        .met-kpi-card__ico {
          width: 34px;
          height: 34px;
          border-radius: 10px;
          background: var(--erp-icon-bg, #F4F1F8);
          color: var(--erp-uva, #3C1053);
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }
        .met-kpi-card__val {
          font-size: 26px;
          font-weight: 800;
          letter-spacing: -0.025em;
          line-height: 1.1;
          color: var(--erp-text, #181222);
          font-variant-numeric: tabular-nums;
        }
        .met-kpi-card__foot {
          font-size: 11.5px;
          color: var(--erp-text-muted, #847A94);
          line-height: 1.4;
        }

        /* Micro-chips semánticos */
        .met-chip {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          font-size: 11px;
          font-weight: 600;
          padding: 3px 9px;
          border-radius: 999px;
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }
        .met-chip--neutro { background: var(--erp-icon-bg, #F4F1F8); color: var(--erp-text-2, #5A4F6B); }
        .met-chip--verde { background: var(--erp-success-bg, #ECFDF5); color: var(--erp-success-text, #047857); }
        .met-chip--ambar { background: var(--erp-amber-bg, #FFFBEB); color: var(--erp-amber-text, #92400E); }
        .met-chip--danger { background: var(--erp-danger-bg, #FEF2F4); color: var(--erp-danger-text, #B4233C); }
        .met-chip--magenta { background: rgba(236, 0, 140, 0.09); color: var(--erp-magenta, #EC008C); }

        .met-dropdown {
          position: relative;
          display: inline-block;
        }
        .met-dropdown-menu {
          position: absolute;
          right: 0;
          top: calc(100% + 7px);
          width: 264px;
          background: #FFFFFF;
          border: 1px solid var(--erp-border, #EAE6F0);
          border-radius: 14px;
          box-shadow: 0 18px 36px -8px rgba(31, 9, 43, 0.16);
          padding: 6px;
          z-index: 40;
          display: grid;
          gap: 3px;
          animation: metViewSwap 160ms var(--erp-ease) both;
        }
        .met-dropdown-item {
          width: 100%;
          border: none;
          background: transparent;
          text-align: left;
          padding: 9px 11px;
          border-radius: 10px;
          cursor: pointer;
          transition: background-color 140ms ease;
        }
        .met-dropdown-item:hover {
          background: var(--erp-surface-hover, #F3EFF8);
        }

        /* Recorrido de compra (embudo) y barras scaleX */
        .met-funnel-row {
          display: grid;
          grid-template-columns: 205px 1fr 104px;
          gap: 12px;
          align-items: center;
        }
        @media (max-width: 760px) {
          .met-funnel-row {
            grid-template-columns: 1fr;
            gap: 5px;
          }
        }
        .met-bar-track {
          height: 9px;
          border-radius: 999px;
          background: #F0ECF6;
          overflow: hidden;
        }
        .met-bar-fill {
          width: 100%;
          height: 100%;
          border-radius: 999px;
          transform-origin: left center;
          transform: scaleX(var(--bar-scale, 0));
          animation: metGrowX 460ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) both;
          transition: transform 380ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1));
        }

        /* Histogramas horarios (clases prefijadas: cero colisión con .vacio de globals.css) */
        .met-hours-grid {
          display: grid;
          align-items: end;
          gap: 5px;
          height: 136px;
          padding-top: 18px;
          border-bottom: 1px solid var(--erp-border, #EAE6F0);
        }
        .met-hour-col {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: flex-end;
          height: 100%;
        }
        .met-hour-track {
          width: 100%;
          flex: 1;
          display: flex;
          align-items: flex-end;
          justify-content: center;
        }
        .met-hour-bar {
          width: 100%;
          max-width: 20px;
          height: 100%;
          border-radius: 6px 6px 2px 2px;
          background: linear-gradient(180deg, #5B1E78 0%, #3C1053 100%);
          transform-origin: bottom center;
          transform: scaleY(var(--bar-y, 0.14));
          animation: metGrowY 420ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) both;
          transition: transform 180ms var(--erp-ease), filter 160ms var(--erp-ease);
        }
        .met-hour-bar--pico {
          background: linear-gradient(180deg, #EC008C 0%, #B3006B 100%);
          box-shadow: 0 4px 10px -4px rgba(236, 0, 140, 0.45);
        }
        .met-hour-bar--vacio {
          width: 100%;
          max-width: 16px;
          height: 5px;
          border-radius: 999px;
          background: #E6E0EE;
          margin-bottom: 3px;
        }
        .met-hour-col:hover .met-hour-bar {
          filter: brightness(1.08);
        }

        .met-split {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 16px;
          align-items: start;
        }
        @media (max-width: 1040px) {
          .met-split {
            grid-template-columns: 1fr;
          }
        }
        .met-clickable-row {
          cursor: pointer;
          transition: background-color 140ms var(--erp-ease);
        }
        .met-clickable-row:hover {
          background: var(--erp-surface-subtle, #FAF9FC) !important;
        }
        .met-clickable-row:hover .met-chev {
          transform: translateX(3px);
          color: var(--erp-magenta, #EC008C);
        }

        /* Listas limpias divididas por hairline (sin tarjetas anidadas repetidas) */
        .met-clean-list {
          display: flex;
          flex-direction: column;
        }
        .met-clean-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 12px;
          padding: 10px 8px;
          margin: 0 -8px;
          border-radius: 9px;
          border-bottom: 1px solid var(--erp-divider, #F0ECF6);
          transition: background-color 150ms var(--erp-ease);
        }
        .met-clean-row:last-child {
          border-bottom: none;
          padding-bottom: 2px;
        }
        .met-clean-row:hover {
          background: var(--erp-surface-subtle, #FAF9FC);
        }
        .met-code-tag {
          display: inline-block;
          font-size: 10px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          padding: 1px 6px;
          border-radius: 6px;
          background: var(--erp-icon-bg, #F4F1F8);
          color: var(--erp-text-muted, #847A94);
          margin-top: 2px;
        }

        .met-temp-banner {
          position: relative;
          z-index: 15;
          border-radius: 14px;
          padding: 16px 20px 16px 24px;
          background: var(--erp-surface, #FFFFFF);
          border: 1px solid var(--erp-border, #EAE6F0);
          box-shadow: var(--erp-shadow-card);
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .met-temp-banner::before {
          content: '';
          position: absolute;
          left: 6px;
          top: 12px;
          bottom: 12px;
          width: 4px;
          border-radius: 999px;
          background: var(--t-color, #3C1053);
        }

        .met-modal-overlay {
          position: fixed;
          inset: 0;
          background: rgba(24, 10, 34, 0.55);
          backdrop-filter: blur(4px);
          z-index: 110;
          display: grid;
          place-items: center;
          padding: 16px;
          animation: metFadeIn 0.22s ease forwards;
        }
        .met-modal-overlay.saliendo {
          animation: metFadeOut 0.22s ease forwards;
        }
        .met-modal-card {
          width: min(540px, 100%);
          margin: 0;
          animation: metModalIn 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .met-modal-card.saliendo {
          animation: metModalOut 0.22s cubic-bezier(0.4, 0, 1, 1) forwards;
        }
        @keyframes metFadeIn {
          from { opacity: 0; }
          to   { opacity: 1; }
        }
        @keyframes metFadeOut {
          from { opacity: 1; }
          to   { opacity: 0; }
        }
        @keyframes metModalIn {
          from { opacity: 0; transform: translateY(14px) scale(0.97); }
          to   { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes metModalOut {
          from { opacity: 1; transform: translateY(0) scale(1); }
          to   { opacity: 0; transform: translateY(14px) scale(0.97); }
        }
        .met-drawer-overlay {
          position: fixed;
          inset: 0;
          background: rgba(24, 10, 34, 0.45);
          backdrop-filter: blur(3px);
          z-index: 100;
          display: flex;
          justify-content: flex-end;
          animation: metFadeIn 0.22s ease forwards;
        }
        .met-drawer-overlay.saliendo {
          animation: metFadeOut 0.22s ease forwards;
        }
        .met-drawer {
          width: min(460px, 100%);
          height: 100%;
          background: #fff;
          box-shadow: -12px 0 36px rgba(24, 10, 34, 0.18);
          display: flex;
          flex-direction: column;
          overflow: hidden;
          animation: metDrawerIn 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .met-drawer.saliendo {
          animation: metDrawerOut 0.22s cubic-bezier(0.4, 0, 1, 1) forwards;
        }
        @keyframes metDrawerIn {
          from { transform: translateX(100%); }
          to   { transform: translateX(0); }
        }
        @keyframes metDrawerOut {
          from { transform: translateX(0); }
          to   { transform: translateX(100%); }
        }

        @media (prefers-reduced-motion: reduce) {
          .met-stagger-1,
          .met-stagger-2,
          .met-stagger-3,
          .met-view-swap,
          .met-bar-fill,
          .met-hour-bar,
          .met-spin,
          .met-dropdown-menu {
            animation: none !important;
          }
          .met-btn-pill,
          .met-pill,
          .met-kpi-card,
          .met-bar-fill,
          .met-hour-bar,
          .met-chev {
            transition: none !important;
          }
          .met-btn-pill:hover,
          .met-btn-pill:active,
          .met-pill:active,
          .met-kpi-card:hover,
          .met-clickable-row:hover .met-chev {
            transform: none !important;
          }
        }
      `}</style>

      {/* CABECERA HORIZONTAL EQUILIBRADA (1 FILA EN DESKTOP) */}
      <div className="met-header met-stagger-1">
        <div className="met-header__left">
          <div className="met-header__title-row">
            <h1 className="met-header__title">Métricas del Negocio</h1>
            <button
              type="button"
              onClick={() => setRealtimeActivo(prev => !prev)}
              className={`met-sync-chip ${realtimeActivo ? '' : 'pausado'}`}
              title={
                realtimeActivo
                  ? `Actualización automática activa${ultimaSync ? ` · Última sync ${ultimaSync}` : ''}. Clic para pausar.`
                  : 'Actualización automática pausada. Clic para reanudar.'
              }
            >
              <span className="met-sync-dot" />
              <span>
                {!realtimeActivo
                  ? 'Sincronización pausada'
                  : sincronizandoVivo
                  ? 'Sincronizando...'
                  : 'Actualización automática'}
              </span>
            </button>
          </div>
          <p className="met-header__sub">
            Seguimiento de la tienda en línea, temporadas comerciales, clientes registrados y operación del equipo.
          </p>
        </div>

        <div className="met-header__actions">
          <button type="button" onClick={manejarExportarPdf} className="met-btn-pill">
            <ErpIcon name="folder" size={14} style={{ color: 'var(--erp-uva)' }} />
            <span>PDF Ejecutivo</span>
          </button>

          <div className="met-dropdown" ref={menuExcelRef}>
            <button
              type="button"
              disabled={exportandoExcel}
              onClick={() => setMenuExcelAbierto(prev => !prev)}
              className="met-btn-pill"
            >
              <ErpIcon name="clipboard" size={14} style={{ color: 'var(--erp-uva)' }} />
              <span>{exportandoExcel ? 'Generando Excel...' : 'Exportar Excel'}</span>
              <ErpIcon name="chevron-down" size={13} style={{ color: 'var(--erp-text-muted)' }} />
            </button>

            {menuExcelAbierto && (
              <div className="met-dropdown-menu">
                <button
                  type="button"
                  className="met-dropdown-item"
                  onClick={() => manejarExportarExcel('completo')}
                >
                  <b style={{ display: 'block', fontSize: 12.5, color: 'var(--erp-uva)' }}>
                    Reporte Ejecutivo Completo
                  </b>
                  <small style={{ fontSize: 11, color: 'var(--erp-text-muted)' }}>
                    4 hojas diseñadas: Resumen, Tienda, Clientes y Equipo
                  </small>
                </button>
                <button
                  type="button"
                  className="met-dropdown-item"
                  onClick={() => manejarExportarExcel(tab)}
                >
                  <b style={{ display: 'block', fontSize: 12.5, color: 'var(--erp-text)' }}>
                    Solo pestaña actual
                  </b>
                  <small style={{ fontSize: 11, color: 'var(--erp-text-muted)' }}>
                    {tab === 'web'
                      ? 'Catálogo, ventas y búsquedas sin resultado'
                      : tab === 'clientes'
                      ? `Clientes filtrados (${clientesFiltrados.length})`
                      : 'Tabla de rendimiento del equipo operativo'}
                  </small>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={cargando || sincronizandoVivo}
            onClick={() => cargarTodo({ silencioso: false, mostrarToast: true })}
            className="met-btn-pill met-btn-pill--primary"
          >
            <span className={cargando || sincronizandoVivo ? 'met-spin' : undefined} style={{ display: 'inline-flex' }}>
              <ErpIcon name="refresh" size={14} />
            </span>
            <span>{cargando ? 'Cargando...' : 'Actualizar'}</span>
          </button>
        </div>
      </div>

      {/* BARRA UNIFICADA DE VISTAS, TEMPORADAS Y RANGOS */}
      <div
        className="erp-card met-stagger-2"
        style={{
          margin: 0,
          padding: '14px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          position: 'relative',
          zIndex: 20
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div className="met-pills">
            <button type="button" className={`met-pill ${tab === 'web' ? 'activo' : ''}`} onClick={() => setTab('web')}>
              <ErpIcon name="store" size={14} />
              <span>Tienda y Catálogo</span>
            </button>
            <button type="button" className={`met-pill ${tab === 'clientes' ? 'activo' : ''}`} onClick={() => setTab('clientes')}>
              <ErpIcon name="users" size={14} />
              <span>Clientes y Compras ({analiticaClientes.totalRegistrados})</span>
            </button>
            <button type="button" className={`met-pill ${tab === 'erp' ? 'activo' : ''}`} onClick={() => setTab('erp')}>
              <ErpIcon name="shield" size={14} />
              <span>Operación y Equipo</span>
            </button>
          </div>

          {/* Selector dinámico de Temporadas / Eventos creados */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 230 }}>
              <ErpSelect
                value={String(temporadaId)}
                onChange={seleccionarTemporada}
                searchPlaceholder="Buscar temporada creada..."
                options={[
                  { value: 'ninguna', label: 'Sin temporada (rango libre)' },
                  ...datos.temporadas.map(t => ({
                    value: String(t.id_temporada),
                    label: `${t.nombre} (${t.anio})`
                  }))
                ]}
              />
            </div>

            <button
              type="button"
              onClick={() => abrirModalNuevaTemporada(null)}
              className="met-btn-pill met-btn-pill--sm"
            >
              <ErpIcon name="plus" size={14} style={{ color: 'var(--erp-magenta)' }} />
              <span>Nueva Temporada</span>
            </button>
          </div>
        </div>

        {/* Fila de presets de fecha */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingTop: 11, borderTop: '1px solid var(--erp-divider, #F0ECF6)' }}>
          <div className="met-pills">
            {[
              { id: 'hoy', label: 'Hoy' },
              { id: '7d', label: '7 días' },
              { id: '30d', label: '30 días' },
              { id: '90d', label: '90 días' },
              { id: 'todo', label: 'Todo' }
            ].map(p => (
              <button
                key={p.id}
                type="button"
                onClick={() => aplicarPreset(p.id)}
                className={`met-pill met-pill--sm ${presetPeriodo === p.id ? 'activo' : ''}`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <div style={{ width: 142 }}>
              <ErpDatePicker
                value={fechaDesde}
                onChange={val => {
                  setTemporadaId('ninguna');
                  setPresetPeriodo('custom');
                  setFechaDesde(val);
                }}
              />
            </div>
            <span style={{ color: 'var(--erp-text-muted)', fontSize: 12 }}>–</span>
            <div style={{ width: 142 }}>
              <ErpDatePicker
                value={fechaHasta}
                min={fechaDesde}
                onChange={val => {
                  setTemporadaId('ninguna');
                  setPresetPeriodo('custom');
                  setFechaHasta(val);
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* PANEL ESPECIAL DE TEMPORADA ACTIVA */}
      {temporadaActiva && metricasTemporada && (
        <section
          className="met-temp-banner met-stagger-2"
          style={{ '--t-color': temporadaActiva.color_hex || '#3C1053' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="met-chip met-chip--neutro">
                  Temporada · {temporadaActiva.clave}
                </span>
                <span className="met-chip met-chip--magenta">
                  {metricasTemporada.esPrimeraEdicion
                    ? '1.ª Edición (Línea base)'
                    : `Comparativa YoY vs ${metricasTemporada.edicionAnteriorNombre}`}
                </span>
              </div>

              <h2 style={{ fontSize: 17, fontWeight: 800, color: 'var(--erp-text)', margin: '6px 0 2px' }}>
                {temporadaActiva.nombre}
              </h2>
              <p style={{ fontSize: 12.5, color: 'var(--erp-text-muted)', margin: 0 }}>
                Vigencia: <b style={{ color: 'var(--erp-text-2)' }}>{temporadaActiva.fecha_inicio}</b> al <b style={{ color: 'var(--erp-text-2)' }}>{temporadaActiva.fecha_fin}</b>
                {temporadaActiva.descripcion ? ` · ${temporadaActiva.descripcion}` : ''}
              </p>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => {
                  setTab('web');
                  setVistaRanking('temporada');
                }}
                className="met-btn-pill met-btn-pill--sm"
              >
                <ErpIcon name="tag" size={13} />
                <span>Ver productos ({metricasTemporada.totalSkusTemporada})</span>
              </button>
              <button
                type="button"
                onClick={() => abrirModalNuevaTemporada(temporadaActiva)}
                className="met-btn-pill met-btn-pill--sm"
              >
                <span>Editar</span>
              </button>
              <ErpConfirmDelete
                etiqueta="Eliminar"
                pregunta="¿Eliminar temporada?"
                textoConfirmar="Sí, eliminar"
                nota={`Se quitará "${temporadaActiva.nombre}" del registro. Tus productos y ventas no se borran.`}
                cargando={eliminandoTemp}
                onConfirm={() => eliminarTemporada(temporadaActiva)}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
            <div style={{ background: 'var(--erp-surface-subtle)', border: '1px solid var(--erp-border)', borderRadius: 12, padding: '11px 14px' }}>
              <small style={{ fontSize: 11, fontWeight: 600, color: 'var(--erp-text-muted)' }}>VENTA PRODUCTOS TEMPORADA</small>
              <div className="met-num" style={{ fontSize: 20, fontWeight: 800, color: 'var(--erp-text)', margin: '3px 0' }}>
                {dineroMX(metricasTemporada.ventasProductosTemporada)}
              </div>
              <small className="met-num" style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                <b style={{ color: 'var(--erp-text-2)' }}>{metricasTemporada.pctParticipacion}%</b> del total · {pluralizar(metricasTemporada.piezasVendidasTemporada, 'pza vendida', 'pzas vendidas')}
              </small>
            </div>

            <div style={{ background: 'var(--erp-surface-subtle)', border: '1px solid var(--erp-border)', borderRadius: 12, padding: '11px 14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <small style={{ fontSize: 11, fontWeight: 600, color: 'var(--erp-text-muted)' }}>AVANCE VS META</small>
                <b className="met-num" style={{ fontSize: 12, color: 'var(--erp-magenta)' }}>
                  {Number(temporadaActiva.meta_ventas) > 0 ? `${metricasTemporada.avanceMetaPct}%` : 'Sin meta'}
                </b>
              </div>
              <div className="met-num" style={{ fontSize: 16, fontWeight: 800, color: 'var(--erp-text)', margin: '4px 0 7px' }}>
                {dineroMX(metricasWeb.ventasTotales)}
                {Number(temporadaActiva.meta_ventas) > 0 && (
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--erp-text-muted)' }}>
                    {' / '}
                    {dineroMX(temporadaActiva.meta_ventas)}
                  </span>
                )}
              </div>
              <div className="met-bar-track" style={{ height: 6 }}>
                <div
                  className="met-bar-fill"
                  style={{
                    '--bar-scale': Math.max(0, Math.min(1, metricasTemporada.avanceMetaPct / 100)),
                    background: temporadaActiva.color_hex || '#3C1053'
                  }}
                />
              </div>
            </div>

            <div style={{ background: 'var(--erp-surface-subtle)', border: '1px solid var(--erp-border)', borderRadius: 12, padding: '11px 14px' }}>
              <small style={{ fontSize: 11, fontWeight: 600, color: 'var(--erp-text-muted)' }}>REMANENTE EN INVENTARIO</small>
              <div className="met-num" style={{ fontSize: 20, fontWeight: 800, color: 'var(--erp-text)', margin: '3px 0' }}>
                {pluralizar(metricasTemporada.stockRemanente, 'pza', 'pzas')}
              </div>
              <small className="met-num" style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                {pluralizar(metricasTemporada.totalSkusTemporada, 'producto marcado', 'productos marcados')} · {pluralizar(metricasTemporada.skusAgotadosTemporada, 'agotado', 'agotados')}
              </small>
            </div>

            <div style={{ background: 'var(--erp-surface-subtle)', border: '1px solid var(--erp-border)', borderRadius: 12, padding: '11px 14px' }}>
              <small style={{ fontSize: 11, fontWeight: 600, color: 'var(--erp-text-muted)' }}>
                {metricasTemporada.esPrimeraEdicion ? 'VS PERIODO PREVIO EQUIVALENTE' : 'COMPARATIVA AÑO VS AÑO'}
              </small>
              <div
                className="met-num"
                style={{
                  fontSize: 20,
                  fontWeight: 800,
                  color: metricasTemporada.variacionVentasTexto === 'Sin referencia'
                    ? 'var(--erp-text-muted)'
                    : metricasTemporada.variacionSube
                    ? 'var(--erp-success-text)'
                    : 'var(--erp-danger-text)',
                  margin: '3px 0'
                }}
              >
                {metricasTemporada.variacionVentasTexto}
              </div>
              <small className="met-num" style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                {metricasTemporada.detalleComparativa}
              </small>
            </div>
          </div>
        </section>
      )}

      {/* ══════════ PESTAÑA 1: TIENDA Y CATÁLOGO ══════════ */}
      {tab === 'web' && (
        <div key={`tab-web-${presetPeriodo}-${temporadaId}`} className="met-view-swap" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* 4 KPIs homogéneos --erp-* */}
          <div className="met-kpi-grid">
            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Visitas a la Tienda</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="eye" size={17} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <div className="met-kpi-card__val">{metricasWeb.totalVisitas}</div>
                {variaciones.visitas && (
                  <span className={`met-chip ${variaciones.visitas.sube ? 'met-chip--verde' : 'met-chip--danger'}`}>
                    {variaciones.visitas.texto}
                  </span>
                )}
              </div>
              <span className="met-kpi-card__foot met-num">
                {metricasWeb.pctMovil}% móvil · {100 - metricasWeb.pctMovil}% escritorio
              </span>
            </div>

            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Ventas y Conversión</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="check" size={17} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <div className="met-kpi-card__val" style={{ fontSize: 24 }}>{dineroMX(metricasWeb.ventasTotales)}</div>
                {variaciones.ventas && (
                  <span className={`met-chip ${variaciones.ventas.sube ? 'met-chip--verde' : 'met-chip--danger'}`}>
                    {variaciones.ventas.texto}
                  </span>
                )}
              </div>
              <span className="met-kpi-card__foot met-num">
                {pluralizar(metricasWeb.totalPedidos, 'pedido', 'pedidos')} · <b style={{ color: 'var(--erp-text-2)' }}>{metricasWeb.tasaConversion}%</b> conversión
              </span>
            </div>

            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Oportunidades sin Cubrir</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="alert" size={17} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <div className="met-kpi-card__val">
                  {metricasWeb.vistasAgotadosTotal + metricasWeb.totalBusquedasSinRes}
                </div>
                {metricasWeb.vistasAgotadosTotal + metricasWeb.totalBusquedasSinRes > 0 && (
                  <span className="met-chip met-chip--ambar">Por atender</span>
                )}
              </div>
              <span className="met-kpi-card__foot met-num">
                {pluralizar(metricasWeb.vistasAgotadosTotal, 'vista a agotado', 'vistas a agotados')} · {pluralizar(metricasWeb.totalBusquedasSinRes, 'búsqueda sin hallar', 'búsquedas sin hallar')}
              </span>
            </div>

            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">WhatsApp y Piñatas</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="tag" size={17} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <div className="met-kpi-card__val">{totalInteraccionesWaPinata}</div>
                <span className="met-chip met-chip--neutro">Interacciones</span>
              </div>
              <span className="met-kpi-card__foot met-num">
                {metricasWeb.clicsWhatsapp} cotiz. WA · {pluralizar(metricasWeb.conversionesPinata, 'piñata', 'piñatas')} · {pluralizar(metricasWeb.conversionesAguinaldo, 'aguinaldo', 'aguinaldos')}
              </span>
            </div>
          </div>

          {/* Recorrido de Compra + Actividad por Horario */}
          <div className="met-split">
            <div className="erp-card" style={{ margin: 0 }}>
              <div className="erp-card__header">
                <div className="erp-card__title">
                  <ErpIcon name="store" size={16} style={{ color: 'var(--erp-uva)' }} />
                  <span>Recorrido de Compra</span>
                </div>
                <span className="met-chip met-chip--neutro">Sesiones únicas</span>
              </div>

              <div style={{ display: 'grid', gap: 13 }}>
                {etapasEmbudo.map(et => (
                  <div key={et.titulo} className="met-funnel-row">
                    <div>
                      <b style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)' }}>{et.titulo}</b>
                      <small style={{ fontSize: 11, color: 'var(--erp-text-muted)' }}>{et.nota}</small>
                    </div>

                    <div className="met-bar-track">
                      <div
                        className="met-bar-fill"
                        style={{
                          '--bar-scale': et.valor > 0 ? Math.max(0.04, et.pct / 100) : 0,
                          background: et.color
                        }}
                      />
                    </div>

                    <div className="met-num" style={{ textAlign: 'right' }}>
                      <b style={{ fontSize: 14, color: 'var(--erp-text)' }}>{et.valor}</b>
                      <span style={{ fontSize: 11, color: 'var(--erp-text-muted)', marginLeft: 5, fontWeight: 600 }}>
                        ({et.pct}%)
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="erp-card" style={{ margin: 0 }}>
              <div className="erp-card__header">
                <div className="erp-card__title">
                  <ErpIcon name="clock" size={16} style={{ color: 'var(--erp-uva)' }} />
                  <span>Actividad por Horario (08:00 – 22:00)</span>
                </div>
                <span className="met-chip met-chip--magenta">Hora pico resaltada</span>
              </div>

              <div
                className="met-hours-grid"
                style={{ gridTemplateColumns: `repeat(${metricasWeb.horasWebLista.length}, minmax(0, 1fr))` }}
              >
                {metricasWeb.horasWebLista.map(h => {
                  const escalaY = h.total > 0 ? Math.max(0.14, h.total / metricasWeb.maxHoraWeb) : 0;
                  return (
                    <div key={h.hora} className="met-hour-col" title={`${h.etiqueta}: ${pluralizar(h.total, 'interacción', 'interacciones')}`}>
                      <small className="met-num" style={{ fontSize: 9.5, fontWeight: 700, color: h.total > 0 ? 'var(--erp-uva)' : 'transparent', marginBottom: 4 }}>
                        {h.total}
                      </small>
                      {h.total > 0 ? (
                        <div className="met-hour-track">
                          <div
                            className={`met-hour-bar ${h.esPico ? 'met-hour-bar--pico' : ''}`}
                            style={{ '--bar-y': escalaY }}
                          />
                        </div>
                      ) : (
                        <div className="met-hour-bar--vacio" />
                      )}
                    </div>
                  );
                })}
              </div>

              <div
                className="met-num"
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${metricasWeb.horasWebLista.length}, minmax(0, 1fr))`,
                  gap: 5,
                  marginTop: 7,
                  textAlign: 'center'
                }}
              >
                {metricasWeb.horasWebLista.map(h => (
                  <span
                    key={h.hora}
                    style={{
                      fontSize: 9.5,
                      color: h.esPico ? 'var(--erp-magenta)' : 'var(--erp-text-muted)',
                      fontWeight: h.esPico ? 800 : 500
                    }}
                  >
                    {h.etiqueta}
                  </span>
                ))}
              </div>

              <p style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 12, marginBottom: 0 }}>
                Agrupa vistas, carritos y pedidos por hora (Puebla). La barra magenta indica la hora de mayor actividad.
              </p>
            </div>
          </div>

          {/* Ranking Comparativo de Productos */}
          <div className="erp-card" style={{ margin: 0, padding: 0, overflow: 'hidden' }}>
            <div
              style={{
                padding: '15px 20px',
                borderBottom: '1px solid var(--erp-divider)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12
              }}
            >
              <div className="met-pills">
                <button type="button" className={`met-pill met-pill--sm ${vistaRanking === 'vistos' ? 'activo' : ''}`} onClick={() => setVistaRanking('vistos')}>
                  Más Vistos
                </button>
                <button type="button" className={`met-pill met-pill--sm ${vistaRanking === 'comprados' ? 'activo' : ''}`} onClick={() => setVistaRanking('comprados')}>
                  Más Comprados
                </button>
                <button type="button" className={`met-pill met-pill--sm ${vistaRanking === 'oportunidades' ? 'activo' : ''}`} onClick={() => setVistaRanking('oportunidades')}>
                  Agregados sin Compra
                </button>
                <button type="button" className={`met-pill met-pill--sm ${vistaRanking === 'agotados' ? 'activo' : ''}`} onClick={() => setVistaRanking('agotados')}>
                  Agotados con Demanda
                </button>
                {temporadaActiva && (
                  <button
                    type="button"
                    className={`met-pill met-pill--sm ${vistaRanking === 'temporada' ? 'activo' : ''}`}
                    onClick={() => setVistaRanking('temporada')}
                  >
                    Solo {temporadaActiva.clave}
                  </button>
                )}
              </div>

              <div style={{ position: 'relative', flex: '0 1 320px', minWidth: 270 }}>
                <input
                  className="erp-input"
                  style={{ paddingLeft: 34, borderRadius: 999, fontSize: 12.5 }}
                  placeholder="Buscar producto, marca o categoría..."
                  value={busquedaProd}
                  onChange={e => setBusquedaProd(e.target.value)}
                />
                <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--erp-text-muted)', pointerEvents: 'none', display: 'inline-flex' }}>
                  <ErpIcon name="search" size={14} />
                </span>
              </div>
            </div>

            <div key={`rank-${vistaRanking}`} className="erp-tabla-wrap met-view-swap" style={{ border: 'none', borderRadius: 0 }}>
              <table className="erp-tabla">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Producto (clic para detalle)</th>
                    <th style={{ textAlign: 'right' }}>Vistas Ficha</th>
                    <th style={{ textAlign: 'right' }}>Al Carrito</th>
                    <th style={{ textAlign: 'right' }}>Piezas Vendidas</th>
                    <th style={{ textAlign: 'right' }}>Ingresos</th>
                    <th style={{ textAlign: 'right' }}>Conversión</th>
                    <th style={{ textAlign: 'right' }}>Existencia</th>
                    <th style={{ width: 28 }} aria-label="Detalle" />
                  </tr>
                </thead>
                <tbody>
                  {rankingFiltrado.length === 0 ? (
                    <tr>
                      <td colSpan={9} style={{ textAlign: 'center', padding: 38, color: 'var(--erp-text-muted)' }}>
                        {vistaRanking === 'temporada'
                          ? 'Aún no hay productos etiquetados con esta temporada en Catálogo.'
                          : vistaRanking === 'oportunidades'
                          ? 'No se detectaron productos agregados sin compra en este periodo.'
                          : vistaRanking === 'agotados'
                          ? 'Ningún producto agotado recibió clics en este periodo.'
                          : 'Aún no hay actividad registrada en este rango.'}
                      </td>
                    </tr>
                  ) : (
                    rankingFiltrado.map((p, idx) => {
                      const estadoStock = p.stock === null ? null : obtenerEstadoStock(p.stock);
                      return (
                        <tr
                          key={p.clave}
                          className="met-clickable-row"
                          onClick={() => {
                            setCerrandoInspector(false);
                            setInspector({ tipo: 'producto', item: p });
                          }}
                        >
                          <td className="met-num" style={{ fontWeight: 800, color: idx < 3 ? 'var(--erp-magenta)' : 'var(--erp-text-muted)' }}>
                            {idx + 1}
                          </td>
                          <td>
                            <b style={{ display: 'block', fontSize: 13, color: 'var(--erp-text)' }}>{p.nombre}</b>
                            <small style={{ color: 'var(--erp-text-muted)', fontSize: 11 }}>
                              {p.codigo} · {p.categoria}
                              {p.marca && p.marca !== 'Sin marca' ? ` · ${p.marca}` : ''}
                              {p.clicsWa > 0 ? ` · ${p.clicsWa} cotiz. WA` : ''}
                            </small>
                          </td>
                          <td className="met-num" style={{ textAlign: 'right', fontWeight: 700 }}>{p.vistas}</td>
                          <td className="met-num" style={{ textAlign: 'right', fontWeight: 600, color: 'var(--erp-uva)' }}>{p.alCarrito}</td>
                          <td className="met-num" style={{ textAlign: 'right', fontWeight: 700, color: p.piezasVendidas > 0 ? 'var(--erp-success-text)' : 'var(--erp-text-muted)' }}>
                            {p.piezasVendidas}
                          </td>
                          <td className="met-num" style={{ textAlign: 'right', fontWeight: 700 }}>{dineroMX(p.ingresos)}</td>
                          <td style={{ textAlign: 'right' }}>
                            <span className={`met-chip ${p.convPct >= 10 ? 'met-chip--verde' : 'met-chip--neutro'}`}>
                              {p.convPct}%
                            </span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {estadoStock === null ? (
                              <span className="met-chip met-chip--neutro">Sin dato</span>
                            ) : estadoStock.esAgotado ? (
                              <span className="met-chip met-chip--danger">Agotado</span>
                            ) : estadoStock.esBajo ? (
                              <span className="met-chip met-chip--ambar" title={estadoStock.etiquetaLarga}>
                                {p.stock} disp.
                              </span>
                            ) : (
                              <span className="met-chip met-chip--verde">{p.stock} disp.</span>
                            )}
                          </td>
                          <td style={{ textAlign: 'right', color: 'var(--erp-text-muted)' }}>
                            <ErpIcon name="chevron-right" size={14} className="met-chev" />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Zona inferior balanceada en 2 columnas: Izquierda (Desempeño + Banners/WA) | Derecha (Búsquedas sin Resultado) */}
          <div className="met-split">
            <div style={{ display: 'grid', gap: 16 }}>
              <div className="erp-card" style={{ margin: 0 }}>
                <div className="erp-card__header" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <div className="erp-card__title">
                    <ErpIcon name="tag" size={16} style={{ color: 'var(--erp-uva)' }} />
                    <span>Desempeño por Línea y Sucursal</span>
                  </div>
                  <div className="met-pills">
                    <button type="button" className={`met-pill met-pill--sm ${tabDesgloseWeb === 'categorias' ? 'activo' : ''}`} onClick={() => setTabDesgloseWeb('categorias')}>
                      Categorías
                    </button>
                    <button type="button" className={`met-pill met-pill--sm ${tabDesgloseWeb === 'marcas' ? 'activo' : ''}`} onClick={() => setTabDesgloseWeb('marcas')}>
                      Marcas
                    </button>
                    <button type="button" className={`met-pill met-pill--sm ${tabDesgloseWeb === 'sucursales' ? 'activo' : ''}`} onClick={() => setTabDesgloseWeb('sucursales')}>
                      Sucursales
                    </button>
                  </div>
                </div>

                <div key={`desg-${tabDesgloseWeb}`} className="met-view-swap">
                  {listaDesgloseWeb.length === 0 ? (
                    <p style={{ fontSize: 12.5, color: 'var(--erp-text-muted)', textAlign: 'center', padding: '18px 0', margin: 0 }}>
                      Sin actividad registrada en esta vista.
                    </p>
                  ) : (
                    <div style={{ display: 'grid', gap: 12 }}>
                      {listaDesgloseWeb.slice(0, 8).map(item => {
                        const valorEscala = hayIngresosDesglose ? item.ingresos : item.actividad;
                        const proporcion = valorEscala > 0 ? Math.max(0.05, Math.min(1, valorEscala / maxDesgloseWeb)) : 0;
                        return (
                          <div key={item.titulo}>
                            <div className="met-num" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12.5, marginBottom: 5 }}>
                              <b style={{ color: 'var(--erp-text)', fontWeight: 600 }}>{item.titulo}</b>
                              <span style={{ color: 'var(--erp-text-muted)' }}>
                                <b style={{ color: 'var(--erp-uva)' }}>{dineroMX(item.ingresos)}</b> · {item.secundario}
                              </span>
                            </div>
                            <div className="met-bar-track" style={{ height: 7 }}>
                              {proporcion > 0 && (
                                <div
                                  className="met-bar-fill"
                                  style={{
                                    '--bar-scale': proporcion,
                                    background: 'linear-gradient(90deg, #3C1053 0%, #EC008C 100%)'
                                  }}
                                />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="erp-card" style={{ margin: 0 }}>
                <div className="erp-card__header">
                  <div className="erp-card__title">
                    <ErpIcon name="store" size={16} style={{ color: 'var(--erp-uva)' }} />
                    <span>Banners y Cotizaciones WhatsApp</span>
                  </div>
                </div>

                <div style={{ display: 'grid', gap: 14 }}>
                  <div>
                    <small style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--erp-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>
                      Clics en banners de portada
                    </small>
                    {metricasWeb.bannersLista.length === 0 ? (
                      <p style={{ fontSize: 12, color: 'var(--erp-text-muted)', margin: 0 }}>Sin clics registrados en banners.</p>
                    ) : (
                      <div className="met-clean-list">
                        {metricasWeb.bannersLista.slice(0, 4).map(b => {
                          const { titulo, referencia } = formatearEtiquetaBanner(b.nombre);
                          return (
                            <div key={b.nombre} className="met-clean-row">
                              <div style={{ minWidth: 0 }}>
                                <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)' }}>
                                  {titulo}
                                </span>
                                {referencia && <span className="met-code-tag">{referencia}</span>}
                              </div>
                              <span className="met-chip met-chip--neutro">
                                {pluralizar(b.clics, 'clic', 'clics')}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div style={{ paddingTop: 12, borderTop: '1px solid var(--erp-divider)' }}>
                    <small style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--erp-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>
                      Productos consultados por WhatsApp
                    </small>
                    {metricasWeb.waLista.length === 0 ? (
                      <p style={{ fontSize: 12, color: 'var(--erp-text-muted)', margin: 0 }}>Sin clics de cotización por WhatsApp.</p>
                    ) : (
                      <div className="met-clean-list">
                        {metricasWeb.waLista.slice(0, 4).map(w => (
                          <div key={w.nombre} className="met-clean-row">
                            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)' }}>{w.nombre}</span>
                            <span className="met-chip met-chip--verde">
                              {pluralizar(w.clics, 'clic', 'clics')}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="erp-card" style={{ margin: 0 }}>
              <div className="erp-card__header">
                <div className="erp-card__title">
                  <ErpIcon name="search" size={16} style={{ color: 'var(--erp-uva)' }} />
                  <span>Búsquedas sin Resultado</span>
                </div>
                <span className={`met-chip ${metricasWeb.busquedasSinResLista.length > 0 ? 'met-chip--ambar' : 'met-chip--neutro'}`}>
                  {pluralizar(metricasWeb.busquedasSinResLista.length, 'término', 'términos')}
                </span>
              </div>

              {metricasWeb.busquedasSinResLista.length === 0 ? (
                <p style={{ fontSize: 12.5, color: 'var(--erp-text-muted)', margin: 0, textAlign: 'center', padding: '18px 0' }}>
                  Sin búsquedas fallidas en este rango.
                </p>
              ) : (
                <div className="met-clean-list">
                  {metricasWeb.busquedasSinResLista.slice(0, 8).map(b => (
                    <div key={b.termino} className="met-clean-row">
                      <div style={{ minWidth: 0 }}>
                        <b style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          “{b.termino}”
                        </b>
                        <small style={{ display: 'block', fontSize: 11, color: 'var(--erp-text-muted)', marginTop: 1 }}>
                          Última vez: {tiempoRelativo(b.ultima)}
                        </small>
                      </div>
                      <span className="met-chip met-chip--ambar">{b.veces}x</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ══════════ PESTAÑA 2: CLIENTES Y COMPRAS ══════════ */}
      {tab === 'clientes' && (
        <div key={`tab-clientes-${presetPeriodo}-${temporadaId}`} className="met-view-swap" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="met-kpi-grid">
            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Clientes Registrados</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="users" size={17} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <div className="met-kpi-card__val">{analiticaClientes.totalRegistrados}</div>
                {variaciones.clientesNuevos && (
                  <span className={`met-chip ${variaciones.clientesNuevos.sube ? 'met-chip--verde' : 'met-chip--danger'}`}>
                    {variaciones.clientesNuevos.texto}
                  </span>
                )}
              </div>
              <span className="met-kpi-card__foot met-num" style={{ color: analiticaClientes.nuevosEnPeriodo > 0 ? 'var(--erp-success-text)' : 'var(--erp-text-muted)', fontWeight: analiticaClientes.nuevosEnPeriodo > 0 ? 600 : 500 }}>
                +{pluralizar(analiticaClientes.nuevosEnPeriodo, 'nuevo', 'nuevos')} en este rango
              </span>
            </div>

            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Clientes con Compras</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="check" size={17} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <div className="met-kpi-card__val">{analiticaClientes.totalCompradores}</div>
                <span className="met-chip met-chip--neutro">{analiticaClientes.tasaCompradores}% activación</span>
              </div>
              <span className="met-kpi-card__foot met-num">
                <b style={{ color: 'var(--erp-text-2)' }}>{analiticaClientes.totalVip} VIP</b> registrados
              </span>
            </div>

            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Gasto Promedio / Comprador</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="store" size={17} />
                </span>
              </div>
              <div className="met-kpi-card__val" style={{ fontSize: 24 }}>
                {dineroMX(analiticaClientes.ticketMedioCliente)}
              </div>
              <span className="met-kpi-card__foot" style={{ color: analiticaClientes.totalDormidos > 0 ? 'var(--erp-amber-text)' : 'var(--erp-text-muted)' }}>
                {analiticaClientes.totalDormidos > 0
                  ? `${pluralizar(analiticaClientes.totalDormidos, 'cliente inactivo', 'clientes inactivos')} (+30 días)`
                  : 'Sin clientes inactivos (+30 días)'}
              </span>
            </div>

            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Audiencia WhatsApp</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="mail" size={17} />
                </span>
              </div>
              <div className="met-kpi-card__val">{analiticaClientes.conPromosWa}</div>
              <span className="met-kpi-card__foot">Autorizaron recibir promociones</span>
            </div>
          </div>

          <div className="erp-card" style={{ margin: 0, padding: '16px 20px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 12, alignItems: 'end' }}>
              <div>
                <label className="erp-label">Buscar cliente</label>
                <div style={{ position: 'relative' }}>
                  <input
                    className="erp-input"
                    style={{ paddingLeft: 32 }}
                    placeholder="Nombre, correo, celular..."
                    value={busquedaCliente}
                    onChange={e => setBusquedaCliente(e.target.value)}
                  />
                  <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--erp-text-muted)' }}>
                    <ErpIcon name="search" size={14} />
                  </span>
                </div>
              </div>

              <div>
                <label className="erp-label">Mínimo de productos comprados</label>
                <input
                  type="number"
                  min="0"
                  className="erp-input"
                  placeholder="Ej. 5, 10, 25..."
                  value={minPiezas}
                  onChange={e => setMinPiezas(e.target.value)}
                />
              </div>

              <div>
                <label className="erp-label">Segmento de cliente</label>
                <ErpSelect
                  value={filtroCompraCliente}
                  onChange={setFiltroCompraCliente}
                  options={[
                    { value: 'todos', label: 'Todos los registrados' },
                    { value: 'vip', label: `Clientes VIP (${analiticaClientes.totalVip})` },
                    { value: 'dormidos', label: `Inactivos +30 días (${analiticaClientes.totalDormidos})` },
                    { value: 'recurrentes', label: 'Recurrentes (2+ pedidos)' },
                    { value: 'con_compras', label: 'Con al menos 1 compra' },
                    { value: 'sin_compras', label: 'Registrados sin compras (0)' }
                  ]}
                />
              </div>

              <div>
                <label className="erp-label">Promociones WhatsApp</label>
                <ErpSelect
                  value={filtroWaCliente}
                  onChange={setFiltroWaCliente}
                  options={[
                    { value: 'todos', label: 'Todos' },
                    { value: 'si', label: 'Sí acepta promos WA' },
                    { value: 'no', label: 'No acepta promos WA' }
                  ]}
                />
              </div>

              <div>
                <label className="erp-label">Ordenar por</label>
                <ErpSelect
                  value={ordenClientes}
                  onChange={setOrdenClientes}
                  options={[
                    { value: 'piezas_desc', label: 'Más productos comprados' },
                    { value: 'gasto_desc', label: 'Mayor monto acumulado ($)' },
                    { value: 'pedidos_desc', label: 'Más pedidos realizados' },
                    { value: 'recientes', label: 'Registro más reciente' }
                  ]}
                />
              </div>
            </div>

            <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--erp-divider)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--erp-text-2)' }}>Atajo por piezas:</span>
                <div className="met-pills">
                  {['', '1', '5', '10', '25', '50'].map(val => (
                    <button
                      key={val || 'all'}
                      type="button"
                      onClick={() => setMinPiezas(val)}
                      className={`met-pill met-pill--sm ${String(minPiezas) === val ? 'activo' : ''}`}
                    >
                      {val === '' ? 'Todas' : `${val}+ pzas`}
                    </button>
                  ))}
                </div>
              </div>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={soloRegEnPeriodo}
                  onChange={e => setSoloRegEnPeriodo(e.target.checked)}
                  style={{ width: 15, height: 15, accentColor: 'var(--erp-uva)' }}
                />
                <span>Solo registrados en el rango de fechas superior</span>
              </label>
            </div>
          </div>

          <div className="erp-card" style={{ margin: 0, padding: 0, overflow: 'hidden' }}>
            <div style={{ padding: '13px 18px', borderBottom: '1px solid var(--erp-divider)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span className="met-num" style={{ fontSize: 12.5, color: 'var(--erp-text-muted)' }}>
                Mostrando <b style={{ color: 'var(--erp-text)' }}>{clientesFiltrados.length}</b> de <b style={{ color: 'var(--erp-text)' }}>{analiticaClientes.totalRegistrados}</b> clientes · Haz clic en una fila para ver historial
              </span>
              <span className="met-chip met-chip--neutro">Exportable a Excel</span>
            </div>

            <div className="erp-tabla-wrap" style={{ border: 'none', borderRadius: 0 }}>
              <table className="erp-tabla">
                <thead>
                  <tr>
                    <th>Cliente</th>
                    <th>Segmento</th>
                    <th>Contacto</th>
                    <th style={{ textAlign: 'right' }}>Pedidos</th>
                    <th style={{ textAlign: 'right' }}>Productos</th>
                    <th style={{ textAlign: 'right' }}>Gasto Total</th>
                    <th>Última Compra</th>
                    <th style={{ textAlign: 'right' }}>WhatsApp</th>
                    <th style={{ width: 28 }} aria-label="Detalle" />
                  </tr>
                </thead>
                <tbody>
                  {clientesFiltrados.length === 0 ? (
                    <tr>
                      <td colSpan={9} style={{ textAlign: 'center', padding: 40, color: 'var(--erp-text-muted)' }}>
                        No hay clientes que coincidan con los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    clientesFiltrados.map(c => {
                      const telDig = soloDigitos(c.telefono);
                      const waUrl =
                        telDig.length >= 10
                          ? `https://wa.me/52${telDig.slice(-10)}?text=${encodeURIComponent(
                              `¡Hola ${c.nombre.split(' ')[0]}! Te saludamos de Dulcerías Candy. Tenemos novedades y promociones especiales para ti.`
                            )}`
                          : null;

                      return (
                        <tr
                          key={c.id_cliente}
                          className="met-clickable-row"
                          onClick={() => {
                            setCerrandoInspector(false);
                            setInspector({ tipo: 'cliente', item: c });
                          }}
                        >
                          <td>
                            <b style={{ display: 'block', fontSize: 13, color: 'var(--erp-text)' }}>{c.nombre}</b>
                            <small style={{ color: 'var(--erp-text-muted)', fontSize: 11 }}>{c.sucursal}</small>
                          </td>
                          <td>
                            <span
                              className={`met-chip ${
                                c.esVip
                                  ? 'met-chip--magenta'
                                  : c.esDormido
                                  ? 'met-chip--ambar'
                                  : c.pedidos > 0
                                  ? 'met-chip--verde'
                                  : 'met-chip--neutro'
                              }`}
                            >
                              {c.segmentoLabel}
                            </span>
                          </td>
                          <td>
                            <span style={{ display: 'block', fontSize: 12.5 }}>{c.correo}</span>
                            <small className="met-num" style={{ color: 'var(--erp-text-muted)', fontFamily: 'monospace', fontSize: 11 }}>
                              {c.telefono || 'Sin teléfono'}
                            </small>
                          </td>
                          <td className="met-num" style={{ textAlign: 'right', fontWeight: 700 }}>{c.pedidos}</td>
                          <td style={{ textAlign: 'right' }}>
                            <span className={`met-chip ${c.piezas >= 10 ? 'met-chip--verde' : 'met-chip--neutro'}`}>
                              {pluralizar(c.piezas, 'pza', 'pzas')}
                            </span>
                          </td>
                          <td className="met-num" style={{ textAlign: 'right', fontWeight: 800, color: 'var(--erp-text)' }}>
                            {dineroMX(c.gasto)}
                          </td>
                          <td style={{ fontSize: 12, color: 'var(--erp-text-muted)' }}>
                            {c.ultima_compra ? tiempoRelativo(c.ultima_compra) : 'Sin compras'}
                          </td>
                          <td style={{ textAlign: 'right' }} onClick={e => e.stopPropagation()}>
                            {c.acepta_promos_wa && waUrl ? (
                              <a
                                href={waUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="met-btn-pill met-btn-pill--sm"
                                style={{ padding: '4px 11px', fontSize: 11.5, color: 'var(--erp-success-text)', borderColor: 'var(--erp-success-border)', background: 'var(--erp-success-bg)' }}
                              >
                                <span>Escribir</span>
                                <ErpIcon name="external" size={12} />
                              </a>
                            ) : (
                              <span className={`met-chip ${c.acepta_promos_wa ? 'met-chip--verde' : 'met-chip--neutro'}`}>
                                {c.acepta_promos_wa ? 'Sin tel.' : 'No promos'}
                              </span>
                            )}
                          </td>
                          <td style={{ textAlign: 'right', color: 'var(--erp-text-muted)' }}>
                            <ErpIcon name="chevron-right" size={14} className="met-chev" />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ══════════ PESTAÑA 3: OPERACIÓN Y EQUIPO ══════════ */}
      {tab === 'erp' && (
        <div key={`tab-erp-${presetPeriodo}-${temporadaId}`} className="met-view-swap" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="met-kpi-grid">
            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Movimientos en SIGE Candy</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="shield" size={17} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <div className="met-kpi-card__val">{analiticaErp.totalMovimientos}</div>
                {variaciones.movimientos && (
                  <span className={`met-chip ${variaciones.movimientos.sube ? 'met-chip--verde' : 'met-chip--danger'}`}>
                    {variaciones.movimientos.texto}
                  </span>
                )}
              </div>
              <span className="met-kpi-card__foot met-num">
                {pluralizar(analiticaErp.colaboradoresConActividad, 'colaborador', 'colaboradores')} con actividad
              </span>
            </div>

            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Tasa de Entrega</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="check" size={17} />
                </span>
              </div>
              <div className="met-kpi-card__val">{analiticaErp.tasaEntrega}%</div>
              <span className="met-kpi-card__foot met-num">
                {analiticaErp.entregados} de {pluralizar(analiticaErp.pedidosPeriodo, 'pedido completado', 'pedidos completados')}
              </span>
            </div>

            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Corte Operativo 4:30 PM</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="clock" size={17} />
                </span>
              </div>
              <div className="met-kpi-card__val">{analiticaErp.mismoDia}</div>
              <span className="met-kpi-card__foot met-num">
                Mismo día · {analiticaErp.siguienteDia} turno siguiente
              </span>
            </div>

            <div className="met-kpi-card">
              <div className="met-kpi-card__top">
                <span className="met-kpi-card__label">Alertas de Acceso</span>
                <span className="met-kpi-card__ico">
                  <ErpIcon name="lock" size={17} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <div className="met-kpi-card__val">{analiticaErp.intentosFallidos}</div>
                <span className={`met-chip ${analiticaErp.intentosFallidos > 0 ? 'met-chip--danger' : 'met-chip--verde'}`}>
                  {analiticaErp.intentosFallidos > 0 ? 'Revisar' : 'Sin incidentes'}
                </span>
              </div>
              <span className="met-kpi-card__foot" style={{ color: analiticaErp.intentosFallidos > 0 ? 'var(--erp-danger-text)' : 'var(--erp-text-muted)' }}>
                {analiticaErp.intentosFallidos > 0 ? 'Intentos fallidos bloqueados' : 'Accesos verificados sin anomalías'}
              </span>
            </div>
          </div>

          <div className="erp-card" style={{ margin: 0, padding: 0, overflow: 'hidden' }}>
            <div style={{ padding: '15px 20px', borderBottom: '1px solid var(--erp-divider)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <b style={{ fontSize: 14.5, color: 'var(--erp-text)' }}>Rendimiento y Actividad por Colaborador</b>
                <p style={{ fontSize: 12, color: 'var(--erp-text-muted)', margin: '2px 0 0' }}>
                  Resumen de sesiones y acciones registradas en SIGE Candy durante el periodo seleccionado.
                </p>
              </div>
              <Link href="/auditoria" className="met-btn-pill met-btn-pill--sm" style={{ color: 'var(--erp-magenta)' }}>
                <span>Ver detalle en Bitácora</span>
                <ErpIcon name="chevron-right" size={14} className="met-chev" />
              </Link>
            </div>

            <div className="erp-tabla-wrap" style={{ border: 'none', borderRadius: 0 }}>
              <table className="erp-tabla">
                <thead>
                  <tr>
                    <th>Colaborador</th>
                    <th>Rol</th>
                    <th style={{ textAlign: 'right' }}>Inicios Sesión</th>
                    <th style={{ textAlign: 'right' }}>Días Activos</th>
                    <th style={{ textAlign: 'right' }}>Gestión Catálogo</th>
                    <th style={{ textAlign: 'right' }}>Operación / Almacén</th>
                    <th style={{ textAlign: 'right' }}>Total Acciones</th>
                    <th>Última Actividad</th>
                  </tr>
                </thead>
                <tbody>
                  {analiticaErp.equipoLista.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', padding: 36, color: 'var(--erp-text-muted)' }}>
                        No hay actividad registrada en este periodo.
                      </td>
                    </tr>
                  ) : (
                    analiticaErp.equipoLista.map(c => (
                      <tr key={c.clave}>
                        <td>
                          <b style={{ display: 'block', fontSize: 13, color: 'var(--erp-text)' }}>{c.nombre}</b>
                          <small style={{ color: 'var(--erp-text-muted)', fontSize: 11 }}>{c.correo || 'Cuenta operativa'}</small>
                        </td>
                        <td>
                          <span className={`met-chip ${c.activo ? 'met-chip--neutro' : 'met-chip--ambar'}`}>
                            {c.rolEtiqueta}
                          </span>
                        </td>
                        <td className="met-num" style={{ textAlign: 'right', fontWeight: 700 }}>{c.inicios}</td>
                        <td className="met-num" style={{ textAlign: 'right', fontWeight: 600 }}>{c.diasActivosCount}</td>
                        <td className="met-num" style={{ textAlign: 'right', fontWeight: 600, color: 'var(--erp-magenta)' }}>{c.cambiosCatalogo}</td>
                        <td className="met-num" style={{ textAlign: 'right', fontWeight: 600, color: 'var(--erp-success-text)' }}>{c.cambiosOperacion}</td>
                        <td className="met-num" style={{ textAlign: 'right' }}>
                          <b style={{ fontSize: 14, color: 'var(--erp-text)' }}>{c.totalAcciones}</b>
                        </td>
                        <td style={{ fontSize: 12, color: 'var(--erp-text-muted)' }}>
                          {tiempoRelativo(c.ultimaActividad)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="met-split">
            <div className="erp-card" style={{ margin: 0 }}>
              <div className="erp-card__header">
                <div className="erp-card__title">
                  <ErpIcon name="folder" size={16} style={{ color: 'var(--erp-uva)' }} />
                  <span>Carga de Trabajo por Módulo</span>
                </div>
              </div>

              {analiticaErp.modulosLista.length === 0 ? (
                <p style={{ fontSize: 12.5, color: 'var(--erp-text-muted)', textAlign: 'center', padding: '18px 0', margin: 0 }}>
                  Sin registros en este rango.
                </p>
              ) : (
                <div style={{ display: 'grid', gap: 12 }}>
                  {analiticaErp.modulosLista.map(m => {
                    const proporcion = Math.max(0.05, Math.min(1, m.total / analiticaErp.maxModulo));
                    return (
                      <div key={m.modulo}>
                        <div className="met-num" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 5 }}>
                          <b style={{ color: 'var(--erp-text)', fontWeight: 600 }}>{m.modulo}</b>
                          <span style={{ color: 'var(--erp-text-muted)', fontWeight: 600 }}>{m.total} mov.</span>
                        </div>
                        <div className="met-bar-track" style={{ height: 8 }}>
                          <div
                            className="met-bar-fill"
                            style={{
                              '--bar-scale': proporcion,
                              background: 'linear-gradient(90deg, #3C1053 0%, #EC008C 100%)'
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="met-num" style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--erp-divider)', display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--erp-text-muted)' }}>
                <span>Avance de publicación del catálogo:</span>
                <b style={{ color: 'var(--erp-text)' }}>
                  {pluralizar(analiticaErp.pubCat, 'publicado', 'publicados')} · {pluralizar(analiticaErp.borrCat, 'borrador', 'borradores')}
                </b>
              </div>
            </div>

            <div className="erp-card" style={{ margin: 0 }}>
              <div className="erp-card__header">
                <div className="erp-card__title">
                  <ErpIcon name="clock" size={16} style={{ color: 'var(--erp-uva)' }} />
                  <span>Actividad del Equipo por Horario (08:00 – 20:00)</span>
                </div>
              </div>

              <div
                className="met-hours-grid"
                style={{ gridTemplateColumns: `repeat(${analiticaErp.horasLista.length}, minmax(0, 1fr))` }}
              >
                {analiticaErp.horasLista.map(h => {
                  const escalaY = h.total > 0 ? Math.max(0.14, h.total / analiticaErp.maxHora) : 0;
                  return (
                    <div key={h.hora} className="met-hour-col" title={`${h.etiqueta}: ${pluralizar(h.total, 'movimiento', 'movimientos')}`}>
                      <small className="met-num" style={{ fontSize: 10, fontWeight: 700, color: h.total > 0 ? 'var(--erp-uva)' : 'transparent', marginBottom: 4 }}>
                        {h.total}
                      </small>
                      {h.total > 0 ? (
                        <div className="met-hour-track">
                          <div
                            className={`met-hour-bar ${h.hora === 16 ? 'met-hour-bar--pico' : ''}`}
                            style={{ '--bar-y': escalaY }}
                          />
                        </div>
                      ) : (
                        <div className="met-hour-bar--vacio" />
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="met-num" style={{ display: 'grid', gridTemplateColumns: 'repeat(13, minmax(0, 1fr))', gap: 5, marginTop: 7, textAlign: 'center' }}>
                {analiticaErp.horasLista.map(h => (
                  <span key={h.hora} style={{ fontSize: 10, color: h.hora === 16 ? 'var(--erp-magenta)' : 'var(--erp-text-muted)', fontWeight: h.hora === 16 ? 800 : 500 }}>
                    {h.etiqueta}
                  </span>
                ))}
              </div>

              <p style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 12, marginBottom: 0 }}>
                La hora <b style={{ color: 'var(--erp-text-2)' }}>16h</b> está resaltada en magenta como referencia del corte operativo de las <b style={{ color: 'var(--erp-text-2)' }}>4:30 PM</b>.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ══════════ MODAL: CREAR / EDITAR TEMPORADA (MANUAL + SELECTOR DE TEMPORADAS CREADAS) ══════════ */}
      {modalTemporada && (
        <div
          className={`met-modal-overlay ${cerrandoModalTemp ? 'saliendo' : ''}`}
          onClick={() => cerrarModalTemporada(false)}
        >
          <form
            onSubmit={guardarTemporada}
            onClick={e => e.stopPropagation()}
            className={`erp-card met-modal-card ${cerrandoModalTemp ? 'saliendo' : ''}`}
          >
            <div className="erp-card__header">
              <div className="erp-card__title">
                <ErpIcon name="tag" size={18} style={{ color: 'var(--marca)' }} />
                <span>{formTemp.id_temporada ? 'Editar Temporada / Evento' : 'Registrar Temporada o Evento'}</span>
              </div>
              <button type="button" onClick={() => cerrarModalTemporada(false)} className="cerrar">✕</button>
            </div>

            {!formTemp.id_temporada && seriesTemporadasCreadas.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <label className="erp-label">Reutilizar temporada registrada (opcional)</label>
                <ErpSelect
                  value={serieBaseSeleccionada}
                  onChange={seleccionarSerieBase}
                  searchPlaceholder="Buscar temporada anterior..."
                  options={[
                    { value: '__nueva__', label: 'Nueva temporada desde cero' },
                    ...seriesTemporadasCreadas.map(s => ({
                      value: s.clave,
                      label: `${s.nombreBase} (${s.ediciones} ed. · última ${s.ultimoAnio})`
                    }))
                  ]}
                />
              </div>
            )}

            <div style={{ display: 'grid', gap: 13 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px', gap: 10 }}>
                <div>
                  <label className="erp-label">Nombre de la temporada o evento *</label>
                  <input
                    required
                    className="erp-input"
                    placeholder="Ej. Candy Fiesta 2026"
                    value={formTemp.nombre}
                    onChange={e => {
                      const nom = e.target.value;
                      setFormTemp(prev => ({
                        ...prev,
                        nombre: nom,
                        clave:
                          prev.id_temporada || claveEditadaManual
                            ? prev.clave
                            : normalizarSlugClave(nom.replace(/\b20\d{2}\b/g, ''))
                      }));
                    }}
                  />
                </div>
                <div>
                  <label className="erp-label">Año *</label>
                  <input
                    type="number"
                    required
                    min="2024"
                    max="2040"
                    className="erp-input"
                    value={formTemp.anio}
                    onChange={e => setFormTemp(prev => ({ ...prev, anio: Number(e.target.value) }))}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="erp-label">Clave recurrente *</label>
                  <input
                    required
                    className="erp-input"
                    style={{ fontFamily: 'monospace' }}
                    placeholder="Se genera automáticamente"
                    value={formTemp.clave}
                    onChange={e => {
                      setClaveEditadaManual(true);
                      setFormTemp(prev => ({ ...prev, clave: normalizarSlugClave(e.target.value) }));
                    }}
                  />
                  <small style={{ fontSize: 10.5, color: 'var(--tenue)' }}>
                    Permite comparar ediciones de distintos años automáticamente.
                  </small>
                </div>

                <div>
                  <label className="erp-label">Meta de ventas ($ MXN)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    className="erp-input"
                    placeholder="Opcional (ej. 50000)"
                    value={formTemp.meta_ventas}
                    onChange={e => setFormTemp(prev => ({ ...prev, meta_ventas: e.target.value }))}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="erp-label">Fecha de inicio *</label>
                  <ErpDatePicker
                    value={formTemp.fecha_inicio}
                    onChange={v => setFormTemp(prev => ({ ...prev, fecha_inicio: v }))}
                  />
                </div>
                <div>
                  <label className="erp-label">Fecha de cierre *</label>
                  <ErpDatePicker
                    value={formTemp.fecha_fin}
                    min={formTemp.fecha_inicio}
                    onChange={v => setFormTemp(prev => ({ ...prev, fecha_fin: v }))}
                  />
                </div>
              </div>

              <div>
                <label className="erp-label">Tono corporativo</label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {COLORES_TEMPORADA.map(col => {
                    const activo = formTemp.color_hex === col.hex;
                    return (
                      <button
                        key={col.hex}
                        type="button"
                        onClick={() => setFormTemp(prev => ({ ...prev, color_hex: col.hex }))}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 7,
                          padding: '6px 11px',
                          borderRadius: 9,
                          background: activo ? `${col.hex}14` : '#fff',
                          border: activo ? `1.5px solid ${col.hex}` : '1px solid var(--linea)',
                          fontSize: 11.5,
                          fontWeight: activo ? 700 : 600,
                          color: activo ? col.hex : 'var(--texto-2)',
                          cursor: 'pointer'
                        }}
                      >
                        <span style={{ width: 12, height: 12, borderRadius: 4, background: col.hex, display: 'inline-block' }} />
                        <span>{col.nombre}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="erp-label">Notas / objetivo de la campaña</label>
                <input
                  className="erp-input"
                  placeholder="Opcional: ej. Ventas de temporada y pedidos mayoristas"
                  value={formTemp.descripcion}
                  onChange={e => setFormTemp(prev => ({ ...prev, descripcion: e.target.value }))}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20, paddingTop: 14, borderTop: '1px solid var(--linea)' }}>
              <button type="button" onClick={() => cerrarModalTemporada(false)} className="erp-btn erp-btn--secundario">
                Cancelar
              </button>
              <button type="submit" disabled={guardandoTemporada} className="erp-btn erp-btn--primario">
                <ErpIcon name="check" size={16} />
                <span>{guardandoTemporada ? 'Guardando...' : 'Guardar Temporada'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ══════════ INSPECTOR LATERAL (DRILL-DOWN DE CLIENTE O PRODUCTO) ══════════ */}
      {inspector && (
        <div
          className={`met-drawer-overlay ${cerrandoInspector ? 'saliendo' : ''}`}
          onClick={cerrarInspector}
        >
          <aside
            className={`met-drawer ${cerrandoInspector ? 'saliendo' : ''}`}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ padding: '18px 20px', borderBottom: '1px solid var(--linea)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#FAF7FC' }}>
              <div>
                <span className="erp-badge erp-badge--uva">
                  {inspector.tipo === 'cliente' ? 'Expediente de Cliente' : 'Detalle de Producto'}
                </span>
                <h3 style={{ fontSize: 17, fontWeight: 800, color: 'var(--texto)', margin: '6px 0 0' }}>
                  {inspector.item.nombre}
                </h3>
              </div>
              <button type="button" onClick={cerrarInspector} className="cerrar">✕</button>
            </div>

            <div style={{ padding: 20, overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>
              {inspector.tipo === 'cliente' ? (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                    <div style={{ padding: 10, borderRadius: 10, border: '1px solid var(--linea)', background: '#fff' }}>
                      <small style={{ fontSize: 10.5, color: 'var(--texto-2)', fontWeight: 700 }}>PEDIDOS</small>
                      <b style={{ display: 'block', fontSize: 18, color: 'var(--uva)' }}>{inspector.item.pedidos}</b>
                    </div>
                    <div style={{ padding: 10, borderRadius: 10, border: '1px solid var(--linea)', background: '#fff' }}>
                      <small style={{ fontSize: 10.5, color: 'var(--texto-2)', fontWeight: 700 }}>PIEZAS</small>
                      <b style={{ display: 'block', fontSize: 18, color: '#007A3B' }}>{inspector.item.piezas}</b>
                    </div>
                    <div style={{ padding: 10, borderRadius: 10, border: '1px solid var(--linea)', background: '#fff' }}>
                      <small style={{ fontSize: 10.5, color: 'var(--texto-2)', fontWeight: 700 }}>GASTO</small>
                      <b style={{ display: 'block', fontSize: 15, color: 'var(--texto)' }}>{dineroMX(inspector.item.gasto)}</b>
                    </div>
                  </div>

                  <div style={{ padding: 12, borderRadius: 10, background: '#FAF8FC', border: '1px solid var(--linea)', fontSize: 12.5, display: 'grid', gap: 5 }}>
                    <div><b>Correo:</b> {inspector.item.correo}</div>
                    <div><b>Teléfono:</b> {inspector.item.telefono || 'No registrado'}</div>
                    <div><b>Sucursal habitual:</b> {inspector.item.sucursal}</div>
                    <div><b>Promos WhatsApp:</b> {inspector.item.acepta_promos_wa ? 'Autorizado' : 'No autorizado'}</div>
                  </div>

                  <div>
                    <b style={{ display: 'block', fontSize: 13, marginBottom: 8, color: 'var(--uva)' }}>
                      Productos Más Comprados
                    </b>
                    {inspector.item.favoritos.length === 0 ? (
                      <p style={{ fontSize: 12, color: 'var(--tenue)', margin: 0 }}>Sin compras registradas todavía.</p>
                    ) : (
                      <div style={{ display: 'grid', gap: 6 }}>
                        {inspector.item.favoritos.map(f => (
                          <div key={f.nombre} style={{ display: 'flex', justifyContent: 'space-between', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--linea)', fontSize: 12.5 }}>
                            <span>{f.nombre}</span>
                            <b style={{ color: '#007A3B' }}>{f.piezas} pzas</b>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <b style={{ display: 'block', fontSize: 13, marginBottom: 8, color: 'var(--uva)' }}>
                      Últimos Pedidos ({inspector.item.historialPedidos.length})
                    </b>
                    {inspector.item.historialPedidos.length === 0 ? (
                      <p style={{ fontSize: 12, color: 'var(--tenue)', margin: 0 }}>Sin pedidos en historial.</p>
                    ) : (
                      <div style={{ display: 'grid', gap: 7 }}>
                        {inspector.item.historialPedidos.map(ped => (
                          <div key={ped.id_pedido} style={{ padding: '8px 11px', borderRadius: 9, border: '1px solid var(--linea)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                              <b style={{ fontSize: 12.5, fontFamily: 'monospace' }}>{ped.folio || `#${ped.id_pedido}`}</b>
                              <small style={{ display: 'block', fontSize: 11, color: 'var(--texto-2)' }}>
                                {tiempoRelativo(ped.fecha_pedido || ped.created_at)} · {ped.metodo_pago || 'N/D'}
                              </small>
                            </div>
                            <div style={{ textAlign: 'right' }}>
                              <b style={{ fontSize: 13 }}>{dineroMX(ped.total)}</b>
                              <small style={{ display: 'block', fontSize: 10.5, color: 'var(--tenue)', textTransform: 'capitalize' }}>
                                {String(ped.estado_pedido || 'recibido').replace(/_/g, ' ')}
                              </small>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
                    <div style={{ padding: 11, borderRadius: 10, border: '1px solid var(--linea)' }}>
                      <small style={{ fontSize: 10.5, color: 'var(--texto-2)', fontWeight: 700 }}>VISTAS DE FICHA</small>
                      <b style={{ display: 'block', fontSize: 20, color: 'var(--uva)' }}>{inspector.item.vistas}</b>
                    </div>
                    <div style={{ padding: 11, borderRadius: 10, border: '1px solid var(--linea)' }}>
                      <small style={{ fontSize: 10.5, color: 'var(--texto-2)', fontWeight: 700 }}>VECES AL CARRITO</small>
                      <b style={{ display: 'block', fontSize: 20, color: 'var(--marca)' }}>{inspector.item.alCarrito}</b>
                    </div>
                    <div style={{ padding: 11, borderRadius: 10, border: '1px solid var(--linea)' }}>
                      <small style={{ fontSize: 10.5, color: 'var(--texto-2)', fontWeight: 700 }}>PIEZAS VENDIDAS</small>
                      <b style={{ display: 'block', fontSize: 20, color: '#007A3B' }}>{inspector.item.piezasVendidas}</b>
                    </div>
                    <div style={{ padding: 11, borderRadius: 10, border: '1px solid var(--linea)' }}>
                      <small style={{ fontSize: 10.5, color: 'var(--texto-2)', fontWeight: 700 }}>INGRESOS GENERADOS</small>
                      <b style={{ display: 'block', fontSize: 17, color: 'var(--texto)' }}>{dineroMX(inspector.item.ingresos)}</b>
                    </div>
                  </div>

                  <div style={{ padding: 12, borderRadius: 10, background: '#FAF8FC', border: '1px solid var(--linea)', fontSize: 12.5, display: 'grid', gap: 6 }}>
                    <div><b>Código:</b> <span style={{ fontFamily: 'monospace' }}>{inspector.item.codigo}</span></div>
                    <div><b>Categoría:</b> {inspector.item.categoria}</div>
                    <div><b>Marca:</b> {inspector.item.marca}</div>
                    <div><b>Precio actual:</b> {dineroMX(inspector.item.precio)}</div>
                    <div><b>Existencia actual:</b> {inspector.item.stock ?? 'Sin vincular'}</div>
                    <div><b>Tasa de conversión:</b> {inspector.item.convPct}%</div>
                    <div><b>Clics cotizar WhatsApp:</b> {inspector.item.clicsWa}</div>
                    <div>
                      <b>Temporadas etiquetadas:</b>{' '}
                      {inspector.item.temporadas?.length > 0 ? inspector.item.temporadas.join(', ') : 'Línea regular'}
                    </div>
                  </div>

                  <Link href="/catalogo-admin" className="erp-btn erp-btn--primario" style={{ width: '100%' }}>
                    <ErpIcon name="tag" size={15} />
                    <span>Gestionar producto en Catálogo</span>
                  </Link>
                </>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}