'use client';

/**
 * @module src/app/(erp)/crm-cotizaciones/page.jsx
 * @description Módulo operativo **CRM Mayorista y Garantías 24 horas** de **SIGE Candy**
 * (`CUS_07` / `CUB_06`).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Disponible exclusivamente para roles `'admin'` y `'asesor_crm'`.
 *
 * Arquitectura de pestañas:
 * 1. **Cotizaciones Mayoristas (`FO_03` / `RN_S14`):**
 *    - Alta de cotizaciones formales con productos del catálogo (incluyendo los de *Solo visualización*)
 *      y cálculo automático de precio mayoreo (5+), descuento porcentual, folio `CRM-...` y vigencia.
 *    - Botón directo para enviar la cotización formateada por **WhatsApp** con enlace de pago.
 *    - Conversión de cotización pagada a pedido formal en `tbl_pedidos` listo para surtido en 2 Norte.
 * 2. **Garantías 24 Horas (`FO_04` / `RN_S15` / Política cero efectivo):**
 *    - Registro de incidencias vinculadas a pedidos reales (`tbl_pedidos`), carga de evidencia
 *      fotográfica comprimida a `.webp` en `multimedia-candy/garantias/` y cálculo automático de
 *      horas transcurridas desde la entrega (alertando y sugiriendo rechazo si supera 24h).
 *    - Resolución directa: `Reposicion_Identica`, `Rechazada_Extemporanea` o `Saldo_a_Favor`
 *      (abonando automáticamente en `tbl_clientes.saldo_a_favor` + `tbl_movimientos_saldo` y
 *      emitiendo `publicarPingCuentaCliente` para actualizar en vivo sin F5 la tienda del cliente).
 * 3. **Buscador Global (`Ctrl + K`):**
 *    - Soporta salto directo vía `?ver=<id>&tab=cotizaciones|garantias` y evento `sige-ver-registro`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import { comprimirImagenWebp, BUCKET_MULTIMEDIA } from '@/lib/erp/imagenesProducto';
import {
  CANAL_SYNC_CATALOGO,
  CANAL_SYNC_CUENTA_CLIENTE,
  publicarPingCuentaCliente,
} from '@/lib/ecommerce/notificacionesTienda';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpAlerta from '@/components/erp/ErpAlerta';
import ErpAbejitaIcon from '@/components/erp/ErpAbejitaIcon';

/* ─────────── CATÁLOGOS VISUALES Y HELPERS ─────────── */

const ESTATUS_COT_META = {
  borrador: { label: 'Borrador', bg: '#F3F4F6', color: '#4B5563', dot: '#6B7280' },
  enviada: { label: 'Enviada por WA', bg: '#EFF6FF', color: '#1D4ED8', dot: '#2563EB' },
  pagada: { label: 'Pagada', bg: '#ECFDF5', color: '#047857', dot: '#10B981' },
  vencida: { label: 'Vencida', bg: '#FFFBEB', color: '#B45309', dot: '#D97706' },
  cancelada: { label: 'Cancelada', bg: '#FEF2F2', color: '#B91C1C', dot: '#EF4444' },
};

const RESOLUCION_GAR_META = {
  Pendiente: { label: 'Pendiente de dictamen', bg: '#FFFBEB', color: '#B45309', dot: '#D97706' },
  Reposicion_Identica: { label: 'Reposición Idéntica', bg: '#EFF6FF', color: '#1D4ED8', dot: '#2563EB' },
  Saldo_a_Favor: { label: 'Abonada a Saldo', bg: '#ECFDF5', color: '#047857', dot: '#10B981' },
  Rechazada_Extemporanea: { label: 'Rechazada (> 24h)', bg: '#FEF2F2', color: '#B91C1C', dot: '#EF4444' },
};

const MOTIVOS_DANO = [
  'Empaque roto o aplastado en traslado',
  'Producto derretido o dañado por temperatura',
  'Faltante de piezas dentro del paquete',
  'Producto distinto al solicitado',
  'Caducidad próxima o defecto de fábrica',
];

const FORM_COT_INICIAL = {
  id_cliente: '',
  nombre_cliente: '',
  telefono_whatsapp: '',
  descuento_pct: 5,
  enlace_pago_dinamico: '',
  notas: '',
  partidas: [],
};

const FORM_GAR_INICIAL = {
  id_pedido: '',
  id_producto: '',
  motivo_dano: MOTIVOS_DANO[0],
  evidencia_foto_url: '',
  observaciones: '',
};

/**
 * Formatea un monto numérico a moneda mexicana (`$1,234.50`).
 *
 * @param {number|string} n Monto numérico.
 * @returns {string} Importe formateado.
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
 * Formatea fecha ISO en zona horaria de Puebla.
 *
 * @param {string|null} iso Fecha ISO.
 * @returns {string} Fecha legible o guion largo.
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
 * Extrae iniciales para avatares corporativos en tabla.
 *
 * @param {string|null|undefined} nombre Nombre completo.
 * @returns {string} Hasta dos iniciales.
 */
function obtenerIniciales(nombre) {
  const partes = String(nombre || '').trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return '?';
  if (partes.length === 1) return partes[0].charAt(0).toUpperCase();
  return `${partes[0].charAt(0)}${partes[1].charAt(0)}`.toUpperCase();
}

/**
 * Construye enlace de WhatsApp con el desglose formal de una cotización mayorista (`FO_03`).
 *
 * @param {Object} cot Registro de `tbl_cotizaciones_crm`.
 * @returns {string} URL `https://wa.me/...`.
 */
function construirEnlaceWhatsAppCotizacion(cot) {
  const digitos = String(cot.telefono_whatsapp || '').replace(/\D/g, '');
  const conLada = digitos.length === 10 ? `52${digitos}` : digitos;
  const partidas = Array.isArray(cot.detalle_productos_json) ? cot.detalle_productos_json : [];
  const lineas = partidas
    .map((it) => `• ${it.cantidad} × ${it.nombre_dulce} (${it.presentacion}) — ${dineroMX(it.subtotal)}`)
    .join('\n');

  const texto = [
    `¡Hola ${cot.nombre_cliente}! Te compartimos tu cotización formal de *Dulcerías Candy* (${cot.folio_crm}):`,
    '',
    lineas,
    '',
    Number(cot.descuento_mayorista || 0) > 0
      ? `Descuento mayorista: -${dineroMX(cot.descuento_mayorista)}`
      : null,
    `*Total final: ${dineroMX(cot.total_cotizado)} MXN*`,
    cot.vigencia_hasta ? `Vigencia: hasta el ${cot.vigencia_hasta}` : null,
    cot.enlace_pago_dinamico ? `\nEnlace seguro de pago: ${cot.enlace_pago_dinamico}` : null,
    '\nQuedamos al pendiente para confirmar tu pedido y apartar tu mercancía.',
  ]
    .filter((x) => x !== null)
    .join('\n');

  return `https://wa.me/${conLada}?text=${encodeURIComponent(texto)}`;
}

function escaparHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Abre la representación impresa / PDF oficial de una Cotización Mayorista (`FO_03`).
 *
 * @param {Object} cot Registro de `tbl_cotizaciones_crm`.
 * @returns {void}
 */
function imprimirFormatoFo03(cot) {
  const win = window.open('', '_blank', 'width=840,height=920');
  if (!win) {
    notificarError('Ventana bloqueada', 'Permite ventanas emergentes para imprimir la cotización.');
    return;
  }
  const partidas = Array.isArray(cot.detalle_productos_json) ? cot.detalle_productos_json : [];
  const subtotal = partidas.reduce((acc, it) => acc + Number(it.subtotal || Number(it.cantidad || 0) * Number(it.precio_unitario || 0)), 0);
  const filasHtml = partidas
    .map(
      (it) => `<tr>
        <td><b>${escaparHtml(it.nombre_dulce)}</b><br/><small style="color:#6B627B;">${escaparHtml(it.presentacion || 'Pieza')}</small></td>
        <td style="text-align:center;">${escaparHtml(it.cantidad)}</td>
        <td style="text-align:right;">${escaparHtml(dineroMX(it.precio_unitario))}</td>
        <td style="text-align:right;font-weight:700;">${escaparHtml(dineroMX(it.subtotal || Number(it.cantidad || 0) * Number(it.precio_unitario || 0)))}</td>
      </tr>`
    )
    .join('');

  win.document.open();
  win.document.write(`<!doctype html><html lang="es-MX"><head><meta charset="utf-8"/>
    <title>Cotización ${escaparHtml(cot.folio_crm)} · Dulcerías Candy</title>
    <style>
      body{font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#181222;margin:30px;}
      .head{display:flex;justify-content:space-between;border-bottom:3px solid #3B0D54;padding-bottom:14px;margin-bottom:18px;}
      .brand{font-size:22px;font-weight:900;color:#3B0D54;}.brand span{color:#EC008C;}
      .box{border:1px solid #E5DDF0;border-radius:12px;padding:12px 14px;font-size:12.5px;margin-bottom:16px;background:#FAF8FC;}
      table{width:100%;border-collapse:collapse;font-size:13px;}
      th{text-align:left;background:#FAF8FC;border-bottom:2px solid #3B0D54;padding:9px 10px;font-size:11.5px;text-transform:uppercase;}
      td{padding:10px;border-bottom:1px solid #F1ECF6;}
      .tot{margin-top:16px;margin-left:auto;width:280px;font-size:13.5px;}
      .tot div{display:flex;justify-content:space-between;padding:4px 0;}
      .tot .fin{border-top:2px solid #3B0D54;padding-top:8px;margin-top:6px;font-size:17px;font-weight:900;color:#3B0D54;}
      .firmas{margin-top:44px;display:grid;grid-template-columns:1fr 1fr;gap:40px;font-size:12px;text-align:center;color:#5B5468;}
      .linea{border-top:1px solid #3B0D54;padding-top:6px;margin-top:34px;}
    </style></head><body>
    <div class="head">
      <div><div class="brand">Dulcerías <span>Candy</span></div><div style="font-size:12px;color:#6B627B;">Cotización Formal Mayorista</div></div>
      <div style="text-align:right;font-size:12px;"><div><b>Folio:</b> ${escaparHtml(cot.folio_crm)}</div><div><b>Fecha:</b> ${escaparHtml(fechaCorta(cot.fecha_creacion))}</div><div><b>Vigencia:</b> ${escaparHtml(cot.vigencia_hasta || 'Sujeta a existencias')}</div></div>
    </div>
    <div class="box">
      <div><b>Cliente / Empresa:</b> ${escaparHtml(cot.nombre_cliente)}</div>
      <div><b>WhatsApp:</b> ${escaparHtml(cot.telefono_whatsapp)}</div>
      ${cot.enlace_pago_dinamico ? `<div><b>Enlace seguro de pago:</b> ${escaparHtml(cot.enlace_pago_dinamico)}</div>` : ''}
      ${cot.notas ? `<div><b>Observaciones:</b> ${escaparHtml(cot.notas)}</div>` : ''}
    </div>
    <table><thead><tr><th>Producto</th><th style="text-align:center;">Cant.</th><th style="text-align:right;">P. Unitario</th><th style="text-align:right;">Subtotal</th></tr></thead><tbody>${filasHtml}</tbody></table>
    <div class="tot">
      <div><span>Subtotal</span><span>${escaparHtml(dineroMX(subtotal))}</span></div>
      <div><span>Descuento mayorista</span><span>-${escaparHtml(dineroMX(cot.descuento_mayorista))}</span></div>
      <div class="fin"><span>Total Final MXN</span><span>${escaparHtml(dineroMX(cot.total_cotizado))}</span></div>
    </div>
    <div class="firmas">
      <div><div class="linea">Asesor Comercial CRM · Dulcerías Candy</div></div>
      <div><div class="linea">Conformidad del Cliente</div></div>
    </div>
    <script>window.onload=()=>window.print();</script></body></html>`);
  win.document.close();
}

