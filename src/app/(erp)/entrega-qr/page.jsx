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
 * - **Escáner QR real multi-dispositivo (`<ErpQrScanner />`):** cámara en vivo con selector de
 *   dispositivo (`videoinput`), decodificación híbrida (`BarcodeDetector` + `jsqr`), linterna,
 *   lectura desde imagen/captura y soporte para pistola lectora física USB / Bluetooth (HID) o
 *   captura manual de folio.
 * - **Recepción en sucursal:** cambia el pedido a `listo_recoger` y registra `fecha_recepcion_sucursal`,
 *   reflejándose en vivo sin F5 en el rastreador de `#/cuenta/pedidos` del cliente.
 * - **Entrega protegida (`RN_S13` / `RN_05_02`):** bloquea la entrega mientras no coincida exactamente
 *   el Código QR/Folio del cliente y mientras el pago no esté confirmado (con opción de confirmar
 *   cobro en efectivo en mostrador si aplica).
 * - **Tercero autorizado (`FA_05_01`):** captura nombre de quien recoge y observaciones de acuse.
 * - **No reclamados (`FA_05_02`):** alerta automática a los 5 días (recordatorio WhatsApp) y 10 días
 *   (retorno a Sucursal 2 Norte con abono automático a Saldo a Favor bajo política cero efectivo).
 * - **Buscador Global (`Ctrl + K`):** soporta salto directo vía `?ver=<id_pedido>` y evento
 *   `sige-ver-registro`.
 *
 * Sincronización en tiempo real (Cero F5):
 * - Suscrito a `tbl_pedidos` vía Supabase Realtime para ver pedidos nuevos al instante.
 * - Emite `publicarPingCuentaCliente(...)` en cada transición para refrescar al instante la tienda pública.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import { createClient } from '@/lib/supabase/client';
import { notificarError, notificarExito, notificarInfo } from '@/lib/erp/notificaciones';
import {
  CANAL_SYNC_CUENTA_CLIENTE,
  publicarPingCuentaCliente,
} from '@/lib/ecommerce/notificacionesTienda';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpAlerta from '@/components/erp/ErpAlerta';
import ErpAbejitaIcon from '@/components/erp/ErpAbejitaIcon';
import ErpQrScanner from '@/components/erp/ErpQrScanner';

/* ─────────── UTILIDADES DE FORMATO Y CATÁLOGOS VISUALES ─────────── */

