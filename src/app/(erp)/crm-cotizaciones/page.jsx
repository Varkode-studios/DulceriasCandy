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
 *      y cálculo automático de descuento mayorista, folio `CRM-...` y vigencia.
 *    - Botón directo para enviar la cotización formateada por **WhatsApp** con enlace de pago.
 *    - Conversión de cotización pagada a pedido formal en `tbl_pedidos` listo para surtido en 2 Norte.
 * 2. **Garantías 24 Horas (`FO_04` / `RN_S15` / Política cero efectivo):**
 *    - Registro de incidencias vinculadas a pedidos reales (`tbl_pedidos`), carga de evidencia
 *      fotográfica comprimida a `.webp` en `multimedia-candy/garantias/` y cálculo automático de
 *      horas transcurridas desde la entrega (alertando y sugiriendo rechazo si supera 24h).
 *    - Resolución directa: `Reposicion_Identica`, `Rechazada_Extemporanea` o `Saldo_a_Favor`
 *      (abonando automáticamente en `tbl_clientes.saldo_a_favor` + `tbl_movimientos_saldo` y
 *      emitiendo `publicarPingCuentaCliente` para actualizar en vivo sin F5 la tienda del cliente).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import { comprimirImagenWebp, BUCKET_MULTIMEDIA } from '@/lib/erp/imagenesProducto';
import { publicarPingCuentaCliente } from '@/lib/ecommerce/notificacionesTienda';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';

/* ─────────── CATÁLOGOS VISUALES Y HELPERS ─────────── */

const ESTATUS_COT_META = {
  borrador: { label: 'Borrador', bg: '#F3F4F6', color: '#4B5563' },
  enviada: { label: 'Enviada por WA', bg: '#E0F2FE', color: '#0369A1' },
  pagada: { label: 'Pagada', bg: '#E8F7EF', color: '#007A3B' },
  vencida: { label: 'Vencida', bg: '#FEF3C7', color: '#92400E' },
  cancelada: { label: 'Cancelada', bg: '#FEE2E2', color: '#B91C1C' },
};

const RESOLUCION_GAR_META = {
  Pendiente: { label: 'Pendiente de dictamen', bg: '#FEF3C7', color: '#92400E' },
  Reposicion_Identica: { label: 'Reposición Idéntica', bg: '#E0F2FE', color: '#0369A1' },
  Saldo_a_Favor: { label: 'Abonada a Saldo a Favor', bg: '#E8F7EF', color: '#007A3B' },
  Rechazada_Extemporanea: { label: 'Rechazada (> 24h)', bg: '#FEE2E2', color: '#B91C1C' },
};

const MOTIVOS_DANO = [
  'Empaque roto o aplastado en traslado',
  'Producto derretido o dañado por temperatura',
  'Faltante de piezas dentro del paquete',
  'Producto distinto al solicitado',
  'Caducidad próxima o defecto de fábrica',
];

/**
 * Formatea un monto numérico a moneda mexicana (`$1,234.50`).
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
 * Formatea fecha ISO en zona horaria de Puebla.
 *
 * @param {string|null} iso - Fecha ISO.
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
 * Construye enlace de WhatsApp con el desglose formal de una cotización mayorista (`FO_03`).
 *
 * @param {Object} cot - Registro de `tbl_cotizaciones_crm`.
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

/**
 * Página principal del módulo **CRM y Garantías 24h** de SIGE Candy.
 *
 * @returns {JSX.Element}
 */
