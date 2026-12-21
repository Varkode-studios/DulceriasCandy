'use client';

/**
 * @module src/app/(erp)/surtido-picking/page.jsx
 * @description Módulo operativo **Surtido y Corte 4:30 PM** de **SIGE Candy** (`CUS_05` / `CUB_04`).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Disponible exclusivamente para roles `'admin'` y `'almacen_2norte'`.
 *
 * Capacidades operativas:
 * - **Cola de surtido por corte horario (16:30 hrs Puebla):** separa automáticamente los pedidos
 *   confirmados antes de las 4:30 PM (*Surtido de hoy*) de los recibidos después (*Siguiente turno*),
 *   acompañados de un indicador en vivo en zona horaria `America/Mexico_City`.
 * - **Hoja de Picking Consolidada (PEPS):** agrupa todos los pedidos pendientes/en surtido en una
 *   lista ordenada estrictamente por **1) Fecha de caducidad más próxima** (`RN_01_01` / `RN_S07`) y
 *   **2) Ubicación de anaquel**, con exportación a CSV, impresión Carta (PDF) e impresión térmica 80 mm.
 * - **Mesa de Empaque y Validación PEPS (Drawer):**
 *   - Muestra los lotes PEPS asignados por partida, ubicación en anaquel y faltantes de bodega.
 *   - Barra de escaneo rápido por código de barras o número de lote (pistola USB o cámara con `<ErpQrScanner />`).
 *   - Reporte inmediato de merma de lote dañado en anaquel (`FA_04_01`), recalculando el siguiente lote PEPS en vivo.
 *   - Verificación obligatoria de cinta inviolable (`RN_04_03`), descuento automático de existencias en
 *     `tbl_lotes_peps`, registro de `lote_asignado` en `tbl_detalle_pedidos` e impresión de Etiqueta
 *     de Despacho con código QR (`qrcode`).
 * - **Buscador Global (`Ctrl + K`):** admite salto directo mediante `?ver=<id_pedido>` y evento
 *   `sige-ver-registro`.
 *
 * Sincronización en tiempo real (Cero F5):
 * - Suscripción Supabase Realtime a `tbl_pedidos`, `tbl_lotes_peps` y `tbl_productos`.
 * - Escucha y emisión en `BroadcastChannel` (`CANAL_SYNC_CUENTA_CLIENTE` y `CANAL_SYNC_REABASTECIMIENTO`),
 *   más revalidación silenciosa en `focus` y `visibilitychange`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import { createClient } from '@/lib/supabase/client';
import { notificarAlerta, notificarError, notificarExito, notificarInfo } from '@/lib/erp/notificaciones';
import {
  CANAL_SYNC_CUENTA_CLIENTE,
  CANAL_SYNC_REABASTECIMIENTO,
  publicarPingCuentaCliente,
  publicarPingStock,
} from '@/lib/ecommerce/notificacionesTienda';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpAlerta from '@/components/erp/ErpAlerta';
import ErpAbejitaIcon from '@/components/erp/ErpAbejitaIcon';
import ErpQrScanner from '@/components/erp/ErpQrScanner';

/* ─────────── UTILIDADES DE FORMATO Y CATÁLOGOS VISUALES ─────────── */

const ESTADOS_SURTIDO_META = {
  recibido: { label: 'Por surtir', bg: '#F4EEFA', color: '#3C1053', dot: '#5B21B6' },
  en_surtido: { label: 'En mesa de empaque', bg: '#FFFBEB', color: '#B45309', dot: '#D97706' },
  listo_recoger: { label: 'Empacado / Listo', bg: '#ECFDF5', color: '#047857', dot: '#10B981' },
};

const METODO_PAGO_LABEL = {
  tarjeta: 'Tarjeta',
  spei: 'SPEI',
  efectivo_sucursal: 'Efectivo en sucursal',
  efectivo: 'Efectivo en sucursal',
  saldo_a_favor: 'Saldo a Favor',
};

const ETIQUETAS_FILTRO_ESTADO = {
  pendientes: 'Por surtir y en empaque',
  recibido: 'Solo por surtir',
  en_surtido: 'En mesa de empaque',
  listo_recoger: 'Empacados / Listos',
  todos: 'Todos los estatus',
};

/**
 * Escapa caracteres HTML sensibles antes de construir plantillas de impresión en nueva ventana.
 *
 * @param {string|number|null|undefined} valor Texto sin escapar.
 * @returns {string} Texto seguro para interpolación HTML.
 */
function escaparHtml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Formatea una fecha ISO o `YYYY-MM-DD` a formato corto de México.
 *
 * @param {string|null|undefined} fecha Cadena de fecha.
 * @returns {string} Fecha legible o guion largo.
 */
function formatearFechaCorta(fecha) {
  if (!fecha) return '—';
  try {
    const esSoloDia = /^\d{4}-\d{2}-\d{2}$/.test(String(fecha).trim());
    const d = esSoloDia ? new Date(`${fecha}T12:00:00`) : new Date(fecha);
    return new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Mexico_City',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(d);
  } catch {
    return String(fecha).slice(0, 10);
  }
}

/**
 * Formatea marca de tiempo completa a hora local de Puebla.
 *
 * @param {string|null|undefined} iso Timestamp ISO.
 * @returns {string} Fecha y hora legible.
 */
function formatearFechaHora(iso) {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Mexico_City',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return String(iso).slice(0, 16);
  }
}

/**
 * Calcula los días naturales restantes hasta una fecha de caducidad `YYYY-MM-DD`.
 *
 * @param {string|null|undefined} fechaCad Fecha de caducidad del lote.
 * @returns {number|null} Días restantes (negativo si venció) o `null` si no aplica.
 */
