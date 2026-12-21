'use client';

/**
 * @module src/app/(erp)/pedidos-web/page.jsx
 * @description Módulo operativo **Pedidos y Pagos Web** de **SIGE Candy** (`CUB_03` / `RN_03_03`).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Disponible exclusivamente para roles `'admin'` y `'asesor_crm'`.
 *
 * Capacidades operativas:
 * - Monitor ejecutivo de todos los pedidos web (`tbl_pedidos` + `tbl_detalle_pedidos`), tanto
 *   **Envío a domicilio (Puebla)** como **Click & Collect en sucursal**.
 * - Conciliación de pagos (`Tarjeta`, `SPEI`, `Efectivo en sucursal`, `Saldo a Favor`) con
 *   confirmación en 1 clic de transferencias SPEI o pagos pendientes.
 * - Seguimiento de turno de corte operativo Puebla (**4:30 PM / 16:30 hrs**).
 * - Cancelación controlada bajo **política cero efectivo (`RN_03_03`)**, abonando automáticamente
 *   el importe cubierto a `tbl_clientes.saldo_a_favor` y actualizando en tiempo real sin F5.
 * - Exportación CSV para conciliación y soporte de salto directo desde `Ctrl + K` (`?ver=<id>`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import {
  CANAL_SYNC_CUENTA_CLIENTE,
  publicarPingCuentaCliente,
} from '@/lib/ecommerce/notificacionesTienda';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpAlerta from '@/components/erp/ErpAlerta';
import ErpAbejitaIcon from '@/components/erp/ErpAbejitaIcon';

/* ─────────── CATÁLOGOS VISUALES Y UTILIDADES ─────────── */

const ESTADOS_META = {
  recibido: { label: 'Recibido', bg: '#F4EEFA', color: '#3C1053', dot: '#5B21B6' },
  en_surtido: { label: 'En surtido', bg: '#FFFBEB', color: '#B45309', dot: '#D97706' },
  listo_recoger: { label: 'Listo / En ruta', bg: '#EFF6FF', color: '#1D4ED8', dot: '#2563EB' },
  entregado: { label: 'Entregado', bg: '#ECFDF5', color: '#047857', dot: '#10B981' },
  cancelado: { label: 'Cancelado', bg: '#FEF2F2', color: '#B91C1C', dot: '#EF4444' },
};

const METODO_LABEL = {
  tarjeta: 'Tarjeta',
  spei: 'Transferencia SPEI',
  efectivo: 'Efectivo en sucursal',
  saldo_a_favor: 'Saldo a Favor',
};

