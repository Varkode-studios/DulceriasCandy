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

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';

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
  const [mensajeExito, setMensajeExito] = useState('');

  // Filtros de Cartera
  const [busqueda, setBusqueda] = useState('');
  const [filtroSegmento, setFiltroSegmento] = useState('todos');
  const [filtroEstatus, setFiltroEstatus] = useState('todos');

  // Modal Expediente Completo
  const [clienteExpediente, setClienteExpediente] = useState(null);
  const [tabExpediente, setTabExpediente] = useState('perfil');
  const [formExpediente, setFormExpediente] = useState(FORM_EXPEDIENTE_INICIAL);
  const [guardandoExpediente, setGuardandoExpediente] = useState(false);
  const [errorExpediente, setErrorExpediente] = useState('');

  // Modal Ajuste de Saldo a Favor (Cero Efectivo)
  const [clienteSaldo, setClienteSaldo] = useState(null);
  const [formSaldo, setFormSaldo] = useState({
    tipo: 'abono',
    monto: '',
    motivo: MOTIVOS_SALDO[0].value,
    folio_pedido: '',
    descripcion: '',
  });
  const [procesandoSaldo, setProcesandoSaldo] = useState(false);
  const [errorSaldo, setErrorSaldo] = useState('');

  // Modal Suspensión / Reactivación
  const [clienteBaja, setClienteBaja] = useState(null);
  const [motivoBaja, setMotivoBaja] = useState('');
  const [procesandoEstatus, setProcesandoEstatus] = useState(false);
  const [reenviandoId, setReenviandoId] = useState(null);

  // Modal Reglas Globales Candy Plus
  const [modalConfigPlus, setModalConfigPlus] = useState(false);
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

  /**
   * Descarga desde `GET /api/admin/clientes` la cartera completa enriquecida con
   * estadísticas de pedidos, historial de movimientos de saldo, sucursales y reglas Candy Plus.
   *
   * @returns {Promise<void>}
   */
  const cargarCartera = useCallback(async () => {
    // Por qué: ceder un microtask evita advertencias de actualización síncrona de estado
    // cuando la función se invoca desde efectos de inicialización.
    await Promise.resolve();
    setCargando(true);
    setErrorGeneral('');

    try {
      const authHeaders = await obtenerHeadersAuth();
      if (!authHeaders) {
        setErrorGeneral(
          'No se detectó una sesión corporativa activa en SIGE Candy. Inicia sesión nuevamente.'
        );
        setCargando(false);
        return;
      }

      const res = await fetch('/api/admin/clientes', {
        headers: authHeaders,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo cargar la cartera de clientes.');
      }

      setClientes(data.clientes || []);
      setSucursales(data.sucursales || []);
      if (data.operador_rol) setOperadorRol(data.operador_rol);
      if (data.config_plus) {
        setConfigPlus(data.config_plus);
        setFormConfigPlus({
          plus_min_pedidos: Number(data.config_plus.plus_min_pedidos ?? 10),
          plus_min_monto: Number(data.config_plus.plus_min_monto ?? 5000),
          plus_envio_gratis: Boolean(data.config_plus.plus_envio_gratis ?? true),
          plus_envio_gratis_minimo: Number(data.config_plus.plus_envio_gratis_minimo ?? 400),
          plus_descuento_pct: Number(data.config_plus.plus_descuento_pct ?? 0),
        });
      }
    } catch (err) {
      setErrorGeneral(err.message);
    } finally {
      setCargando(false);
    }
  }, [obtenerHeadersAuth]);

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
    const timer = setTimeout(() => {
      cargarCartera();
    }, 0);
    return () => clearTimeout(timer);
  }, [cargarCartera, router]);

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

  /* ─────────── MANEJADORES DE MODALES Y OPERACIONES PATCH ─────────── */

  /**
   * Abre el modal de expediente completo precargando datos comerciales, dirección,
   * membresía Candy Plus, datos fiscales CFDI 4.0 y notas internas del cliente.
   *
   * @param {object} c Registro enriquecido del cliente.
   * @param {'perfil'|'fiscal'|'saldo'} [tabInicial='perfil'] Pestaña inicial a mostrar.
   * @returns {void}
   */
  function abrirExpediente(c, tabInicial = 'perfil') {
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

  /**
   * Abre el modal de abono/cargo de Saldo a Favor bajo la política cero efectivo (`RN_03_03`).
   *
   * @param {object} c Cliente objetivo del movimiento de saldo.
   * @returns {void}
   */
  function abrirModalSaldo(c) {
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
    setMensajeExito('');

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

      setMensajeExito(data.mensaje);
      setClienteExpediente(null);
      await cargarCartera();
    } catch (err) {
      setErrorExpediente(err.message);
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
    setMensajeExito('');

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

      setMensajeExito(data.mensaje);
      setClienteSaldo(null);
      await cargarCartera();
    } catch (err) {
      setErrorSaldo(err.message);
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
      setErrorGeneral('Indica el motivo de suspensión de la cuenta del cliente.');
      return;
    }

    setProcesandoEstatus(true);
    setErrorGeneral('');
    setMensajeExito('');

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

      setMensajeExito(data.mensaje);
      setClienteBaja(null);
      setMotivoBaja('');
      await cargarCartera();
    } catch (err) {
      setErrorGeneral(err.message);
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
    setErrorGeneral('');
    setMensajeExito('');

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

      setMensajeExito(data.mensaje);
    } catch (err) {
      setErrorGeneral(err.message);
    } finally {
      setReenviandoId(null);
    }
  }

  /**
   * Actualiza los parámetros globales del programa Candy Plus en `tbl_config_clientes`
   * (exclusivo para `admin`) mediante `PATCH /api/admin/clientes` (`accion: 'guardar_config_plus'`).
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del modal de reglas Candy Plus.
   * @returns {Promise<void>}
   */
  async function guardarReglasCandyPlus(e) {
    e.preventDefault();
    setGuardandoConfigPlus(true);
    setErrorGeneral('');
    setMensajeExito('');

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
      setMensajeExito(data.mensaje);
      setModalConfigPlus(false);
    } catch (err) {
      setErrorGeneral(err.message);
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
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* Encabezado Principal */}
      <div
        className="erp-card"
        style={{
          margin: 0,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 14,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: 10,
              background: 'var(--uva)',
              color: 'var(--amarillo)',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
            }}
          >
            <ErpIcon name="users" size={20} />
          </div>
          <div>
            <h1 style={{ fontSize: 18, fontWeight: 700, color: 'var(--texto)', margin: 0 }}>
              Cartera de Clientes — Tienda en Línea
            </h1>
            <p style={{ fontSize: 12.5, color: 'var(--texto-2)', margin: '2px 0 0' }}>
              Expediente de compradores registrados, programa Candy Plus, saldo a favor y datos de facturación CFDI 4.0.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          {operadorRol === 'admin' && (
            <button
              type="button"
              onClick={() => setModalConfigPlus(true)}
              className="erp-btn erp-btn--secundario"
            >
              <ErpIcon name="star" size={15} style={{ color: '#B45309' }} />
              <span>Reglas Candy Plus</span>
            </button>
          )}
          <button
            type="button"
            onClick={exportarCarteraCSV}
            disabled={clientesFiltrados.length === 0}
            className="erp-btn erp-btn--primario"
          >
            <ErpIcon name="download" size={15} />
            <span>Exportar Cartera CSV</span>
          </button>
        </div>
      </div>

      {/* Alertas */}
      {mensajeExito && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 10,
            background: '#ECFDF5',
            border: '1px solid #A7F3D0',
            color: '#065F46',
            fontSize: 13,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span>{mensajeExito}</span>
          <button
            type="button"
            onClick={() => setMensajeExito('')}
            style={{ background: 'none', border: 'none', color: '#065F46', fontWeight: 700, cursor: 'pointer' }}
          >
            ✕
          </button>
        </div>
      )}

      {errorGeneral && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 10,
            background: '#FDECE8',
            border: '1px solid #F7C5B8',
            color: '#C8320A',
            fontSize: 13,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontWeight: 600,
          }}
        >
          <ErpIcon name="alert" size={16} />
          <span style={{ flex: 1 }}>{errorGeneral}</span>
          <button
            type="button"
            onClick={() => setErrorGeneral('')}
            style={{ background: 'none', border: 'none', color: '#C8320A', fontWeight: 700, cursor: 'pointer' }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Tarjetas KPI Operativas */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: 14 }}>
        <div className="erp-card" style={{ margin: 0 }}>
          <small style={{ fontSize: 11.5, color: 'var(--tenue)', fontWeight: 600, textTransform: 'uppercase' }}>
            Clientes Registrados
          </small>
          <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--texto)', marginTop: 4 }}>
            {metricas.total}
          </div>
          <small style={{ fontSize: 11.5, color: 'var(--texto-2)' }}>
            {metricas.activos} activos · {metricas.mayoristas} mayorista(s)
          </small>
        </div>

        <div className="erp-card" style={{ margin: 0 }}>
          <small style={{ fontSize: 11.5, color: 'var(--tenue)', fontWeight: 600, textTransform: 'uppercase' }}>
            Cuentas Verificadas
          </small>
          <div style={{ fontSize: 26, fontWeight: 800, color: '#047857', marginTop: 4 }}>
            {metricas.cumpleRn02}
          </div>
          <small style={{ fontSize: 11.5, color: metricas.pendientesRn02 > 0 ? '#B45309' : 'var(--texto-2)' }}>
            {metricas.pendientesRn02 > 0
              ? `${metricas.pendientesRn02} pendiente(s) de correo o teléfono`
              : 'Correo y teléfono verificados'}
          </small>
        </div>

        <div className="erp-card" style={{ margin: 0 }}>
          <small style={{ fontSize: 11.5, color: 'var(--tenue)', fontWeight: 600, textTransform: 'uppercase' }}>
            Miembros Candy Plus
          </small>
          <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--marca)', marginTop: 4 }}>
            {metricas.miembrosPlus}
          </div>
          <small style={{ fontSize: 11.5, color: 'var(--texto-2)' }}>
            Meta: {configPlus.plus_min_pedidos} ped. y {formatoMoneda(configPlus.plus_min_monto)}
          </small>
        </div>

        <div className="erp-card" style={{ margin: 0 }}>
          <small style={{ fontSize: 11.5, color: 'var(--tenue)', fontWeight: 600, textTransform: 'uppercase' }}>
            Saldo a Favor Vigente
          </small>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#007A3B', marginTop: 4 }}>
            {formatoMoneda(metricas.saldoTotal)}
          </div>
          <small style={{ fontSize: 11.5, color: 'var(--texto-2)' }}>
            {metricas.conSaldo} cliente(s) con saldo · Cero efectivo
          </small>
        </div>

        <div className="erp-card" style={{ margin: 0 }}>
          <small style={{ fontSize: 11.5, color: 'var(--tenue)', fontWeight: 600, textTransform: 'uppercase' }}>
            Expediente CFDI 4.0
          </small>
          <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--uva)', marginTop: 4 }}>
            {metricas.conFiscal}
          </div>
          <small style={{ fontSize: 11.5, color: 'var(--texto-2)' }}>
            Listos para autofacturación SAT
          </small>
        </div>
      </div>

      {/* Directorio y Filtros */}
      <div className="erp-card" style={{ margin: 0 }}>
        <div className="erp-card__header" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div className="erp-card__title">
            <ErpIcon name="store" size={18} style={{ color: 'var(--marca)' }} />
            <span>Compradores de Tienda en Línea ({clientesFiltrados.length})</span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <input
              type="text"
              className="erp-input"
              style={{ width: 235, margin: 0 }}
              placeholder="Buscar nombre, correo, tel, RFC..."
              value={busqueda}
              onChange={e => setBusqueda(e.target.value)}
            />
            <ErpSelect
              value={filtroSegmento}
              onChange={setFiltroSegmento}
              options={opcionesSegmento}
              placeholder="Segmento..."
              searchable={false}
              style={{ width: 225 }}
            />
            <ErpSelect
              value={filtroEstatus}
              onChange={setFiltroEstatus}
              options={opcionesEstatus}
              placeholder="Cumplimiento..."
              searchable={false}
              style={{ width: 220 }}
            />
            <button
              type="button"
              onClick={cargarCartera}
              className="erp-btn erp-btn--secundario"
            >
              <ErpIcon name="refresh" size={14} />
              <span>Actualizar</span>
            </button>
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr
                style={{
                  borderBottom: '1px solid var(--linea)',
                  textAlign: 'left',
                  color: 'var(--tenue)',
                  fontSize: 11.5,
                  textTransform: 'uppercase',
                }}
              >
                <th style={{ padding: '12px 10px' }}>Cliente / Contacto</th>
                <th style={{ padding: '12px 10px' }}>Segmento / Candy Plus</th>
                <th style={{ padding: '12px 10px' }}>Verificación y CFDI</th>
                <th style={{ padding: '12px 10px' }}>Compras y Saldo a Favor</th>
                <th style={{ padding: '12px 10px' }}>Estatus / Alta</th>
                <th style={{ padding: '12px 10px', textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={6} style={{ padding: 36, textAlign: 'center', color: 'var(--tenue)' }}>
                    Cargando cartera de clientes de la tienda en línea...
                  </td>
                </tr>
              ) : clientesFiltrados.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 36, textAlign: 'center', color: 'var(--tenue)' }}>
                    No se encontraron clientes registrados con los filtros seleccionados.
                  </td>
                </tr>
              ) : (
                clientesFiltrados.map(c => {
                  const telDigitos = String(c.telefono || '').replace(/\D/g, '');
                  const pedidosVal = Number(c.estadisticas?.pedidos_validos || 0);
                  const montoAcum = Number(c.estadisticas?.monto_acumulado || 0);
                  const saldo = Number(c.saldo_a_favor || 0);

                  return (
                    <tr
                      key={c.id_cliente}
                      style={{
                        borderBottom: '1px solid var(--linea)',
                        opacity: c.activo ? 1 : 0.65,
                      }}
                    >
                      {/* Cliente / Contacto */}
                      <td style={{ padding: '12px 10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div
                            style={{
                              width: 36,
                              height: 36,
                              borderRadius: 9,
                              background: !c.activo
                                ? '#94A3B8'
                                : c.es_miembro_plus
                                ? 'linear-gradient(135deg, var(--marca) 0%, var(--uva) 100%)'
                                : 'var(--uva)',
                              color: c.es_miembro_plus ? '#FEDD00' : '#FFFFFF',
                              display: 'grid',
                              placeItems: 'center',
                              fontWeight: 800,
                              fontSize: 13,
                              flexShrink: 0,
                            }}
                          >
                            {c.nombre_completo?.charAt(0).toUpperCase() || '?'}
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, color: 'var(--texto)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span>{c.nombre_completo}</span>
                              {c.nombre_negocio && (
                                <span
                                  style={{
                                    fontSize: 10.5,
                                    padding: '1px 7px',
                                    borderRadius: 999,
                                    background: '#F3EEFA',
                                    color: 'var(--uva)',
                                    fontWeight: 700,
                                  }}
                                >
                                  {c.nombre_negocio}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--tenue)', marginTop: 1 }}>
                              {c.correo}
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--texto-2)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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
                                    background: '#E8F7EF',
                                    padding: '1px 6px',
                                    borderRadius: 999,
                                  }}
                                  title="Contactar cliente por WhatsApp"
                                >
                                  WhatsApp ↗
                                </a>
                              )}
                              {c.acepta_promos_wa && (
                                <span style={{ fontSize: 10, color: '#047857', fontWeight: 700 }}>
                                  · Promos OK
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Segmento / Candy Plus */}
                      <td style={{ padding: '12px 10px' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '3px 9px',
                              borderRadius: 999,
                              fontSize: 11,
                              fontWeight: 700,
                              background:
                                c.tipo_cliente === 'mayorista'
                                  ? 'rgba(37, 99, 235, 0.12)'
                                  : 'rgba(59, 13, 84, 0.09)',
                              color: c.tipo_cliente === 'mayorista' ? '#1D4ED8' : 'var(--uva)',
                            }}
                          >
                            {c.tipo_cliente === 'mayorista' ? 'Mayorista' : 'Menudeo'}
                          </span>

                          {c.es_miembro_plus && (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '3px 9px',
                                borderRadius: 999,
                                fontSize: 11,
                                fontWeight: 800,
                                background: '#FFF8D6',
                                color: '#9A6B00',
                                border: '1px solid #FDE68A',
                              }}
                            >
                              ★ Candy Plus
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--tenue)', marginTop: 4 }}>
                          {c.sucursal_preferida
                            ? `Pickup: ${c.sucursal_preferida}`
                            : c.direccion_completa
                            ? `Envío C.P. ${c.direccion_cp}`
                            : 'Sin entrega guardada'}
                        </div>
                      </td>

                      {/* Verificación y CFDI 4.0 */}
                      <td style={{ padding: '12px 10px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                          {c.cumple_rn02 ? (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                padding: '3px 9px',
                                borderRadius: 999,
                                fontSize: 11,
                                fontWeight: 700,
                                background: '#E8F7EF',
                                color: '#007A3B',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              <ErpIcon name="check" size={11} />
                              Verificado
                            </span>
                          ) : (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                padding: '3px 9px',
                                borderRadius: 999,
                                fontSize: 11,
                                fontWeight: 700,
                                background: '#FEF3C7',
                                color: '#92400E',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              <ErpIcon name="clock" size={11} />
                              {!c.email_confirmado ? 'Correo sin confirmar' : 'Falta teléfono'}
                            </span>
                          )}

                          <span style={{ fontSize: 11, color: c.fiscal_completo ? 'var(--uva)' : 'var(--tenue)', fontWeight: c.fiscal_completo ? 700 : 500 }}>
                            {c.fiscal_completo ? `CFDI 4.0 · ${c.rfc}` : 'CFDI: Sin captura'}
                          </span>
                        </div>
                      </td>

                      {/* Compras y Saldo a Favor */}
                      <td style={{ padding: '12px 10px' }}>
                        <div style={{ fontWeight: 700, color: 'var(--texto)' }}>
                          {pedidosVal} pedido(s) · {formatoMoneda(montoAcum)}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 3, flexWrap: 'wrap' }}>
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 800,
                              color: saldo > 0 ? '#007A3B' : 'var(--tenue)',
                              background: saldo > 0 ? '#E8F7EF' : 'transparent',
                              padding: saldo > 0 ? '1px 7px' : 0,
                              borderRadius: 999,
                            }}
                          >
                            Saldo: {formatoMoneda(saldo)}
                          </span>
                          <span style={{ fontSize: 11, color: 'var(--tenue)' }}>
                            · ♥ {c.estadisticas?.total_items_guardados || 0} guardados
                          </span>
                        </div>
                      </td>

                      {/* Estatus / Alta */}
                      <td style={{ padding: '12px 10px' }}>
                        {c.activo ? (
                          <span className="erp-badge erp-badge--verde">
                            <span className="erp-badge__dot" />
                            Activo
                          </span>
                        ) : (
                          <div>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '3px 9px',
                                borderRadius: 999,
                                fontSize: 11,
                                fontWeight: 700,
                                background: '#FDECE8',
                                color: '#C8320A',
                              }}
                            >
                              Suspendido
                            </span>
                            {c.motivo_baja && (
                              <div style={{ fontSize: 10.5, color: 'var(--tenue)', marginTop: 2, maxWidth: 150 }}>
                                {c.motivo_baja}
                              </div>
                            )}
                          </div>
                        )}
                        <div style={{ fontSize: 11, color: 'var(--tenue)', marginTop: 4 }}>
                          Alta: {formatearFecha(c.fecha_registro)}
                        </div>
                      </td>

                      {/* Acciones */}
                      <td style={{ padding: '12px 10px', textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          {c.activo && !c.email_confirmado && (
                            <button
                              type="button"
                              disabled={reenviandoId === c.id_cliente}
                              onClick={() => reenviarCorreoConfirmacion(c)}
                              className="erp-btn erp-btn--secundario"
                              style={{ padding: '5px 9px', fontSize: 11.5 }}
                              title="Reenviar enlace de confirmación de cuenta web"
                            >
                              <ErpIcon name="mail" size={13} />
                              <span>{reenviandoId === c.id_cliente ? 'Enviando...' : 'Reenviar'}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => abrirExpediente(c, 'perfil')}
                            className="erp-btn erp-btn--secundario"
                            style={{ padding: '5px 10px', fontSize: 11.5 }}
                          >
                            Expediente
                          </button>

                          <button
                            type="button"
                            onClick={() => abrirModalSaldo(c)}
                            className="erp-btn erp-btn--secundario"
                            style={{
                              padding: '5px 10px',
                              fontSize: 11.5,
                              color: 'var(--uva)',
                              borderColor: 'var(--linea-2)',
                            }}
                            title="Abonar o ajustar Saldo a Favor (Política Cero Efectivo)"
                          >
                            <ErpIcon name="wallet" size={13} />
                            <span>Saldo</span>
                          </button>

                          {operadorRol === 'admin' && (
                            <button
                              type="button"
                              onClick={() => {
                                setClienteBaja(c);
                                setMotivoBaja('');
                              }}
                              className="erp-btn erp-btn--secundario"
                              style={{
                                padding: '5px 10px',
                                fontSize: 11.5,
                                color: c.activo ? '#C8320A' : '#007A3B',
                                borderColor: c.activo ? '#F7C5B8' : '#A7F3D0',
                              }}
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
      </div>

      {/* ══════════ MODAL 1: EXPEDIENTE INTEGRAL DEL CLIENTE ══════════ */}
      {clienteExpediente && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(24, 10, 34, 0.56)',
            backdropFilter: 'blur(4px)',
            zIndex: 105,
            display: 'grid',
            placeItems: 'center',
            padding: 16,
          }}
          onClick={() => setClienteExpediente(null)}
        >
          <form
            onSubmit={guardarExpediente}
            onClick={e => e.stopPropagation()}
            className="erp-card"
            style={{
              width: 'min(720px, 100%)',
              maxHeight: '90vh',
              overflowY: 'auto',
              margin: 0,
            }}
          >
            <div className="erp-card__header">
              <div className="erp-card__title">
                <ErpIcon name="users" size={18} style={{ color: 'var(--marca)' }} />
                <span>Expediente de Cliente · {clienteExpediente.nombre_completo}</span>
              </div>
              <button type="button" onClick={() => setClienteExpediente(null)} className="cerrar">
                ✕
              </button>
            </div>

            <div className="erp-segmented" style={{ marginBottom: 16, flexWrap: 'wrap' }}>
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

            {errorExpediente && (
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 8,
                  background: '#FDECE8',
                  border: '1px solid #F7C5B8',
                  color: '#C8320A',
                  fontSize: 12.5,
                  fontWeight: 600,
                  marginBottom: 14,
                }}
              >
                {errorExpediente}
              </div>
            )}

            {tabExpediente === 'perfil' && (
              <div style={{ display: 'grid', gap: 14 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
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
                    <input
                      disabled
                      className="erp-input"
                      style={{ opacity: 0.75, cursor: 'not-allowed' }}
                      value={formExpediente.correo}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                  <div>
                    <label className="erp-label">Teléfono Celular / WhatsApp</label>
                    <input
                      className="erp-input"
                      placeholder="10 dígitos (ej. 2221234567)"
                      maxLength={15}
                      value={formExpediente.telefono}
                      onChange={e =>
                        setFormExpediente({ ...formExpediente, telefono: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <label className="erp-label">Segmento Comercial</label>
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
                    <label className="erp-label">Nombre del Negocio / Dulcería</label>
                    <input
                      className="erp-input"
                      placeholder="Opcional (para mayoristas)"
                      value={formExpediente.nombre_negocio}
                      onChange={e =>
                        setFormExpediente({ ...formExpediente, nombre_negocio: e.target.value })
                      }
                    />
                  </div>
                </div>

                {/* Bloque de Lealtad Candy Plus */}
                <div
                  style={{
                    padding: '13px 15px',
                    borderRadius: 12,
                    background: '#FCF9FE',
                    border: '1px solid var(--linea)',
                    display: 'grid',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <div>
                      <b style={{ fontSize: 13.5, color: 'var(--uva)' }}>
                        Programa de Lealtad Candy Plus
                      </b>
                      <div style={{ fontSize: 12, color: 'var(--texto-2)', marginTop: 2 }}>
                        Avance histórico: <b>{clienteExpediente.estadisticas?.pedidos_validos || 0}</b> / {configPlus.plus_min_pedidos} pedidos ·{' '}
                        <b>{formatoMoneda(clienteExpediente.estadisticas?.monto_acumulado || 0)}</b> / {formatoMoneda(configPlus.plus_min_monto)}
                      </div>
                    </div>

                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: 'var(--texto)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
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
                  </div>

                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--texto-2)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={formExpediente.acepta_promos_wa}
                      onChange={e =>
                        setFormExpediente({ ...formExpediente, acepta_promos_wa: e.target.checked })
                      }
                    />
                    <span>Cliente autoriza avisos y promociones exclusivas por WhatsApp</span>
                  </label>
                </div>

                <div>
                  <label className="erp-label">Notas Internas SIGE Candy / CRM</label>
                  <textarea
                    rows={3}
                    className="erp-input"
                    style={{ resize: 'vertical' }}
                    placeholder="Observaciones para asesores CRM, preferencias de compra mayoreo o acuerdos..."
                    value={formExpediente.notas_erp}
                    onChange={e =>
                      setFormExpediente({ ...formExpediente, notas_erp: e.target.value })
                    }
                  />
                </div>
              </div>
            )}

            {tabExpediente === 'logistica_cfdi' && (
              <div style={{ display: 'grid', gap: 14 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--uva)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  1. Entrega a Domicilio y Click & Collect
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label className="erp-label">Sucursal Preferida Click & Collect</label>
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

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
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

                <div
                  style={{
                    borderTop: '1px solid var(--linea)',
                    paddingTop: 12,
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: 'var(--uva)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  2. Datos Fiscales para Autofacturación CFDI 4.0
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 12 }}>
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

                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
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

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 12 }}>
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
              </div>
            )}

            {tabExpediente === 'actividad' && (
              <div style={{ display: 'grid', gap: 14 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                  <div style={{ padding: 12, borderRadius: 10, background: '#FAF7FC', border: '1px solid var(--linea)' }}>
                    <small style={{ fontSize: 11, color: 'var(--tenue)', fontWeight: 700 }}>SALDO A FAVOR</small>
                    <div style={{ fontSize: 18, fontWeight: 800, color: '#007A3B', marginTop: 2 }}>
                      {formatoMoneda(clienteExpediente.saldo_a_favor)}
                    </div>
                  </div>
                  <div style={{ padding: 12, borderRadius: 10, background: '#FAF7FC', border: '1px solid var(--linea)' }}>
                    <small style={{ fontSize: 11, color: 'var(--tenue)', fontWeight: 700 }}>COMPRAS ACUMULADAS</small>
                    <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--texto)', marginTop: 2 }}>
                      {formatoMoneda(clienteExpediente.estadisticas?.monto_acumulado || 0)}
                    </div>
                  </div>
                  <div style={{ padding: 12, borderRadius: 10, background: '#FAF7FC', border: '1px solid var(--linea)' }}>
                    <small style={{ fontSize: 11, color: 'var(--tenue)', fontWeight: 700 }}>LISTAS / FAVORITOS</small>
                    <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--uva)', marginTop: 2 }}>
                      {clienteExpediente.estadisticas?.total_listas || 0} lista(s) · {clienteExpediente.estadisticas?.total_items_guardados || 0} dulces
                    </div>
                  </div>
                  <div style={{ padding: 12, borderRadius: 10, background: '#FAF7FC', border: '1px solid var(--linea)' }}>
                    <small style={{ fontSize: 11, color: 'var(--tenue)', fontWeight: 700 }}>ÚLTIMO ACCESO</small>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--texto)', marginTop: 5 }}>
                      {formatearFecha(clienteExpediente.ultimo_acceso, true)}
                    </div>
                  </div>
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <b style={{ fontSize: 13, color: 'var(--uva)' }}>Historial de Movimientos de Saldo a Favor</b>
                    <button
                      type="button"
                      onClick={() => {
                        const ref = clienteExpediente;
                        setClienteExpediente(null);
                        abrirModalSaldo(ref);
                      }}
                      className="erp-btn erp-btn--secundario"
                      style={{ padding: '5px 10px', fontSize: 11.5 }}
                    >
                      <ErpIcon name="plus" size={13} />
                      <span>Registrar abono / cargo</span>
                    </button>
                  </div>

                  {(!clienteExpediente.movimientos_saldo ||
                    clienteExpediente.movimientos_saldo.length === 0) ? (
                    <div style={{ padding: 16, borderRadius: 10, border: '1px dashed var(--linea-2)', fontSize: 12.5, color: 'var(--tenue)', textAlign: 'center' }}>
                      Este cliente aún no registra movimientos de saldo a favor.
                    </div>
                  ) : (
                    <div style={{ display: 'grid', gap: 6, maxHeight: 170, overflowY: 'auto' }}>
                      {clienteExpediente.movimientos_saldo.map(mov => (
                        <div
                          key={mov.id_movimiento}
                          style={{
                            padding: '8px 12px',
                            borderRadius: 9,
                            border: '1px solid var(--linea)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            fontSize: 12,
                          }}
                        >
                          <div>
                            <b style={{ color: 'var(--texto)' }}>{mov.motivo}</b>
                            {mov.folio_pedido && (
                              <span style={{ marginLeft: 6, color: 'var(--marca)', fontWeight: 700 }}>
                                ({mov.folio_pedido})
                              </span>
                            )}
                            <div style={{ fontSize: 11, color: 'var(--tenue)' }}>
                              {formatearFecha(mov.created_at, true)} · {mov.registrado_por || 'SIGE Candy'}
                            </div>
                          </div>
                          <div style={{ textAlign: 'right', fontWeight: 800, color: mov.tipo === 'abono' ? '#007A3B' : '#C8320A' }}>
                            {mov.tipo === 'abono' ? '+' : '−'}
                            {formatoMoneda(mov.monto)}
                            <div style={{ fontSize: 10.5, color: 'var(--tenue)', fontWeight: 600 }}>
                              Saldo: {formatoMoneda(mov.saldo_nuevo)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <b style={{ display: 'block', fontSize: 13, color: 'var(--uva)', marginBottom: 8 }}>
                    Pedidos Recientes en Tienda Web
                  </b>
                  {(!clienteExpediente.pedidos_recientes ||
                    clienteExpediente.pedidos_recientes.length === 0) ? (
                    <div style={{ padding: 16, borderRadius: 10, border: '1px dashed var(--linea-2)', fontSize: 12.5, color: 'var(--tenue)', textAlign: 'center' }}>
                      El cliente aún no tiene pedidos registrados en tbl_pedidos.
                    </div>
                  ) : (
                    <div style={{ display: 'grid', gap: 6, maxHeight: 170, overflowY: 'auto' }}>
                      {clienteExpediente.pedidos_recientes.map(ped => (
                        <div
                          key={ped.id_pedido}
                          style={{
                            padding: '8px 12px',
                            borderRadius: 9,
                            border: '1px solid var(--linea)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            fontSize: 12,
                          }}
                        >
                          <div>
                            <b style={{ fontFamily: 'monospace', color: 'var(--uva)' }}>{ped.folio}</b>
                            <span style={{ marginLeft: 8, color: 'var(--texto-2)' }}>
                              {ped.tipo_entrega === 'pickup'
                                ? `Pickup: ${ped.sucursal_recoleccion || '2 Norte'}`
                                : 'Envío a domicilio'}
                            </span>
                            <div style={{ fontSize: 11, color: 'var(--tenue)' }}>
                              {formatearFecha(ped.fecha_pedido, true)} · Pago: {ped.estado_pago} · Pedido: {ped.estado_pedido}
                            </div>
                          </div>
                          <b style={{ fontSize: 13, color: 'var(--texto)' }}>
                            {formatoMoneda(ped.total)}
                          </b>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 10,
                marginTop: 20,
                paddingTop: 14,
                borderTop: '1px solid var(--linea)',
              }}
            >
              <button
                type="button"
                onClick={() => setClienteExpediente(null)}
                className="erp-btn erp-btn--secundario"
              >
                Cerrar
              </button>
              {tabExpediente !== 'actividad' && (
                <button
                  type="submit"
                  disabled={guardandoExpediente}
                  className="erp-btn erp-btn--primario"
                >
                  <ErpIcon name="check" size={16} />
                  <span>{guardandoExpediente ? 'Guardando...' : 'Guardar Expediente'}</span>
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* ══════════ MODAL 2: SALDO A FAVOR — POLÍTICA CERO EFECTIVO ══════════ */}
      {clienteSaldo && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(24, 10, 34, 0.56)',
            backdropFilter: 'blur(4px)',
            zIndex: 106,
            display: 'grid',
            placeItems: 'center',
            padding: 16,
          }}
          onClick={() => setClienteSaldo(null)}
        >
          <form
            onSubmit={aplicarMovimientoSaldo}
            onClick={e => e.stopPropagation()}
            className="erp-card"
            style={{ width: 'min(500px, 100%)', margin: 0 }}
          >
            <div className="erp-card__header">
              <div className="erp-card__title">
                <ErpIcon name="wallet" size={18} style={{ color: '#007A3B' }} />
                <span>Saldo a Favor · Política Cero Efectivo</span>
              </div>
              <button type="button" onClick={() => setClienteSaldo(null)} className="cerrar">
                ✕
              </button>
            </div>

            <div
              style={{
                padding: '10px 13px',
                borderRadius: 10,
                background: '#FAF7FC',
                border: '1px solid var(--linea)',
                marginBottom: 14,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div>
                <b style={{ fontSize: 13, color: 'var(--texto)', display: 'block' }}>
                  {clienteSaldo.nombre_completo}
                </b>
                <small style={{ fontSize: 11.5, color: 'var(--tenue)' }}>{clienteSaldo.correo}</small>
              </div>
              <div style={{ textAlign: 'right' }}>
                <small style={{ fontSize: 10.5, color: 'var(--tenue)', fontWeight: 700, display: 'block' }}>
                  SALDO ACTUAL
                </small>
                <b style={{ fontSize: 17, color: '#007A3B' }}>
                  {formatoMoneda(clienteSaldo.saldo_a_favor)}
                </b>
              </div>
            </div>

            {errorSaldo && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: '#FDECE8',
                  border: '1px solid #F7C5B8',
                  color: '#C8320A',
                  fontSize: 12.5,
                  fontWeight: 600,
                  marginBottom: 12,
                }}
              >
                {errorSaldo}
              </div>
            )}

            <div style={{ display: 'grid', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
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
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 10,
                marginTop: 18,
                paddingTop: 14,
                borderTop: '1px solid var(--linea)',
              }}
            >
              <button
                type="button"
                onClick={() => setClienteSaldo(null)}
                className="erp-btn erp-btn--secundario"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={procesandoSaldo}
                className="erp-btn erp-btn--primario"
              >
                <ErpIcon name="check" size={16} />
                <span>{procesandoSaldo ? 'Aplicando...' : 'Confirmar Movimiento'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ══════════ MODAL 3: SUSPENSIÓN / REACTIVACIÓN DE CUENTA WEB ══════════ */}
      {clienteBaja && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(24, 10, 34, 0.56)',
            backdropFilter: 'blur(4px)',
            zIndex: 107,
            display: 'grid',
            placeItems: 'center',
            padding: 16,
          }}
          onClick={() => setClienteBaja(null)}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="erp-card"
            style={{ width: 'min(460px, 100%)', margin: 0 }}
          >
            <div className="erp-card__header">
              <div className="erp-card__title">
                <ErpIcon
                  name={clienteBaja.activo ? 'alert' : 'check'}
                  size={18}
                  style={{ color: clienteBaja.activo ? '#C8320A' : '#007A3B' }}
                />
                <span>
                  {clienteBaja.activo ? 'Suspender Cuenta de Cliente' : 'Reactivar Cuenta de Cliente'}
                </span>
              </div>
              <button type="button" onClick={() => setClienteBaja(null)} className="cerrar">
                ✕
              </button>
            </div>

            <p style={{ fontSize: 13, color: 'var(--texto-2)', lineHeight: 1.5, margin: '0 0 14px' }}>
              {clienteBaja.activo
                ? `Al suspender a ${clienteBaja.nombre_completo} (${clienteBaja.correo}), no podrá finalizar compras en la tienda en línea hasta ser reactivado.`
                : `Se restaurará el acceso de compra en línea para ${clienteBaja.nombre_completo} conservando su historial y saldo a favor.`}
            </p>

            {clienteBaja.activo && (
              <div style={{ marginBottom: 16 }}>
                <label className="erp-label">Motivo de suspensión (Auditoría) *</label>
                <input
                  className="erp-input"
                  placeholder="Ej. Solicitud del titular, uso indebido de cupones..."
                  value={motivoBaja}
                  onChange={e => setMotivoBaja(e.target.value)}
                />
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                onClick={() => setClienteBaja(null)}
                className="erp-btn erp-btn--secundario"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={procesandoEstatus}
                onClick={confirmarCambioEstatus}
                className="erp-btn erp-btn--primario"
                style={{
                  background: clienteBaja.activo ? '#C8320A' : '#007A3B',
                  borderColor: clienteBaja.activo ? '#C8320A' : '#007A3B',
                }}
              >
                <span>
                  {procesandoEstatus
                    ? 'Procesando...'
                    : clienteBaja.activo
                    ? 'Confirmar Suspensión'
                    : 'Confirmar Reactivación'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════ MODAL 4: PARÁMETROS GLOBALES CANDY PLUS ══════════ */}
      {modalConfigPlus && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(24, 10, 34, 0.56)',
            backdropFilter: 'blur(4px)',
            zIndex: 108,
            display: 'grid',
            placeItems: 'center',
            padding: 16,
          }}
          onClick={() => setModalConfigPlus(false)}
        >
          <form
            onSubmit={guardarReglasCandyPlus}
            onClick={e => e.stopPropagation()}
            className="erp-card"
            style={{ width: 'min(490px, 100%)', margin: 0 }}
          >
            <div className="erp-card__header">
              <div className="erp-card__title">
                <ErpIcon name="star" size={18} style={{ color: '#B45309' }} />
                <span>Parámetros Globales · Candy Plus</span>
              </div>
              <button type="button" onClick={() => setModalConfigPlus(false)} className="cerrar">
                ✕
              </button>
            </div>

            <p style={{ fontSize: 12.5, color: 'var(--texto-2)', margin: '0 0 14px', lineHeight: 1.45 }}>
              Define las metas acumuladas que los compradores de la tienda en línea deben alcanzar para desbloquear beneficios Candy Plus automáticamente.
            </p>

            <div style={{ display: 'grid', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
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

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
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
                <div>
                  <label className="erp-label">Compra Mínima Envío Gratis (MXN)</label>
                  <input
                    type="number"
                    min="0"
                    step="10"
                    className="erp-input"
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

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 600, color: 'var(--texto)', cursor: 'pointer', marginTop: 4 }}>
                <input
                  type="checkbox"
                  checked={formConfigPlus.plus_envio_gratis}
                  onChange={e =>
                    setFormConfigPlus({ ...formConfigPlus, plus_envio_gratis: e.target.checked })
                  }
                />
                <span>Habilitar beneficio de envío preferente / gratis para miembros Candy Plus</span>
              </label>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 10,
                marginTop: 18,
                paddingTop: 14,
                borderTop: '1px solid var(--linea)',
              }}
            >
              <button
                type="button"
                onClick={() => setModalConfigPlus(false)}
                className="erp-btn erp-btn--secundario"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={guardandoConfigPlus}
                className="erp-btn erp-btn--primario"
              >
                <ErpIcon name="check" size={16} />
                <span>{guardandoConfigPlus ? 'Guardando...' : 'Guardar Reglas'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
