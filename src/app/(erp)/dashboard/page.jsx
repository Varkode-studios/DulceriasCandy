'use client';

/**
 * @module src/app/(erp)/dashboard/page.jsx
 * @description Panel Ejecutivo y Tablero de Control Operativo en tiempo real de SIGE Candy.
 * Actúa como pantalla de inicio tras el login corporativo, alineado al sistema visual
 * empresarial `--erp-*`, y adapta sus indicadores y accesos según el rol RBAC (`RN_S01`).
 *
 * Cómo funciona y reglas operativas:
 * - Lee la sesión del colaborador en `localStorage.candy_erp_sesion` y muestra un reloj en vivo
 *   en zona horaria `America/Mexico_City` (Puebla) con barra de progreso `scaleX` hacia el
 *   **corte operativo de las 16:30 hrs (4:30 PM)** (jornada base 09:00–16:30).
 * - Consulta en paralelo el estado del catálogo (`tbl_productos`), inventario PEPS
 *   (`tbl_lotes_peps`), pedidos (`tbl_pedidos`), promociones activas (`tbl_promociones_banners`)
 *   y módulos dinámicos (`tbl_modulos_erp`). Si el usuario es `admin`, consulta además
 *   `tbl_bitacora_auditoria` y `tbl_perfiles_usuarios` para el monitor de seguridad y personal.
 * - Mantiene una suscripción Supabase Realtime (`dashboard-sige-live`) sobre `tbl_pedidos`,
 *   `tbl_productos` y `tbl_bitacora_auditoria` para refrescar automáticamente las métricas.
 * - Genera alertas operativas accionables: intentos fallidos de acceso (24h), pedidos para
 *   surtido mismo día, lotes PEPS por caducar (≤ 30 días), productos publicados con stock 0
 *   y borradores pendientes de fotografía.
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Accesible para los 4 roles internos (`admin`, `almacen_2norte`, `cajero_sucursal`, `asesor_crm`).
 *   Los widgets financieros, gráfica diaria 7/14 días y monitor de auditoría son exclusivos de `admin`.
 */

