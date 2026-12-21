'use client';

/**
 * @module src/app/(erp)/facturacion-cfdi/page.jsx
 * @description Módulo operativo **Facturación CFDI 4.0** de **SIGE Candy**.
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Disponible exclusivamente para roles `'admin'` y `'asesor_crm'`.
 *
 * Capacidades operativas:
 * - Pestaña 1 (**Facturas Emitidas**): consulta, filtrado, exportación CSV para contabilidad,
 *   vista previa de comprobante CFDI 4.0 con representación impresa descargable/imprimible y
 *   cancelación fiscal controlada bajo claves de motivo SAT (`01`–`04`).
 * - Pestaña 2 (**Pedidos sin Factura**): emisión asistida de CFDI 4.0 en 1 clic precargando el
 *   expediente fiscal SAT del cliente (`RFC`, `Razón Social`, `Régimen`, `Uso CFDI`, `C.P.`).
 * - Sincronización en tiempo real (Cero F5): suscrito a `tbl_facturas_clientes` y `tbl_pedidos`,
 *   emitiendo `publicarPingCuentaCliente(...)` para reflejar nuevas facturas en `#/cuenta/facturas`.
 * - Integrado con el Buscador Global `Ctrl + K` (`?ver=<id_factura>` y evento `sige-ver-registro`).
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

/* ─────────── CATÁLOGOS SAT CFDI 4.0 Y UTILIDADES ─────────── */

const REGIMENES_SAT = [
  { value: '601', label: '601 — General de Ley Personas Morales' },
  { value: '605', label: '605 — Sueldos y Salarios' },
  { value: '606', label: '606 — Arrendamiento' },
  { value: '612', label: '612 — Personas Físicas con Act. Empresariales' },
  { value: '616', label: '616 — Sin obligaciones fiscales' },
  { value: '621', label: '621 — Incorporación Fiscal' },
  { value: '626', label: '626 — Régimen Simplificado de Confianza (RESICO)' },
];

const USOS_CFDI = [
  { value: 'G01', label: 'G01 — Adquisición de mercancías' },
  { value: 'G03', label: 'G03 — Gastos en general' },
  { value: 'S01', label: 'S01 — Sin efectos fiscales' },
  { value: 'CP01', label: 'CP01 — Pagos' },
];

const MOTIVOS_CANCELACION_SAT = [
  { value: '01', label: '01 — Comprobante emitido con errores con relación' },
  { value: '02', label: '02 — Comprobante emitido con errores sin relación' },
  { value: '03', label: '03 — No se llevó a cabo la operación' },
  { value: '04', label: '04 — Operación nominativa relacionada en factura global' },
];

const ESTATUS_CFDI_META = {
  emitida: { label: 'Emitida', bg: '#ECFDF5', color: '#047857', dot: '#10B981' },
  cancelada: { label: 'Cancelada', bg: '#FEF2F2', color: '#B91C1C', dot: '#EF4444' },
};