/**
 * Abre la representación impresa / PDF oficial del Reporte de Incidencia y Garantía 24h (`FO_04`).
 *
 * @param {Object} gar Registro de `tbl_garantias_24h`.
 * @returns {void}
 */
function imprimirFormatoFo04(gar) {
  const win = window.open('', '_blank', 'width=840,height=920');
  if (!win) {
    notificarError('Ventana bloqueada', 'Permite ventanas emergentes para imprimir el reporte de garantía.');
    return;
  }
  const horas = Number(gar.horas_transcurridas || 0);
  const cumple24h = horas <= 24;
  const etiquetaRes = (RESOLUCION_GAR_META[gar.resolucion || 'Pendiente'] || RESOLUCION_GAR_META.Pendiente).label;

  win.document.open();
  win.document.write(`<!doctype html><html lang="es-MX"><head><meta charset="utf-8"/>
    <title>Garantía ${escaparHtml(gar.folio_garantia || `GAR-${gar.id_garantia}`)} · SIGE Candy</title>
    <style>
      body{font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#181222;margin:30px;}
      .head{display:flex;justify-content:space-between;border-bottom:3px solid #3B0D54;padding-bottom:14px;margin-bottom:18px;}
      .brand{font-size:22px;font-weight:900;color:#3B0D54;}.brand span{color:#EC008C;}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:16px;}
      .box{border:1px solid #E5DDF0;border-radius:12px;padding:12px 14px;font-size:12.5px;line-height:1.6;}
      .sla{padding:12px 14px;border-radius:12px;font-size:13px;font-weight:700;margin-bottom:16px;background:${cumple24h ? '#ECFDF5' : '#FEF2F2'};color:${cumple24h ? '#047857' : '#B91C1C'};border:1px solid ${cumple24h ? '#A7F3D0' : '#FECACA'};}
      .firmas{margin-top:44px;display:grid;grid-template-columns:1fr 1fr;gap:40px;font-size:12px;text-align:center;color:#5B5468;}
      .linea{border-top:1px solid #3B0D54;padding-top:6px;margin-top:34px;}
    </style></head><body>
    <div class="head">
      <div><div class="brand">Dulcerías <span>Candy</span></div><div style="font-size:12px;color:#6B627B;">Reporte de Incidencia y Garantía por Daño (24h)</div></div>
      <div style="text-align:right;font-size:12px;"><div><b>Folio Garantía:</b> ${escaparHtml(gar.folio_garantia || `GAR-${gar.id_garantia}`)}</div><div><b>Pedido:</b> ${escaparHtml(gar.folio_pedido || `#${gar.id_pedido}`)}</div><div><b>Fecha reporte:</b> ${escaparHtml(fechaCorta(gar.fecha_reporte))}</div></div>
    </div>
    <div class="sla">
      Verificación de plazo de 24 horas naturales: [ ${cumple24h ? 'X' : ' '} ] SÍ CUMPLE &nbsp;&nbsp; [ ${cumple24h ? ' ' : 'X'} ] NO CUMPLE (${horas.toFixed(1)} horas transcurridas)
    </div>
    <div class="grid">
      <div class="box">
        <div><b>Cliente:</b> ${escaparHtml(gar.cliente_nombre || 'Cliente')}</div>
        <div><b>Motivo del daño:</b> ${escaparHtml(gar.motivo_dano || '—')}</div>
        <div><b>Evidencia fotográfica:</b> ${gar.evidencia_foto_url ? 'Adjunta en expediente digital (.webp)' : 'No adjunta'}</div>
      </div>
      <div class="box">
        <div><b>Resolución dictaminada:</b> ${escaparHtml(etiquetaRes)}</div>
        <div><b>Monto bonificado a Saldo a Favor:</b> ${escaparHtml(dineroMX(gar.monto_bonificado || 0))}</div>
        <div><b>Dictaminó:</b> ${escaparHtml(gar.resuelto_por || 'Pendiente de dictamen')}</div>
      </div>
    </div>
    <div class="box" style="margin-bottom:16px;"><b>Observaciones:</b> ${escaparHtml(gar.observaciones || 'Sin observaciones adicionales.')}</div>
    <p style="font-size:11.5px;color:#6B627B;">Política cero efectivo: no se realizan reembolsos en efectivo; únicamente reposición idéntica o abono auditable a Saldo a Favor en tienda en línea.</p>
    <div class="firmas">
      <div><div class="linea">Firma Asesor CRM · SIGE Candy</div></div>
      <div><div class="linea">Visto Bueno Supervisión / Almacén 2 Norte</div></div>
    </div>
    <script>window.onload=()=>window.print();</script></body></html>`);
  win.document.close();
}

/* ─────────── COMPONENTE PRINCIPAL: CRM Y GARANTÍAS 24H ─────────── */

/**
 * Pantalla corporativa **CRM y Garantías 24h** de SIGE Candy.
 * Unifica cotizaciones mayoristas (`FO_03`) y dictamen de garantías 24h (`FO_04`)
 * bajo el diseño moderno `.erp-user-kpi-grid`, `.erp-workbar--users` y `.erp-drawer`.
 *
 * @returns {JSX.Element} Vista operativa CRM y Garantías 24h.
 */
export default function CrmCotizacionesPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const inputEvidenciaRef = useRef(null);

  const [tab, setTab] = useState('cotizaciones'); // 'cotizaciones' | 'garantias'
  const [cotizaciones, setCotizaciones] = useState([]);
  const [garantias, setGarantias] = useState([]);
  const [productos, setProductos] = useState([]);
  const [clientes, setClientes] = useState([]);
  const [pedidos, setPedidos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [errorGeneral, setErrorGeneral] = useState('');

  // Filtros
  const [busquedaCot, setBusquedaCot] = useState('');
  const [filtroEstatusCot, setFiltroEstatusCot] = useState('todos');
  const [busquedaGar, setBusquedaGar] = useState('');
  const [filtroResGar, setFiltroResGar] = useState('todos');

  // Control unificado de animación de salida para drawers
  const [cerrandoDrawer, setCerrandoDrawer] = useState(false);

  // Drawer 1: Nueva Cotización
  const [mostrarNuevaCot, setMostrarNuevaCot] = useState(false);
  const [formCot, setFormCot] = useState(FORM_COT_INICIAL);
  const [prodAgregarId, setProdAgregarId] = useState('');
  const [cantAgregar, setCantAgregar] = useState(5);
  const [guardandoCot, setGuardandoCot] = useState(false);

  // Drawer 2: Gestionar Cotización existente
  const [cotActiva, setCotActiva] = useState(null);
  const [estatusEditCot, setEstatusEditCot] = useState('enviada');
  const [enlaceEditCot, setEnlaceEditCot] = useState('');
  const [notasEditCot, setNotasEditCot] = useState('');
  const [convertirAPedido, setConvertirAPedido] = useState(true);
  const [procesandoCot, setProcesandoCot] = useState(false);

  // Drawer 3: Nueva Garantía 24h
  const [mostrarNuevaGar, setMostrarNuevaGar] = useState(false);
  const [formGar, setFormGar] = useState(FORM_GAR_INICIAL);
  const [subiendoEvidencia, setSubiendoEvidencia] = useState(false);
  const [guardandoGar, setGuardandoGar] = useState(false);

  // Drawer 4: Resolver Garantía 24h
  const [garActiva, setGarActiva] = useState(null);
  const [resolucionElegida, setResolucionElegida] = useState('Saldo_a_Favor');
  const [montoBonificar, setMontoBonificar] = useState('');
  const [obsResolucion, setObsResolucion] = useState('');
  const [procesandoGar, setProcesandoGar] = useState(false);

  /**
   * Obtiene los encabezados de autenticación aislados de SIGE Candy.
   *
   * @returns {Promise<Record<string, string>|null>} Encabezados Bearer o respaldo demo.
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
   * Carga en paralelo cotizaciones, garantías, productos, clientes y pedidos vía `GET /api/admin/crm`.
   *
   * @param {{ silencioso?: boolean }} [opciones] Refresco silencioso sin bloquear UI.
   * @returns {Promise<void>}
   */
  const cargarDatosCrm = useCallback(
    async ({ silencioso = false } = {}) => {
      if (!silencioso) setCargando(true);
      setErrorGeneral('');

      try {
        const headers = await obtenerHeadersAuth();
        if (!headers) {
          setErrorGeneral('No se detectó sesión corporativa activa en SIGE Candy.');
          setCargando(false);
          return;
        }

        const res = await fetch('/api/admin/crm', { headers, cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'No se pudo cargar el módulo CRM y Garantías 24h.');
        }

        const listaProductos = data.productos || [];
        setCotizaciones(data.cotizaciones || []);
        setGarantias(data.garantias || []);
        setProductos(listaProductos);
        setClientes(data.clientes || []);
        setPedidos(data.pedidos || []);

        // Sincronizar en tiempo real precios de catálogo en partidas abiertas sin sobreescribir precios manuales
        if (listaProductos.length > 0) {
          const mapaProds = new Map(listaProductos.map((p) => [String(p.id_producto), p]));
          setFormCot((prev) => {
            if (!prev.partidas || prev.partidas.length === 0) return prev;
            let cambio = false;
            const actualizadas = prev.partidas.map((it) => {
              if (it.precio_manual) return it;
              const prodFresh = mapaProds.get(String(it.id_producto));
              if (!prodFresh) return it;
              const cant = Math.max(1, Number(it.cantidad || 1));
              const precioVigente =
                cant >= 5 && Number(prodFresh.precio_mayoreo_5_mas || 0) > 0
                  ? Number(prodFresh.precio_mayoreo_5_mas)
                  : Number(prodFresh.precio_unitario || 0);
              if (Math.abs(Number(it.precio_unitario || 0) - precioVigente) > 0.001) {
                cambio = true;
                return { ...it, precio_unitario: precioVigente };
              }
              return it;
            });
            return cambio ? { ...prev, partidas: actualizadas } : prev;
          });
        }
      } catch (err) {
        setErrorGeneral(err.message);
      } finally {
        if (!silencioso) setCargando(false);
      }
    },
    [obtenerHeadersAuth]
  );

  // Verificación RBAC + carga inicial + Realtime en `tbl_cotizaciones_crm` y `tbl_garantias_24h`
  useEffect(() => {
    const sesionGuardada = localStorage.getItem('candy_erp_sesion');
    if (sesionGuardada) {
      try {
        const parsed = JSON.parse(sesionGuardada);
        if (!['admin', 'asesor_crm'].includes(parsed.rol)) {
          router.replace('/inicio');
          return;
        }
      } catch {
        router.replace('/login');
        return;
      }
    }

    const timerInit = setTimeout(() => {
      cargarDatosCrm();
    }, 0);

    let timer = null;
    let canalBroadcast = null;
    let canalBroadcastCat = null;
    let ultimoSyncFoco = 0;

    const disparar = (inmediato = false) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(
        () => cargarDatosCrm({ silencioso: true }),
        inmediato ? 70 : 180
      );
    };

    const canal = supabase
      .channel('sige-crm-garantias-vivo')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_cotizaciones_crm' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_garantias_24h' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_movimientos_saldo' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_pedidos' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_clientes' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_productos' }, () => disparar())
      .subscribe();

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        canalBroadcast = new BroadcastChannel(CANAL_SYNC_CUENTA_CLIENTE);
        canalBroadcast.onmessage = () => disparar(true);
        canalBroadcastCat = new BroadcastChannel(CANAL_SYNC_CATALOGO);
        canalBroadcastCat.onmessage = () => disparar(true);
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
        canalBroadcastCat?.close();
      } catch {}
      supabase.removeChannel(canal);
    };
  }, [router, supabase, cargarDatosCrm]);

  /* ─────────── APERTURA / CIERRE CON ANIMACIÓN DE DRAWERS ─────────── */

  const hayDrawerAbierto = Boolean(mostrarNuevaCot || cotActiva || mostrarNuevaGar || garActiva);

  const cerrarDrawers = useCallback(() => {
    if (cerrandoDrawer || guardandoCot || procesandoCot || guardandoGar || procesandoGar) return;
    setCerrandoDrawer(true);
    setTimeout(() => {
      setMostrarNuevaCot(false);
      setCotActiva(null);
      setMostrarNuevaGar(false);
      setGarActiva(null);
      setCerrandoDrawer(false);
    }, 200);
  }, [cerrandoDrawer, guardandoCot, procesandoCot, guardandoGar, procesandoGar]);

  useEffect(() => {
    if (!hayDrawerAbierto) {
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
  }, [hayDrawerAbierto, cerrarDrawers]);

  const abrirGestionCotizacion = useCallback((cot) => {
    setCerrandoDrawer(false);
    setCotActiva(cot);
    setEstatusEditCot(cot.estatus || 'enviada');
    setEnlaceEditCot(cot.enlace_pago_dinamico || '');
    setNotasEditCot(cot.notas || '');
    setConvertirAPedido(!cot.pagada);
  }, []);

  const abrirResolucionGarantia = useCallback(
    (gar) => {
      setCerrandoDrawer(false);
      setGarActiva(gar);
      const fueraDePlazo = Number(gar.horas_transcurridas || 0) > 24;
      setResolucionElegida(fueraDePlazo ? 'Rechazada_Extemporanea' : 'Saldo_a_Favor');

      const ped = pedidos.find((p) => Number(p.id_pedido) === Number(gar.id_pedido));
      const itemAf = ped?.items?.find((it) => Number(it.id_producto) === Number(gar.id_producto));
      const sugerido = itemAf
        ? Number(itemAf.subtotal_linea || 0)
        : ped
          ? Number(ped.total || 0) + Number(ped.saldo_aplicado || 0)
          : 0;
      setMontoBonificar(sugerido > 0 ? sugerido.toFixed(2) : '');
      setObsResolucion(gar.observaciones || '');
    },
    [pedidos]
  );

  // Salto directo desde el Buscador Global Ctrl + K (?ver=<id>&tab=cotizaciones|garantias)
  useEffect(() => {
    if (cargando || typeof window === 'undefined') return undefined;

    const abrirPorReferencia = (verId, tabDestino = '') => {
      if (!verId) return;
      const strId = String(verId);

      if (tabDestino === 'garantias' || strId.toUpperCase().startsWith('GAR-')) {
        const gar = garantias.find(
          (g) =>
            String(g.id_garantia) === strId ||
            String(g.folio_garantia || '').toUpperCase() === strId.toUpperCase()
        );
        if (gar) {
          setTab('garantias');
          abrirResolucionGarantia(gar);
        }
      } else {
        const cot = cotizaciones.find(
          (c) =>
            String(c.id_cotizacion) === strId ||
            String(c.folio_crm || '').toUpperCase() === strId.toUpperCase()
        );
        if (cot) {
          setTab('cotizaciones');
          abrirGestionCotizacion(cot);
        } else {
          const gar = garantias.find(
            (g) =>
              String(g.id_garantia) === strId ||
              String(g.folio_garantia || '').toUpperCase() === strId.toUpperCase()
          );
          if (gar) {
            setTab('garantias');
            abrirResolucionGarantia(gar);
          }
        }
      }
      router.replace('/crm-cotizaciones', { scroll: false });
    };

    const raf = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.search);
      const ver = params.get('ver');
      const tabParam = params.get('tab') || '';
      if (ver) abrirPorReferencia(ver, tabParam);
    });

    const alEvento = (e) => {
      if (e.detail?.ruta === '/crm-cotizaciones' && e.detail?.ver) {
        abrirPorReferencia(e.detail.ver, e.detail.tab || '');
      }
    };

    window.addEventListener('sige-ver-registro', alEvento);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('sige-ver-registro', alEvento);
    };
  }, [cargando, cotizaciones, garantias, abrirGestionCotizacion, abrirResolucionGarantia, router]);

  /* ─────────── MANEJADORES DE COTIZACIONES CRM ─────────── */

  function seleccionarClienteCotizacion(idCli) {
    const cli = clientes.find((c) => String(c.id_cliente) === String(idCli));
    setFormCot((prev) => ({
      ...prev,
      id_cliente: idCli || '',
      nombre_cliente: cli ? cli.nombre_completo : prev.nombre_cliente,
      telefono_whatsapp: cli?.telefono ? String(cli.telefono).replace(/\D/g, '') : prev.telefono_whatsapp,
    }));
  }

  function agregarPartidaCotizacion(idProductoDirecto = null) {
    const idObjetivo = idProductoDirecto ?? prodAgregarId;
    const prod = productos.find((p) => String(p.id_producto) === String(idObjetivo));
    if (!prod) {
      if (!idProductoDirecto) {
        notificarError('Selecciona un producto', 'Elige un dulce del catálogo antes de agregarlo.');
      }
      return;
    }

    const cant = Math.max(1, Math.round(Number(cantAgregar || 1)));
    const calcularPrecio = (cantidadTotal) =>
      cantidadTotal >= 5 && Number(prod.precio_mayoreo_5_mas || 0) > 0
        ? Number(prod.precio_mayoreo_5_mas)
        : Number(prod.precio_unitario || 0);

    setFormCot((prev) => {
      const idx = prev.partidas.findIndex((it) => it.id_producto === prod.id_producto);
      if (idx >= 0) {
        const copia = [...prev.partidas];
        const nuevaCant = copia[idx].cantidad + cant;
        copia[idx] = {
          ...copia[idx],
          cantidad: nuevaCant,
          precio_unitario: copia[idx].precio_manual
            ? copia[idx].precio_unitario
            : calcularPrecio(nuevaCant),
        };
        return { ...prev, partidas: copia };
      }
      return {
        ...prev,
        partidas: [
          ...prev.partidas,
          {
            id_producto: prod.id_producto,
            codigo_barras: prod.codigo_barras,
            nombre_dulce: prod.nombre_dulce,
            presentacion: prod.presentacion || 'Pieza',
            cantidad: cant,
            precio_unitario: calcularPrecio(cant),
            precio_manual: false,
          },
        ],
      };
    });
    setProdAgregarId('');
    setCantAgregar(5);
  }

  function actualizarPartida(idx, campo, valor) {
    setFormCot((prev) => {
      const copia = [...prev.partidas];
      const itemActual = copia[idx];
      if (!itemActual) return prev;

      if (campo === 'cantidad') {
        const nuevaCant = Math.max(1, Math.round(Number(valor || 1)));
        const prod = productos.find((p) => p.id_producto === itemActual.id_producto);
        const precioAuto =
          !itemActual.precio_manual && prod
            ? nuevaCant >= 5 && Number(prod.precio_mayoreo_5_mas || 0) > 0
              ? Number(prod.precio_mayoreo_5_mas)
              : Number(prod.precio_unitario || 0)
            : itemActual.precio_unitario;

        copia[idx] = {
          ...itemActual,
          cantidad: nuevaCant,
          precio_unitario: precioAuto,
        };
      } else if (campo === 'precio_unitario') {
        copia[idx] = {
          ...itemActual,
          precio_unitario: Math.max(0, Number(valor || 0)),
          precio_manual: true,
        };
      }
      return { ...prev, partidas: copia };
    });
  }

  function quitarPartida(idx) {
    setFormCot((prev) => ({
      ...prev,
      partidas: prev.partidas.filter((_, i) => i !== idx),
    }));
  }

  async function guardarNuevaCotizacion(e) {
    e.preventDefault();
    setGuardandoCot(true);

    try {
      const headers = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/crm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(headers || {}) },
        body: JSON.stringify({
          accion: 'crear_cotizacion',
          ...formCot,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo registrar la cotización.');

      notificarExito('Cotización generada', data.mensaje);
      setFormCot(FORM_COT_INICIAL);
      setCerrandoDrawer(true);
      setTimeout(() => {
        setMostrarNuevaCot(false);
        setCerrandoDrawer(false);
      }, 180);
      await cargarDatosCrm({ silencioso: true });
    } catch (err) {
      notificarError('Error en cotización', err.message);
    } finally {
      setGuardandoCot(false);
    }
  }

  async function actualizarCotizacionExistente(e) {
    e.preventDefault();
    if (!cotActiva) return;
    setProcesandoCot(true);

    try {
      const headers = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/crm', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(headers || {}) },
        body: JSON.stringify({
          accion: 'actualizar_cotizacion',
          id_cotizacion: cotActiva.id_cotizacion,
          estatus: estatusEditCot,
          enlace_pago_dinamico: enlaceEditCot,
          notas: notasEditCot,
          convertir_a_pedido: estatusEditCot === 'pagada' && convertirAPedido,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo actualizar la cotización.');

      notificarExito('Cotización actualizada', data.mensaje);
      if (data.folio_pedido && data.id_cliente) {
        publicarPingCuentaCliente(data.id_cliente, 'pedido');
      }
      setCerrandoDrawer(true);
      setTimeout(() => {
        setCotActiva(null);
        setCerrandoDrawer(false);
      }, 180);
      await cargarDatosCrm({ silencioso: true });
    } catch (err) {
      notificarError('Error al actualizar', err.message);
    } finally {
      setProcesandoCot(false);
    }
  }

  /* ─────────── MANEJADORES DE GARANTÍAS 24 HORAS ─────────── */

  async function subirFotoEvidenciaGarantia(file) {
    if (!file) return;
    setSubiendoEvidencia(true);
    try {
      const { blob, extension, contentType } = await comprimirImagenWebp(file, {
        maxLado: 1200,
        calidad: 0.82,
      });
      const ruta = `garantias/evidencia_${Date.now()}.${extension}`;
      const { error } = await supabase.storage.from(BUCKET_MULTIMEDIA).upload(ruta, blob, {
        upsert: true,
        contentType,
      });
      if (error) throw new Error(error.message);

      const { data } = supabase.storage.from(BUCKET_MULTIMEDIA).getPublicUrl(ruta);
      setFormGar((prev) => ({ ...prev, evidencia_foto_url: `${data.publicUrl}?v=${Date.now()}` }));
      notificarExito('Evidencia cargada', 'Fotografía comprimida (.webp) y adjuntada al reporte.');
    } catch (err) {
      notificarError('Error al subir evidencia', err.message);
    } finally {
      setSubiendoEvidencia(false);
    }
  }

  async function guardarNuevaGarantia(e) {
    e.preventDefault();
    setGuardandoGar(true);
    try {
      const headers = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/crm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(headers || {}) },
        body: JSON.stringify({
          accion: 'crear_garantia',
          ...formGar,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo registrar la garantía.');

      notificarExito('Garantía registrada', data.mensaje);
      setFormGar(FORM_GAR_INICIAL);
      setCerrandoDrawer(true);
      setTimeout(() => {
        setMostrarNuevaGar(false);
        setCerrandoDrawer(false);
      }, 180);
      await cargarDatosCrm({ silencioso: true });
    } catch (err) {
      notificarError('Error al registrar garantía', err.message);
    } finally {
      setGuardandoGar(false);
    }
  }

  async function confirmarResolucionGarantia(e) {
    e.preventDefault();
    if (!garActiva) return;
    setProcesandoGar(true);

    try {
      const headers = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/crm', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(headers || {}) },
        body: JSON.stringify({
          accion: 'resolver_garantia',
          id_garantia: garActiva.id_garantia,
          resolucion: resolucionElegida,
          monto_bonificado: resolucionElegida === 'Saldo_a_Favor' ? Number(montoBonificar || 0) : 0,
          observaciones: obsResolucion,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo dictaminar la garantía.');

      notificarExito('Garantía dictaminada', data.mensaje);

      if (resolucionElegida === 'Saldo_a_Favor' && data.id_cliente) {
        publicarPingCuentaCliente(data.id_cliente, 'saldo');
      }

      setCerrandoDrawer(true);
      setTimeout(() => {
        setGarActiva(null);
        setCerrandoDrawer(false);
      }, 180);
      await cargarDatosCrm({ silencioso: true });
    } catch (err) {
      notificarError('Error en dictamen', err.message);
    } finally {
      setProcesandoGar(false);
    }
  }

  /* ─────────── CÁLCULOS DERIVADOS Y FILTROS ─────────── */

  const kpis = useMemo(() => {
    const cotActivas = cotizaciones.filter((c) => ['borrador', 'enviada'].includes(c.estatus));
    const montoActivo = cotActivas.reduce((acc, c) => acc + Number(c.total_cotizado || 0), 0);
    const cotPagadas = cotizaciones.filter((c) => c.estatus === 'pagada' || c.pagada).length;
    const garPendientes = garantias.filter((g) => !g.resolucion || g.resolucion === 'Pendiente').length;
    const totalBonificado = garantias.reduce((acc, g) => acc + Number(g.monto_bonificado || 0), 0);
    return {
      cotActivas: cotActivas.length,
      montoActivo,
      cotPagadas,
      garPendientes,
      totalBonificado,
    };
  }, [cotizaciones, garantias]);

  const subtotalNuevaCot = useMemo(
    () =>
      formCot.partidas.reduce(
        (acc, it) => acc + Number(it.cantidad || 0) * Number(it.precio_unitario || 0),
        0
      ),
    [formCot.partidas]
  );
  const descuentoNuevaCot = Number(
    ((subtotalNuevaCot * Math.min(80, Math.max(0, Number(formCot.descuento_pct || 0)))) / 100).toFixed(2)
  );
  const totalNuevaCot = Number(Math.max(0, subtotalNuevaCot - descuentoNuevaCot).toFixed(2));

  const pedidoGarSeleccionado = useMemo(
    () => pedidos.find((p) => String(p.id_pedido) === String(formGar.id_pedido)) || null,
    [pedidos, formGar.id_pedido]
  );

  const opcionesEstatusCot = useMemo(
    () => [
      { value: 'todos', label: 'Todos los estatus', badge: cotizaciones.length },
      { value: 'borrador', label: 'Borrador', badge: cotizaciones.filter((c) => c.estatus === 'borrador').length },
      { value: 'enviada', label: 'Enviada por WA', badge: cotizaciones.filter((c) => c.estatus === 'enviada').length },
      { value: 'pagada', label: 'Pagada', badge: cotizaciones.filter((c) => c.estatus === 'pagada').length },
      { value: 'vencida', label: 'Vencida', badge: cotizaciones.filter((c) => c.estatus === 'vencida').length },
      { value: 'cancelada', label: 'Cancelada', badge: cotizaciones.filter((c) => c.estatus === 'cancelada').length },
    ],
    [cotizaciones]
  );

  const opcionesResolucionGar = useMemo(
    () => [
      { value: 'todos', label: 'Todas las resoluciones', badge: garantias.length },
      { value: 'Pendiente', label: 'Pendiente de dictamen', badge: kpis.garPendientes },
      {
        value: 'Saldo_a_Favor',
        label: 'Abonada a Saldo a Favor',
        badge: garantias.filter((g) => g.resolucion === 'Saldo_a_Favor').length,
      },
      {
        value: 'Reposicion_Identica',
        label: 'Reposición Idéntica',
        badge: garantias.filter((g) => g.resolucion === 'Reposicion_Identica').length,
      },
      {
        value: 'Rechazada_Extemporanea',
        label: 'Rechazada (> 24h)',
        badge: garantias.filter((g) => g.resolucion === 'Rechazada_Extemporanea').length,
      },
    ],
    [garantias, kpis.garPendientes]
  );

  const cotizacionesFiltradas = useMemo(() => {
    const q = busquedaCot.trim().toLowerCase();
    return cotizaciones.filter((c) => {
      if (filtroEstatusCot !== 'todos' && c.estatus !== filtroEstatusCot) return false;
      if (q) {
        const txt = `${c.folio_crm} ${c.nombre_cliente} ${c.telefono_whatsapp}`.toLowerCase();
        if (!txt.includes(q)) return false;
      }
      return true;
    });
  }, [cotizaciones, busquedaCot, filtroEstatusCot]);

  const garantiasFiltradas = useMemo(() => {
    const q = busquedaGar.trim().toLowerCase();
    return garantias.filter((g) => {
      const resActual = g.resolucion || 'Pendiente';
      if (filtroResGar !== 'todos' && resActual !== filtroResGar) return false;
      if (q) {
        const txt = `${g.folio_garantia || ''} ${g.folio_pedido || ''} ${g.cliente_nombre || ''} ${g.motivo_dano || ''}`.toLowerCase();
        if (!txt.includes(q)) return false;
      }
      return true;
    });
  }, [garantias, busquedaGar, filtroResGar]);

  const busquedaActual = tab === 'cotizaciones' ? busquedaCot : busquedaGar;
  const setBusquedaActual = tab === 'cotizaciones' ? setBusquedaCot : setBusquedaGar;
  const hayFiltrosActivos =
    tab === 'cotizaciones'
      ? Boolean(busquedaCot.trim()) || filtroEstatusCot !== 'todos'
      : Boolean(busquedaGar.trim()) || filtroResGar !== 'todos';

  function limpiarFiltrosActuales() {
    if (tab === 'cotizaciones') {
      setBusquedaCot('');
      setFiltroEstatusCot('todos');
    } else {
      setBusquedaGar('');
      setFiltroResGar('todos');
    }
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* Encabezado ejecutivo corporativo */}
      <div className="erp-page-header erp-users-header erp-anim-1" style={{ alignItems: 'flex-end', gap: 14 }}>
        <div>
          <h1 className="erp-page-title erp-users-title">CRM y Garantías 24h</h1>
          <p className="erp-page-subtitle erp-users-subtitle">
            Elabora cotizaciones mayoristas con envío directo por WhatsApp y dictamina garantías bajo política cero efectivo.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setCerrandoDrawer(false);
            if (tab === 'cotizaciones') {
              setMostrarNuevaCot(true);
            } else {
              setMostrarNuevaGar(true);
            }
          }}
          className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
        >
          <ErpIcon name="plus" size={15} />
          <span>{tab === 'cotizaciones' ? 'Nueva Cotización CRM' : 'Registrar Garantía 24h'}</span>
        </button>
      </div>

      {/* Alerta crítica si falla la carga */}
      {errorGeneral && (
        <ErpAlerta variante="error" banner titulo="No se pudo cargar el módulo CRM">
          {errorGeneral}
        </ErpAlerta>
      )}

      {/* 4 Tarjetas KPI ejecutivas clicables */}
      <div className="erp-user-kpi-grid erp-anim-2">
        <button
          type="button"
          onClick={() => {
            setTab('cotizaciones');
            setFiltroEstatusCot((prev) => (prev === 'enviada' ? 'todos' : 'enviada'));
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            tab === 'cotizaciones' && filtroEstatusCot === 'enviada' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Cotizaciones activas</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--uva" aria-hidden="true">
              <ErpIcon name="briefcase" size={16} />
            </span>
          </div>
          <div className={`erp-user-kpi__value ${kpis.cotActivas === 0 ? 'erp-user-kpi__value--neutro' : ''}`}>
            {kpis.cotActivas}
          </div>
          <span className="erp-user-kpi__meta">En seguimiento: {dineroMX(kpis.montoActivo)}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setTab('cotizaciones');
            setFiltroEstatusCot((prev) => (prev === 'pagada' ? 'todos' : 'pagada'));
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            tab === 'cotizaciones' && filtroEstatusCot === 'pagada' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Cotizaciones cerradas</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--exito" aria-hidden="true">
              <ErpIcon name="check" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.cotPagadas > 0 ? 'erp-user-kpi__value--exito' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.cotPagadas}
          </div>
          <span className="erp-user-kpi__meta">Ventas mayoristas confirmadas</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setTab('garantias');
            setFiltroResGar((prev) => (prev === 'Pendiente' ? 'todos' : 'Pendiente'));
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            tab === 'garantias' && filtroResGar === 'Pendiente' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Garantías pendientes</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--alerta" aria-hidden="true">
              <ErpIcon name="alert" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.garPendientes > 0 ? 'erp-user-kpi__value--alerta' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.garPendientes}
          </div>
          <span className="erp-user-kpi__meta">Validación estricta 24h naturales</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setTab('garantias');
            setFiltroResGar((prev) => (prev === 'Saldo_a_Favor' ? 'todos' : 'Saldo_a_Favor'));
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            tab === 'garantias' && filtroResGar === 'Saldo_a_Favor' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Bonificado en Saldo</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--baja" aria-hidden="true">
              <ErpIcon name="wallet" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${kpis.totalBonificado === 0 ? 'erp-user-kpi__value--neutro' : ''}`}
          >
            {dineroMX(kpis.totalBonificado)}
          </div>
          <span className="erp-user-kpi__meta">Política cero efectivo (auditable)</span>
        </button>
      </div>

      {/* Aviso automático cuando existen garantías 24h sin dictamen */}
      {kpis.garPendientes > 0 && (
        <ErpAlerta
          variante="alerta"
          banner
          titulo={
            kpis.garPendientes === 1
              ? '1 reporte de garantía espera dictamen comercial'
              : `${kpis.garPendientes} reportes de garantía esperan dictamen comercial`
          }
          acciones={
            <button
              type="button"
              onClick={() => {
                setTab('garantias');
                setFiltroResGar('Pendiente');
              }}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-user-lock-banner__btn"
            >
              Revisar pendientes
            </button>
          }
        >
          Verifica la evidencia fotográfica y el plazo máximo de 24 horas naturales post-entrega para resolver por Reposición Idéntica o abono en vivo a Saldo a Favor.
        </ErpAlerta>
      )}

      {/* Barra corporativa unificada: pestañas + búsqueda + filtros */}
      <div className="erp-workbar erp-workbar--users erp-anim-3" style={{ marginBottom: 0 }}>
        <div className="erp-workbar__top">
          <div className="erp-segmented">
            <button
              type="button"
              className={tab === 'cotizaciones' ? 'activo' : ''}
              onClick={() => setTab('cotizaciones')}
            >
              <ErpIcon name="briefcase" size={14} />
              <span>Cotizaciones Mayoristas ({cotizaciones.length})</span>
            </button>
            <button
              type="button"
              className={tab === 'garantias' ? 'activo' : ''}
              onClick={() => setTab('garantias')}
            >
              <ErpIcon name="shield" size={14} />
              <span>Garantías 24 horas ({garantias.length})</span>
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="erp-users-count-pill">
              {tab === 'cotizaciones'
                ? `${cotizacionesFiltradas.length} ${cotizacionesFiltradas.length === 1 ? 'cotización' : 'cotizaciones'}`
                : `${garantiasFiltradas.length} ${garantiasFiltradas.length === 1 ? 'garantía' : 'garantías'}`}
            </span>
            <button
              type="button"
              onClick={() => cargarDatosCrm()}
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
                style={{ paddingRight: busquedaActual ? 34 : 14 }}
                placeholder={
                  tab === 'cotizaciones'
                    ? 'Buscar por folio CRM, cliente o WhatsApp...'
                    : 'Buscar por folio garantía, pedido, cliente o motivo...'
                }
                value={busquedaActual}
                onChange={(e) => setBusquedaActual(e.target.value)}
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
              {busquedaActual && (
                <button
                  type="button"
                  className="erp-workbar__search-clear"
                  onClick={() => setBusquedaActual('')}
                  aria-label="Limpiar búsqueda"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </div>

            {tab === 'cotizaciones' ? (
              <div className="erp-workbar__select" style={{ width: 225 }}>
                <ErpSelect
                  compact
                  value={filtroEstatusCot}
                  onChange={setFiltroEstatusCot}
                  options={opcionesEstatusCot}
                  placeholder="Todos los estatus"
                  searchable={false}
                />
              </div>
            ) : (
              <div className="erp-workbar__select" style={{ width: 245 }}>
                <ErpSelect
                  compact
                  value={filtroResGar}
                  onChange={setFiltroResGar}
                  options={opcionesResolucionGar}
                  placeholder="Todas las resoluciones"
                  searchable={false}
                />
              </div>
            )}
          </div>
        </div>

        {hayFiltrosActivos && (
          <div className="erp-workbar__active-strip">
            <div className="erp-filter-chips">
              {busquedaActual.trim() && (
                <button type="button" className="erp-filter-chip" onClick={() => setBusquedaActual('')}>
                  <span>Búsqueda: &ldquo;{busquedaActual.trim()}&rdquo;</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {tab === 'cotizaciones' && filtroEstatusCot !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroEstatusCot('todos')}>
                  <span>Estatus: {ESTATUS_COT_META[filtroEstatusCot]?.label || filtroEstatusCot}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {tab === 'garantias' && filtroResGar !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroResGar('todos')}>
                  <span>Resolución: {RESOLUCION_GAR_META[filtroResGar]?.label || filtroResGar}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={limpiarFiltrosActuales}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
            >
              Limpiar filtros
            </button>
          </div>
        )}
      </div>

      {/* TABLA CORPORATIVA SEGÚN PESTAÑA ACTIVA */}
      {tab === 'cotizaciones' ? (
        <div
          key={`crm-cot-${filtroEstatusCot}`}
          className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch"
        >
          <table className="erp-tabla erp-tabla--users">
            <thead>
              <tr>
                <th>Folio CRM</th>
                <th>Cliente / WhatsApp</th>
                <th>Partidas</th>
                <th>Total Cotizado</th>
                <th>Estatus</th>
                <th style={{ textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                    Cargando cotizaciones mayoristas...
                  </td>
                </tr>
              ) : cotizacionesFiltradas.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 24, textAlign: 'center' }}>
                    <div className="erp-empty-bee">
                      <span className="erp-empty-bee__ico" aria-hidden="true">
                        <ErpAbejitaIcon variant="contorno" size={38} />
                      </span>
                      <span className="erp-empty-bee__title">No hay cotizaciones registradas en esta vista</span>
                      <span className="erp-empty-bee__desc">
                        Crea una nueva cotización formal con precios de mayoreo para enviarla directo al WhatsApp del cliente.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCerrandoDrawer(false);
                          setMostrarNuevaCot(true);
                        }}
                        className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                        style={{ marginTop: 4 }}
                      >
                        <ErpIcon name="plus" size={14} />
                        <span>Nueva Cotización CRM</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                cotizacionesFiltradas.map((cot) => {
                  const meta = ESTATUS_COT_META[cot.estatus] || ESTATUS_COT_META.enviada;
                  const partidas = Array.isArray(cot.detalle_productos_json) ? cot.detalle_productos_json : [];
                  return (
                    <tr key={cot.id_cotizacion}>
                      <td>
                        <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}>
                          {cot.folio_crm}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                          {fechaCorta(cot.fecha_creacion)}
                        </div>
                        {cot.vigencia_hasta && (
                          <div style={{ fontSize: 11, color: 'var(--erp-text-muted)', marginTop: 1 }}>
                            Vigencia: {cot.vigencia_hasta}
                          </div>
                        )}
                      </td>

                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div className="erp-user-avatar">{obtenerIniciales(cot.nombre_cliente)}</div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13.5 }}>
                              {cot.nombre_cliente}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                              WA: {cot.telefono_whatsapp}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13 }}>
                          {partidas.length} {partidas.length === 1 ? 'producto' : 'productos'}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', maxWidth: 230, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {partidas.map((p) => `${p.cantidad}× ${p.nombre_dulce}`).join(', ') || 'Sin partidas'}
                        </div>
                      </td>

                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 800, color: 'var(--erp-text)', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}>
                          {dineroMX(cot.total_cotizado)}
                        </div>
                        {Number(cot.descuento_mayorista || 0) > 0 && (
                          <div style={{ fontSize: 11.5, color: '#047857', fontWeight: 600 }}>
                            Desc. -{dineroMX(cot.descuento_mayorista)}
                          </div>
                        )}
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
                          <a
                            href={construirEnlaceWhatsAppCotizacion(cot)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                            style={{ textDecoration: 'none' }}
                            title="Abrir cotización formateada en WhatsApp"
                          >
                            <ErpIcon name="message" size={13} />
                            <span>WhatsApp</span>
                          </a>

                          <button
                            type="button"
                            onClick={() => imprimirFormatoFo03(cot)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                            title="Imprimir / Guardar PDF de la cotización"
                          >
                            <ErpIcon name="download" size={13} />
                            <span>PDF</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => abrirGestionCotizacion(cot)}
                            className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill erp-btn-user-compact"
                          >
                            <ErpIcon name="external" size={13} />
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
      ) : (
        <div
          key={`crm-gar-${filtroResGar}`}
          className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch"
        >
          <table className="erp-tabla erp-tabla--users">
            <thead>
              <tr>
                <th>Folio / Pedido</th>
                <th>Cliente e Incidencia</th>
                <th>Evidencia y Plazo 24h</th>
                <th>Resolución</th>
                <th style={{ textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={5} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                    Cargando reportes de garantía...
                  </td>
                </tr>
              ) : garantiasFiltradas.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: 24, textAlign: 'center' }}>
                    <div className="erp-empty-bee">
                      <span className="erp-empty-bee__ico" aria-hidden="true">
                        <ErpAbejitaIcon variant="contorno" size={38} />
                      </span>
                      <span className="erp-empty-bee__title">No hay garantías registradas en esta vista</span>
                      <span className="erp-empty-bee__desc">
                        Registra incidencias dentro de las primeras 24 horas naturales posteriores a la entrega con evidencia fotográfica (.webp).
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCerrandoDrawer(false);
                          setMostrarNuevaGar(true);
                        }}
                        className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                        style={{ marginTop: 4 }}
                      >
                        <ErpIcon name="plus" size={14} />
                        <span>Registrar Garantía 24h</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                garantiasFiltradas.map((gar) => {
                  const resClave = gar.resolucion || 'Pendiente';
                  const meta = RESOLUCION_GAR_META[resClave] || RESOLUCION_GAR_META.Pendiente;
                  const horas = Number(gar.horas_transcurridas || 0);
                  const fueraDePlazo = horas > 24;

                  return (
                    <tr key={gar.id_garantia}>
                      <td>
                        <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}>
                          {gar.folio_garantia || `GAR-${gar.id_garantia}`}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--erp-text-2)', fontWeight: 600 }}>
                          Pedido: {gar.folio_pedido || `#${gar.id_pedido}`}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 1 }}>
                          {fechaCorta(gar.fecha_reporte)}
                        </div>
                      </td>

                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div className="erp-user-avatar">{obtenerIniciales(gar.cliente_nombre)}</div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13.5 }}>
                              {gar.cliente_nombre || 'Cliente'}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', maxWidth: 260 }}>
                              {gar.motivo_dano || 'Reporte de daño'}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          {gar.evidencia_foto_url ? (
                            <a
                              href={gar.evidencia_foto_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Abrir evidencia fotográfica"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={gar.evidencia_foto_url}
                                alt="Evidencia"
                                className="erp-crm-evidence-thumb"
                              />
                            </a>
                          ) : (
                            <span
                              className="erp-crm-evidence-thumb"
                              style={{ display: 'grid', placeItems: 'center', color: 'var(--erp-text-muted)' }}
                              title="Sin fotografía"
                            >
                              <ErpIcon name="image" size={16} />
                            </span>
                          )}

                          <div style={{ display: 'grid', gap: 3 }}>
                            <span
                              className={`erp-sla-pill ${
                                fueraDePlazo
                                  ? 'erp-sla-pill--late'
                                  : horas >= 18
                                    ? 'erp-sla-pill--warn'
                                    : 'erp-sla-pill--ok'
                              }`}
                            >
                              <ErpIcon name="clock" size={11} />
                              <span>{horas.toFixed(1)}h · {fueraDePlazo ? 'Extemporánea' : 'En plazo 24h'}</span>
                            </span>
                            <span style={{ fontSize: 11, color: 'var(--erp-text-muted)' }}>
                              {gar.evidencia_foto_url ? 'Con fotografía .webp' : 'Sin evidencia adjunta'}
                            </span>
                          </div>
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
                        {Number(gar.monto_bonificado || 0) > 0 && (
                          <div style={{ fontSize: 11.5, color: '#047857', fontWeight: 700, marginTop: 3 }}>
                            +{dineroMX(gar.monto_bonificado)} Saldo
                          </div>
                        )}
                      </td>

                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div className="erp-user-actions-row">
                          <button
                            type="button"
                            onClick={() => imprimirFormatoFo04(gar)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                            title="Imprimir / Guardar PDF del reporte de garantía"
                          >
                            <ErpIcon name="download" size={13} />
                            <span>PDF</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => abrirResolucionGarantia(gar)}
                            className={`erp-btn erp-btn--sm erp-btn--pill erp-btn-user-compact ${
                              resClave === 'Pendiente' ? 'erp-btn--primario' : 'erp-btn--secundario'
                            }`}
                          >
                            <ErpIcon name="shield" size={13} />
                            <span>{resClave === 'Pendiente' ? 'Dictaminar' : 'Ver detalle'}</span>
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
      )}

      {/* ═══════════ DRAWER 1: NUEVA COTIZACIÓN MAYORISTA (FO_03) ═══════════ */}
      {mostrarNuevaCot &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawer ? 'cerrando' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) cerrarDrawers();
            }}
          >
            <aside className="erp-drawer erp-drawer--wide erp-drawer--uva" role="dialog" aria-modal="true">
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Cotización Formal · Ventas Mayoreo</span>
                  <h3 className="erp-drawer__title">Nueva Cotización Mayorista</h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawers} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <form onSubmit={guardarNuevaCotizacion} style={{ display: 'contents' }}>
                <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                  {/* 01 — Datos del cliente */}
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <span className="erp-form-section__title">Datos del cliente o prospecto</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12 }}>
                      <div>
                        <label className="erp-label">Vincular cliente existente (opcional)</label>
                        <ErpSelect
                          value={formCot.id_cliente}
                          onChange={seleccionarClienteCotizacion}
                          searchable
                          placeholder="Buscar en Cartera de Clientes..."
                          options={[
                            { value: '', label: 'Prospecto nuevo (captura manual)' },
                            ...clientes.map((c) => ({
                              value: String(c.id_cliente),
                              label: `${c.nombre_completo} · ${c.telefono || c.correo}`,
                            })),
                          ]}
                        />
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div>
                          <label className="erp-label">Nombre del cliente / negocio *</label>
                          <input
                            required
                            className="erp-input"
                            placeholder="Ej. Dulcería La Estrella / Juan Pérez"
                            value={formCot.nombre_cliente}
                            onChange={(e) => setFormCot((p) => ({ ...p, nombre_cliente: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label className="erp-label">WhatsApp (10 dígitos) *</label>
                          <input
                            required
                            className="erp-input"
                            placeholder="2221234567"
                            value={formCot.telefono_whatsapp}
                            onChange={(e) => setFormCot((p) => ({ ...p, telefono_whatsapp: e.target.value }))}
                          />
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* 02 — Partidas de productos */}
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">02</span>
                      <span className="erp-form-section__title">Partidas de productos (catálogo completo)</span>
                    </div>

                    <div style={{ display: 'grid', gap: 10 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px auto', gap: 8, alignItems: 'end' }}>
                        <div>
                          <label className="erp-label">Producto del catálogo (se agrega al seleccionarlo)</label>
                          <ErpSelect
                            value={prodAgregarId}
                            onChange={(val) => {
                              setProdAgregarId(val);
                              if (val) agregarPartidaCotizacion(val);
                            }}
                            searchable
                            placeholder="Buscar y agregar dulce o código de barras..."
                            options={productos.map((p) => ({
                              value: String(p.id_producto),
                              label: `${p.nombre_dulce} (${p.presentacion || 'Pza'}) — ${dineroMX(
                                Number(cantAgregar || 1) >= 5 && Number(p.precio_mayoreo_5_mas || 0) > 0
                                  ? p.precio_mayoreo_5_mas
                                  : p.precio_unitario
                              )}`,
                              badge: p.solo_visualizacion ? 'Catálogo' : `Stock ${p.stock_web}`,
                            }))}
                          />
                        </div>
                        <div>
                          <label className="erp-label">Cant. inicial</label>
                          <input
                            type="number"
                            min={1}
                            className="erp-input"
                            value={cantAgregar}
                            onChange={(e) => setCantAgregar(e.target.value)}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => agregarPartidaCotizacion()}
                          className="erp-btn erp-btn--uva erp-btn--pill"
                        >
                          <ErpIcon name="plus" size={14} />
                          <span>Agregar</span>
                        </button>
                      </div>

                      {formCot.partidas.length === 0 ? (
                        <ErpAlerta variante="morado" compacto titulo="Sin partidas agregadas">
                          Selecciona al menos un producto del catálogo para calcular automáticamente el subtotal y descuento mayorista.
                        </ErpAlerta>
                      ) : (
                        <div style={{ border: '1px solid #ECE7F2', borderRadius: 14, overflow: 'hidden' }}>
                          {formCot.partidas.map((it, idx) => (
                            <div
                              key={`${it.id_producto}-${idx}`}
                              style={{
                                display: 'grid',
                                gridTemplateColumns: '1fr 78px 96px auto',
                                gap: 8,
                                alignItems: 'center',
                                padding: '10px 12px',
                                borderBottom: idx < formCot.partidas.length - 1 ? '1px solid #F3EEF9' : 'none',
                                background: '#FFFFFF',
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <strong style={{ display: 'block', fontSize: 13, color: 'var(--erp-text)' }}>
                                  {it.nombre_dulce}
                                </strong>
                                <span style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                                  {it.presentacion} · Subtotal: <b>{dineroMX(it.cantidad * it.precio_unitario)}</b>
                                </span>
                              </div>
                              <input
                                type="number"
                                min={1}
                                className="erp-input"
                                style={{ height: 34, padding: '0 8px' }}
                                value={it.cantidad}
                                onChange={(e) => actualizarPartida(idx, 'cantidad', e.target.value)}
                                aria-label="Cantidad"
                              />
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                className="erp-input"
                                style={{ height: 34, padding: '0 8px' }}
                                value={it.precio_unitario}
                                onChange={(e) => actualizarPartida(idx, 'precio_unitario', e.target.value)}
                                aria-label="Precio unitario"
                              />
                              <button
                                type="button"
                                onClick={() => quitarPartida(idx)}
                                className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                                style={{ color: '#B91C1C', padding: '0 9px' }}
                                aria-label="Quitar partida"
                              >
                                <ErpIcon name="trash" size={13} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </section>

                  {/* 03 — Descuento, enlace de pago y resumen */}
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">03</span>
                      <span className="erp-form-section__title">Condiciones comerciales y resumen</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: 10 }}>
                        <div>
                          <label className="erp-label">Descuento (%)</label>
                          <input
                            type="number"
                            min={0}
                            max={80}
                            step="0.5"
                            className="erp-input"
                            value={formCot.descuento_pct}
                            onChange={(e) => setFormCot((p) => ({ ...p, descuento_pct: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label className="erp-label">Enlace de pago dinámico (opcional)</label>
                          <input
                            className="erp-input"
                            placeholder="https://pago.dulceriascandy.com/..."
                            value={formCot.enlace_pago_dinamico}
                            onChange={(e) => setFormCot((p) => ({ ...p, enlace_pago_dinamico: e.target.value }))}
                          />
                        </div>
                      </div>

                      <div>
                        <label className="erp-label">Notas internas o condiciones de entrega</label>
                        <textarea
                          rows={2}
                          className="erp-input"
                          style={{ resize: 'vertical', fontFamily: 'inherit' }}
                          placeholder="Tiempo de entrega, factura CFDI requerida, vigencia especial..."
                          value={formCot.notas}
                          onChange={(e) => setFormCot((p) => ({ ...p, notas: e.target.value }))}
                        />
                      </div>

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
                          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{dineroMX(subtotalNuevaCot)}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', color: '#047857', fontWeight: 600 }}>
                          <span>Descuento mayorista ({formCot.descuento_pct || 0}%)</span>
                          <span style={{ fontVariantNumeric: 'tabular-nums' }}>-{dineroMX(descuentoNuevaCot)}</span>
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
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          <span>Total Cotizado</span>
                          <span>{dineroMX(totalNuevaCot)}</span>
                        </div>
                      </div>
                    </div>
                  </section>
                </div>

                <footer className="erp-drawer__foot">
                  <button type="button" onClick={cerrarDrawers} className="erp-btn erp-btn--secundario erp-btn--pill">
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={guardandoCot || formCot.partidas.length === 0}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{guardandoCot ? 'Generando...' : 'Guardar Cotización CRM'}</span>
                  </button>
                </footer>
              </form>
            </aside>
          </div>,
          document.body
        )}

      {/* ═══════════ DRAWER 2: GESTIONAR COTIZACIÓN EXISTENTE ═══════════ */}
      {cotActiva &&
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
                  <span className="erp-drawer__eyebrow">Seguimiento Mayorista</span>
                  <h3 className="erp-drawer__title">{cotActiva.folio_crm}</h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawers} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <form onSubmit={actualizarCotizacionExistente} style={{ display: 'contents' }}>
                <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <span className="erp-form-section__title">Resumen comercial</span>
                    </div>

                    <div
                      style={{
                        padding: 14,
                        borderRadius: 14,
                        background: '#FAF8FC',
                        border: '1px solid #ECE7F2',
                        display: 'grid',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 14.5, color: 'var(--erp-text)' }}>{cotActiva.nombre_cliente}</strong>
                        <strong style={{ fontSize: 16, color: 'var(--erp-uva)', fontVariantNumeric: 'tabular-nums' }}>
                          {dineroMX(cotActiva.total_cotizado)}
                        </strong>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--erp-text-muted)' }}>
                        WhatsApp: {cotActiva.telefono_whatsapp} · Vigencia: {cotActiva.vigencia_hasta || 'Sin límite'}
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                        <a
                          href={construirEnlaceWhatsAppCotizacion(cotActiva)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          style={{ textDecoration: 'none' }}
                        >
                          <ErpIcon name="message" size={13} />
                          <span>Enviar por WhatsApp</span>
                        </a>
                        <button
                          type="button"
                          onClick={() => imprimirFormatoFo03(cotActiva)}
                          className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill"
                        >
                          <ErpIcon name="download" size={13} />
                          <span>Imprimir Cotización (PDF)</span>
                        </button>
                      </div>
                    </div>
                  </section>

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">02</span>
                      <span className="erp-form-section__title">Actualización de estatus y cierre</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12 }}>
                      <div>
                        <label className="erp-label">Estatus comercial</label>
                        <ErpSelect
                          value={estatusEditCot}
                          onChange={setEstatusEditCot}
                          searchable={false}
                          options={[
                            { value: 'borrador', label: 'Borrador' },
                            { value: 'enviada', label: 'Enviada por WhatsApp' },
                            { value: 'pagada', label: 'Pagada (Venta cerrada)' },
                            { value: 'vencida', label: 'Vencida' },
                            { value: 'cancelada', label: 'Cancelada' },
                          ]}
                        />
                      </div>

                      {estatusEditCot === 'pagada' && !cotActiva.pagada && (
                        <ErpAlerta variante="morado" compacto apilado titulo="Conversión a pedido en Almacén 2 Norte">
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 700, color: '#3B0D54' }}>
                            <input
                              type="checkbox"
                              checked={convertirAPedido}
                              onChange={(e) => setConvertirAPedido(e.target.checked)}
                            />
                            <span>Generar automáticamente pedido formal en tbl_pedidos listo para surtido</span>
                          </label>
                        </ErpAlerta>
                      )}

                      <div>
                        <label className="erp-label">Enlace de pago</label>
                        <input
                          className="erp-input"
                          placeholder="https://..."
                          value={enlaceEditCot}
                          onChange={(e) => setEnlaceEditCot(e.target.value)}
                        />
                      </div>

                      <div>
                        <label className="erp-label">Notas de seguimiento</label>
                        <textarea
                          rows={3}
                          className="erp-input"
                          style={{ resize: 'vertical', fontFamily: 'inherit' }}
                          value={notasEditCot}
                          onChange={(e) => setNotasEditCot(e.target.value)}
                        />
                      </div>
                    </div>
                  </section>
                </div>

                <footer className="erp-drawer__foot">
                  <button type="button" onClick={cerrarDrawers} className="erp-btn erp-btn--secundario erp-btn--pill">
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={procesandoCot}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{procesandoCot ? 'Guardando...' : 'Guardar cambios'}</span>
                  </button>
                </footer>
              </form>
            </aside>
          </div>,
          document.body
        )}

      {/* ═══════════ DRAWER 3: NUEVA GARANTÍA 24H (FO_04) ═══════════ */}
      {mostrarNuevaGar &&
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
                  <span className="erp-drawer__eyebrow">Garantías · Plazo máximo 24 horas</span>
                  <h3 className="erp-drawer__title">Registrar Garantía 24 Horas</h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawers} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <form onSubmit={guardarNuevaGarantia} style={{ display: 'contents' }}>
                <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                  <ErpAlerta variante="alerta" compacto titulo="Ventana estricta de 24 horas naturales">
                    El sistema calcula automáticamente las horas transcurridas desde la entrega del pedido y exige evidencia fotográfica comprimida (`.webp`).
                  </ErpAlerta>

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <span className="erp-form-section__title">Pedido y producto afectado</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12 }}>
                      <div>
                        <label className="erp-label">Pedido relacionado *</label>
                        <ErpSelect
                          value={formGar.id_pedido}
                          onChange={(val) => setFormGar((p) => ({ ...p, id_pedido: val, id_producto: '' }))}
                          searchable
                          placeholder="Buscar folio CND-... o nombre de cliente..."
                          options={pedidos.map((p) => ({
                            value: String(p.id_pedido),
                            label: `${p.folio} · ${p.cliente_nombre} (${dineroMX(Number(p.total || 0) + Number(p.saldo_aplicado || 0))})`,
                            badge: p.estado_pedido,
                          }))}
                        />
                      </div>

                      {pedidoGarSeleccionado && (
                        <div>
                          <label className="erp-label">Producto afectado (opcional)</label>
                          <ErpSelect
                            value={formGar.id_producto}
                            onChange={(val) => setFormGar((p) => ({ ...p, id_producto: val }))}
                            searchable={false}
                            placeholder="Todo el pedido o seleccionar partida..."
                            options={[
                              { value: '', label: 'Incidencia general del pedido' },
                              ...(pedidoGarSeleccionado.items || []).map((it) => ({
                                value: String(it.id_producto),
                                label: `${it.cantidad}× ${it.nombre_producto} — ${dineroMX(it.subtotal_linea)}`,
                              })),
                            ]}
                          />
                        </div>
                      )}

                      <div>
                        <label className="erp-label">Motivo del daño o incidencia *</label>
                        <ErpSelect
                          value={formGar.motivo_dano}
                          onChange={(val) => setFormGar((p) => ({ ...p, motivo_dano: val }))}
                          searchable={false}
                          options={MOTIVOS_DANO.map((m) => ({ value: m, label: m }))}
                        />
                      </div>
                    </div>
                  </section>

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">02</span>
                      <span className="erp-form-section__title">Evidencia fotográfica y observaciones</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12 }}>
                      <div>
                        <label className="erp-label">Fotografía de evidencia (.webp automático)</label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            disabled={subiendoEvidencia}
                            onClick={() => inputEvidenciaRef.current?.click()}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          >
                            <ErpIcon name="image" size={14} />
                            <span>{subiendoEvidencia ? 'Comprimiendo...' : 'Subir foto de evidencia'}</span>
                          </button>
                          <input
                            ref={inputEvidenciaRef}
                            type="file"
                            accept="image/*"
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              subirFotoEvidenciaGarantia(file);
                            }}
                          />
                          {formGar.evidencia_foto_url && (
                            <span style={{ fontSize: 12, color: '#047857', fontWeight: 700 }}>
                              Evidencia lista
                            </span>
                          )}
                        </div>

                        {formGar.evidencia_foto_url && (
                          <div style={{ marginTop: 10 }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={formGar.evidencia_foto_url}
                              alt="Vista previa de evidencia"
                              style={{
                                width: '100%',
                                maxHeight: 190,
                                objectFit: 'cover',
                                borderRadius: 12,
                                border: '1px solid #ECE7F2',
                              }}
                            />
                          </div>
                        )}
                      </div>

                      <div>
                        <label className="erp-label">Observaciones del reporte</label>
                        <textarea
                          rows={2}
                          className="erp-input"
                          style={{ resize: 'vertical', fontFamily: 'inherit' }}
                          placeholder="Detalles del empaque, lote visible o comentario del cliente..."
                          value={formGar.observaciones}
                          onChange={(e) => setFormGar((p) => ({ ...p, observaciones: e.target.value }))}
                        />
                      </div>
                    </div>
                  </section>
                </div>

                <footer className="erp-drawer__foot">
                  <button type="button" onClick={cerrarDrawers} className="erp-btn erp-btn--secundario erp-btn--pill">
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={guardandoGar || !formGar.id_pedido}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{guardandoGar ? 'Registrando...' : 'Registrar Garantía'}</span>
                  </button>
                </footer>
              </form>
            </aside>
          </div>,
          document.body
        )}

      {/* ═══════════ DRAWER 4: DICTAMINAR GARANTÍA 24H ═══════════ */}
      {garActiva &&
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
                garActiva.resolucion === 'Saldo_a_Favor'
                  ? 'erp-drawer--success'
                  : garActiva.resolucion === 'Rechazada_Extemporanea'
                    ? 'erp-drawer--danger'
                    : 'erp-drawer--uva'
              }`}
              role="dialog"
              aria-modal="true"
            >
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Dictamen de Garantía 24h</span>
                  <h3 className="erp-drawer__title">
                    {garActiva.folio_garantia || `GAR-${garActiva.id_garantia}`}
                  </h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawers} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <form onSubmit={confirmarResolucionGarantia} style={{ display: 'contents' }}>
                <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                  {Number(garActiva.horas_transcurridas || 0) > 24 ? (
                    <ErpAlerta variante="error" compacto titulo="Reporte fuera de plazo (> 24 horas)">
                      Transcurrieron <b>{Number(garActiva.horas_transcurridas).toFixed(1)} horas</b> desde la entrega. Al superar el plazo de 24 horas naturales, corresponde dictaminar como Rechazada Extemporánea salvo autorización especial.
                    </ErpAlerta>
                  ) : (
                    <ErpAlerta variante="exito" compacto titulo="Reporte dentro del plazo de 24 horas">
                      Reportado a las <b>{Number(garActiva.horas_transcurridas || 0).toFixed(1)} horas</b> post-entrega. Elegible para Reposición Idéntica o abono a Saldo a Favor.
                    </ErpAlerta>
                  )}

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <span className="erp-form-section__title">Detalle de incidencia y evidencia</span>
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
                      <div>
                        <strong style={{ color: 'var(--erp-text)' }}>{garActiva.cliente_nombre}</strong> · Pedido{' '}
                        <b style={{ color: 'var(--erp-uva)' }}>{garActiva.folio_pedido || `#${garActiva.id_pedido}`}</b>
                      </div>
                      <div style={{ color: 'var(--erp-text-muted)' }}>Motivo: {garActiva.motivo_dano}</div>

                      <div>
                        <button
                          type="button"
                          onClick={() => imprimirFormatoFo04(garActiva)}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                        >
                          <ErpIcon name="download" size={13} />
                          <span>Imprimir Reporte (PDF)</span>
                        </button>
                      </div>

                      {garActiva.evidencia_foto_url && (
                        <a href={garActiva.evidencia_foto_url} target="_blank" rel="noopener noreferrer">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={garActiva.evidencia_foto_url}
                            alt="Evidencia de garantía"
                            style={{
                              width: '100%',
                              maxHeight: 210,
                              objectFit: 'cover',
                              borderRadius: 12,
                              border: '1px solid #E8DEF2',
                              marginTop: 4,
                            }}
                          />
                        </a>
                      )}
                    </div>
                  </section>

                  {garActiva.resolucion && garActiva.resolucion !== 'Pendiente' ? (
                    <ErpAlerta variante="morado" compacto titulo="Garantía ya dictaminada">
                      <div>
                        Resolución aplicada: <b>{RESOLUCION_GAR_META[garActiva.resolucion]?.label || garActiva.resolucion}</b>
                      </div>
                      {Number(garActiva.monto_bonificado || 0) > 0 && (
                        <div>Monto bonificado a Saldo a Favor: <b>{dineroMX(garActiva.monto_bonificado)}</b></div>
                      )}
                      {garActiva.resuelto_por && <div>Dictaminó: {garActiva.resuelto_por}</div>}
                    </ErpAlerta>
                  ) : (
                    <section className="erp-form-section">
                      <div className="erp-form-section__head">
                        <span className="erp-form-section__num">02</span>
                        <span className="erp-form-section__title">Dictamen oficial (Política cero efectivo)</span>
                      </div>

                      <div style={{ display: 'grid', gap: 12 }}>
                        <div>
                          <label className="erp-label">Resolución a aplicar *</label>
                          <ErpSelect
                            value={resolucionElegida}
                            onChange={setResolucionElegida}
                            searchable={false}
                            options={[
                              { value: 'Saldo_a_Favor', label: 'Abonar a Saldo a Favor (en vivo)' },
                              { value: 'Reposicion_Identica', label: 'Aprobar Reposición Idéntica' },
                              { value: 'Rechazada_Extemporanea', label: 'Rechazar por extemporánea (> 24h)' },
                            ]}
                          />
                        </div>

                        {resolucionElegida === 'Reposicion_Identica' && (() => {
                          const prodAf = productos.find((p) => Number(p.id_producto) === Number(garActiva.id_producto));
                          if (!prodAf) {
                            return (
                              <ErpAlerta variante="morado" compacto titulo="Verificación de existencias">
                                Confirma en Almacén 2 Norte que el producto afectado tenga existencia disponible antes de despachar la reposición idéntica.
                              </ErpAlerta>
                            );
                          }
                          const stockDisp = Number(prodAf.stock_web || 0);
                          return stockDisp <= 0 ? (
                            <ErpAlerta
                              variante="alerta"
                              compacto
                              apilado
                              titulo={`Producto agotado en Sucursal 2 Norte (${prodAf.nombre_dulce})`}
                            >
                              <div style={{ marginBottom: 8 }}>
                                Existencia web actual: <b>0 unidades</b>. Cuando el producto está agotado corresponde otorgar <b>Saldo a Favor</b>.
                              </div>
                              <button
                                type="button"
                                onClick={() => setResolucionElegida('Saldo_a_Favor')}
                                className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill"
                              >
                                Cambiar a Saldo a Favor
                              </button>
                            </ErpAlerta>
                          ) : (
                            <ErpAlerta variante="exito" compacto titulo="Existencia confirmada en Sucursal 2 Norte">
                              <b>{prodAf.nombre_dulce}</b> cuenta con <b>{stockDisp} unidades</b> disponibles para reposición idéntica.
                            </ErpAlerta>
                          );
                        })()}

                        {resolucionElegida === 'Saldo_a_Favor' && (
                          <>
                            <ErpAlerta variante="alerta" compacto titulo="Política cero efectivo">
                              El importe se abonará automáticamente al monedero del cliente en `tbl_clientes.saldo_a_favor` y se reflejará en su tienda sin recargar la página.
                            </ErpAlerta>
                            <div>
                              <label className="erp-label">Monto a bonificar en Saldo a Favor (MXN) *</label>
                              <input
                                type="number"
                                min="0.01"
                                step="0.01"
                                required
                                className="erp-input"
                                placeholder="Ej. 150.00"
                                value={montoBonificar}
                                onChange={(e) => setMontoBonificar(e.target.value)}
                              />
                            </div>
                          </>
                        )}

                        <div>
                          <label className="erp-label">Observaciones del dictamen</label>
                          <textarea
                            rows={3}
                            className="erp-input"
                            style={{ resize: 'vertical', fontFamily: 'inherit' }}
                            placeholder="Justificación del dictamen para auditoría y notificación al cliente..."
                            value={obsResolucion}
                            onChange={(e) => setObsResolucion(e.target.value)}
                          />
                        </div>
                      </div>
                    </section>
                  )}
                </div>

                {(!garActiva.resolucion || garActiva.resolucion === 'Pendiente') && (
                  <footer className="erp-drawer__foot">
                    <button type="button" onClick={cerrarDrawers} className="erp-btn erp-btn--secundario erp-btn--pill">
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={
                        procesandoGar ||
                        (resolucionElegida === 'Saldo_a_Favor' && Number(montoBonificar || 0) <= 0)
                      }
                      className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                    >
                      <ErpIcon name="check" size={15} />
                      <span>{procesandoGar ? 'Aplicando dictamen...' : 'Confirmar dictamen'}</span>
                    </button>
                  </footer>
                )}
              </form>
            </aside>
          </div>,
          document.body
        )}
    </div>
  );
}
