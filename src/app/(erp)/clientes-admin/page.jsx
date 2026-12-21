'use client';

/**
 * @module src/app/(erp)/clientes-admin/page.jsx
 * @description Módulo de Cartera de Clientes de la Tienda en Línea en SIGE Candy.
 * Centraliza el expediente comercial, el cumplimiento de registro verificado, el programa
 * de lealtad **Candy Plus**, los movimientos de **Saldo a Favor** bajo política cero efectivo
 * y los datos de facturación electrónica **CFDI 4.0**.
 *
 * Separación de cuentas y RBAC (`RN_S01`):
 * - Administra exclusivamente compradores registrados en `tbl_clientes` (completamente
 *   separados del personal interno de `tbl_perfiles_usuarios`).
 * - Accesible para los roles `admin` y `asesor_crm` (redirige a `/dashboard` a otros roles).
 *   La configuración de parámetros globales de Candy Plus (`tbl_config_clientes`) está
 *   habilitada únicamente para `admin`.
 *
 * Reglas de negocio implementadas:
 * - Cumplimiento de cuenta verificada (`RN_03_02` / `RN_S02`): validación de nombre,
 *   teléfono y correo confirmado, con opción de reenvío de verificación.
 * - Política cero efectivo (`RN_03_03` / `RN_06_02`): abonos y cargos auditables de
 *   saldo a favor (`tbl_movimientos_saldo`) por garantías 24h, notas de crédito o paquetes
 *   Click & Collect no reclamados tras 10 días.
 * - Programa Candy Plus (`tbl_config_clientes`): metas configurables de pedidos y monto
 *   acumulado (base: 10 pedidos y $5,000 MXN), envío gratis y descuento preferencial.
 * - Datos fiscales CFDI 4.0: RFC, razón social, régimen fiscal SAT, uso CFDI y CP fiscal.
 *
 * API Route consumida:
 * - `/api/admin/clientes` (`GET` y `PATCH` con acciones `editar_expediente`, `ajustar_saldo`,
 *   `cambiar_estatus`, `reenviar_verificacion` y `guardar_config_plus`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { notificarExito, notificarError } from '@/lib/erp/notificaciones';
import {
  CANAL_SYNC_CUENTA_CLIENTE,
  publicarPingCuentaCliente,
} from '@/lib/ecommerce/notificacionesTienda';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpAlerta from '@/components/erp/ErpAlerta';

/* ─────────── CATÁLOGOS SAT (CFDI 4.0), MOTIVOS DE SALDO Y CONSTANTES ─────────── */

/** Catálogo de regímenes fiscales del SAT admitidos en expedientes CFDI 4.0. */
const REGIMENES_SAT = [
  { value: '', label: 'Sin régimen registrado' },
  { value: '601', label: '601 — General de Ley Personas Morales' },
  { value: '605', label: '605 — Sueldos y Salarios' },
  { value: '606', label: '606 — Arrendamiento' },
  { value: '612', label: '612 — Personas Físicas con Actividades Empresariales' },
  { value: '616', label: '616 — Sin obligaciones fiscales' },
  { value: '621', label: '621 — Incorporación Fiscal' },
  { value: '625', label: '625 — Plataformas Tecnológicas' },
  { value: '626', label: '626 — Régimen Simplificado de Confianza (RESICO)' },
];

const USOS_CFDI = [
  { value: 'G01', label: 'G01 — Adquisición de mercancías' },
  { value: 'G03', label: 'G03 — Gastos en general' },
  { value: 'S01', label: 'S01 — Sin efectos fiscales' },
  { value: 'CP01', label: 'CP01 — Pagos' },
];

const MOTIVOS_SALDO = [
  {
    value: 'Garantía 24h por producto dañado',
    label: 'Garantía 24h por producto dañado',
  },
  {
    value: 'Nota de crédito por producto agotado',
    label: 'Nota de crédito por producto agotado',
  },
  {
    value: 'Paquete Click & Collect no reclamado (10 días)',
    label: 'Paquete Click & Collect no reclamado (10 días)',
  },
  {
    value: 'Bonificación comercial Candy Plus',
    label: 'Bonificación o incentivo comercial Candy Plus',
  },
  {
    value: 'Ajuste o cargo administrativo autorizado',
    label: 'Ajuste o cargo administrativo autorizado',
  },
];

const SUCURSALES_FALLBACK = [
  'Sucursal 2 Norte',
  'Corporativo 11 Sur',
  'Central de Abasto',
  'Centro Histórico',
];

const FORM_EXPEDIENTE_INICIAL = {
  id_cliente: null,
  nombre_completo: '',
  correo: '',
  telefono: '',
  tipo_cliente: 'menudeo',
  nombre_negocio: '',
  acepta_promos_wa: false,
  es_miembro_plus: false,
  plus_manual: false,
  sucursal_preferida: '',
  direccion_calle: '',
  direccion_colonia: '',
  direccion_cp: '',
  direccion_referencias: '',
  rfc: '',
  razon_social: '',
  regimen_fiscal: '',
  uso_cfdi: 'G03',
  cp_fiscal: '',
  correo_facturacion: '',
  notas_erp: '',
};

/* ─────────── HELPERS DE FORMATO ─────────── */

/**
 * Formatea un importe numérico como moneda mexicana (`MXN`) con dos decimales.
 *
 * @param {number|string} valor Monto a formatear.
 * @returns {string} Cadena formateada (ej. `$1,250.00`).
 */
function formatoMoneda(valor) {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
  }).format(Number(valor || 0));
}

/**
 * Formatea una marca de tiempo ISO en español de México, opcionalmente incluyendo hora.
 *
 * @param {string|null|undefined} iso Fecha en formato ISO 8601.
 * @param {boolean} [incluirHora=false] Indica si se incluyen horas y minutos.
 * @returns {string} Fecha formateada o `'—'` cuando es nula o inválida.
 */
function formatearFecha(iso, incluirHora = false) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('es-MX', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      ...(incluirHora ? { hour: '2-digit', minute: '2-digit' } : {}),
    });
  } catch {
    return '—';
  }
}

/**
 * Formatea un número telefónico nacional de 10 dígitos en bloques `XXX XXX XXXX`.
 *
 * @param {string|null|undefined} tel Teléfono crudo del cliente.
 * @returns {string} Teléfono legible o `'Sin teléfono'`.
 */
function formatearTelefono(tel) {
  const dig = String(tel || '').replace(/\D/g, '');
  if (dig.length === 10) {
    return `${dig.slice(0, 3)} ${dig.slice(3, 6)} ${dig.slice(6)}`;
  }
  return tel || 'Sin teléfono';
}

/* ─────────── COMPONENTE PRINCIPAL: CARTERA DE CLIENTES ─────────── */

/**
 * Vista administrativa de la cartera de compradores web en SIGE Candy (`admin` y `asesor_crm`).
 * Ofrece KPIs comerciales, segmentación rápida, expediente completo con pestañas
 * (perfil, direcciones, CFDI 4.0 e historial de saldo), ajuste auditable de saldo a favor,
 * suspensión segura, configuración de Candy Plus y exportación CSV.
 *
 * @returns {JSX.Element} Pantalla completa de gestión de clientes web.
 */