export default function CrmCotizacionesPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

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

  // Drawer Nueva Cotización
  const [mostrarNuevaCot, setMostrarNuevaCot] = useState(false);
  const [formCot, setFormCot] = useState({
    id_cliente: '',
    nombre_cliente: '',
    telefono_whatsapp: '',
    descuento_pct: 5,
    enlace_pago_dinamico: '',
    notas: '',
    partidas: [],
  });
  const [prodAgregarId, setProdAgregarId] = useState('');
  const [cantAgregar, setCantAgregar] = useState(5);
  const [guardandoCot, setGuardandoCot] = useState(false);

  // Drawer Gestionar Cotización existente
  const [cotActiva, setCotActiva] = useState(null);
  const [estatusEditCot, setEstatusEditCot] = useState('enviada');
  const [enlaceEditCot, setEnlaceEditCot] = useState('');
  const [notasEditCot, setNotasEditCot] = useState('');
  const [convertirAPedido, setConvertirAPedido] = useState(true);
  const [procesandoCot, setProcesandoCot] = useState(false);

  // Drawer Nueva Garantía 24h
  const [mostrarNuevaGar, setMostrarNuevaGar] = useState(false);
  const [formGar, setFormGar] = useState({
    id_pedido: '',
    id_producto: '',
    motivo_dano: MOTIVOS_DANO[0],
    evidencia_foto_url: '',
    observaciones: '',
  });
  const [subiendoEvidencia, setSubiendoEvidencia] = useState(false);
  const [guardandoGar, setGuardandoGar] = useState(false);

  // Drawer Resolver Garantía 24h
  const [garActiva, setGarActiva] = useState(null);
  const [resolucionElegida, setResolucionElegida] = useState('Saldo_a_Favor');
  const [montoBonificar, setMontoBonificar] = useState('');
  const [obsResolucion, setObsResolucion] = useState('');
  const [procesandoGar, setProcesandoGar] = useState(false);

  /**
   * Obtiene los encabezados de autenticación aislados de SIGE Candy.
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
   * Carga en paralelo cotizaciones, garantías, productos, clientes y pedidos vía `GET /api/admin/crm`.
   *
   * @param {{ silencioso?: boolean }} [opciones]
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

        setCotizaciones(data.cotizaciones || []);
        setGarantias(data.garantias || []);
        setProductos(data.productos || []);
        setClientes(data.clientes || []);
        setPedidos(data.pedidos || []);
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
          router.replace('/dashboard');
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
    const disparar = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => cargarDatosCrm({ silencioso: true }), 200);
    };

    const canal = supabase
      .channel('sige-crm-garantias-vivo')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_cotizaciones_crm' }, disparar)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_garantias_24h' }, disparar)
      .subscribe();

    return () => {
      clearTimeout(timerInit);
      if (timer) clearTimeout(timer);
      supabase.removeChannel(canal);
    };
  }, [router, supabase, cargarDatosCrm]);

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

  function agregarPartidaCotizacion() {
    const prod = productos.find((p) => String(p.id_producto) === String(prodAgregarId));
    if (!prod) {
      notificarError('Selecciona un producto', 'Elige un dulce del catálogo antes de agregarlo.');
      return;
    }

    const cant = Math.max(1, Math.round(Number(cantAgregar || 1)));
    const precioSugerido =
      cant >= 5 && Number(prod.precio_mayoreo_5_mas || 0) > 0
        ? Number(prod.precio_mayoreo_5_mas)
        : Number(prod.precio_unitario || 0);

    setFormCot((prev) => {
      const idx = prev.partidas.findIndex((it) => it.id_producto === prod.id_producto);
      if (idx >= 0) {
        const copia = [...prev.partidas];
        copia[idx] = { ...copia[idx], cantidad: copia[idx].cantidad + cant };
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
            precio_unitario: precioSugerido,
          },
        ],
      };
    });
    setProdAgregarId('');
    setCantAgregar(5);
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
      setMostrarNuevaCot(false);
      setFormCot({
        id_cliente: '',
        nombre_cliente: '',
        telefono_whatsapp: '',
        descuento_pct: 5,
        enlace_pago_dinamico: '',
        notas: '',
        partidas: [],
      });
      await cargarDatosCrm({ silencioso: true });
    } catch (err) {
      notificarError('Error en cotización', err.message);
    } finally {
      setGuardandoCot(false);
    }
  }

  function abrirGestionCotizacion(cot) {
    setCotActiva(cot);
    setEstatusEditCot(cot.estatus || 'enviada');
    setEnlaceEditCot(cot.enlace_pago_dinamico || '');
    setNotasEditCot(cot.notas || '');
    setConvertirAPedido(!cot.pagada);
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
      setCotActiva(null);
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
      setMostrarNuevaGar(false);
      setFormGar({
        id_pedido: '',
        id_producto: '',
        motivo_dano: MOTIVOS_DANO[0],
        evidencia_foto_url: '',
        observaciones: '',
      });
      await cargarDatosCrm({ silencioso: true });
    } catch (err) {
      notificarError('Error al registrar garantía', err.message);
    } finally {
      setGuardandoGar(false);
    }
  }

  function abrirResolucionGarantia(gar) {
    setGarActiva(gar);
    const fueraDePlazo = Number(gar.horas_transcurridas || 0) > 24;
    setResolucionElegida(fueraDePlazo ? 'Rechazada_Extemporanea' : 'Saldo_a_Favor');

    // Sugerir monto de la partida afectada o del pedido asociado
    const ped = pedidos.find((p) => Number(p.id_pedido) === Number(gar.id_pedido));
    const itemAf = ped?.items?.find((it) => Number(it.id_producto) === Number(gar.id_producto));
    const sugerido = itemAf
      ? Number(itemAf.subtotal_linea || 0)
      : ped
        ? Number(ped.total || 0) + Number(ped.saldo_aplicado || 0)
        : 0;
    setMontoBonificar(sugerido > 0 ? sugerido.toFixed(2) : '');
    setObsResolucion(gar.observaciones || '');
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

      // Si se abonó Saldo a Favor, actualizamos al instante la cuenta del cliente sin F5
      if (resolucionElegida === 'Saldo_a_Favor' && data.id_cliente) {
        publicarPingCuentaCliente(data.id_cliente, 'saldo');
      }

      setGarActiva(null);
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

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* KPIs EJECUTIVOS */}
      <div className="erp-kpis erp-anim-1">
        <div className="erp-kpi">
          <div className="erp-kpi__head">
            <span className="erp-kpi__lbl">Cotizaciones activas</span>
            <span className="erp-kpi__ico" style={{ background: '#F4EFFA', color: 'var(--uva)' }}>
              <ErpIcon name="briefcase" size={18} />
            </span>
          </div>
          <strong className="erp-kpi__val">{kpis.cotActivas}</strong>
          <small className="erp-kpi__sub">En seguimiento: {dineroMX(kpis.montoActivo)}</small>
        </div>

        <div className="erp-kpi">
          <div className="erp-kpi__head">
            <span className="erp-kpi__lbl">Cotizaciones cerradas</span>
            <span className="erp-kpi__ico" style={{ background: '#E8F7EF', color: '#007A3B' }}>
              <ErpIcon name="check" size={18} />
            </span>
          </div>
          <strong className="erp-kpi__val" style={{ color: '#007A3B' }}>{kpis.cotPagadas}</strong>
          <small className="erp-kpi__sub">Ventas mayoristas confirmadas</small>
        </div>

        <div className="erp-kpi">
          <div className="erp-kpi__head">
            <span className="erp-kpi__lbl">Garantías pendientes</span>
            <span className="erp-kpi__ico" style={{ background: '#FEF3C7', color: '#B45309' }}>
              <ErpIcon name="alert" size={18} />
            </span>
          </div>
          <strong className="erp-kpi__val" style={{ color: kpis.garPendientes > 0 ? '#B45309' : 'var(--texto)' }}>
            {kpis.garPendientes}
          </strong>
          <small className="erp-kpi__sub">Validación estricta 24h naturales</small>
        </div>

        <div className="erp-kpi">
          <div className="erp-kpi__head">
            <span className="erp-kpi__lbl">Bonificado en Saldo a Favor</span>
            <span className="erp-kpi__ico" style={{ background: '#FDEEF8', color: 'var(--marca)' }}>
              <ErpIcon name="star" size={18} />
            </span>
          </div>
          <strong className="erp-kpi__val" style={{ color: 'var(--uva)' }}>{dineroMX(kpis.totalBonificado)}</strong>
          <small className="erp-kpi__sub">Política cero efectivo (auditable)</small>
        </div>
      </div>

      {/* BARRA DE PESTAÑAS Y BOTÓN PRINCIPAL */}
      <div
        className="erp-card erp-anim-2"
        style={{
          margin: 0,
          padding: '14px 18px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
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

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => cargarDatosCrm()}
            className="erp-btn erp-btn--secundario"
            style={{ fontSize: 12.5 }}
          >
            <ErpIcon name="refresh" size={14} />
            <span>Actualizar</span>
          </button>

          {tab === 'cotizaciones' ? (
            <button
              type="button"
              onClick={() => setMostrarNuevaCot(true)}
              className="erp-btn erp-btn--primario"
            >
              <ErpIcon name="plus" size={15} />
              <span>Nueva Cotización CRM</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setMostrarNuevaGar(true)}
              className="erp-btn erp-btn--primario"
            >
              <ErpIcon name="plus" size={15} />
              <span>Registrar Garantía 24h</span>
            </button>
          )}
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
          }}
        >
          {errorGeneral}
        </div>
      )}

      {/* ══════════ PESTAÑA 1: COTIZACIONES MAYORISTAS CRM ══════════ */}
      {tab === 'cotizaciones' && (
        <div className="erp-card erp-anim-3" style={{ margin: 0 }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(220px, 1.5fr) minmax(200px, 1fr)',
              gap: 12,
              marginBottom: 16,
            }}
          >
            <div>
              <label className="erp-label">Buscar cotización</label>
              <input
                className="erp-input"
                placeholder="Folio CRM, cliente o WhatsApp..."
                value={busquedaCot}
                onChange={(e) => setBusquedaCot(e.target.value)}
              />
            </div>
            <div>
              <label className="erp-label">Estatus</label>
              <ErpSelect
                value={filtroEstatusCot}
                onChange={setFiltroEstatusCot}
                options={[
                  { value: 'todos', label: 'Todos los estatus', badge: cotizaciones.length },
                  { value: 'enviada', label: 'Enviadas por WhatsApp', badge: cotizaciones.filter((c) => c.estatus === 'enviada').length },
                  { value: 'pagada', label: 'Pagadas', badge: cotizaciones.filter((c) => c.estatus === 'pagada').length },
                  { value: 'borrador', label: 'Borradores', badge: cotizaciones.filter((c) => c.estatus === 'borrador').length },
                  { value: 'vencida', label: 'Vencidas', badge: cotizaciones.filter((c) => c.estatus === 'vencida').length },
                  { value: 'cancelada', label: 'Canceladas', badge: cotizaciones.filter((c) => c.estatus === 'cancelada').length },
                ]}
              />
            </div>
          </div>

          {cargando ? (
            <div style={{ padding: 36, textAlign: 'center', color: 'var(--texto-2)' }}>
              Cargando cotizaciones mayoristas...
            </div>
          ) : cotizacionesFiltradas.length === 0 ? (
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
                Aún no hay cotizaciones registradas
              </strong>
              <span style={{ fontSize: 13 }}>
                Crea una cotización formal para pedidos especiales o dulces de solo visualización y envíala por WhatsApp.
              </span>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Folio CRM</th>
                    <th>Cliente / WhatsApp</th>
                    <th>Partidas</th>
                    <th>Total cotizado</th>
                    <th>Estatus</th>
                    <th style={{ textAlign: 'right' }}>Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {cotizacionesFiltradas.map((cot) => {
                    const meta = ESTATUS_COT_META[cot.estatus] || ESTATUS_COT_META.enviada;
                    const partidas = Array.isArray(cot.detalle_productos_json) ? cot.detalle_productos_json : [];
                    return (
                      <tr key={cot.id_cotizacion}>
                        <td>
                          <strong style={{ color: 'var(--uva)' }}>{cot.folio_crm}</strong>
                          <div style={{ fontSize: 11.5, color: 'var(--tenue)' }}>{fechaCorta(cot.fecha_creacion)}</div>
                          {cot.vigencia_hasta && (
                            <div style={{ fontSize: 11, color: 'var(--texto-2)' }}>Vigencia: {cot.vigencia_hasta}</div>
                          )}
                        </td>
                        <td>
                          <div style={{ fontWeight: 700, color: 'var(--texto)' }}>{cot.nombre_cliente}</div>
                          <div style={{ fontSize: 12, color: 'var(--texto-2)' }}>{cot.telefono_whatsapp}</div>
                        </td>
                        <td>
                          <div style={{ fontWeight: 700 }}>{partidas.length} producto(s)</div>
                          <div style={{ fontSize: 11.5, color: 'var(--tenue)', maxWidth: 230, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {partidas.map((p) => `${p.cantidad}× ${p.nombre_dulce}`).join(', ') || '—'}
                          </div>
                        </td>
                        <td>
                          <strong style={{ fontSize: 14, color: 'var(--texto)' }}>{dineroMX(cot.total_cotizado)}</strong>
                          {Number(cot.descuento_mayorista || 0) > 0 && (
                            <div style={{ fontSize: 11.5, color: '#007A3B', fontWeight: 700 }}>
                              Desc: -{dineroMX(cot.descuento_mayorista)}
                            </div>
                          )}
                        </td>
                        <td>
                          <span className="erp-badge" style={{ background: meta.bg, color: meta.color }}>
                            {meta.label}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            <a
                              href={construirEnlaceWhatsAppCotizacion(cot)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="erp-btn erp-btn--secundario"
                              style={{ padding: '6px 10px', fontSize: 12, textDecoration: 'none', color: '#047857', borderColor: '#A7F3D0' }}
                            >
                              Enviar WA
                            </a>
                            <button
                              type="button"
                              onClick={() => abrirGestionCotizacion(cot)}
                              className="erp-btn erp-btn--uva"
                              style={{ padding: '6px 10px', fontSize: 12 }}
                            >
                              Gestionar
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
      )}

      {/* ══════════ PESTAÑA 2: GARANTÍAS 24 HORAS (POLÍTICA CERO EFECTIVO) ══════════ */}
      {tab === 'garantias' && (
        <div className="erp-card erp-anim-3" style={{ margin: 0 }}>
          <div
            style={{
              padding: '11px 14px',
              borderRadius: 10,
              background: '#FFFBEB',
              border: '1px solid #FDE68A',
              color: '#92400E',
              fontSize: 12.5,
              marginBottom: 16,
            }}
          >
            <b>Política de Garantías 24h y Cero Efectivo:</b> Todo reclamo por daño debe reportarse dentro de las
            primeras <b>24 horas naturales</b> posteriores a la entrega con evidencia fotográfica. Jamás se realizan
            devoluciones en efectivo: solo <b>Reposición Idéntica</b> o abono auditable a <b>Saldo a Favor</b>.
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(220px, 1.5fr) minmax(200px, 1fr)',
              gap: 12,
              marginBottom: 16,
            }}
          >
            <div>
              <label className="erp-label">Buscar garantía</label>
              <input
                className="erp-input"
                placeholder="Folio garantía, folio pedido, cliente o motivo..."
                value={busquedaGar}
                onChange={(e) => setBusquedaGar(e.target.value)}
              />
            </div>
            <div>
              <label className="erp-label">Resolución</label>
              <ErpSelect
                value={filtroResGar}
                onChange={setFiltroResGar}
                options={[
                  { value: 'todos', label: 'Todas las garantías', badge: garantias.length },
                  { value: 'Pendiente', label: 'Pendientes de dictamen', badge: kpis.garPendientes },
                  { value: 'Saldo_a_Favor', label: 'Abonadas a Saldo a Favor', badge: garantias.filter((g) => g.resolucion === 'Saldo_a_Favor').length },
                  { value: 'Reposicion_Identica', label: 'Reposición Idéntica', badge: garantias.filter((g) => g.resolucion === 'Reposicion_Identica').length },
                  { value: 'Rechazada_Extemporanea', label: 'Rechazadas (> 24h)', badge: garantias.filter((g) => g.resolucion === 'Rechazada_Extemporanea').length },
                ]}
              />
            </div>
          </div>

          {cargando ? (
            <div style={{ padding: 36, textAlign: 'center', color: 'var(--texto-2)' }}>
              Cargando reportes de garantía...
            </div>
          ) : garantiasFiltradas.length === 0 ? (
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
                Sin reportes de garantía en esta vista
              </strong>
              <span style={{ fontSize: 13 }}>
                Cuando un cliente reporte un daño por WhatsApp, regístralo aquí con su evidencia fotográfica para validar las 24h.
              </span>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Folio / Pedido</th>
                    <th>Cliente y Motivo</th>
                    <th>Evidencia</th>
                    <th>Plazo 24h</th>
                    <th>Resolución</th>
                    <th style={{ textAlign: 'right' }}>Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {garantiasFiltradas.map((g) => {
                    const resKey = g.resolucion || 'Pendiente';
                    const meta = RESOLUCION_GAR_META[resKey] || RESOLUCION_GAR_META.Pendiente;
                    const horas = Number(g.horas_transcurridas || 0);
                    const excede24 = horas > 24;
                    return (
                      <tr key={g.id_garantia}>
                        <td>
                          <strong style={{ color: 'var(--uva)' }}>
                            {g.folio_garantia || `GAR-${g.id_garantia}`}
                          </strong>
                          <div style={{ fontSize: 12, color: 'var(--texto-2)', fontWeight: 700 }}>
                            Pedido: {g.folio_pedido || `#${g.id_pedido}`}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--tenue)' }}>{fechaCorta(g.fecha_solicitud)}</div>
                        </td>
                        <td>
                          <div style={{ fontWeight: 700 }}>{g.cliente_nombre || 'Cliente Web'}</div>
                          <div style={{ fontSize: 12, color: 'var(--texto-2)' }}>{g.motivo_dano || 'Reporte de daño'}</div>
                        </td>
                        <td>
                          {g.evidencia_foto_url ? (
                            <a href={g.evidencia_foto_url} target="_blank" rel="noopener noreferrer">
                              <img
                                src={g.evidencia_foto_url}
                                alt="Evidencia"
                                style={{
                                  width: 44,
                                  height: 44,
                                  borderRadius: 8,
                                  objectFit: 'cover',
                                  border: '1px solid var(--linea)',
                                }}
                              />
                            </a>
                          ) : (
                            <span style={{ fontSize: 11.5, color: 'var(--tenue)' }}>Sin foto</span>
                          )}
                        </td>
                        <td>
                          <span
                            className="erp-badge"
                            style={{
                              background: excede24 ? '#FEE2E2' : '#E8F7EF',
                              color: excede24 ? '#B91C1C' : '#007A3B',
                            }}
                          >
                            {horas.toFixed(1)} h · {excede24 ? 'Fuera de 24h' : 'En plazo'}
                          </span>
                        </td>
                        <td>
                          <span className="erp-badge" style={{ background: meta.bg, color: meta.color }}>
                            {meta.label}
                          </span>
                          {Number(g.monto_bonificado || 0) > 0 && (
                            <div style={{ fontSize: 11.5, fontWeight: 800, color: '#007A3B', marginTop: 3 }}>
                              +{dineroMX(g.monto_bonificado)} Saldo a Favor
                            </div>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {resKey === 'Pendiente' ? (
                            <button
                              type="button"
                              onClick={() => abrirResolucionGarantia(g)}
                              className="erp-btn erp-btn--primario"
                              style={{ padding: '6px 11px', fontSize: 12 }}
                            >
                              Dictaminar
                            </button>
                          ) : (
                            <span style={{ fontSize: 11.5, color: 'var(--tenue)' }}>
                              {g.resuelto_por || 'Cerrada'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ══════════ DRAWER: NUEVA COTIZACIÓN MAYORISTA (PORTAL) ══════════ */}
      {mostrarNuevaCot &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) setMostrarNuevaCot(false);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(24,10,34,0.52)',
              backdropFilter: 'blur(4px)',
              zIndex: 130,
              display: 'flex',
              justifyContent: 'flex-end',
            }}
          >
            <form
              onSubmit={guardarNuevaCotizacion}
              style={{
                width: 'min(580px, 100%)',
                height: '100%',
                background: '#fff',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '-10px 0 36px rgba(24,10,34,.22)',
              }}
            >
              <div style={{ padding: '18px 22px', borderBottom: '1px solid var(--linea)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--marca)', textTransform: 'uppercase' }}>
                    Formato FO_03 · Ventas Asistidas
                  </span>
                  <h3 style={{ margin: '2px 0 0', fontSize: 18, fontWeight: 900, color: 'var(--uva)' }}>
                    Nueva Cotización Mayorista CRM
                  </h3>
                </div>
                <button type="button" className="cerrar" onClick={() => setMostrarNuevaCot(false)}>✕</button>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: '18px 22px', display: 'grid', gap: 14, alignContent: 'start' }}>
                <div>
                  <label className="erp-label">Vincular cliente registrado (opcional)</label>
                  <ErpSelect
                    value={formCot.id_cliente}
                    onChange={seleccionarClienteCotizacion}
                    searchable
                    searchPlaceholder="Buscar cliente web..."
                    options={[
                      { value: '', label: 'Cliente nuevo / captura manual' },
                      ...clientes.map((c) => ({
                        value: c.id_cliente,
                        label: `${c.nombre_completo}${c.nombre_negocio ? ` (${c.nombre_negocio})` : ''}`,
                        badge: c.tipo_cliente === 'mayorista' ? 'Mayoreo' : undefined,
                      })),
                    ]}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 10 }}>
                  <div>
                    <label className="erp-label">Nombre cliente / negocio *</label>
                    <input
                      className="erp-input"
                      required
                      placeholder="Ej. Fiesta Eventos Puebla"
                      value={formCot.nombre_cliente}
                      onChange={(e) => setFormCot({ ...formCot, nombre_cliente: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="erp-label">WhatsApp (10 dígitos) *</label>
                    <input
                      className="erp-input"
                      required
                      placeholder="2221234567"
                      value={formCot.telefono_whatsapp}
                      onChange={(e) => setFormCot({ ...formCot, telefono_whatsapp: e.target.value.replace(/\D/g, '').slice(0, 12) })}
                    />
                  </div>
                </div>

                {/* Selector de productos */}
                <div style={{ padding: 14, borderRadius: 12, background: '#FAF8FC', border: '1px solid var(--linea)', display: 'grid', gap: 10 }}>
                  <strong style={{ fontSize: 13, color: 'var(--uva)' }}>Agregar dulces a la cotización</strong>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 86px auto', gap: 8, alignItems: 'end' }}>
                    <div>
                      <label className="erp-label">Producto (catálogo completo)</label>
                      <ErpSelect
                        value={prodAgregarId}
                        onChange={setProdAgregarId}
                        searchable
                        searchPlaceholder="Buscar por nombre o SKU..."
                        options={[
                          { value: '', label: 'Selecciona un producto...' },
                          ...productos.map((p) => ({
                            value: String(p.id_producto),
                            label: `${p.nombre_dulce} (${p.presentacion}) — ${dineroMX(p.precio_unitario)}`,
                            badge: p.es_transaccional === false ? 'Solo Cotizar' : `Stock ${p.stock_web}`,
                          })),
                        ]}
                      />
                    </div>
                    <div>
                      <label className="erp-label">Cant.</label>
                      <input
                        type="number"
                        min={1}
                        className="erp-input"
                        value={cantAgregar}
                        onChange={(e) => setCantAgregar(e.target.value)}
                      />
                    </div>
                    <button type="button" onClick={agregarPartidaCotizacion} className="erp-btn erp-btn--uva">
                      <ErpIcon name="plus" size={14} />
                      <span>Agregar</span>
                    </button>
                  </div>

                  {formCot.partidas.length > 0 && (
                    <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
                      {formCot.partidas.map((it, idx) => (
                        <div
                          key={`${it.id_producto}-${idx}`}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            padding: '8px 10px',
                            borderRadius: 8,
                            background: '#fff',
                            border: '1px solid #ECE7F2',
                            fontSize: 12.5,
                          }}
                        >
                          <div style={{ flex: 1 }}>
                            <b>{it.cantidad} × {it.nombre_dulce}</b>
                            <div style={{ fontSize: 11, color: 'var(--tenue)' }}>
                              {it.presentacion} · {dineroMX(it.precio_unitario)} c/u
                            </div>
                          </div>
                          <b>{dineroMX(it.cantidad * it.precio_unitario)}</b>
                          <button
                            type="button"
                            onClick={() =>
                              setFormCot((prev) => ({
                                ...prev,
                                partidas: prev.partidas.filter((_, i) => i !== idx),
                              }))
                            }
                            style={{ border: 'none', background: 'none', color: '#B91C1C', cursor: 'pointer', fontWeight: 800 }}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.5fr', gap: 10 }}>
                  <div>
                    <label className="erp-label">Descuento mayorista (%)</label>
                    <input
                      type="number"
                      min={0}
                      max={80}
                      step="0.5"
                      className="erp-input"
                      value={formCot.descuento_pct}
                      onChange={(e) => setFormCot({ ...formCot, descuento_pct: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Enlace de pago (opcional)</label>
                    <input
                      className="erp-input"
                      placeholder="https://mpago.la/... o link Stripe"
                      value={formCot.enlace_pago_dinamico}
                      onChange={(e) => setFormCot({ ...formCot, enlace_pago_dinamico: e.target.value })}
                    />
                  </div>
                </div>

                <div>
                  <label className="erp-label">Notas comerciales (opcional)</label>
                  <textarea
                    rows={2}
                    className="erp-input"
                    style={{ resize: 'vertical', fontFamily: 'inherit' }}
                    placeholder="Condiciones de entrega, fecha de evento, surtido especial..."
                    value={formCot.notas}
                    onChange={(e) => setFormCot({ ...formCot, notas: e.target.value })}
                  />
                </div>

                {/* Totales en vivo */}
                <div style={{ padding: 14, borderRadius: 12, background: '#F4EFFA', border: '1px solid #DFD2EC', display: 'grid', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                    <span>Subtotal:</span>
                    <b>{dineroMX(subtotalNuevaCot)}</b>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#007A3B' }}>
                    <span>Descuento mayorista ({formCot.descuento_pct || 0}%):</span>
                    <b>-{dineroMX(descuentoNuevaCot)}</b>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 16, fontWeight: 900, color: 'var(--uva)', paddingTop: 6, borderTop: '1px solid #DFD2EC' }}>
                    <span>Total cotizado:</span>
                    <span>{dineroMX(totalNuevaCot)}</span>
                  </div>
                </div>
              </div>

              <div style={{ padding: '14px 22px', borderTop: '1px solid var(--linea)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button type="button" onClick={() => setMostrarNuevaCot(false)} className="erp-btn erp-btn--secundario">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={guardandoCot || formCot.partidas.length === 0}
                  className="erp-btn erp-btn--primario"
                >
                  <ErpIcon name="check" size={15} />
                  <span>{guardandoCot ? 'Guardando...' : 'Generar Cotización'}</span>
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}

      {/* ══════════ DRAWER: GESTIONAR COTIZACIÓN EXISTENTE ══════════ */}
      {cotActiva &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) setCotActiva(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(24,10,34,0.52)',
              backdropFilter: 'blur(4px)',
              zIndex: 130,
              display: 'flex',
              justifyContent: 'flex-end',
            }}
          >
            <form
              onSubmit={actualizarCotizacionExistente}
              style={{
                width: 'min(480px, 100%)',
                height: '100%',
                background: '#fff',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '-10px 0 36px rgba(24,10,34,.22)',
              }}
            >
              <div style={{ padding: '18px 22px', borderBottom: '1px solid var(--linea)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--marca)', textTransform: 'uppercase' }}>
                    Seguimiento Cotización
                  </span>
                  <h3 style={{ margin: '2px 0 0', fontSize: 18, fontWeight: 900, color: 'var(--uva)' }}>
                    {cotActiva.folio_crm}
                  </h3>
                </div>
                <button type="button" className="cerrar" onClick={() => setCotActiva(null)}>✕</button>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: '18px 22px', display: 'grid', gap: 14, alignContent: 'start' }}>
                <div style={{ padding: 12, borderRadius: 10, background: '#FAF8FC', border: '1px solid var(--linea)', fontSize: 13 }}>
                  <b>{cotActiva.nombre_cliente}</b> · WhatsApp: {cotActiva.telefono_whatsapp}
                  <div style={{ marginTop: 4, fontSize: 15, fontWeight: 900, color: 'var(--uva)' }}>
                    Total: {dineroMX(cotActiva.total_cotizado)}
                  </div>
                </div>

                <div>
                  <label className="erp-label">Estatus de la cotización</label>
                  <ErpSelect
                    value={estatusEditCot}
                    onChange={setEstatusEditCot}
                    options={[
                      { value: 'borrador', label: 'Borrador' },
                      { value: 'enviada', label: 'Enviada por WhatsApp' },
                      { value: 'pagada', label: 'Pagada (Confirmada)' },
                      { value: 'vencida', label: 'Vencida' },
                      { value: 'cancelada', label: 'Cancelada' },
                    ]}
                  />
                </div>

                {estatusEditCot === 'pagada' && !cotActiva.pagada && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 10, borderRadius: 10, background: '#E8F7EF', fontSize: 12.5, fontWeight: 700, color: '#065F46', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={convertirAPedido}
                      onChange={(e) => setConvertirAPedido(e.target.checked)}
                    />
                    <span>Crear pedido formal en Almacén / Entrega QR al confirmar pago</span>
                  </label>
                )}

                <div>
                  <label className="erp-label">Enlace de pago seguro</label>
                  <input
                    className="erp-input"
                    placeholder="https://mpago.la/... o link Stripe"
                    value={enlaceEditCot}
                    onChange={(e) => setEnlaceEditCot(e.target.value)}
                  />
                </div>

                <div>
                  <label className="erp-label">Notas</label>
                  <textarea
                    rows={3}
                    className="erp-input"
                    style={{ resize: 'vertical', fontFamily: 'inherit' }}
                    value={notasEditCot}
                    onChange={(e) => setNotasEditCot(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ padding: '14px 22px', borderTop: '1px solid var(--linea)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button type="button" onClick={() => setCotActiva(null)} className="erp-btn erp-btn--secundario">
                  Cancelar
                </button>
                <button type="submit" disabled={procesandoCot} className="erp-btn erp-btn--primario">
                  <ErpIcon name="check" size={15} />
                  <span>{procesandoCot ? 'Guardando...' : 'Guardar Cambios'}</span>
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}

      {/* ══════════ DRAWER: NUEVA GARANTÍA 24 HORAS (PORTAL) ══════════ */}
      {mostrarNuevaGar &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) setMostrarNuevaGar(false);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(24,10,34,0.52)',
              backdropFilter: 'blur(4px)',
              zIndex: 130,
              display: 'flex',
              justifyContent: 'flex-end',
            }}
          >
            <form
              onSubmit={guardarNuevaGarantia}
              style={{
                width: 'min(520px, 100%)',
                height: '100%',
                background: '#fff',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '-10px 0 36px rgba(24,10,34,.22)',
              }}
            >
              <div style={{ padding: '18px 22px', borderBottom: '1px solid var(--linea)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--marca)', textTransform: 'uppercase' }}>
                    Formato FO_04 · Candado 24 horas
                  </span>
                  <h3 style={{ margin: '2px 0 0', fontSize: 18, fontWeight: 900, color: 'var(--uva)' }}>
                    Registrar Reporte de Garantía
                  </h3>
                </div>
                <button type="button" className="cerrar" onClick={() => setMostrarNuevaGar(false)}>✕</button>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: '18px 22px', display: 'grid', gap: 14, alignContent: 'start' }}>
                <div>
                  <label className="erp-label">Pedido reportado *</label>
                  <ErpSelect
                    value={formGar.id_pedido}
                    onChange={(val) => setFormGar({ ...formGar, id_pedido: val, id_producto: '' })}
                    searchable
                    searchPlaceholder="Buscar por folio o cliente..."
                    options={[
                      { value: '', label: 'Selecciona un pedido...' },
                      ...pedidos.map((p) => ({
                        value: String(p.id_pedido),
                        label: `${p.folio} · ${p.cliente_nombre} (${dineroMX(Number(p.total || 0) + Number(p.saldo_aplicado || 0))})`,
                        badge: p.dentro_de_24h ? `${p.horas_desde_entrega}h OK` : `${p.horas_desde_entrega}h >24h`,
                      })),
                    ]}
                  />
                </div>

                {pedidoGarSeleccionado && (
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: pedidoGarSeleccionado.dentro_de_24h ? '#E8F7EF' : '#FEF2F2',
                      border: `1px solid ${pedidoGarSeleccionado.dentro_de_24h ? '#A7E3C2' : '#FECACA'}`,
                      color: pedidoGarSeleccionado.dentro_de_24h ? '#065F46' : '#991B1B',
                      fontSize: 12.5,
                    }}
                  >
                    <b>
                      {pedidoGarSeleccionado.dentro_de_24h
                        ? `Dentro del plazo de 24 horas (${pedidoGarSeleccionado.horas_desde_entrega} h transcurridas)`
                        : `Alerta: excede las 24 horas naturales (${pedidoGarSeleccionado.horas_desde_entrega} h transcurridas)`}
                    </b>
                    <div style={{ marginTop: 3 }}>
                      Referencia: {pedidoGarSeleccionado.fecha_entrega ? `Entregado el ${fechaCorta(pedidoGarSeleccionado.fecha_entrega)}` : `Pedido del ${fechaCorta(pedidoGarSeleccionado.fecha_pedido)} (aún sin entrega marcada)`}
                    </div>
                  </div>
                )}

                {pedidoGarSeleccionado?.items?.length > 0 && (
                  <div>
                    <label className="erp-label">Producto afectado (opcional)</label>
                    <ErpSelect
                      value={formGar.id_producto}
                      onChange={(val) => setFormGar({ ...formGar, id_producto: val })}
                      options={[
                        { value: '', label: 'Todo el pedido / varios productos' },
                        ...pedidoGarSeleccionado.items.map((it) => ({
                          value: String(it.id_producto || ''),
                          label: `${it.cantidad} × ${it.nombre_producto} (${dineroMX(it.subtotal_linea)})`,
                        })),
                      ]}
                    />
                  </div>
                )}

                <div>
                  <label className="erp-label">Motivo de la incidencia *</label>
                  <ErpSelect
                    value={formGar.motivo_dano}
                    onChange={(val) => setFormGar({ ...formGar, motivo_dano: val })}
                    options={MOTIVOS_DANO.map((m) => ({ value: m, label: m }))}
                  />
                </div>

                <div>
                  <label className="erp-label">Evidencia fotográfica del cliente (recomendada)</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <label className="erp-btn erp-btn--secundario" style={{ cursor: 'pointer', fontSize: 12.5 }}>
                      <ErpIcon name="folder" size={14} />
                      <span>{subiendoEvidencia ? 'Subiendo (.webp)...' : 'Adjuntar foto de daño'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        hidden
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) subirFotoEvidenciaGarantia(f);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {formGar.evidencia_foto_url && (
                      <img
                        src={formGar.evidencia_foto_url}
                        alt="Evidencia cargada"
                        style={{ width: 52, height: 52, borderRadius: 8, objectFit: 'cover', border: '1px solid var(--linea)' }}
                      />
                    )}
                  </div>
                </div>

                <div>
                  <label className="erp-label">Observaciones del reporte</label>
                  <textarea
                    rows={3}
                    className="erp-input"
                    style={{ resize: 'vertical', fontFamily: 'inherit' }}
                    placeholder="Detalle reportado por WhatsApp, estado del empaque, lote..."
                    value={formGar.observaciones}
                    onChange={(e) => setFormGar({ ...formGar, observaciones: e.target.value })}
                  />
                </div>
              </div>

              <div style={{ padding: '14px 22px', borderTop: '1px solid var(--linea)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button type="button" onClick={() => setMostrarNuevaGar(false)} className="erp-btn erp-btn--secundario">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={guardandoGar || !formGar.id_pedido || subiendoEvidencia}
                  className="erp-btn erp-btn--primario"
                >
                  <ErpIcon name="check" size={15} />
                  <span>{guardandoGar ? 'Registrando...' : 'Guardar Reporte'}</span>
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}

      {/* ══════════ DRAWER: DICTAMINAR / RESOLVER GARANTÍA 24H ══════════ */}
      {garActiva &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) setGarActiva(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(24,10,34,0.52)',
              backdropFilter: 'blur(4px)',
              zIndex: 130,
              display: 'flex',
              justifyContent: 'flex-end',
            }}
          >
            <form
              onSubmit={confirmarResolucionGarantia}
              style={{
                width: 'min(500px, 100%)',
                height: '100%',
                background: '#fff',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '-10px 0 36px rgba(24,10,34,.22)',
              }}
            >
              <div style={{ padding: '18px 22px', borderBottom: '1px solid var(--linea)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--marca)', textTransform: 'uppercase' }}>
                    Dictamen · Política Cero Efectivo
                  </span>
                  <h3 style={{ margin: '2px 0 0', fontSize: 18, fontWeight: 900, color: 'var(--uva)' }}>
                    {garActiva.folio_garantia || `GAR-${garActiva.id_garantia}`}
                  </h3>
                </div>
                <button type="button" className="cerrar" onClick={() => setGarActiva(null)}>✕</button>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: '18px 22px', display: 'grid', gap: 14, alignContent: 'start' }}>
                <div style={{ padding: 12, borderRadius: 10, background: '#FAF8FC', border: '1px solid var(--linea)', fontSize: 13 }}>
                  <b>{garActiva.cliente_nombre}</b> · Pedido: <b>{garActiva.folio_pedido}</b>
                  <div style={{ marginTop: 4, color: 'var(--texto-2)' }}>{garActiva.motivo_dano}</div>
                </div>

                {Number(garActiva.horas_transcurridas || 0) > 24 && (
                  <div style={{ padding: 12, borderRadius: 10, background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: 12.5 }}>
                    <b>Sugerencia del sistema:</b> Han pasado <b>{Number(garActiva.horas_transcurridas).toFixed(1)} horas</b> desde la entrega (supera las 24h). Se sugiere rechazar por extemporaneidad.
                  </div>
                )}

                {garActiva.evidencia_foto_url && (
                  <div style={{ textAlign: 'center', padding: 10, borderRadius: 10, background: '#F8F5FB', border: '1px solid var(--linea)' }}>
                    <img
                      src={garActiva.evidencia_foto_url}
                      alt="Evidencia del daño"
                      style={{ maxHeight: 190, maxWidth: '100%', objectFit: 'contain', borderRadius: 8 }}
                    />
                  </div>
                )}

                <div>
                  <label className="erp-label">Resolución oficial *</label>
                  <ErpSelect
                    value={resolucionElegida}
                    onChange={setResolucionElegida}
                    options={[
                      { value: 'Saldo_a_Favor', label: 'Abonar a Saldo a Favor (en vivo en tienda)' },
                      { value: 'Reposicion_Identica', label: 'Reposición Idéntica (sin costo)' },
                      { value: 'Rechazada_Extemporanea', label: 'Rechazar por exceder 24 horas' },
                    ]}
                  />
                </div>

                {resolucionElegida === 'Saldo_a_Favor' && (
                  <div>
                    <label className="erp-label">Monto a abonar al monedero del cliente (MXN) *</label>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      className="erp-input"
                      placeholder="Ej. 127.60"
                      value={montoBonificar}
                      onChange={(e) => setMontoBonificar(e.target.value)}
                    />
                    <small style={{ display: 'block', marginTop: 4, fontSize: 11.5, color: '#007A3B', fontWeight: 700 }}>
                      Se abonará automáticamente a la cuenta del cliente y se verá al instante en la tienda sin F5.
                    </small>
                  </div>
                )}

                <div>
                  <label className="erp-label">Notas del dictamen</label>
                  <textarea
                    rows={3}
                    className="erp-input"
                    style={{ resize: 'vertical', fontFamily: 'inherit' }}
                    placeholder="Justificación de reposición, abono o rechazo..."
                    value={obsResolucion}
                    onChange={(e) => setObsResolucion(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ padding: '14px 22px', borderTop: '1px solid var(--linea)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button type="button" onClick={() => setGarActiva(null)} className="erp-btn erp-btn--secundario">
                  Cancelar
                </button>
                <button type="submit" disabled={procesandoGar} className="erp-btn erp-btn--primario">
                  <ErpIcon name="check" size={15} />
                  <span>{procesandoGar ? 'Aplicando...' : 'Confirmar Dictamen'}</span>
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}
    </div>
  );
}
