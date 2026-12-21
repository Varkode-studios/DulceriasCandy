'use client';

/**
 * @module src/app/(erp)/entrega-qr/page.jsx
 * @description Módulo operativo **Recepción y Entrega QR (Click & Collect)** de **SIGE Candy**
 * (`CUS_06` / `CUB_05`).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Disponible exclusivamente para roles `'admin'` y `'cajero_sucursal'`.
 *
 * Capacidades operativas:
 * - **Escáner / búsqueda rápida QR y Folio:** compatible con pistola lectora USB o captura manual;
 *   al escanear o escribir `QR-CND-...` o `CND-...` abre directamente el expediente listo para entregar.
 * - **Recepción en sucursal:** cambia el pedido a `listo_recoger` y registra `fecha_recepcion_sucursal`,
 *   reflejándose en vivo sin F5 en el rastreador de `#/cuenta/pedidos` del cliente.
 * - **Entrega protegida (`RN_S13` / `RN_05_02`):** bloquea la entrega mientras no coincida exactamente
 *   el Código QR/Folio del cliente y mientras el pago no esté confirmado (con opción de confirmar
 *   cobro en efectivo en mostrador si aplica).
 * - **Tercero autorizado (`FA_05_01`):** captura nombre de quien recoge y observaciones de acuse.
 * - **No reclamados (`FA_05_02`):** alerta automática a los 5 días (recordatorio WhatsApp) y 10 días
 *   (retorno a Sucursal 2 Norte con abono automático a Saldo a Favor bajo política cero efectivo).
 *
 * Sincronización en tiempo real (Cero F5):
 * - Suscrito a `tbl_pedidos` vía Supabase Realtime para ver pedidos nuevos al instante.
 * - Emite `publicarPingCuentaCliente(...)` en cada transición para refrescar al instante la tienda pública.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import { publicarPingCuentaCliente } from '@/lib/ecommerce/notificacionesTienda';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';

/* ─────────── UTILIDADES DE FORMATO Y CATÁLOGOS VISUALES ─────────── */

const ESTADOS_PEDIDO_META = {
  recibido: { label: 'Por recibir en sucursal', bg: '#F4EFFA', color: '#3C1053', border: '#DFD2EC' },
  en_surtido: { label: 'En surtido (2 Norte)', bg: '#FEF3C7', color: '#92400E', border: '#FCD34D' },
  listo_recoger: { label: 'Listo en sucursal', bg: '#E0F2FE', color: '#0369A1', border: '#BAE6FD' },
  entregado: { label: 'Entregado', bg: '#E8F7EF', color: '#007A3B', border: '#A7E3C2' },
  cancelado: { label: 'Retornado / Cancelado', bg: '#FEE2E2', color: '#B91C1C', border: '#FECACA' },
};

const METODO_PAGO_LABEL = {
  tarjeta: 'Tarjeta',
  spei: 'SPEI',
  efectivo: 'Efectivo en sucursal',
  saldo_a_favor: 'Saldo a Favor',
};

/**
 * Formatea una cifra numérica a pesos mexicanos (`$1,234.50`).
 *
 * @param {number|string} n - Monto numérico.
 * @returns {string}
 */