export default function ClientesAdminPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [clientes, setClientes] = useState([]);
  const [sucursales, setSucursales] = useState([]);
  const [operadorRol, setOperadorRol] = useState(() => {
    if (typeof window === 'undefined') return 'admin';
    try {
      const sesion = JSON.parse(localStorage.getItem('candy_erp_sesion') || 'null');
      return sesion?.rol || 'admin';
    } catch {
      return 'admin';
    }
  });
  const [configPlus, setConfigPlus] = useState({
    plus_min_pedidos: 10,
    plus_min_monto: 5000,
    plus_envio_gratis: true,
    plus_envio_gratis_minimo: 400,
    plus_descuento_pct: 0,
  });

  const [cargando, setCargando] = useState(true);
  const [errorGeneral, setErrorGeneral] = useState('');

  // Filtros de Cartera
  const [busqueda, setBusqueda] = useState('');
  const [filtroSegmento, setFiltroSegmento] = useState('todos');
  const [filtroEstatus, setFiltroEstatus] = useState('todos');

  // Drawer Expediente Completo
  const [clienteExpediente, setClienteExpediente] = useState(null);
  const [cerrandoExpediente, setCerrandoExpediente] = useState(false);
  const [tabExpediente, setTabExpediente] = useState('perfil');
  const [formExpediente, setFormExpediente] = useState(FORM_EXPEDIENTE_INICIAL);
  const [guardandoExpediente, setGuardandoExpediente] = useState(false);
  const [errorExpediente, setErrorExpediente] = useState('');

  // Drawer Ajuste de Saldo a Favor (Cero Efectivo)
  const [clienteSaldo, setClienteSaldo] = useState(null);
  const [cerrandoSaldo, setCerrandoSaldo] = useState(false);
  const [formSaldo, setFormSaldo] = useState({
    tipo: 'abono',
    monto: '',
    motivo: MOTIVOS_SALDO[0].value,
    folio_pedido: '',
    descripcion: '',
  });
  const [procesandoSaldo, setProcesandoSaldo] = useState(false);
  const [errorSaldo, setErrorSaldo] = useState('');

  // Drawer Suspensión / Reactivación
  const [clienteBaja, setClienteBaja] = useState(null);
  const [cerrandoBaja, setCerrandoBaja] = useState(false);
  const [motivoBaja, setMotivoBaja] = useState('');
  const [procesandoEstatus, setProcesandoEstatus] = useState(false);
  const [reenviandoId, setReenviandoId] = useState(null);

  // Drawer Reglas Globales Candy Plus
  const [modalConfigPlus, setModalConfigPlus] = useState(false);
  const [cerrandoConfigPlus, setCerrandoConfigPlus] = useState(false);
  const [formConfigPlus, setFormConfigPlus] = useState({
    plus_min_pedidos: 10,
    plus_min_monto: 5000,
    plus_envio_gratis: true,
    plus_envio_gratis_minimo: 400,
    plus_descuento_pct: 0,
  });
  const [guardandoConfigPlus, setGuardandoConfigPlus] = useState(false);

  /* ─────────── AUTENTICACIÓN Y CARGA DE CARTERA ─────────── */

  /**
   * Obtiene los encabezados de autorización (`Bearer` de Supabase Auth o `x-erp-demo-admin`
   * en sesiones de demostración local) requeridos por `/api/admin/clientes`.
   *
   * @returns {Promise<Record<string, string>|null>} Encabezados HTTP o `null`.
   */
  const obtenerHeadersAuth = useCallback(async () => {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (session?.access_token) {
      return { Authorization: `Bearer ${session.access_token}` };
    }

    try {
      const sesionLocal = JSON.parse(
        localStorage.getItem('candy_erp_sesion') || 'null'
      );
      if (sesionLocal?.rol === 'admin' && sesionLocal?.correo) {
        return { 'x-erp-demo-admin': sesionLocal.correo };
      }
    } catch {}

    return null;
  }, [supabase]);

  const seqCarteraRef = useRef(0);

  /**
   * Descarga desde `GET /api/admin/clientes` la cartera completa enriquecida con
   * estadísticas de pedidos, historial de movimientos de saldo, sucursales y reglas Candy Plus.
   *
   * Soporta modo `silencioso: true` para actualizaciones en tiempo real (Supabase Realtime y
   * `BroadcastChannel`) sin bloquear pantalla ni sobrescribir formularios en edición, pero
   * actualizando en vivo la tabla, los KPIs y cualquier drawer abierto (`clienteExpediente`, `clienteSaldo`).
   *
   * @param {{ silencioso?: boolean }} [opciones] Modo silencioso para sync en segundo plano.
   * @returns {Promise<void>}
   */
  const cargarCartera = useCallback(
    async ({ silencioso = false } = {}) => {
      const miSeq = ++seqCarteraRef.current;
      // Por qué: ceder un microtask evita advertencias de actualización síncrona de estado
      // cuando la función se invoca desde efectos de inicialización.
      await Promise.resolve();
      if (!silencioso) {
        setCargando(true);
        setErrorGeneral('');
      }

      try {
        const authHeaders = await obtenerHeadersAuth();
        if (miSeq !== seqCarteraRef.current) return;
        if (!authHeaders) {
          if (!silencioso) {
            setErrorGeneral(
              'No se detectó una sesión corporativa activa en SIGE Candy. Inicia sesión nuevamente.'
            );
            setCargando(false);
          }
          return;
        }

        const res = await fetch('/api/admin/clientes', {
          headers: authHeaders,
          cache: 'no-store',
        });

        const data = await res.json();
        if (miSeq !== seqCarteraRef.current) return;
        if (!res.ok) {
          throw new Error(data.error || 'No se pudo cargar la cartera de clientes.');
        }

        const listaFresh = data.clientes || [];
        setClientes(listaFresh);
        setSucursales(data.sucursales || []);
        if (data.operador_rol) setOperadorRol(data.operador_rol);

        // Mantener sincronizados en vivo los drawers abiertos (Expediente y Saldo a Favor)
        setClienteExpediente(prev =>
          prev ? listaFresh.find(c => c.id_cliente === prev.id_cliente) || prev : null
        );
        setClienteSaldo(prev =>
          prev ? listaFresh.find(c => c.id_cliente === prev.id_cliente) || prev : null
        );

        if (data.config_plus) {
          setConfigPlus(data.config_plus);
          if (!silencioso) {
            setFormConfigPlus({
              plus_min_pedidos: Number(data.config_plus.plus_min_pedidos ?? 10),
              plus_min_monto: Number(data.config_plus.plus_min_monto ?? 5000),
              plus_envio_gratis: Boolean(data.config_plus.plus_envio_gratis ?? true),
              plus_envio_gratis_minimo: Number(data.config_plus.plus_envio_gratis_minimo ?? 400),
              plus_descuento_pct: Number(data.config_plus.plus_descuento_pct ?? 0),
            });
          }
        }
      } catch (err) {
        if (!silencioso) {
          setErrorGeneral(err.message);
          notificarError('Error al cargar cartera', err.message);
        }
      } finally {
        if (miSeq === seqCarteraRef.current) {
          setCargando(false);
        }
      }
    },
    [obtenerHeadersAuth]
  );

  // Carga inicial + sincronización en tiempo real sin F5 (Realtime + BroadcastChannel + foco)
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

    const timer = setTimeout(() => {
      cargarCartera();
    }, 0);

    let timerDebounce = null;
    let canalBroadcast = null;
    let ultimoSyncFoco = 0;

    const dispararRefresco = (inmediato = false) => {
      if (timerDebounce) clearTimeout(timerDebounce);
      timerDebounce = setTimeout(
        () => {
          timerDebounce = null;
          cargarCartera({ silencioso: true });
        },
        inmediato ? 70 : 180
      );
    };

    const canalRealtime = supabase
      .channel('sige-clientes-admin-vivo')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_movimientos_saldo' }, () => dispararRefresco())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_clientes' }, () => dispararRefresco())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_pedidos' }, () => dispararRefresco())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_config_clientes' }, () => dispararRefresco())
      .subscribe();

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        canalBroadcast = new BroadcastChannel(CANAL_SYNC_CUENTA_CLIENTE);
        canalBroadcast.onmessage = () => dispararRefresco(true);
      }
    } catch {}

    const alRetomarFoco = () => {
      if (document.visibilityState !== 'visible') return;
      const ahora = Date.now();
      if (ahora - ultimoSyncFoco < 2000) return;
      ultimoSyncFoco = ahora;
      dispararRefresco(true);
    };

    document.addEventListener('visibilitychange', alRetomarFoco);
    window.addEventListener('focus', alRetomarFoco);

    return () => {
      clearTimeout(timer);
      if (timerDebounce) clearTimeout(timerDebounce);
      document.removeEventListener('visibilitychange', alRetomarFoco);
      window.removeEventListener('focus', alRetomarFoco);
      try {
        canalBroadcast?.close();
      } catch {}
      supabase.removeChannel(canalRealtime);
    };
  }, [cargarCartera, router, supabase]);

  /* ─────────── MÉTRICAS KPI, OPCIONES DE FILTRO Y BÚSQUEDA ─────────── */

  const metricas = useMemo(() => {
    const total = clientes.length;
    const activos = clientes.filter(c => c.activo).length;
    const cumpleRn02 = clientes.filter(c => c.activo && c.cumple_rn02).length;
    const pendientesRn02 = clientes.filter(c => c.activo && !c.cumple_rn02).length;
    const miembrosPlus = clientes.filter(c => c.es_miembro_plus).length;
    const mayoristas = clientes.filter(c => c.tipo_cliente === 'mayorista').length;
    const conFiscal = clientes.filter(c => c.fiscal_completo).length;
    const conSaldo = clientes.filter(c => Number(c.saldo_a_favor || 0) > 0).length;
    const saldoTotal = clientes.reduce((acc, c) => acc + Number(c.saldo_a_favor || 0), 0);
    const ventasTotales = clientes.reduce(
      (acc, c) => acc + Number(c.estadisticas?.monto_acumulado || 0),
      0
    );

    return {
      total,
      activos,
      cumpleRn02,
      pendientesRn02,
      miembrosPlus,
      mayoristas,
      conFiscal,
      conSaldo,
      saldoTotal,
      ventasTotales,
    };
  }, [clientes]);

  const opcionesSegmento = useMemo(
    () => [
      { value: 'todos', label: 'Toda la cartera', badge: clientes.length },
      {
        value: 'plus',
        label: 'Miembros Candy Plus',
        badge: clientes.filter(c => c.es_miembro_plus).length,
      },
      {
        value: 'mayorista',
        label: 'Clientes Mayoristas',
        badge: clientes.filter(c => c.tipo_cliente === 'mayorista').length,
      },
      {
        value: 'menudeo',
        label: 'Clientes Menudeo',
        badge: clientes.filter(c => c.tipo_cliente === 'menudeo').length,
      },
      {
        value: 'con_saldo',
        label: 'Con Saldo a Favor (> $0)',
        badge: clientes.filter(c => Number(c.saldo_a_favor || 0) > 0).length,
      },
      {
        value: 'con_cfdi',
        label: 'Con Datos CFDI 4.0',
        badge: clientes.filter(c => c.fiscal_completo).length,
      },
      {
        value: 'promos_wa',
        label: 'Aceptan Promos WhatsApp',
        badge: clientes.filter(c => c.acepta_promos_wa).length,
      },
    ],
    [clientes]
  );

  const opcionesEstatus = useMemo(
    () => [
      { value: 'todos', label: 'Todos los estatus', badge: clientes.length },
      {
        value: 'rn02_ok',
        label: 'Cuenta verificada completa',
        badge: clientes.filter(c => c.activo && c.cumple_rn02).length,
      },
      {
        value: 'correo_pendiente',
        label: 'Correo sin verificar',
        badge: clientes.filter(c => c.activo && !c.email_confirmado).length,
      },
      {
        value: 'sin_telefono',
        label: 'Sin teléfono registrado',
        badge: clientes.filter(c => c.activo && !c.tiene_telefono).length,
      },
      {
        value: 'suspendidos',
        label: 'Cuentas suspendidas',
        badge: clientes.filter(c => !c.activo).length,
      },
    ],
    [clientes]
  );

  const opcionesSucursal = useMemo(() => {
    const base = [{ value: '', label: 'Sin sucursal preferida' }];
    if (sucursales.length > 0) {
      return [
        ...base,
        ...sucursales.map(s => ({
          value: s.nombre_sucursal,
          label: s.nombre_sucursal,
          badge: s.zona || null,
        })),
      ];
    }
    return [
      ...base,
      ...SUCURSALES_FALLBACK.map(nombre => ({ value: nombre, label: nombre })),
    ];
  }, [sucursales]);

  const clientesFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();

    return clientes.filter(c => {
      let okSeg = true;
      if (filtroSegmento === 'plus') okSeg = Boolean(c.es_miembro_plus);
      else if (filtroSegmento === 'mayorista') okSeg = c.tipo_cliente === 'mayorista';
      else if (filtroSegmento === 'menudeo') okSeg = c.tipo_cliente === 'menudeo';
      else if (filtroSegmento === 'con_saldo') okSeg = Number(c.saldo_a_favor || 0) > 0;
      else if (filtroSegmento === 'con_cfdi') okSeg = Boolean(c.fiscal_completo);
      else if (filtroSegmento === 'promos_wa') okSeg = Boolean(c.acepta_promos_wa);

      let okEst = true;
      if (filtroEstatus === 'rn02_ok') okEst = c.activo && c.cumple_rn02;
      else if (filtroEstatus === 'correo_pendiente') okEst = c.activo && !c.email_confirmado;
      else if (filtroEstatus === 'sin_telefono') okEst = c.activo && !c.tiene_telefono;
      else if (filtroEstatus === 'suspendidos') okEst = !c.activo;

      const okTexto =
        !q ||
        c.nombre_completo?.toLowerCase().includes(q) ||
        c.correo?.toLowerCase().includes(q) ||
        c.telefono?.toLowerCase().includes(q) ||
        c.rfc?.toLowerCase().includes(q) ||
        c.razon_social?.toLowerCase().includes(q) ||
        c.nombre_negocio?.toLowerCase().includes(q) ||
        c.sucursal_preferida?.toLowerCase().includes(q);

      return okSeg && okEst && okTexto;
    });
  }, [clientes, busqueda, filtroSegmento, filtroEstatus]);

  /* ─────────── MANEJADORES DE DRAWERS Y OPERACIONES PATCH ─────────── */

  /**
   * Abre el drawer de expediente completo precargando datos comerciales, dirección,
   * membresía Candy Plus, datos fiscales CFDI 4.0 y notas internas del cliente.
   *
   * @param {object} c Registro enriquecido del cliente.
   * @param {'perfil'|'logistica_cfdi'|'actividad'} [tabInicial='perfil'] Pestaña inicial a mostrar.
   * @returns {void}
   */
  function abrirExpediente(c, tabInicial = 'perfil') {
    setCerrandoExpediente(false);
    setClienteExpediente(c);
    setTabExpediente(tabInicial);
    setErrorExpediente('');
    setFormExpediente({
      id_cliente: c.id_cliente,
      nombre_completo: c.nombre_completo || '',
      correo: c.correo || '',
      telefono: c.telefono || '',
      tipo_cliente: c.tipo_cliente || 'menudeo',
      nombre_negocio: c.nombre_negocio || '',
      acepta_promos_wa: Boolean(c.acepta_promos_wa),
      es_miembro_plus: Boolean(c.es_miembro_plus),
      plus_manual: Boolean(c.plus_manual),
      sucursal_preferida: c.sucursal_preferida || '',
      direccion_calle: c.direccion_calle || '',
      direccion_colonia: c.direccion_colonia || '',
      direccion_cp: c.direccion_cp || '',
      direccion_referencias: c.direccion_referencias || '',
      rfc: c.rfc || '',
      razon_social: c.razon_social || '',
      regimen_fiscal: c.regimen_fiscal || '',
      uso_cfdi: c.uso_cfdi || 'G03',
      cp_fiscal: c.cp_fiscal || '',
      correo_facturacion: c.correo_facturacion || '',
      notas_erp: c.notas_erp || '',
    });
  }

  // Salto directo desde el buscador global Ctrl + K (?ver=<id_cliente> o evento sige-ver-registro)
  useEffect(() => {
    if (cargando || typeof window === 'undefined') return;

    const abrirPorId = verId => {
      if (!verId) return;
      const encontrado = clientes.find(c => String(c.id_cliente) === String(verId));
      if (encontrado) {
        abrirExpediente(encontrado, 'perfil');
      }
      router.replace('/clientes-admin', { scroll: false });
    };

    const rafDeepLink = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.search);
      const ver = params.get('ver');
      if (ver) abrirPorId(ver);
    });

    const alEventoRegistro = e => {
      if (e.detail?.ruta === '/clientes-admin' && e.detail?.ver) {
        abrirPorId(e.detail.ver);
      }
    };

    window.addEventListener('sige-ver-registro', alEventoRegistro);
    return () => {
      cancelAnimationFrame(rafDeepLink);
      window.removeEventListener('sige-ver-registro', alEventoRegistro);
    };
  }, [cargando, clientes, router]);

  /**
   * Cierra el drawer de expediente respetando su animación de salida (200 ms).
   *
   * @returns {void}
   */
  function cerrarExpediente() {
    if (cerrandoExpediente || guardandoExpediente) return;
    setCerrandoExpediente(true);
    setTimeout(() => {
      setClienteExpediente(null);
      setCerrandoExpediente(false);
    }, 200);
  }

  /**
   * Abre el drawer de abono/cargo de Saldo a Favor bajo la política cero efectivo (`RN_03_03`).
   *
   * @param {object} c Cliente objetivo del movimiento de saldo.
   * @returns {void}
   */
  function abrirModalSaldo(c) {
    setCerrandoSaldo(false);
    setClienteSaldo(c);
    setErrorSaldo('');
    setFormSaldo({
      tipo: 'abono',
      monto: '',
      motivo: MOTIVOS_SALDO[0].value,
      folio_pedido: '',
      descripcion: '',
    });
  }

  /**
   * Cierra el drawer de Saldo a Favor respetando su animación de salida (200 ms).
   *
   * @returns {void}
   */
  function cerrarModalSaldo() {
    if (cerrandoSaldo || procesandoSaldo) return;
    setCerrandoSaldo(true);
    setTimeout(() => {
      setClienteSaldo(null);
      setCerrandoSaldo(false);
    }, 200);
  }

  /**
   * Abre el drawer de suspensión o reactivación de la cuenta web de un cliente.
   *
   * @param {object} c Cliente objetivo del cambio de estatus.
   * @returns {void}
   */
  function abrirDrawerBaja(c) {
    setCerrandoBaja(false);
    setMotivoBaja('');
    setClienteBaja(c);
  }

  /**
   * Cierra el drawer de suspensión/reactivación respetando su animación de salida (200 ms).
   *
   * @returns {void}
   */
  function cerrarDrawerBaja() {
    if (cerrandoBaja || procesandoEstatus) return;
    setCerrandoBaja(true);
    setTimeout(() => {
      setClienteBaja(null);
      setCerrandoBaja(false);
    }, 200);
  }

  /**
   * Abre el drawer de parámetros globales Candy Plus (`tbl_config_clientes`).
   *
   * @returns {void}
   */
  function abrirDrawerConfigPlus() {
    setCerrandoConfigPlus(false);
    setModalConfigPlus(true);
  }

  /**
   * Cierra el drawer de parámetros Candy Plus respetando su animación de salida (200 ms).
   *
   * @returns {void}
   */
  function cerrarDrawerConfigPlus() {
    if (cerrandoConfigPlus || guardandoConfigPlus) return;
    setCerrandoConfigPlus(true);
    setTimeout(() => {
      setModalConfigPlus(false);
      setCerrandoConfigPlus(false);
    }, 200);
  }

  // Bloqueo seguro de scroll del body y cierre por tecla Escape para los 4 drawers portaleados
  useEffect(() => {
    const hayDrawer = Boolean(
      clienteExpediente || clienteSaldo || clienteBaja || modalConfigPlus
    );
    if (hayDrawer) {
      document.body.style.overflow = 'hidden';
      const alEscape = e => {
        if (e.key !== 'Escape') return;
        if (clienteBaja) {
          cerrarDrawerBaja();
        } else if (clienteSaldo) {
          cerrarModalSaldo();
        } else if (modalConfigPlus) {
          cerrarDrawerConfigPlus();
        } else if (clienteExpediente) {
          cerrarExpediente();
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
  }, [clienteExpediente, clienteSaldo, clienteBaja, modalConfigPlus]);

  /**
   * Persiste los cambios del expediente del cliente (perfil comercial, domicilio, Candy Plus
   * y datos CFDI 4.0) mediante `PATCH /api/admin/clientes` (`accion: 'editar_expediente'`).
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario del expediente.
   * @returns {Promise<void>}
   */
  async function guardarExpediente(e) {
    e.preventDefault();
    setGuardandoExpediente(true);
    setErrorExpediente('');

    try {
      const authHeaders = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/clientes', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeaders || {}),
        },
        body: JSON.stringify({
          accion: 'editar_expediente',
          ...formExpediente,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo actualizar el expediente del cliente.');
      }

      notificarExito('Expediente actualizado', data.mensaje);
      publicarPingCuentaCliente(formExpediente.id_cliente, 'expediente');
      setClienteExpediente(null);
      setCerrandoExpediente(false);
      await cargarCartera();
    } catch (err) {
      setErrorExpediente(err.message);
      notificarError('Error al guardar expediente', err.message);
    } finally {
      setGuardandoExpediente(false);
    }
  }

  /**
   * Registra un abono o cargo auditable en el monedero de Saldo a Favor (`tbl_movimientos_saldo`)
   * vía `PATCH /api/admin/clientes` (`accion: 'ajustar_saldo'`), cumpliendo la política cero efectivo.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario de saldo.
   * @returns {Promise<void>}
   */
  async function aplicarMovimientoSaldo(e) {
    e.preventDefault();
    if (!clienteSaldo) return;
    setProcesandoSaldo(true);
    setErrorSaldo('');

    try {
      const authHeaders = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/clientes', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeaders || {}),
        },
        body: JSON.stringify({
          accion: 'ajustar_saldo',
          id_cliente: clienteSaldo.id_cliente,
          ...formSaldo,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo registrar el movimiento de saldo.');
      }

      notificarExito(
        formSaldo.tipo === 'abono' ? 'Abono registrado' : 'Cargo aplicado',
        data.mensaje
      );
      publicarPingCuentaCliente(clienteSaldo.id_cliente, 'saldo');
      setClienteSaldo(null);
      setCerrandoSaldo(false);
      await cargarCartera();
    } catch (err) {
      setErrorSaldo(err.message);
      notificarError('No se pudo aplicar el movimiento', err.message);
    } finally {
      setProcesandoSaldo(false);
    }
  }

  /**
   * Suspende (exigiendo motivo obligatorio) o reactiva una cuenta de cliente en `tbl_clientes`
   * y Supabase Auth mediante `PATCH /api/admin/clientes` (`accion: 'cambiar_estatus'`).
   *
   * @returns {Promise<void>}
   */
  async function confirmarCambioEstatus() {
    if (!clienteBaja) return;
    const activar = !clienteBaja.activo;

    if (!activar && !motivoBaja.trim()) {
      notificarError('Motivo requerido', 'Indica el motivo de suspensión de la cuenta del cliente.');
      return;
    }

    setProcesandoEstatus(true);

    try {
      const authHeaders = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/clientes', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeaders || {}),
        },
        body: JSON.stringify({
          accion: 'cambiar_estatus',
          id_cliente: clienteBaja.id_cliente,
          activo: activar,
          motivo_baja: motivoBaja.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo cambiar el estatus del cliente.');
      }

      notificarExito(
        activar ? 'Cuenta reactivada' : 'Cuenta suspendida',
        data.mensaje
      );
      publicarPingCuentaCliente(clienteBaja.id_cliente, 'estatus');
      setClienteBaja(null);
      setCerrandoBaja(false);
      setMotivoBaja('');
      await cargarCartera();
    } catch (err) {
      notificarError('No se pudo actualizar el estatus', err.message);
    } finally {
      setProcesandoEstatus(false);
    }
  }

  /**
   * Reenvía el correo de verificación a un cliente con cuenta pendiente de confirmar
   * mediante `PATCH /api/admin/clientes` (`accion: 'reenviar_verificacion'`).
   *
   * @param {object} c Cliente al que se le reenviará el enlace de confirmación.
   * @returns {Promise<void>}
   */
  async function reenviarCorreoConfirmacion(c) {
    setReenviandoId(c.id_cliente);

    try {
      const authHeaders = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/clientes', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeaders || {}),
        },
        body: JSON.stringify({
          accion: 'reenviar_verificacion',
          id_cliente: c.id_cliente,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo reenviar el correo de verificación.');
      }

      notificarExito('Correo reenviado', data.mensaje);
    } catch (err) {
      notificarError('No se pudo reenviar el correo', err.message);
    } finally {
      setReenviandoId(null);
    }
  }

  /**
   * Actualiza los parámetros globales del programa Candy Plus en `tbl_config_clientes`
   * (exclusivo para `admin`) mediante `PATCH /api/admin/clientes` (`accion: 'guardar_config_plus'`).
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del drawer de reglas Candy Plus.
   * @returns {Promise<void>}
   */
  async function guardarReglasCandyPlus(e) {
    e.preventDefault();
    setGuardandoConfigPlus(true);

    try {
      const authHeaders = await obtenerHeadersAuth();
      const res = await fetch('/api/admin/clientes', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeaders || {}),
        },
        body: JSON.stringify({
          accion: 'guardar_config_plus',
          ...formConfigPlus,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudieron guardar las reglas de Candy Plus.');
      }

      if (data.config_plus) setConfigPlus(data.config_plus);
      publicarPingCuentaCliente(null, 'config_plus');
      notificarExito('Reglas Candy Plus guardadas', data.mensaje);
      setModalConfigPlus(false);
      setCerrandoConfigPlus(false);
    } catch (err) {
      notificarError('No se pudieron guardar las reglas', err.message);
    } finally {
      setGuardandoConfigPlus(false);
    }
  }

  /* ─────────── EXPORTACIÓN DE CARTERA A CSV ─────────── */

  /**
   * Exporta la vista filtrada actual de la cartera de clientes a un archivo `.csv`
   * con prefijo BOM UTF-8 (`\uFEFF`) para garantizar compatibilidad de acentos y eñes en Excel.
   *
   * @returns {void}
   */
  function exportarCarteraCSV() {
    if (clientesFiltrados.length === 0) return;

    const encabezados = [
      'Nombre Completo',
      'Correo',
      'Telefono',
      'Correo Verificado',
      'Cuenta Completa',
      'Segmento',
      'Negocio',
      'Candy Plus',
      'Saldo a Favor MXN',
      'Pedidos Realizados',
      'Monto Acumulado MXN',
      'Sucursal Click & Collect',
      'RFC',
      'Razon Social',
      'Regimen Fiscal',
      'CP Fiscal',
      'Promos WhatsApp',
      'Estatus',
      'Fecha Registro',
    ];

    const escaparCsv = val => `"${String(val ?? '').replace(/"/g, '""')}"`;

    const filas = clientesFiltrados.map(c =>
      [
        c.nombre_completo,
        c.correo,
        c.telefono || '',
        c.email_confirmado ? 'Si' : 'No',
        c.cumple_rn02 ? 'Completo' : 'Incompleto',
        c.tipo_cliente === 'mayorista' ? 'Mayorista' : 'Menudeo',
        c.nombre_negocio || '',
        c.es_miembro_plus ? 'Miembro Plus' : 'Estandar',
        Number(c.saldo_a_favor || 0).toFixed(2),
        c.estadisticas?.pedidos_validos || 0,
        Number(c.estadisticas?.monto_acumulado || 0).toFixed(2),
        c.sucursal_preferida || '',
        c.rfc || '',
        c.razon_social || '',
        c.regimen_fiscal || '',
        c.cp_fiscal || '',
        c.acepta_promos_wa ? 'Si' : 'No',
        c.activo ? 'Activo' : 'Suspendido',
        formatearFecha(c.fecha_registro),
      ]
        .map(escaparCsv)
        .join(',')
    );

    const contenido = '\uFEFF' + [encabezados.map(escaparCsv).join(','), ...filas].join('\n');
    const blob = new Blob([contenido], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cartera_clientes_dulcerias_candy_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    notificarExito(
      'Cartera exportada',
      `Se descargó el archivo CSV con ${clientesFiltrados.length} ${clientesFiltrados.length === 1 ? 'cliente' : 'clientes'}.`
    );
  }

  /**
   * Copia un dato de contacto (correo o teléfono) al portapapeles y confirma con toast flotante.
   *
   * @param {string} texto Valor a copiar.
   * @param {string} etiqueta Nombre amigable del dato copiado.
   * @returns {void}
   */
  function copiarDatoContacto(texto, etiqueta) {
    const valor = String(texto || '').trim();
    if (!valor || typeof navigator === 'undefined' || !navigator.clipboard) return;
    navigator.clipboard.writeText(valor).then(
      () => notificarExito(`${etiqueta} copiado`, valor),
      () => notificarError('No se pudo copiar', 'Tu navegador bloqueó el acceso al portapapeles.')
    );
  }

  /**
   * Extrae hasta dos iniciales limpias del nombre del cliente para su avatar corporativo.
   *
   * @param {string|null|undefined} nombre Nombre completo del comprador.
   * @returns {string} Iniciales en mayúsculas o `'?'`.
   */
  function obtenerIniciales(nombre) {
    const partes = String(nombre || '').trim().split(/\s+/).filter(Boolean);
    if (partes.length === 0) return '?';
    if (partes.length === 1) return partes[0].charAt(0).toUpperCase();
    return `${partes[0].charAt(0)}${partes[1].charAt(0)}`.toUpperCase();
  }

  const hayFiltrosActivos =
    Boolean(busqueda.trim()) || filtroSegmento !== 'todos' || filtroEstatus !== 'todos';

  const limpiarFiltros = () => {
    setBusqueda('');
    setFiltroSegmento('todos');
    setFiltroEstatus('todos');
  };

  const etiquetaSegmentoActivo =
    opcionesSegmento.find(o => o.value === filtroSegmento)?.label || filtroSegmento;
  const etiquetaEstatusActivo =
    opcionesEstatus.find(o => o.value === filtroEstatus)?.label || filtroEstatus;

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* Encabezado Ejecutivo Corporativo */}
      <div className="erp-page-header erp-anim-1" style={{ alignItems: 'flex-end', gap: 12 }}>
        <div>
          <h1 className="erp-page-title">Cartera de Clientes</h1>
          <p className="erp-page-subtitle">
            Expediente de compradores de la tienda, programa Candy Plus, saldo a favor y datos fiscales CFDI 4.0.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          {operadorRol === 'admin' && (
            <button
              type="button"
              onClick={abrirDrawerConfigPlus}
              className="erp-btn erp-btn--secundario erp-btn--pill"
            >
              <ErpIcon name="star" size={14} style={{ color: 'var(--erp-uva)' }} />
              <span>Reglas Candy Plus</span>
            </button>
          )}
          <button
            type="button"
            onClick={exportarCarteraCSV}
            disabled={clientesFiltrados.length === 0}
            className="erp-btn erp-btn--primario erp-btn--pill"
          >
            <ErpIcon name="download" size={14} />
            <span>Exportar Cartera CSV</span>
          </button>
        </div>
      </div>

      {/* Aviso crítico solo si falla la carga inicial de la cartera */}
      {errorGeneral && (
        <ErpAlerta variante="error" banner titulo="No se pudo cargar la cartera">
          {errorGeneral}
        </ErpAlerta>
      )}

      {/* 5 Tarjetas KPI Homogéneas Clicables (ceros siempre neutros) */}
      <div className="erp-client-kpi-grid erp-anim-2">
        <button
          type="button"
          onClick={() => {
            setFiltroSegmento('todos');
            setFiltroEstatus('todos');
          }}
          className={`erp-client-kpi ${filtroSegmento === 'todos' && filtroEstatus === 'todos' ? 'activo' : ''}`}
          title="Mostrar toda la cartera"
        >
          <span className="erp-user-kpi__label">Clientes registrados</span>
          <div className={`erp-client-kpi__value ${metricas.total === 0 ? 'erp-client-kpi__value--neutro' : ''}`}>
            {metricas.total}
          </div>
          <span className="erp-client-kpi__sub">
            {metricas.activos} {metricas.activos === 1 ? 'activo' : 'activos'} · {metricas.mayoristas}{' '}
            {metricas.mayoristas === 1 ? 'mayorista' : 'mayoristas'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setFiltroSegmento('todos');
            setFiltroEstatus(prev => (prev === 'rn02_ok' ? 'todos' : 'rn02_ok'));
          }}
          className={`erp-client-kpi ${filtroEstatus === 'rn02_ok' ? 'activo' : ''}`}
          title="Filtrar cuentas verificadas completas"
        >
          <span className="erp-user-kpi__label">Cuentas verificadas</span>
          <div className={`erp-client-kpi__value ${metricas.cumpleRn02 > 0 ? 'erp-client-kpi__value--exito' : 'erp-client-kpi__value--neutro'}`}>
            {metricas.cumpleRn02}
          </div>
          <span
            className="erp-client-kpi__sub"
            style={metricas.pendientesRn02 > 0 ? { color: 'var(--erp-amber-text)', fontWeight: 600 } : undefined}
          >
            {metricas.pendientesRn02 > 0
              ? `${metricas.pendientesRn02} ${metricas.pendientesRn02 === 1 ? 'pendiente' : 'pendientes'} de correo o teléfono`
              : 'Correo y teléfono verificados'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setFiltroEstatus('todos');
            setFiltroSegmento(prev => (prev === 'plus' ? 'todos' : 'plus'));
          }}
          className={`erp-client-kpi ${filtroSegmento === 'plus' ? 'activo' : ''}`}
          title="Filtrar miembros Candy Plus"
        >
          <span className="erp-user-kpi__label">Miembros Candy Plus</span>
          <div className={`erp-client-kpi__value ${metricas.miembrosPlus > 0 ? 'erp-client-kpi__value--marca' : 'erp-client-kpi__value--neutro'}`}>
            {metricas.miembrosPlus}
          </div>
          <span className="erp-client-kpi__sub">
            Meta: {configPlus.plus_min_pedidos} ped. y {formatoMoneda(configPlus.plus_min_monto)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setFiltroEstatus('todos');
            setFiltroSegmento(prev => (prev === 'con_saldo' ? 'todos' : 'con_saldo'));
          }}
          className={`erp-client-kpi ${filtroSegmento === 'con_saldo' ? 'activo' : ''}`}
          title="Filtrar clientes con saldo a favor vigente"
        >
          <span className="erp-user-kpi__label">Saldo a favor vigente</span>
          <div className={`erp-client-kpi__value ${metricas.saldoTotal > 0 ? 'erp-client-kpi__value--exito' : 'erp-client-kpi__value--neutro'}`}>
            {formatoMoneda(metricas.saldoTotal)}
          </div>
          <span className="erp-client-kpi__sub">
            {metricas.conSaldo} {metricas.conSaldo === 1 ? 'cliente' : 'clientes'} con saldo · Solo saldo en tienda
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setFiltroEstatus('todos');
            setFiltroSegmento(prev => (prev === 'con_cfdi' ? 'todos' : 'con_cfdi'));
          }}
          className={`erp-client-kpi ${filtroSegmento === 'con_cfdi' ? 'activo' : ''}`}
          title="Filtrar clientes con datos CFDI 4.0 completos"
        >
          <span className="erp-user-kpi__label">Expediente CFDI 4.0</span>
          <div className={`erp-client-kpi__value ${metricas.conFiscal > 0 ? 'erp-client-kpi__value--uva' : 'erp-client-kpi__value--neutro'}`}>
            {metricas.conFiscal}
          </div>
          <span className="erp-client-kpi__sub">
            Listos para autofacturación SAT
          </span>
        </button>
      </div>

      {/* Barra de búsqueda y filtros (.erp-workbar) */}
      <div className="erp-workbar erp-anim-3" style={{ marginBottom: 0 }}>
        <div className="erp-workbar__filters" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, flexWrap: 'wrap', minWidth: 260 }}>
            <div className="erp-workbar__search" style={{ maxWidth: 380 }}>
              <input
                type="text"
                className="erp-input"
                style={{ paddingRight: busqueda ? 34 : 14 }}
                placeholder="Buscar por nombre, correo, teléfono o RFC..."
                value={busqueda}
                onChange={e => setBusqueda(e.target.value)}
                aria-label="Buscar clientes por nombre, correo, teléfono o RFC"
              />
              <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--erp-text-muted)', pointerEvents: 'none', display: 'inline-flex' }}>
                <ErpIcon name="search" size={15} />
              </span>
              {busqueda && (
                <button
                  type="button"
                  className="erp-workbar__search-clear"
                  onClick={() => setBusqueda('')}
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

            <div className="erp-workbar__select" style={{ width: 225 }}>
              <ErpSelect
                compact
                value={filtroSegmento}
                onChange={setFiltroSegmento}
                options={opcionesSegmento}
                placeholder="Toda la cartera"
                searchable={false}
              />
            </div>

            <div className="erp-workbar__select" style={{ width: 225 }}>
              <ErpSelect
                compact
                value={filtroEstatus}
                onChange={setFiltroEstatus}
                options={opcionesEstatus}
                placeholder="Todos los estatus"
                searchable={false}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--erp-text-muted)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
              {clientesFiltrados.length} {clientesFiltrados.length === 1 ? 'cliente' : 'clientes'}
            </span>
            <button
              type="button"
              onClick={cargarCartera}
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
                <button
                  type="button"
                  className="erp-filter-chip"
                  onClick={() => setBusqueda('')}
                >
                  <span>Búsqueda: &ldquo;{busqueda.trim()}&rdquo;</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroSegmento !== 'todos' && (
                <button
                  type="button"
                  className="erp-filter-chip"
                  onClick={() => setFiltroSegmento('todos')}
                >
                  <span>Cartera: {etiquetaSegmentoActivo}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroEstatus !== 'todos' && (
                <button
                  type="button"
                  className="erp-filter-chip"
                  onClick={() => setFiltroEstatus('todos')}
                >
                  <span>Estatus: {etiquetaEstatusActivo}</span>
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

      {/* Directorio de Clientes en tabla corporativa .erp-tabla */}
      <div
        key={`clientes-tabla-${filtroSegmento}-${filtroEstatus}`}
        className="erp-tabla-wrap erp-view-switch"
      >
        <table className="erp-tabla erp-tabla--clientes">
          <thead>
            <tr>
              <th>Cliente / Contacto</th>
              <th>Tipo de cliente</th>
              <th>Verificación y CFDI</th>
              <th>Compras y Saldo a Favor</th>
              <th>Estatus / Alta</th>
              <th style={{ textAlign: 'right' }}>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {cargando ? (
              <tr>
                <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                  Cargando cartera de clientes de la tienda en línea...
                </td>
              </tr>
            ) : clientesFiltrados.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                  <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 600, color: 'var(--erp-text)' }}>
                      No se encontraron clientes registrados con los filtros seleccionados.
                    </span>
                    {hayFiltrosActivos && (
                      <button
                        type="button"
                        onClick={limpiarFiltros}
                        className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                      >
                        Limpiar filtros
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              clientesFiltrados.map(c => {
                const telDigitos = String(c.telefono || '').replace(/\D/g, '');
                const pedidosVal = Number(c.estadisticas?.pedidos_validos || 0);
                const montoAcum = Number(c.estadisticas?.monto_acumulado || 0);
                const saldo = Number(c.saldo_a_favor || 0);
                const guardados = Number(c.estadisticas?.total_items_guardados || 0);

                return (
                  <tr
                    key={c.id_cliente}
                    style={{ opacity: c.activo ? 1 : 0.66 }}
                  >
                    {/* Cliente / Contacto */}
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                        <div
                          className={`erp-user-avatar ${!c.activo ? 'erp-user-avatar--inactivo' : ''}`}
                          style={
                            c.activo && c.es_miembro_plus
                              ? { background: 'linear-gradient(135deg, #EC008C 0%, #3C1053 100%)', color: '#FEDD00' }
                              : undefined
                          }
                        >
                          {obtenerIniciales(c.nombre_completo)}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span>{c.nombre_completo}</span>
                            {c.nombre_negocio && (
                              <span className="erp-badge erp-badge--uva" style={{ fontSize: 10, padding: '1px 7px' }}>
                                {c.nombre_negocio}
                              </span>
                            )}
                            {c.es_personal_interno && (
                              <span className="erp-badge erp-badge--uva" style={{ fontSize: 10, padding: '1px 7px' }}>
                                Personal interno
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', marginTop: 1 }}>
                            {c.correo}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--erp-text-2)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums' }}>
                            <span>{formatearTelefono(c.telefono)}</span>
                            {telDigitos.length >= 10 && (
                              <a
                                href={`https://wa.me/52${telDigitos.slice(-10)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  color: '#047857',
                                  textDecoration: 'none',
                                  background: '#ECFDF5',
                                  border: '1px solid #BBF7D0',
                                  padding: '1px 7px',
                                  borderRadius: 999,
                                }}
                                title="Contactar cliente por WhatsApp"
                              >
                                WhatsApp ↗
                              </a>
                            )}
                            {c.acepta_promos_wa && (
                              <span style={{ fontSize: 10.5, color: '#047857', fontWeight: 600 }}>
                                · Promos OK
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Tipo de cliente / Candy Plus */}
                    <td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                        <span
                          className="erp-badge"
                          style={{
                            background:
                              c.tipo_cliente === 'mayorista'
                                ? 'rgba(37, 99, 235, 0.10)'
                                : '#F4F1F8',
                            color: c.tipo_cliente === 'mayorista' ? '#1D4ED8' : 'var(--erp-uva)',
                          }}
                        >
                          {c.tipo_cliente === 'mayorista' ? 'Mayorista' : 'Menudeo'}
                        </span>

                        {c.es_miembro_plus && (
                          <span className="erp-badge erp-badge--amarillo" style={{ fontWeight: 700 }}>
                            ★ Candy Plus
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 4 }}>
                        {c.sucursal_preferida
                          ? `Recolección: ${c.sucursal_preferida}`
                          : c.direccion_completa
                          ? `Envío C.P. ${c.direccion_cp}`
                          : 'Sin dirección registrada'}
                      </div>
                    </td>

                    {/* Verificación y CFDI 4.0 */}
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                        {c.cumple_rn02 ? (
                          <span className="erp-badge erp-badge--verde" style={{ whiteSpace: 'nowrap' }}>
                            <ErpIcon name="check" size={11} />
                            <span>Verificado</span>
                          </span>
                        ) : (
                          <span className="erp-badge erp-badge--amarillo" style={{ whiteSpace: 'nowrap' }}>
                            <ErpIcon name="clock" size={11} />
                            <span>{!c.email_confirmado ? 'Correo sin confirmar' : 'Falta teléfono'}</span>
                          </span>
                        )}

                        <span
                          style={{
                            fontSize: 11.5,
                            color: c.fiscal_completo ? 'var(--erp-uva)' : 'var(--erp-text-muted)',
                            fontWeight: c.fiscal_completo ? 700 : 500,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {c.fiscal_completo ? `CFDI 4.0 · ${c.rfc}` : 'Facturación: Sin datos'}
                        </span>
                      </div>
                    </td>

                    {/* Compras y Saldo a Favor */}
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                      <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13 }}>
                        {pedidosVal} {pedidosVal === 1 ? 'pedido' : 'pedidos'} · {formatoMoneda(montoAcum)}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 3, flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: saldo > 0 ? 700 : 600,
                            color: saldo > 0 ? '#047857' : 'var(--erp-text-muted)',
                            background: saldo > 0 ? '#ECFDF5' : 'transparent',
                            border: saldo > 0 ? '1px solid #BBF7D0' : 'none',
                            padding: saldo > 0 ? '1px 7px' : 0,
                            borderRadius: 999,
                          }}
                        >
                          Saldo: {formatoMoneda(saldo)}
                        </span>
                        <span style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                          · ♥ {guardados} {guardados === 1 ? 'guardado' : 'guardados'}
                        </span>
                      </div>
                    </td>

                    {/* Estatus / Alta */}
                    <td>
                      {c.activo ? (
                        <span className="erp-badge erp-user-status-activo">
                          <span className="erp-badge__dot" />
                          <span>Activo</span>
                        </span>
                      ) : (
                        <div>
                          <span className="erp-badge">
                            <span className="erp-badge__dot" />
                            <span>Suspendido</span>
                          </span>
                          {c.motivo_baja && (
                            <div style={{ fontSize: 11, color: 'var(--erp-text-muted)', marginTop: 3, maxWidth: 160 }}>
                              {c.motivo_baja}
                            </div>
                          )}
                        </div>
                      )}
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 4, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                        Alta: {formatearFecha(c.fecha_registro)}
                      </div>
                    </td>

                    {/* Acciones */}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div className="erp-client-actions">
                        {c.activo && !c.email_confirmado && (
                          <button
                            type="button"
                            disabled={reenviandoId === c.id_cliente}
                            onClick={() => reenviarCorreoConfirmacion(c)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                            title="Reenviar enlace de confirmación de cuenta"
                          >
                            <ErpIcon name="mail" size={13} />
                            <span>{reenviandoId === c.id_cliente ? 'Enviando...' : 'Reenviar'}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => abrirExpediente(c, 'perfil')}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-client-exp"
                        >
                          Expediente
                        </button>

                        <button
                          type="button"
                          onClick={() => abrirModalSaldo(c)}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-client-saldo"
                          title="Abonar o ajustar Saldo a Favor (Solo saldo en tienda)"
                        >
                          <ErpIcon name="wallet" size={13} />
                          <span>Saldo</span>
                        </button>

                        {operadorRol === 'admin' && (
                          <button
                            type="button"
                            onClick={() => abrirDrawerBaja(c)}
                            className={`erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill ${
                              c.activo ? 'erp-btn-user-baja' : 'erp-btn-user-reactivar'
                            }`}
                          >
                            {c.activo ? 'Suspender' : 'Reactivar'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* ══════════ DRAWER 1: EXPEDIENTE INTEGRAL DEL CLIENTE (PORTAL) ══════════ */}
      {clienteExpediente && typeof document !== 'undefined' && createPortal((() => {
        const pedidosValExp = Number(clienteExpediente.estadisticas?.pedidos_validos || 0);
        const montoAcumExp = Number(clienteExpediente.estadisticas?.monto_acumulado || 0);
        const saldoExp = Number(clienteExpediente.saldo_a_favor || 0);
        const totalListasExp = Number(clienteExpediente.estadisticas?.total_listas || 0);
        const totalDulcesExp = Number(clienteExpediente.estadisticas?.total_items_guardados || 0);
        const metaPedidos = Math.max(1, Number(configPlus.plus_min_pedidos || 10));
        const metaMonto = Math.max(1, Number(configPlus.plus_min_monto || 5000));
        const pctAvancePlus = Math.min(
          100,
          Math.round(
            (Math.min(1, pedidosValExp / metaPedidos) * 50) +
            (Math.min(1, montoAcumExp / metaMonto) * 50)
          )
        );
        const cfdiListo = Boolean(
          formExpediente.rfc?.trim() &&
          formExpediente.razon_social?.trim() &&
          formExpediente.regimen_fiscal?.trim() &&
          formExpediente.cp_fiscal?.trim()
        );

        return (
          <div
            className={`erp-drawer-backdrop ${cerrandoExpediente ? 'cerrando' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="erp-drawer-expediente-titulo"
            onClick={cerrarExpediente}
          >
            <form
              onSubmit={guardarExpediente}
              onClick={e => e.stopPropagation()}
              className={`erp-drawer ${cerrandoExpediente ? 'cerrando' : ''}`}
              style={{ width: 'min(680px, 94vw)' }}
            >
              <header
                className="erp-drawer__head"
                style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12, paddingBottom: 14 }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <span className="erp-badge erp-badge--uva">Expediente de cliente</span>
                      {clienteExpediente.es_personal_interno && (
                        <span className="erp-badge erp-badge--marca">Personal interno</span>
                      )}
                      {clienteExpediente.es_miembro_plus && (
                        <span className="erp-badge erp-badge--amarillo">★ Candy Plus</span>
                      )}
                    </div>
                    <h2
                      id="erp-drawer-expediente-titulo"
                      style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '5px 0 2px', lineHeight: 1.25 }}
                    >
                      {clienteExpediente.nombre_completo}
                    </h2>
                    <p style={{ margin: 0, fontSize: 12, color: 'var(--erp-text-muted)' }}>
                      {clienteExpediente.correo} · {formatearTelefono(clienteExpediente.telefono)}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={guardandoExpediente}
                    onClick={cerrarExpediente}
                    className="erp-modal__close"
                    aria-label="Cerrar expediente de cliente"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                </div>

                <div className="erp-segmented" style={{ flexWrap: 'wrap', alignSelf: 'flex-start' }}>
                  <button
                    type="button"
                    className={tabExpediente === 'perfil' ? 'activo' : ''}
                    onClick={() => setTabExpediente('perfil')}
                  >
                    <ErpIcon name="users" size={14} />
                    <span>Perfil y Candy Plus</span>
                  </button>
                  <button
                    type="button"
                    className={tabExpediente === 'logistica_cfdi' ? 'activo' : ''}
                    onClick={() => setTabExpediente('logistica_cfdi')}
                  >
                    <ErpIcon name="clipboard" size={14} />
                    <span>Entrega y CFDI 4.0</span>
                  </button>
                  <button
                    type="button"
                    className={tabExpediente === 'actividad' ? 'activo' : ''}
                    onClick={() => setTabExpediente('actividad')}
                  >
                    <ErpIcon name="wallet" size={14} />
                    <span>
                      Pedidos ({clienteExpediente.estadisticas?.total_pedidos || 0}) y Saldo
                    </span>
                  </button>
                </div>
              </header>

              <div className="erp-drawer__body" style={{ paddingBottom: 28 }}>
                {errorExpediente && (
                  <ErpAlerta variante="error" compacto titulo="No se pudo guardar el expediente">
                    {errorExpediente}
                  </ErpAlerta>
                )}

                <div key={tabExpediente} className="erp-view-switch" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  {tabExpediente === 'perfil' && (
                    <>
                      <section className="erp-form-section">
                        <div className="erp-form-section__head">
                          <span className="erp-form-section__num">01</span>
                          <h3 className="erp-form-section__title">Datos de identidad y tipo de cliente</h3>
                          <span className="erp-form-section__rule" aria-hidden="true" />
                        </div>

                        <div className="erp-form-row-2">
                          <div>
                            <label className="erp-label">Nombre Completo *</label>
                            <input
                              required
                              className="erp-input"
                              value={formExpediente.nombre_completo}
                              onChange={e =>
                                setFormExpediente({ ...formExpediente, nombre_completo: e.target.value })
                              }
                            />
                          </div>
                          <div>
                            <label className="erp-label">Correo Electrónico Registrado</label>
                            <div style={{ position: 'relative' }}>
                              <input
                                disabled
                                className="erp-input"
                                style={{ opacity: 0.78, cursor: 'not-allowed', paddingRight: 36 }}
                                value={formExpediente.correo}
                              />
                              {formExpediente.correo && (
                                <button
                                  type="button"
                                  onClick={() => copiarDatoContacto(formExpediente.correo, 'Correo')}
                                  className="erp-copy-mini"
                                  title="Copiar correo"
                                  aria-label="Copiar correo"
                                >
                                  <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                  </svg>
                                </button>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="erp-form-row-3">
                          <div>
                            <label className="erp-label">Teléfono / WhatsApp</label>
                            <div style={{ position: 'relative' }}>
                              <input
                                className="erp-input"
                                style={{ paddingRight: formExpediente.telefono ? 34 : 12 }}
                                placeholder="10 dígitos (ej. 2221234567)"
                                maxLength={15}
                                value={formExpediente.telefono}
                                onChange={e =>
                                  setFormExpediente({ ...formExpediente, telefono: e.target.value })
                                }
                              />
                              {formExpediente.telefono && (
                                <button
                                  type="button"
                                  onClick={() => copiarDatoContacto(formExpediente.telefono, 'Teléfono')}
                                  className="erp-copy-mini"
                                  title="Copiar teléfono"
                                  aria-label="Copiar teléfono"
                                >
                                  <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                  </svg>
                                </button>
                              )}
                            </div>
                          </div>
                          <div>
                            <label className="erp-label">Tipo de cliente</label>
                            <ErpSelect
                              value={formExpediente.tipo_cliente}
                              onChange={val =>
                                setFormExpediente({ ...formExpediente, tipo_cliente: val })
                              }
                              options={[
                                { value: 'menudeo', label: 'Cliente Menudeo' },
                                { value: 'mayorista', label: 'Cliente Mayorista / Negocio' },
                              ]}
                              searchable={false}
                            />
                          </div>
                          <div>
                            <label className="erp-label">Nombre del Negocio</label>
                            <input
                              className="erp-input"
                              placeholder="Opcional (mayoristas)"
                              value={formExpediente.nombre_negocio}
                              onChange={e =>
                                setFormExpediente({ ...formExpediente, nombre_negocio: e.target.value })
                              }
                            />
                          </div>
                        </div>
                      </section>

                      <section className="erp-form-section">
                        <div className="erp-form-section__head">
                          <span className="erp-form-section__num">02</span>
                          <h3 className="erp-form-section__title">Programa Candy Plus y notas</h3>
                          <span className="erp-form-section__rule" aria-hidden="true" />
                        </div>

                        <div
                          style={{
                            padding: '14px 16px',
                            borderRadius: 14,
                            background: '#FAF7FD',
                            border: '1px solid #E9DFF4',
                            display: 'grid',
                            gap: 11,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                            <div>
                              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-uva)' }}>
                                Programa de Lealtad Candy Plus
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--erp-text-2)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                                Avance histórico: <strong>{pedidosValExp}</strong> / {configPlus.plus_min_pedidos}{' '}
                                {Number(configPlus.plus_min_pedidos) === 1 ? 'pedido' : 'pedidos'} ·{' '}
                                <strong>{formatoMoneda(montoAcumExp)}</strong> / {formatoMoneda(configPlus.plus_min_monto)}
                              </div>
                            </div>

                            <span className="erp-badge erp-badge--uva" style={{ fontVariantNumeric: 'tabular-nums' }}>
                              {pctAvancePlus}% de meta
                            </span>
                          </div>

                          <div className="erp-plus-meter" aria-label={`Avance Candy Plus ${pctAvancePlus}%`}>
                            <div className="erp-plus-meter__fill" style={{ width: `${pctAvancePlus}%` }} />
                          </div>

                          <div style={{ display: 'flex', flexDirection: 'column', gap: 9, paddingTop: 2 }}>
                            <label className="erp-checkbox-row" style={{ fontSize: 13, fontWeight: 700, color: 'var(--erp-text)' }}>
                              <input
                                type="checkbox"
                                className="erp-checkbox"
                                checked={formExpediente.es_miembro_plus}
                                onChange={e =>
                                  setFormExpediente({
                                    ...formExpediente,
                                    es_miembro_plus: e.target.checked,
                                    plus_manual: e.target.checked,
                                  })
                                }
                              />
                              <span>Membresía Candy Plus Activa</span>
                            </label>

                            <label className="erp-checkbox-row" style={{ fontSize: 12.5, color: 'var(--erp-text-2)' }}>
                              <input
                                type="checkbox"
                                className="erp-checkbox"
                                checked={formExpediente.acepta_promos_wa}
                                onChange={e =>
                                  setFormExpediente({ ...formExpediente, acepta_promos_wa: e.target.checked })
                                }
                              />
                              <span>Cliente autoriza avisos y promociones exclusivas por WhatsApp</span>
                            </label>
                          </div>
                        </div>

                        <div>
                          <label className="erp-label">Notas internas</label>
                          <textarea
                            rows={3}
                            className="erp-input"
                            style={{ resize: 'vertical', minHeight: 82 }}
                            placeholder="Preferencias de compra, acuerdos de mayoreo o comentarios del equipo..."
                            value={formExpediente.notas_erp}
                            onChange={e =>
                              setFormExpediente({ ...formExpediente, notas_erp: e.target.value })
                            }
                          />
                        </div>
                      </section>
                    </>
                  )}

                  {tabExpediente === 'logistica_cfdi' && (
                    <>
                      <section className="erp-form-section">
                        <div className="erp-form-section__head">
                          <span className="erp-form-section__num">01</span>
                          <h3 className="erp-form-section__title">Entrega a domicilio y recolección</h3>
                          <span className="erp-form-section__rule" aria-hidden="true" />
                        </div>

                        <div className="erp-form-row-2">
                          <div>
                            <label className="erp-label">Sucursal preferida (Recolección en sucursal)</label>
                            <ErpSelect
                              value={formExpediente.sucursal_preferida}
                              onChange={val =>
                                setFormExpediente({ ...formExpediente, sucursal_preferida: val })
                              }
                              options={opcionesSucursal}
                              searchable={false}
                            />
                          </div>
                          <div>
                            <label className="erp-label">Código Postal de Entrega</label>
                            <input
                              className="erp-input"
                              maxLength={5}
                              placeholder="Ej. 72000"
                              value={formExpediente.direccion_cp}
                              onChange={e =>
                                setFormExpediente({ ...formExpediente, direccion_cp: e.target.value })
                              }
                            />
                          </div>
                        </div>

                        <div className="erp-form-row-2">
                          <div>
                            <label className="erp-label">Calle y Número</label>
                            <input
                              className="erp-input"
                              placeholder="Calle, número exterior e interior"
                              value={formExpediente.direccion_calle}
                              onChange={e =>
                                setFormExpediente({ ...formExpediente, direccion_calle: e.target.value })
                              }
                            />
                          </div>
                          <div>
                            <label className="erp-label">Colonia / Fraccionamiento</label>
                            <input
                              className="erp-input"
                              placeholder="Colonia"
                              value={formExpediente.direccion_colonia}
                              onChange={e =>
                                setFormExpediente({ ...formExpediente, direccion_colonia: e.target.value })
                              }
                            />
                          </div>
                        </div>

                        <div>
                          <label className="erp-label">Referencias de Entrega</label>
                          <input
                            className="erp-input"
                            placeholder="Entre calles, color de fachada, horario..."
                            value={formExpediente.direccion_referencias}
                            onChange={e =>
                              setFormExpediente({
                                ...formExpediente,
                                direccion_referencias: e.target.value,
                              })
                            }
                          />
                        </div>
                      </section>

                      <section className="erp-form-section">
                        <div className="erp-form-section__head">
                          <span className="erp-form-section__num">02</span>
                          <h3 className="erp-form-section__title">Datos fiscales CFDI 4.0</h3>
                          <span className="erp-form-section__rule" aria-hidden="true" />
                          <span className={`erp-badge ${cfdiListo ? 'erp-badge--verde' : 'erp-badge--amarillo'}`}>
                            {cfdiListo ? 'Listo para autofacturar' : 'Datos incompletos'}
                          </span>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.8fr', gap: 12 }}>
                          <div>
                            <label className="erp-label">RFC</label>
                            <input
                              className="erp-input"
                              maxLength={13}
                              placeholder="XAXX010101000"
                              style={{ textTransform: 'uppercase' }}
                              value={formExpediente.rfc}
                              onChange={e =>
                                setFormExpediente({ ...formExpediente, rfc: e.target.value.toUpperCase() })
                              }
                            />
                          </div>
                          <div>
                            <label className="erp-label">Razón Social (Tal cual Constancia SAT)</label>
                            <input
                              className="erp-input"
                              placeholder="Nombre o denominación sin régimen societario"
                              style={{ textTransform: 'uppercase' }}
                              value={formExpediente.razon_social}
                              onChange={e =>
                                setFormExpediente({
                                  ...formExpediente,
                                  razon_social: e.target.value.toUpperCase(),
                                })
                              }
                            />
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr', gap: 12 }}>
                          <div>
                            <label className="erp-label">Régimen Fiscal SAT</label>
                            <ErpSelect
                              value={formExpediente.regimen_fiscal}
                              onChange={val =>
                                setFormExpediente({ ...formExpediente, regimen_fiscal: val })
                              }
                              options={REGIMENES_SAT}
                            />
                          </div>
                          <div>
                            <label className="erp-label">Uso de CFDI</label>
                            <ErpSelect
                              value={formExpediente.uso_cfdi}
                              onChange={val => setFormExpediente({ ...formExpediente, uso_cfdi: val })}
                              options={USOS_CFDI}
                              searchable={false}
                            />
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.8fr', gap: 12 }}>
                          <div>
                            <label className="erp-label">C.P. Domicilio Fiscal</label>
                            <input
                              className="erp-input"
                              maxLength={5}
                              placeholder="72000"
                              value={formExpediente.cp_fiscal}
                              onChange={e =>
                                setFormExpediente({ ...formExpediente, cp_fiscal: e.target.value })
                              }
                            />
                          </div>
                          <div>
                            <label className="erp-label">Correo para Envío de XML y PDF</label>
                            <input
                              type="email"
                              className="erp-input"
                              placeholder={formExpediente.correo}
                              value={formExpediente.correo_facturacion}
                              onChange={e =>
                                setFormExpediente({
                                  ...formExpediente,
                                  correo_facturacion: e.target.value,
                                })
                              }
                            />
                          </div>
                        </div>
                      </section>
                    </>
                  )}

                  {tabExpediente === 'actividad' && (
                    <>
                      <div className="erp-mini-stat-grid">
                        <div className="erp-mini-stat">
                          <span className="erp-mini-stat__label">Saldo a favor</span>
                          <div
                            className="erp-mini-stat__val"
                            style={{ color: saldoExp > 0 ? 'var(--erp-success-text)' : 'var(--erp-text-muted)' }}
                          >
                            {formatoMoneda(saldoExp)}
                          </div>
                        </div>
                        <div className="erp-mini-stat">
                          <span className="erp-mini-stat__label">Compras acumuladas</span>
                          <div
                            className="erp-mini-stat__val"
                            style={{ color: montoAcumExp > 0 ? 'var(--erp-text)' : 'var(--erp-text-muted)' }}
                          >
                            {formatoMoneda(montoAcumExp)}
                          </div>
                        </div>
                        <div className="erp-mini-stat">
                          <span className="erp-mini-stat__label">Listas y favoritos</span>
                          <div className="erp-mini-stat__val" style={{ fontSize: 13.5, color: 'var(--erp-uva)', marginTop: 2 }}>
                            {totalListasExp} {totalListasExp === 1 ? 'lista' : 'listas'} · {totalDulcesExp}{' '}
                            {totalDulcesExp === 1 ? 'dulce' : 'dulces'}
                          </div>
                        </div>
                        <div className="erp-mini-stat">
                          <span className="erp-mini-stat__label">Último acceso</span>
                          <div className="erp-mini-stat__val" style={{ fontSize: 12.5, fontWeight: 700, marginTop: 2 }}>
                            {formatearFecha(clienteExpediente.ultimo_acceso, true)}
                          </div>
                        </div>
                      </div>

                      <section className="erp-form-section">
                        <div className="erp-form-section__head">
                          <span className="erp-form-section__num">01</span>
                          <h3 className="erp-form-section__title">Historial de saldo a favor</h3>
                          <span className="erp-form-section__rule" aria-hidden="true" />
                          <button
                            type="button"
                            onClick={() => {
                              const ref = clienteExpediente;
                              setClienteExpediente(null);
                              setCerrandoExpediente(false);
                              abrirModalSaldo(ref);
                            }}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          >
                            <ErpIcon name="plus" size={13} />
                            <span>Registrar abono / cargo</span>
                          </button>
                        </div>

                        {(!clienteExpediente.movimientos_saldo ||
                          clienteExpediente.movimientos_saldo.length === 0) ? (
                          <div style={{ padding: 18, borderRadius: 12, border: '1px dashed var(--erp-border-strong)', background: '#FCFBFE', fontSize: 12.5, color: 'var(--erp-text-muted)', textAlign: 'center' }}>
                            Este cliente aún no registra movimientos de saldo a favor.
                          </div>
                        ) : (
                          <div style={{ display: 'grid', gap: 8, maxHeight: 200, overflowY: 'auto' }}>
                            {clienteExpediente.movimientos_saldo.map(mov => (
                              <div
                                key={mov.id_movimiento}
                                style={{
                                  padding: '10px 13px',
                                  borderRadius: 11,
                                  border: '1px solid var(--erp-border)',
                                  background: '#FFFFFF',
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: 10,
                                  fontSize: 12,
                                }}
                              >
                                <div style={{ minWidth: 0 }}>
                                  <strong style={{ color: 'var(--erp-text)' }}>{mov.motivo}</strong>
                                  {mov.folio_pedido && (
                                    <span style={{ marginLeft: 6, color: 'var(--erp-magenta)', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                                      ({mov.folio_pedido})
                                    </span>
                                  )}
                                  <div style={{ fontSize: 11, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                                    {formatearFecha(mov.created_at, true)} · {mov.registrado_por || 'SIGE Candy'}
                                  </div>
                                </div>
                                <div style={{ textAlign: 'right', fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: mov.tipo === 'abono' ? 'var(--erp-success-text)' : 'var(--erp-danger-text)', flexShrink: 0 }}>
                                  {mov.tipo === 'abono' ? '+' : '−'}
                                  {formatoMoneda(mov.monto)}
                                  <div style={{ fontSize: 10.5, color: 'var(--erp-text-muted)', fontWeight: 600 }}>
                                    Saldo: {formatoMoneda(mov.saldo_nuevo)}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>

                      <section className="erp-form-section">
                        <div className="erp-form-section__head">
                          <span className="erp-form-section__num">02</span>
                          <h3 className="erp-form-section__title">Pedidos recientes en tienda</h3>
                          <span className="erp-form-section__rule" aria-hidden="true" />
                        </div>

                        {(!clienteExpediente.pedidos_recientes ||
                          clienteExpediente.pedidos_recientes.length === 0) ? (
                          <div style={{ padding: 18, borderRadius: 12, border: '1px dashed var(--erp-border-strong)', background: '#FCFBFE', fontSize: 12.5, color: 'var(--erp-text-muted)', textAlign: 'center' }}>
                            Este cliente aún no tiene pedidos registrados.
                          </div>
                        ) : (
                          <div style={{ display: 'grid', gap: 8, maxHeight: 200, overflowY: 'auto' }}>
                            {clienteExpediente.pedidos_recientes.map(ped => (
                              <div
                                key={ped.id_pedido}
                                style={{
                                  padding: '10px 13px',
                                  borderRadius: 11,
                                  border: '1px solid var(--erp-border)',
                                  background: '#FFFFFF',
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: 10,
                                  fontSize: 12,
                                }}
                              >
                                <div style={{ minWidth: 0 }}>
                                  <strong style={{ color: 'var(--erp-uva)', fontVariantNumeric: 'tabular-nums' }}>{ped.folio}</strong>
                                  <span style={{ marginLeft: 8, color: 'var(--erp-text-2)' }}>
                                    {ped.tipo_entrega === 'pickup'
                                      ? `Recolección: ${ped.sucursal_recoleccion || '2 Norte'}`
                                      : 'Envío a domicilio'}
                                  </span>
                                  <div style={{ fontSize: 11, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                                    {formatearFecha(ped.fecha_pedido, true)} · Pago: {ped.estado_pago} · Pedido: {ped.estado_pedido}
                                  </div>
                                </div>
                                <strong style={{ fontSize: 13.5, color: 'var(--erp-text)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                                  {formatoMoneda(ped.total)}
                                </strong>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    </>
                  )}
                </div>
              </div>

              <footer className="erp-drawer__foot">
                <button
                  type="button"
                  disabled={guardandoExpediente}
                  onClick={cerrarExpediente}
                  className="erp-btn erp-btn--secundario erp-btn--pill"
                >
                  Cerrar
                </button>
                {tabExpediente !== 'actividad' && (
                  <button
                    type="submit"
                    disabled={guardandoExpediente}
                    className="erp-btn erp-btn--primario erp-btn--pill"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{guardandoExpediente ? 'Guardando...' : 'Guardar Expediente'}</span>
                  </button>
                )}
              </footer>
            </form>
          </div>
        );
      })(), document.body)}

      {/* ══════════ DRAWER 2: SALDO A FAVOR — POLÍTICA CERO EFECTIVO (PORTAL) ══════════ */}
      {clienteSaldo && typeof document !== 'undefined' && createPortal((() => {
        const saldoActualNum = Number(clienteSaldo.saldo_a_favor || 0);
        const montoIngresado = Number(formSaldo.monto || 0);
        const esMontoValido = Number.isFinite(montoIngresado) && montoIngresado > 0;
        const saldoResultante = esMontoValido
          ? formSaldo.tipo === 'abono'
            ? saldoActualNum + montoIngresado
            : saldoActualNum - montoIngresado
          : saldoActualNum;
        const cargoExcedeSaldo = formSaldo.tipo === 'cargo' && esMontoValido && montoIngresado > saldoActualNum;

        return (
          <div
            className={`erp-drawer-backdrop ${cerrandoSaldo ? 'cerrando' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="erp-drawer-saldo-titulo"
            onClick={cerrarModalSaldo}
          >
            <form
              onSubmit={aplicarMovimientoSaldo}
              onClick={e => e.stopPropagation()}
              className={`erp-drawer ${cerrandoSaldo ? 'cerrando' : ''}`}
              style={{ width: 'min(520px, 94vw)' }}
            >
              <header className="erp-drawer__head">
                <div style={{ minWidth: 0 }}>
                  <span className="erp-badge erp-badge--uva">Política cero efectivo</span>
                  <h2
                    id="erp-drawer-saldo-titulo"
                    style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '5px 0 0', lineHeight: 1.25 }}
                  >
                    Saldo a Favor
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={procesandoSaldo}
                  onClick={cerrarModalSaldo}
                  className="erp-modal__close"
                  aria-label="Cerrar panel de saldo a favor"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </header>

              <div className="erp-drawer__body">
                {/* Resumen del cliente + saldo actual */}
                <div className="erp-user-summary-card" style={{ justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                    <div className="erp-user-avatar">
                      {obtenerIniciales(clienteSaldo.nombre_completo)}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--erp-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {clienteSaldo.nombre_completo}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {clienteSaldo.correo}
                      </div>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                    <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--erp-text-muted)', letterSpacing: '0.04em', display: 'block' }}>
                      SALDO ACTUAL
                    </span>
                    <strong style={{ fontSize: 18, color: saldoActualNum > 0 ? 'var(--erp-success-text)' : 'var(--erp-text-muted)' }}>
                      {formatoMoneda(saldoActualNum)}
                    </strong>
                  </div>
                </div>

                {/* Aviso de Política Cero Efectivo */}
                <ErpAlerta variante="alerta" compacto titulo="Política cero efectivo">
                  No se realizan reembolsos en dinero físico. Toda compensación o garantía aprobada se abona de forma auditable al monedero del cliente.
                </ErpAlerta>

                {errorSaldo && (
                  <ErpAlerta variante="error" compacto titulo="No se pudo aplicar el movimiento">
                    {errorSaldo}
                  </ErpAlerta>
                )}

                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">01</span>
                    <h3 className="erp-form-section__title">Movimiento de saldo</h3>
                    <span className="erp-form-section__rule" aria-hidden="true" />
                  </div>

                  <div className="erp-form-row-2">
                    <div>
                      <label className="erp-label">Tipo de Movimiento *</label>
                      <ErpSelect
                        value={formSaldo.tipo}
                        onChange={val => setFormSaldo({ ...formSaldo, tipo: val })}
                        options={[
                          { value: 'abono', label: 'Abono (+ Saldo a Favor)' },
                          { value: 'cargo', label: 'Cargo (− Descontar Saldo)' },
                        ]}
                        searchable={false}
                      />
                    </div>
                    <div>
                      <label className="erp-label">Monto (MXN) *</label>
                      <input
                        required
                        type="number"
                        step="0.01"
                        min="0.01"
                        placeholder="0.00"
                        className="erp-input"
                        value={formSaldo.monto}
                        onChange={e => setFormSaldo({ ...formSaldo, monto: e.target.value })}
                      />
                    </div>
                  </div>

                  {/* Cálculo en vivo de Saldo resultante */}
                  <div className={`erp-saldo-preview ${cargoExcedeSaldo ? 'erp-saldo-preview--error' : ''}`}>
                    <div>
                      <span style={{ fontWeight: 600, display: 'block' }}>
                        {cargoExcedeSaldo ? 'El cargo excede el saldo disponible' : 'Saldo resultante estimado'}
                      </span>
                      <span style={{ fontSize: 11.5, opacity: 0.85 }}>
                        {formatoMoneda(saldoActualNum)} {formSaldo.tipo === 'abono' ? '+' : '−'}{' '}
                        {formatoMoneda(esMontoValido ? montoIngresado : 0)}
                      </span>
                    </div>
                    <strong
                      style={{
                        fontSize: 17,
                        color: cargoExcedeSaldo
                          ? 'var(--erp-danger-text)'
                          : saldoResultante > 0
                          ? 'var(--erp-success-text)'
                          : 'var(--erp-text-muted)',
                      }}
                    >
                      {formatoMoneda(Math.max(0, saldoResultante))}
                    </strong>
                  </div>

                  <div>
                    <label className="erp-label">Motivo del Movimiento *</label>
                    <ErpSelect
                      value={formSaldo.motivo}
                      onChange={val => setFormSaldo({ ...formSaldo, motivo: val })}
                      options={MOTIVOS_SALDO}
                      searchable={false}
                    />
                  </div>

                  <div>
                    <label className="erp-label">Folio de Pedido Relacionado (Opcional)</label>
                    <input
                      className="erp-input"
                      placeholder="Ej. CND-2026-0042"
                      value={formSaldo.folio_pedido}
                      onChange={e => setFormSaldo({ ...formSaldo, folio_pedido: e.target.value })}
                    />
                  </div>

                  <div>
                    <label className="erp-label">Detalle para Bitácora y Estado de Cuenta</label>
                    <input
                      className="erp-input"
                      placeholder="Descripción breve de la garantía, lote o bonificación..."
                      value={formSaldo.descripcion}
                      onChange={e => setFormSaldo({ ...formSaldo, descripcion: e.target.value })}
                    />
                  </div>
                </section>
              </div>

              <footer className="erp-drawer__foot">
                <button
                  type="button"
                  disabled={procesandoSaldo}
                  onClick={cerrarModalSaldo}
                  className="erp-btn erp-btn--secundario erp-btn--pill"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={procesandoSaldo || cargoExcedeSaldo}
                  className="erp-btn erp-btn--primario erp-btn--pill"
                >
                  <ErpIcon name="check" size={15} />
                  <span>{procesandoSaldo ? 'Aplicando...' : 'Confirmar movimiento'}</span>
                </button>
              </footer>
            </form>
          </div>
        );
      })(), document.body)}

      {/* ══════════ DRAWER 3: PARÁMETROS GLOBALES CANDY PLUS (PORTAL) ══════════ */}
      {modalConfigPlus && typeof document !== 'undefined' && createPortal(
        <div
          className={`erp-drawer-backdrop ${cerrandoConfigPlus ? 'cerrando' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="erp-drawer-plus-titulo"
          onClick={cerrarDrawerConfigPlus}
        >
          <form
            onSubmit={guardarReglasCandyPlus}
            onClick={e => e.stopPropagation()}
            className={`erp-drawer ${cerrandoConfigPlus ? 'cerrando' : ''}`}
            style={{ width: 'min(540px, 94vw)' }}
          >
            <header className="erp-drawer__head">
              <div style={{ minWidth: 0 }}>
                <span className="erp-badge erp-badge--uva">Programa de lealtad</span>
                <h2
                  id="erp-drawer-plus-titulo"
                  style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '5px 0 0', lineHeight: 1.25 }}
                >
                  Reglas Candy Plus
                </h2>
              </div>
              <button
                type="button"
                disabled={guardandoConfigPlus}
                onClick={cerrarDrawerConfigPlus}
                className="erp-modal__close"
                aria-label="Cerrar configuración Candy Plus"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </header>

            <div className="erp-drawer__body">
              <ErpAlerta variante="morado" compacto titulo="Beneficios automáticos Candy Plus">
                Define las metas acumuladas que los compradores deben alcanzar para <strong>desbloquear beneficios Candy Plus automáticamente</strong> al completar sus pedidos.
              </ErpAlerta>

              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">01</span>
                  <h3 className="erp-form-section__title">Metas acumuladas</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>

                <div className="erp-form-row-2">
                  <div>
                    <label className="erp-label">Meta Mínima de Pedidos *</label>
                    <input
                      required
                      type="number"
                      min="1"
                      className="erp-input"
                      value={formConfigPlus.plus_min_pedidos}
                      onChange={e =>
                        setFormConfigPlus({ ...formConfigPlus, plus_min_pedidos: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <label className="erp-label">Meta Mínima Acumulada (MXN) *</label>
                    <input
                      required
                      type="number"
                      min="0"
                      step="50"
                      className="erp-input"
                      value={formConfigPlus.plus_min_monto}
                      onChange={e =>
                        setFormConfigPlus({ ...formConfigPlus, plus_min_monto: e.target.value })
                      }
                    />
                  </div>
                </div>
              </section>

              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">02</span>
                  <h3 className="erp-form-section__title">Beneficios para miembros</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>

                <div className="erp-form-row-2">
                  <div>
                    <label className="erp-label">Descuento Adicional Plus (%)</label>
                    <input
                      type="number"
                      min="0"
                      max="50"
                      step="0.5"
                      className="erp-input"
                      value={formConfigPlus.plus_descuento_pct}
                      onChange={e =>
                        setFormConfigPlus({ ...formConfigPlus, plus_descuento_pct: e.target.value })
                      }
                    />
                  </div>
                  <div style={{ opacity: formConfigPlus.plus_envio_gratis ? 1 : 0.55, transition: 'opacity 160ms ease' }}>
                    <label className="erp-label">Compra Mínima Envío Gratis (MXN)</label>
                    <input
                      type="number"
                      min="0"
                      step="10"
                      disabled={!formConfigPlus.plus_envio_gratis}
                      className="erp-input"
                      style={!formConfigPlus.plus_envio_gratis ? { cursor: 'not-allowed' } : undefined}
                      value={formConfigPlus.plus_envio_gratis_minimo}
                      onChange={e =>
                        setFormConfigPlus({
                          ...formConfigPlus,
                          plus_envio_gratis_minimo: e.target.value,
                        })
                      }
                    />
                  </div>
                </div>

                <label className="erp-checkbox-card">
                  <input
                    type="checkbox"
                    className="erp-checkbox"
                    checked={formConfigPlus.plus_envio_gratis}
                    onChange={e =>
                      setFormConfigPlus({ ...formConfigPlus, plus_envio_gratis: e.target.checked })
                    }
                  />
                  <span>Habilitar beneficio de envío preferente / gratis para miembros Candy Plus</span>
                </label>
              </section>
            </div>

            <footer className="erp-drawer__foot">
              <button
                type="button"
                disabled={guardandoConfigPlus}
                onClick={cerrarDrawerConfigPlus}
                className="erp-btn erp-btn--secundario erp-btn--pill"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={guardandoConfigPlus}
                className="erp-btn erp-btn--primario erp-btn--pill"
              >
                <ErpIcon name="check" size={15} />
                <span>{guardandoConfigPlus ? 'Guardando...' : 'Guardar reglas'}</span>
              </button>
            </footer>
          </form>
        </div>,
        document.body
      )}

      {/* ══════════ DRAWER 4: SUSPENSIÓN / REACTIVACIÓN DE CUENTA DE CLIENTE (PORTAL) ══════════ */}
      {clienteBaja && typeof document !== 'undefined' && createPortal((() => {
        const esSuspension = Boolean(clienteBaja.activo);

        return (
          <div
            className={`erp-drawer-backdrop ${cerrandoBaja ? 'cerrando' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="erp-drawer-cliente-baja-titulo"
            onClick={cerrarDrawerBaja}
          >
            <form
              onSubmit={e => {
                e.preventDefault();
                confirmarCambioEstatus();
              }}
              onClick={e => e.stopPropagation()}
              className={`erp-drawer erp-drawer--sm ${esSuspension ? 'erp-drawer--uva' : ''} ${cerrandoBaja ? 'cerrando' : ''}`}
            >
              <header className="erp-drawer__head">
                <div style={{ minWidth: 0 }}>
                  <span className={`erp-badge ${esSuspension ? 'erp-badge--uva' : 'erp-badge--marca'}`}>
                    {esSuspension ? 'Suspensión de cuenta' : 'Reactivación de cuenta'}
                  </span>
                  <h2
                    id="erp-drawer-cliente-baja-titulo"
                    style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '5px 0 0', lineHeight: 1.25 }}
                  >
                    {esSuspension ? 'Suspender Cuenta de Cliente' : 'Reactivar Cuenta de Cliente'}
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={procesandoEstatus}
                  onClick={cerrarDrawerBaja}
                  className="erp-modal__close"
                  aria-label="Cerrar confirmación de estatus del cliente"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </header>

              <div className="erp-drawer__body">
                {/* Tarjeta resumen del cliente */}
                <div className="erp-user-summary-card">
                  <div className={`erp-user-avatar ${!esSuspension ? 'erp-user-avatar--inactivo' : ''}`}>
                    {obtenerIniciales(clienteBaja.nombre_completo)}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--erp-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {clienteBaja.nombre_completo}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 1 }}>
                      {clienteBaja.correo}
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                      <span className="erp-badge erp-badge--uva">
                        {clienteBaja.tipo_cliente === 'mayorista' ? 'Mayorista' : 'Menudeo'}
                      </span>
                      {clienteBaja.es_personal_interno && (
                        <span className="erp-badge erp-badge--marca">Cuenta dual · Personal interno</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Bloque de impacto */}
                {esSuspension ? (
                  <ErpAlerta variante="alerta" compacto titulo="Suspensión en tienda en línea">
                    Al suspender a <strong>{clienteBaja.nombre_completo}</strong>, no podrá finalizar compras en la tienda en línea hasta ser reactivado. Su historial y saldo permanecerán intactos
                    {clienteBaja.es_personal_interno
                      ? ', y su acceso interno a SIGE Candy NO se verá afectado.'
                      : ' (si esta cuenta también pertenece a personal interno, su acceso a SIGE Candy permanece intacto).'}
                  </ErpAlerta>
                ) : (
                  <ErpAlerta variante="exito" compacto titulo="Reactivación de cuenta">
                    Se restablecerá el acceso de compra en la tienda en línea para <strong>{clienteBaja.nombre_completo}</strong>, conservando su historial de pedidos y saldo a favor.
                  </ErpAlerta>
                )}

                {esSuspension && (
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <h3 className="erp-form-section__title">Motivo de suspensión</h3>
                      <span className="erp-form-section__rule" aria-hidden="true" />
                    </div>
                    <div>
                      <label className="erp-label">Motivo de suspensión (Auditoría) *</label>
                      <input
                        className="erp-input"
                        placeholder="Ej. Solicitud del titular, uso indebido de cupones..."
                        value={motivoBaja}
                        onChange={e => setMotivoBaja(e.target.value)}
                      />
                    </div>
                  </section>
                )}
              </div>

              <footer className="erp-drawer__foot">
                <button
                  type="button"
                  disabled={procesandoEstatus}
                  onClick={cerrarDrawerBaja}
                  className="erp-btn erp-btn--secundario erp-btn--pill"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={procesandoEstatus}
                  className={`erp-btn erp-btn--pill ${esSuspension ? 'erp-btn-user-confirm-baja' : 'erp-btn--primario'}`}
                >
                  <ErpIcon name="check" size={15} />
                  <span>
                    {procesandoEstatus
                      ? 'Procesando...'
                      : esSuspension
                      ? 'Confirmar suspensión'
                      : 'Confirmar reactivación'}
                  </span>
                </button>
              </footer>
            </form>
          </div>
        );
      })(), document.body)}
    </div>
  );
}