const FORM_EMITIR_INICIAL = {
  id_pedido: '',
  rfc: '',
  razon_social: '',
  regimen_fiscal: '612',
  uso_cfdi: 'G03',
  cp_fiscal: '',
  correo_envio: '',
  guardar_en_perfil: true,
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

function escaparHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Abre una ventana de impresión con la representación impresa corporativa del CFDI 4.0.
 *
 * @param {Object} f Registro de `tbl_facturas_clientes`.
 * @returns {void}
 */
function imprimirRepresentacionCfdi(f) {
  const win = window.open('', '_blank', 'width=840,height=920');
  if (!win) {
    notificarError('Ventana bloqueada', 'Permite ventanas emergentes para imprimir o guardar el CFDI en PDF.');
    return;
  }

  const html = `<!doctype html>
<html lang="es-MX">
<head>
  <meta charset="utf-8" />
  <title>CFDI 4.0 — ${escaparHtml(f.folio_fiscal)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #181222; margin: 32px; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #3B0D54; padding-bottom: 16px; margin-bottom: 20px; }
    .brand { font-size: 22px; font-weight: 900; color: #3B0D54; }
    .brand span { color: #EC008C; }
    .meta { text-align: right; font-size: 12px; color: #5B5468; }
    .uuid { font-family: monospace; font-size: 12px; font-weight: 700; color: #3B0D54; background: #F5F0FA; padding: 6px 10px; border-radius: 8px; display: inline-block; margin-top: 4px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 22px; }
    .box { border: 1px solid #E5DDF0; border-radius: 12px; padding: 14px; font-size: 12.5px; line-height: 1.55; }
    .box h4 { margin: 0 0 6px; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #847A94; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
    th { text-align: left; background: #FAF8FC; border-bottom: 1px solid #E5DDF0; padding: 10px 12px; font-size: 11.5px; text-transform: uppercase; color: #6B627B; }
    td { padding: 12px; border-bottom: 1px solid #F1ECF6; }
    .totales { margin-top: 18px; margin-left: auto; width: 290px; font-size: 13.5px; }
    .totales div { display: flex; justify-content: space-between; padding: 5px 0; }
    .totales .final { border-top: 2px solid #3B0D54; margin-top: 6px; padding-top: 8px; font-size: 17px; font-weight: 900; color: #3B0D54; }
    .foot { margin-top: 28px; font-size: 11px; color: #847A94; border-top: 1px solid #ECE7F2; padding-top: 12px; }
  </style>
</head>
<body>
  <div class="head">
    <div>
      <div class="brand">Dulcerías <span>Candy</span></div>
      <div style="font-size:12px;color:#6B627B;margin-top:4px;">Comprobante Fiscal Digital por Internet (CFDI 4.0)</div>
      <div style="font-size:12px;color:#6B627B;">Puebla, Pue., México · Régimen 601</div>
    </div>
    <div class="meta">
      <div><strong>Folio Fiscal (UUID)</strong></div>
      <div class="uuid">${escaparHtml(f.folio_fiscal)}</div>
      <div style="margin-top:6px;">Pedido: <b>${escaparHtml(f.folio_pedido)}</b></div>
      <div>Fecha emisión: ${escaparHtml(fechaCorta(f.fecha_emision))}</div>
      <div>Estatus: <b>${escaparHtml(String(f.estatus || 'emitida').toUpperCase())}</b></div>
    </div>
  </div>

  <div class="grid">
    <div class="box">
      <h4>Datos del Receptor</h4>
      <div><strong>${escaparHtml(f.razon_social)}</strong></div>
      <div>RFC: <b>${escaparHtml(f.rfc)}</b></div>
      <div>Régimen Fiscal: ${escaparHtml(f.regimen_fiscal)}</div>
      <div>Uso CFDI: ${escaparHtml(f.uso_cfdi)}</div>
      <div>C.P. Fiscal: ${escaparHtml(f.cp_fiscal)}</div>
    </div>
    <div class="box">
      <h4>Información de Entrega Digital</h4>
      <div>Correo de envío: <b>${escaparHtml(f.correo_envio)}</b></div>
      <div>Moneda: MXN — Peso Mexicano</div>
      <div>Versión CFDI: 4.0</div>
      <div>Lugar de expedición: 72000 (Puebla, Pue.)</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Clave / Concepto</th>
        <th>Referencia</th>
        <th style="text-align:right">Importe</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><b>50161800 — Productos de confitería y dulcería (Compra en línea)</b></td>
        <td>Pedido ${escaparHtml(f.folio_pedido)}</td>
        <td style="text-align:right;font-weight:700;">${escaparHtml(dineroMX(f.subtotal))}</td>
      </tr>
    </tbody>
  </table>

  <div class="totales">
    <div><span>Subtotal</span><span>${escaparHtml(dineroMX(f.subtotal))}</span></div>
    <div><span>IVA trasladado (16%)</span><span>${escaparHtml(dineroMX(f.iva))}</span></div>
    <div class="final"><span>Total MXN</span><span>${escaparHtml(dineroMX(f.total))}</span></div>
  </div>

  <div class="foot">
    Representación impresa generada desde SIGE Candy — Dulcerías Candy ("Las de la abejita").
  </div>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`;

  win.document.open();
  win.document.write(html);
  win.document.close();
}

/* ─────────── COMPONENTE PRINCIPAL: FACTURACIÓN CFDI 4.0 ─────────── */

/**
 * Pantalla corporativa **Facturación CFDI 4.0** de SIGE Candy.
 *
 * @returns {JSX.Element} Vista administrativa de comprobantes fiscales CFDI 4.0.
 */
export default function FacturacionCfdiPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const seqRef = useRef(0);

  const [tab, setTab] = useState('facturas'); // 'facturas' | 'pendientes'
  const [facturas, setFacturas] = useState([]);
  const [pedidosSinFactura, setPedidosSinFactura] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [errorGeneral, setErrorGeneral] = useState('');

  // Filtros
  const [busqueda, setBusqueda] = useState('');
  const [filtroEstatus, setFiltroEstatus] = useState('todos');

  // Drawers
  const [cerrandoDrawer, setCerrandoDrawer] = useState(false);
  const [mostrarEmitir, setMostrarEmitir] = useState(false);
  const [formEmitir, setFormEmitir] = useState(FORM_EMITIR_INICIAL);
  const [emitiendo, setEmitiendo] = useState(false);

  const [facturaActiva, setFacturaActiva] = useState(null);
  const [mostrarCancelacion, setMostrarCancelacion] = useState(false);
  const [motivoSat, setMotivoSat] = useState('02');
  const [cancelando, setCancelando] = useState(false);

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

  const cargarFacturacion = useCallback(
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

        const res = await fetch('/api/admin/facturacion', {
          headers,
          cache: 'no-store',
        });
        const data = await res.json();
        if (miSeq !== seqRef.current) return;

        if (!res.ok) {
          throw new Error(data.error || 'No se pudo cargar Facturación CFDI 4.0.');
        }

        const listaFact = data.facturas || [];
        setFacturas(listaFact);
        setPedidosSinFactura(data.pedidos_sin_factura || []);
        setFacturaActiva((prev) =>
          prev ? listaFact.find((f) => f.id_factura === prev.id_factura) || prev : null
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
      cargarFacturacion();
    }, 0);

    let timer = null;
    let canalBroadcast = null;
    let ultimoSyncFoco = 0;

    const disparar = (inmediato = false) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(
        () => cargarFacturacion({ silencioso: true }),
        inmediato ? 70 : 180
      );
    };

    const canal = supabase
      .channel('sige-facturacion-cfdi-vivo')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_facturas_clientes' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_pedidos' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_clientes' }, () => disparar())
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
  }, [router, supabase, cargarFacturacion]);

  const abrirDetalleFactura = useCallback((f) => {
    setCerrandoDrawer(false);
    setFacturaActiva(f);
    setMostrarCancelacion(false);
    setMotivoSat('02');
  }, []);

  const abrirEmitirParaPedido = useCallback((ped = null) => {
    setCerrandoDrawer(false);
    if (ped) {
      const df = ped.datos_fiscales_cliente || {};
      setFormEmitir({
        id_pedido: String(ped.id_pedido),
        rfc: df.rfc || '',
        razon_social: df.razon_social || ped.cliente_nombre || '',
        regimen_fiscal: df.regimen_fiscal || '612',
        uso_cfdi: df.uso_cfdi || 'G03',
        cp_fiscal: df.cp_fiscal || '',
        correo_envio: df.correo_facturacion || ped.cliente_correo || '',
        guardar_en_perfil: true,
      });
    } else {
      setFormEmitir(FORM_EMITIR_INICIAL);
    }
    setMostrarEmitir(true);
  }, []);

  const cerrarDrawers = useCallback(() => {
    if (cerrandoDrawer || emitiendo || cancelando) return;
    setCerrandoDrawer(true);
    setTimeout(() => {
      setMostrarEmitir(false);
      setFacturaActiva(null);
      setCerrandoDrawer(false);
    }, 200);
  }, [cerrandoDrawer, emitiendo, cancelando]);

  // Deep link Ctrl + K (?ver=<id_factura> o sige-ver-registro)
  useEffect(() => {
    if (cargando || typeof window === 'undefined') return undefined;

    const abrirPorId = (verId) => {
      if (!verId) return;
      const encontrado = facturas.find(
        (f) =>
          String(f.id_factura) === String(verId) ||
          String(f.folio_fiscal || '').toUpperCase() === String(verId).toUpperCase()
      );
      if (encontrado) {
        setTab('facturas');
        abrirDetalleFactura(encontrado);
      }
      router.replace('/facturacion-cfdi', { scroll: false });
    };

    const raf = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.search);
      const ver = params.get('ver');
      if (ver) abrirPorId(ver);
    });

    const alEvento = (e) => {
      if (e.detail?.ruta === '/facturacion-cfdi' && e.detail?.ver) {
        abrirPorId(e.detail.ver);
      }
    };

    window.addEventListener('sige-ver-registro', alEvento);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('sige-ver-registro', alEvento);
    };
  }, [cargando, facturas, abrirDetalleFactura, router]);

  useEffect(() => {
    if (!mostrarEmitir && !facturaActiva) {
      document.body.style.overflow = '';
      return undefined;
    }
    document.body.style.overflow = 'hidden';
    const alEscape = (e) => {
      if (e.key === 'Escape') cerrarDrawers();
    };
    document.addEventListener('keydown', alEscape);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', alEscape);
    };
  }, [mostrarEmitir, facturaActiva, cerrarDrawers]);

  function seleccionarPedidoEnDrawer(idPedStr) {
    const ped = pedidosSinFactura.find((p) => String(p.id_pedido) === String(idPedStr));
    if (!ped) {
      setFormEmitir((prev) => ({ ...prev, id_pedido: idPedStr }));
      return;
    }
    const df = ped.datos_fiscales_cliente || {};
    setFormEmitir((prev) => ({
      ...prev,
      id_pedido: String(ped.id_pedido),
      rfc: df.rfc || prev.rfc,
      razon_social: df.razon_social || ped.cliente_nombre || prev.razon_social,
      regimen_fiscal: df.regimen_fiscal || prev.regimen_fiscal || '612',
      uso_cfdi: df.uso_cfdi || prev.uso_cfdi || 'G03',
      cp_fiscal: df.cp_fiscal || prev.cp_fiscal,
      correo_envio: df.correo_facturacion || ped.cliente_correo || prev.correo_envio,
    }));
  }

  async function manejarEmitirCfdi(e) {
    e.preventDefault();
    setEmitiendo(true);
    try {
      const headers = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/facturacion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(headers || {}) },
        body: JSON.stringify(formEmitir),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo emitir la factura CFDI 4.0.');

      notificarExito('CFDI 4.0 emitido', data.mensaje);
      if (data.id_cliente) {
        publicarPingCuentaCliente(data.id_cliente, 'factura');
      }
      setFormEmitir(FORM_EMITIR_INICIAL);
      setCerrandoDrawer(true);
      setTimeout(() => {
        setMostrarEmitir(false);
        setCerrandoDrawer(false);
      }, 180);
      setTab('facturas');
      await cargarFacturacion({ silencioso: true });
    } catch (err) {
      notificarError('Error al timbrar CFDI', err.message);
    } finally {
      setEmitiendo(false);
    }
  }

  async function confirmarCancelacionCfdi() {
    if (!facturaActiva) return;
    setCancelando(true);
    try {
      const headers = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/facturacion', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(headers || {}) },
        body: JSON.stringify({
          accion: 'cancelar_cfdi',
          id_factura: facturaActiva.id_factura,
          motivo_sat: motivoSat,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo cancelar el comprobante.');

      notificarExito('CFDI cancelado', data.mensaje);
      if (data.id_cliente || facturaActiva.id_cliente) {
        publicarPingCuentaCliente(data.id_cliente || facturaActiva.id_cliente, 'factura');
      }
      setMostrarCancelacion(false);
      await cargarFacturacion({ silencioso: true });
    } catch (err) {
      notificarError('Error al cancelar', err.message);
    } finally {
      setCancelando(false);
    }
  }

  /* ─────────── KPIs, FILTROS Y EXPORTACIÓN CONTABLE CSV ─────────── */

  const kpis = useMemo(() => {
    const emitidas = facturas.filter((f) => f.estatus !== 'cancelada');
    const canceladas = facturas.filter((f) => f.estatus === 'cancelada').length;
    const totalFacturado = emitidas.reduce((acc, f) => acc + Number(f.total || 0), 0);
    return {
      emitidas: emitidas.length,
      pendientes: pedidosSinFactura.length,
      totalFacturado,
      canceladas,
    };
  }, [facturas, pedidosSinFactura]);

  const facturasFiltradas = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return facturas.filter((f) => {
      if (filtroEstatus !== 'todos' && f.estatus !== filtroEstatus) return false;
      if (q) {
        const txt = `${f.folio_fiscal} ${f.folio_pedido} ${f.rfc} ${f.razon_social} ${f.correo_envio}`.toLowerCase();
        if (!txt.includes(q)) return false;
      }
      return true;
    });
  }, [facturas, busqueda, filtroEstatus]);

  const pedidosPendientesFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return pedidosSinFactura.filter((p) => {
      if (!q) return true;
      const txt = `${p.folio} ${p.cliente_nombre} ${p.cliente_correo} ${p.datos_fiscales_cliente?.rfc || ''}`.toLowerCase();
      return txt.includes(q);
    });
  }, [pedidosSinFactura, busqueda]);

  const pedidoEmitirSel = useMemo(
    () => pedidosSinFactura.find((p) => String(p.id_pedido) === String(formEmitir.id_pedido)) || null,
    [pedidosSinFactura, formEmitir.id_pedido]
  );

  const previewDesglose = useMemo(() => {
    const total = Number(pedidoEmitirSel?.monto_facturable || 0);
    const subtotal = Number((total / 1.16).toFixed(2));
    const iva = Number((total - subtotal).toFixed(2));
    return { subtotal, iva, total };
  }, [pedidoEmitirSel]);

  const hayFiltrosActivos =
    Boolean(busqueda.trim()) || (tab === 'facturas' && filtroEstatus !== 'todos');

  function limpiarFiltros() {
    setBusqueda('');
    setFiltroEstatus('todos');
  }

  function exportarCsvContable() {
    const cabeceras = [
      'Folio Fiscal UUID',
      'Pedido',
      'Fecha Emision',
      'RFC',
      'Razon Social',
      'Regimen Fiscal',
      'Uso CFDI',
      'CP Fiscal',
      'Correo Envio',
      'Subtotal MXN',
      'IVA 16% MXN',
      'Total MXN',
      'Estatus',
    ];
    const filas = facturasFiltradas.map((f) => [
      f.folio_fiscal,
      f.folio_pedido,
      fechaCorta(f.fecha_emision),
      f.rfc,
      f.razon_social,
      f.regimen_fiscal,
      f.uso_cfdi,
      f.cp_fiscal,
      f.correo_envio,
      Number(f.subtotal || 0).toFixed(2),
      Number(f.iva || 0).toFixed(2),
      Number(f.total || 0).toFixed(2),
      f.estatus,
    ]);
    const csv = [cabeceras, ...filas]
      .map((row) => row.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `facturas_cfdi40_sige_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notificarExito('Reporte contable listo', `Se exportaron ${facturasFiltradas.length} facturas CFDI 4.0.`);
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* Encabezado ejecutivo corporativo */}
      <div className="erp-page-header erp-users-header erp-anim-1" style={{ alignItems: 'flex-end', gap: 14 }}>
        <div>
          <h1 className="erp-page-title erp-users-title">Facturación CFDI 4.0</h1>
          <p className="erp-page-subtitle erp-users-subtitle">
            Consulta comprobantes autofacturados por clientes, emite CFDI 4.0 asistidos y gestiona cancelaciones SAT.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={facturasFiltradas.length === 0}
            onClick={exportarCsvContable}
            className="erp-btn erp-btn--secundario erp-btn--pill"
          >
            <ErpIcon name="download" size={15} />
            <span>Exportar CSV</span>
          </button>

          <button
            type="button"
            onClick={() => abrirEmitirParaPedido(null)}
            className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
          >
            <ErpIcon name="plus" size={15} />
            <span>Emitir CFDI 4.0</span>
          </button>
        </div>
      </div>

      {errorGeneral && (
        <ErpAlerta variante="error" banner titulo="No se pudo cargar Facturación CFDI 4.0">
          {errorGeneral}
        </ErpAlerta>
      )}

      {/* 4 Tarjetas KPI ejecutivas clicables */}
      <div className="erp-user-kpi-grid erp-anim-2">
        <button
          type="button"
          onClick={() => {
            setTab('facturas');
            setFiltroEstatus((prev) => (prev === 'emitida' ? 'todos' : 'emitida'));
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            tab === 'facturas' && filtroEstatus === 'emitida' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Facturas emitidas</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--exito" aria-hidden="true">
              <ErpIcon name="check" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.emitidas > 0 ? 'erp-user-kpi__value--exito' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.emitidas}
          </div>
          <span className="erp-user-kpi__meta">CFDI 4.0 vigentes</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('pendientes')}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            tab === 'pendientes' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Pedidos por facturar</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--alerta" aria-hidden="true">
              <ErpIcon name="clock" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.pendientes > 0 ? 'erp-user-kpi__value--alerta' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.pendientes}
          </div>
          <span className="erp-user-kpi__meta">Elegibles para emisión asistida</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setTab('facturas');
            setFiltroEstatus('emitida');
          }}
          className="erp-user-kpi erp-user-kpi--clickable"
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Total facturado</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--uva" aria-hidden="true">
              <ErpIcon name="wallet" size={16} />
            </span>
          </div>
          <div className={`erp-user-kpi__value ${kpis.totalFacturado === 0 ? 'erp-user-kpi__value--neutro' : ''}`}>
            {dineroMX(kpis.totalFacturado)}
          </div>
          <span className="erp-user-kpi__meta">Importe acumulado (IVA incl.)</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setTab('facturas');
            setFiltroEstatus((prev) => (prev === 'cancelada' ? 'todos' : 'cancelada'));
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            tab === 'facturas' && filtroEstatus === 'cancelada' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Canceladas SAT</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--baja" aria-hidden="true">
              <ErpIcon name="shield" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.canceladas > 0 ? 'erp-user-kpi__value--peligro' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.canceladas}
          </div>
          <span className="erp-user-kpi__meta">Con registro de motivo SAT</span>
        </button>
      </div>

      {/* Barra corporativa unificada: pestañas + búsqueda + filtro */}
      <div className="erp-workbar erp-workbar--users erp-anim-3" style={{ marginBottom: 0 }}>
        <div className="erp-workbar__top">
          <div className="erp-segmented">
            <button
              type="button"
              className={tab === 'facturas' ? 'activo' : ''}
              onClick={() => setTab('facturas')}
            >
              <ErpIcon name="wallet" size={14} />
              <span>Facturas Emitidas ({facturas.length})</span>
            </button>
            <button
              type="button"
              className={tab === 'pendientes' ? 'activo' : ''}
              onClick={() => setTab('pendientes')}
            >
              <ErpIcon name="clipboard" size={14} />
              <span>Pedidos sin Factura ({pedidosSinFactura.length})</span>
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="erp-users-count-pill">
              {tab === 'facturas'
                ? `${facturasFiltradas.length} ${facturasFiltradas.length === 1 ? 'factura' : 'facturas'}`
                : `${pedidosPendientesFiltrados.length} ${pedidosPendientesFiltrados.length === 1 ? 'pedido' : 'pedidos'}`}
            </span>
            <button
              type="button"
              onClick={() => cargarFacturacion()}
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
            <div className="erp-workbar__search erp-users-search" style={{ maxWidth: 380 }}>
              <input
                type="text"
                className="erp-input erp-users-search__input"
                style={{ paddingRight: busqueda ? 34 : 14 }}
                placeholder={
                  tab === 'facturas'
                    ? 'Buscar por UUID, pedido, RFC, razón social o correo...'
                    : 'Buscar por folio de pedido, cliente o RFC...'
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
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </div>

            {tab === 'facturas' && (
              <div className="erp-workbar__select" style={{ width: 215 }}>
                <ErpSelect
                  compact
                  value={filtroEstatus}
                  onChange={setFiltroEstatus}
                  searchable={false}
                  options={[
                    { value: 'todos', label: 'Todos los estatus', badge: facturas.length },
                    { value: 'emitida', label: 'Emitidas', badge: kpis.emitidas },
                    { value: 'cancelada', label: 'Canceladas', badge: kpis.canceladas },
                  ]}
                />
              </div>
            )}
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
              {tab === 'facturas' && filtroEstatus !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroEstatus('todos')}>
                  <span>Estatus: {ESTATUS_CFDI_META[filtroEstatus]?.label || filtroEstatus}</span>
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

      {/* TABLAS CORPORATIVAS */}
      {tab === 'facturas' ? (
        <div
          key={`cfdi-fact-${filtroEstatus}`}
          className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch"
        >
          <table className="erp-tabla erp-tabla--users">
            <thead>
              <tr>
                <th>Folio Fiscal / Pedido</th>
                <th>Receptor Fiscal</th>
                <th>Régimen y Uso SAT</th>
                <th>Importe (IVA 16%)</th>
                <th>Estatus</th>
                <th style={{ textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                    Cargando facturas CFDI 4.0...
                  </td>
                </tr>
              ) : facturasFiltradas.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 24, textAlign: 'center' }}>
                    <div className="erp-empty-bee">
                      <span className="erp-empty-bee__ico" aria-hidden="true">
                        <ErpAbejitaIcon variant="contorno" size={38} />
                      </span>
                      <span className="erp-empty-bee__title">No hay facturas CFDI 4.0 en esta vista</span>
                      <span className="erp-empty-bee__desc">
                        Las autofacturas generadas por tus compradores y los comprobantes emitidos desde SIGE Candy aparecerán aquí en tiempo real.
                      </span>
                      <button
                        type="button"
                        onClick={() => abrirEmitirParaPedido(null)}
                        className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                        style={{ marginTop: 4 }}
                      >
                        <ErpIcon name="plus" size={14} />
                        <span>Emitir CFDI 4.0</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                facturasFiltradas.map((f) => {
                  const meta = ESTATUS_CFDI_META[f.estatus] || ESTATUS_CFDI_META.emitida;
                  return (
                    <tr key={f.id_factura} style={{ opacity: f.estatus === 'cancelada' ? 0.68 : 1 }}>
                      <td>
                        <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 13, fontFamily: 'monospace' }}>
                          {String(f.folio_fiscal || '').slice(0, 18)}…
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--erp-text-2)', fontWeight: 600, marginTop: 2 }}>
                          Pedido: {f.folio_pedido}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 1 }}>
                          {fechaCorta(f.fecha_emision)}
                        </div>
                      </td>

                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div className="erp-user-avatar">{obtenerIniciales(f.razon_social)}</div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13.5 }}>
                              {f.razon_social}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', fontFamily: 'monospace' }}>
                              {f.rfc} · CP {f.cp_fiscal}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--erp-text)', fontSize: 12.5 }}>
                          Régimen {f.regimen_fiscal} · Uso {f.uso_cfdi}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                          {f.correo_envio}
                        </div>
                      </td>

                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 800, color: 'var(--erp-text)', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}>
                          {dineroMX(f.total)}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                          Sub {dineroMX(f.subtotal)} · IVA {dineroMX(f.iva)}
                        </div>
                      </td>

                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span className="erp-badge" style={{ background: meta.bg, color: meta.color, fontWeight: 700 }}>
                          <span className="erp-badge__dot" style={{ background: meta.dot }} />
                          <span>{meta.label}</span>
                        </span>
                      </td>

                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div className="erp-user-actions-row">
                          <button
                            type="button"
                            onClick={() => imprimirRepresentacionCfdi(f)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                            title="Abrir representación impresa / PDF"
                          >
                            <ErpIcon name="download" size={13} />
                            <span>PDF</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => abrirDetalleFactura(f)}
                            className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill erp-btn-user-compact"
                          >
                            <ErpIcon name="eye" size={13} />
                            <span>Detalle</span>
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
        <div key="cfdi-pendientes" className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch">
          <table className="erp-tabla erp-tabla--users">
            <thead>
              <tr>
                <th>Pedido Web</th>
                <th>Cliente</th>
                <th>Expediente Fiscal SAT</th>
                <th>Importe Facturable</th>
                <th style={{ textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={5} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                    Cargando pedidos elegibles...
                  </td>
                </tr>
              ) : pedidosPendientesFiltrados.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: 24, textAlign: 'center' }}>
                    <div className="erp-empty-bee">
                      <span className="erp-empty-bee__ico" aria-hidden="true">
                        <ErpAbejitaIcon variant="contorno" size={38} />
                      </span>
                      <span className="erp-empty-bee__title">No hay pedidos pendientes de facturar</span>
                      <span className="erp-empty-bee__desc">
                        Todos los pedidos vigentes ya cuentan con su comprobante CFDI 4.0 emitido.
                      </span>
                    </div>
                  </td>
                </tr>
              ) : (
                pedidosPendientesFiltrados.map((p) => {
                  const tieneRfc = Boolean(p.datos_fiscales_cliente?.rfc);
                  return (
                    <tr key={p.id_pedido}>
                      <td>
                        <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 13.5 }}>{p.folio}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                          {fechaCorta(p.fecha_pedido)}
                        </div>
                      </td>

                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div className="erp-user-avatar">{obtenerIniciales(p.cliente_nombre)}</div>
                          <div>
                            <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13.5 }}>
                              {p.cliente_nombre}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--erp-text-muted)' }}>
                              {p.cliente_correo || p.cliente_telefono || '—'}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td>
                        {tieneRfc ? (
                          <div>
                            <span className="erp-badge erp-user-verif erp-user-verif--ok">
                              <ErpIcon name="check" size={11} />
                              <span>RFC {p.datos_fiscales_cliente.rfc}</span>
                            </span>
                            <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 3 }}>
                              {p.datos_fiscales_cliente.razon_social}
                            </div>
                          </div>
                        ) : (
                          <span className="erp-badge erp-user-verif erp-user-verif--pending">
                            <ErpIcon name="clock" size={11} />
                            <span>Sin RFC guardado (captura manual)</span>
                          </span>
                        )}
                      </td>

                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 800, color: 'var(--erp-text)', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}>
                          {dineroMX(p.monto_facturable)}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                          Estado: {p.estado_pedido}
                        </div>
                      </td>

                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          onClick={() => abrirEmitirParaPedido(p)}
                          className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                        >
                          <ErpIcon name="plus" size={13} />
                          <span>Emitir CFDI</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ═══════════ DRAWER 1: EMITIR CFDI 4.0 ASISTIDO ═══════════ */}
      {mostrarEmitir &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawer ? 'cerrando' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) cerrarDrawers();
            }}
          >
            <aside className="erp-drawer erp-drawer--md erp-drawer--uva" role="dialog" aria-modal="true">
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Emisión Asistida · SAT CFDI 4.0</span>
                  <h3 className="erp-drawer__title">Emitir Factura CFDI 4.0</h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawers} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <form onSubmit={manejarEmitirCfdi} style={{ display: 'contents' }}>
                <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <span className="erp-form-section__title">Pedido a facturar</span>
                    </div>

                    <div>
                      <label className="erp-label">Selecciona pedido sin factura *</label>
                      <ErpSelect
                        value={formEmitir.id_pedido}
                        onChange={seleccionarPedidoEnDrawer}
                        searchable
                        placeholder="Buscar por folio CND-... o cliente..."
                        options={pedidosSinFactura.map((p) => ({
                          value: String(p.id_pedido),
                          label: `${p.folio} · ${p.cliente_nombre} (${dineroMX(p.monto_facturable)})`,
                          badge: p.datos_fiscales_cliente?.rfc || 'Sin RFC',
                        }))}
                      />
                    </div>
                  </section>

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">02</span>
                      <span className="erp-form-section__title">Datos fiscales del receptor (CFDI 4.0)</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 10 }}>
                        <div>
                          <label className="erp-label">RFC del receptor *</label>
                          <input
                            required
                            maxLength={13}
                            className="erp-input"
                            style={{ textTransform: 'uppercase', fontFamily: 'monospace', fontWeight: 700 }}
                            placeholder="XAXX010101000"
                            value={formEmitir.rfc}
                            onChange={(e) => setFormEmitir((p) => ({ ...p, rfc: e.target.value.toUpperCase() }))}
                          />
                        </div>
                        <div>
                          <label className="erp-label">C.P. Fiscal *</label>
                          <input
                            required
                            maxLength={5}
                            className="erp-input"
                            placeholder="72000"
                            value={formEmitir.cp_fiscal}
                            onChange={(e) => setFormEmitir((p) => ({ ...p, cp_fiscal: e.target.value.replace(/\D/g, '') }))}
                          />
                        </div>
                      </div>

                      <div>
                        <label className="erp-label">Razón Social / Nombre exacto (Constancia SAT) *</label>
                        <input
                          required
                          className="erp-input"
                          style={{ textTransform: 'uppercase' }}
                          placeholder="NOMBRE O RAZÓN SOCIAL SIN RÉGIMEN SOCIETARIO"
                          value={formEmitir.razon_social}
                          onChange={(e) => setFormEmitir((p) => ({ ...p, razon_social: e.target.value.toUpperCase() }))}
                        />
                      </div>

                      <div>
                        <label className="erp-label">Régimen Fiscal SAT *</label>
                        <ErpSelect
                          value={formEmitir.regimen_fiscal}
                          onChange={(v) => setFormEmitir((p) => ({ ...p, regimen_fiscal: v }))}
                          searchable={false}
                          options={REGIMENES_SAT}
                        />
                      </div>

                      <div>
                        <label className="erp-label">Uso del CFDI *</label>
                        <ErpSelect
                          value={formEmitir.uso_cfdi}
                          onChange={(v) => setFormEmitir((p) => ({ ...p, uso_cfdi: v }))}
                          searchable={false}
                          options={USOS_CFDI}
                        />
                      </div>

                      <div>
                        <label className="erp-label">Correo electrónico de envío *</label>
                        <input
                          type="email"
                          required
                          className="erp-input"
                          placeholder="facturacion@cliente.com"
                          value={formEmitir.correo_envio}
                          onChange={(e) => setFormEmitir((p) => ({ ...p, correo_envio: e.target.value }))}
                        />
                      </div>

                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', color: 'var(--erp-text)' }}>
                        <input
                          type="checkbox"
                          checked={formEmitir.guardar_en_perfil}
                          onChange={(e) => setFormEmitir((p) => ({ ...p, guardar_en_perfil: e.target.checked }))}
                        />
                        <span>Guardar estos datos fiscales en el expediente del cliente</span>
                      </label>
                    </div>
                  </section>

                  {pedidoEmitirSel && (
                    <div
                      style={{
                        padding: 14,
                        borderRadius: 14,
                        background: '#FAF8FC',
                        border: '1px solid #ECE7F2',
                        display: 'grid',
                        gap: 6,
                        fontSize: 13,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--erp-text-muted)' }}>
                        <span>Subtotal</span>
                        <span>{dineroMX(previewDesglose.subtotal)}</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--erp-text-muted)' }}>
                        <span>IVA trasladado (16%)</span>
                        <span>{dineroMX(previewDesglose.iva)}</span>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          borderTop: '1px solid #EAE2F3',
                          paddingTop: 7,
                          fontSize: 16,
                          fontWeight: 900,
                          color: 'var(--erp-uva)',
                        }}
                      >
                        <span>Total a timbrar (MXN)</span>
                        <span>{dineroMX(previewDesglose.total)}</span>
                      </div>
                    </div>
                  )}
                </div>

                <footer className="erp-drawer__foot">
                  <button type="button" onClick={cerrarDrawers} className="erp-btn erp-btn--secundario erp-btn--pill">
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={emitiendo || !formEmitir.id_pedido}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{emitiendo ? 'Emitiendo...' : 'Emitir CFDI 4.0'}</span>
                  </button>
                </footer>
              </form>
            </aside>
          </div>,
          document.body
        )}

      {/* ═══════════ DRAWER 2: DETALLE DE FACTURA Y CANCELACIÓN SAT ═══════════ */}
      {facturaActiva &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawer ? 'cerrando' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) cerrarDrawers();
            }}
          >
            <aside
              className={`erp-drawer erp-drawer--md ${
                facturaActiva.estatus === 'cancelada' ? 'erp-drawer--danger' : 'erp-drawer--success'
              }`}
              role="dialog"
              aria-modal="true"
            >
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Comprobante Fiscal Digital · CFDI 4.0</span>
                  <h3 className="erp-drawer__title">Pedido {facturaActiva.folio_pedido}</h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawers} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                {facturaActiva.estatus === 'cancelada' ? (
                  <ErpAlerta variante="error" compacto titulo="Comprobante cancelado ante SAT">
                    Esta factura fue cancelada. El pedido {facturaActiva.folio_pedido} puede volver a facturarse desde la pestaña Pedidos sin Factura.
                  </ErpAlerta>
                ) : (
                  <ErpAlerta variante="exito" compacto titulo="Comprobante CFDI 4.0 vigente">
                    Emitido el <b>{fechaCorta(facturaActiva.fecha_emision)}</b> y disponible en tiempo real en el portal del cliente.
                  </ErpAlerta>
                )}

                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">01</span>
                    <span className="erp-form-section__title">Datos del comprobante y receptor</span>
                  </div>

                  <div
                    style={{
                      padding: 14,
                      borderRadius: 14,
                      background: '#FAF8FC',
                      border: '1px solid #ECE7F2',
                      display: 'grid',
                      gap: 7,
                      fontSize: 13,
                    }}
                  >
                    <div>
                      <span style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', display: 'block' }}>
                        Folio Fiscal (UUID)
                      </span>
                      <code style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 12 }}>
                        {facturaActiva.folio_fiscal}
                      </code>
                    </div>
                    <div><b>Receptor:</b> {facturaActiva.razon_social}</div>
                    <div><b>RFC:</b> <code>{facturaActiva.rfc}</code> · <b>C.P.:</b> {facturaActiva.cp_fiscal}</div>
                    <div><b>Régimen SAT:</b> {facturaActiva.regimen_fiscal} · <b>Uso CFDI:</b> {facturaActiva.uso_cfdi}</div>
                    <div><b>Correo envío:</b> {facturaActiva.correo_envio}</div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                      <button
                        type="button"
                        onClick={() => imprimirRepresentacionCfdi(facturaActiva)}
                        className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill"
                      >
                        <ErpIcon name="download" size={13} />
                        <span>Imprimir / Guardar PDF</span>
                      </button>
                    </div>
                  </div>
                </section>

                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">02</span>
                    <span className="erp-form-section__title">Desglose fiscal</span>
                  </div>

                  <div
                    style={{
                      padding: 14,
                      borderRadius: 14,
                      background: '#FFFFFF',
                      border: '1px solid #ECE7F2',
                      display: 'grid',
                      gap: 6,
                      fontSize: 13,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--erp-text-muted)' }}>
                      <span>Subtotal</span>
                      <span>{dineroMX(facturaActiva.subtotal)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--erp-text-muted)' }}>
                      <span>IVA trasladado (16%)</span>
                      <span>{dineroMX(facturaActiva.iva)}</span>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        borderTop: '1px solid #EAE2F3',
                        paddingTop: 8,
                        fontSize: 16,
                        fontWeight: 900,
                        color: 'var(--erp-uva)',
                      }}
                    >
                      <span>Total MXN</span>
                      <span>{dineroMX(facturaActiva.total)}</span>
                    </div>
                  </div>
                </section>

                {facturaActiva.estatus !== 'cancelada' && (
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">03</span>
                      <span className="erp-form-section__title">Cancelación fiscal SAT</span>
                    </div>

                    {!mostrarCancelacion ? (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <small style={{ fontSize: 12, color: 'var(--erp-text-muted)', maxWidth: 270 }}>
                          ¿Error en RFC, régimen o uso CFDI? Cancela este comprobante para habilitar su re-emisión.
                        </small>
                        <button
                          type="button"
                          onClick={() => setMostrarCancelacion(true)}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          style={{ color: '#B91C1C', borderColor: '#FECACA' }}
                        >
                          Cancelar CFDI
                        </button>
                      </div>
                    ) : (
                      <ErpAlerta variante="error" compacto apilado titulo="Confirmar cancelación SAT">
                        <div style={{ marginBottom: 8 }}>
                          Elige la clave oficial de motivo de cancelación SAT y confirma para liberar el pedido.
                        </div>
                        <div style={{ marginBottom: 10 }}>
                          <ErpSelect
                            compact
                            value={motivoSat}
                            onChange={setMotivoSat}
                            searchable={false}
                            options={MOTIVOS_CANCELACION_SAT}
                          />
                        </div>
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
                            disabled={cancelando}
                            onClick={confirmarCancelacionCfdi}
                            className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                          >
                            {cancelando ? 'Cancelando...' : 'Confirmar cancelación SAT'}
                          </button>
                        </div>
                      </ErpAlerta>
                    )}
                  </section>
                )}
              </div>

              <footer className="erp-drawer__foot">
                <button type="button" onClick={cerrarDrawers} className="erp-btn erp-btn--secundario erp-btn--pill">
                  Cerrar
                </button>
              </footer>
            </aside>
          </div>,
          document.body
        )}
    </div>
  );
}