import { memo, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import ErpIcon from '@/components/erp/ErpIcon';

/* ─────────── MATRIZ DE MÓDULOS RBAC Y ETIQUETAS CORPORATIVAS ─────────── */

/**
 * Catálogo de módulos operativos clave (`CUS_02`–`CUS_07`) mostrados en las tarjetas
 * de acceso rápido del tablero según los roles permitidos de cada perfil.
 */
const MATRIZ_MODULOS = [
  {
    codigo: 'CUS_02',
    nombre: 'Catálogo, Precios y Banners',
    area: 'Comercial y Marketing',
    icono: 'tag',
    color: '#EC008C',
    ruta: '/catalogo-admin',
    regla: 'Tope 20 pzas y Mayoreo −5%',
    roles: ['admin']
  },
  {
    codigo: 'CUS_03',
    nombre: 'Almacén 2 Norte y Lotes PEPS',
    area: 'Control de Inventario',
    icono: 'box',
    color: '#F7941D',
    ruta: '/almacen-peps',
    regla: 'Rotación por fecha de caducidad',
    roles: ['admin', 'almacen_2norte']
  },
  {
    codigo: 'CUS_05',
    nombre: 'Surtido (Picking) y Corte 4:30',
    area: 'Operaciones y Despacho',
    icono: 'clipboard',
    color: '#00A650',
    ruta: '/surtido-picking',
    regla: 'Enrutamiento horario 16:30 hrs',
    roles: ['admin', 'almacen_2norte']
  },
  {
    codigo: 'CUS_06',
    nombre: 'Click & Collect y Validador QR',
    area: 'Sucursales Puebla',
    icono: 'qrcode',
    color: '#0085CA',
    ruta: '/entrega-qr',
    regla: 'Envío $0.00 y Liberación QR',
    roles: ['admin', 'cajero_sucursal']
  },
  {
    codigo: 'CUS_07',
    nombre: 'CRM Mayoristas y Garantías 24h',
    area: 'Atención y Posventa',
    icono: 'users',
    color: '#3C1053',
    ruta: '/crm-cotizaciones',
    regla: 'Candado estricto 24 horas',
    roles: ['admin', 'asesor_crm']
  }
];

const CARGO_POR_ROL = {
  admin: 'Dirección General y Administración · SIGE Candy',
  marketing: 'Marketing y Publicidad · SIGE Candy',
  almacen_2norte: 'Jefatura de Almacén y Control PEPS · Nodo 2 Norte',
  cajero_sucursal: 'Operación de Caja y Entrega Click & Collect',
  asesor_crm: 'Ejecutivo Comercial Mayorista y Garantías'
};

const ETIQUETA_ROL_CORTO = {
  admin: 'Administrador',
  marketing: 'Marketing',
  almacen_2norte: 'Almacén 2 Norte',
  cajero_sucursal: 'Cajero Sucursal',
  asesor_crm: 'Asesor CRM'
};

const ETIQUETA_ACCION = {
  INICIO_SESION: { texto: 'Inicio Sesión', clase: 'erp-badge--verde', grupo: 'accesos' },
  CIERRE_SESION: { texto: 'Cierre Sesión', clase: 'erp-badge--uva', grupo: 'accesos' },
  INTENTO_FALLIDO: { texto: 'Intento Fallido', clase: 'erp-badge--naranja', grupo: 'accesos' },
  GESTION_USUARIO: { texto: 'Usuario', clase: 'erp-badge--amarillo', grupo: 'accesos' },
  ALTA_PRODUCTO: { texto: 'Alta SKU', clase: 'erp-badge--verde', grupo: 'cambios' },
  EDICION_PRECIO_DATOS: { texto: 'Edición SKU', clase: 'erp-badge--uva', grupo: 'cambios' },
  DESCUENTO_MASIVO: { texto: 'Descuento', clase: 'erp-badge--marca', grupo: 'cambios' },
  IMPORTACION_EXCEL: { texto: 'Excel', clase: 'erp-badge--verde', grupo: 'cambios' },
  VISIBILIDAD_WEB: { texto: 'Web', clase: 'erp-badge--amarillo', grupo: 'cambios' },
  ELIMINACION_BORRADOR: { texto: 'Borrador Elim.', clase: 'erp-badge--naranja', grupo: 'cambios' },
  BAJA_LOGICA: { texto: 'Baja SKU', clase: 'erp-badge--naranja', grupo: 'cambios' },
  REACTIVACION: { texto: 'Reactivación', clase: 'erp-badge--verde', grupo: 'cambios' },
  EDICION_BANNER: { texto: 'Banner', clase: 'erp-badge--amarillo', grupo: 'cambios' },
  ELIMINACION_BANNER: { texto: 'Banner Elim.', clase: 'erp-badge--naranja', grupo: 'cambios' },
  ENTRADA_LOTE: { texto: 'Lote PEPS', clase: 'erp-badge--verde', grupo: 'cambios' }
};

/* ─────────── FUNCIONES UTILITARIAS DE FORMATO Y FECHA (PUEBLA) ─────────── */

/**
 * Formatea una cantidad numérica a pesos mexicanos con dos decimales (ej. `$1,450.00`).
 *
 * @param {number|string} n Monto numérico.
 * @returns {string} Importe formateado.
 */
function dineroMX(n) {
  return '$' + Number(n || 0).toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Formatea montos grandes en notación compacta para ejes y barras de gráficas (`$1.2k`, `$2.4M`).
 *
 * @param {number|string} n Monto numérico.
 * @returns {string} Representación abreviada en pesos.
 */
function dineroCompacto(n) {
  const num = Number(n || 0);
  if (num >= 1000000) return `$${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `$${(num / 1000).toFixed(1)}k`;
  return `$${Math.round(num)}`;
}

/**
 * Convierte una fecha o ISO string a clave `YYYY-MM-DD` en zona horaria `America/Mexico_City`
 * para agrupar ventas de hoy, ayer, mes y serie diaria de 14 días sin desfases UTC.
 *
 * @param {Date|string|null|undefined} input Fecha fuente.
 * @returns {string} Fecha en formato `YYYY-MM-DD` o cadena vacía si es inválida.
 */
function fechaClaveMX(input) {
  if (!input) return '';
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
 * Genera una etiqueta corta de día (`lun 08`, `mar 09`) en español de México para la gráfica diaria.
 *
 * @param {string} fechaStr Clave de fecha en formato `YYYY-MM-DD`.
 * @returns {string} Etiqueta abreviada de día de semana y número de día.
 */
function etiquetaDiaCorto(fechaStr) {
  try {
    const d = new Date(`${fechaStr}T12:00:00-06:00`);
    const dia = new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Mexico_City',
      weekday: 'short'
    }).format(d);
    const num = fechaStr.slice(8, 10);
    return `${dia.replace('.', '').slice(0, 3)} ${num}`;
  } catch {
    return fechaStr.slice(5);
  }
}

/**
 * Convierte una fecha ISO a texto de antigüedad relativa (`Ahora`, `Hace 12m`, `Hace 3h` o fecha corta).
 *
 * @param {string|null|undefined} isoStr Marca de tiempo ISO.
 * @returns {string} Texto relativo legible para el monitor de actividad y personal.
 */
function tiempoRelativoCorto(isoStr) {
  if (!isoStr) return 'Sin registro';
  const fecha = new Date(isoStr);
  if (isNaN(fecha.getTime())) return 'Sin registro';

  const diffMin = Math.floor((Date.now() - fecha.getTime()) / 60000);
  if (diffMin < 1) return 'Ahora';
  if (diffMin < 60) return `Hace ${diffMin}m`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `Hace ${diffHrs}h`;

  return fecha.toLocaleDateString('es-MX', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}

/**
 * Formatea una cantidad junto con su sustantivo en singular o plural en español natural.
 *
 * @param {number} cantidad Valor numérico a evaluar.
 * @param {string} singular Forma en singular (cuando `cantidad === 1`).
 * @param {string} plural Forma en plural (para `0` o `>= 2`).
 * @returns {string} Texto natural pluralizado (ej. `"1 borrador"`, `"2 productos"`).
 */
function pluralizar(cantidad, singular, plural) {
  const n = Number(cantidad || 0);
  return `${n} ${n === 1 ? singular : plural}`;
}

/**
 * Verifica si un producto cuenta con una fotografía real cargada y no con el ícono de respaldo.
 *
 * @param {object} prod Registro de `tbl_productos`.
 * @returns {boolean} `true` si tiene imagen comercial distinta al placeholder corporativo.
 */
function tieneFotoReal(prod) {
  const url = String(prod?.imagen_url || '').trim().toLowerCase();
  if (!url || url === 'img/icono.png' || url === '/img/icono.png') return false;
  return true;
}

/* ─────────── RELOJ OFICIAL PUEBLA Y CORTE 16:30 HRS (AISLADO) ─────────── */

/**
 * Calcula la hora oficial en Puebla (`America/Mexico_City`), el saludo contextual
 * y el estado exacto del corte operativo de las **16:30:00 hrs** (jornada 09:00–16:30).
 * Por qué: usar comparación exacta en segundos (`segundosActuales <= 16 * 3600 + 30 * 60`)
 * garantiza paridad absoluta con la píldora superior de `src/app/(erp)/layout.jsx`.
 *
 * @returns {{
 *   horasMinutos: string,
 *   segundos: string,
 *   fechaTexto: string,
 *   saludo: string,
 *   antesDeCorte: boolean,
 *   estadoCorte: 'preapertura'|'jornada'|'cierre_proximo'|'cerrado',
 *   detalleCorte: string,
 *   progresoCorte: number
 * }} Estado completo del reloj y avance de jornada.
 */
function calcularEstadoRelojPuebla() {
  const ahora = new Date();
  const partesHora = new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(ahora).split(':');

  const hhStr = (partesHora[0] || '00').padStart(2, '0');
  const mmStr = (partesHora[1] || '00').padStart(2, '0');
  const ssStr = (partesHora[2] || '00').padStart(2, '0');

  const h = Number(hhStr);
  const m = Number(mmStr);
  const s = Number(ssStr);

  let saludo = 'Buenas noches';
  if (h >= 5 && h < 12) saludo = 'Buenos días';
  else if (h >= 12 && h < 19) saludo = 'Buenas tardes';

  const segundosActuales = h * 3600 + m * 60 + s;
  const segundosInicio = 9 * 3600;               // 09:00:00
  const segundosCierreProximo = 15 * 3600 + 30 * 60; // 15:30:00
  const segundosCorte = 16 * 3600 + 30 * 60;     // 16:30:00
  const antesDeCorte = segundosActuales <= segundosCorte;

  let estadoCorte = 'jornada';
  let detalleCorte = '';
  let progresoCorte = 0;

  if (segundosActuales < segundosInicio) {
    estadoCorte = 'preapertura';
    detalleCorte = 'Apertura 09:00 · Corte 16:30';
    progresoCorte = 0;
  } else if (segundosActuales <= segundosCierreProximo) {
    estadoCorte = 'jornada';
    const minRestTotal = Math.max(1, Math.ceil((segundosCorte - segundosActuales) / 60));
    const hrsRest = Math.floor(minRestTotal / 60);
    const minRest = minRestTotal % 60;
    detalleCorte = hrsRest > 0
      ? `Faltan ${hrsRest}h ${minRest}m para el corte`
      : `Faltan ${minRest} min para el corte`;
    progresoCorte = Math.max(
      0,
      Math.min(100, Math.round(((segundosActuales - segundosInicio) / (segundosCorte - segundosInicio)) * 100))
    );
  } else if (antesDeCorte) {
    estadoCorte = 'cierre_proximo';
    const minRest = Math.max(1, Math.ceil((segundosCorte - segundosActuales) / 60));
    detalleCorte = `Cierre próximo · Faltan ${minRest} min`;
    progresoCorte = Math.max(
      0,
      Math.min(100, Math.round(((segundosActuales - segundosInicio) / (segundosCorte - segundosInicio)) * 100))
    );
  } else {
    estadoCorte = 'cerrado';
    detalleCorte = 'Corte 16:30 cerrado · Turno siguiente';
    progresoCorte = 100;
  }

  const fechaCruda = new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  }).format(ahora);
  const fechaTexto = fechaCruda ? fechaCruda.charAt(0).toUpperCase() + fechaCruda.slice(1) : '';

  return {
    horasMinutos: `${hhStr}:${mmStr}`,
    segundos: ssStr,
    fechaTexto,
    saludo,
    antesDeCorte,
    estadoCorte,
    detalleCorte,
    progresoCorte
  };
}

/**
 * Tarjeta integrada de Hora Oficial de Puebla y progreso hacia el corte operativo de las 16:30 hrs.
 * Por qué: encapsular el `setInterval` de 1 segundo en un componente memoizado independiente
 * evita re-renderizar las gráficas, KPIs y tablas del Panel Ejecutivo 60 veces por minuto.
 *
 * @returns {JSX.Element} Tarjeta compacta con hora tabular, píldora de estado en una línea y barra `scaleX`.
 */
const RelojCorteCard = memo(function RelojCorteCard() {
  const [reloj, setReloj] = useState({
    horasMinutos: '--:--',
    segundos: '--',
    fechaTexto: 'Cargando fecha...',
    antesDeCorte: true,
    estadoCorte: 'preapertura',
    detalleCorte: 'Apertura 09:00 · Corte 16:30',
    progresoCorte: 0
  });

  useEffect(() => {
    const actualizar = () => setReloj(calcularEstadoRelojPuebla());
    const raf = requestAnimationFrame(actualizar);
    const timer = setInterval(actualizar, 1000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, []);

  const esJornadaActiva = reloj.estadoCorte === 'jornada';
  const esCierreProximo = reloj.estadoCorte === 'cierre_proximo';
  const esPreapertura = reloj.estadoCorte === 'preapertura';

  const clasePill = esJornadaActiva
    ? 'dash-clock-card__pill--verde'
    : esPreapertura
    ? 'dash-clock-card__pill--neutro'
    : 'dash-clock-card__pill--ambar';

  const fondoBarra = esPreapertura
    ? 'rgba(255, 255, 255, 0.28)'
    : esJornadaActiva
    ? 'linear-gradient(90deg, #EC008C 0%, #34D399 100%)'
    : esCierreProximo
    ? 'linear-gradient(90deg, #EC008C 0%, #FBBF24 100%)'
    : 'linear-gradient(90deg, #F59E0B 0%, #FDE68A 100%)';

  return (
    <div className="dash-clock-card" aria-label="Reloj oficial de Puebla y estado del corte operativo 16:30">
      <div className="dash-clock-card__top">
        <span className="dash-clock-card__kicker">Hora Oficial · Puebla, Méx.</span>
        <span className="dash-clock-card__live" title="Reloj sincronizado en vivo">
          <span
            className={`dash-clock-card__dot ${
              esJornadaActiva
                ? 'dash-clock-card__dot--verde'
                : esPreapertura
                ? 'dash-clock-card__dot--neutro'
                : 'dash-clock-card__dot--ambar'
            }`}
            aria-hidden="true"
          />
          <span>En vivo</span>
        </span>
      </div>

      <div className="dash-clock-card__time">
        <span>{reloj.horasMinutos}</span>
        <span className="dash-clock-card__sec">:{reloj.segundos}</span>
      </div>

      <div className="dash-clock-card__date">{reloj.fechaTexto}</div>

      <div className="dash-clock-card__divider" aria-hidden="true" />

      <div className={`dash-clock-card__pill ${clasePill}`}>
        <ErpIcon name="clock" size={12} />
        <span className="dash-clock-card__pill-txt">{reloj.detalleCorte}</span>
      </div>

      <div className="dash-cutoff-track" title="Avance de jornada hacia corte 16:30 hrs (09:00 - 16:30)">
        <div
          className="dash-cutoff-fill"
          style={{
            '--bar-scale': Math.max(0, Math.min(1, reloj.progresoCorte / 100)),
            background: fondoBarra
          }}
        />
      </div>

      <div className="dash-clock-card__foot dash-num">
        <span>09:00</span>
        <span>Corte 16:30 · {reloj.progresoCorte}%</span>
      </div>
    </div>
  );
});

/* ─────────── COMPONENTE PRINCIPAL DEL PANEL EJECUTIVO ─────────── */

/**
 * Tablero principal de SIGE Candy. Combina reloj de corte 4:30 PM, indicadores financieros
 * y operativos en vivo, gráfica interactiva de ventas (7/14 días), widget de pedidos recientes,
 * monitor de auditoría/personal y alertas accionables filtradas por rol RBAC.
 *
 * @returns {JSX.Element} Vista del Panel Ejecutivo de SIGE Candy.
 */
export default function DashboardErpPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [accesoAutorizado, setAccesoAutorizado] = useState(false);

  const [usuario, setUsuario] = useState({
    id_usuario: null,
    nombre: 'Administrador General',
    rol: '',
    correo: ''
  });

  // Estado ligero de saludo y corte (se actualiza cada 60 s; el segundero vive aislado en RelojCorteCard)
  const [estadoJornada, setEstadoJornada] = useState({
    saludo: 'Bienvenido',
    antesDeCorte: true
  });

  const [sincronizando, setSincronizando] = useState(false);
  const [refrescoConfirmado, setRefrescoConfirmado] = useState(false);
  const [syncTick, setSyncTick] = useState(0);
  const [ultimaSync, setUltimaSync] = useState('');
  const refrescoTimerRef = useRef(null);

  // Estados interactivos del dashboard
  const [rangoGrafica, setRangoGrafica] = useState(7); // 7 | 14 días
  const [diaHover, setDiaHover] = useState(null);
  const [filtroPedidos, setFiltroPedidos] = useState('todos'); // todos | pendientes | pagados | sucursal
  const [pedidoExpandidoId, setPedidoExpandidoId] = useState(null);
  const [tabMonitor, setTabMonitor] = useState('actividad'); // actividad | personal
  const [filtroActividad, setFiltroActividad] = useState('todos'); // todos | accesos | cambios

  const [datos, setDatos] = useState({
    publicados: 0,
    borradores: 0,
    borradoresSinFoto: 0,
    publicadosAgotados: 0,
    lotesActivos: 0,
    lotesPorCaducar: 0,
    bannersActivos: 0,
    pedidosPendientes: 0,
    pedidosMismoDia: 0,
    pedidosHoy: 0,
    ventasHoy: 0,
    ventasAyer: 0,
    ventasMes: 0,
    ticketPromedioMes: 0,
    pedidosPagadosMes: 0,
    pedidosPendPagoMes: 0,
    entregasDomicilioMes: 0,
    entregasSucursalMes: 0,
    pedidosCrudos: [],
    serie14Dias: [],
    actividadReciente: [],
    intentosFallidos24h: 0,
    personalResumen: [],
    totalUsuariosActivos: 0,
    totalUsuariosInactivos: 0,
    modulosExtra: []
  });

  /* ─────────── CONSULTA CONSOLIDADA DE MÉTRICAS Y SERIES ─────────── */

  /**
   * Consulta en paralelo las tablas operativas de Supabase y calcula todos los KPIs del tablero:
   * segmentación de catálogo (publicados/borradores/agotados), lotes PEPS por caducar (≤ 30 días),
   * ventas del día/ayer/mes, serie de 14 días y (para `admin`) actividad reciente y último acceso del equipo.
   *
   * @param {string} rolActual Rol RBAC del colaborador autenticado.
   * @param {boolean} [esManual=false] Si proviene del botón `Actualizar`, dispara el micro-pulso de confirmación.
   * @returns {Promise<void>}
   */
  const cargarMetricas = useCallback(async (rolActual, esManual = false) => {
    setSincronizando(true);
    const esAdmin = rolActual === 'admin';
    const ahora = new Date();
    const hoyKey = fechaClaveMX(ahora);
    const ayerKey = fechaClaveMX(new Date(ahora.getTime() - 24 * 60 * 60 * 1000));
    const mesKey = hoyKey.slice(0, 7);

    try {
      const consultasBase = [
        supabase.from('tbl_productos').select('id_producto, activo, publicado_web, stock_web, imagen_url'),
        supabase.from('tbl_lotes_peps').select('*'),
        supabase.from('tbl_pedidos').select('*'),
        supabase.from('tbl_promociones_banners').select('id_promocion, estado').eq('estado', 'Activo'),
        supabase.from('tbl_modulos_erp').select('*').eq('activo', true)
      ];

      if (esAdmin) {
        consultasBase.push(
          supabase
            .from('tbl_bitacora_auditoria')
            .select('*')
            .order('fecha_registro', { ascending: false })
            .limit(120),
          supabase
            .from('tbl_perfiles_usuarios')
            .select('id_usuario, nombre_completo, email, rol, sucursal_asignada, activo')
            .order('nombre_completo')
        );
      }

      const resultados = await Promise.all(consultasBase);

      const prods = resultados[0]?.data || [];
      const lotes = resultados[1]?.data || [];
      const pedidos = resultados[2]?.data || [];
      const banners = resultados[3]?.data || [];
      const modulos = resultados[4]?.data || [];
      const bitacora = esAdmin ? resultados[5]?.data || [] : [];
      const perfiles = esAdmin ? resultados[6]?.data || [] : [];

      // 1. Catálogo segmentado
      const activos = prods.filter(p => p.activo !== false);
      const publicadosList = activos.filter(p => p.publicado_web !== false);
      const borradoresList = activos.filter(p => p.publicado_web === false);
      const borradoresSinFoto = borradoresList.filter(p => !tieneFotoReal(p)).length;
      const publicadosAgotados = publicadosList.filter(p => Number(p.stock_web || 0) <= 0).length;

      // 2. Lotes PEPS
      const lotesEnRotacion = lotes.filter(
        l =>
          l.estado === 'Activo_en_Rotacion_PEPS' ||
          l.estado === 'Activo' ||
          (l.estado == null && Number(l.cantidad_disponible ?? l.cantidad_actual ?? 1) > 0)
      );
      const en30Dias = Date.now() + 30 * 24 * 60 * 60 * 1000;
      const lotesPorCaducar = lotesEnRotacion.filter(l => {
        if (!l.fecha_caducidad) return false;
        const ts = new Date(l.fecha_caducidad).getTime();
        return !isNaN(ts) && ts <= en30Dias;
      }).length;

      // 3. Pedidos reales y serie diaria de 14 días
      const pedidosOrdenados = [...pedidos].sort((a, b) => {
        const fa = new Date(a.fecha_pedido || a.created_at || 0).getTime();
        const fb = new Date(b.fecha_pedido || b.created_at || 0).getTime();
        return fb - fa;
      });

      const pedidosValidos = pedidosOrdenados.filter(p => {
        const est = String(p.estado_pedido || '').toLowerCase();
        return est !== 'cancelado' && est !== 'rechazado';
      });

      const pedidosPendientesList = pedidosValidos.filter(p => {
        const est = String(p.estado_pedido || '').toLowerCase();
        return est !== 'entregado' && est !== 'completado';
      });

      const pedidosMismoDia = pedidosPendientesList.filter(p => p.turno_surtido === 'mismo_dia').length;
      const pedidosDeHoy = pedidosValidos.filter(p => fechaClaveMX(p.fecha_pedido || p.created_at) === hoyKey);
      const pedidosDeAyer = pedidosValidos.filter(p => fechaClaveMX(p.fecha_pedido || p.created_at) === ayerKey);
      const pedidosDelMes = pedidosValidos.filter(p => fechaClaveMX(p.fecha_pedido || p.created_at).startsWith(mesKey));

      const ventasHoy = pedidosDeHoy.reduce((acc, p) => acc + Number(p.total || 0), 0);
      const ventasAyer = pedidosDeAyer.reduce((acc, p) => acc + Number(p.total || 0), 0);
      const ventasMes = pedidosDelMes.reduce((acc, p) => acc + Number(p.total || 0), 0);
      const ticketPromedioMes = pedidosDelMes.length > 0 ? ventasMes / pedidosDelMes.length : 0;

      const pedidosPagadosMes = pedidosDelMes.filter(
        p => String(p.estado_pago || '').toLowerCase() === 'pagado'
      ).length;
      const pedidosPendPagoMes = pedidosDelMes.length - pedidosPagadosMes;
      const entregasDomicilioMes = pedidosDelMes.filter(
        p => String(p.tipo_entrega || '').toLowerCase() === 'domicilio'
      ).length;
      const entregasSucursalMes = pedidosDelMes.filter(
        p => String(p.tipo_entrega || '').toLowerCase() === 'sucursal'
      ).length;

      // Construir serie de los últimos 14 días
      const mapaPorDia = new Map();
      pedidosValidos.forEach(p => {
        const k = fechaClaveMX(p.fecha_pedido || p.created_at);
        if (!k) return;
        const actual = mapaPorDia.get(k) || { monto: 0, pedidos: 0 };
        actual.monto += Number(p.total || 0);
        actual.pedidos += 1;
        mapaPorDia.set(k, actual);
      });

      const serie14Dias = [];
      for (let i = 13; i >= 0; i--) {
        const d = new Date(ahora.getTime() - i * 24 * 60 * 60 * 1000);
        const key = fechaClaveMX(d);
        const info = mapaPorDia.get(key) || { monto: 0, pedidos: 0 };
        serie14Dias.push({
          fecha: key,
          etiqueta: etiquetaDiaCorto(key),
          esHoy: key === hoyKey,
          monto: Number(info.monto.toFixed(2)),
          pedidos: info.pedidos
        });
      }

      // 4. Bitácora y personal
      const hace24h = Date.now() - 24 * 60 * 60 * 1000;
      const intentosFallidos24h = bitacora.filter(
        r => r.tipo_accion === 'INTENTO_FALLIDO' && new Date(r.fecha_registro).getTime() >= hace24h
      ).length;

      const ultimoAccesoPorUsuario = new Map();
      bitacora.forEach(r => {
        if (r.tipo_accion !== 'INICIO_SESION') return;
        const idKey = r.usuario_id ? `id:${r.usuario_id}` : null;
        const mailKey = r.usuario_correo ? `mail:${String(r.usuario_correo).toLowerCase()}` : null;
        const nomKey = r.usuario_nombre ? `nom:${String(r.usuario_nombre).toLowerCase()}` : null;
        if (idKey && !ultimoAccesoPorUsuario.has(idKey)) ultimoAccesoPorUsuario.set(idKey, r.fecha_registro);
        if (mailKey && !ultimoAccesoPorUsuario.has(mailKey)) ultimoAccesoPorUsuario.set(mailKey, r.fecha_registro);
        if (nomKey && !ultimoAccesoPorUsuario.has(nomKey)) ultimoAccesoPorUsuario.set(nomKey, r.fecha_registro);
      });

      const personalResumen = perfiles
        .map(u => {
          const ultimo =
            ultimoAccesoPorUsuario.get(`id:${u.id_usuario}`) ||
            ultimoAccesoPorUsuario.get(`mail:${String(u.email || '').toLowerCase()}`) ||
            ultimoAccesoPorUsuario.get(`nom:${String(u.nombre_completo || '').toLowerCase()}`) ||
            null;
          return { ...u, ultimo_acceso: ultimo };
        })
        .sort((a, b) => {
          const ta = a.ultimo_acceso ? new Date(a.ultimo_acceso).getTime() : 0;
          const tb = b.ultimo_acceso ? new Date(b.ultimo_acceso).getTime() : 0;
          return tb - ta;
        });

      setDatos({
        publicados: publicadosList.length,
        borradores: borradoresList.length,
        borradoresSinFoto,
        publicadosAgotados,
        lotesActivos: lotesEnRotacion.length,
        lotesPorCaducar,
        bannersActivos: banners.length,
        pedidosPendientes: pedidosPendientesList.length,
        pedidosMismoDia,
        pedidosHoy: pedidosDeHoy.length,
        ventasHoy,
        ventasAyer,
        ventasMes,
        ticketPromedioMes,
        pedidosPagadosMes,
        pedidosPendPagoMes,
        entregasDomicilioMes,
        entregasSucursalMes,
        pedidosCrudos: pedidosOrdenados.slice(0, 20),
        serie14Dias,
        actividadReciente: bitacora.slice(0, 20),
        intentosFallidos24h,
        personalResumen: personalResumen.slice(0, 8),
        totalUsuariosActivos: perfiles.filter(u => u.activo !== false).length,
        totalUsuariosInactivos: perfiles.filter(u => u.activo === false).length,
        modulosExtra: modulos
      });

      setUltimaSync(
        new Intl.DateTimeFormat('es-MX', {
          timeZone: 'America/Mexico_City',
          hour: '2-digit',
          minute: '2-digit'
        }).format(new Date())
      );
      setSyncTick(prev => prev + 1);

      if (esManual) {
        if (refrescoTimerRef.current) clearTimeout(refrescoTimerRef.current);
        setRefrescoConfirmado(true);
        refrescoTimerRef.current = setTimeout(() => {
          setRefrescoConfirmado(false);
          refrescoTimerRef.current = null;
        }, 700);
      }
    } catch (err) {
      console.warn('[Dashboard SIGE Candy]:', err);
    } finally {
      setSincronizando(false);
    }
  }, [supabase]);

  /* ─────────── SINCRONIZACIÓN DE JORNADA, SESIÓN Y REALTIME ─────────── */

  useEffect(() => {
    let rolDetectado = '';
    let usuarioParseado = null;
    try {
      const guardada = localStorage.getItem('candy_erp_sesion');
      if (guardada) {
        usuarioParseado = JSON.parse(guardada);
        rolDetectado = String(usuarioParseado?.rol || '').trim();
      }
    } catch (_) {}

    // Guard RBAC (`RN_S01`): el Panel Ejecutivo (/dashboard) es exclusivo del rol `admin`.
    if (rolDetectado !== 'admin') {
      router.replace('/inicio');
      return;
    }

    const sincronizarJornada = () => {
      const { saludo, antesDeCorte } = calcularEstadoRelojPuebla();
      setEstadoJornada(prev =>
        prev.saludo === saludo && prev.antesDeCorte === antesDeCorte
          ? prev
          : { saludo, antesDeCorte }
      );
    };

    // Por qué: diferir la hidratación de usuario, jornada y primera carga a `requestAnimationFrame`
    // evita llamadas síncronas a `setState` dentro del cuerpo del efecto y previene desajustes SSR.
    const rafJornada = requestAnimationFrame(() => {
      setAccesoAutorizado(true);
      if (usuarioParseado) setUsuario(usuarioParseado);
      sincronizarJornada();
      cargarMetricas(rolDetectado);
    });
    const timerJornada = setInterval(sincronizarJornada, 60000);

    // Suscripción en tiempo real para mantener vivo el tablero
    const canal = supabase
      .channel('dashboard-sige-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_pedidos' }, () => cargarMetricas(rolDetectado))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_productos' }, () => cargarMetricas(rolDetectado))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tbl_bitacora_auditoria' }, () => cargarMetricas(rolDetectado))
      .subscribe();

    return () => {
      cancelAnimationFrame(rafJornada);
      clearInterval(timerJornada);
      if (refrescoTimerRef.current) clearTimeout(refrescoTimerRef.current);
      supabase.removeChannel(canal);
    };
  }, [cargarMetricas, router, supabase]);

  /* ─────────── VALORES DERIVADOS, FILTROS Y ALERTAS OPERATIVAS ─────────── */

  const esAdmin = usuario.rol === 'admin';
  const modulosDelPerfil = MATRIZ_MODULOS.filter(m => m.roles.includes(usuario.rol));

  // Derivados para la gráfica
  const serieVisible = useMemo(
    () => (rangoGrafica === 7 ? datos.serie14Dias.slice(-7) : datos.serie14Dias),
    [datos.serie14Dias, rangoGrafica]
  );

  const maxMontoGrafica = useMemo(() => {
    const max = Math.max(...serieVisible.map(d => d.monto), 0);
    return max > 0 ? max : 1;
  }, [serieVisible]);

  const totalPeriodoGrafica = useMemo(
    () => serieVisible.reduce((acc, d) => acc + d.monto, 0),
    [serieVisible]
  );

  const pedidosPeriodoGrafica = useMemo(
    () => serieVisible.reduce((acc, d) => acc + d.pedidos, 0),
    [serieVisible]
  );

  // Variación hoy vs ayer
  const variacionHoy = useMemo(() => {
    if (datos.ventasAyer <= 0 && datos.ventasHoy <= 0) return { texto: 'Sin movimiento ayer', tipo: 'neutro' };
    if (datos.ventasAyer <= 0 && datos.ventasHoy > 0) return { texto: '+100% vs ayer', tipo: 'sube' };
    const pct = Math.round(((datos.ventasHoy - datos.ventasAyer) / datos.ventasAyer) * 100);
    return {
      texto: `${pct >= 0 ? '+' : ''}${pct}% vs ayer`,
      tipo: pct >= 0 ? 'sube' : 'baja'
    };
  }, [datos.ventasHoy, datos.ventasAyer]);

  // Salud catálogo
  const totalCatalogoActivo = datos.publicados + datos.borradores;
  const pctPublicado = totalCatalogoActivo > 0 ? Math.round((datos.publicados / totalCatalogoActivo) * 100) : 100;

  // Proporción modalidades entrega del mes (sin forzar 50/50 cuando no hay pedidos)
  const totalEntregasMes = datos.entregasDomicilioMes + datos.entregasSucursalMes;
  const pctDomicilio = totalEntregasMes > 0 ? Math.round((datos.entregasDomicilioMes / totalEntregasMes) * 100) : 0;

  // Pedidos filtrados en el widget
  const pedidosFiltradosWidget = useMemo(() => {
    return datos.pedidosCrudos
      .filter(p => {
        const est = String(p.estado_pedido || '').toLowerCase();
        const pago = String(p.estado_pago || '').toLowerCase();
        const ent = String(p.tipo_entrega || '').toLowerCase();
        if (filtroPedidos === 'pendientes') return est !== 'entregado' && est !== 'completado' && est !== 'cancelado';
        if (filtroPedidos === 'pagados') return pago === 'pagado';
        if (filtroPedidos === 'sucursal') return ent === 'sucursal';
        return true;
      })
      .slice(0, 6);
  }, [datos.pedidosCrudos, filtroPedidos]);

  // Actividad filtrada en el monitor
  const actividadFiltrada = useMemo(() => {
    return datos.actividadReciente
      .filter(r => {
        if (filtroActividad === 'todos') return true;
        const grupo = ETIQUETA_ACCION[r.tipo_accion]?.grupo || 'cambios';
        return grupo === filtroActividad;
      })
      .slice(0, 7);
  }, [datos.actividadReciente, filtroActividad]);

  // Alertas operativas accionables en español natural (pluralización exacta)
  const alertasOperativas = [
    esAdmin && datos.intentosFallidos24h > 0 && {
      id: 'fallidos',
      nivel: 'critico',
      icono: 'lock',
      titulo: `${pluralizar(datos.intentosFallidos24h, 'intento fallido', 'intentos fallidos')} de acceso (24 h)`,
      detalle: 'Revisa los correos y equipos rechazados en la bitácora.',
      ruta: '/auditoria',
      accion: 'Auditar'
    },
    (esAdmin || usuario.rol === 'almacen_2norte') && datos.pedidosMismoDia > 0 && {
      id: 'corte',
      nivel: 'advertencia',
      icono: 'clock',
      titulo: `${pluralizar(datos.pedidosMismoDia, 'pedido', 'pedidos')} para surtido de hoy`,
      detalle: estadoJornada.antesDeCorte ? 'En cola antes del corte de las 16:30 hrs.' : 'Pendientes tras el corte operativo.',
      ruta: '/surtido-picking',
      accion: 'Surtir'
    },
    (esAdmin || usuario.rol === 'almacen_2norte') && datos.lotesPorCaducar > 0 && {
      id: 'caducidad',
      nivel: 'critico',
      icono: 'box',
      titulo: `${pluralizar(datos.lotesPorCaducar, 'lote PEPS', 'lotes PEPS')} por caducar (≤ 30 días)`,
      detalle: 'Priorizar rotación de salida en Sucursal 2 Norte.',
      ruta: '/almacen-peps',
      accion: 'Lotes'
    },
    esAdmin && datos.publicadosAgotados > 0 && {
      id: 'agotados',
      nivel: 'advertencia',
      icono: 'alert',
      titulo: `${pluralizar(datos.publicadosAgotados, 'producto', 'productos')} sin stock en tienda`,
      detalle:
        datos.publicadosAgotados === 1
          ? 'Aparece como "Agotado" para los clientes en la tienda web.'
          : 'Aparecen como "Agotado" para los clientes en la tienda web.',
      ruta: '/catalogo-admin',
      accion: 'Catálogo'
    },
    esAdmin && datos.borradores > 0 && {
      id: 'borradores',
      nivel: 'info',
      icono: 'clipboard',
      titulo:
        datos.borradoresSinFoto > 0
          ? `${pluralizar(datos.borradores, 'borrador pendiente', 'borradores pendientes')} en catálogo`
          : `${pluralizar(datos.borradores, 'borrador listo', 'borradores listos')} para publicar`,
      detalle:
        datos.borradoresSinFoto > 0
          ? `${pluralizar(datos.borradoresSinFoto, 'pendiente', 'pendientes')} de fotografía antes de publicar.`
          : datos.borradores === 1
          ? 'Cuenta con fotografía lista para publicación.'
          : 'Todos cuentan con fotografía lista para publicación.',
      ruta: '/catalogo-admin',
      accion: 'Revisar'
    }
  ].filter(Boolean);

  const tieneVentasEnPeriodo = totalPeriodoGrafica > 0;
  const hayVariacionVentas = datos.ventasHoy > 0 || datos.ventasAyer > 0;

  if (!accesoAutorizado) return null;

  return (
    <div className="dash-root">
      <style>{`
        /* ── Tokens y animaciones GPU del Panel Ejecutivo (--erp-*) ── */
        .dash-root {
          display: flex;
          flex-direction: column;
          gap: 16px;
        }
        @keyframes dashFadeUp {
          from { opacity: 0; transform: translateY(8px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes dashViewSwap {
          from { opacity: 0; transform: translateY(4px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes dashGrowX {
          from { transform: scaleX(0); }
          to   { transform: scaleX(var(--bar-scale, 1)); }
        }
        @keyframes dashGrowY {
          from { transform: scaleY(0); }
          to   { transform: scaleY(var(--bar-y, 1)); }
        }
        @keyframes dashSpin {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }
        @keyframes dashConfirmPulse {
          0%   { transform: scale(1); }
          40%  { transform: scale(1.03); }
          100% { transform: scale(1); }
        }
        .dash-stagger-1 { animation: dashFadeUp 260ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) both; }
        .dash-stagger-2 { animation: dashFadeUp 260ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) 35ms both; }
        .dash-stagger-3 { animation: dashFadeUp 260ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) 70ms both; }
        .dash-stagger-4 { animation: dashFadeUp 260ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) 105ms both; }
        .dash-view-swap {
          animation: dashViewSwap 180ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) both;
        }
        .dash-spin {
          display: inline-flex;
          animation: dashSpin 680ms linear infinite;
        }
        .dash-num {
          font-variant-numeric: tabular-nums;
        }
        .dash-chev {
          transition: transform 180ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1));
          flex-shrink: 0;
        }

        /* ── Nivel 1: Hero ejecutivo compacto con botones píldora ── */
        .dash-hero {
          position: relative;
          overflow: hidden;
          border-radius: 16px;
          padding: 22px 26px;
          background:
            linear-gradient(rgba(255, 255, 255, 0.032) 1px, transparent 1px),
            linear-gradient(90deg, rgba(255, 255, 255, 0.032) 1px, transparent 1px),
            radial-gradient(640px 260px at 88% 10%, rgba(236, 0, 140, 0.16), transparent 65%),
            linear-gradient(135deg, #1F092B 0%, #2C0B3F 58%, #340E49 100%);
          background-size: 28px 28px, 28px 28px, 100% 100%, 100% 100%;
          border: 1px solid rgba(255, 255, 255, 0.08);
          box-shadow: 0 12px 30px -14px rgba(31, 9, 43, 0.35);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 24px;
          color: #FFFFFF;
        }
        @media (max-width: 960px) {
          .dash-hero {
            flex-direction: column;
            align-items: stretch;
            padding: 20px;
          }
        }
        .dash-hero__info {
          min-width: 0;
          flex: 1;
        }
        .dash-hero__eyebrow {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.07em;
          text-transform: uppercase;
          color: rgba(237, 231, 242, 0.72);
          margin-bottom: 6px;
        }
        .dash-hero__title {
          font-size: clamp(20px, 2vw, 25px);
          font-weight: 700;
          letter-spacing: -0.02em;
          line-height: 1.2;
          margin: 0 0 6px;
          color: #FFFFFF;
        }
        .dash-hero__sub {
          font-size: 13px;
          color: rgba(237, 231, 242, 0.8);
          line-height: 1.5;
          margin: 0;
          max-width: 62ch;
        }
        .dash-hero__actions {
          display: flex;
          flex-wrap: wrap;
          gap: 9px;
          margin-top: 15px;
        }
        .dash-btn-primary {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 9px 18px;
          border-radius: 999px;
          background: var(--erp-magenta, #EC008C);
          color: #FFFFFF;
          font-size: 13px;
          font-weight: 600;
          border: 1px solid rgba(255, 255, 255, 0.1);
          text-decoration: none;
          cursor: pointer;
          transition: background-color 180ms var(--erp-ease), transform 180ms var(--erp-ease), box-shadow 180ms var(--erp-ease);
        }
        .dash-btn-primary:hover {
          background: var(--erp-magenta-hover, #D6007F);
          box-shadow: 0 10px 22px -6px rgba(236, 0, 140, 0.55);
          transform: translateY(-2px);
        }
        .dash-btn-primary:active {
          transform: translateY(0) scale(0.97);
        }
        .dash-btn-glass {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 9px 16px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.08);
          color: rgba(255, 255, 255, 0.92);
          font-size: 13px;
          font-weight: 600;
          border: 1px solid rgba(255, 255, 255, 0.16);
          text-decoration: none;
          cursor: pointer;
          transition: background-color 180ms var(--erp-ease), border-color 180ms var(--erp-ease), transform 180ms var(--erp-ease), box-shadow 180ms var(--erp-ease);
        }
        .dash-btn-glass:hover:not(:disabled) {
          background: rgba(255, 255, 255, 0.14);
          border-color: rgba(255, 255, 255, 0.28);
          box-shadow: 0 8px 18px -8px rgba(0, 0, 0, 0.35);
          transform: translateY(-2px);
        }
        .dash-btn-glass:active:not(:disabled) {
          transform: translateY(0) scale(0.97);
        }
        .dash-btn-glass:disabled {
          opacity: 0.68;
          cursor: default;
        }
        .dash-btn-glass--ok {
          border-color: rgba(110, 231, 183, 0.45);
          background: rgba(16, 185, 129, 0.16);
          animation: dashConfirmPulse 360ms var(--erp-ease);
        }

        /* Tarjeta integrada de Hora Puebla + Corte 16:30 hrs */
        .dash-clock-card {
          flex-shrink: 0;
          width: 288px;
          padding: 16px 18px 15px;
          border-radius: 16px;
          background: linear-gradient(180deg, rgba(255, 255, 255, 0.085) 0%, rgba(255, 255, 255, 0.045) 100%);
          border: 1px solid rgba(255, 255, 255, 0.11);
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.14),
            0 10px 26px rgba(15, 4, 22, 0.2);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          transition: border-color 220ms var(--erp-ease), background 220ms var(--erp-ease);
        }
        .dash-clock-card:hover {
          border-color: rgba(255, 255, 255, 0.18);
        }
        @media (max-width: 960px) {
          .dash-clock-card {
            width: 100%;
          }
        }
        .dash-clock-card__top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 5px;
        }
        .dash-clock-card__kicker {
          font-size: 10px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: rgba(237, 231, 242, 0.64);
        }
        .dash-clock-card__live {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 10px;
          font-weight: 600;
          color: rgba(237, 231, 242, 0.68);
        }
        .dash-clock-card__dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          flex-shrink: 0;
        }
        .dash-clock-card__dot--verde {
          background: #34D399;
          box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.22);
        }
        .dash-clock-card__dot--ambar {
          background: #FBBF24;
          box-shadow: 0 0 0 3px rgba(251, 191, 36, 0.2);
        }
        .dash-clock-card__dot--neutro {
          background: rgba(237, 231, 242, 0.58);
        }
        .dash-clock-card__time {
          display: flex;
          align-items: baseline;
          gap: 2px;
          font-size: 29px;
          font-weight: 700;
          letter-spacing: -0.025em;
          line-height: 1.08;
          color: #FFFFFF;
          font-variant-numeric: tabular-nums;
        }
        .dash-clock-card__sec {
          font-size: 15px;
          font-weight: 600;
          color: rgba(237, 231, 242, 0.56);
        }
        .dash-clock-card__date {
          font-size: 11.5px;
          color: rgba(237, 231, 242, 0.72);
          margin-top: 3px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .dash-clock-card__divider {
          height: 1px;
          background: rgba(255, 255, 255, 0.08);
          margin: 11px 0 10px;
        }
        .dash-clock-card__pill {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          max-width: 100%;
          padding: 4px 10px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          line-height: 1.25;
          white-space: nowrap;
          transition: background 220ms var(--erp-ease), color 220ms var(--erp-ease), border-color 220ms var(--erp-ease);
        }
        .dash-clock-card__pill-txt {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .dash-clock-card__pill--verde {
          background: rgba(16, 185, 129, 0.16);
          border: 1px solid rgba(110, 231, 183, 0.28);
          color: #6EE7B7;
        }
        .dash-clock-card__pill--ambar {
          background: rgba(245, 158, 11, 0.16);
          border: 1px solid rgba(253, 230, 138, 0.28);
          color: #FDE68A;
        }
        .dash-clock-card__pill--neutro {
          background: rgba(255, 255, 255, 0.09);
          border: 1px solid rgba(255, 255, 255, 0.14);
          color: rgba(237, 231, 242, 0.86);
        }
        .dash-cutoff-track {
          width: 100%;
          height: 5px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.13);
          overflow: hidden;
          margin-top: 9px;
        }
        .dash-cutoff-fill {
          width: 100%;
          height: 100%;
          border-radius: 999px;
          transform-origin: left center;
          transform: scaleX(var(--bar-scale, 0));
          transition: transform 520ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)), background 300ms ease;
        }
        .dash-clock-card__foot {
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 10.5px;
          color: rgba(237, 231, 242, 0.56);
          margin-top: 6px;
        }

        /* ── Nivel 2: 4 Tarjetas KPI ejecutivas ── */
        .dash-kpi-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 14px;
        }
        @media (max-width: 1120px) {
          .dash-kpi-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }
        @media (max-width: 620px) {
          .dash-kpi-grid {
            grid-template-columns: 1fr;
          }
        }
        .dash-kpi-card {
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 10px;
          padding: 18px 20px;
          background: var(--erp-surface, #FFFFFF);
          border: 1px solid var(--erp-border, #EAE6F0);
          border-radius: 14px;
          box-shadow: var(--erp-shadow-card);
          text-decoration: none;
          color: inherit;
          transition: transform 200ms var(--erp-ease), box-shadow 200ms var(--erp-ease), border-color 200ms var(--erp-ease);
        }
        .dash-kpi-card:hover {
          transform: translateY(-2px);
          border-color: var(--erp-border-strong, #D8CDE6);
          box-shadow: var(--erp-shadow-card-hover);
        }
        .dash-kpi-card__top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 8px;
        }
        .dash-kpi-card__label {
          font-size: 12px;
          font-weight: 600;
          color: var(--erp-text-2, #5A4F6B);
        }
        .dash-kpi-card__ico {
          width: 34px;
          height: 34px;
          border-radius: 10px;
          background: var(--erp-icon-bg, #F4F1F8);
          color: var(--erp-uva, #3C1053);
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }
        .dash-kpi-card__val-wrap {
          display: flex;
          align-items: baseline;
          gap: 5px;
          min-width: 0;
        }
        .dash-kpi-card__val {
          font-size: 26px;
          font-weight: 800;
          letter-spacing: -0.025em;
          line-height: 1.1;
          color: var(--erp-text, #181222);
          font-variant-numeric: tabular-nums;
        }
        .dash-kpi-card__unit {
          font-size: 13.5px;
          font-weight: 600;
          color: var(--erp-text-muted, #847A94);
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
        }
        .dash-chip {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          font-size: 11px;
          font-weight: 600;
          padding: 3px 9px;
          border-radius: 999px;
          white-space: nowrap;
        }
        .dash-chip--neutro {
          background: var(--erp-icon-bg, #F4F1F8);
          color: var(--erp-text-2, #5A4F6B);
        }
        .dash-chip--magenta {
          background: rgba(236, 0, 140, 0.09);
          color: var(--erp-magenta, #EC008C);
        }
        .dash-chip--verde {
          background: var(--erp-success-bg, #ECFDF5);
          color: var(--erp-success-text, #047857);
        }
        .dash-chip--ambar {
          background: var(--erp-amber-bg, #FFFBEB);
          color: var(--erp-amber-text, #92400E);
        }
        .dash-chip--danger {
          background: var(--erp-danger-bg, #FEF2F4);
          color: var(--erp-danger-text, #B4233C);
        }
        .dash-mini-bar {
          width: 100%;
          height: 5px;
          border-radius: 999px;
          background: #EFEBF4;
          overflow: hidden;
        }
        .dash-mini-bar > i {
          display: block;
          width: 100%;
          height: 100%;
          border-radius: 999px;
          transform-origin: left center;
          transform: scaleX(var(--bar-scale, 0));
          animation: dashGrowX 480ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) both;
          transition: transform 420ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1));
        }

        /* ── Nivel 3: Franja compacta de accesos rápidos en estilo píldora ── */
        .dash-quick-strip {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 9px;
        }
        .dash-quick-strip__label {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.07em;
          color: var(--erp-text-muted, #847A94);
          margin-right: 4px;
          white-space: nowrap;
        }
        .dash-quick-chip {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 7px 10px 7px 9px;
          border-radius: 999px;
          background: var(--erp-surface, #FFFFFF);
          border: 1px solid var(--erp-border, #EAE6F0);
          box-shadow: var(--erp-shadow-card);
          color: var(--erp-text, #181222);
          font-size: 12.5px;
          font-weight: 600;
          text-decoration: none;
          white-space: nowrap;
          transition: transform 180ms var(--erp-ease), box-shadow 180ms var(--erp-ease), border-color 180ms var(--erp-ease), background-color 180ms var(--erp-ease);
        }
        .dash-quick-chip:hover {
          transform: translateY(-2px);
          border-color: var(--erp-border-strong, #D8CDE6);
          box-shadow: var(--erp-shadow-card-hover);
        }
        .dash-quick-chip:active {
          transform: translateY(0) scale(0.97);
        }
        .dash-quick-chip__ico {
          width: 24px;
          height: 24px;
          border-radius: 999px;
          background: var(--erp-icon-bg, #F4F1F8);
          color: var(--erp-uva, #3C1053);
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }
        .dash-quick-chip__badge {
          min-width: 22px;
          height: 22px;
          padding: 0 6px;
          border-radius: 999px;
          display: inline-grid;
          place-items: center;
          font-size: 11px;
          font-weight: 700;
          font-variant-numeric: tabular-nums;
          background: var(--erp-icon-bg, #F4F1F8);
          color: var(--erp-text-2, #5A4F6B);
        }
        .dash-quick-chip__badge--pendiente {
          background: rgba(236, 0, 140, 0.11);
          color: var(--erp-magenta, #EC008C);
        }
        .dash-quick-chip__badge--alerta {
          background: var(--erp-amber-bg, #FFFBEB);
          color: var(--erp-amber-text, #92400E);
          border: 1px solid var(--erp-amber-border, #FDE68A);
        }

        /* ── Nivel 4: Espacio operativo en 2 columnas ── */
        .dash-bento {
          display: grid;
          grid-template-columns: minmax(0, 1.36fr) minmax(0, 1fr);
          gap: 16px;
          align-items: start;
        }
        @media (max-width: 1080px) {
          .dash-bento {
            grid-template-columns: 1fr;
          }
        }

        /* Controles segmentados en formato píldora (999px) */
        .dash-pills {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          padding: 3px;
          border-radius: 999px;
          background: #F3F0F7;
          border: 1px solid #EAE6F0;
          flex-shrink: 0;
        }
        .dash-pill {
          border: none;
          background: transparent;
          color: var(--erp-text-2, #5A4F6B);
          font-size: 11.5px;
          font-weight: 600;
          padding: 5px 12px;
          border-radius: 999px;
          cursor: pointer;
          white-space: nowrap;
          transition: background-color 220ms var(--erp-ease), color 220ms var(--erp-ease), box-shadow 220ms var(--erp-ease), transform 160ms var(--erp-ease);
        }
        .dash-pill:hover:not(.activo) {
          color: var(--erp-text);
        }
        .dash-pill:active {
          transform: scale(0.97);
        }
        .dash-pill.activo {
          background: #FFFFFF;
          color: var(--erp-uva, #3C1053);
          font-weight: 700;
          box-shadow: 0 2px 6px rgba(36, 11, 48, 0.09);
        }
        .dash-header-link {
          margin-left: auto;
          display: inline-flex;
          align-items: center;
          gap: 3px;
          font-size: 12px;
          font-weight: 600;
          color: var(--erp-magenta, #EC008C);
          text-decoration: none;
          white-space: nowrap;
          flex-shrink: 0;
          padding: 4px 2px;
          transition: color 160ms var(--erp-ease);
        }
        .dash-header-link:hover {
          color: var(--erp-magenta-hover, #D6007F);
        }
        .dash-header-link:hover .dash-chev {
          transform: translateX(3.5px);
        }

        /* Gráfica de ventas (clases prefijadas para evitar colisión con .vacio de tienda) */
        .dash-chart-box {
          position: relative;
          padding: 10px 6px 4px;
        }
        .dash-chart-empty-note {
          text-align: center;
          font-size: 12px;
          color: var(--erp-text-muted, #847A94);
          padding: 18px 8px 6px;
        }
        .dash-chart-bars {
          display: grid;
          align-items: end;
          gap: 8px;
          height: 146px;
          padding-top: 22px;
          border-bottom: 1px solid var(--erp-border, #EAE6F0);
        }
        .dash-chart-bars--cero {
          height: 54px;
          padding-top: 10px;
        }
        .dash-bar-col {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: flex-end;
          height: 100%;
          cursor: pointer;
          position: relative;
        }
        .dash-bar-track {
          width: 100%;
          flex: 1;
          display: flex;
          align-items: flex-end;
          justify-content: center;
        }
        .dash-bar-fill {
          width: 100%;
          max-width: 28px;
          height: 100%;
          border-radius: 7px 7px 2px 2px;
          background: linear-gradient(180deg, #EC008C 0%, #7C156E 100%);
          transform-origin: bottom center;
          transform: scaleY(var(--bar-y, 0.12));
          animation: dashGrowY 420ms var(--erp-ease, cubic-bezier(0.22, 1, 0.36, 1)) both;
          transition: transform 200ms var(--erp-ease), filter 160ms var(--erp-ease);
        }
        .dash-bar-fill--hoy {
          background: linear-gradient(180deg, #EC008C 0%, #3C1053 100%);
          box-shadow: 0 4px 12px -4px rgba(236, 0, 140, 0.42);
        }
        .dash-bar-fill--vacio {
          width: 100%;
          max-width: 22px;
          height: 6px;
          border-radius: 999px;
          background: #E5DFEE;
          margin-bottom: 3px;
          transition: background-color 180ms var(--erp-ease), transform 180ms var(--erp-ease);
        }
        .dash-bar-fill--vacio-hoy {
          background: rgba(236, 0, 140, 0.38);
        }
        .dash-bar-col:hover .dash-bar-fill {
          filter: brightness(1.06);
        }
        .dash-bar-col:hover .dash-bar-fill--vacio {
          background: #D4C8E4;
          transform: scaleX(1.08);
        }
        .dash-bar-col:hover .dash-bar-fill--vacio-hoy {
          background: rgba(236, 0, 140, 0.62);
        }
        .dash-bar-val {
          font-size: 10px;
          font-weight: 700;
          font-variant-numeric: tabular-nums;
          color: var(--erp-uva);
          margin-bottom: 4px;
          opacity: 0;
          transform: translateY(3px);
          transition: opacity 150ms var(--erp-ease), transform 150ms var(--erp-ease);
          white-space: nowrap;
        }
        .dash-bar-col:hover .dash-bar-val,
        .dash-bar-col.seleccionado .dash-bar-val {
          opacity: 1;
          transform: translateY(0);
        }
        .dash-bar-labels {
          display: grid;
          gap: 8px;
          margin-top: 8px;
          text-align: center;
        }
        .dash-bar-lbl {
          font-size: 10.5px;
          font-weight: 500;
          color: var(--erp-text-muted);
          text-transform: capitalize;
        }
        .dash-bar-lbl--hoy {
          color: var(--erp-magenta);
          font-weight: 700;
        }
        /* Franja inferior unificada del mes (sin cajas anidadas) */
        .dash-month-strip {
          display: grid;
          grid-template-columns: 1fr auto 1fr;
          gap: 18px;
          align-items: center;
          margin-top: 16px;
          padding-top: 14px;
          border-top: 1px solid var(--erp-divider, #F0ECF6);
        }
        .dash-month-divider {
          width: 1px;
          height: 36px;
          background: var(--erp-border, #EAE6F0);
        }
        @media (max-width: 680px) {
          .dash-month-strip {
            grid-template-columns: 1fr;
            gap: 12px;
          }
          .dash-month-divider {
            width: 100%;
            height: 1px;
          }
        }

        /* Pedidos recientes */
        .dash-empty-state {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 8px;
          text-align: center;
          padding: 28px 16px;
        }
        .dash-empty-state__ico {
          width: 42px;
          height: 42px;
          border-radius: 999px;
          background: var(--erp-icon-bg, #F4F1F8);
          color: var(--erp-text-muted, #847A94);
          display: grid;
          place-items: center;
        }
        .dash-order-row {
          border-radius: 12px;
          border: 1px solid var(--erp-border, #EAE6F0);
          background: #FFFFFF;
          overflow: hidden;
          transition: border-color 180ms var(--erp-ease), background-color 180ms var(--erp-ease), box-shadow 180ms var(--erp-ease);
        }
        .dash-order-row:hover {
          border-color: var(--erp-border-strong, #D8CDE6);
          background: var(--erp-surface-subtle, #FAF9FC);
        }
        .dash-order-row__btn {
          width: 100%;
          border: none;
          background: transparent;
          padding: 11px 13px;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          cursor: pointer;
          text-align: left;
        }
        .dash-order-row__detail {
          padding: 10px 13px 12px;
          background: var(--erp-surface-subtle, #FAF9FC);
          border-top: 1px solid var(--erp-divider, #F0ECF6);
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
          gap: 10px;
          font-size: 12px;
        }

        /* Centro de Alertas: filas limpias sobre #FAF9FC con acento vertical interno limpio (::before) */
        .dash-alert-item {
          position: relative;
          display: flex;
          align-items: center;
          gap: 11px;
          padding: 11px 13px 11px 16px;
          border-radius: 12px;
          background: var(--erp-surface-subtle, #FAF9FC);
          border: 1px solid transparent;
          text-decoration: none;
          transition: background-color 200ms var(--erp-ease), border-color 200ms var(--erp-ease), box-shadow 200ms var(--erp-ease);
        }
        .dash-alert-item::before {
          content: '';
          position: absolute;
          left: 5px;
          top: 10px;
          bottom: 10px;
          width: 3.5px;
          border-radius: 999px;
          background: var(--al-accent, var(--erp-uva));
        }
        .dash-alert-item:hover {
          background: var(--erp-surface-hover, #F3EFF8);
          border-color: var(--erp-border, #EAE6F0);
          box-shadow: 0 4px 12px -6px rgba(36, 11, 48, 0.08);
        }
        .dash-alert-item:hover .dash-chev {
          transform: translateX(3.5px);
        }
        .dash-alert-item__ico {
          width: 32px;
          height: 32px;
          border-radius: 10px;
          background: var(--erp-surface, #FFFFFF);
          border: 1px solid var(--erp-border, #EAE6F0);
          color: var(--al-accent, var(--erp-uva));
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }

        /* Monitor Actividad / Personal: subfiltros píldora + lista separada por divisores finos */
        .dash-subfilters {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          padding: 3px;
          border-radius: 999px;
          background: #F3F0F7;
          border: 1px solid #EAE6F0;
          margin-bottom: 10px;
          flex-wrap: wrap;
        }
        .dash-subfilter {
          border: none;
          background: transparent;
          color: var(--erp-text-2, #5A4F6B);
          font-size: 11px;
          font-weight: 600;
          padding: 4px 10px;
          border-radius: 999px;
          cursor: pointer;
          transition: background-color 220ms var(--erp-ease), color 220ms var(--erp-ease), box-shadow 220ms var(--erp-ease), transform 160ms var(--erp-ease);
        }
        .dash-subfilter:hover:not(.activo) {
          color: var(--erp-text);
        }
        .dash-subfilter:active {
          transform: scale(0.97);
        }
        .dash-subfilter.activo {
          background: var(--erp-uva, #3C1053);
          color: #FFFFFF;
          box-shadow: 0 2px 6px rgba(60, 16, 83, 0.18);
        }
        .dash-list {
          display: flex;
          flex-direction: column;
        }
        .dash-list-row {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 10px;
          padding: 10px 8px;
          margin: 0 -8px;
          border-radius: 9px;
          border-bottom: 1px solid var(--erp-divider, #F0ECF6);
          transition: background-color 160ms var(--erp-ease);
        }
        .dash-list-row:last-child {
          border-bottom: none;
          padding-bottom: 2px;
        }
        .dash-list-row:hover {
          background: var(--erp-surface-subtle, #FAF9FC);
        }
        .dash-list-row--alerta {
          background: var(--erp-danger-bg, #FEF2F4);
        }
        .dash-event-tag {
          display: inline-flex;
          align-items: center;
          font-size: 10.5px;
          font-weight: 600;
          padding: 2px 8px;
          border-radius: 999px;
          background: var(--erp-icon-bg, #F4F1F8);
          color: var(--erp-text-2, #5A4F6B);
          white-space: nowrap;
        }
        .dash-event-tag--verde {
          background: var(--erp-success-bg, #ECFDF5);
          color: var(--erp-success-text, #047857);
        }
        .dash-event-tag--ambar {
          background: var(--erp-amber-bg, #FFFBEB);
          color: var(--erp-amber-text, #92400E);
        }
        .dash-event-tag--danger {
          background: var(--erp-danger-bg, #FEF2F4);
          color: var(--erp-danger-text, #B4233C);
        }

        /* Módulos operativos (no-admin) */
        .dash-mod-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
          gap: 14px;
        }
        .dash-mod-card {
          display: flex;
          flex-direction: column;
          gap: 12px;
          padding: 18px;
          border-radius: 14px;
          background: #FFFFFF;
          border: 1px solid var(--erp-border, #EAE6F0);
          box-shadow: var(--erp-shadow-card);
          text-decoration: none;
          color: var(--erp-text);
          transition: transform 200ms var(--erp-ease), box-shadow 200ms var(--erp-ease), border-color 200ms var(--erp-ease);
        }
        .dash-mod-card:hover {
          transform: translateY(-2px);
          border-color: var(--erp-border-strong, #D8CDE6);
          box-shadow: var(--erp-shadow-card-hover);
        }
        .dash-mod-card:hover .dash-chev {
          transform: translateX(3.5px);
        }

        @media (prefers-reduced-motion: reduce) {
          .dash-stagger-1,
          .dash-stagger-2,
          .dash-stagger-3,
          .dash-stagger-4,
          .dash-view-swap,
          .dash-cutoff-fill,
          .dash-mini-bar > i,
          .dash-bar-fill,
          .dash-spin,
          .dash-btn-glass--ok {
            animation: none !important;
          }
          .dash-btn-primary,
          .dash-btn-glass,
          .dash-clock-card,
          .dash-clock-card__pill,
          .dash-cutoff-fill,
          .dash-quick-chip,
          .dash-kpi-card,
          .dash-mini-bar > i,
          .dash-pill,
          .dash-subfilter,
          .dash-bar-fill,
          .dash-bar-fill--vacio,
          .dash-bar-val,
          .dash-alert-item,
          .dash-chev,
          .dash-mod-card {
            transition: none !important;
          }
          .dash-btn-primary:hover,
          .dash-btn-primary:active,
          .dash-btn-glass:hover,
          .dash-btn-glass:active,
          .dash-quick-chip:hover,
          .dash-quick-chip:active,
          .dash-kpi-card:hover,
          .dash-bar-col:hover .dash-bar-fill--vacio,
          .dash-alert-item:hover .dash-chev,
          .dash-header-link:hover .dash-chev,
          .dash-mod-card:hover,
          .dash-mod-card:hover .dash-chev {
            transform: none !important;
          }
        }
      `}</style>

      {/* ══════════ NIVEL 1: BANNER EJECUTIVO COMPACTO ══════════ */}
      <section className="dash-hero dash-stagger-1">
        <div className="dash-hero__info">
          <div className="dash-hero__eyebrow">
            <ErpIcon name="shield" size={13} />
            <span>{CARGO_POR_ROL[usuario.rol] || 'Colaborador Autorizado · SIGE Candy'}</span>
          </div>

          <h1 className="dash-hero__title">
            ¡{estadoJornada.saludo}, {usuario.nombre}!
          </h1>

          <p className="dash-hero__sub">
            {esAdmin
              ? `Resumen operativo: ${pluralizar(datos.publicados, 'producto visible en tienda', 'productos visibles en tienda')}, ${pluralizar(datos.pedidosPendientes, 'pedido por surtir', 'pedidos por surtir')} y ${pluralizar(datos.totalUsuariosActivos, 'colaborador activo', 'colaboradores activos')}.`
              : `Entorno operativo SIGE Candy con ${pluralizar(modulosDelPerfil.length, 'módulo habilitado', 'módulos habilitados')} para tu turno en Dulcerías Candy.`}
          </p>

          <div className="dash-hero__actions">
            {esAdmin ? (
              <>
                <Link href="/catalogo-admin" className="dash-btn-primary">
                  <ErpIcon name="tag" size={15} />
                  <span>Administrar Catálogo</span>
                </Link>
                <Link href="/auditoria" className="dash-btn-glass">
                  <ErpIcon name="lock" size={15} />
                  <span>Bitácora Global</span>
                </Link>
              </>
            ) : (
              modulosDelPerfil[0] && (
                <Link href={modulosDelPerfil[0].ruta} className="dash-btn-primary">
                  <span>Entrar a {modulosDelPerfil[0].nombre}</span>
                  <ErpIcon name="chevron-right" size={15} className="dash-chev" />
                </Link>
              )
            )}

            <button
              type="button"
              disabled={sincronizando}
              onClick={() => cargarMetricas(usuario.rol, true)}
              title={ultimaSync ? `Última sincronización: ${ultimaSync}` : 'Actualizar métricas'}
              className={`dash-btn-glass ${refrescoConfirmado ? 'dash-btn-glass--ok' : ''}`}
            >
              <span className={sincronizando ? 'dash-spin' : undefined} style={{ display: 'inline-flex' }}>
                <ErpIcon name={refrescoConfirmado ? 'check' : 'refresh'} size={15} />
              </span>
              <span>
                {sincronizando ? 'Actualizando...' : refrescoConfirmado ? 'Actualizado' : 'Actualizar'}
              </span>
            </button>
          </div>
        </div>

        {/* Tarjeta integrada y aislada de Hora Puebla + avance de corte 16:30 hrs */}
        <RelojCorteCard />
      </section>

      {/* ══════════ NIVEL 2: 4 TARJETAS KPI EJECUTIVAS ══════════ */}
      <div className="dash-kpi-grid dash-stagger-2">
        {esAdmin ? (
          <Link href="/surtido-picking" className="dash-kpi-card">
            <div className="dash-kpi-card__top">
              <span className="dash-kpi-card__label">Ventas Web Hoy</span>
              <span className="dash-kpi-card__ico">
                <ErpIcon name="store" size={17} />
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
              <div className="dash-kpi-card__val">{dineroMX(datos.ventasHoy)}</div>
              <span
                className={`dash-chip dash-num ${
                  !hayVariacionVentas
                    ? 'dash-chip--neutro'
                    : variacionHoy.tipo === 'sube'
                    ? 'dash-chip--verde'
                    : 'dash-chip--ambar'
                }`}
              >
                {hayVariacionVentas
                  ? variacionHoy.texto
                  : pluralizar(datos.pedidosHoy, 'pedido hoy', 'pedidos hoy')}
              </span>
            </div>
            <div className="dash-num" style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span>Ayer: {dineroMX(datos.ventasAyer)}</span>
              <span>Mes: <b style={{ color: 'var(--erp-text)', fontWeight: 600 }}>{dineroMX(datos.ventasMes)}</b></span>
            </div>
          </Link>
        ) : (
          <Link href="/almacen-peps" className="dash-kpi-card">
            <div className="dash-kpi-card__top">
              <span className="dash-kpi-card__label">Productos sin Stock</span>
              <span className="dash-kpi-card__ico">
                <ErpIcon name="alert" size={17} />
              </span>
            </div>
            <div className="dash-kpi-card__val">{datos.publicadosAgotados}</div>
            <span style={{ fontSize: 11.5, color: datos.publicadosAgotados > 0 ? 'var(--erp-amber-text)' : 'var(--erp-text-muted)' }}>
              Bloqueados automáticamente en tienda web
            </span>
          </Link>
        )}

        <Link href="/surtido-picking" className="dash-kpi-card">
          <div className="dash-kpi-card__top">
            <span className="dash-kpi-card__label">Pedidos por Surtir</span>
            <span className="dash-kpi-card__ico">
              <ErpIcon name="clipboard" size={17} />
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
            <div className="dash-kpi-card__val">{datos.pedidosPendientes}</div>
            <span className={`dash-chip dash-num ${datos.pedidosPendientes === 0 ? 'dash-chip--verde' : 'dash-chip--ambar'}`}>
              {datos.pedidosPendientes === 0 ? 'Al día' : `${datos.pedidosPendientes} por surtir`}
            </span>
          </div>
          <div className="dash-num" style={{ fontSize: 11.5, color: datos.pedidosMismoDia > 0 ? 'var(--erp-amber-text)' : 'var(--erp-text-muted)', display: 'flex', justifyContent: 'space-between', gap: 8, fontWeight: datos.pedidosMismoDia > 0 ? 600 : 500 }}>
            <span>
              {datos.pedidosMismoDia > 0
                ? `${pluralizar(datos.pedidosMismoDia, 'pedido', 'pedidos')} antes del corte`
                : 'Próximo corte: 4:30 PM'}
            </span>
            {datos.ticketPromedioMes > 0 && esAdmin && (
              <span style={{ color: 'var(--erp-text-muted)', fontWeight: 500 }}>
                Prom. {dineroMX(datos.ticketPromedioMes)}
              </span>
            )}
          </div>
        </Link>

        <Link href="/catalogo-admin" className="dash-kpi-card">
          <div className="dash-kpi-card__top">
            <span className="dash-kpi-card__label">Productos en Tienda</span>
            <span className="dash-kpi-card__ico">
              <ErpIcon name="tag" size={17} />
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
            <div className="dash-kpi-card__val-wrap">
              <span className="dash-kpi-card__val">{datos.publicados}</span>
              <span className="dash-kpi-card__unit">/ {totalCatalogoActivo}</span>
            </div>
            <span className="dash-chip dash-chip--magenta dash-num">
              {pctPublicado}% visibles
            </span>
          </div>
          <div>
            <div className="dash-mini-bar" style={{ marginBottom: 6 }}>
              <i
                key={`cat-${syncTick}`}
                style={{
                  '--bar-scale': Math.max(0, Math.min(1, pctPublicado / 100)),
                  background: 'var(--erp-magenta, #EC008C)'
                }}
              />
            </div>
            <div className="dash-num" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--erp-text-muted)' }}>
              <span>{pluralizar(datos.borradores, 'borrador', 'borradores')}</span>
              <span>{pluralizar(datos.bannersActivos, 'banner activo', 'banners activos')}</span>
            </div>
          </div>
        </Link>

        <Link href="/almacen-peps" className="dash-kpi-card">
          <div className="dash-kpi-card__top">
            <span className="dash-kpi-card__label">Inventario y Lotes PEPS</span>
            <span className="dash-kpi-card__ico">
              <ErpIcon name="box" size={17} />
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
            <div className="dash-kpi-card__val-wrap">
              <span className="dash-kpi-card__val">{datos.lotesActivos}</span>
              <span className="dash-kpi-card__unit">{datos.lotesActivos === 1 ? 'lote' : 'lotes'}</span>
            </div>
            <span
              className={`dash-chip dash-num ${
                datos.publicadosAgotados > 0 || datos.lotesPorCaducar > 0
                  ? 'dash-chip--ambar'
                  : 'dash-chip--verde'
              }`}
            >
              {datos.publicadosAgotados > 0
                ? `${datos.publicadosAgotados} sin stock`
                : datos.lotesPorCaducar > 0
                ? `${datos.lotesPorCaducar} por caducar`
                : 'Stock completo'}
            </span>
          </div>
          <span style={{ fontSize: 11.5, color: datos.publicadosAgotados > 0 ? 'var(--erp-amber-text)' : 'var(--erp-text-muted)' }}>
            {datos.publicadosAgotados > 0
              ? `${pluralizar(datos.publicadosAgotados, 'producto publicado', 'productos publicados')} sin existencia`
              : datos.lotesPorCaducar > 0
              ? `${pluralizar(datos.lotesPorCaducar, 'lote', 'lotes')} por caducar en ≤ 30 días`
              : 'Lotes PEPS vigentes en almacén'}
          </span>
        </Link>
      </div>

      {/* ══════════ NIVEL 3: FRANJA COMPACTA DE ACCESOS RÁPIDOS EN PÍLDORA (ADMIN) ══════════ */}
      {esAdmin && (
        <div className="dash-quick-strip dash-stagger-3" aria-label="Accesos rápidos">
          <span className="dash-quick-strip__label">Accesos rápidos</span>

          <Link href="/catalogo-admin" className="dash-quick-chip">
            <span className="dash-quick-chip__ico"><ErpIcon name="clipboard" size={13} /></span>
            <span>Borradores Web</span>
            <span className={`dash-quick-chip__badge ${datos.borradores > 0 ? 'dash-quick-chip__badge--pendiente' : ''}`}>
              {datos.borradores}
            </span>
          </Link>

          <Link href="/almacen-peps" className="dash-quick-chip">
            <span className="dash-quick-chip__ico"><ErpIcon name="box" size={13} /></span>
            <span>Almacén 2 Norte</span>
            <span className="dash-quick-chip__badge">{datos.lotesActivos}</span>
          </Link>

          <Link href="/surtido-picking" className="dash-quick-chip">
            <span className="dash-quick-chip__ico"><ErpIcon name="truck" size={13} /></span>
            <span>Cola de Surtido</span>
            <span className={`dash-quick-chip__badge ${datos.pedidosPendientes > 0 ? 'dash-quick-chip__badge--alerta' : ''}`}>
              {datos.pedidosPendientes}
            </span>
          </Link>

          <Link href="/usuarios-admin" className="dash-quick-chip">
            <span className="dash-quick-chip__ico"><ErpIcon name="users" size={13} /></span>
            <span>Usuarios y Roles</span>
            <span className="dash-quick-chip__badge">{datos.totalUsuariosActivos}</span>
          </Link>

          <a href="/" target="_blank" rel="noopener noreferrer" className="dash-quick-chip">
            <span className="dash-quick-chip__ico"><ErpIcon name="store" size={13} /></span>
            <span>Tienda en Línea</span>
            <ErpIcon name="external" size={13} style={{ color: 'var(--erp-text-muted)', marginRight: 2 }} />
          </a>
        </div>
      )}

      {/* ══════════ NIVEL 4: ESPACIO OPERATIVO EN 2 COLUMNAS (ADMIN) ══════════ */}
      {esAdmin ? (
        <div className="dash-bento dash-stagger-4">
          {/* COLUMNA IZQUIERDA (Principal): GRÁFICA DE VENTAS + PEDIDOS INTERACTIVOS */}
          <div style={{ display: 'grid', gap: 16 }}>
            {/* TARJETA 1: TENDENCIA DE VENTAS INTERACTIVA */}
            <div className="erp-card" style={{ margin: 0 }}>
              <div className="erp-card__header" style={{ flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <div className="erp-card__title">
                    <ErpIcon name="store" size={16} style={{ color: 'var(--erp-uva)' }} />
                    <span>Tendencia de Ventas en Línea</span>
                  </div>
                  <p className="dash-num" style={{ fontSize: 12, color: 'var(--erp-text-muted)', margin: '3px 0 0' }}>
                    {diaHover
                      ? `${diaHover.etiqueta}: ${dineroMX(diaHover.monto)} en ${pluralizar(diaHover.pedidos, 'pedido', 'pedidos')}`
                      : `Total últimos ${rangoGrafica} días: ${dineroMX(totalPeriodoGrafica)} (${pluralizar(pedidosPeriodoGrafica, 'pedido', 'pedidos')})`}
                  </p>
                </div>

                <div className="dash-pills">
                  <button
                    type="button"
                    className={`dash-pill ${rangoGrafica === 7 ? 'activo' : ''}`}
                    onClick={() => {
                      setRangoGrafica(7);
                      setDiaHover(null);
                    }}
                  >
                    7 días
                  </button>
                  <button
                    type="button"
                    className={`dash-pill ${rangoGrafica === 14 ? 'activo' : ''}`}
                    onClick={() => {
                      setRangoGrafica(14);
                      setDiaHover(null);
                    }}
                  >
                    14 días
                  </button>
                </div>
              </div>

              <div key={`graf-${rangoGrafica}-${syncTick}`} className="dash-chart-box dash-view-swap" onMouseLeave={() => setDiaHover(null)}>
                {!tieneVentasEnPeriodo && (
                  <div className="dash-chart-empty-note">
                    Sin ventas registradas en los últimos {rangoGrafica} días
                  </div>
                )}

                <div
                  className={`dash-chart-bars ${!tieneVentasEnPeriodo ? 'dash-chart-bars--cero' : ''}`}
                  style={{ gridTemplateColumns: `repeat(${serieVisible.length}, minmax(0, 1fr))` }}
                >
                  {serieVisible.map(d => {
                    const escalaY = d.monto > 0 ? Math.max(0.14, d.monto / maxMontoGrafica) : 0;
                    const seleccionado = diaHover?.fecha === d.fecha;

                    return (
                      <div
                        key={d.fecha}
                        className={`dash-bar-col ${seleccionado ? 'seleccionado' : ''}`}
                        onMouseEnter={() => setDiaHover(d)}
                        onClick={() => setDiaHover(seleccionado ? null : d)}
                        title={`${d.etiqueta}: ${dineroMX(d.monto)} (${pluralizar(d.pedidos, 'pedido', 'pedidos')})`}
                      >
                        <span className="dash-bar-val">
                          {d.monto > 0 ? dineroCompacto(d.monto) : '$0'}
                        </span>
                        {d.monto > 0 ? (
                          <div className="dash-bar-track">
                            <div
                              className={`dash-bar-fill ${d.esHoy ? 'dash-bar-fill--hoy' : ''}`}
                              style={{ '--bar-y': escalaY }}
                            />
                          </div>
                        ) : (
                          <div
                            className={`dash-bar-fill--vacio ${d.esHoy ? 'dash-bar-fill--vacio-hoy' : ''}`}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                <div
                  className="dash-bar-labels"
                  style={{ gridTemplateColumns: `repeat(${serieVisible.length}, minmax(0, 1fr))` }}
                >
                  {serieVisible.map((d, i) => (
                    <span key={d.fecha} className={`dash-bar-lbl ${d.esHoy ? 'dash-bar-lbl--hoy' : ''}`}>
                      {rangoGrafica === 14 && i % 2 === 1 && !d.esHoy ? d.fecha.slice(8, 10) : d.etiqueta}
                    </span>
                  ))}
                </div>
              </div>

              {/* Franja inferior limpia del mes: Modalidad y Cobranza sin cajas anidadas */}
              <div className="dash-month-strip">
                <div>
                  <div className="dash-num" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 6 }}>
                    <span style={{ fontWeight: 600, color: 'var(--erp-text-2)' }}>Modalidad del mes</span>
                    {totalEntregasMes > 0 && (
                      <span style={{ fontWeight: 600, color: 'var(--erp-text)' }}>
                        {datos.entregasDomicilioMes} Dom. · {datos.entregasSucursalMes} Suc.
                      </span>
                    )}
                  </div>
                  <div className="dash-mini-bar" style={{ background: '#ECE7F3' }}>
                    {totalEntregasMes > 0 && (
                      <i
                        key={`mod-${syncTick}`}
                        style={{
                          '--bar-scale': Math.max(0, Math.min(1, pctDomicilio / 100)),
                          background: 'var(--erp-uva, #3C1053)'
                        }}
                      />
                    )}
                  </div>
                  {totalEntregasMes > 0 ? (
                    <div className="dash-num" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--erp-text-muted)', marginTop: 5 }}>
                      <span>Envío Puebla ({pctDomicilio}%)</span>
                      <span>Click &amp; Collect ({100 - pctDomicilio}%)</span>
                    </div>
                  ) : (
                    <div style={{ fontSize: 11, color: 'var(--erp-text-muted)', marginTop: 5 }}>
                      Sin envíos ni entregas registradas este mes
                    </div>
                  )}
                </div>

                <div className="dash-month-divider" aria-hidden="true" />

                <div>
                  <span style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--erp-text-2)', marginBottom: 7 }}>
                    Cobranza del mes
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className={`dash-chip dash-num ${datos.pedidosPagadosMes > 0 ? 'dash-chip--verde' : 'dash-chip--neutro'}`}>
                      {pluralizar(datos.pedidosPagadosMes, 'pagado', 'pagados')}
                    </span>
                    <span className={`dash-chip dash-num ${datos.pedidosPendPagoMes > 0 ? 'dash-chip--ambar' : 'dash-chip--neutro'}`}>
                      {pluralizar(datos.pedidosPendPagoMes, 'pendiente', 'pendientes')} (SPEI/Efec.)
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* TARJETA 2: PEDIDOS RECIENTES INTERACTIVOS (EXPANDIBLES) */}
            <div className="erp-card" style={{ margin: 0 }}>
              <div className="erp-card__header" style={{ flexWrap: 'wrap', gap: 10 }}>
                <div className="erp-card__title">
                  <ErpIcon name="clipboard" size={16} style={{ color: 'var(--erp-uva)' }} />
                  <span>Pedidos Recientes de la Tienda Web</span>
                </div>

                <div className="dash-pills">
                  {[
                    { id: 'todos', label: 'Todos' },
                    { id: 'pendientes', label: 'Pendientes' },
                    { id: 'pagados', label: 'Pagados' },
                    { id: 'sucursal', label: 'Sucursal' }
                  ].map(f => (
                    <button
                      key={f.id}
                      type="button"
                      className={`dash-pill ${filtroPedidos === f.id ? 'activo' : ''}`}
                      onClick={() => {
                        setFiltroPedidos(f.id);
                        setPedidoExpandidoId(null);
                      }}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div key={`ped-${filtroPedidos}`} className="dash-view-swap">
                {pedidosFiltradosWidget.length === 0 ? (
                  <div className="dash-empty-state">
                    <div className="dash-empty-state__ico">
                      <ErpIcon name="clipboard" size={18} />
                    </div>
                    <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--erp-text-2)' }}>
                      Sin pedidos bajo este filtro
                    </p>
                    <small style={{ fontSize: 12, color: 'var(--erp-text-muted)' }}>
                      Los nuevos pedidos de la tienda en línea aparecerán aquí automáticamente.
                    </small>
                  </div>
                ) : (
                  <div style={{ display: 'grid', gap: 8 }}>
                    {pedidosFiltradosWidget.map(ped => {
                      const pagado = String(ped.estado_pago || '').toLowerCase() === 'pagado';
                      const esSucursal = String(ped.tipo_entrega || '').toLowerCase() === 'sucursal';
                      const abierto = pedidoExpandidoId === ped.id_pedido;

                      return (
                        <div key={ped.id_pedido} className="dash-order-row">
                          <button
                            type="button"
                            className="dash-order-row__btn"
                            onClick={() => setPedidoExpandidoId(abierto ? null : ped.id_pedido)}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                <b className="dash-num" style={{ fontSize: 12.5, fontFamily: 'monospace', color: 'var(--erp-text)' }}>
                                  {ped.folio || `#${ped.id_pedido}`}
                                </b>
                                <span className={`dash-chip ${pagado ? 'dash-chip--verde' : 'dash-chip--ambar'}`} style={{ fontSize: 10.5, padding: '1px 7px' }}>
                                  {pagado ? 'Pagado' : 'Pendiente'}
                                </span>
                                <span className="dash-chip dash-chip--neutro" style={{ fontSize: 10.5, padding: '1px 7px' }}>
                                  {esSucursal ? 'Sucursal' : 'Domicilio'}
                                </span>
                              </div>
                              <small style={{ display: 'block', fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 3 }}>
                                {ped.cliente_nombre || 'Cliente'} · {tiempoRelativoCorto(ped.fecha_pedido || ped.created_at)}
                              </small>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                              <div style={{ textAlign: 'right' }}>
                                <b className="dash-num" style={{ display: 'block', fontSize: 13.5, color: 'var(--erp-text)' }}>
                                  {dineroMX(ped.total)}
                                </b>
                                <small style={{ fontSize: 10.5, color: 'var(--erp-text-muted)', textTransform: 'capitalize' }}>
                                  {String(ped.estado_pedido || 'recibido').replace(/_/g, ' ')}
                                </small>
                              </div>
                              <span
                                style={{
                                  color: 'var(--erp-text-muted)',
                                  transform: abierto ? 'rotate(90deg)' : 'rotate(0deg)',
                                  transition: 'transform 160ms var(--erp-ease)',
                                  display: 'inline-flex'
                                }}
                              >
                                <ErpIcon name="chevron-right" size={14} />
                              </span>
                            </div>
                          </button>

                          {abierto && (
                            <div className="dash-order-row__detail dash-view-swap">
                              <div>
                                <small style={{ display: 'block', color: 'var(--erp-text-muted)', fontSize: 10.5, fontWeight: 700 }}>ENTREGA</small>
                                <b style={{ color: 'var(--erp-text)' }}>
                                  {esSucursal
                                    ? `Sucursal ${ped.sucursal_recoleccion || 'Asignada'}`
                                    : `${ped.direccion_calle || ''}, ${ped.direccion_colonia || 'Puebla'}`}
                                </b>
                              </div>
                              <div>
                                <small style={{ display: 'block', color: 'var(--erp-text-muted)', fontSize: 10.5, fontWeight: 700 }}>MÉTODO Y TURNO</small>
                                <span style={{ color: 'var(--erp-text)', textTransform: 'uppercase', fontWeight: 600 }}>
                                  {ped.metodo_pago || 'N/D'}
                                </span>
                                <span style={{ color: 'var(--erp-text-2)' }}>
                                  {' · '}
                                  {ped.turno_surtido === 'siguiente_dia' ? 'Siguiente día' : 'Mismo día'}
                                </span>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
                                <Link
                                  href={esSucursal ? '/entrega-qr' : '/surtido-picking'}
                                  className="erp-btn erp-btn--secundario"
                                  style={{ padding: '5px 12px', fontSize: 11.5, borderRadius: 999 }}
                                >
                                  <span>{esSucursal ? 'Ir a Entrega QR' : 'Ir a Surtido'}</span>
                                  <ErpIcon name="chevron-right" size={13} />
                                </Link>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* COLUMNA DERECHA (Control): ALERTAS + MONITOR CON PESTAÑAS + ÁREAS */}
          <div style={{ display: 'grid', gap: 16 }}>
            {/* TARJETA 3: CENTRO DE ALERTAS OPERATIVAS */}
            <div className="erp-card" style={{ margin: 0 }}>
              <div className="erp-card__header">
                <div className="erp-card__title">
                  <ErpIcon
                    name="alert"
                    size={16}
                    style={{ color: alertasOperativas.length > 0 ? 'var(--erp-amber-accent)' : 'var(--erp-success-text)' }}
                  />
                  <span>Centro de Alertas</span>
                </div>
                <span className={`dash-chip dash-num ${alertasOperativas.length > 0 ? 'dash-chip--ambar' : 'dash-chip--verde'}`}>
                  {alertasOperativas.length > 0 ? `${alertasOperativas.length} por atender` : 'Al día'}
                </span>
              </div>

              {alertasOperativas.length === 0 ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '12px 14px',
                    background: 'var(--erp-success-bg)',
                    borderRadius: 12,
                    color: 'var(--erp-success-text)',
                    fontSize: 12.5,
                    fontWeight: 600
                  }}
                >
                  <ErpIcon name="check" size={16} />
                  <span>Operación saludable: catálogo, almacén y accesos sin incidencias.</span>
                </div>
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {alertasOperativas.map(al => {
                    const accent =
                      al.nivel === 'critico'
                        ? '#B4233C'
                        : al.nivel === 'advertencia'
                        ? '#D97706'
                        : '#3C1053';
                    const textColor =
                      al.nivel === 'critico'
                        ? '#B4233C'
                        : al.nivel === 'advertencia'
                        ? '#92400E'
                        : '#3C1053';

                    return (
                      <Link
                        key={al.id}
                        href={al.ruta}
                        className="dash-alert-item"
                        style={{ '--al-accent': accent }}
                      >
                        <div className="dash-alert-item__ico">
                          <ErpIcon name={al.icono} size={15} />
                        </div>

                        <div style={{ minWidth: 0, flex: 1 }}>
                          <b style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)', lineHeight: 1.3 }}>
                            {al.titulo}
                          </b>
                          <small style={{ display: 'block', fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                            {al.detalle}
                          </small>
                        </div>

                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            color: textColor,
                            whiteSpace: 'nowrap',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 2,
                            flexShrink: 0
                          }}
                        >
                          <span>{al.accion}</span>
                          <ErpIcon name="chevron-right" size={14} className="dash-chev" />
                        </span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>

            {/* TARJETA 4: MONITOR UNIFICADO (ACTIVIDAD RECIENTE / PERSONAL Y ACCESOS) */}
            <div className="erp-card" style={{ margin: 0 }}>
              <div className="erp-card__header" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="dash-pills">
                  <button
                    type="button"
                    className={`dash-pill ${tabMonitor === 'actividad' ? 'activo' : ''}`}
                    onClick={() => setTabMonitor('actividad')}
                  >
                    Actividad ({datos.actividadReciente.length})
                  </button>
                  <button
                    type="button"
                    className={`dash-pill ${tabMonitor === 'personal' ? 'activo' : ''}`}
                    onClick={() => setTabMonitor('personal')}
                  >
                    Personal ({datos.totalUsuariosActivos})
                  </button>
                </div>

                <Link
                  href={tabMonitor === 'actividad' ? '/auditoria' : '/usuarios-admin'}
                  className="dash-header-link"
                >
                  <span>{tabMonitor === 'actividad' ? 'Bitácora completa' : 'Gestionar equipo'}</span>
                  <ErpIcon name="chevron-right" size={14} className="dash-chev" />
                </Link>
              </div>

              {tabMonitor === 'actividad' ? (
                <div>
                  <div className="dash-subfilters">
                    {[
                      { id: 'todos', label: 'Todo' },
                      { id: 'accesos', label: 'Solo Accesos' },
                      { id: 'cambios', label: 'Solo Cambios' }
                    ].map(f => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setFiltroActividad(f.id)}
                        className={`dash-subfilter ${filtroActividad === f.id ? 'activo' : ''}`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <div key={`act-${filtroActividad}`} className="dash-view-swap">
                    {actividadFiltrada.length === 0 ? (
                      <p style={{ fontSize: 12.5, color: 'var(--erp-text-muted)', textAlign: 'center', padding: '18px 0', margin: 0 }}>
                        Sin movimientos registrados bajo este filtro.
                      </p>
                    ) : (
                      <div className="dash-list">
                        {actividadFiltrada.map(reg => {
                          const badge = ETIQUETA_ACCION[reg.tipo_accion] || {
                            texto: reg.tipo_accion,
                            clase: 'erp-badge--uva'
                          };
                          const esAlerta = reg.tipo_accion === 'INTENTO_FALLIDO';
                          const tagTone =
                            esAlerta
                              ? 'dash-event-tag--danger'
                              : badge.clase === 'erp-badge--verde'
                              ? 'dash-event-tag--verde'
                              : badge.clase === 'erp-badge--amarillo'
                              ? 'dash-event-tag--ambar'
                              : '';

                          return (
                            <div
                              key={reg.id_auditoria}
                              className={`dash-list-row ${esAlerta ? 'dash-list-row--alerta' : ''}`}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 }}>
                                  <span className={`dash-event-tag ${tagTone}`}>
                                    {badge.texto}
                                  </span>
                                  <b style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)' }}>
                                    {reg.usuario_nombre}
                                  </b>
                                </div>
                                <p style={{ fontSize: 12, color: 'var(--erp-text-muted)', margin: 0, lineHeight: 1.38 }}>
                                  {reg.descripcion_cambio}
                                </p>
                              </div>
                              <small className="dash-num" style={{ fontSize: 11, color: 'var(--erp-text-muted)', whiteSpace: 'nowrap', flexShrink: 0, paddingTop: 1 }}>
                                {tiempoRelativoCorto(reg.fecha_registro)}
                              </small>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div key="tab-personal" className="dash-view-swap">
                  {datos.personalResumen.length === 0 ? (
                    <p style={{ fontSize: 12.5, color: 'var(--erp-text-muted)', textAlign: 'center', padding: '18px 0', margin: 0 }}>
                      No hay colaboradores registrados todavía.
                    </p>
                  ) : (
                    <div className="dash-list">
                      {datos.personalResumen.map(u => {
                        const activo = u.activo !== false;
                        return (
                          <div
                            key={u.id_usuario}
                            className="dash-list-row"
                            style={{ alignItems: 'center', opacity: activo ? 1 : 0.65 }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                              <div
                                style={{
                                  width: 32,
                                  height: 32,
                                  borderRadius: 9,
                                  background: activo ? 'var(--erp-uva)' : '#DDD7E5',
                                  color: activo ? '#FFFFFF' : '#5F5869',
                                  display: 'grid',
                                  placeItems: 'center',
                                  fontWeight: 700,
                                  fontSize: 12,
                                  flexShrink: 0
                                }}
                              >
                                {(u.nombre_completo || u.email || 'U').charAt(0).toUpperCase()}
                              </div>
                              <div style={{ minWidth: 0 }}>
                                <b style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {u.nombre_completo || u.email}
                                </b>
                                <small style={{ display: 'block', fontSize: 11, color: 'var(--erp-text-muted)' }}>
                                  {ETIQUETA_ROL_CORTO[u.rol] || u.rol}
                                  {u.sucursal_asignada ? ` · ${u.sucursal_asignada}` : ''}
                                </small>
                              </div>
                            </div>

                            <div style={{ textAlign: 'right', flexShrink: 0 }}>
                              <span className={`dash-chip ${activo ? 'dash-chip--verde' : 'dash-chip--neutro'}`} style={{ fontSize: 10.5, padding: '1px 7px' }}>
                                {activo ? 'Activo' : 'Inactivo'}
                              </span>
                              <small className="dash-num" style={{ display: 'block', fontSize: 10.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                                {u.ultimo_acceso ? tiempoRelativoCorto(u.ultimo_acceso) : 'Sin acceso'}
                              </small>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {datos.totalUsuariosInactivos > 0 && (
                    <p style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 10, marginBottom: 0 }}>
                      + {pluralizar(datos.totalUsuariosInactivos, 'cuenta inactiva', 'cuentas inactivas')} en archivo.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Áreas Personalizadas (si existen) */}
            {datos.modulosExtra.length > 0 && (
              <div className="erp-card" style={{ margin: 0 }}>
                <div className="erp-card__header">
                  <div className="erp-card__title">
                    <ErpIcon name="folder" size={16} style={{ color: 'var(--erp-uva)' }} />
                    <span>Áreas Personalizadas ({datos.modulosExtra.length})</span>
                  </div>
                  <span className="dash-chip dash-chip--neutro">SIGE Candy</span>
                </div>

                <div className="dash-list">
                  {datos.modulosExtra.map(m => (
                    <Link
                      key={m.id_modulo}
                      href={`/modulo/${m.slug}`}
                      className="dash-list-row"
                      style={{ alignItems: 'center', textDecoration: 'none', color: 'inherit' }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                        <div className="dash-quick-chip__ico" style={{ width: 32, height: 32, borderRadius: 10 }}>
                          <ErpIcon name="truck" size={15} />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <b style={{ fontSize: 13, fontWeight: 600, display: 'block', color: 'var(--erp-text)' }}>
                            {m.nombre_modulo}
                          </b>
                          <small style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                            {m.area_departamento} · {m.descripcion}
                          </small>
                        </div>
                      </div>
                      <ErpIcon name="chevron-right" size={15} className="dash-chev" style={{ color: 'var(--erp-text-muted)' }} />
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ══════════ VISTA OPERATIVA PARA ROLES NO-ADMIN ══════════ */
        <div className="dash-bento dash-stagger-4">
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h2 style={{ fontSize: 15, fontWeight: 700, color: 'var(--erp-text)', margin: 0 }}>
                Tus Módulos Operativos
              </h2>
              <span className="dash-chip dash-chip--verde">
                {pluralizar(modulosDelPerfil.length, 'habilitado', 'habilitados')}
              </span>
            </div>

            <div className="dash-mod-grid">
              {modulosDelPerfil.map(m => (
                <Link key={m.codigo} href={m.ruta} className="dash-mod-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div className="dash-kpi-card__ico" style={{ width: 38, height: 38 }}>
                      <ErpIcon name={m.icono} size={18} />
                    </div>
                    <span style={{ fontSize: 10.5, fontFamily: 'monospace', fontWeight: 600, color: 'var(--erp-text-muted)' }}>
                      {m.codigo}
                    </span>
                  </div>

                  <div>
                    <b style={{ display: 'block', fontSize: 14, fontWeight: 700, color: 'var(--erp-text)', marginBottom: 3 }}>
                      {m.nombre}
                    </b>
                    <small style={{ display: 'block', fontSize: 12, color: 'var(--erp-text-muted)' }}>
                      {m.area}
                    </small>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 10, borderTop: '1px solid var(--erp-divider)', marginTop: 'auto' }}>
                    <span style={{ fontSize: 11, color: 'var(--erp-text-muted)', fontWeight: 600 }}>{m.regla}</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--erp-magenta)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <span>Abrir</span>
                      <ErpIcon name="chevron-right" size={14} className="dash-chev" />
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>

          <div className="erp-card" style={{ margin: 0 }}>
            <div className="erp-card__header">
              <div className="erp-card__title">
                <ErpIcon
                  name="alert"
                  size={16}
                  style={{ color: alertasOperativas.length > 0 ? 'var(--erp-amber-accent)' : 'var(--erp-success-text)' }}
                />
                <span>Pendientes de tu Turno</span>
              </div>
            </div>

            {alertasOperativas.length === 0 ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '12px 14px',
                  background: 'var(--erp-success-bg)',
                  borderRadius: 12,
                  color: 'var(--erp-success-text)',
                  fontSize: 12.5,
                  fontWeight: 600
                }}
              >
                <ErpIcon name="check" size={16} />
                <span>Sin alertas pendientes en tu área por el momento.</span>
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {alertasOperativas.map(al => (
                  <Link
                    key={al.id}
                    href={al.ruta}
                    className="dash-alert-item"
                    style={{ '--al-accent': '#D97706' }}
                  >
                    <div style={{ flex: 1 }}>
                      <b style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--erp-text)' }}>
                        {al.titulo}
                      </b>
                      <small style={{ display: 'block', fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                        {al.detalle}
                      </small>
                    </div>
                    <ErpIcon name="chevron-right" size={14} className="dash-chev" style={{ color: '#92400E' }} />
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}