function dineroMX(n) {
  return '$' + Number(n || 0).toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Formatea una marca temporal ISO a fecha y hora legible de Puebla.
 *
 * @param {string|null} iso - Timestamp ISO.
 * @returns {string}
 */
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

/**
 * Construye enlace directo de WhatsApp hacia el cliente con mensaje prellenado.
 *
 * @param {string} telefono - Celular del cliente.
 * @param {string} mensaje - Texto prellenado.
 * @returns {string} URL `https://wa.me/...`.
 */
function enlaceWhatsApp(telefono, mensaje) {
  const digitos = String(telefono || '').replace(/\D/g, '');
  const conLada = digitos.length === 10 ? `52${digitos}` : digitos;
  return `https://wa.me/${conLada}?text=${encodeURIComponent(mensaje)}`;
}

/**
 * Página principal del módulo **Recepción y Entrega QR** de SIGE Candy.
 *
 * @returns {JSX.Element}
 */
export default function EntregaQrPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [pedidos, setPedidos] = useState([]);
  const [sucursales, setSucursales] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [errorGeneral, setErrorGeneral] = useState('');

  // Escáner rápido y filtros
  const [codigoEscaneado, setCodigoEscaneado] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [filtroSucursal, setFiltroSucursal] = useState('todas');
  const [filtroEstado, setFiltroEstado] = useState('activos');

  // Drawer de validación y entrega
  const [pedidoActivo, setPedidoActivo] = useState(null);
  const [codigoVerificacion, setCodigoVerificacion] = useState('');
  const [esTercero, setEsTercero] = useState(false);
  const [nombreTercero, setNombreTercero] = useState('');
  const [confirmarEfectivo, setConfirmarEfectivo] = useState(false);
  const [observaciones, setObservaciones] = useState('');
  const [procesando, setProcesando] = useState(false);
  const [errorDrawer, setErrorDrawer] = useState('');

  /**
   * Obtiene los encabezados de autenticación corporativa (`Bearer` aislado de SIGE Candy).
   *
   * @returns {Promise<Record<string, string>|null>}
   */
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

  /**
   * Consulta `GET /api/admin/entrega-qr` para refrescar la bandeja de pedidos Click & Collect.
   *
   * @param {{ silencioso?: boolean }} [opciones]
   * @returns {Promise<void>}
   */
  const cargarBandeja = useCallback(
    async ({ silencioso = false } = {}) => {
      if (!silencioso) setCargando(true);
      setErrorGeneral('');

      try {
        const headers = await obtenerHeadersAuth();
        if (!headers) {
          setErrorGeneral('No se detectó sesión corporativa activa. Inicia sesión nuevamente en SIGE Candy.');
          setCargando(false);
          return;
        }

        const res = await fetch('/api/admin/entrega-qr', {
          headers,
          cache: 'no-store',
        });
        const data = await res.json();

        if (!res.ok) {
          throw new Error(data.error || 'No se pudo cargar la bandeja de Recepción y Entrega QR.');
        }

        const lista = data.pedidos || [];
        setPedidos(lista);
        setSucursales(data.sucursales || []);

        // Si hay un pedido abierto en el drawer, actualizamos su copia en sitio
        setPedidoActivo((prev) =>
          prev ? lista.find((x) => x.id_pedido === prev.id_pedido) || prev : null
        );
      } catch (err) {
        setErrorGeneral(err.message);
      } finally {
        if (!silencioso) setCargando(false);
      }
    },
    [obtenerHeadersAuth]
  );

  // Verificación RBAC cliente + carga inicial + suscripción Realtime a `tbl_pedidos`
  useEffect(() => {
    const sesionGuardada = localStorage.getItem('candy_erp_sesion');
    if (sesionGuardada) {
      try {
        const parsed = JSON.parse(sesionGuardada);
        if (!['admin', 'cajero_sucursal'].includes(parsed.rol)) {
          router.replace('/dashboard');
          return;
        }
      } catch {
        router.replace('/login');
        return;
      }
    }

    const timerInit = setTimeout(() => {
      cargarBandeja();
    }, 0);

    let timerDebounce = null;
    const canal = supabase
      .channel('sige-entrega-qr-vivo')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_pedidos' }, () => {
        if (timerDebounce) clearTimeout(timerDebounce);
        timerDebounce = setTimeout(() => cargarBandeja({ silencioso: true }), 200);
      })
      .subscribe();

    return () => {
      clearTimeout(timerInit);
      if (timerDebounce) clearTimeout(timerDebounce);
      supabase.removeChannel(canal);
    };
  }, [router, supabase, cargarBandeja]);

  /**
   * Abre el drawer de validación para un pedido concreto, precargando opcionalmente el código escaneado.
   *
   * @param {Object} pedido - Pedido seleccionado.
   * @param {string} [codigoPrellenado=''] - Código QR o folio recién escaneado.
   * @returns {void}
   */
  function abrirDrawerPedido(pedido, codigoPrellenado = '') {
    setPedidoActivo(pedido);
    setCodigoVerificacion(codigoPrellenado);
    setEsTercero(false);
    setNombreTercero('');
    setConfirmarEfectivo(false);
    setObservaciones(pedido.observaciones_entrega || '');
    setErrorDrawer('');
  }

  /**
   * Busca de inmediato un pedido al escanear un Código QR o capturar un Folio en la barra superior.
   *
   * @param {React.FormEvent<HTMLFormElement>} e - Evento submit del lector rápido.
   * @returns {void}
   */
  function buscarPorEscaner(e) {
    e.preventDefault();
    const limpio = codigoEscaneado.trim().toUpperCase();
    if (!limpio) return;

    const encontrado = pedidos.find(
      (p) =>
        String(p.codigo_qr || '').trim().toUpperCase() === limpio ||
        String(p.folio || '').trim().toUpperCase() === limpio
    );

    if (!encontrado) {
      notificarError(
        'Código no encontrado',
        `No hay ningún pedido Click & Collect con el código "${limpio}".`
      );
      return;
    }

    abrirDrawerPedido(encontrado, limpio);
    setCodigoEscaneado('');
  }

  /**
   * Ejecuta una acción controlada (`recibir_sucursal`, `marcar_pagado_mostrador`,
   * `confirmar_entrega` o `retornar_no_reclamado`) vía `PATCH /api/admin/entrega-qr`
   * y dispara el ping en tiempo real hacia la tienda del cliente.
   *
   * @param {string} accion - Identificador de la transición operativa.
   * @param {Object} [extraPayload={}] - Datos complementarios según la acción.
   * @param {Object|null} [pedidoObjetivo=null] - Pedido a operar (por defecto `pedidoActivo`).
   * @returns {Promise<void>}
   */
  async function ejecutarAccionEntrega(accion, extraPayload = {}, pedidoObjetivo = null) {
    const objetivo = pedidoObjetivo || pedidoActivo;
    if (!objetivo) return;

    setProcesando(true);
    setErrorDrawer('');

    try {
      const headers = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/entrega-qr', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(headers || {}),
        },
        body: JSON.stringify({
          accion,
          id_pedido: objetivo.id_pedido,
          ...extraPayload,
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'No se pudo completar la operación.');
      }

      notificarExito('Operación registrada', data.mensaje);

      // Notifica en tiempo real al cliente en tienda (progreso de pedido y/o Saldo a Favor)
      if (objetivo.id_cliente) {
        publicarPingCuentaCliente(
          objetivo.id_cliente,
          accion === 'retornar_no_reclamado' ? 'saldo' : 'pedido'
        );
      }

      await cargarBandeja({ silencioso: true });

      if (accion === 'confirmar_entrega' || accion === 'retornar_no_reclamado') {
        setPedidoActivo(null);
      }
    } catch (err) {
      setErrorDrawer(err.message);
      notificarError('Operación bloqueada', err.message);
    } finally {
      setProcesando(false);
    }
  }

  // Métricas ejecutivas del módulo
  const kpis = useMemo(() => {
    const porRecibir = pedidos.filter((p) => ['recibido', 'en_surtido'].includes(p.estado_pedido)).length;
    const listos = pedidos.filter((p) => p.estado_pedido === 'listo_recoger').length;
    const alertas = pedidos.filter((p) => p.alerta_recordatorio_5d || p.alerta_retorno_10d).length;
    const entregados = pedidos.filter((p) => p.estado_pedido === 'entregado').length;
    return { porRecibir, listos, alertas, entregados };
  }, [pedidos]);

  // Opciones dinámicas de sucursal combinando catálogo oficial + valores registrados en pedidos
  const opcionesSucursal = useMemo(() => {
    const nombres = new Set();
    sucursales.forEach((s) => s?.nombre_sucursal && nombres.add(s.nombre_sucursal));
    pedidos.forEach((p) => p?.sucursal_recoleccion && nombres.add(p.sucursal_recoleccion));
    return [
      { value: 'todas', label: 'Todas las sucursales', badge: pedidos.length },
      ...Array.from(nombres).map((nom) => ({
        value: nom,
        label: nom,
        badge: pedidos.filter((p) => p.sucursal_recoleccion === nom).length,
      })),
    ];
  }, [sucursales, pedidos]);

  const pedidosFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return pedidos.filter((p) => {
      if (filtroSucursal !== 'todas' && p.sucursal_recoleccion !== filtroSucursal) return false;
      if (filtroEstado === 'activos' && !['recibido', 'en_surtido', 'listo_recoger'].includes(p.estado_pedido)) return false;
      if (filtroEstado === 'por_recibir' && !['recibido', 'en_surtido'].includes(p.estado_pedido)) return false;
      if (filtroEstado === 'listo_recoger' && p.estado_pedido !== 'listo_recoger') return false;
      if (filtroEstado === 'alertas' && !p.alerta_recordatorio_5d && !p.alerta_retorno_10d) return false;
      if (filtroEstado === 'entregado' && p.estado_pedido !== 'entregado') return false;
      if (filtroEstado === 'cancelado' && p.estado_pedido !== 'cancelado') return false;

      if (q) {
        const texto = [
          p.folio,
          p.codigo_qr,
          p.cliente_nombre,
          p.cliente_telefono,
          p.cliente_correo,
          p.sucursal_recoleccion,
        ]
          .join(' ')
          .toLowerCase();
        if (!texto.includes(q)) return false;
      }
      return true;
    });
  }, [pedidos, filtroSucursal, filtroEstado, busqueda]);

  const codigoCoincide = useMemo(() => {
    if (!pedidoActivo) return false;
    const ing = codigoVerificacion.trim().toUpperCase();
    if (!ing) return false;
    return (
      ing === String(pedidoActivo.codigo_qr || '').trim().toUpperCase() ||
      ing === String(pedidoActivo.folio || '').trim().toUpperCase()
    );
  }, [pedidoActivo, codigoVerificacion]);

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* KPIs SUPERIORES */}
      <div className="erp-kpis erp-anim-1">
        <div className="erp-kpi">
          <div className="erp-kpi__head">
            <span className="erp-kpi__lbl">Por recibir en sucursal</span>
            <span className="erp-kpi__ico" style={{ background: '#F4EFFA', color: 'var(--uva)' }}>
              <ErpIcon name="box" size={18} />
            </span>
          </div>
          <strong className="erp-kpi__val">{kpis.porRecibir}</strong>
          <small className="erp-kpi__sub">Pendientes de arribo desde 2 Norte</small>
        </div>

        <div className="erp-kpi">
          <div className="erp-kpi__head">
            <span className="erp-kpi__lbl">Listos para entregar</span>
            <span className="erp-kpi__ico" style={{ background: '#E0F2FE', color: '#0369A1' }}>
              <ErpIcon name="qrcode" size={18} />
            </span>
          </div>
          <strong className="erp-kpi__val">{kpis.listos}</strong>
          <small className="erp-kpi__sub">En resguardo esperando QR del cliente</small>
        </div>

        <div className="erp-kpi">
          <div className="erp-kpi__head">
            <span className="erp-kpi__lbl">Sin reclamar (+5 / +10 días)</span>
            <span className="erp-kpi__ico" style={{ background: '#FEF3C7', color: '#B45309' }}>
              <ErpIcon name="alert" size={18} />
            </span>
          </div>
          <strong className="erp-kpi__val" style={{ color: kpis.alertas > 0 ? '#B45309' : 'var(--texto)' }}>
            {kpis.alertas}
          </strong>
          <small className="erp-kpi__sub">Recordatorio WhatsApp o retorno a Saldo a Favor</small>
        </div>

        <div className="erp-kpi">
          <div className="erp-kpi__head">
            <span className="erp-kpi__lbl">Entregas completadas</span>
            <span className="erp-kpi__ico" style={{ background: '#E8F7EF', color: '#007A3B' }}>
              <ErpIcon name="check" size={18} />
            </span>
          </div>
          <strong className="erp-kpi__val" style={{ color: '#007A3B' }}>{kpis.entregados}</strong>
          <small className="erp-kpi__sub">Con validación QR y acuse registrado</small>
        </div>
      </div>

      {/* BARRA DE ESCANEO RÁPIDO QR / FOLIO */}
      <form
        onSubmit={buscarPorEscaner}
        className="erp-card erp-anim-2"
        style={{
          margin: 0,
          border: '1.5px solid var(--uva)',
          background: 'linear-gradient(135deg, #FFFFFF 0%, #FAF6FD 100%)',
          display: 'grid',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                width: 38,
                height: 38,
                borderRadius: 11,
                background: 'var(--uva)',
                color: '#fff',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <ErpIcon name="qrcode" size={20} />
            </span>
            <div>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: 'var(--texto)' }}>
                Lector Rápido de Código QR / Folio Click &amp; Collect
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--texto-2)' }}>
                Escanea el QR del celular del cliente o captura el folio exacto (ej. <b>CND-261217-9431</b>) para validar y entregar.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => cargarBandeja()}
            className="erp-btn erp-btn--secundario"
            style={{ fontSize: 12.5 }}
          >
            <ErpIcon name="refresh" size={14} />
            <span>Actualizar bandeja</span>
          </button>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input
            className="erp-input"
            style={{ flex: 1, minWidth: 240, fontWeight: 700, letterSpacing: '0.03em' }}
            placeholder="Escanea aquí QR-CND-... o escribe el folio CND-... y presiona Enter"
            value={codigoEscaneado}
            onChange={(e) => setCodigoEscaneado(e.target.value)}
          />
          <button type="submit" className="erp-btn erp-btn--primario">
            <ErpIcon name="search" size={15} />
            <span>Localizar y validar</span>
          </button>
        </div>
      </form>

      {/* FILTROS Y TABLA DE PEDIDOS CLICK & COLLECT */}
      <div className="erp-card erp-anim-3" style={{ margin: 0 }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(220px, 1.4fr) minmax(200px, 1fr) minmax(200px, 1fr)',
            gap: 12,
            marginBottom: 16,
          }}
        >
          <div>
            <label className="erp-label">Buscar pedido o cliente</label>
            <input
              className="erp-input"
              placeholder="Folio, nombre, teléfono o sucursal..."
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
            />
          </div>

          <div>
            <label className="erp-label">Sucursal de entrega</label>
            <ErpSelect
              value={filtroSucursal}
              onChange={setFiltroSucursal}
              searchable
              options={opcionesSucursal}
            />
          </div>

          <div>
            <label className="erp-label">Estado operativo</label>
            <ErpSelect
              value={filtroEstado}
              onChange={setFiltroEstado}
              options={[
                { value: 'activos', label: 'Activos (Por recibir + Listos)', badge: kpis.porRecibir + kpis.listos },
                { value: 'por_recibir', label: 'Por recibir en sucursal', badge: kpis.porRecibir },
                { value: 'listo_recoger', label: 'Listos para entregar', badge: kpis.listos },
                { value: 'alertas', label: 'Sin reclamar (+5 / +10 días)', badge: kpis.alertas },
                { value: 'entregado', label: 'Entregados', badge: kpis.entregados },
                { value: 'cancelado', label: 'Retornados / Cancelados', badge: pedidos.filter((p) => p.estado_pedido === 'cancelado').length },
                { value: 'todos', label: 'Todos los pedidos', badge: pedidos.length },
              ]}
            />
          </div>
        </div>

        {errorGeneral && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 10,
              background: '#FEF2F2',
              border: '1px solid #FECACA',
              color: '#991B1B',
              fontSize: 13,
              marginBottom: 14,
            }}
          >
            {errorGeneral}
          </div>
        )}

        {cargando ? (
          <div style={{ padding: 36, textAlign: 'center', color: 'var(--texto-2)', fontSize: 13.5 }}>
            Cargando pedidos Click &amp; Collect...
          </div>
        ) : pedidosFiltrados.length === 0 ? (
          <div
            style={{
              padding: 40,
              textAlign: 'center',
              borderRadius: 12,
              background: '#FAF8FC',
              border: '1px dashed var(--linea)',
              color: 'var(--texto-2)',
            }}
          >
            <strong style={{ display: 'block', color: 'var(--texto)', marginBottom: 4 }}>
              No hay pedidos en esta vista
            </strong>
            <span style={{ fontSize: 13 }}>
              Los pedidos nuevos con recolección en sucursal aparecerán aquí automáticamente en tiempo real.
            </span>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Folio / QR</th>
                  <th>Cliente</th>
                  <th>Sucursal</th>
                  <th>Pago y Monto</th>
                  <th>Estado</th>
                  <th style={{ textAlign: 'right' }}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {pedidosFiltrados.map((p) => {
                  const meta = ESTADOS_PEDIDO_META[p.estado_pedido] || ESTADOS_PEDIDO_META.recibido;
                  const pagado = p.estado_pago === 'pagado';
                  return (
                    <tr key={p.id_pedido}>
                      <td>
                        <div style={{ fontWeight: 800, color: 'var(--uva)', fontSize: 13.5 }}>{p.folio}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--tenue)', fontFamily: 'monospace' }}>
                          {p.codigo_qr}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--texto-2)', marginTop: 2 }}>
                          {fechaCorta(p.fecha_pedido)} · {p.total_piezas} pza(s)
                        </div>
                      </td>

                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--texto)' }}>{p.cliente_nombre}</div>
                        <div style={{ fontSize: 12, color: 'var(--texto-2)' }}>{p.cliente_telefono}</div>
                        {p.recibido_por_nombre && p.estado_pedido === 'entregado' && (
                          <div style={{ fontSize: 11.5, color: '#007A3B', marginTop: 2 }}>
                            Recibió: {p.recibido_por_nombre}
                          </div>
                        )}
                      </td>

                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--texto)' }}>
                          {p.sucursal_recoleccion || 'Sucursal 2 Norte'}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--tenue)' }}>
                          Turno: {p.turno_surtido === 'mismo_dia' ? 'Mismo día (<16:30)' : 'Siguiente día hábil'}
                        </div>
                      </td>

                      <td>
                        <div style={{ fontWeight: 800, color: 'var(--texto)' }}>
                          {dineroMX(p.monto_total_cubierto)}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--texto-2)' }}>
                          {METODO_PAGO_LABEL[p.metodo_pago] || p.metodo_pago}
                        </div>
                        <span
                          className="erp-badge"
                          style={{
                            marginTop: 4,
                            background: pagado ? '#E8F7EF' : '#FEF3C7',
                            color: pagado ? '#007A3B' : '#92400E',
                          }}
                        >
                          {pagado ? 'Pagado' : 'Pago pendiente'}
                        </span>
                      </td>

                      <td>
                        <span
                          className="erp-badge"
                          style={{
                            background: meta.bg,
                            color: meta.color,
                            border: `1px solid ${meta.border}`,
                          }}
                        >
                          {meta.label}
                        </span>
                        {p.alerta_recordatorio_5d && (
                          <div style={{ fontSize: 11, color: '#B45309', fontWeight: 700, marginTop: 4 }}>
                            {p.dias_resguardo} días en resguardo · Enviar recordatorio
                          </div>
                        )}
                        {p.alerta_retorno_10d && (
                          <div style={{ fontSize: 11, color: '#B91C1C', fontWeight: 800, marginTop: 4 }}>
                            {p.dias_resguardo} días sin recoger · Retornar a 2 Norte
                          </div>
                        )}
                      </td>

                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          {['recibido', 'en_surtido'].includes(p.estado_pedido) && (
                            <button
                              type="button"
                              disabled={procesando}
                              onClick={() => ejecutarAccionEntrega('recibir_sucursal', {}, p)}
                              className="erp-btn erp-btn--secundario"
                              style={{ padding: '6px 10px', fontSize: 12 }}
                            >
                              <ErpIcon name="check" size={13} />
                              <span>Recibir en sucursal</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => abrirDrawerPedido(p)}
                            className={`erp-btn ${
                              p.estado_pedido === 'listo_recoger' ? 'erp-btn--primario' : 'erp-btn--uva'
                            }`}
                            style={{ padding: '6px 11px', fontSize: 12 }}
                          >
                            <ErpIcon name="qrcode" size={13} />
                            <span>
                              {p.estado_pedido === 'entregado'
                                ? 'Ver acuse'
                                : p.estado_pedido === 'cancelado'
                                  ? 'Ver detalle'
                                  : 'Validar y entregar'}
                            </span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* DRAWER LATERAL DE VALIDACIÓN QR Y ENTREGA (PORTAL) */}
      {pedidoActivo &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) setPedidoActivo(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(24, 10, 34, 0.52)',
              backdropFilter: 'blur(4px)',
              zIndex: 130,
              display: 'flex',
              justifyContent: 'flex-end',
            }}
          >
            <div
              style={{
                width: 'min(540px, 100%)',
                height: '100%',
                background: '#fff',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '-10px 0 36px rgba(24,10,34,.22)',
              }}
            >
              {/* Header */}
              <div
                style={{
                  padding: '18px 22px',
                  borderBottom: '1px solid var(--linea)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <div>
                  <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--marca)', textTransform: 'uppercase' }}>
                    Click &amp; Collect · Validación QR
                  </span>
                  <h3 style={{ margin: '2px 0 0', fontSize: 19, fontWeight: 900, color: 'var(--uva)' }}>
                    {pedidoActivo.folio}
                  </h3>
                </div>
                <button
                  type="button"
                  className="cerrar"
                  onClick={() => setPedidoActivo(null)}
                  aria-label="Cerrar panel"
                >
                  ✕
                </button>
              </div>

              {/* Contenido desplazable */}
              <div style={{ flex: 1, overflowY: 'auto', padding: '18px 22px', display: 'grid', gap: 14, alignContent: 'start' }}>
                {errorDrawer && (
                  <div
                    style={{
                      padding: '11px 14px',
                      borderRadius: 10,
                      background: '#FEF2F2',
                      border: '1px solid #FECACA',
                      color: '#991B1B',
                      fontSize: 12.5,
                      fontWeight: 600,
                    }}
                  >
                    {errorDrawer}
                  </div>
                )}

                {/* Resumen del titular y sucursal */}
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: '#FAF8FC',
                    border: '1px solid var(--linea)',
                    display: 'grid',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 15, color: 'var(--texto)' }}>{pedidoActivo.cliente_nombre}</strong>
                    <span
                      className="erp-badge"
                      style={{
                        background: (ESTADOS_PEDIDO_META[pedidoActivo.estado_pedido] || ESTADOS_PEDIDO_META.recibido).bg,
                        color: (ESTADOS_PEDIDO_META[pedidoActivo.estado_pedido] || ESTADOS_PEDIDO_META.recibido).color,
                      }}
                    >
                      {(ESTADOS_PEDIDO_META[pedidoActivo.estado_pedido] || ESTADOS_PEDIDO_META.recibido).label}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, color: 'var(--texto-2)' }}>
                    Sucursal: <b>{pedidoActivo.sucursal_recoleccion || 'Sucursal 2 Norte'}</b> · Tel: {pedidoActivo.cliente_telefono}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--tenue)', fontFamily: 'monospace' }}>
                    Código QR oficial: <b style={{ color: 'var(--uva)' }}>{pedidoActivo.codigo_qr}</b>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                    <a
                      href={enlaceWhatsApp(
                        pedidoActivo.cliente_telefono,
                        `¡Hola ${pedidoActivo.cliente_nombre}! Tu pedido ${pedidoActivo.folio} de Dulcerías Candy ya está listo para recoger en ${pedidoActivo.sucursal_recoleccion || 'sucursal'}. Recuerda presentar tu código QR (${pedidoActivo.codigo_qr}).`
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="erp-btn erp-btn--secundario"
                      style={{ padding: '6px 11px', fontSize: 12, textDecoration: 'none' }}
                    >
                      <span>Avisar por WhatsApp</span>
                    </a>

                    {['recibido', 'en_surtido'].includes(pedidoActivo.estado_pedido) && (
                      <button
                        type="button"
                        disabled={procesando}
                        onClick={() => ejecutarAccionEntrega('recibir_sucursal', { observaciones_entrega: observaciones })}
                        className="erp-btn erp-btn--uva"
                        style={{ padding: '6px 11px', fontSize: 12 }}
                      >
                        <ErpIcon name="box" size={13} />
                        <span>Marcar recibido en sucursal</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Partidas del paquete */}
                <div style={{ border: '1px solid var(--linea)', borderRadius: 12, overflow: 'hidden' }}>
                  <div style={{ padding: '10px 14px', background: '#F6F2FA', fontSize: 12, fontWeight: 800, color: 'var(--uva)' }}>
                    Contenido del paquete ({pedidoActivo.total_piezas} pieza(s) · {dineroMX(pedidoActivo.monto_total_cubierto)})
                  </div>
                  <div style={{ padding: '10px 14px', display: 'grid', gap: 8 }}>
                    {(pedidoActivo.items || []).map((it) => (
                      <div
                        key={it.id_detalle}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          fontSize: 12.5,
                          borderBottom: '1px solid #F1ECF6',
                          paddingBottom: 6,
                        }}
                      >
                        <div>
                          <b>{it.cantidad} × {it.nombre_producto}</b>
                          <div style={{ fontSize: 11.5, color: 'var(--tenue)' }}>
                            {it.presentacion || 'Pieza'} · SKU: {it.codigo_barras}
                          </div>
                        </div>
                        <b style={{ color: 'var(--texto)' }}>{dineroMX(it.subtotal_linea)}</b>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Estado de entrega o formulario de validación */}
                {pedidoActivo.estado_pedido === 'entregado' ? (
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: '#E8F7EF',
                      border: '1px solid #A7E3C2',
                      color: '#065F46',
                      fontSize: 13,
                      display: 'grid',
                      gap: 4,
                    }}
                  >
                    <strong>Entrega finalizada con acuse</strong>
                    <span>Fecha de entrega: <b>{fechaCorta(pedidoActivo.fecha_entrega)}</b></span>
                    <span>Recibió: <b>{pedidoActivo.recibido_por_nombre || pedidoActivo.cliente_nombre}</b></span>
                    <span>Entregó: <b>{pedidoActivo.entregado_por || 'Personal SIGE Candy'}</b></span>
                    {pedidoActivo.observaciones_entrega && (
                      <span>Observaciones: {pedidoActivo.observaciones_entrega}</span>
                    )}
                  </div>
                ) : pedidoActivo.estado_pedido === 'cancelado' ? (
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: '#FEF2F2',
                      border: '1px solid #FECACA',
                      color: '#991B1B',
                      fontSize: 13,
                    }}
                  >
                    <strong>Pedido retornado / cancelado</strong>
                    <p style={{ margin: '4px 0 0' }}>{pedidoActivo.observaciones_entrega || 'Sin observaciones adicionales.'}</p>
                  </div>
                ) : (
                  <div style={{ display: 'grid', gap: 12 }}>
                    {/* Bloque de estado de pago */}
                    {pedidoActivo.estado_pago !== 'pagado' && (
                      <div
                        style={{
                          padding: 12,
                          borderRadius: 10,
                          background: '#FFFBEB',
                          border: '1px solid #FCD34D',
                          fontSize: 12.5,
                          color: '#92400E',
                          display: 'grid',
                          gap: 8,
                        }}
                      >
                        <div>
                          <b>Pago pendiente ({METODO_PAGO_LABEL[pedidoActivo.metodo_pago] || pedidoActivo.metodo_pago}):</b>{' '}
                          resta por cobrar <b>{dineroMX(pedidoActivo.total)}</b> antes de liberar el paquete.
                        </div>
                        {pedidoActivo.metodo_pago === 'efectivo' ? (
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 700 }}>
                            <input
                              type="checkbox"
                              checked={confirmarEfectivo}
                              onChange={(e) => setConfirmarEfectivo(e.target.checked)}
                            />
                            <span>Confirmo que cobré {dineroMX(pedidoActivo.total)} en efectivo en caja</span>
                          </label>
                        ) : (
                          <button
                            type="button"
                            disabled={procesando}
                            onClick={() => ejecutarAccionEntrega('marcar_pagado_mostrador')}
                            className="erp-btn erp-btn--secundario"
                            style={{ justifySelf: 'start', fontSize: 12 }}
                          >
                            Confirmar pago recibido ({METODO_PAGO_LABEL[pedidoActivo.metodo_pago]})
                          </button>
                        )}
                      </div>
                    )}

                    {/* Validación obligatoria de Código QR o Folio */}
                    <div>
                      <label className="erp-label">Validación obligatoria de Código QR o Folio *</label>
                      <input
                        className="erp-input"
                        style={{
                          fontFamily: 'monospace',
                          fontWeight: 800,
                          borderColor: codigoCoincide ? '#007A3B' : undefined,
                          background: codigoCoincide ? '#F0FDF4' : undefined,
                        }}
                        placeholder={`Escanea ${pedidoActivo.codigo_qr} o escribe ${pedidoActivo.folio}`}
                        value={codigoVerificacion}
                        onChange={(e) => setCodigoVerificacion(e.target.value)}
                      />
                      <small
                        style={{
                          display: 'block',
                          marginTop: 5,
                          fontSize: 11.5,
                          fontWeight: 700,
                          color: codigoCoincide ? '#007A3B' : 'var(--tenue)',
                        }}
                      >
                        {codigoCoincide
                          ? 'Código verificado correctamente. Entrega desbloqueada.'
                          : 'El botón de entrega permanece bloqueado hasta validar el QR o Folio exacto.'}
                      </small>
                    </div>

                    {/* Tercero autorizado (FA_05_01) */}
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={esTercero}
                        onChange={(e) => setEsTercero(e.target.checked)}
                      />
                      <span>Recoge un tercero autorizado distinto al titular</span>
                    </label>

                    {esTercero && (
                      <div>
                        <label className="erp-label">Nombre completo de quien recibe *</label>
                        <input
                          className="erp-input"
                          placeholder="Ej. María Pérez López (esposa / mensajero)"
                          value={nombreTercero}
                          onChange={(e) => setNombreTercero(e.target.value)}
                        />
                      </div>
                    )}

                    <div>
                      <label className="erp-label">Observaciones del acuse (opcional)</label>
                      <textarea
                        rows={2}
                        className="erp-input"
                        style={{ resize: 'vertical', fontFamily: 'inherit' }}
                        placeholder="Sello íntegro, identificación revisada, comentarios..."
                        value={observaciones}
                        onChange={(e) => setObservaciones(e.target.value)}
                      />
                    </div>

                    {/* Botón de retorno por no reclamado (FA_05_02) */}
                    {pedidoActivo.estado_pedido === 'listo_recoger' && (
                      <div
                        style={{
                          marginTop: 6,
                          paddingTop: 12,
                          borderTop: '1px dashed var(--linea)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 10,
                          flexWrap: 'wrap',
                        }}
                      >
                        <small style={{ fontSize: 11.5, color: 'var(--texto-2)', maxWidth: 290 }}>
                          ¿Paquete sin reclamar? Retórnalo a Sucursal 2 Norte y abona automáticamente el importe a Saldo a Favor.
                        </small>
                        <button
                          type="button"
                          disabled={procesando}
                          onClick={() =>
                            ejecutarAccionEntrega('retornar_no_reclamado', {
                              observaciones_entrega: observaciones,
                            })
                          }
                          className="erp-btn erp-btn--secundario"
                          style={{ fontSize: 12, color: '#B91C1C', borderColor: '#FECACA' }}
                        >
                          Retornar a 2 Norte (Saldo)
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Footer con CTA principal */}
              {!['entregado', 'cancelado'].includes(pedidoActivo.estado_pedido) && (
                <div
                  style={{
                    padding: '14px 22px',
                    borderTop: '1px solid var(--linea)',
                    display: 'flex',
                    justifyContent: 'flex-end',
                    gap: 10,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setPedidoActivo(null)}
                    className="erp-btn erp-btn--secundario"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={
                      procesando ||
                      !codigoCoincide ||
                      (pedidoActivo.estado_pago !== 'pagado' && !confirmarEfectivo) ||
                      (esTercero && nombreTercero.trim().length < 3)
                    }
                    onClick={() =>
                      ejecutarAccionEntrega('confirmar_entrega', {
                        codigo_verificacion: codigoVerificacion,
                        confirmar_cobro_efectivo: confirmarEfectivo,
                        es_tercero_autorizado: esTercero,
                        recibido_por_nombre: nombreTercero,
                        observaciones_entrega: observaciones,
                      })
                    }
                    className="erp-btn erp-btn--primario"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{procesando ? 'Registrando...' : 'Confirmar Entrega QR'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