function diasParaCaducar(fechaCad) {
  if (!fechaCad) return null;
  const d = new Date(`${String(fechaCad).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  const hoy = new Date();
  hoy.setHours(12, 0, 0, 0);
  return Math.round((d.getTime() - hoy.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * Extrae hasta dos iniciales limpias del nombre del cliente.
 *
 * @param {string|null|undefined} nombre Nombre completo.
 * @returns {string} Iniciales en mayúsculas.
 */
function obtenerIniciales(nombre) {
  const partes = String(nombre || '').trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return '?';
  if (partes.length === 1) return partes[0].charAt(0).toUpperCase();
  return `${partes[0].charAt(0)}${partes[1].charAt(0)}`.toUpperCase();
}

/**
 * Calcula el estado en vivo del reloj de corte 4:30 PM en zona horaria `America/Mexico_City` (Puebla).
 *
 * @returns {{ activoHoy: boolean, horaTexto: string, resumen: string }} Estado del corte actual.
 */
function calcularEstadoCortePuebla() {
  const ahora = new Date();
  try {
    const partes = new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Mexico_City',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(ahora);

    const hora = Number(partes.find((p) => p.type === 'hour')?.value || 0);
    const minuto = Number(partes.find((p) => p.type === 'minute')?.value || 0);
    const minutosActuales = hora * 60 + minuto;
    const minutosCorte = 16 * 60 + 30;
    const horaTexto = new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Mexico_City',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(ahora);

    if (minutosActuales < minutosCorte) {
      const diff = minutosCorte - minutosActuales;
      const hrs = Math.floor(diff / 60);
      const mins = diff % 60;
      const restante = hrs > 0 ? `${hrs}h ${mins}m` : `${mins} min`;
      return {
        activoHoy: true,
        horaTexto,
        resumen: `Corte 4:30 PM activo · Restan ${restante}`,
      };
    }

    return {
      activoHoy: false,
      horaTexto,
      resumen: 'Corte 4:30 PM cerrado · Turno siguiente',
    };
  } catch {
    return { activoHoy: true, horaTexto: '', resumen: 'Corte operativo 4:30 PM (Puebla)' };
  }
}

/**
 * Formatea la dirección de destino de un pedido (domicilio o punto de recolección en sucursal).
 *
 * @param {Object} pedido Registro de pedido.
 * @returns {string} Dirección o sucursal legible.
 */
function formatearDestinoPedido(pedido) {
  if (!pedido) return '—';
  if (pedido.tipo_entrega === 'sucursal') {
    return pedido.sucursal_recoleccion || 'Sucursal Click & Collect';
  }
  const partes = [
    pedido.direccion_calle,
    pedido.direccion_colonia ? `Col. ${pedido.direccion_colonia}` : '',
    pedido.direccion_cp ? `C.P. ${pedido.direccion_cp}` : '',
  ].filter(Boolean);
  return partes.length > 0 ? partes.join(', ') : 'Envío a domicilio Puebla';
}

/* ─────────── COMPONENTE PRINCIPAL DEL MÓDULO ─────────── */

/**
 * Página principal del módulo **Surtido y Corte 4:30 PM** de SIGE Candy.
 * Gestiona la cola operativa de Almacén 2 Norte, la Hoja de Picking Consolidada por PEPS,
 * la mesa de empaque con escaneo de códigos, reporte de merma en anaquel e impresión de etiquetas QR.
 *
 * @returns {JSX.Element} Vista completa de Surtido y Corte 4:30 PM.
 */
export default function SurtidoPickingPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  /* ── Estado de datos y sincronización ── */
  const [pedidos, setPedidos] = useState([]);
  const [hojaPicking, setHojaPicking] = useState([]);
  const [resumen, setResumen] = useState({
    hoy_pendientes: 0,
    siguiente_pendientes: 0,
    en_empaque: 0,
    listos: 0,
    con_faltante_peps: 0,
    lotes_activos: 0,
  });
  const [cargando, setCargando] = useState(true);
  const [errorCarga, setErrorCarga] = useState('');
  const [procesando, setProcesando] = useState(false);

  /* ── Reloj de corte 4:30 PM en vivo ── */
  const [estadoCorte, setEstadoCorte] = useState(() => calcularEstadoCortePuebla());

  /* ── Vistas y filtros ── */
  const [vistaActiva, setVistaActiva] = useState('cola'); // 'cola' | 'picking'
  const [busqueda, setBusqueda] = useState('');
  const [filtroCorte, setFiltroCorte] = useState('todos'); // 'todos' | 'mismo_dia' | 'siguiente_dia'
  const [filtroEstado, setFiltroEstado] = useState('pendientes'); // 'pendientes' | 'recibido' | 'en_surtido' | 'listo_recoger' | 'todos'
  const [filtroEntrega, setFiltroEntrega] = useState('todos'); // 'todos' | 'domicilio' | 'sucursal'

  /* ── Drawer de Mesa de Empaque ── */
  const [pedidoActivo, setPedidoActivo] = useState(null);
  const [cerrandoDrawer, setCerrandoDrawer] = useState(false);
  const [verificados, setVerificados] = useState({});
  const [codigoEscaneo, setCodigoEscaneo] = useState('');
  const [bultos, setBultos] = useState('1');
  const [selloInviolable, setSelloInviolable] = useState(false);
  const [observacionesEmpaque, setObservacionesEmpaque] = useState('');
  const [escanerAbierto, setEscanerAbierto] = useState(false);

  /* ── Sub-formulario inline de merma de lote en anaquel ── */
  const [loteMermaObjetivo, setLoteMermaObjetivo] = useState(null);
  const [motivoMerma, setMotivoMerma] = useState('');

  /* ── Referencias anti-carrera y deep linking ── */
  const seqCargaRef = useRef(0);
  const debounceTimerRef = useRef(null);
  const idPendienteVerRef = useRef(null);
  const pedidoActivoIdRef = useRef(null);

  useEffect(() => {
    pedidoActivoIdRef.current = pedidoActivo?.id_pedido ?? null;
  }, [pedidoActivo]);

  useEffect(() => {
    const id = setInterval(() => {
      setEstadoCorte(calcularEstadoCortePuebla());
    }, 30000);
    return () => clearInterval(id);
  }, []);

  /**
   * Obtiene cabeceras autenticadas para llamar a `/api/admin/surtido` (JWT Bearer con
   * respaldo de desarrollo cuando la sesión de prueba usa almacenamiento local).
   *
   * @returns {Promise<Record<string, string>>} Cabeceras HTTP listas para `fetch`.
   */
  const obtenerHeadersAuth = useCallback(async () => {
    const headers = { 'Content-Type': 'application/json' };
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }
    } catch {
      // Continuar con respaldo de sesión local si existe.
    }

    if (!headers.Authorization && typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem('candy_erp_sesion');
        const ses = raw ? JSON.parse(raw) : null;
        if (ses?.email) {
          headers['x-erp-demo-admin'] = ses.email;
        }
      } catch {
        // Ignorar errores de parseo de localStorage.
      }
    }
    return headers;
  }, [supabase]);

  /**
   * Abre la Mesa de Empaque (Drawer) para un pedido dado, inicializando el estado de sellado
   * y verificaciones según el estatus actual del pedido.
   *
   * @param {Object} pedido Registro de pedido enriquecido con sus partidas y asignación PEPS.
   */
  const abrirMesaEmpaque = useCallback((pedido) => {
    setCerrandoDrawer(false);
    setPedidoActivo(pedido);
    setCodigoEscaneo('');
    setLoteMermaObjetivo(null);
    setMotivoMerma('');
    setBultos('1');
    setObservacionesEmpaque('');
    setSelloInviolable(pedido.estado_pedido === 'listo_recoger');

    const mapaVerif = {};
    for (const part of pedido.partidas || []) {
      if (part.lote_asignado || pedido.estado_pedido === 'listo_recoger') {
        mapaVerif[part.id_detalle] = true;
      }
    }
    setVerificados(mapaVerif);
  }, []);

  /**
   * Cierra el drawer de la Mesa de Empaque con animación suave.
   */
  const cerrarMesaEmpaque = useCallback(() => {
    if (cerrandoDrawer || procesando) return;
    setCerrandoDrawer(true);
    setTimeout(() => {
      setPedidoActivo(null);
      setCerrandoDrawer(false);
      setLoteMermaObjetivo(null);
      setMotivoMerma('');
    }, 200);
  }, [cerrandoDrawer, procesando]);

  /* ── Bloqueo de scroll y cierre con tecla Escape cuando el Drawer está abierto ── */
  useEffect(() => {
    if (!pedidoActivo) {
      document.body.style.overflow = '';
      return undefined;
    }
    document.body.style.overflow = 'hidden';
    const alEscape = (e) => {
      if (e.key === 'Escape' && !escanerAbierto) cerrarMesaEmpaque();
    };
    document.addEventListener('keydown', alEscape);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', alEscape);
    };
  }, [pedidoActivo, escanerAbierto, cerrarMesaEmpaque]);

  /**
   * Consulta la cola de surtido y hoja de picking desde `GET /api/admin/surtido` con
   * protección de secuencia monotónica y soporte para refresco silencioso en segundo plano.
   *
   * @param {{ silencioso?: boolean }} [opts] Opciones de carga.
   * @returns {Promise<Array<Object>|null>} Lista actualizada de pedidos o `null` si la respuesta quedó obsoleta.
   */
  const cargarSurtido = useCallback(
    async ({ silencioso = false } = {}) => {
      const miSeq = ++seqCargaRef.current;
      if (!silencioso) {
        setCargando(true);
        setErrorCarga('');
      }

      try {
        const headers = await obtenerHeadersAuth();
        const resp = await fetch('/api/admin/surtido', {
          method: 'GET',
          headers,
          cache: 'no-store',
        });

        const data = await resp.json().catch(() => ({}));
        if (miSeq !== seqCargaRef.current) return null;

        if (!resp.ok) {
          const msg = data.error || 'No se pudo cargar la cola de surtido.';
          setErrorCarga(msg);
          return null;
        }

        const listaPedidos = Array.isArray(data.pedidos) ? data.pedidos : [];
        setPedidos(listaPedidos);
        setHojaPicking(Array.isArray(data.hoja_picking) ? data.hoja_picking : []);
        if (data.resumen) setResumen(data.resumen);
        setErrorCarga('');

        if (pedidoActivoIdRef.current != null) {
          const actualizado = listaPedidos.find(
            (p) => String(p.id_pedido) === String(pedidoActivoIdRef.current)
          );
          if (actualizado) {
            setPedidoActivo(actualizado);
          }
        }

        if (idPendienteVerRef.current) {
          const objetivo = listaPedidos.find(
            (p) => String(p.id_pedido) === String(idPendienteVerRef.current)
          );
          if (objetivo) {
            idPendienteVerRef.current = null;
            abrirMesaEmpaque(objetivo);
          }
        }

        return listaPedidos;
      } catch {
        if (miSeq === seqCargaRef.current) {
          setErrorCarga('Error de conexión al sincronizar la cola de Almacén 2 Norte.');
        }
        return null;
      } finally {
        if (miSeq === seqCargaRef.current) {
          setCargando(false);
        }
      }
    },
    [obtenerHeadersAuth, abrirMesaEmpaque]
  );

  /**
   * Programa una recarga silenciosa agrupada con debounce de 180 ms para amortiguar ráfagas
   * de escritura multi-fila (ej. descuento simultáneo de varios lotes PEPS).
   */
  const programarRecargaSilenciosa = useCallback(() => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      cargarSurtido({ silencioso: true });
    }, 180);
  }, [cargarSurtido]);

  /* ── Carga inicial + Deep linking Ctrl + K ── */
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const idVer = params.get('ver');
      if (idVer) {
        idPendienteVerRef.current = idVer;
        router.replace('/surtido-picking', { scroll: false });
      }
    }
    const timer = setTimeout(() => {
      cargarSurtido({ silencioso: true });
    }, 0);
    return () => clearTimeout(timer);
  }, [cargarSurtido, router]);

  useEffect(() => {
    const manejarSalto = (ev) => {
      if (ev?.detail?.ruta && ev.detail.ruta !== '/surtido-picking') return;
      const id = ev?.detail?.ver || ev?.detail?.id;
      if (!id) return;
      const encontrado = pedidos.find((p) => String(p.id_pedido) === String(id));
      if (encontrado) {
        abrirMesaEmpaque(encontrado);
      } else {
        idPendienteVerRef.current = String(id);
        cargarSurtido({ silencioso: true });
      }
    };
    window.addEventListener('sige-ver-registro', manejarSalto);
    return () => window.removeEventListener('sige-ver-registro', manejarSalto);
  }, [pedidos, abrirMesaEmpaque, cargarSurtido]);

  /* ── Doble canal en tiempo real (Supabase Realtime + BroadcastChannel + focus) ── */
  useEffect(() => {
    const canalRt = supabase
      .channel('sige-surtido-picking-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_pedidos' }, () => {
        programarRecargaSilenciosa();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_lotes_peps' }, () => {
        programarRecargaSilenciosa();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_productos' }, () => {
        programarRecargaSilenciosa();
      })
      .subscribe();

    let bcCuenta = null;
    let bcStock = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bcCuenta = new BroadcastChannel(CANAL_SYNC_CUENTA_CLIENTE);
        bcCuenta.onmessage = () => programarRecargaSilenciosa();
      } catch {
        bcCuenta = null;
      }
      try {
        bcStock = new BroadcastChannel(CANAL_SYNC_REABASTECIMIENTO);
        bcStock.onmessage = () => programarRecargaSilenciosa();
      } catch {
        bcStock = null;
      }
    }

    const manejarFocus = () => programarRecargaSilenciosa();
    const manejarVisibilidad = () => {
      if (document.visibilityState === 'visible') programarRecargaSilenciosa();
    };

    window.addEventListener('focus', manejarFocus);
    document.addEventListener('visibilitychange', manejarVisibilidad);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      supabase.removeChannel(canalRt);
      try {
        bcCuenta?.close();
        bcStock?.close();
      } catch {
        // Ignorar cierre de canal.
      }
      window.removeEventListener('focus', manejarFocus);
      document.removeEventListener('visibilitychange', manejarVisibilidad);
    };
  }, [supabase, programarRecargaSilenciosa]);

  /* ─────────── FILTRADO DE COLA Y HOJA DE PICKING ─────────── */

  const pedidosFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return pedidos.filter((p) => {
      if (filtroCorte !== 'todos' && p.turno_efectivo !== filtroCorte) return false;
      if (filtroEntrega !== 'todos' && p.tipo_entrega !== filtroEntrega) return false;

      if (filtroEstado === 'pendientes') {
        if (p.estado_pedido !== 'recibido' && p.estado_pedido !== 'en_surtido') return false;
      } else if (filtroEstado !== 'todos' && p.estado_pedido !== filtroEstado) {
        return false;
      }

      if (!q) return true;
      const coincideCabecera =
        String(p.folio || '').toLowerCase().includes(q) ||
        String(p.cliente_nombre || '').toLowerCase().includes(q) ||
        String(p.sucursal_recoleccion || '').toLowerCase().includes(q);
      if (coincideCabecera) return true;

      return (p.partidas || []).some(
        (part) =>
          String(part.nombre_producto || '').toLowerCase().includes(q) ||
          String(part.codigo_barras || '').toLowerCase().includes(q) ||
          String(part.lote_asignado || '').toLowerCase().includes(q) ||
          (part.asignacion_peps?.lotes_sugeridos || []).some((l) =>
            String(l.numero_lote || '').toLowerCase().includes(q)
          )
      );
    });
  }, [pedidos, busqueda, filtroCorte, filtroEstado, filtroEntrega]);

  const pickingFiltrado = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return hojaPicking.filter((item) => {
      if (filtroCorte !== 'todos' && item.turno_corte !== filtroCorte) return false;
      if (!q) return true;
      return (
        String(item.folio || '').toLowerCase().includes(q) ||
        String(item.nombre_producto || '').toLowerCase().includes(q) ||
        String(item.codigo_barras || '').toLowerCase().includes(q) ||
        String(item.numero_lote || '').toLowerCase().includes(q) ||
        String(item.ubicacion_anaquel || '').toLowerCase().includes(q) ||
        String(item.cliente_nombre || '').toLowerCase().includes(q)
      );
    });
  }, [hojaPicking, busqueda, filtroCorte]);

  const conteosSelect = useMemo(() => {
    const pendientes = pedidos.filter((p) => p.estado_pedido === 'recibido' || p.estado_pedido === 'en_surtido').length;
    const recibidos = pedidos.filter((p) => p.estado_pedido === 'recibido').length;
    const enSurtido = pedidos.filter((p) => p.estado_pedido === 'en_surtido').length;
    const listos = pedidos.filter((p) => p.estado_pedido === 'listo_recoger').length;
    const hoy = pedidos.filter((p) => p.turno_efectivo === 'mismo_dia').length;
    const siguiente = pedidos.filter((p) => p.turno_efectivo === 'siguiente_dia').length;
    const sucursal = pedidos.filter((p) => p.tipo_entrega === 'sucursal').length;
    const domicilio = pedidos.filter((p) => p.tipo_entrega === 'domicilio').length;
    return { pendientes, recibidos, enSurtido, listos, hoy, siguiente, sucursal, domicilio };
  }, [pedidos]);

  const hayFiltrosActivos =
    Boolean(busqueda.trim()) ||
    filtroCorte !== 'todos' ||
    (vistaActiva === 'cola' && (filtroEstado !== 'pendientes' || filtroEntrega !== 'todos'));

  /**
   * Restablece todos los filtros activos a su configuración operativa predeterminada.
   */
  const limpiarFiltros = () => {
    setBusqueda('');
    setFiltroCorte('todos');
    setFiltroEstado('pendientes');
    setFiltroEntrega('todos');
  };

  /* ─────────── ACCIONES OPERATIVAS DE ALMACÉN ─────────── */

  /**
   * Cambia un pedido de `'recibido'` a `'en_surtido'` y abre inmediatamente su Mesa de Empaque.
   *
   * @param {Object} pedido Pedido a iniciar en mesa de surtido.
   */
  const iniciarSurtidoPedido = async (pedido) => {
    if (!pedido?.habilitado_surtido) {
      notificarAlerta('Pago pendiente', 'Concilia el pago del pedido antes de pasarlo a mesa de empaque.');
      return;
    }

    setProcesando(true);
    try {
      const headers = await obtenerHeadersAuth();
      const resp = await fetch('/api/admin/surtido', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          accion: 'iniciar_surtido',
          id_pedido: pedido.id_pedido,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        notificarError('Error al iniciar surtido', data.error || 'No se pudo actualizar el pedido.');
        return;
      }

      notificarExito('Pedido en mesa de empaque', data.mensaje || `Pedido ${pedido.folio} en surtido.`);
      publicarPingCuentaCliente(data.id_cliente || pedido.id_cliente, 'pedido');
      const nuevaLista = await cargarSurtido({ silencioso: true });
      const actualizado =
        nuevaLista?.find((p) => p.id_pedido === pedido.id_pedido) || {
          ...pedido,
          estado_pedido: 'en_surtido',
        };
      abrirMesaEmpaque(actualizado);
    } catch {
      notificarError('Error de conexión', 'No se pudo iniciar el surtido del pedido.');
    } finally {
      setProcesando(false);
    }
  };

  /**
   * Reporta merma o daño físico sobre un lote encontrado en anaquel durante el picking,
   * bloqueándolo en `tbl_lotes_peps` para que el sistema asigne el siguiente lote PEPS vigente.
   */
  const confirmarReporteMerma = async () => {
    if (!loteMermaObjetivo) return;
    if (motivoMerma.trim().length < 4) {
      notificarAlerta('Motivo requerido', 'Describe brevemente el daño o merma encontrada en anaquel.');
      return;
    }

    setProcesando(true);
    try {
      const headers = await obtenerHeadersAuth();
      const resp = await fetch('/api/admin/surtido', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          accion: 'reportar_merma_lote',
          id_lote: loteMermaObjetivo.id_lote,
          motivo: motivoMerma.trim(),
          folio_pedido: pedidoActivo?.folio || '',
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        notificarError('Error al registrar merma', data.error || 'No se pudo bloquear el lote.');
        return;
      }

      notificarExito('Merma registrada', data.mensaje || 'Lote bloqueado y rotación PEPS recalculada.');
      publicarPingStock([data.id_producto, data.codigo_barras].filter(Boolean));
      setLoteMermaObjetivo(null);
      setMotivoMerma('');
      await cargarSurtido({ silencioso: true });
    } catch {
      notificarError('Error de conexión', 'No se pudo reportar la merma del lote.');
    } finally {
      setProcesando(false);
    }
  };

  /**
   * Confirma el empaque del pedido activo con sello inviolable, ejecuta el descuento real
   * de existencias PEPS en `tbl_lotes_peps` y marca el pedido listo para despacho o entrega.
   */
  const confirmarEmpaquePeps = async () => {
    if (!pedidoActivo) return;
    if (!selloInviolable) {
      notificarAlerta('Sellado obligatorio', 'Confirma la cinta inviolable Dulcerías Candy antes de finalizar.');
      return;
    }

    setProcesando(true);
    try {
      const headers = await obtenerHeadersAuth();
      const resp = await fetch('/api/admin/surtido', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          accion: 'confirmar_empaque',
          id_pedido: pedidoActivo.id_pedido,
          sello_inviolable: selloInviolable,
          bultos: Number(bultos || 1) || 1,
          observaciones: observacionesEmpaque.trim(),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        notificarError('No se pudo confirmar empaque', data.error || 'Revisa existencias PEPS e intenta de nuevo.');
        return;
      }

      notificarExito('Empaque confirmado', data.mensaje || `Pedido ${pedidoActivo.folio} sellado y descontado.`);
      publicarPingCuentaCliente(data.id_cliente || pedidoActivo.id_cliente, 'pedido');
      if (Array.isArray(data.productos_afectados) && data.productos_afectados.length > 0) {
        publicarPingStock(data.productos_afectados);
      }
      await cargarSurtido({ silencioso: true });
    } catch {
      notificarError('Error de conexión', 'No se pudo confirmar el empaque.');
    } finally {
      setProcesando(false);
    }
  };

  /**
   * Valida un código escaneado (pistola USB, cámara QR o escritura manual) contra el código de
   * barras o número de lote PEPS sugerido de alguna partida del pedido abierto en la Mesa de Empaque.
   *
   * @param {string} valorCrudo Código leído o ingresado.
   */
  const verificarCodigoEnMesa = useCallback(
    (valorCrudo) => {
      if (!pedidoActivo) return;
      const limpio = String(valorCrudo || '').trim().toUpperCase();
      if (!limpio) return;

      const coincidencia = (pedidoActivo.partidas || []).find((part) => {
        const codProd = String(part.codigo_barras || '').trim().toUpperCase();
        if (codProd && (codProd === limpio || codProd.includes(limpio) || limpio.includes(codProd))) {
          return true;
        }
        return (part.asignacion_peps?.lotes_sugeridos || []).some(
          (l) => String(l.numero_lote || '').trim().toUpperCase() === limpio
        );
      });

      if (!coincidencia) {
        notificarAlerta('Código sin coincidencia', `"${limpio}" no corresponde a ninguna partida o lote de este pedido.`);
        return;
      }

      setVerificados((prev) => ({ ...prev, [coincidencia.id_detalle]: true }));
      setCodigoEscaneo('');
      notificarExito('Partida verificada', `${coincidencia.nombre_producto} (×${coincidencia.cantidad}).`);
    },
    [pedidoActivo]
  );

  /* ─────────── EXPORTACIONES E IMPRESIÓN (CSV, PICKING CARTA/TÉRMICA, ETIQUETA QR) ─────────── */

  /**
   * Descarga la Hoja de Picking Consolidada filtrada en formato CSV compatible con Excel (UTF-8 BOM).
   */
  const exportarPickingCsv = () => {
    if (pickingFiltrado.length === 0) {
      notificarInfo('Sin líneas pendientes', 'No hay partidas por recolectar en la Hoja de Picking.');
      return;
    }

    const encabezados = [
      'Fecha Caducidad PEPS',
      'Anaquel / Ubicación',
      'Lote PEPS',
      'Código de Barras',
      'Producto',
      'Presentación',
      'Cantidad a Recolectar',
      'Folio Pedido',
      'Corte Horario',
      'Cliente',
      'Entrega / Sucursal',
    ];

    const filas = pickingFiltrado.map((item) => [
      item.fecha_caducidad || 'Sin caducidad',
      item.ubicacion_anaquel || '—',
      item.numero_lote || '—',
      item.codigo_barras || '—',
      item.nombre_producto || '',
      item.presentacion || '',
      item.cantidad_recolectar || 0,
      item.folio || '',
      item.turno_corte === 'mismo_dia' ? 'Surtido de hoy (< 4:30 PM)' : 'Siguiente turno (> 4:30 PM)',
      item.cliente_nombre || '',
      item.tipo_entrega === 'sucursal' ? item.sucursal_recoleccion || 'Sucursal' : 'Domicilio',
    ]);

    const csv = [encabezados, ...filas]
      .map((fila) => fila.map((celda) => `"${String(celda ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\r\n');

    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hoja-picking-peps-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notificarExito('CSV generado', `Se exportaron ${pickingFiltrado.length} líneas de picking PEPS.`);
  };

  /**
   * Abre una ventana lista para imprimir la Hoja de Picking Consolidada en formato Carta (PDF)
   * o en formato compacto de impresora térmica de 80 mm.
   *
   * @param {'carta'|'termica'} formato Tipo de hoja de impresión.
   */
  const imprimirHojaPicking = (formato = 'carta') => {
    if (pickingFiltrado.length === 0) {
      notificarInfo('Sin líneas pendientes', 'No hay líneas de picking para imprimir con el filtro actual.');
      return;
    }

    const ventana = window.open(
      '',
      '_blank',
      formato === 'termica' ? 'width=420,height=760' : 'width=980,height=760'
    );
    if (!ventana) {
      notificarAlerta('Ventana bloqueada', 'Permite ventanas emergentes para imprimir la Hoja de Picking.');
      return;
    }

    const totalUnidades = pickingFiltrado.reduce((acc, i) => acc + Number(i.cantidad_recolectar || 0), 0);
    const fechaGen = formatearFechaHora(new Date().toISOString());
    const etiquetaCorte =
      filtroCorte === 'mismo_dia'
        ? 'Corte de hoy (antes de 4:30 PM)'
        : filtroCorte === 'siguiente_dia'
          ? 'Siguiente turno (después de 4:30 PM)'
          : 'Todos los cortes pendientes';

    if (formato === 'termica') {
      const filasHtml = pickingFiltrado
        .map(
          (i) => `
          <div class="item">
            <div class="row">
              <strong>[ ] ${escaparHtml(i.cantidad_recolectar)} pza(s)</strong>
              <span>${escaparHtml(i.folio)}</span>
            </div>
            <div class="prod">${escaparHtml(i.nombre_producto)}</div>
            <div class="meta">Lote: <strong>${escaparHtml(i.numero_lote)}</strong> · Cad: ${escaparHtml(formatearFechaCorta(i.fecha_caducidad))}</div>
            <div class="meta">Anaquel: <strong>${escaparHtml(i.ubicacion_anaquel)}</strong> · Código: ${escaparHtml(i.codigo_barras)}</div>
          </div>`
        )
        .join('');

      ventana.document.write(`<!doctype html>
      <html lang="es"><head><meta charset="utf-8" />
      <title>Picking Térmico 80mm · SIGE Candy</title>
      <style>
        @page { size: 80mm auto; margin: 4mm; }
        body { font-family: "Courier New", monospace; font-size: 11px; color: #111; width: 72mm; margin: 0 auto; }
        h1 { font-size: 13px; text-align: center; margin: 0 0 2px; }
        .sub { text-align: center; font-size: 10px; margin-bottom: 8px; border-bottom: 1px dashed #111; padding-bottom: 6px; }
        .item { border-bottom: 1px dashed #999; padding: 6px 0; }
        .row { display: flex; justify-content: space-between; font-size: 11px; }
        .prod { font-weight: 700; margin: 2px 0; }
        .meta { font-size: 10px; }
        .foot { margin-top: 10px; text-align: center; font-size: 10px; }
      </style></head><body>
        <h1>DULCERÍAS CANDY</h1>
        <div class="sub">HOJA DE PICKING PEPS · ALMACÉN 2 NORTE<br/>${escaparHtml(etiquetaCorte)}<br/>${escaparHtml(fechaGen)}</div>
        ${filasHtml}
        <div class="foot">Total líneas: ${pickingFiltrado.length} · Total piezas: ${totalUnidades}<br/>Ordenado por caducidad más próxima (PEPS)</div>
        <script>window.onload = function(){ window.print(); };</script>
      </body></html>`);
      ventana.document.close();
      return;
    }

    const filasTabla = pickingFiltrado
      .map(
        (i) => `
        <tr>
          <td style="text-align:center;">☐</td>
          <td><strong>${escaparHtml(formatearFechaCorta(i.fecha_caducidad))}</strong></td>
          <td><strong>${escaparHtml(i.ubicacion_anaquel)}</strong></td>
          <td><code>${escaparHtml(i.numero_lote)}</code></td>
          <td>
            <div style="font-weight:700;">${escaparHtml(i.nombre_producto)}</div>
            <div style="font-size:11px;color:#555;">Código: ${escaparHtml(i.codigo_barras)}${i.presentacion ? ` · ${escaparHtml(i.presentacion)}` : ''}</div>
          </td>
          <td>
            <strong>${escaparHtml(i.folio)}</strong>
            <div style="font-size:11px;color:#555;">${escaparHtml(i.cliente_nombre)}</div>
          </td>
          <td style="text-align:center;font-weight:800;font-size:15px;">${escaparHtml(i.cantidad_recolectar)}</td>
        </tr>`
      )
      .join('');

    ventana.document.write(`<!doctype html>
    <html lang="es"><head><meta charset="utf-8" />
    <title>Hoja de Picking PEPS · Dulcerías Candy</title>
    <style>
      @page { size: letter; margin: 14mm; }
      body { font-family: Arial, Helvetica, sans-serif; color: #1E132B; margin: 0; }
      .head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3px solid #EC008C; padding-bottom: 10px; margin-bottom: 14px; }
      .brand { font-size: 20px; font-weight: 800; color: #3B0D54; }
      .sub { font-size: 12px; color: #5B4A6E; margin-top: 3px; }
      .meta { text-align: right; font-size: 12px; color: #3B0D54; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      th { background: #3B0D54; color: #FFF; padding: 8px 6px; text-align: left; font-size: 11px; text-transform: uppercase; }
      td { border-bottom: 1px solid #E5DFEC; padding: 8px 6px; vertical-align: top; }
      code { background: #F4EEFA; color: #3B0D54; padding: 2px 6px; border-radius: 4px; font-weight: 700; }
      .resumen { margin-top: 14px; display: flex; justify-content: space-between; font-size: 12px; background: #FAF7FC; border: 1px solid #E5DFEC; padding: 10px 14px; border-radius: 8px; }
      .firmas { margin-top: 30px; display: grid; grid-template-columns: 1fr 1fr; gap: 36px; font-size: 12px; }
      .linea { border-top: 1px solid #3B0D54; padding-top: 6px; text-align: center; }
    </style></head><body>
      <div class="head">
        <div>
          <div class="brand">Dulcerías Candy · Hoja de Picking PEPS</div>
          <div class="sub">Almacén Nodo Central Sucursal 2 Norte · Prioridad estricta por caducidad más próxima y anaquel</div>
        </div>
        <div class="meta">
          <div><strong>${escaparHtml(etiquetaCorte)}</strong></div>
          <div>Emitida: ${escaparHtml(fechaGen)}</div>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th style="width:28px;text-align:center;">OK</th>
            <th>Caducidad</th>
            <th>Anaquel</th>
            <th>Lote PEPS</th>
            <th>Producto y Código</th>
            <th>Pedido / Cliente</th>
            <th style="text-align:center;">Cant.</th>
          </tr>
        </thead>
        <tbody>${filasTabla}</tbody>
      </table>
      <div class="resumen">
        <span><strong>Total de líneas a recolectar:</strong> ${pickingFiltrado.length}</span>
        <span><strong>Total de piezas físicas:</strong> ${totalUnidades}</span>
        <span><strong>Control de empaque:</strong> Sellar cada bulto con cinta inviolable Dulcerías Candy</span>
      </div>
      <div class="firmas">
        <div class="linea">Surtido y verificación PEPS (Almacén 2 Norte)</div>
        <div class="linea">Revisión de sellado y despacho</div>
      </div>
      <script>window.onload = function(){ window.print(); };</script>
    </body></html>`);
    ventana.document.close();
  };

  /**
   * Genera e imprime la Etiqueta de Despacho con código QR de un pedido para pegarla
   * sobre el paquete sellado con cinta inviolable.
   *
   * @param {Object} pedido Pedido a etiquetar.
   */
  const imprimirEtiquetaDespacho = async (pedido) => {
    if (!pedido) return;
    try {
      const codigoQrTexto = pedido.codigo_qr || `QR-${pedido.folio}`;
      const qrDataUrl = await QRCode.toDataURL(codigoQrTexto, {
        width: 240,
        margin: 1,
        color: { dark: '#3B0D54', light: '#FFFFFF' },
      });

      const ventana = window.open('', '_blank', 'width=560,height=740');
      if (!ventana) {
        notificarAlerta('Ventana bloqueada', 'Permite ventanas emergentes para imprimir la Etiqueta de Despacho.');
        return;
      }

      const listaItems = (pedido.partidas || [])
        .map(
          (p) =>
            `<li><strong>${escaparHtml(p.cantidad)}×</strong> ${escaparHtml(p.nombre_producto)}${
              p.lote_asignado ? ` <span style="color:#5B4A6E;">(${escaparHtml(p.lote_asignado)})</span>` : ''
            }</li>`
        )
        .join('');

      ventana.document.write(`<!doctype html>
      <html lang="es"><head><meta charset="utf-8" />
      <title>Etiqueta de Despacho ${escaparHtml(pedido.folio)} · Dulcerías Candy</title>
      <style>
        @page { size: 105mm 148mm; margin: 6mm; }
        body { font-family: Arial, Helvetica, sans-serif; color: #1E132B; margin: 0; }
        .card { border: 2px solid #3B0D54; border-radius: 12px; padding: 14px; }
        .top { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #EC008C; padding-bottom: 8px; margin-bottom: 10px; }
        .brand { font-weight: 800; color: #3B0D54; font-size: 15px; }
        .pill { background: #3B0D54; color: #FFF; font-size: 10px; font-weight: 700; padding: 4px 8px; border-radius: 999px; }
        .folio { font-size: 22px; font-weight: 900; letter-spacing: 0.4px; color: #3B0D54; margin: 4px 0; }
        .qr-wrap { display: flex; gap: 12px; align-items: center; margin: 10px 0; background: #FAF7FC; border: 1px solid #E5DFEC; border-radius: 10px; padding: 10px; }
        .qr-wrap img { width: 128px; height: 128px; border-radius: 6px; background: #FFF; }
        .destino { font-size: 12px; line-height: 1.45; }
        .destino strong { color: #3B0D54; }
        .items { font-size: 11px; margin: 8px 0; padding-left: 16px; line-height: 1.45; }
        .sello { margin-top: 10px; border: 1.5px dashed #EC008C; background: #FFF5FA; color: #7A0047; font-size: 11px; font-weight: 700; padding: 8px; border-radius: 8px; text-align: center; }
        .foot { margin-top: 8px; font-size: 10px; color: #5B4A6E; text-align: center; }
      </style></head><body>
        <div class="card">
          <div class="top">
            <div class="brand">Dulcerías Candy · Despacho 2 Norte</div>
            <div class="pill">${pedido.tipo_entrega === 'sucursal' ? 'CLICK & COLLECT' : 'ENVÍO A DOMICILIO'}</div>
          </div>
          <div class="folio">${escaparHtml(pedido.folio)}</div>
          <div style="font-size:11px;color:#5B4A6E;">
            Corte: <strong>${pedido.turno_efectivo === 'mismo_dia' ? 'Surtido del día' : 'Siguiente turno'}</strong> ·
            Piezas: <strong>${escaparHtml(pedido.total_piezas)}</strong> ·
            Bultos: <strong>${escaparHtml(bultos || '1')}</strong>
          </div>
          <div class="qr-wrap">
            <img src="${qrDataUrl}" alt="QR ${escaparHtml(codigoQrTexto)}" />
            <div class="destino">
              <div><strong>Cliente:</strong> ${escaparHtml(pedido.cliente_nombre || 'Cliente Web')}</div>
              <div><strong>Teléfono:</strong> ${escaparHtml(pedido.cliente_telefono || '—')}</div>
              <div><strong>Destino:</strong> ${escaparHtml(formatearDestinoPedido(pedido))}</div>
              ${pedido.direccion_referencias ? `<div><strong>Ref.:</strong> ${escaparHtml(pedido.direccion_referencias)}</div>` : ''}
              <div style="margin-top:4px;font-family:monospace;font-size:11px;">${escaparHtml(codigoQrTexto)}</div>
            </div>
          </div>
          <div style="font-size:11px;font-weight:700;color:#3B0D54;">Contenido empacado (PEPS):</div>
          <ul class="items">${listaItems}</ul>
          <div class="sello">PAQUETE SELLADO CON CINTA INVIOLABLE DULCERÍAS CANDY</div>
          <div class="foot">Al recibir revisa la integridad del sello. Garantía por daño disponible dentro de las primeras 24 horas.</div>
        </div>
        <script>window.onload = function(){ window.print(); };</script>
      </body></html>`);
      ventana.document.close();
    } catch {
      notificarError('Error al imprimir', 'No se pudo generar la Etiqueta de Despacho.');
    }
  };

  /* ── Auxiliares del Drawer activo ── */
  const totalPartidasActivas = pedidoActivo?.partidas?.length || 0;
  const partidasVerificadasCount = useMemo(() => {
    if (!pedidoActivo?.partidas) return 0;
    return pedidoActivo.partidas.filter((p) => Boolean(verificados[p.id_detalle])).length;
  }, [pedidoActivo, verificados]);

  /* ─────────── RENDER ESTANDARIZADO SIGE CANDY ─────────── */
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* 1. ENCABEZADO EJECUTIVO CORPORATIVO */}
      <div className="erp-page-header erp-users-header erp-anim-1" style={{ alignItems: 'flex-end', gap: 14 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h1 className="erp-page-title erp-users-title">Surtido y Corte 4:30 PM</h1>
            <span
              className="erp-badge"
              style={{
                background: estadoCorte.activoHoy ? '#ECFDF5' : '#FFFBEB',
                color: estadoCorte.activoHoy ? '#047857' : '#B45309',
                border: `1px solid ${estadoCorte.activoHoy ? '#A7F3D0' : '#FDE68A'}`,
                fontWeight: 700,
              }}
            >
              <span
                className="erp-badge__dot"
                style={{ background: estadoCorte.activoHoy ? '#10B981' : '#D97706' }}
              />
              <span>{estadoCorte.resumen}</span>
            </span>
          </div>
          <p className="erp-page-subtitle erp-users-subtitle">
            Cola operativa de Almacén 2 Norte con asignación automática por rotación PEPS, hoja de picking y sellado inviolable.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={pickingFiltrado.length === 0}
            onClick={exportarPickingCsv}
            className="erp-btn erp-btn--secundario erp-btn--pill"
          >
            <ErpIcon name="download" size={15} />
            <span>Picking CSV</span>
          </button>

          <button
            type="button"
            onClick={() => imprimirHojaPicking('carta')}
            className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
          >
            <ErpIcon name="print" size={15} />
            <span>Imprimir Hoja de Picking</span>
          </button>
        </div>
      </div>

      {/* ALERTAS CORPORATIVAS */}
      {errorCarga && (
        <ErpAlerta variante="error" banner titulo="No se pudo sincronizar Surtido y Corte 4:30 PM">
          {errorCarga}
        </ErpAlerta>
      )}

      {!errorCarga && resumen.con_faltante_peps > 0 && (
        <ErpAlerta
          variante="alerta"
          banner
          titulo={`${resumen.con_faltante_peps} ${
            resumen.con_faltante_peps === 1 ? 'pedido presenta' : 'pedidos presentan'
          } faltante en lotes PEPS activos`}
        >
          Revisa los pedidos marcados en rojo para ingresar lote nuevo en Almacén 2 Norte o coordinar ajuste con el cliente.
        </ErpAlerta>
      )}

      {/* 2. 4 TARJETAS KPI EJECUTIVAS CLICABLES */}
      <div className="erp-user-kpi-grid erp-anim-2">
        <button
          type="button"
          onClick={() => {
            setVistaActiva('cola');
            setFiltroCorte((prev) => (prev === 'mismo_dia' && filtroEstado === 'pendientes' ? 'todos' : 'mismo_dia'));
            setFiltroEstado('pendientes');
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            vistaActiva === 'cola' && filtroCorte === 'mismo_dia' && filtroEstado === 'pendientes'
              ? 'erp-user-kpi--active'
              : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Corte de hoy (&lt; 4:30 PM)</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--baja" aria-hidden="true">
              <ErpIcon name="clock" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              resumen.hoy_pendientes > 0 ? '' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {resumen.hoy_pendientes}
          </div>
          <span className="erp-user-kpi__meta">Prioridad despacho mismo día</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setVistaActiva('cola');
            setFiltroCorte((prev) => (prev === 'siguiente_dia' && filtroEstado === 'pendientes' ? 'todos' : 'siguiente_dia'));
            setFiltroEstado('pendientes');
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            vistaActiva === 'cola' && filtroCorte === 'siguiente_dia' && filtroEstado === 'pendientes'
              ? 'erp-user-kpi--active'
              : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Turno siguiente (&gt; 4:30 PM)</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--uva" aria-hidden="true">
              <ErpIcon name="calendar" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              resumen.siguiente_pendientes > 0 ? '' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {resumen.siguiente_pendientes}
          </div>
          <span className="erp-user-kpi__meta">Programados siguiente día hábil</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setVistaActiva('cola');
            setFiltroCorte('todos');
            setFiltroEstado((prev) => (prev === 'en_surtido' ? 'pendientes' : 'en_surtido'));
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            vistaActiva === 'cola' && filtroEstado === 'en_surtido' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">En mesa de empaque</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--alerta" aria-hidden="true">
              <ErpIcon name="box" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              resumen.en_empaque > 0 ? 'erp-user-kpi__value--alerta' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {resumen.en_empaque}
          </div>
          <span className="erp-user-kpi__meta">En recolección y validación PEPS</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setVistaActiva('cola');
            setFiltroCorte('todos');
            setFiltroEstado((prev) => (prev === 'listo_recoger' ? 'pendientes' : 'listo_recoger'));
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            vistaActiva === 'cola' && filtroEstado === 'listo_recoger' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Empacados y sellados</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--exito" aria-hidden="true">
              <ErpIcon name="check" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              resumen.listos > 0 ? 'erp-user-kpi__value--exito' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {resumen.listos}
          </div>
          <span className="erp-user-kpi__meta">Listos para entrega o envío</span>
        </button>
      </div>

      {/* 3. BARRA CORPORATIVA UNIFICADA: PESTAÑAS + BÚSQUEDA + FILTROS */}
      <div className="erp-workbar erp-workbar--users erp-anim-3" style={{ marginBottom: 0 }}>
        <div className="erp-workbar__top">
          <div className="erp-segmented">
            <button
              type="button"
              className={vistaActiva === 'cola' ? 'activo' : ''}
              onClick={() => setVistaActiva('cola')}
            >
              <ErpIcon name="list" size={14} />
              <span>Cola de Surtido ({pedidos.length})</span>
            </button>
            <button
              type="button"
              className={vistaActiva === 'picking' ? 'activo' : ''}
              onClick={() => setVistaActiva('picking')}
            >
              <ErpIcon name="clipboard" size={14} />
              <span>Hoja de Picking Consolidada ({hojaPicking.length})</span>
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="erp-users-count-pill">
              {vistaActiva === 'cola'
                ? `${pedidosFiltrados.length} ${pedidosFiltrados.length === 1 ? 'pedido' : 'pedidos'}`
                : `${pickingFiltrado.length} ${pickingFiltrado.length === 1 ? 'línea' : 'líneas'} PEPS`}
            </span>
            <button
              type="button"
              onClick={() => cargarSurtido({ silencioso: false })}
              disabled={cargando}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
            >
              <ErpIcon name="refresh" size={14} className={cargando ? 'erp-spin' : ''} />
              <span>Actualizar</span>
            </button>
          </div>
        </div>

        <div className="erp-workbar__filters" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, flexWrap: 'wrap', minWidth: 260 }}>
            <div className="erp-workbar__search erp-users-search" style={{ maxWidth: 360 }}>
              <input
                type="text"
                className="erp-input erp-users-search__input"
                style={{ paddingRight: busqueda ? 34 : 14 }}
                placeholder={
                  vistaActiva === 'cola'
                    ? 'Buscar por folio, cliente, producto, código o lote...'
                    : 'Buscar por lote PEPS, anaquel, producto o folio...'
                }
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
              />
              <span
                style={{
                  position: 'absolute',
                  left: 13,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--erp-text-muted)',
                  pointerEvents: 'none',
                  display: 'inline-flex',
                }}
              >
                <ErpIcon name="search" size={15} />
              </span>
              {busqueda && (
                <button
                  type="button"
                  className="erp-workbar__search-clear"
                  onClick={() => setBusqueda('')}
                  aria-label="Limpiar búsqueda"
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </div>

            <div className="erp-workbar__select" style={{ width: 215 }}>
              <ErpSelect
                compact
                value={filtroCorte}
                onChange={setFiltroCorte}
                searchable={false}
                options={[
                  { value: 'todos', label: 'Todos los cortes', badge: pedidos.length },
                  { value: 'mismo_dia', label: 'Corte hoy (< 4:30)', badge: conteosSelect.hoy },
                  { value: 'siguiente_dia', label: 'Turno siguiente', badge: conteosSelect.siguiente },
                ]}
              />
            </div>

            {vistaActiva === 'cola' && (
              <>
                <div className="erp-workbar__select" style={{ width: 220 }}>
                  <ErpSelect
                    compact
                    value={filtroEstado}
                    onChange={setFiltroEstado}
                    searchable={false}
                    options={[
                      { value: 'pendientes', label: 'Por surtir y en empaque', badge: conteosSelect.pendientes },
                      { value: 'recibido', label: 'Solo por surtir', badge: conteosSelect.recibidos },
                      { value: 'en_surtido', label: 'En mesa de empaque', badge: conteosSelect.enSurtido },
                      { value: 'listo_recoger', label: 'Empacados / Listos', badge: conteosSelect.listos },
                      { value: 'todos', label: 'Todos los estatus', badge: pedidos.length },
                    ]}
                  />
                </div>

                <div className="erp-workbar__select" style={{ width: 195 }}>
                  <ErpSelect
                    compact
                    value={filtroEntrega}
                    onChange={setFiltroEntrega}
                    searchable={false}
                    options={[
                      { value: 'todos', label: 'Toda entrega', badge: pedidos.length },
                      { value: 'sucursal', label: 'Click & Collect', badge: conteosSelect.sucursal },
                      { value: 'domicilio', label: 'Envío a domicilio', badge: conteosSelect.domicilio },
                    ]}
                  />
                </div>
              </>
            )}
          </div>

          {vistaActiva === 'picking' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <button
                type="button"
                disabled={pickingFiltrado.length === 0}
                onClick={() => imprimirHojaPicking('termica')}
                className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
              >
                <ErpIcon name="print" size={14} />
                <span>Térmica 80 mm</span>
              </button>
              <button
                type="button"
                disabled={pickingFiltrado.length === 0}
                onClick={() => imprimirHojaPicking('carta')}
                className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
              >
                <ErpIcon name="print" size={14} />
                <span>Carta (PDF)</span>
              </button>
            </div>
          )}
        </div>

        {hayFiltrosActivos && (
          <div className="erp-workbar__active-strip">
            <div className="erp-filter-chips">
              {busqueda.trim() && (
                <button type="button" className="erp-filter-chip" onClick={() => setBusqueda('')}>
                  <span>Búsqueda: &ldquo;{busqueda.trim()}&rdquo;</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroCorte !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroCorte('todos')}>
                  <span>Corte: {filtroCorte === 'mismo_dia' ? 'Hoy (< 4:30 PM)' : 'Turno siguiente'}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {vistaActiva === 'cola' && filtroEstado !== 'pendientes' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroEstado('pendientes')}>
                  <span>Estatus: {ETIQUETAS_FILTRO_ESTADO[filtroEstado] || filtroEstado}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {vistaActiva === 'cola' && filtroEntrega !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroEntrega('todos')}>
                  <span>Entrega: {filtroEntrega === 'sucursal' ? 'Click & Collect' : 'Domicilio'}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={limpiarFiltros}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
            >
              Limpiar filtros
            </button>
          </div>
        )}
      </div>

      {/* 4. CONTENIDO PRINCIPAL: TABLA COLA DE SURTIDO O HOJA DE PICKING CONSOLIDADA */}
      {vistaActiva === 'cola' ? (
        <div
          key={`surt-cola-${filtroCorte}-${filtroEstado}-${filtroEntrega}`}
          className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch"
        >
          <table className="erp-tabla erp-tabla--users">
            <thead>
              <tr>
                <th>Folio y Corte</th>
                <th>Cliente / Destino</th>
                <th>Partidas y PEPS</th>
                <th>Pago</th>
                <th>Estatus</th>
                <th style={{ textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                    Sincronizando cola de Almacén 2 Norte y rotación PEPS...
                  </td>
                </tr>
              ) : pedidosFiltrados.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 24, textAlign: 'center' }}>
                    <div className="erp-empty-bee">
                      <span className="erp-empty-bee__ico" aria-hidden="true">
                        <ErpAbejitaIcon variant="contorno" size={38} />
                      </span>
                      <span className="erp-empty-bee__title">No hay pedidos en esta vista</span>
                      <span className="erp-empty-bee__desc">
                        No hay órdenes que coincidan con los filtros actuales. Cuando ingrese un pedido web aparecerá aquí automáticamente.
                      </span>
                      {hayFiltrosActivos && (
                        <button
                          type="button"
                          onClick={limpiarFiltros}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          style={{ marginTop: 4 }}
                        >
                          Restablecer filtros
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                pedidosFiltrados.map((p) => {
                  const meta = ESTADOS_SURTIDO_META[p.estado_pedido] || ESTADOS_SURTIDO_META.recibido;
                  const primerLote = p.partidas?.[0]?.asignacion_peps?.lotes_sugeridos?.[0];

                  return (
                    <tr key={p.id_pedido}>
                      {/* Folio + Corte */}
                      <td>
                        <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 13.5 }}>
                          {p.folio}
                        </div>
                        <div style={{ marginTop: 4 }}>
                          <span
                            className="erp-badge"
                            style={{
                              background: p.turno_efectivo === 'mismo_dia' ? '#FDF2F8' : '#F3F4F6',
                              color: p.turno_efectivo === 'mismo_dia' ? '#BE185D' : '#4B5563',
                              fontSize: 11,
                              padding: '2px 8px',
                            }}
                          >
                            {p.turno_efectivo === 'mismo_dia' ? 'Corte hoy (< 4:30)' : 'Turno siguiente'}
                          </span>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 3 }}>
                          {formatearFechaHora(p.fecha_pedido)}
                        </div>
                      </td>

                      {/* Cliente + Destino */}
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div className="erp-user-avatar">{obtenerIniciales(p.cliente_nombre)}</div>
                          <div>
                            <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13.5 }}>
                              {p.cliente_nombre || 'Cliente Web'}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                              {p.tipo_entrega === 'sucursal' ? 'Click & Collect · ' : 'Domicilio · '}
                              {formatearDestinoPedido(p)}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Partidas + PEPS */}
                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13 }}>
                          {p.partidas?.length || 0} {p.partidas?.length === 1 ? 'producto' : 'productos'} ·{' '}
                          {p.total_piezas} {p.total_piezas === 1 ? 'pza' : 'pzas'}
                        </div>
                        {p.estado_pedido === 'listo_recoger' ? (
                          <div style={{ fontSize: 11.5, color: '#047857', marginTop: 3, fontWeight: 600 }}>
                            Lotes PEPS descontados y sellado
                          </div>
                        ) : p.tiene_faltante_peps ? (
                          <div style={{ fontSize: 11.5, color: '#B91C1C', marginTop: 3, fontWeight: 700 }}>
                            Faltante en lotes PEPS activos
                          </div>
                        ) : primerLote ? (
                          <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 3 }}>
                            Siguiente PEPS: <strong>{primerLote.numero_lote}</strong> · {primerLote.ubicacion_anaquel}
                          </div>
                        ) : (
                          <div style={{ fontSize: 11.5, color: '#B45309', marginTop: 3 }}>
                            Stock general (sin lote registrado)
                          </div>
                        )}
                      </td>

                      {/* Pago */}
                      <td>
                        <span
                          className="erp-badge"
                          style={{
                            background:
                              p.estado_pago === 'pagado'
                                ? '#ECFDF5'
                                : p.habilitado_surtido
                                  ? '#EFF6FF'
                                  : '#FEF2F2',
                            color:
                              p.estado_pago === 'pagado'
                                ? '#047857'
                                : p.habilitado_surtido
                                  ? '#1D4ED8'
                                  : '#B91C1C',
                          }}
                        >
                          {p.estado_pago === 'pagado'
                            ? 'Pagado'
                            : p.habilitado_surtido
                              ? 'Cobro en sucursal'
                              : 'Pago pendiente'}
                        </span>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 3 }}>
                          {METODO_PAGO_LABEL[p.metodo_pago] || p.metodo_pago || 'En línea'}
                        </div>
                      </td>

                      {/* Estatus */}
                      <td>
                        <span
                          className="erp-badge"
                          style={{ background: meta.bg, color: meta.color }}
                        >
                          <span className="erp-badge__dot" style={{ background: meta.dot }} />
                          <span>{meta.label}</span>
                        </span>
                      </td>

                      {/* Acciones */}
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div className="erp-user-actions-row">
                          {p.estado_pedido === 'recibido' && p.habilitado_surtido && (
                            <button
                              type="button"
                              disabled={procesando}
                              onClick={() => iniciarSurtidoPedido(p)}
                              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                            >
                              <ErpIcon name="box" size={13} />
                              <span>Iniciar</span>
                            </button>
                          )}

                          {p.estado_pedido === 'listo_recoger' && (
                            <button
                              type="button"
                              onClick={() => imprimirEtiquetaDespacho(p)}
                              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                              title="Imprimir Etiqueta de Despacho con código QR"
                            >
                              <ErpIcon name="qrcode" size={13} />
                              <span>Etiqueta</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => abrirMesaEmpaque(p)}
                            className={`erp-btn erp-btn--sm erp-btn--pill erp-btn-user-compact ${
                              p.estado_pedido !== 'listo_recoger'
                                ? 'erp-btn--primario'
                                : 'erp-btn--secundario'
                            }`}
                          >
                            <ErpIcon name={p.estado_pedido === 'listo_recoger' ? 'eye' : 'check'} size={13} />
                            <span>{p.estado_pedido === 'listo_recoger' ? 'Detalle' : 'Empacar'}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      ) : (
        /* TABLA 2: HOJA DE PICKING CONSOLIDADA (PEPS) */
        <div
          key={`surt-pick-${filtroCorte}`}
          className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch"
        >
          <table className="erp-tabla erp-tabla--users">
            <thead>
              <tr>
                <th>Caducidad PEPS</th>
                <th>Anaquel</th>
                <th>Lote sugerido</th>
                <th>Producto / Código</th>
                <th>Pedido / Corte</th>
                <th style={{ textAlign: 'right' }}>Recolectar</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                    Calculando hoja de picking consolidada por caducidad PEPS...
                  </td>
                </tr>
              ) : pickingFiltrado.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 24, textAlign: 'center' }}>
                    <div className="erp-empty-bee">
                      <span className="erp-empty-bee__ico" aria-hidden="true">
                        <ErpAbejitaIcon variant="contorno" size={38} />
                      </span>
                      <span className="erp-empty-bee__title">Sin líneas pendientes de recolección</span>
                      <span className="erp-empty-bee__desc">
                        Todos los pedidos habilitados del corte seleccionado ya fueron empacados o no hay órdenes pendientes.
                      </span>
                    </div>
                  </td>
                </tr>
              ) : (
                pickingFiltrado.map((item) => {
                  const dias = diasParaCaducar(item.fecha_caducidad);
                  const esFaltante = Number(item.faltante || 0) > 0;
                  const porVencer = dias !== null && dias <= 90;

                  return (
                    <tr key={item.clave}>
                      <td>
                        <span
                          className="erp-badge"
                          style={{
                            background: esFaltante
                              ? '#FEF2F2'
                              : porVencer
                                ? '#FFFBEB'
                                : '#ECFDF5',
                            color: esFaltante
                              ? '#B91C1C'
                              : porVencer
                                ? '#B45309'
                                : '#047857',
                          }}
                        >
                          {item.fecha_caducidad ? formatearFechaCorta(item.fecha_caducidad) : 'Sin lote'}
                        </span>
                        {dias !== null && (
                          <div style={{ fontSize: 11, color: porVencer ? '#B45309' : 'var(--erp-text-muted)', marginTop: 3 }}>
                            {dias > 0 ? `Vence en ${dias} días` : 'Caducidad vencida'}
                          </div>
                        )}
                      </td>

                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--erp-uva)', fontSize: 13 }}>
                          {item.ubicacion_anaquel}
                        </div>
                      </td>

                      <td>
                        <code
                          style={{
                            background: esFaltante ? '#FEF2F2' : '#F4EEFA',
                            color: esFaltante ? '#B91C1C' : 'var(--erp-uva)',
                            padding: '4px 8px',
                            borderRadius: 6,
                            fontSize: 12,
                            fontWeight: 700,
                          }}
                        >
                          {item.numero_lote}
                        </code>
                      </td>

                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13 }}>
                          {item.nombre_producto}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                          Código: {item.codigo_barras}
                          {item.presentacion ? ` · ${item.presentacion}` : ''}
                        </div>
                      </td>

                      <td>
                        <button
                          type="button"
                          onClick={() => {
                            const ped = pedidos.find((p) => p.id_pedido === item.id_pedido);
                            if (ped) abrirMesaEmpaque(ped);
                          }}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <div style={{ fontWeight: 800, color: 'var(--marca)', fontSize: 13 }}>
                            {item.folio}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                            {item.turno_corte === 'mismo_dia' ? 'Corte hoy' : 'Turno siguiente'} ·{' '}
                            {item.cliente_nombre}
                          </div>
                        </button>
                      </td>

                      <td style={{ textAlign: 'right' }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            minWidth: 42,
                            padding: '4px 10px',
                            borderRadius: 999,
                            background: esFaltante ? '#FEF2F2' : '#F4EEFA',
                            color: esFaltante ? '#B91C1C' : 'var(--erp-uva)',
                            fontWeight: 800,
                            fontSize: 14,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {item.cantidad_recolectar}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* 5. DRAWER CORPORATIVO: MESA DE EMPAQUE Y VALIDACIÓN PEPS */}
      {pedidoActivo &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawer ? 'cerrando' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) cerrarMesaEmpaque();
            }}
          >
            <aside
              className="erp-drawer erp-drawer--wide erp-drawer--uva"
              role="dialog"
              aria-modal="true"
              aria-label="Mesa de empaque PEPS"
            >
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Mesa de Empaque · Almacén 2 Norte</span>
                  <h3 className="erp-drawer__title">{pedidoActivo.folio}</h3>
                </div>
                <button
                  type="button"
                  onClick={cerrarMesaEmpaque}
                  className="cerrar"
                  aria-label="Cerrar mesa de empaque"
                >
                  ✕
                </button>
              </header>

              <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                {/* SECCIÓN 01: RESUMEN DEL PEDIDO Y ETIQUETA */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">01</span>
                    <span className="erp-form-section__title">Destino y despacho</span>
                  </div>

                  <div
                    style={{
                      background: '#FAF7FC',
                      border: '1px solid var(--linea)',
                      borderRadius: 14,
                      padding: 14,
                      display: 'grid',
                      gap: 12,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div className="erp-user-avatar">{obtenerIniciales(pedidoActivo.cliente_nombre)}</div>
                        <div>
                          <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 14.5 }}>
                            {pedidoActivo.cliente_nombre || 'Cliente Web'}
                          </div>
                          <div style={{ fontSize: 12.5, color: 'var(--erp-text-muted)' }}>
                            {pedidoActivo.cliente_telefono || 'Sin teléfono'} ·{' '}
                            {pedidoActivo.turno_efectivo === 'mismo_dia'
                              ? 'Corte de hoy (< 4:30 PM)'
                              : 'Turno siguiente (> 4:30 PM)'}
                          </div>
                        </div>
                      </div>

                      <span
                        className="erp-badge"
                        style={{
                          background: (ESTADOS_SURTIDO_META[pedidoActivo.estado_pedido] || ESTADOS_SURTIDO_META.recibido).bg,
                          color: (ESTADOS_SURTIDO_META[pedidoActivo.estado_pedido] || ESTADOS_SURTIDO_META.recibido).color,
                        }}
                      >
                        <span
                          className="erp-badge__dot"
                          style={{
                            background: (ESTADOS_SURTIDO_META[pedidoActivo.estado_pedido] || ESTADOS_SURTIDO_META.recibido).dot,
                          }}
                        />
                        <span>
                          {(ESTADOS_SURTIDO_META[pedidoActivo.estado_pedido] || ESTADOS_SURTIDO_META.recibido).label}
                        </span>
                      </span>
                    </div>

                    <div style={{ fontSize: 13, color: 'var(--erp-text)', lineHeight: 1.5 }}>
                      <strong>{pedidoActivo.tipo_entrega === 'sucursal' ? 'Recolección:' : 'Envío:'}</strong>{' '}
                      {formatearDestinoPedido(pedidoActivo)}
                      {pedidoActivo.direccion_referencias && (
                        <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                          Referencias: {pedidoActivo.direccion_referencias}
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => imprimirEtiquetaDespacho(pedidoActivo)}
                        className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                      >
                        <ErpIcon name="qrcode" size={14} />
                        <span>Imprimir Etiqueta de Despacho (QR)</span>
                      </button>

                      {pedidoActivo.estado_pedido === 'recibido' && pedidoActivo.habilitado_surtido && (
                        <button
                          type="button"
                          disabled={procesando}
                          onClick={() => iniciarSurtidoPedido(pedidoActivo)}
                          className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                        >
                          <ErpIcon name="box" size={14} />
                          <span>Pasar a en surtido</span>
                        </button>
                      )}
                    </div>
                  </div>
                </section>

                {/* ALERTAS DE BLOQUEO SI APLICA */}
                {!pedidoActivo.habilitado_surtido && (
                  <ErpAlerta variante="alerta" titulo="Pago pendiente por conciliar">
                    Este pedido no tiene pago confirmado aún. Concilia el comprobante en Pedidos y Pagos Web antes de empacar y descontar inventario.
                  </ErpAlerta>
                )}

                {pedidoActivo.estado_pedido !== 'listo_recoger' && pedidoActivo.tiene_faltante_peps && (
                  <ErpAlerta variante="error" titulo="Stock insuficiente en lotes PEPS activos">
                    Al menos una partida excede las unidades disponibles en Almacén 2 Norte. Registra la entrada del nuevo lote en Almacén 2 Norte antes de confirmar el empaque.
                  </ErpAlerta>
                )}

                {/* SECCIÓN 02: PARTIDAS Y ASIGNACIÓN PEPS */}
                <section className="erp-form-section">
                  <div
                    className="erp-form-section__head"
                    style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span className="erp-form-section__num">02</span>
                      <span className="erp-form-section__title">
                        Verificación PEPS ({partidasVerificadasCount}/{totalPartidasActivas})
                      </span>
                    </div>

                    {pedidoActivo.estado_pedido !== 'listo_recoger' && totalPartidasActivas > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const todos = {};
                          for (const p of pedidoActivo.partidas || []) todos[p.id_detalle] = true;
                          setVerificados(todos);
                        }}
                        className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                      >
                        Marcar todas
                      </button>
                    )}
                  </div>

                  {/* Barra de escaneo rápido USB / Cámara */}
                  {pedidoActivo.estado_pedido !== 'listo_recoger' && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        className="erp-input"
                        style={{ flex: '1 1 220px' }}
                        value={codigoEscaneo}
                        onChange={(e) => setCodigoEscaneo(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            verificarCodigoEnMesa(codigoEscaneo);
                          }
                        }}
                        placeholder="Escanea código de barras o número de lote y presiona Enter..."
                      />
                      <button
                        type="button"
                        onClick={() => verificarCodigoEnMesa(codigoEscaneo)}
                        className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                      >
                        <ErpIcon name="check" size={14} />
                        <span>Validar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setEscanerAbierto(true)}
                        className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                      >
                        <ErpIcon name="camera" size={14} />
                        <span>Cámara</span>
                      </button>
                    </div>
                  )}

                  {/* Lista de partidas */}
                  <div style={{ display: 'grid', gap: 10 }}>
                    {(pedidoActivo.partidas || []).map((part) => {
                      const asig = part.asignacion_peps || {};
                      const estaVerificada = Boolean(verificados[part.id_detalle]);

                      return (
                        <div
                          key={part.id_detalle}
                          style={{
                            border: `1.5px solid ${
                              !asig.stock_suficiente && !part.lote_asignado
                                ? '#FCA5A5'
                                : estaVerificada
                                  ? '#86EFAC'
                                  : 'var(--linea)'
                            }`,
                            background: estaVerificada ? '#F0FDF4' : '#FFFFFF',
                            borderRadius: 12,
                            padding: 12,
                            display: 'grid',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                            <div>
                              <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 13.5 }}>
                                {part.cantidad}× {part.nombre_producto}
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                                {part.presentacion ? `${part.presentacion} · ` : ''}
                                Código: {part.codigo_barras || '—'}
                              </div>
                            </div>

                            {pedidoActivo.estado_pedido !== 'listo_recoger' && (
                              <button
                                type="button"
                                onClick={() =>
                                  setVerificados((prev) => ({
                                    ...prev,
                                    [part.id_detalle]: !prev[part.id_detalle],
                                  }))
                                }
                                className={`erp-btn erp-btn--sm erp-btn--pill ${
                                  estaVerificada ? 'erp-btn--primario' : 'erp-btn--secundario'
                                }`}
                              >
                                <ErpIcon name="check" size={13} />
                                <span>{estaVerificada ? 'Verificado' : 'Verificar'}</span>
                              </button>
                            )}
                          </div>

                          {/* Lotes asignados o sugeridos */}
                          {part.lote_asignado ? (
                            <div style={{ fontSize: 12, color: '#047857', fontWeight: 700 }}>
                              Lote descontado: {part.lote_asignado}
                            </div>
                          ) : asig.lotes_sugeridos?.length > 0 ? (
                            <div style={{ display: 'grid', gap: 6 }}>
                              {asig.lotes_sugeridos.map((ls) => (
                                <div
                                  key={ls.id_lote}
                                  style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    gap: 8,
                                    flexWrap: 'wrap',
                                    background: '#FAF7FC',
                                    border: '1px solid var(--linea)',
                                    borderRadius: 8,
                                    padding: '6px 10px',
                                    fontSize: 12,
                                  }}
                                >
                                  <div>
                                    <strong style={{ color: 'var(--erp-uva)' }}>{ls.numero_lote}</strong> · Caduca:{' '}
                                    <strong>{formatearFechaCorta(ls.fecha_caducidad)}</strong> · Anaquel:{' '}
                                    <strong>{ls.ubicacion_anaquel}</strong> · Tomar:{' '}
                                    <strong style={{ color: 'var(--marca)' }}>{ls.cantidad_tomar} pza(s)</strong>
                                  </div>

                                  {pedidoActivo.estado_pedido !== 'listo_recoger' && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setLoteMermaObjetivo(ls);
                                        setMotivoMerma('');
                                      }}
                                      style={{
                                        background: 'none',
                                        border: 'none',
                                        color: '#B91C1C',
                                        fontWeight: 700,
                                        fontSize: 11.5,
                                        cursor: 'pointer',
                                        padding: '2px 4px',
                                      }}
                                    >
                                      Reportar merma
                                    </button>
                                  )}
                                </div>
                              ))}
                              {asig.faltante > 0 && (
                                <div style={{ fontSize: 12, color: '#B91C1C', fontWeight: 700 }}>
                                  Faltan {asig.faltante} unidad(es) en lotes PEPS activos.
                                </div>
                              )}
                            </div>
                          ) : asig.respaldo_stock_general ? (
                            <div style={{ fontSize: 12, color: '#B45309' }}>
                              Sin lote PEPS registrado; se descontará del stock general ({part.stock_web_actual} disp.).
                            </div>
                          ) : (
                            <div style={{ fontSize: 12, color: '#B91C1C', fontWeight: 700 }}>
                              Sin existencias disponibles para surtir esta partida.
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Formulario inline para reportar merma en anaquel */}
                  {loteMermaObjetivo && (
                    <div
                      style={{
                        border: '1.5px solid #FCA5A5',
                        background: '#FEF2F2',
                        borderRadius: 12,
                        padding: 12,
                        display: 'grid',
                        gap: 8,
                      }}
                    >
                      <div style={{ fontWeight: 800, color: '#991B1B', fontSize: 13 }}>
                        Bloquear lote {loteMermaObjetivo.numero_lote} por merma o daño físico
                      </div>
                      <div style={{ fontSize: 12, color: '#7F1D1D' }}>
                        El lote quedará bloqueado con 0 unidades disponibles y SIGE Candy asignará automáticamente el siguiente lote PEPS vigente.
                      </div>
                      <input
                        type="text"
                        className="erp-input"
                        value={motivoMerma}
                        onChange={(e) => setMotivoMerma(e.target.value)}
                        placeholder="Ej. Empaque roto / producto derretido en anaquel..."
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => {
                            setLoteMermaObjetivo(null);
                            setMotivoMerma('');
                          }}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          disabled={procesando}
                          onClick={confirmarReporteMerma}
                          className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                          style={{ background: '#B91C1C', borderColor: '#B91C1C' }}
                        >
                          {procesando ? 'Bloqueando...' : 'Bloquear lote y recalcular PEPS'}
                        </button>
                      </div>
                    </div>
                  )}
                </section>

                {/* SECCIÓN 03: SELLADO INVIOLABLE Y CONFIRMACIÓN */}
                {pedidoActivo.estado_pedido !== 'listo_recoger' ? (
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">03</span>
                      <span className="erp-form-section__title">Sellado inviolable y despacho</span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: 12 }}>
                      <div>
                        <label className="erp-label" htmlFor="surtido-bultos">
                          No. de bultos
                        </label>
                        <input
                          id="surtido-bultos"
                          type="number"
                          min={1}
                          max={99}
                          className="erp-input"
                          value={bultos}
                          onChange={(e) => setBultos(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="erp-label" htmlFor="surtido-obs">
                          Observaciones de empaque (opcional)
                        </label>
                        <input
                          id="surtido-obs"
                          type="text"
                          className="erp-input"
                          value={observacionesEmpaque}
                          onChange={(e) => setObservacionesEmpaque(e.target.value)}
                          placeholder="Ej. Caja con protección térmica para chocolates..."
                        />
                      </div>
                    </div>

                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '10px 12px',
                        borderRadius: 12,
                        border: `1.5px solid ${selloInviolable ? '#10B981' : 'var(--linea)'}`,
                        background: selloInviolable ? '#ECFDF5' : '#FAF7FC',
                        cursor: 'pointer',
                        fontWeight: 700,
                        fontSize: 13,
                        color: 'var(--erp-uva)',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selloInviolable}
                        onChange={(e) => setSelloInviolable(e.target.checked)}
                        style={{ width: 17, height: 17, accentColor: '#EC008C' }}
                      />
                      <span>Paquete sellado con cinta inviolable Dulcerías Candy</span>
                    </label>
                  </section>
                ) : (
                  <ErpAlerta variante="exito" titulo="Pedido empacado y listo para despacho">
                    {pedidoActivo.observaciones_entrega ||
                      'Las existencias PEPS ya fueron descontadas y el paquete está listo para entrega.'}
                  </ErpAlerta>
                )}
              </div>

              <footer className="erp-drawer__foot">
                <button
                  type="button"
                  onClick={cerrarMesaEmpaque}
                  className="erp-btn erp-btn--secundario erp-btn--pill"
                >
                  Cerrar
                </button>

                {pedidoActivo.estado_pedido !== 'listo_recoger' ? (
                  <button
                    type="button"
                    disabled={
                      procesando ||
                      !selloInviolable ||
                      !pedidoActivo.habilitado_surtido ||
                      pedidoActivo.tiene_faltante_peps
                    }
                    onClick={confirmarEmpaquePeps}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>
                      {procesando ? 'Descontando PEPS...' : 'Confirmar empaque y descontar PEPS'}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => imprimirEtiquetaDespacho(pedidoActivo)}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="qrcode" size={15} />
                    <span>Imprimir Etiqueta de Despacho</span>
                  </button>
                )}
              </footer>
            </aside>
          </div>,
          document.body
        )}

      {/* 6. MODAL ESCÁNER DE CÓDIGOS (CÁMARA / PISTOLA USB) */}
      <ErpQrScanner
        abierto={escanerAbierto}
        onCerrar={() => setEscanerAbierto(false)}
        onDetectado={(codigo) => {
          setEscanerAbierto(false);
          verificarCodigoEnMesa(codigo);
        }}
        titulo={
          pedidoActivo
            ? `Escanear artículo o lote · ${pedidoActivo.folio}`
            : 'Escáner de Almacén 2 Norte'
        }
        subtitulo="Apunta la cámara al código del producto o etiqueta del lote PEPS para marcar la partida como verificada."
      />
    </div>
  );
}