function dineroMX(n) {
  return (
    '$' +
    Number(n || 0).toLocaleString('es-MX', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

function fechaCorta(iso) {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Mexico_City',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return String(iso).slice(0, 16);
  }
}

function obtenerIniciales(nombre) {
  const partes = String(nombre || '').trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return '?';
  if (partes.length === 1) return partes[0].charAt(0).toUpperCase();
  return `${partes[0].charAt(0)}${partes[1].charAt(0)}`.toUpperCase();
}

function enlaceWhatsApp(telefono, mensaje) {
  const digitos = String(telefono || '').replace(/\D/g, '');
  const conLada = digitos.length === 10 ? `52${digitos}` : digitos;
  return `https://wa.me/${conLada}?text=${encodeURIComponent(mensaje)}`;
}

/* ─────────── COMPONENTE PRINCIPAL: PEDIDOS Y PAGOS WEB ─────────── */

/**
 * Pantalla corporativa **Pedidos y Pagos Web** de SIGE Candy.
 *
 * @returns {JSX.Element} Interfaz administrativa de pedidos y conciliación de pagos.
 */
export default function PedidosWebPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const seqRef = useRef(0);

  const [pedidos, setPedidos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [errorGeneral, setErrorGeneral] = useState('');

  // Filtros
  const [busqueda, setBusqueda] = useState('');
  const [filtroEntrega, setFiltroEntrega] = useState('todos');
  const [filtroEstado, setFiltroEstado] = useState('todos');
  const [filtroPago, setFiltroPago] = useState('todos');

  // Drawer de detalle y gestión
  const [pedidoActivo, setPedidoActivo] = useState(null);
  const [cerrandoDrawer, setCerrandoDrawer] = useState(false);
  const [estadoEdit, setEstadoEdit] = useState('recibido');
  const [obsEdit, setObsEdit] = useState('');
  const [mostrarCancelacion, setMostrarCancelacion] = useState(false);
  const [motivoCancelacion, setMotivoCancelacion] = useState('');
  const [procesando, setProcesando] = useState(false);

  const obtenerHeadersAuth = useCallback(async () => {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (session?.access_token) {
      return { Authorization: `Bearer ${session.access_token}` };
    }

    try {
      const sesionLocal = JSON.parse(localStorage.getItem('candy_erp_sesion') || 'null');
      if (sesionLocal?.rol === 'admin' && sesionLocal?.correo) {
        return { 'x-erp-demo-admin': sesionLocal.correo };
      }
    } catch {}

    return null;
  }, [supabase]);

  const cargarPedidos = useCallback(
    async ({ silencioso = false } = {}) => {
      const miSeq = ++seqRef.current;
      if (!silencioso) {
        setCargando(true);
        setErrorGeneral('');
      }

      try {
        const headers = await obtenerHeadersAuth();
        if (miSeq !== seqRef.current) return;
        if (!headers) {
          if (!silencioso) {
            setErrorGeneral('No se detectó sesión corporativa activa en SIGE Candy.');
            setCargando(false);
          }
          return;
        }

        const res = await fetch('/api/admin/pedidos', {
          headers,
          cache: 'no-store',
        });
        const data = await res.json();
        if (miSeq !== seqRef.current) return;

        if (!res.ok) {
          throw new Error(data.error || 'No se pudieron cargar los pedidos web.');
        }

        const lista = data.pedidos || [];
        setPedidos(lista);
        setPedidoActivo((prev) =>
          prev ? lista.find((p) => p.id_pedido === prev.id_pedido) || prev : null
        );
      } catch (err) {
        if (!silencioso) setErrorGeneral(err.message);
      } finally {
        if (miSeq === seqRef.current) setCargando(false);
      }
    },
    [obtenerHeadersAuth]
  );

  // RBAC + carga inicial + Realtime + BroadcastChannel + foco
  useEffect(() => {
    const sesionGuardada = localStorage.getItem('candy_erp_sesion');
    if (sesionGuardada) {
      try {
        const parsed = JSON.parse(sesionGuardada);
        if (!['admin', 'asesor_crm'].includes(parsed.rol)) {
          router.replace('/inicio');
          return undefined;
        }
      } catch {
        router.replace('/login');
        return undefined;
      }
    }

    const timerInit = setTimeout(() => {
      cargarPedidos();
    }, 0);

    let timer = null;
    let canalBroadcast = null;
    let ultimoSyncFoco = 0;

    const disparar = (inmediato = false) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(
        () => cargarPedidos({ silencioso: true }),
        inmediato ? 70 : 180
      );
    };

    const canal = supabase
      .channel('sige-pedidos-web-vivo')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_pedidos' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_movimientos_saldo' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_facturas_clientes' }, () => disparar())
      .subscribe();

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        canalBroadcast = new BroadcastChannel(CANAL_SYNC_CUENTA_CLIENTE);
        canalBroadcast.onmessage = () => disparar(true);
      }
    } catch {}

    const alRetomarFoco = () => {
      if (document.visibilityState !== 'visible') return;
      const ahora = Date.now();
      if (ahora - ultimoSyncFoco < 2000) return;
      ultimoSyncFoco = ahora;
      disparar(true);
    };

    document.addEventListener('visibilitychange', alRetomarFoco);
    window.addEventListener('focus', alRetomarFoco);

    return () => {
      clearTimeout(timerInit);
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', alRetomarFoco);
      window.removeEventListener('focus', alRetomarFoco);
      try {
        canalBroadcast?.close();
      } catch {}
      supabase.removeChannel(canal);
    };
  }, [router, supabase, cargarPedidos]);

  const abrirDrawerPedido = useCallback((ped) => {
    setCerrandoDrawer(false);
    setPedidoActivo(ped);
    setEstadoEdit(ped.estado_pedido || 'recibido');
    setObsEdit(ped.observaciones_entrega || '');
    setMostrarCancelacion(false);
    setMotivoCancelacion('');
  }, []);

  const cerrarDrawer = useCallback(() => {
    if (cerrandoDrawer || procesando) return;
    setCerrandoDrawer(true);
    setTimeout(() => {
      setPedidoActivo(null);
      setCerrandoDrawer(false);
    }, 200);
  }, [cerrandoDrawer, procesando]);

  // Deep link Ctrl + K (?ver=<id_pedido> o sige-ver-registro)
  useEffect(() => {
    if (cargando || typeof window === 'undefined') return undefined;

    const abrirPorId = (verId) => {
      if (!verId) return;
      const encontrado = pedidos.find(
        (p) =>
          String(p.id_pedido) === String(verId) ||
          String(p.folio || '').toUpperCase() === String(verId).toUpperCase()
      );
      if (encontrado) abrirDrawerPedido(encontrado);
      router.replace('/pedidos-web', { scroll: false });
    };

    const raf = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.search);
      const ver = params.get('ver');
      if (ver) abrirPorId(ver);
    });

    const alEvento = (e) => {
      if (e.detail?.ruta === '/pedidos-web' && e.detail?.ver) {
        abrirPorId(e.detail.ver);
      }
    };

    window.addEventListener('sige-ver-registro', alEvento);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('sige-ver-registro', alEvento);
    };
  }, [cargando, pedidos, abrirDrawerPedido, router]);

  useEffect(() => {
    if (!pedidoActivo) {
      document.body.style.overflow = '';
      return undefined;
    }
    document.body.style.overflow = 'hidden';
    const alEscape = (e) => {
      if (e.key === 'Escape') cerrarDrawer();
    };
    document.addEventListener('keydown', alEscape);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', alEscape);
    };
  }, [pedidoActivo, cerrarDrawer]);

  async function ejecutarAccion(accion, payloadExtra = {}, objetivo = null) {
    const ped = objetivo || pedidoActivo;
    if (!ped) return;
    setProcesando(true);

    try {
      const headers = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/pedidos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(headers || {}) },
        body: JSON.stringify({
          accion,
          id_pedido: ped.id_pedido,
          ...payloadExtra,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo actualizar el pedido.');

      notificarExito('Pedido actualizado', data.mensaje);

      if (data.id_cliente || ped.id_cliente) {
        publicarPingCuentaCliente(
          data.id_cliente || ped.id_cliente,
          accion === 'cancelar_con_saldo' ? 'saldo' : 'pedido'
        );
      }

      await cargarPedidos({ silencioso: true });

      if (accion === 'cancelar_con_saldo') {
        setMostrarCancelacion(false);
        setMotivoCancelacion('');
      }
    } catch (err) {
      notificarError('No se pudo procesar', err.message);
    } finally {
      setProcesando(false);
    }
  }

  /* ─────────── KPIs, FILTROS Y EXPORTACIÓN CSV ─────────── */

  const kpis = useMemo(() => {
    const activos = pedidos.filter((p) => ['recibido', 'en_surtido', 'listo_recoger'].includes(p.estado_pedido)).length;
    const pendientesPago = pedidos.filter((p) => p.estado_pedido !== 'cancelado' && p.estado_pago !== 'pagado').length;
    const entregados = pedidos.filter((p) => p.estado_pedido === 'entregado').length;
    const volumen = pedidos
      .filter((p) => p.estado_pedido !== 'cancelado')
      .reduce((acc, p) => acc + Number(p.monto_total_cubierto || 0), 0);
    return { activos, pendientesPago, entregados, volumen };
  }, [pedidos]);

  const pedidosFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return pedidos.filter((p) => {
      if (filtroEntrega !== 'todos' && p.tipo_entrega !== filtroEntrega) return false;
      if (filtroEstado === 'activos' && !['recibido', 'en_surtido', 'listo_recoger'].includes(p.estado_pedido)) return false;
      if (filtroEstado !== 'todos' && filtroEstado !== 'activos' && p.estado_pedido !== filtroEstado) return false;
      if (filtroPago === 'pagado' && p.estado_pago !== 'pagado') return false;
      if (filtroPago === 'pendiente' && (p.estado_pago === 'pagado' || p.estado_pedido === 'cancelado')) return false;

      if (q) {
        const txt = [
          p.folio,
          p.codigo_qr,
          p.cliente_nombre,
          p.cliente_telefono,
          p.cliente_correo,
          p.sucursal_recoleccion,
          p.direccion_colonia,
          p.direccion_cp,
        ]
          .join(' ')
          .toLowerCase();
        if (!txt.includes(q)) return false;
      }
      return true;
    });
  }, [pedidos, busqueda, filtroEntrega, filtroEstado, filtroPago]);

  const hayFiltrosActivos =
    Boolean(busqueda.trim()) ||
    filtroEntrega !== 'todos' ||
    filtroEstado !== 'todos' ||
    filtroPago !== 'todos';

  function limpiarFiltros() {
    setBusqueda('');
    setFiltroEntrega('todos');
    setFiltroEstado('todos');
    setFiltroPago('todos');
  }

  function exportarCsv() {
    const cabeceras = [
      'Folio',
      'Fecha',
      'Cliente',
      'Telefono',
      'Correo',
      'Tipo Entrega',
      'Destino',
      'Metodo Pago',
      'Estado Pago',
      'Estado Pedido',
      'Saldo Aplicado MXN',
      'Total Cobrado MXN',
      'Importe Total MXN',
      'CFDI',
    ];
    const filas = pedidosFiltrados.map((p) => [
      p.folio,
      fechaCorta(p.fecha_pedido),
      p.cliente_nombre,
      p.cliente_telefono,
      p.cliente_correo,
      p.tipo_entrega === 'sucursal' ? 'Click & Collect' : 'Domicilio',
      p.tipo_entrega === 'sucursal'
        ? p.sucursal_recoleccion || ''
        : `${p.direccion_calle || ''} ${p.direccion_colonia || ''} CP ${p.direccion_cp || ''}`.trim(),
      METODO_LABEL[p.metodo_pago] || p.metodo_pago,
      p.estado_pago,
      p.estado_pedido,
      Number(p.saldo_aplicado || 0).toFixed(2),
      Number(p.total || 0).toFixed(2),
      Number(p.monto_total_cubierto || 0).toFixed(2),
      p.factura_vigente?.folio_fiscal || '',
    ]);

    const csv = [cabeceras, ...filas]
      .map((row) => row.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pedidos_web_sige_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notificarExito('Exportación lista', `Se descargaron ${pedidosFiltrados.length} pedidos en CSV.`);
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* Encabezado ejecutivo corporativo */}
      <div className="erp-page-header erp-users-header erp-anim-1" style={{ alignItems: 'flex-end', gap: 14 }}>
        <div>
          <h1 className="erp-page-title erp-users-title">Pedidos y Pagos Web</h1>
          <p className="erp-page-subtitle erp-users-subtitle">
            Supervisa órdenes de domicilio y sucursal, concilia pagos SPEI o mostrador y gestiona cancelaciones bajo política cero efectivo.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={pedidosFiltrados.length === 0}
            onClick={exportarCsv}
            className="erp-btn erp-btn--secundario erp-btn--pill"
          >
            <ErpIcon name="download" size={15} />
            <span>Exportar CSV</span>
          </button>
        </div>
      </div>

      {errorGeneral && (
        <ErpAlerta variante="error" banner titulo="No se pudieron cargar los pedidos web">
          {errorGeneral}
        </ErpAlerta>
      )}

      {/* 4 Tarjetas KPI ejecutivas clicables */}
      <div className="erp-user-kpi-grid erp-anim-2">
        <button
          type="button"
          onClick={() => setFiltroEstado((prev) => (prev === 'activos' ? 'todos' : 'activos'))}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            filtroEstado === 'activos' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Pedidos activos</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--uva" aria-hidden="true">
              <ErpIcon name="truck" size={16} />
            </span>
          </div>
          <div className={`erp-user-kpi__value ${kpis.activos === 0 ? 'erp-user-kpi__value--neutro' : ''}`}>
            {kpis.activos}
          </div>
          <span className="erp-user-kpi__meta">Recibidos, surtido y listos</span>
        </button>

        <button
          type="button"
          onClick={() => setFiltroPago((prev) => (prev === 'pendiente' ? 'todos' : 'pendiente'))}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            filtroPago === 'pendiente' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Pagos pendientes</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--alerta" aria-hidden="true">
              <ErpIcon name="clock" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.pendientesPago > 0 ? 'erp-user-kpi__value--alerta' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.pendientesPago}
          </div>
          <span className="erp-user-kpi__meta">SPEI o efectivo por conciliar</span>
        </button>

        <button
          type="button"
          onClick={() => setFiltroEstado((prev) => (prev === 'entregado' ? 'todos' : 'entregado'))}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            filtroEstado === 'entregado' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Entregados</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--exito" aria-hidden="true">
              <ErpIcon name="check" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.entregados > 0 ? 'erp-user-kpi__value--exito' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.entregados}
          </div>
          <span className="erp-user-kpi__meta">Completados exitosamente</span>
        </button>

        <button
          type="button"
          onClick={limpiarFiltros}
          className="erp-user-kpi erp-user-kpi--clickable"
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Volumen vendido</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--baja" aria-hidden="true">
              <ErpIcon name="wallet" size={16} />
            </span>
          </div>
          <div className={`erp-user-kpi__value ${kpis.volumen === 0 ? 'erp-user-kpi__value--neutro' : ''}`}>
            {dineroMX(kpis.volumen)}
          </div>
          <span className="erp-user-kpi__meta">Pedidos vigentes (incluye saldo)</span>
        </button>
      </div>

      {/* Aviso automático cuando existen pagos por conciliar */}
      {kpis.pendientesPago > 0 && (
        <ErpAlerta
          variante="alerta"
          banner
          titulo={
            kpis.pendientesPago === 1
              ? '1 pedido web tiene pago pendiente de conciliación'
              : `${kpis.pendientesPago} pedidos web tienen pago pendiente de conciliación`
          }
          acciones={
            <button
              type="button"
              onClick={() => setFiltroPago((prev) => (prev === 'pendiente' ? 'todos' : 'pendiente'))}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-user-lock-banner__btn"
            >
              {filtroPago === 'pendiente' ? 'Ver todos' : 'Filtrar pendientes'}
            </button>
          }
        >
          Valida el comprobante SPEI o cobro en caja antes de liberar el pedido a surtido o entrega en mostrador.
        </ErpAlerta>
      )}

      {/* Barra corporativa de búsqueda y filtros */}
      <div className="erp-workbar erp-workbar--users erp-anim-3" style={{ marginBottom: 0 }}>
        <div className="erp-workbar__filters" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, flexWrap: 'wrap', minWidth: 260 }}>
            <div className="erp-workbar__search erp-users-search" style={{ maxWidth: 340 }}>
              <input
                type="text"
                className="erp-input erp-users-search__input"
                style={{ paddingRight: busqueda ? 34 : 14 }}
                placeholder="Buscar folio, cliente, tel., colonia o CP..."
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
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </div>

            <div className="erp-workbar__select" style={{ width: 195 }}>
              <ErpSelect
                compact
                value={filtroEntrega}
                onChange={setFiltroEntrega}
                searchable={false}
                options={[
                  { value: 'todos', label: 'Toda entrega', badge: pedidos.length },
                  {
                    value: 'domicilio',
                    label: 'Envío a domicilio',
                    badge: pedidos.filter((p) => p.tipo_entrega === 'domicilio').length,
                  },
                  {
                    value: 'sucursal',
                    label: 'Click & Collect',
                    badge: pedidos.filter((p) => p.tipo_entrega === 'sucursal').length,
                  },
                ]}
              />
            </div>

            <div className="erp-workbar__select" style={{ width: 195 }}>
              <ErpSelect
                compact
                value={filtroEstado}
                onChange={setFiltroEstado}
                searchable={false}
                options={[
                  { value: 'todos', label: 'Todos los estados', badge: pedidos.length },
                  { value: 'activos', label: 'Activos', badge: kpis.activos },
                  { value: 'recibido', label: 'Recibido', badge: pedidos.filter((p) => p.estado_pedido === 'recibido').length },
                  { value: 'en_surtido', label: 'En surtido', badge: pedidos.filter((p) => p.estado_pedido === 'en_surtido').length },
                  { value: 'listo_recoger', label: 'Listo / En ruta', badge: pedidos.filter((p) => p.estado_pedido === 'listo_recoger').length },
                  { value: 'entregado', label: 'Entregado', badge: kpis.entregados },
                  { value: 'cancelado', label: 'Cancelado', badge: pedidos.filter((p) => p.estado_pedido === 'cancelado').length },
                ]}
              />
            </div>

            <div className="erp-workbar__select" style={{ width: 185 }}>
              <ErpSelect
                compact
                value={filtroPago}
                onChange={setFiltroPago}
                searchable={false}
                options={[
                  { value: 'todos', label: 'Todo pago' },
                  { value: 'pagado', label: 'Pagados', badge: pedidos.filter((p) => p.estado_pago === 'pagado').length },
                  { value: 'pendiente', label: 'Pendientes', badge: kpis.pendientesPago },
                ]}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <span className="erp-users-count-pill">
              {pedidosFiltrados.length} {pedidosFiltrados.length === 1 ? 'pedido' : 'pedidos'}
            </span>
            <button
              type="button"
              onClick={() => cargarPedidos()}
              disabled={cargando}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
            >
              <ErpIcon name="refresh" size={14} className={cargando ? 'erp-spin' : ''} />
              <span>Actualizar</span>
            </button>
          </div>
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
              {filtroEntrega !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroEntrega('todos')}>
                  <span>Entrega: {filtroEntrega === 'sucursal' ? 'Click & Collect' : 'Domicilio'}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroEstado !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroEstado('todos')}>
                  <span>Estado: {ESTADOS_META[filtroEstado]?.label || 'Activos'}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroPago !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroPago('todos')}>
                  <span>Pago: {filtroPago === 'pagado' ? 'Pagados' : 'Pendientes'}</span>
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

      {/* Tabla corporativa .erp-tabla--users */}
      <div
        key={`ped-tabla-${filtroEntrega}-${filtroEstado}-${filtroPago}`}
        className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch"
      >
        <table className="erp-tabla erp-tabla--users">
          <thead>
            <tr>
              <th>Folio y Corte</th>
              <th>Cliente</th>
              <th>Entrega</th>
              <th>Pago e Importe</th>
              <th>Estatus</th>
              <th style={{ textAlign: 'right' }}>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {cargando ? (
              <tr>
                <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                  Cargando pedidos de la tienda en línea...
                </td>
              </tr>
            ) : pedidosFiltrados.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: 24, textAlign: 'center' }}>
                  <div className="erp-empty-bee">
                    <span className="erp-empty-bee__ico" aria-hidden="true">
                      <ErpAbejitaIcon variant="contorno" size={38} />
                    </span>
                    <span className="erp-empty-bee__title">No se encontraron pedidos en esta vista</span>
                    <span className="erp-empty-bee__desc">
                      Cada compra nueva realizada en la tienda en línea aparecerá aquí al instante sin recargar la página.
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
                const meta = ESTADOS_META[p.estado_pedido] || ESTADOS_META.recibido;
                const pagado = p.estado_pago === 'pagado';
                return (
                  <tr key={p.id_pedido} style={{ opacity: p.estado_pedido === 'cancelado' ? 0.68 : 1 }}>
                    <td>
                      <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}>
                        {p.folio}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                        {fechaCorta(p.fecha_pedido)} · {p.total_piezas} pza(s)
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--erp-text-muted)', marginTop: 1 }}>
                        {p.turno_surtido === 'mismo_dia' ? 'Mismo día (<16:30)' : 'Siguiente día hábil'}
                      </div>
                    </td>

                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div className="erp-user-avatar">{obtenerIniciales(p.cliente_nombre)}</div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13.5 }}>
                            {p.cliente_nombre}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                            {p.cliente_telefono || p.cliente_correo || '—'}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td>
                      <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 12.5 }}>
                        {p.tipo_entrega === 'sucursal' ? 'Click & Collect' : 'Envío a domicilio'}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {p.tipo_entrega === 'sucursal'
                          ? p.sucursal_recoleccion || 'Sucursal 2 Norte'
                          : [p.direccion_colonia, p.direccion_cp ? `CP ${p.direccion_cp}` : ''].filter(Boolean).join(' · ') || 'Puebla'}
                      </div>
                    </td>

                    <td style={{ whiteSpace: 'nowrap' }}>
                      <div style={{ fontWeight: 800, color: 'var(--erp-text)', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}>
                        {dineroMX(p.monto_total_cubierto)}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                        {METODO_LABEL[p.metodo_pago] || p.metodo_pago}
                        {Number(p.saldo_aplicado || 0) > 0 && ` · Saldo ${dineroMX(p.saldo_aplicado)}`}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 4 }}>
                        <span
                          className={`erp-badge erp-user-verif ${
                            pagado ? 'erp-user-verif--ok' : 'erp-user-verif--pending'
                          }`}
                        >
                          <ErpIcon name={pagado ? 'check' : 'clock'} size={11} />
                          <span>{pagado ? 'Pagado' : 'Pendiente'}</span>
                        </span>
                        {p.factura_vigente && (
                          <span className="erp-badge erp-user-verif erp-user-verif--info">
                            CFDI
                          </span>
                        )}
                      </div>
                    </td>

                    <td style={{ whiteSpace: 'nowrap' }}>
                      <span
                        className="erp-badge"
                        style={{ background: meta.bg, color: meta.color, fontWeight: 700 }}
                      >
                        <span className="erp-badge__dot" style={{ background: meta.dot }} />
                        <span>{meta.label}</span>
                      </span>
                    </td>

                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div className="erp-user-actions-row">
                        {!pagado && p.estado_pedido !== 'cancelado' && (
                          <button
                            type="button"
                            disabled={procesando}
                            onClick={() => ejecutarAccion('confirmar_pago', {}, p)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                          >
                            <ErpIcon name="check" size={13} />
                            <span>Confirmar pago</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => abrirDrawerPedido(p)}
                          className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill erp-btn-user-compact"
                        >
                          <ErpIcon name="eye" size={13} />
                          <span>Gestionar</span>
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

      {/* DRAWER CORPORATIVO DE GESTIÓN DE PEDIDO */}
      {pedidoActivo &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawer ? 'cerrando' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) cerrarDrawer();
            }}
          >
            <aside
              className={`erp-drawer erp-drawer--md ${
                pedidoActivo.estado_pedido === 'entregado'
                  ? 'erp-drawer--success'
                  : pedidoActivo.estado_pedido === 'cancelado'
                    ? 'erp-drawer--danger'
                    : 'erp-drawer--uva'
              }`}
              role="dialog"
              aria-modal="true"
            >
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Pedido Web · Conciliación y Seguimiento</span>
                  <h3 className="erp-drawer__title">{pedidoActivo.folio}</h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawer} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                {/* 01 — Cliente y entrega */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">01</span>
                    <span className="erp-form-section__title">Cliente y destino de entrega</span>
                  </div>

                  <div
                    style={{
                      padding: 14,
                      borderRadius: 14,
                      background: '#FAF8FC',
                      border: '1px solid #ECE7F2',
                      display: 'grid',
                      gap: 8,
                      fontSize: 13,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong style={{ color: 'var(--erp-text)', fontSize: 14.5 }}>{pedidoActivo.cliente_nombre}</strong>
                      <span
                        className="erp-badge"
                        style={{
                          background: (ESTADOS_META[pedidoActivo.estado_pedido] || ESTADOS_META.recibido).bg,
                          color: (ESTADOS_META[pedidoActivo.estado_pedido] || ESTADOS_META.recibido).color,
                        }}
                      >
                        {(ESTADOS_META[pedidoActivo.estado_pedido] || ESTADOS_META.recibido).label}
                      </span>
                    </div>
                    <div style={{ color: 'var(--erp-text-muted)', fontSize: 12.5 }}>
                      {pedidoActivo.cliente_correo} · Tel: {pedidoActivo.cliente_telefono || '—'}
                    </div>
                    <div style={{ color: 'var(--erp-text)', fontSize: 12.5 }}>
                      {pedidoActivo.tipo_entrega === 'sucursal' ? (
                        <>
                          <b>Click &amp; Collect:</b> {pedidoActivo.sucursal_recoleccion || 'Sucursal 2 Norte'} · QR:{' '}
                          <code>{pedidoActivo.codigo_qr}</code>
                        </>
                      ) : (
                        <>
                          <b>Domicilio:</b> {pedidoActivo.direccion_calle || ''}, {pedidoActivo.direccion_colonia || ''}, CP{' '}
                          {pedidoActivo.direccion_cp || '—'}
                          {pedidoActivo.direccion_referencias ? ` (${pedidoActivo.direccion_referencias})` : ''}
                        </>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                      {pedidoActivo.cliente_telefono && (
                        <a
                          href={enlaceWhatsApp(
                            pedidoActivo.cliente_telefono,
                            `¡Hola ${pedidoActivo.cliente_nombre}! Te escribimos de Dulcerías Candy sobre tu pedido ${pedidoActivo.folio}.`
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          style={{ textDecoration: 'none' }}
                        >
                          <ErpIcon name="message" size={13} />
                          <span>Contactar por WhatsApp</span>
                        </a>
                      )}
                      {pedidoActivo.factura_vigente && (
                        <button
                          type="button"
                          onClick={() => router.push(`/facturacion-cfdi?ver=${pedidoActivo.factura_vigente.id_factura}`)}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                        >
                          <ErpIcon name="external" size={13} />
                          <span>Ver CFDI {pedidoActivo.factura_vigente.folio_fiscal}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </section>

                {/* 02 — Artículos y desglose financiero */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">02</span>
                    <span className="erp-form-section__title">
                      Artículos y resumen financiero ({pedidoActivo.total_piezas} pzas)
                    </span>
                  </div>

                  <div style={{ border: '1px solid #ECE7F2', borderRadius: 14, overflow: 'hidden', background: '#FFFFFF' }}>
                    <div style={{ padding: '10px 14px', display: 'grid', gap: 8 }}>
                      {(pedidoActivo.items || []).map((it) => (
                        <div
                          key={it.id_detalle}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            fontSize: 12.5,
                            borderBottom: '1px solid #F3EEF9',
                            paddingBottom: 7,
                            gap: 10,
                          }}
                        >
                          <div>
                            <b style={{ color: 'var(--erp-text)' }}>
                              {it.cantidad} × {it.nombre_producto}
                            </b>
                            <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                              {it.presentacion || 'Pieza'} · SKU: {it.codigo_barras}
                            </div>
                          </div>
                          <b style={{ fontVariantNumeric: 'tabular-nums' }}>{dineroMX(it.subtotal_linea)}</b>
                        </div>
                      ))}

                      <div style={{ display: 'grid', gap: 4, paddingTop: 4, fontSize: 12.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--erp-text-muted)' }}>
                          <span>Método de pago</span>
                          <b>{METODO_LABEL[pedidoActivo.metodo_pago] || pedidoActivo.metodo_pago}</b>
                        </div>
                        {Number(pedidoActivo.saldo_aplicado || 0) > 0 && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', color: '#047857', fontWeight: 600 }}>
                            <span>Saldo a Favor aplicado</span>
                            <span>{dineroMX(pedidoActivo.saldo_aplicado)}</span>
                          </div>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--erp-text-muted)' }}>
                          <span>Cobrado en pasarela / caja</span>
                          <span>{dineroMX(pedidoActivo.total)}</span>
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            borderTop: '1px solid #EFEAF6',
                            paddingTop: 6,
                            fontSize: 15,
                            fontWeight: 900,
                            color: 'var(--erp-uva)',
                          }}
                        >
                          <span>Importe total del pedido</span>
                          <span>{dineroMX(pedidoActivo.monto_total_cubierto)}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </section>

                {/* 03 — Gestión de pago, estado y cancelación */}
                {pedidoActivo.estado_pedido === 'cancelado' ? (
                  <ErpAlerta variante="error" compacto titulo="Pedido cancelado">
                    {pedidoActivo.observaciones_entrega || 'Cancelado sin observaciones registradas.'}
                  </ErpAlerta>
                ) : (
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">03</span>
                      <span className="erp-form-section__title">Conciliación y control operativo</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12 }}>
                      {pedidoActivo.estado_pago !== 'pagado' && (
                        <ErpAlerta
                          variante="alerta"
                          compacto
                          apilado
                          titulo={`Pago pendiente (${METODO_LABEL[pedidoActivo.metodo_pago] || pedidoActivo.metodo_pago})`}
                        >
                          <div style={{ marginBottom: 8 }}>
                            Importe pendiente de confirmar: <b>{dineroMX(pedidoActivo.total)}</b>.
                          </div>
                          <button
                            type="button"
                            disabled={procesando}
                            onClick={() => ejecutarAccion('confirmar_pago')}
                            className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill"
                          >
                            <ErpIcon name="check" size={13} />
                            <span>Confirmar pago recibido</span>
                          </button>
                        </ErpAlerta>
                      )}

                      <div>
                        <label className="erp-label">Estado operativo del pedido</label>
                        <ErpSelect
                          value={estadoEdit}
                          onChange={setEstadoEdit}
                          searchable={false}
                          options={[
                            { value: 'recibido', label: 'Recibido' },
                            { value: 'en_surtido', label: 'En surtido (Almacén 2 Norte)' },
                            { value: 'listo_recoger', label: 'Listo en sucursal / En ruta' },
                            { value: 'entregado', label: 'Entregado' },
                          ]}
                        />
                      </div>

                      <div>
                        <label className="erp-label">Observaciones operativas</label>
                        <textarea
                          rows={2}
                          className="erp-input"
                          style={{ resize: 'vertical', fontFamily: 'inherit' }}
                          placeholder="Referencia SPEI, repartidor o comentarios de entrega..."
                          value={obsEdit}
                          onChange={(e) => setObsEdit(e.target.value)}
                        />
                      </div>

                      {pedidoActivo.estado_pedido !== 'entregado' && (
                        <div style={{ paddingTop: 10, borderTop: '1px dashed #E2D9EC', display: 'grid', gap: 10 }}>
                          {!mostrarCancelacion ? (
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                              <small style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', maxWidth: 270 }}>
                                Cancelación bajo política cero efectivo: el importe cubierto se abona al Saldo a Favor del cliente.
                              </small>
                              <button
                                type="button"
                                onClick={() => setMostrarCancelacion(true)}
                                className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                                style={{ color: '#B91C1C', borderColor: '#FECACA' }}
                              >
                                Cancelar pedido
                              </button>
                            </div>
                          ) : (
                            <ErpAlerta variante="error" compacto apilado titulo="Confirmar cancelación (Política cero efectivo)">
                              <div style={{ marginBottom: 8 }}>
                                Al cancelar, el importe cubierto se abonará automáticamente al monedero <b>Saldo a Favor</b> del cliente y se reflejará en vivo en su tienda.
                              </div>
                              <input
                                className="erp-input"
                                style={{ background: '#FFFFFF', marginBottom: 8 }}
                                placeholder="Motivo de cancelación (obligatorio para bitácora)..."
                                value={motivoCancelacion}
                                onChange={(e) => setMotivoCancelacion(e.target.value)}
                              />
                              <div style={{ display: 'flex', gap: 8 }}>
                                <button
                                  type="button"
                                  onClick={() => setMostrarCancelacion(false)}
                                  className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                                >
                                  Volver
                                </button>
                                <button
                                  type="button"
                                  disabled={procesando || motivoCancelacion.trim().length < 5}
                                  onClick={() =>
                                    ejecutarAccion('cancelar_con_saldo', {
                                      motivo_cancelacion: motivoCancelacion.trim(),
                                    })
                                  }
                                  className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                                >
                                  Confirmar cancelación y abonar Saldo
                                </button>
                              </div>
                            </ErpAlerta>
                          )}
                        </div>
                      )}
                    </div>
                  </section>
                )}
              </div>

              {pedidoActivo.estado_pedido !== 'cancelado' && (
                <footer className="erp-drawer__foot">
                  <button type="button" onClick={cerrarDrawer} className="erp-btn erp-btn--secundario erp-btn--pill">
                    Cerrar
                  </button>
                  <button
                    type="button"
                    disabled={procesando}
                    onClick={() =>
                      ejecutarAccion('cambiar_estado', {
                        estado_pedido: estadoEdit,
                        observaciones_entrega: obsEdit,
                      })
                    }
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{procesando ? 'Guardando...' : 'Guardar estado'}</span>
                  </button>
                </footer>
              )}
            </aside>
          </div>,
          document.body
        )}
    </div>
  );
}