const ESTADOS_PEDIDO_META = {
  recibido: { label: 'Por recibir', bg: '#F4EEFA', color: '#3C1053', dot: '#5B21B6' },
  en_surtido: { label: 'En surtido (2 Norte)', bg: '#FFFBEB', color: '#B45309', dot: '#D97706' },
  listo_recoger: { label: 'Listo en sucursal', bg: '#EFF6FF', color: '#1D4ED8', dot: '#2563EB' },
  entregado: { label: 'Entregado', bg: '#ECFDF5', color: '#047857', dot: '#10B981' },
  cancelado: { label: 'Retornado / Cancelado', bg: '#FEF2F2', color: '#B91C1C', dot: '#EF4444' },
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
 * @param {number|string} n Monto numérico.
 * @returns {string} Cantidad formateada en MXN.
 */
function dineroMX(n) {
  return (
    '$' +
    Number(n || 0).toLocaleString('es-MX', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

/**
 * Formatea una marca temporal ISO a fecha y hora legible de Puebla.
 *
 * @param {string|null} iso Timestamp ISO.
 * @returns {string} Fecha formateada o guion largo.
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
 * Extrae hasta dos iniciales limpias del nombre completo del cliente.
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
 * Construye enlace directo de WhatsApp hacia el cliente con mensaje prellenado.
 *
 * @param {string} telefono Celular del cliente.
 * @param {string} mensaje Texto prellenado.
 * @returns {string} URL `https://wa.me/...`.
 */
function enlaceWhatsApp(telefono, mensaje) {
  const digitos = String(telefono || '').replace(/\D/g, '');
  const conLada = digitos.length === 10 ? `52${digitos}` : digitos;
  return `https://wa.me/${conLada}?text=${encodeURIComponent(mensaje)}`;
}

function escaparHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Genera e imprime la **Etiqueta de Despacho y Acuse Click & Collect (`FO_02`)** con Código QR grande,
 * sucursal destino, sello legal (`RN_03_03` / `RN_06_01`) y línea de firma física.
 *
 * @param {Object} pedido Registro del pedido Click & Collect.
 * @returns {Promise<void>}
 */
async function imprimirEtiquetaAcuseFo02(pedido) {
  let qrDataUrl = '';
  try {
    qrDataUrl = await QRCode.toDataURL(pedido.codigo_qr || pedido.folio, {
      width: 240,
      margin: 1,
      color: { dark: '#2E1038', light: '#FFFFFF' },
    });
  } catch {}

  const win = window.open('', '_blank', 'width=720,height=880');
  if (!win) {
    notificarError('Ventana bloqueada', 'Permite ventanas emergentes para imprimir la etiqueta de entrega.');
    return;
  }

  win.document.open();
  win.document.write(`<!doctype html><html lang="es-MX"><head><meta charset="utf-8"/>
    <title>Etiqueta y Acuse ${escaparHtml(pedido.folio)} · Dulcerías Candy</title>
    <style>
      body{font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#181222;margin:26px;}
      .card{border:2px solid #3B0D54;border-radius:16px;padding:22px;max-width:560px;margin:0 auto;}
      .head{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #EFEAF6;padding-bottom:12px;margin-bottom:16px;}
      .brand{font-size:20px;font-weight:900;color:#3B0D54;}.brand span{color:#EC008C;}
      .qr{text-align:center;padding:14px;background:#FAF8FC;border:1px solid #E5DDF0;border-radius:14px;margin:14px 0;}
      .meta{font-size:13px;line-height:1.65;}
      .legal{margin-top:14px;padding:10px 12px;border-radius:10px;background:#FFFBEB;border:1px solid #FDE68A;font-size:11.5px;color:#78350F;}
      .firma{margin-top:34px;border-top:1px solid #3B0D54;padding-top:6px;text-align:center;font-size:12px;color:#5B5468;}
    </style></head><body>
    <div class="card">
      <div class="head">
        <div><div class="brand">Dulcerías <span>Candy</span></div><div style="font-size:11.5px;color:#6B627B;">Etiqueta Click &amp; Collect y Acuse de Entrega</div></div>
        <div style="text-align:right;font-size:12px;"><b>${escaparHtml(pedido.folio)}</b><br/>${escaparHtml(fechaCorta(pedido.fecha_pedido))}</div>
      </div>
      <div class="meta">
        <div><b>Titular:</b> ${escaparHtml(pedido.cliente_nombre)} · Tel: ${escaparHtml(pedido.cliente_telefono || '—')}</div>
        <div><b>Modalidad:</b> Click &amp; Collect (Recolección en Sucursal)</div>
        <div><b>Sucursal destino:</b> ${escaparHtml(pedido.sucursal_recoleccion || 'Sucursal 2 Norte')}</div>
        <div><b>Artículos:</b> ${escaparHtml(pedido.total_piezas)} pieza(s) · <b>Total cubierto:</b> ${escaparHtml(dineroMX(pedido.monto_total_cubierto))}</div>
      </div>
      <div class="qr">
        ${qrDataUrl ? `<img src="${qrDataUrl}" width="200" height="200" alt="QR" style="display:block;margin:0 auto;" />` : ''}
        <div style="font-family:monospace;font-weight:800;font-size:14px;color:#3B0D54;margin-top:8px;">${escaparHtml(pedido.codigo_qr)}</div>
      </div>
      <div class="meta" style="font-size:12px;">
        [ &nbsp; ] Sello inviolable Dulcerías Candy verificado íntegro al entregar.
      </div>
      <div class="legal">
        <b>Nota legal:</b> No se realizan devoluciones en efectivo (política cero efectivo). Cualquier incidencia por producto dañado o faltante debe reportarse con fotografía dentro de las primeras <b>24 horas naturales</b> posteriores a la entrega.
      </div>
      <div class="firma">Nombre, fecha y firma de quien recibe (${escaparHtml(pedido.recibido_por_nombre || pedido.cliente_nombre)})</div>
    </div>
    <script>window.onload=()=>window.print();</script></body></html>`);
  win.document.close();
}

/* ─────────── COMPONENTE PRINCIPAL: RECEPCIÓN Y ENTREGA QR ─────────── */

/**
 * Pantalla corporativa **Recepción y Entrega QR** de SIGE Candy.
 * Integra escaneo real por cámara seleccionable, pistola USB/BT, KPIs clicables,
 * barra `.erp-workbar`, tabla `.erp-tabla--users` y drawer de validación `RN_S13`.
 *
 * @returns {JSX.Element} Vista administrativa de entregas Click & Collect.
 */
export default function EntregaQrPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const inputEscanerRef = useRef(null);

  const [pedidos, setPedidos] = useState([]);
  const [sucursales, setSucursales] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [errorGeneral, setErrorGeneral] = useState('');

  // Escáner rápido, cámara y filtros
  const [codigoEscaneado, setCodigoEscaneado] = useState('');
  const [escanerAbierto, setEscanerAbierto] = useState(false);
  const [modoEscanerDestino, setModoEscanerDestino] = useState('global'); // 'global' | 'drawer'
  const [busqueda, setBusqueda] = useState('');
  const [filtroSucursal, setFiltroSucursal] = useState('todas');
  const [filtroEstado, setFiltroEstado] = useState('activos');

  // Drawer lateral de validación y entrega
  const [pedidoActivo, setPedidoActivo] = useState(null);
  const [cerrandoDrawer, setCerrandoDrawer] = useState(false);
  const [codigoVerificacion, setCodigoVerificacion] = useState('');
  const [esTercero, setEsTercero] = useState(false);
  const [nombreTercero, setNombreTercero] = useState('');
  const [selloIntegro, setSelloIntegro] = useState(true);
  const [confirmarEfectivo, setConfirmarEfectivo] = useState(false);
  const [observaciones, setObservaciones] = useState('');
  const [procesando, setProcesando] = useState(false);
  const [errorDrawer, setErrorDrawer] = useState('');

  /**
   * Obtiene los encabezados de autenticación corporativa (`Bearer` aislado de SIGE Candy).
   *
   * @returns {Promise<Record<string, string>|null>} Encabezados de autorización.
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
   * @param {{ silencioso?: boolean }} [opciones] Modo de refresco sin bloquear UI.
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
          router.replace('/inicio');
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
    let canalBroadcast = null;
    let ultimoSyncFoco = 0;

    const disparar = (inmediato = false) => {
      if (timerDebounce) clearTimeout(timerDebounce);
      timerDebounce = setTimeout(
        () => cargarBandeja({ silencioso: true }),
        inmediato ? 70 : 180
      );
    };

    const canal = supabase
      .channel('sige-entrega-qr-vivo')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_pedidos' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_movimientos_saldo' }, () => disparar())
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
      if (timerDebounce) clearTimeout(timerDebounce);
      document.removeEventListener('visibilitychange', alRetomarFoco);
      window.removeEventListener('focus', alRetomarFoco);
      try {
        canalBroadcast?.close();
      } catch {}
      supabase.removeChannel(canal);
    };
  }, [router, supabase, cargarBandeja]);

  /**
   * Abre el drawer de validación para un pedido concreto, precargando opcionalmente el código escaneado.
   *
   * @param {Object} pedido Pedido seleccionado.
   * @param {string} [codigoPrellenado=''] Código QR o folio recién escaneado.
   * @returns {void}
   */
  const abrirDrawerPedido = useCallback((pedido, codigoPrellenado = '') => {
    setCerrandoDrawer(false);
    setPedidoActivo(pedido);
    setCodigoVerificacion(codigoPrellenado);
    setEsTercero(false);
    setNombreTercero('');
    setSelloIntegro(true);
    setConfirmarEfectivo(false);
    setObservaciones(pedido.observaciones_entrega || '');
    setErrorDrawer('');
  }, []);

  /**
   * Cierra el drawer respetando su transición de salida (200 ms).
   *
   * @returns {void}
   */
  const cerrarDrawerPedido = useCallback(() => {
    if (cerrandoDrawer || procesando) return;
    setCerrandoDrawer(true);
    setTimeout(() => {
      setPedidoActivo(null);
      setCerrandoDrawer(false);
    }, 200);
  }, [cerrandoDrawer, procesando]);

  // Salto directo desde el Buscador Global Ctrl + K (?ver=<id_pedido> o evento sige-ver-registro)
  useEffect(() => {
    if (cargando || typeof window === 'undefined') return undefined;

    const abrirPorId = (verId) => {
      if (!verId) return;
      const encontrado = pedidos.find(
        (p) =>
          String(p.id_pedido) === String(verId) ||
          String(p.folio || '').toUpperCase() === String(verId).toUpperCase()
      );
      if (encontrado) {
        abrirDrawerPedido(encontrado);
      }
      router.replace('/entrega-qr', { scroll: false });
    };

    const raf = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.search);
      const ver = params.get('ver');
      if (ver) abrirPorId(ver);
    });

    const alEvento = (e) => {
      if (e.detail?.ruta === '/entrega-qr' && e.detail?.ver) {
        abrirPorId(e.detail.ver);
      }
    };

    window.addEventListener('sige-ver-registro', alEvento);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('sige-ver-registro', alEvento);
    };
  }, [cargando, pedidos, abrirDrawerPedido, router]);

  // Bloqueo de scroll y cierre con Escape para el drawer lateral
  useEffect(() => {
    if (!pedidoActivo || escanerAbierto) {
      if (!escanerAbierto) document.body.style.overflow = '';
      return undefined;
    }

    document.body.style.overflow = 'hidden';
    const alEscape = (e) => {
      if (e.key === 'Escape') cerrarDrawerPedido();
    };
    document.addEventListener('keydown', alEscape);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', alEscape);
    };
  }, [pedidoActivo, escanerAbierto, cerrarDrawerPedido]);

  /**
   * Localiza un pedido por su Código QR o Folio exacto (desde cámara, pistola USB o entrada manual)
   * y abre el drawer listo para entregar con el candado QR pre-validado.
   *
   * @param {string} valorCrudo Código escaneado o tecleado.
   * @param {'camara'|'imagen'|'pistola'|'manual'} [origen='manual'] Medio de captura.
   * @returns {void}
   */
  const localizarYValidarCodigo = useCallback(
    (valorCrudo, origen = 'manual') => {
      const limpio = String(valorCrudo || '').trim().toUpperCase();
      if (!limpio) return;

      // Si el escáner fue lanzado desde el drawer de un pedido abierto, valida contra ese pedido
      if (modoEscanerDestino === 'drawer' && pedidoActivo) {
        setCodigoVerificacion(limpio);
        const coincide =
          limpio === String(pedidoActivo.codigo_qr || '').trim().toUpperCase() ||
          limpio === String(pedidoActivo.folio || '').trim().toUpperCase();

        if (coincide) {
          notificarExito(
            'Código QR verificado',
            `El código corresponde al pedido ${pedidoActivo.folio}. Entrega desbloqueada.`
          );
        } else {
          notificarError(
            'Código QR no coincide',
            `Leíste "${limpio}", pero este expediente corresponde al folio ${pedidoActivo.folio}.`
          );
        }
        return;
      }

      const encontrado = pedidos.find(
        (p) =>
          String(p.codigo_qr || '').trim().toUpperCase() === limpio ||
          String(p.folio || '').trim().toUpperCase() === limpio
      );

      if (!encontrado) {
        notificarError(
          'Código no encontrado',
          `No existe ningún pedido Click & Collect con el código "${limpio}".`
        );
        return;
      }

      const etiquetaOrigen =
        origen === 'camara'
          ? 'Cámara en vivo'
          : origen === 'imagen'
            ? 'Imagen QR'
            : origen === 'pistola'
              ? 'Pistola lectora'
              : 'Lector rápido';

      notificarInfo(
        `Pedido ${encontrado.folio} localizado`,
        `Escaneado vía ${etiquetaOrigen}. Revisa el paquete y confirma la entrega.`
      );
      abrirDrawerPedido(encontrado, limpio);
      setCodigoEscaneado('');
    },
    [modoEscanerDestino, pedidoActivo, pedidos, abrirDrawerPedido]
  );

  /**
   * Manejador del formulario de lectura rápida (pistola USB/BT o captura manual + Enter).
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento submit.
   * @returns {void}
   */
  function manejarSubmitEscanerRapido(e) {
    e.preventDefault();
    setModoEscanerDestino('global');
    localizarYValidarCodigo(codigoEscaneado, 'manual');
  }

  /**
   * Ejecuta una acción controlada (`recibir_sucursal`, `marcar_pagado_mostrador`,
   * `confirmar_entrega` o `retornar_no_reclamado`) vía `PATCH /api/admin/entrega-qr`
   * y dispara el ping en tiempo real hacia la tienda del cliente.
   *
   * @param {string} accion Identificador de la transición operativa.
   * @param {Object} [extraPayload={}] Datos complementarios según la acción.
   * @param {Object|null} [pedidoObjetivo=null] Pedido a operar (por defecto `pedidoActivo`).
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

      if (objetivo.id_cliente) {
        publicarPingCuentaCliente(
          objetivo.id_cliente,
          accion === 'retornar_no_reclamado' ? 'saldo' : 'pedido'
        );
      }

      await cargarBandeja({ silencioso: true });

      if (accion === 'confirmar_entrega' || accion === 'retornar_no_reclamado') {
        setCerrandoDrawer(true);
        setTimeout(() => {
          setPedidoActivo(null);
          setCerrandoDrawer(false);
        }, 180);
      }
    } catch (err) {
      setErrorDrawer(err.message);
      notificarError('Operación bloqueada', err.message);
    } finally {
      setProcesando(false);
    }
  }

  /* ─────────── MÉTRICAS KPI Y FILTROS DERIVADOS ─────────── */

  const kpis = useMemo(() => {
    const porRecibir = pedidos.filter((p) => ['recibido', 'en_surtido'].includes(p.estado_pedido)).length;
    const listos = pedidos.filter((p) => p.estado_pedido === 'listo_recoger').length;
    const alertas = pedidos.filter((p) => p.alerta_recordatorio_5d || p.alerta_retorno_10d).length;
    const entregados = pedidos.filter((p) => p.estado_pedido === 'entregado').length;
    return { porRecibir, listos, alertas, entregados };
  }, [pedidos]);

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

  const opcionesEstado = useMemo(
    () => [
      { value: 'activos', label: 'Activos (Por recibir + Listos)', badge: kpis.porRecibir + kpis.listos },
      { value: 'por_recibir', label: 'Por recibir en sucursal', badge: kpis.porRecibir },
      { value: 'listo_recoger', label: 'Listos para entregar', badge: kpis.listos },
      { value: 'alertas', label: 'Sin reclamar (+5 / +10 días)', badge: kpis.alertas },
      { value: 'entregado', label: 'Entregados', badge: kpis.entregados },
      {
        value: 'cancelado',
        label: 'Retornados / Cancelados',
        badge: pedidos.filter((p) => p.estado_pedido === 'cancelado').length,
      },
      { value: 'todos', label: 'Todos los pedidos', badge: pedidos.length },
    ],
    [kpis, pedidos]
  );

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

  const hayFiltrosActivos =
    Boolean(busqueda.trim()) || filtroSucursal !== 'todas' || filtroEstado !== 'activos';

  function limpiarFiltros() {
    setBusqueda('');
    setFiltroSucursal('todas');
    setFiltroEstado('activos');
  }

  function alternarKpiFiltro(estadoDestino) {
    setFiltroEstado((prev) => (prev === estadoDestino ? 'activos' : estadoDestino));
  }

  const etiquetaEstadoActivo =
    opcionesEstado.find((o) => o.value === filtroEstado)?.label || filtroEstado;

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* Encabezado ejecutivo corporativo */}
      <div className="erp-page-header erp-users-header erp-anim-1" style={{ alignItems: 'flex-end', gap: 14 }}>
        <div>
          <h1 className="erp-page-title erp-users-title">Recepción y Entrega QR</h1>
          <p className="erp-page-subtitle erp-users-subtitle">
            Recibe paquetes Click &amp; Collect en sucursal y valida entregas en mostrador con cámara, pistola USB o folio.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => {
              setModoEscanerDestino('global');
              setEscanerAbierto(true);
            }}
            className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
          >
            <ErpIcon name="camera" size={16} />
            <span>Escanear QR con Cámara</span>
          </button>
        </div>
      </div>

      {/* Alerta crítica si falla la carga */}
      {errorGeneral && (
        <ErpAlerta variante="error" banner titulo="No se pudo cargar la bandeja de entregas">
          {errorGeneral}
        </ErpAlerta>
      )}

      {/* 4 Tarjetas KPI ejecutivas clicables (--erp-*) */}
      <div className="erp-user-kpi-grid erp-anim-2">
        <button
          type="button"
          onClick={() => alternarKpiFiltro('por_recibir')}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            filtroEstado === 'por_recibir' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Por recibir en sucursal</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--uva" aria-hidden="true">
              <ErpIcon name="box" size={16} />
            </span>
          </div>
          <div className={`erp-user-kpi__value ${kpis.porRecibir === 0 ? 'erp-user-kpi__value--neutro' : ''}`}>
            {kpis.porRecibir}
          </div>
          <span className="erp-user-kpi__meta">En tránsito o surtido desde 2 Norte</span>
        </button>

        <button
          type="button"
          onClick={() => alternarKpiFiltro('listo_recoger')}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            filtroEstado === 'listo_recoger' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Listos para entregar</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--uva" aria-hidden="true">
              <ErpIcon name="qrcode" size={16} />
            </span>
          </div>
          <div className={`erp-user-kpi__value ${kpis.listos === 0 ? 'erp-user-kpi__value--neutro' : ''}`}>
            {kpis.listos}
          </div>
          <span className="erp-user-kpi__meta">En resguardo esperando QR del cliente</span>
        </button>

        <button
          type="button"
          onClick={() => alternarKpiFiltro('alertas')}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            filtroEstado === 'alertas' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Sin reclamar (+5 / +10 d)</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--alerta" aria-hidden="true">
              <ErpIcon name="alert" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.alertas > 0 ? 'erp-user-kpi__value--alerta' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.alertas}
          </div>
          <span className="erp-user-kpi__meta">Recordatorio WA o retorno a Saldo</span>
        </button>

        <button
          type="button"
          onClick={() => alternarKpiFiltro('entregado')}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            filtroEstado === 'entregado' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Entregas completadas</span>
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
          <span className="erp-user-kpi__meta">Con candado QR y acuse digital</span>
        </button>
      </div>

      {/* Estación de escaneo rápido: Pistola USB / Cámara / Folio manual */}
      <form onSubmit={manejarSubmitEscanerRapido} className="erp-qr-quickbar erp-anim-2">
        <div className="erp-qr-quickbar__head">
          <div className="erp-qr-quickbar__lead">
            <span className="erp-qr-quickbar__ico" aria-hidden="true">
              <ErpIcon name="scan" size={20} />
            </span>
            <div>
              <h2 style={{ margin: 0, fontSize: 15.5, fontWeight: 800, color: 'var(--erp-text)' }}>
                Estación de Validación Rápida (Cámara · Pistola USB · Folio)
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--erp-text-muted)' }}>
                Dispara con pistola lectora 2D, escribe el folio <b>CND-...</b> o abre la cámara seleccionable para escanear el celular del cliente.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setModoEscanerDestino('global');
              setEscanerAbierto(true);
            }}
            className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill"
          >
            <ErpIcon name="camera" size={14} />
            <span>Elegir cámara / escanear</span>
          </button>
        </div>

        <div className="erp-qr-quickbar__form">
          <div className="erp-qr-quickbar__input-wrap">
            <input
              ref={inputEscanerRef}
              type="text"
              className="erp-input erp-qr-quickbar__input"
              placeholder="Escanea con pistola USB (QR-CND-...) o captura el folio y presiona Enter"
              value={codigoEscaneado}
              onChange={(e) => setCodigoEscaneado(e.target.value)}
              autoComplete="off"
            />
            <span
              style={{
                position: 'absolute',
                left: 14,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--erp-uva)',
                pointerEvents: 'none',
                display: 'inline-flex',
              }}
            >
              <ErpIcon name="qrcode" size={16} />
            </span>
          </div>

          <button
            type="submit"
            disabled={!codigoEscaneado.trim()}
            className="erp-btn erp-btn--primario erp-btn--pill"
          >
            <ErpIcon name="search" size={15} />
            <span>Localizar pedido</span>
          </button>
        </div>
      </form>

      {/* Banner degradado automático cuando hay pedidos sin reclamar (+5 / +10 días) */}
      {kpis.alertas > 0 && (
        <ErpAlerta
          variante="alerta"
          banner
          titulo={
            kpis.alertas === 1
              ? '1 paquete lleva 5 o más días sin reclamar en sucursal'
              : `${kpis.alertas} paquetes llevan 5 o más días sin reclamar`
          }
          acciones={
            <button
              type="button"
              onClick={() => alternarKpiFiltro('alertas')}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-user-lock-banner__btn"
            >
              {filtroEstado === 'alertas' ? 'Ver activos' : 'Filtrar alertas'}
            </button>
          }
        >
          Envía un recordatorio por WhatsApp a partir del día 5 o ejecuta el retorno a Sucursal 2 Norte con abono a Saldo a Favor al cumplir 10 días (política cero efectivo).
        </ErpAlerta>
      )}

      {/* Barra corporativa de búsqueda y filtros (.erp-workbar) */}
      <div className="erp-workbar erp-workbar--users erp-anim-3" style={{ marginBottom: 0 }}>
        <div className="erp-workbar__filters" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, flexWrap: 'wrap', minWidth: 260 }}>
            <div className="erp-workbar__search erp-users-search" style={{ maxWidth: 360 }}>
              <input
                type="text"
                className="erp-input erp-users-search__input"
                style={{ paddingRight: busqueda ? 34 : 14 }}
                placeholder="Buscar folio, cliente, teléfono o QR..."
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                aria-label="Buscar pedidos Click and Collect"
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

            <div className="erp-workbar__select" style={{ width: 225 }}>
              <ErpSelect
                compact
                value={filtroSucursal}
                onChange={setFiltroSucursal}
                options={opcionesSucursal}
                placeholder="Todas las sucursales"
                searchable
              />
            </div>

            <div className="erp-workbar__select" style={{ width: 235 }}>
              <ErpSelect
                compact
                value={filtroEstado}
                onChange={setFiltroEstado}
                options={opcionesEstado}
                placeholder="Estado operativo"
                searchable={false}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <span className="erp-users-count-pill">
              {pedidosFiltrados.length} {pedidosFiltrados.length === 1 ? 'pedido' : 'pedidos'}
            </span>
            <button
              type="button"
              onClick={() => cargarBandeja()}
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
              {filtroSucursal !== 'todas' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroSucursal('todas')}>
                  <span>Sucursal: {filtroSucursal}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroEstado !== 'activos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroEstado('activos')}>
                  <span>Estado: {etiquetaEstadoActivo}</span>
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
        key={`qr-tabla-${filtroSucursal}-${filtroEstado}`}
        className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch"
      >
        <table className="erp-tabla erp-tabla--users">
          <thead>
            <tr>
              <th>Pedido y Código QR</th>
              <th>Cliente</th>
              <th>Sucursal y Turno</th>
              <th>Pago y Monto</th>
              <th>Estado</th>
              <th style={{ textAlign: 'right' }}>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {cargando ? (
              <tr>
                <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                  Cargando bandeja Click &amp; Collect...
                </td>
              </tr>
            ) : pedidosFiltrados.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: 24, textAlign: 'center' }}>
                  <div className="erp-empty-bee">
                    <span className="erp-empty-bee__ico" aria-hidden="true">
                      <ErpAbejitaIcon variant="contorno" size={38} />
                    </span>
                    <span className="erp-empty-bee__title">No hay pedidos Click &amp; Collect en esta vista</span>
                    <span className="erp-empty-bee__desc">
                      Los pedidos nuevos con recolección en sucursal aparecerán aquí automáticamente sin recargar la página.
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
                const meta = ESTADOS_PEDIDO_META[p.estado_pedido] || ESTADOS_PEDIDO_META.recibido;
                const pagado = p.estado_pago === 'pagado';
                return (
                  <tr key={p.id_pedido}>
                    {/* Folio y QR */}
                    <td>
                      <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}>
                        {p.folio}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', fontFamily: 'monospace', marginTop: 2 }}>
                        {p.codigo_qr}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                        {fechaCorta(p.fecha_pedido)} · {p.total_piezas} pza(s)
                      </div>
                    </td>

                    {/* Cliente con avatar corporativo */}
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div className="erp-user-avatar">{obtenerIniciales(p.cliente_nombre)}</div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13.5 }}>
                            {p.cliente_nombre}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', marginTop: 1, fontVariantNumeric: 'tabular-nums' }}>
                            {p.cliente_telefono || 'Sin teléfono'}
                          </div>
                          {p.recibido_por_nombre && p.estado_pedido === 'entregado' && (
                            <div style={{ fontSize: 11.5, color: '#047857', marginTop: 2, fontWeight: 600 }}>
                              Recibió: {p.recibido_por_nombre}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Sucursal y turno */}
                    <td>
                      <div style={{ fontWeight: 600, color: 'var(--erp-text)', fontSize: 13 }}>
                        {p.sucursal_recoleccion || 'Sucursal 2 Norte'}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                        {p.turno_surtido === 'mismo_dia' ? 'Mismo día (<16:30)' : 'Siguiente día hábil'}
                      </div>
                    </td>

                    {/* Pago y monto */}
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <div style={{ fontWeight: 800, color: 'var(--erp-text)', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}>
                        {dineroMX(p.monto_total_cubierto)}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 1 }}>
                        {METODO_PAGO_LABEL[p.metodo_pago] || p.metodo_pago}
                      </div>
                      <span
                        className={`erp-badge erp-user-verif ${
                          pagado ? 'erp-user-verif--ok' : 'erp-user-verif--pending'
                        }`}
                        style={{ marginTop: 4 }}
                      >
                        <ErpIcon name={pagado ? 'check' : 'clock'} size={11} />
                        <span>{pagado ? 'Pagado' : 'Pendiente'}</span>
                      </span>
                    </td>

                    {/* Estado operativo */}
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <span
                        className="erp-badge"
                        style={{
                          background: meta.bg,
                          color: meta.color,
                          fontWeight: 700,
                        }}
                      >
                        <span className="erp-badge__dot" style={{ background: meta.dot }} />
                        <span>{meta.label}</span>
                      </span>
                      {p.alerta_recordatorio_5d && (
                        <div style={{ fontSize: 11, color: '#B45309', fontWeight: 700, marginTop: 4 }}>
                          {p.dias_resguardo} d en resguardo · Recordar
                        </div>
                      )}
                      {p.alerta_retorno_10d && (
                        <div style={{ fontSize: 11, color: '#B91C1C', fontWeight: 800, marginTop: 4 }}>
                          {p.dias_resguardo} d sin recoger · Retornar
                        </div>
                      )}
                    </td>

                    {/* Acciones en una sola línea */}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div className="erp-user-actions-row">
                        {['recibido', 'en_surtido'].includes(p.estado_pedido) && (
                          <button
                            type="button"
                            disabled={procesando}
                            onClick={() => ejecutarAccionEntrega('recibir_sucursal', {}, p)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                            title="Confirmar arribo del paquete a mostrador"
                          >
                            <ErpIcon name="box" size={13} />
                            <span>Recibir</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => abrirDrawerPedido(p)}
                          className={`erp-btn erp-btn--sm erp-btn--pill erp-btn-user-compact ${
                            p.estado_pedido === 'listo_recoger'
                              ? 'erp-btn--primario'
                              : 'erp-btn--secundario'
                          }`}
                        >
                          <ErpIcon name="qrcode" size={13} />
                          <span>
                            {p.estado_pedido === 'entregado'
                              ? 'Ver acuse'
                              : p.estado_pedido === 'cancelado'
                                ? 'Detalle'
                                : 'Validar'}
                          </span>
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

      {/* DRAWER CORPORATIVO DE VALIDACIÓN QR Y ENTREGA (PORTAL) */}
      {pedidoActivo &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawer ? 'cerrando' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) cerrarDrawerPedido();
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
              aria-label={`Validación QR de pedido ${pedidoActivo.folio}`}
            >
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Click &amp; Collect · Validación QR</span>
                  <h3 className="erp-drawer__title">{pedidoActivo.folio}</h3>
                </div>
                <button
                  type="button"
                  className="cerrar"
                  onClick={cerrarDrawerPedido}
                  aria-label="Cerrar panel"
                >
                  ✕
                </button>
              </header>

              <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                {errorDrawer && (
                  <ErpAlerta variante="error" compacto titulo="Operación bloqueada">
                    {errorDrawer}
                  </ErpAlerta>
                )}

                {/* 01 — Titular y sucursal */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">01</span>
                    <span className="erp-form-section__title">Titular y sucursal</span>
                  </div>

                  <div
                    style={{
                      padding: 14,
                      borderRadius: 14,
                      background: '#FAF8FC',
                      border: '1px solid #ECE7F2',
                      display: 'grid',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <div className="erp-user-avatar">{obtenerIniciales(pedidoActivo.cliente_nombre)}</div>
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ display: 'block', fontSize: 14.5, color: 'var(--erp-text)' }}>
                            {pedidoActivo.cliente_nombre}
                          </strong>
                          <span style={{ fontSize: 12, color: 'var(--erp-text-muted)' }}>
                            {pedidoActivo.sucursal_recoleccion || 'Sucursal 2 Norte'} · {pedidoActivo.cliente_telefono || 'Sin tel.'}
                          </span>
                        </div>
                      </div>

                      <span
                        className="erp-badge"
                        style={{
                          background: (ESTADOS_PEDIDO_META[pedidoActivo.estado_pedido] || ESTADOS_PEDIDO_META.recibido).bg,
                          color: (ESTADOS_PEDIDO_META[pedidoActivo.estado_pedido] || ESTADOS_PEDIDO_META.recibido).color,
                          flexShrink: 0,
                        }}
                      >
                        {(ESTADOS_PEDIDO_META[pedidoActivo.estado_pedido] || ESTADOS_PEDIDO_META.recibido).label}
                      </span>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 11px',
                        borderRadius: 10,
                        background: '#FFFFFF',
                        border: '1px solid #EAE2F3',
                        fontSize: 12,
                      }}
                    >
                      <span style={{ color: 'var(--erp-text-muted)' }}>Código QR oficial:</span>
                      <code style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 12.5 }}>
                        {pedidoActivo.codigo_qr}
                      </code>
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <a
                        href={enlaceWhatsApp(
                          pedidoActivo.cliente_telefono,
                          `¡Hola ${pedidoActivo.cliente_nombre}! Tu pedido ${pedidoActivo.folio} de Dulcerías Candy ya está listo para recoger en ${pedidoActivo.sucursal_recoleccion || 'sucursal'}. Recuerda presentar tu código QR (${pedidoActivo.codigo_qr}).`
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                        style={{ textDecoration: 'none' }}
                      >
                        <ErpIcon name="message" size={13} />
                        <span>Avisar por WhatsApp</span>
                      </a>

                      <button
                        type="button"
                        onClick={() => imprimirEtiquetaAcuseFo02(pedidoActivo)}
                        className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                      >
                        <ErpIcon name="download" size={13} />
                        <span>Imprimir Etiqueta QR</span>
                      </button>

                      {['recibido', 'en_surtido'].includes(pedidoActivo.estado_pedido) && (
                        <button
                          type="button"
                          disabled={procesando}
                          onClick={() => ejecutarAccionEntrega('recibir_sucursal', { observaciones_entrega: observaciones })}
                          className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill"
                        >
                          <ErpIcon name="box" size={13} />
                          <span>Marcar recibido en sucursal</span>
                        </button>
                      )}
                    </div>
                  </div>
                </section>

                {/* 02 — Contenido del paquete */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">02</span>
                    <span className="erp-form-section__title">
                      Contenido del paquete ({pedidoActivo.total_piezas} pzas · {dineroMX(pedidoActivo.monto_total_cubierto)})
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
                          <b style={{ color: 'var(--erp-text)', fontVariantNumeric: 'tabular-nums' }}>
                            {dineroMX(it.subtotal_linea)}
                          </b>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>

                {/* 03 — Estado final o validación de entrega */}
                {pedidoActivo.estado_pedido === 'entregado' ? (
                  <ErpAlerta variante="exito" compacto titulo="Entrega finalizada con acuse">
                    <div>Fecha de entrega: <b>{fechaCorta(pedidoActivo.fecha_entrega)}</b></div>
                    <div>Recibió: <b>{pedidoActivo.recibido_por_nombre || pedidoActivo.cliente_nombre}</b></div>
                    <div>Entregó: <b>{pedidoActivo.entregado_por || 'Personal SIGE Candy'}</b></div>
                    {pedidoActivo.observaciones_entrega && (
                      <div style={{ marginTop: 4 }}>Observaciones: {pedidoActivo.observaciones_entrega}</div>
                    )}
                  </ErpAlerta>
                ) : pedidoActivo.estado_pedido === 'cancelado' ? (
                  <ErpAlerta variante="error" compacto titulo="Pedido retornado / cancelado">
                    {pedidoActivo.observaciones_entrega || 'Sin observaciones adicionales.'}
                  </ErpAlerta>
                ) : (
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">03</span>
                      <span className="erp-form-section__title">Validación de pago y candado QR</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12 }}>
                      {pedidoActivo.estado_pago !== 'pagado' && (
                        <ErpAlerta
                          variante="alerta"
                          compacto
                          apilado
                          titulo={`Pago pendiente (${METODO_PAGO_LABEL[pedidoActivo.metodo_pago] || pedidoActivo.metodo_pago})`}
                        >
                          <div style={{ marginBottom: 8 }}>
                            Resta por cobrar <b>{dineroMX(pedidoActivo.total)}</b> antes de liberar el paquete.
                          </div>
                          {pedidoActivo.metodo_pago === 'efectivo' ? (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 700, color: '#78350F' }}>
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
                              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                            >
                              Confirmar pago recibido ({METODO_PAGO_LABEL[pedidoActivo.metodo_pago]})
                            </button>
                          )}
                        </ErpAlerta>
                      )}

                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                          <label className="erp-label" style={{ margin: 0 }}>
                            Código QR o Folio del cliente *
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setModoEscanerDestino('drawer');
                              setEscanerAbierto(true);
                            }}
                            className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill"
                            style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
                          >
                            <ErpIcon name="camera" size={13} />
                            <span>Escanear con cámara</span>
                          </button>
                        </div>

                        <input
                          className="erp-input"
                          style={{
                            fontFamily: 'monospace',
                            fontWeight: 800,
                            borderColor: codigoCoincide ? '#059669' : undefined,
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
                            color: codigoCoincide ? '#047857' : 'var(--erp-text-muted)',
                          }}
                        >
                          {codigoCoincide
                            ? 'Código verificado correctamente. Entrega desbloqueada.'
                            : 'El botón de entrega permanece bloqueado hasta validar el QR o Folio exacto.'}
                        </small>
                      </div>

                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', color: 'var(--erp-text)' }}>
                        <input
                          type="checkbox"
                          checked={selloIntegro}
                          onChange={(e) => setSelloIntegro(e.target.checked)}
                        />
                        <span>Sello inviolable Dulcerías Candy verificado íntegro</span>
                      </label>

                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', color: 'var(--erp-text)' }}>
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

                      {pedidoActivo.estado_pedido === 'listo_recoger' && (
                        <div
                          style={{
                            marginTop: 4,
                            paddingTop: 12,
                            borderTop: '1px dashed #E2D9EC',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            flexWrap: 'wrap',
                          }}
                        >
                          <small style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', maxWidth: 280 }}>
                            ¿Paquete sin reclamar? Retórnalo a Sucursal 2 Norte y abona automáticamente a Saldo a Favor.
                          </small>
                          <button
                            type="button"
                            disabled={procesando}
                            onClick={() =>
                              ejecutarAccionEntrega('retornar_no_reclamado', {
                                observaciones_entrega: observaciones,
                              })
                            }
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                            style={{ color: '#B91C1C', borderColor: '#FECACA' }}
                          >
                            Retornar a 2 Norte (Saldo)
                          </button>
                        </div>
                      )}
                    </div>
                  </section>
                )}
              </div>

              {/* Footer */}
              {!['entregado', 'cancelado'].includes(pedidoActivo.estado_pedido) && (
                <footer className="erp-drawer__foot">
                  <button
                    type="button"
                    onClick={cerrarDrawerPedido}
                    className="erp-btn erp-btn--secundario erp-btn--pill"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={
                      procesando ||
                      !codigoCoincide ||
                      !selloIntegro ||
                      (pedidoActivo.estado_pago !== 'pagado' && !confirmarEfectivo) ||
                      (esTercero && nombreTercero.trim().length < 3)
                    }
                    onClick={() => {
                      const obsFinal = [
                        selloIntegro ? 'Sello inviolable verificado íntegro.' : '',
                        observaciones.trim(),
                      ]
                        .filter(Boolean)
                        .join(' ');
                      ejecutarAccionEntrega('confirmar_entrega', {
                        codigo_verificacion: codigoVerificacion,
                        confirmar_cobro_efectivo: confirmarEfectivo,
                        es_tercero_autorizado: esTercero,
                        recibido_por_nombre: nombreTercero,
                        observaciones_entrega: obsFinal,
                      });
                    }}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{procesando ? 'Registrando...' : 'Confirmar entrega'}</span>
                  </button>
                </footer>
              )}
            </aside>
          </div>,
          document.body
        )}

      {/* Modal Escáner QR Multi-Dispositivo */}
      <ErpQrScanner
        abierto={escanerAbierto}
        onCerrar={() => setEscanerAbierto(false)}
        onDetectado={(codigo, origen) => localizarYValidarCodigo(codigo, origen)}
        titulo={
          modoEscanerDestino === 'drawer' && pedidoActivo
            ? `Validar QR de ${pedidoActivo.folio}`
            : 'Escáner QR de Mostrador'
        }
        subtitulo={
          modoEscanerDestino === 'drawer' && pedidoActivo
            ? `Apunta la cámara al QR oficial del cliente (${pedidoActivo.cliente_nombre}) para desbloquear la entrega.`
            : 'Elige tu cámara conectada, apunta al QR del cliente o cambia al modo Pistola lectora USB.'
        }
      />
    </div>
  );
}
