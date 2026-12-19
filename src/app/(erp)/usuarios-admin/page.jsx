'use client';

/**
 * @module src/app/(erp)/usuarios-admin/page.jsx
 * @description Módulo de administración de usuarios internos y control de acceso por roles
 * (RBAC) de SIGE Candy (`RN_S01`).
 *
 * Separación estricta de cuentas y seguridad:
 * - Gestiona **únicamente** al personal interno almacenado en `tbl_perfiles_usuarios`
 *   con los 4 roles válidos (`admin`, `almacen_2norte`, `asesor_crm`, `cajero_sucursal`).
 *   Los compradores de la tienda en línea se administran por separado en `/clientes-admin` (`tbl_clientes`).
 * - Acceso exclusivo para el rol `admin`: en cliente redirige a `/dashboard` a otros roles y
 *   todas las operaciones sensibles pasan por el API Route privilegiado `/api/admin/usuarios`.
 *
 * Operaciones soportadas vía `/api/admin/usuarios`:
 * - `GET`: listado enriquecido con estado de verificación de correo (`auth.users`), sucursales
 *   (`tbl_sucursales_pickup`) e ID del administrador en sesión.
 * - `POST`: alta de colaborador con envío automático de correo de invitación/activación.
 * - `PATCH` (`accion: 'editar'`): actualización de datos, rol, sucursal y cambio seguro de
 *   correo con confirmación por enlace (sincronizado mediante trigger `trg_sync_email_perfil_usuario`).
 * - `PATCH` (`accion: 'cambiar_estatus'`): baja lógica con motivo y bloqueo `ban_duration` en
 *   Supabase Auth o reactivación conservando historial de auditoría.
 * - `PATCH` (`accion: 'reenviar_verificacion'`): reenvío de activación o confirmación de correo.
 */

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { notificarExito, notificarError } from '@/lib/erp/notificaciones';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';

/* ─────────── CATÁLOGO DE ROLES RBAC Y CONSTANTES ─────────── */

/**
 * Definición oficial de los 5 roles internos autorizados en SIGE Candy (`RN_S01`)
 * junto con su código corto y estilos de insignia.
 */
const ROLES_SIGE = [
  {
    value: 'admin',
    label: 'Dirección / Administrador',
    codigo: 'ADMIN',
    bg: 'rgba(91, 33, 182, 0.12)',
    color: '#5B21B6',
  },
  {
    value: 'marketing',
    label: 'Marketing y Publicidad',
    codigo: 'MARKETING',
    bg: 'rgba(236, 0, 140, 0.12)',
    color: '#BE185D',
  },
  {
    value: 'almacen_2norte',
    label: 'Jefe de Almacén 2 Norte',
    codigo: 'ALMACÉN',
    bg: 'rgba(217, 119, 6, 0.14)',
    color: '#B45309',
  },
  {
    value: 'asesor_crm',
    label: 'Ejecutivo Comercial CRM',
    codigo: 'CRM',
    bg: 'rgba(37, 99, 235, 0.12)',
    color: '#1D4ED8',
  },
  {
    value: 'cajero_sucursal',
    label: 'Operador Punto de Venta',
    codigo: 'SUCURSAL',
    bg: 'rgba(5, 150, 105, 0.12)',
    color: '#047857',
  },
];

const SUCURSALES_FALLBACK = [
  'Sucursal 2 Norte',
  'Corporativo 11 Sur',
  'Central de Abasto',
  'Centro Histórico',
];

const FORM_INICIAL = {
  id_usuario: null,
  nombre_completo: '',
  email: '',
  email_original: '',
  telefono: '',
  rol: 'cajero_sucursal',
  sucursal_asignada: '',
};

/* ─────────── COMPONENTE PRINCIPAL DE GESTIÓN DE USUARIOS ─────────── */

/**
 * Pantalla de gestión RBAC de personal interno de SIGE Candy (exclusiva para `admin`).
 * Incluye KPIs de personal, barra de filtros `.erp-workbar`, directorio en tabla `.erp-tabla`
 * con estado de activación por correo y 3 paneles laterales (drawers vía `createPortal`)
 * para alta, edición y baja lógica/reactivación.
 *
 * @returns {JSX.Element} Interfaz administrativa de usuarios internos.
 */
export default function UsuariosAdminPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [usuarios, setUsuarios] = useState([]);
  const [sucursales, setSucursales] = useState([]);
  const [adminActualId, setAdminActualId] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [errorGeneral, setErrorGeneral] = useState('');

  // Filtros
  const [busqueda, setBusqueda] = useState('');
  const [filtroRol, setFiltroRol] = useState('todos');
  const [filtroEstatus, setFiltroEstatus] = useState('todos');

  // Drawer de Alta / Edición
  const [modalAbierto, setModalAbierto] = useState(false);
  const [cerrandoDrawerForm, setCerrandoDrawerForm] = useState(false);
  const [modoEdicion, setModoEdicion] = useState(false);
  const [form, setForm] = useState(FORM_INICIAL);
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');

  // Drawer de Baja / Reactivación
  const [usuarioBaja, setUsuarioBaja] = useState(null);
  const [cerrandoDrawerEstatus, setCerrandoDrawerEstatus] = useState(false);
  const [motivoBaja, setMotivoBaja] = useState('');
  const [procesandoEstatus, setProcesandoEstatus] = useState(false);
  const [reenviandoId, setReenviandoId] = useState(null);

  /* ─────────── AUTENTICACIÓN DE PETICIONES Y CARGA DE DATOS ─────────── */

  /**
   * Construye los encabezados de autorización para consumir `/api/admin/usuarios`.
   * Prioriza el token Bearer de Supabase Auth y, en sesiones de demostración local
   * sin JWT de Auth, envía el encabezado `x-erp-demo-admin`.
   *
   * @returns {Promise<Record<string, string>|null>} Encabezados de autenticación o `null` si no hay sesión.
   */
  async function obtenerHeadersAuth() {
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
  }

  /**
   * Obtiene el directorio de colaboradores internos, sucursales activas y el identificador
   * del administrador actual desde `GET /api/admin/usuarios`.
   *
   * @returns {Promise<void>}
   */
  async function cargarDatos() {
    setCargando(true);
    setErrorGeneral('');

    try {
      const authHeaders = await obtenerHeadersAuth();
      if (!authHeaders) {
        setErrorGeneral(
          'No se detectó una sesión activa de Administrador. Vuelve a iniciar sesión.'
        );
        setCargando(false);
        return;
      }

      const res = await fetch('/api/admin/usuarios', {
        headers: authHeaders,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudieron cargar los usuarios de SIGE Candy.');
      }

      setUsuarios(data.usuarios || []);
      setSucursales(data.sucursales || []);
      setAdminActualId(data.admin_actual_id || null);
    } catch (err) {
      setErrorGeneral(err.message);
      notificarError('Error al cargar usuarios', err.message);
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    const sesionGuardada = localStorage.getItem('candy_erp_sesion');
    if (sesionGuardada) {
      try {
        const parsed = JSON.parse(sesionGuardada);
        if (parsed.rol !== 'admin') {
          router.replace('/dashboard');
          return;
        }
      } catch {
        router.replace('/login');
        return;
      }
    }

    const rafCarga = requestAnimationFrame(() => {
      cargarDatos();
    });
    return () => cancelAnimationFrame(rafCarga);
  }, []);

  /* ─────────── OPCIONES DE SELECTORES, FILTRADO Y KPIs ─────────── */

  // Opciones para ErpSelect
  const opcionesFiltroRol = useMemo(() => {
    return [
      { value: 'todos', label: 'Todos los roles', badge: usuarios.length },
      ...ROLES_SIGE.map(r => ({
        value: r.value,
        label: r.label,
        badge: usuarios.filter(u => u.rol === r.value).length,
      })),
    ];
  }, [usuarios]);

  const opcionesFiltroEstatus = useMemo(() => {
    const activos = usuarios.filter(u => u.activo).length;
    const inactivos = usuarios.filter(u => !u.activo).length;
    const pendientes = usuarios.filter(
      u => u.activo && (!u.email_confirmado || Boolean(u.correo_pendiente))
    ).length;

    return [
      { value: 'todos', label: 'Todos los estatus', badge: usuarios.length },
      { value: 'activos', label: 'Activos', badge: activos },
      { value: 'pendientes', label: 'Pendientes de verificar', badge: pendientes },
      { value: 'inactivos', label: 'Inactivos / Baja', badge: inactivos },
    ];
  }, [usuarios]);

  const opcionesRolModal = useMemo(
    () =>
      ROLES_SIGE.map(r => ({
        value: r.value,
        label: r.label,
        badge: r.codigo,
      })),
    []
  );

  const nombresSucursales = useMemo(() => {
    if (sucursales.length > 0) {
      return sucursales.map(s => s.nombre_sucursal);
    }
    return SUCURSALES_FALLBACK;
  }, [sucursales]);

  const opcionesSucursalesModal = useMemo(() => {
    const base = [{ value: '', label: 'Corporativo / General', badge: 'N/A' }];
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
      ...SUCURSALES_FALLBACK.map(nombre => ({
        value: nombre,
        label: nombre,
      })),
    ];
  }, [sucursales]);

  const usuariosFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return usuarios.filter(u => {
      const coincideRol = filtroRol === 'todos' || u.rol === filtroRol;

      let coincideEstatus = true;
      if (filtroEstatus === 'activos') coincideEstatus = u.activo;
      if (filtroEstatus === 'inactivos') coincideEstatus = !u.activo;
      if (filtroEstatus === 'pendientes') {
        coincideEstatus = u.activo && (!u.email_confirmado || Boolean(u.correo_pendiente));
      }

      const coincideTexto =
        !q ||
        u.nombre_completo?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.correo_pendiente?.toLowerCase().includes(q) ||
        u.telefono?.toLowerCase().includes(q) ||
        u.sucursal_asignada?.toLowerCase().includes(q);

      return coincideRol && coincideEstatus && coincideTexto;
    });
  }, [usuarios, busqueda, filtroRol, filtroEstatus]);

  const metricas = useMemo(() => {
    const total = usuarios.length;
    const activos = usuarios.filter(u => u.activo).length;
    const pendientes = usuarios.filter(
      u => u.activo && (!u.email_confirmado || Boolean(u.correo_pendiente))
    ).length;
    const inactivos = usuarios.filter(u => !u.activo).length;
    return { total, activos, pendientes, inactivos };
  }, [usuarios]);

  /* ─────────── MANEJADORES DE DRAWERS Y OPERACIONES CRUD ─────────── */

  /**
   * Abre el drawer en modo creación reiniciando el formulario a sus valores predeterminados.
   *
   * @returns {void}
   */
  function abrirModalCrear() {
    setModoEdicion(false);
    setForm(FORM_INICIAL);
    setErrorForm('');
    setCerrandoDrawerForm(false);
    setModalAbierto(true);
  }

  /**
   * Abre el drawer en modo edición precargando los datos actuales del colaborador seleccionado.
   * Conserva `email_original` para alertar si el administrador cambia el correo electrónico.
   *
   * @param {object} u Registro del colaborador proveniente de `/api/admin/usuarios`.
   * @returns {void}
   */
  function abrirModalEditar(u) {
    setModoEdicion(true);
    setForm({
      id_usuario: u.id_usuario,
      nombre_completo: u.nombre_completo || '',
      email: u.email || '',
      email_original: u.email || '',
      telefono: u.telefono || '',
      rol: u.rol || 'cajero_sucursal',
      sucursal_asignada: u.sucursal_asignada || '',
    });
    setErrorForm('');
    setCerrandoDrawerForm(false);
    setModalAbierto(true);
  }

  // Salto directo desde el buscador global Ctrl + K (?ver=<id_usuario> o evento sige-ver-registro)
  useEffect(() => {
    if (cargando || typeof window === 'undefined') return;

    const abrirPorId = verId => {
      if (!verId) return;
      const encontrado = usuarios.find(u => String(u.id_usuario) === String(verId));
      if (encontrado) {
        abrirModalEditar(encontrado);
      }
      router.replace('/usuarios-admin', { scroll: false });
    };

    const rafDeepLink = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.search);
      const ver = params.get('ver');
      if (ver) abrirPorId(ver);
    });

    const alEventoRegistro = e => {
      if (e.detail?.ruta === '/usuarios-admin' && e.detail?.ver) {
        abrirPorId(e.detail.ver);
      }
    };

    window.addEventListener('sige-ver-registro', alEventoRegistro);
    return () => {
      cancelAnimationFrame(rafDeepLink);
      window.removeEventListener('sige-ver-registro', alEventoRegistro);
    };
  }, [cargando, usuarios, router]);

  /**
   * Cierra el drawer de Alta/Edición respetando la transición CSS de salida (200 ms)
   * y evitando cierres accidentales mientras se guarda en `/api/admin/usuarios`.
   *
   * @returns {void}
   */
  function cerrarDrawerForm() {
    if (cerrandoDrawerForm || guardando) return;
    setCerrandoDrawerForm(true);
    setTimeout(() => {
      setModalAbierto(false);
      setCerrandoDrawerForm(false);
    }, 200);
  }

  /**
   * Abre el drawer de confirmación para baja lógica o reactivación del colaborador.
   *
   * @param {object} u Colaborador sobre el que se aplicará el cambio de estatus.
   * @returns {void}
   */
  function abrirDrawerEstatus(u) {
    setCerrandoDrawerEstatus(false);
    setMotivoBaja('');
    setUsuarioBaja(u);
  }

  /**
   * Cierra el drawer de Baja/Reactivación respetando su transición de salida (200 ms).
   *
   * @returns {void}
   */
  function cerrarDrawerEstatus() {
    if (cerrandoDrawerEstatus || procesandoEstatus) return;
    setCerrandoDrawerEstatus(true);
    setTimeout(() => {
      setUsuarioBaja(null);
      setCerrandoDrawerEstatus(false);
    }, 200);
  }

  // Bloqueo de scroll del body y cierre por tecla Escape para ambos drawers portaleados
  useEffect(() => {
    if (modalAbierto || usuarioBaja) {
      document.body.style.overflow = 'hidden';
      const alEscape = e => {
        if (e.key !== 'Escape') return;
        if (usuarioBaja) {
          cerrarDrawerEstatus();
        } else if (modalAbierto) {
          cerrarDrawerForm();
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
  }, [modalAbierto, usuarioBaja]);

  /**
   * Actualiza el rol seleccionado en el modal y preasigna automáticamente `Sucursal 2 Norte`
   * cuando se elige `almacen_2norte` sin una sucursal previa.
   *
   * @param {string} nuevoRol Clave del rol RBAC elegido.
   * @returns {void}
   */
  function manejarCambioRol(nuevoRol) {
    const sucursal2Norte =
      nombresSucursales.find(s => s.toLowerCase().includes('2 norte')) ||
      'Sucursal 2 Norte';

    setForm(prev => ({
      ...prev,
      rol: nuevoRol,
      sucursal_asignada:
        nuevoRol === 'almacen_2norte' && !prev.sucursal_asignada
          ? sucursal2Norte
          : prev.sucursal_asignada,
    }));
  }

  /**
   * Envía el formulario del modal hacia `/api/admin/usuarios` usando `POST` (alta con invitación)
   * o `PATCH` (`accion: 'editar'`), recarga el directorio al concluir y muestra retroalimentación.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario.
   * @returns {Promise<void>}
   */
  async function manejarSubmit(e) {
    e.preventDefault();
    setErrorForm('');

    if (!form.rol) {
      setErrorForm('Debes seleccionar un rol del sistema.');
      return;
    }

    setGuardando(true);

    try {
      const authHeaders = await obtenerHeadersAuth();
      if (!authHeaders) {
        throw new Error('Sesión expirada. Vuelve a iniciar sesión.');
      }

      const method = modoEdicion ? 'PATCH' : 'POST';
      const payload = modoEdicion
        ? {
            accion: 'editar',
            id_usuario: form.id_usuario,
            nombre_completo: form.nombre_completo,
            email: form.email,
            telefono: form.telefono,
            rol: form.rol,
            sucursal_asignada: form.sucursal_asignada,
          }
        : {
            nombre_completo: form.nombre_completo,
            email: form.email,
            telefono: form.telefono,
            rol: form.rol,
            sucursal_asignada: form.sucursal_asignada,
          };

      const res = await fetch('/api/admin/usuarios', {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Error al guardar el usuario.');
      }

      setModalAbierto(false);
      notificarExito(
        modoEdicion ? 'Usuario actualizado' : 'Usuario registrado',
        data.mensaje ||
          (modoEdicion
            ? 'Los cambios del colaborador se guardaron correctamente.'
            : 'Se envió el enlace de activación al correo capturado.')
      );
      await cargarDatos();
    } catch (err) {
      setErrorForm(err.message);
      notificarError(modoEdicion ? 'No se pudo actualizar' : 'No se pudo registrar', err.message);
    } finally {
      setGuardando(false);
    }
  }

  /**
   * Ejecuta la baja lógica (con bloqueo en Supabase Auth y motivo opcional) o la reactivación
   * del colaborador seleccionado vía `PATCH /api/admin/usuarios` (`accion: 'cambiar_estatus'`).
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de confirmación del modal.
   * @returns {Promise<void>}
   */
  async function confirmarCambioEstatus(e) {
    e.preventDefault();
    if (!usuarioBaja) return;

    setProcesandoEstatus(true);
    setErrorGeneral('');

    try {
      const authHeaders = await obtenerHeadersAuth();
      if (!authHeaders) throw new Error('Sesión expirada. Vuelve a iniciar sesión.');

      const nuevoActivo = !usuarioBaja.activo;

      const res = await fetch('/api/admin/usuarios', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({
          accion: 'cambiar_estatus',
          id_usuario: usuarioBaja.id_usuario,
          activo: nuevoActivo,
          motivo_baja: nuevoActivo ? null : motivoBaja,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo cambiar el estatus del usuario.');
      }

      setUsuarioBaja(null);
      setMotivoBaja('');
      notificarExito(
        nuevoActivo ? 'Usuario reactivado' : 'Usuario dado de baja',
        data.mensaje
      );
      await cargarDatos();
    } catch (err) {
      notificarError('No se pudo actualizar el estatus', err.message);
    } finally {
      setProcesandoEstatus(false);
    }
  }

  /**
   * Solicita el reenvío del correo de activación o confirmación de cambio de correo
   * mediante `PATCH /api/admin/usuarios` (`accion: 'reenviar_verificacion'`).
   *
   * @param {object} u Colaborador al que se le reenviará el enlace de verificación.
   * @returns {Promise<void>}
   */
  async function reenviarVerificacion(u) {
    setReenviandoId(u.id_usuario);
    setErrorGeneral('');

    try {
      const authHeaders = await obtenerHeadersAuth();
      if (!authHeaders) throw new Error('Sesión expirada. Vuelve a iniciar sesión.');

      const res = await fetch('/api/admin/usuarios', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({
          accion: 'reenviar_verificacion',
          id_usuario: u.id_usuario,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo reenviar el correo.');
      }

      notificarExito('Enlace reenviado', data.mensaje);
    } catch (err) {
      notificarError('No se pudo reenviar el correo', err.message);
    } finally {
      setReenviandoId(null);
    }
  }

  /**
   * Devuelve los metadatos visuales (etiqueta y colores) asociados a un rol RBAC.
   *
   * @param {string} rol Clave del rol (`admin`, `almacen_2norte`, `asesor_crm`, `cajero_sucursal`).
   * @returns {{ label: string, bg: string, color: string }} Configuración de estilo del rol.
   */
  function obtenerInfoRol(rol) {
    return (
      ROLES_SIGE.find(r => r.value === rol) || {
        label: rol,
        bg: 'rgba(100,116,139,0.12)',
        color: '#334155',
      }
    );
  }

  /**
   * Formatea una fecha ISO al formato legible en español de México (`DD mmm AAAA`).
   *
   * @param {string|null|undefined} fechaIso Fecha en formato ISO 8601.
   * @returns {string} Fecha formateada o guion largo si está vacía.
   */
  function formatearFecha(fechaIso) {
    if (!fechaIso) return '—';
    return new Date(fechaIso).toLocaleDateString('es-MX', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  const correoCambioEnModal =
    modoEdicion &&
    form.email.trim().toLowerCase() !== form.email_original.trim().toLowerCase();

  const hayFiltrosActivos =
    Boolean(busqueda.trim()) || filtroRol !== 'todos' || filtroEstatus !== 'todos';

  /**
   * Restablece únicamente los filtros visuales del directorio usando los setters existentes.
   *
   * @returns {void}
   */
  function limpiarFiltros() {
    setBusqueda('');
    setFiltroRol('todos');
    setFiltroEstatus('todos');
  }

  /**
   * Extrae hasta dos iniciales limpias del nombre completo para mostrar en el avatar corporativo.
   *
   * @param {string|null|undefined} nombre Nombre completo del colaborador.
   * @returns {string} Iniciales en mayúsculas o `'?'` si no hay nombre.
   */
  function obtenerIniciales(nombre) {
    const partes = String(nombre || '').trim().split(/\s+/).filter(Boolean);
    if (partes.length === 0) return '?';
    if (partes.length === 1) return partes[0].charAt(0).toUpperCase();
    return `${partes[0].charAt(0)}${partes[1].charAt(0)}`.toUpperCase();
  }

  const etiquetaRolActivo =
    ROLES_SIGE.find(r => r.value === filtroRol)?.label || filtroRol;
  const etiquetaEstatusActivo =
    opcionesFiltroEstatus.find(o => o.value === filtroEstatus)?.label || filtroEstatus;

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* Encabezado ejecutivo corporativo */}
      <div className="erp-page-header erp-anim-1" style={{ alignItems: 'flex-end', gap: 12 }}>
        <div>
          <h1 className="erp-page-title">Usuarios y Accesos</h1>
          <p className="erp-page-subtitle">
            Administra las cuentas del personal, su activación por correo y permisos de acceso.
          </p>
        </div>

        <button
          type="button"
          onClick={abrirModalCrear}
          className="erp-btn erp-btn--primario erp-btn--pill"
        >
          <ErpIcon name="plus" size={15} />
          <span>Registrar Usuario</span>
        </button>
      </div>

      {/* Alerta crítica solo si falla la carga inicial del directorio */}
      {errorGeneral && (
        <div className="erp-users-alert erp-users-alert--error" role="alert">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ErpIcon name="alert" size={16} />
            <span>{errorGeneral}</span>
          </div>
        </div>
      )}

      {/* 4 Tarjetas KPI homogéneas --erp-* (ceros siempre en gris neutro) */}
      <div className="erp-user-kpi-grid erp-anim-2">
        <div className="erp-user-kpi">
          <span className="erp-user-kpi__label">Total de personal</span>
          <div className={`erp-user-kpi__value ${metricas.total === 0 ? 'erp-user-kpi__value--neutro' : ''}`}>
            {metricas.total}
          </div>
        </div>

        <div className="erp-user-kpi">
          <span className="erp-user-kpi__label">Cuentas activas</span>
          <div className={`erp-user-kpi__value ${metricas.activos > 0 ? 'erp-user-kpi__value--exito' : 'erp-user-kpi__value--neutro'}`}>
            {metricas.activos}
          </div>
        </div>

        <div className="erp-user-kpi">
          <span className="erp-user-kpi__label">Pendientes por activar</span>
          <div className={`erp-user-kpi__value ${metricas.pendientes > 0 ? 'erp-user-kpi__value--alerta' : 'erp-user-kpi__value--neutro'}`}>
            {metricas.pendientes}
          </div>
        </div>

        <div className="erp-user-kpi">
          <span className="erp-user-kpi__label">Dados de baja</span>
          <div className={`erp-user-kpi__value ${metricas.inactivos > 0 ? 'erp-user-kpi__value--peligro' : 'erp-user-kpi__value--neutro'}`}>
            {metricas.inactivos}
          </div>
        </div>
      </div>

      {/* Barra moderna de búsqueda y filtros (.erp-workbar) */}
      <div className="erp-workbar erp-anim-3" style={{ marginBottom: 0 }}>
        <div className="erp-workbar__filters" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, flexWrap: 'wrap', minWidth: 260 }}>
            <div className="erp-workbar__search" style={{ maxWidth: 380 }}>
              <input
                type="text"
                className="erp-input"
                style={{ paddingRight: busqueda ? 34 : 14 }}
                placeholder="Buscar por nombre, correo o teléfono..."
                value={busqueda}
                onChange={e => setBusqueda(e.target.value)}
                aria-label="Buscar usuarios por nombre, correo o teléfono"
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
                value={filtroRol}
                onChange={setFiltroRol}
                options={opcionesFiltroRol}
                placeholder="Todos los roles"
                searchable={false}
              />
            </div>

            <div className="erp-workbar__select" style={{ width: 215 }}>
              <ErpSelect
                compact
                value={filtroEstatus}
                onChange={setFiltroEstatus}
                options={opcionesFiltroEstatus}
                placeholder="Todos los estatus"
                searchable={false}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--erp-text-muted)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
              {usuariosFiltrados.length} {usuariosFiltrados.length === 1 ? 'registro' : 'registros'}
            </span>
            <button
              type="button"
              onClick={cargarDatos}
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
              {filtroRol !== 'todos' && (
                <button
                  type="button"
                  className="erp-filter-chip"
                  onClick={() => setFiltroRol('todos')}
                >
                  <span>Rol: {etiquetaRolActivo}</span>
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

      {/* Directorio en tabla corporativa .erp-tabla */}
      <div
        key={`usuarios-tabla-${filtroRol}-${filtroEstatus}`}
        className="erp-tabla-wrap erp-view-switch"
      >
        <table className="erp-tabla">
          <thead>
            <tr>
              <th>Usuario</th>
              <th>Rol y sucursal</th>
              <th>Activación</th>
              <th>Estatus</th>
              <th>Alta</th>
              <th style={{ textAlign: 'right' }}>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {cargando ? (
              <tr>
                <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                  Cargando personal de SIGE Candy...
                </td>
              </tr>
            ) : usuariosFiltrados.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                  <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 600, color: 'var(--erp-text)' }}>
                      No se encontraron colaboradores con los filtros actuales.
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
              usuariosFiltrados.map(u => {
                const rolInfo = obtenerInfoRol(u.rol);
                const esAdminActual = adminActualId && adminActualId === u.id_usuario;
                const requiereReenvio = u.activo && (!u.email_confirmado || Boolean(u.correo_pendiente));

                return (
                  <tr
                    key={u.id_usuario}
                    style={{ opacity: u.activo ? 1 : 0.68 }}
                  >
                    {/* Usuario */}
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                        <div className={`erp-user-avatar ${!u.activo ? 'erp-user-avatar--inactivo' : ''}`}>
                          {obtenerIniciales(u.nombre_completo)}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span>{u.nombre_completo}</span>
                            {esAdminActual && (
                              <span className="erp-badge erp-badge--marca" style={{ fontSize: 10, padding: '1px 7px' }}>
                                Tú
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                            {u.email}
                            {u.telefono ? (
                              <span style={{ fontVariantNumeric: 'tabular-nums' }}> · {u.telefono}</span>
                            ) : (
                              ' · Sin teléfono'
                            )}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Rol y sucursal */}
                    <td>
                      <span
                        className="erp-badge"
                        style={{
                          background: rolInfo.bg,
                          color: rolInfo.color,
                        }}
                      >
                        {rolInfo.label}
                      </span>
                      <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', marginTop: 4 }}>
                        {u.sucursal_asignada || 'Corporativo / General'}
                      </div>
                    </td>

                    {/* Activación / Verificación de correo */}
                    <td>
                      {!u.email_confirmado ? (
                        <span className="erp-badge erp-badge--alerta">
                          <ErpIcon name="clock" size={12} />
                          <span>Pendiente</span>
                        </span>
                      ) : u.correo_pendiente ? (
                        <div>
                          <span
                            className="erp-badge"
                            style={{ background: '#DBEAFE', color: '#1E40AF' }}
                          >
                            <ErpIcon name="mail" size={12} />
                            <span>Cambio pendiente</span>
                          </span>
                          <div style={{ fontSize: 11, color: '#1E40AF', marginTop: 3 }}>
                            → {u.correo_pendiente}
                          </div>
                        </div>
                      ) : (
                        <span className="erp-badge erp-badge--exito">
                          <ErpIcon name="check" size={12} />
                          <span>Verificado</span>
                        </span>
                      )}
                    </td>

                    {/* Estatus */}
                    <td>
                      {u.activo ? (
                        <span className="erp-badge erp-user-status-activo">
                          <span className="erp-badge__dot" />
                          <span>Activo</span>
                        </span>
                      ) : (
                        <div>
                          <span className="erp-badge">
                            <span className="erp-badge__dot" />
                            <span>Inactivo</span>
                          </span>
                          {u.motivo_baja && (
                            <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 3, maxWidth: 180 }}>
                              {u.motivo_baja}
                            </div>
                          )}
                        </div>
                      )}
                    </td>

                    {/* Fecha de alta */}
                    <td style={{ color: 'var(--erp-text-2)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', fontSize: 12.5 }}>
                      {formatearFecha(u.fecha_registro)}
                    </td>

                    {/* Acciones */}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {requiereReenvio && (
                          <button
                            type="button"
                            disabled={reenviandoId === u.id_usuario}
                            onClick={() => reenviarVerificacion(u)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                            title="Reenviar enlace de verificación por correo"
                          >
                            <ErpIcon name="mail" size={13} />
                            <span>{reenviandoId === u.id_usuario ? 'Enviando...' : 'Reenviar'}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => abrirModalEditar(u)}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-editar"
                        >
                          Editar
                        </button>

                        {!esAdminActual && (
                          <button
                            type="button"
                            onClick={() => abrirDrawerEstatus(u)}
                            className={`erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill ${
                              u.activo ? 'erp-btn-user-baja' : 'erp-btn-user-reactivar'
                            }`}
                          >
                            {u.activo ? 'Dar de baja' : 'Reactivar'}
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

      {/* ══════════ DRAWER LATERAL 1 & 2: REGISTRAR / EDITAR USUARIO (PORTAL) ══════════ */}
      {modalAbierto && typeof document !== 'undefined' && createPortal(
        <div
          className={`erp-drawer-backdrop ${cerrandoDrawerForm ? 'cerrando' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="erp-drawer-usuario-titulo"
          onClick={cerrarDrawerForm}
        >
          <form
            onSubmit={manejarSubmit}
            onClick={e => e.stopPropagation()}
            className={`erp-drawer erp-drawer--md ${cerrandoDrawerForm ? 'cerrando' : ''}`}
          >
            <header className="erp-drawer__head">
              <div style={{ minWidth: 0 }}>
                <span className="erp-badge erp-badge--uva">
                  {modoEdicion ? 'Editar colaborador' : 'Nuevo colaborador'}
                </span>
                <h2
                  id="erp-drawer-usuario-titulo"
                  style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '5px 0 2px', lineHeight: 1.25 }}
                >
                  {modoEdicion ? 'Editar Usuario' : 'Registrar Nuevo Usuario'}
                </h2>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--erp-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {modoEdicion
                    ? `${form.nombre_completo || 'Colaborador'} · ${form.email_original || form.email}`
                    : 'Crea una cuenta interna y envía el enlace de activación por correo.'}
                </p>
              </div>
              <button
                type="button"
                disabled={guardando}
                onClick={cerrarDrawerForm}
                className="erp-modal__close"
                aria-label="Cerrar panel de usuario"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </header>

            <div className="erp-drawer__body">
              {errorForm && (
                <div className="erp-user-callout erp-user-callout--danger" role="alert">
                  <ErpIcon name="alert" size={16} style={{ marginTop: 1, flexShrink: 0 }} />
                  <span style={{ fontWeight: 600 }}>{errorForm}</span>
                </div>
              )}

              {/* SECCIÓN 01 — DATOS DEL COLABORADOR */}
              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">01</span>
                  <h3 className="erp-form-section__title">Datos del colaborador</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>

                <div>
                  <label className="erp-label">Nombre Completo *</label>
                  <input
                    type="text"
                    required
                    className="erp-input"
                    placeholder="Ej. Israel Fernández Carrera"
                    value={form.nombre_completo}
                    onChange={e => setForm({ ...form, nombre_completo: e.target.value })}
                  />
                </div>

                <div>
                  <label className="erp-label">Correo Electrónico *</label>
                  <div style={{ position: 'relative' }}>
                    <input
                      type="email"
                      required
                      className="erp-input"
                      style={{ paddingLeft: 36 }}
                      placeholder="colaborador@dulceriascandy.com"
                      value={form.email}
                      onChange={e => setForm({ ...form, email: e.target.value })}
                    />
                    <span style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--erp-text-muted)', pointerEvents: 'none', display: 'inline-flex' }}>
                      <ErpIcon name="mail" size={15} />
                    </span>
                  </div>
                </div>

                <div style={{ maxWidth: 280 }}>
                  <label className="erp-label">Teléfono *</label>
                  <input
                    type="tel"
                    required
                    className="erp-input"
                    placeholder="222-123-4567"
                    value={form.telefono}
                    onChange={e => setForm({ ...form, telefono: e.target.value })}
                  />
                </div>

                {/* Aviso corporativo de activación por correo */}
                {!modoEdicion && (
                  <div className="erp-user-callout">
                    <ErpIcon name="mail" size={16} style={{ marginTop: 2, flexShrink: 0, color: 'var(--erp-uva)' }} />
                    <span>
                      Al registrar al usuario, <strong>SIGE Candy enviará un enlace de activación</strong> al correo capturado. El colaborador deberá abrirlo para validar su cuenta y crear su propia contraseña.
                    </span>
                  </div>
                )}

                {correoCambioEnModal && (
                  <div className="erp-user-callout erp-user-callout--info">
                    <ErpIcon name="mail" size={16} style={{ marginTop: 2, flexShrink: 0 }} />
                    <span>
                      Detectamos un cambio de correo. Al guardar, se enviará un enlace de confirmación a <strong>{form.email}</strong> para verificar que exista antes de reemplazar el correo actual.
                    </span>
                  </div>
                )}
              </section>

              {/* SECCIÓN 02 — ROL Y SUCURSAL ASIGNADA */}
              <section className="erp-form-section">
                <div className="erp-form-section__head">
                  <span className="erp-form-section__num">02</span>
                  <h3 className="erp-form-section__title">Rol y sucursal asignada</h3>
                  <span className="erp-form-section__rule" aria-hidden="true" />
                </div>

                <div className="erp-form-row-2">
                  <div>
                    <label className="erp-label">Rol en SIGE Candy *</label>
                    <ErpSelect
                      value={form.rol}
                      onChange={manejarCambioRol}
                      options={opcionesRolModal}
                      placeholder="Seleccionar rol..."
                      searchable={false}
                      style={{ width: '100%' }}
                    />
                  </div>

                  <div>
                    <label className="erp-label">Sucursal Asignada</label>
                    <ErpSelect
                      value={form.sucursal_asignada}
                      onChange={valor => setForm({ ...form, sucursal_asignada: valor })}
                      options={opcionesSucursalesModal}
                      placeholder="Seleccionar sucursal..."
                      searchPlaceholder="Buscar sucursal..."
                      searchable={opcionesSucursalesModal.length >= 6}
                      style={{ width: '100%' }}
                    />
                  </div>
                </div>
              </section>
            </div>

            <footer className="erp-drawer__foot">
              <button
                type="button"
                disabled={guardando}
                onClick={cerrarDrawerForm}
                className="erp-btn erp-btn--secundario erp-btn--pill"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={guardando}
                className="erp-btn erp-btn--primario erp-btn--pill"
              >
                <ErpIcon name={modoEdicion ? 'check' : 'mail'} size={15} />
                <span>
                  {guardando
                    ? 'Procesando...'
                    : modoEdicion
                    ? 'Guardar cambios'
                    : 'Registrar y enviar activación'}
                </span>
              </button>
            </footer>
          </form>
        </div>,
        document.body
      )}

      {/* ══════════ DRAWER LATERAL 3: DAR DE BAJA / REACTIVAR USUARIO (PORTAL) ══════════ */}
      {usuarioBaja && typeof document !== 'undefined' && createPortal((() => {
        const esBaja = Boolean(usuarioBaja.activo);
        const rolInfoBaja = obtenerInfoRol(usuarioBaja.rol);

        return (
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawerEstatus ? 'cerrando' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="erp-drawer-baja-titulo"
            onClick={cerrarDrawerEstatus}
          >
            <form
              onSubmit={confirmarCambioEstatus}
              onClick={e => e.stopPropagation()}
              className={`erp-drawer erp-drawer--sm ${esBaja ? 'erp-drawer--uva' : ''} ${cerrandoDrawerEstatus ? 'cerrando' : ''}`}
            >
              <header className="erp-drawer__head">
                <div style={{ minWidth: 0 }}>
                  <span className={`erp-badge ${esBaja ? 'erp-badge--uva' : 'erp-badge--marca'}`}>
                    {esBaja ? 'Baja de acceso' : 'Reactivación de acceso'}
                  </span>
                  <h2
                    id="erp-drawer-baja-titulo"
                    style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '5px 0 0', lineHeight: 1.25 }}
                  >
                    {esBaja ? 'Dar de baja usuario' : 'Reactivar usuario'}
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={procesandoEstatus}
                  onClick={cerrarDrawerEstatus}
                  className="erp-modal__close"
                  aria-label="Cerrar confirmación de estatus"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </header>

              <div className="erp-drawer__body">
                {/* Tarjeta compacta de resumen del colaborador */}
                <div className="erp-user-summary-card">
                  <div className={`erp-user-avatar ${!esBaja ? 'erp-user-avatar--inactivo' : ''}`}>
                    {obtenerIniciales(usuarioBaja.nombre_completo)}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--erp-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {usuarioBaja.nombre_completo}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 1 }}>
                      {usuarioBaja.email}
                    </div>
                    <div style={{ marginTop: 6 }}>
                      <span
                        className="erp-badge"
                        style={{ background: rolInfoBaja.bg, color: rolInfoBaja.color }}
                      >
                        {rolInfoBaja.label}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Bloque informativo de impacto (amarillo cálido para baja / lavanda limpio para reactivación) */}
                {esBaja ? (
                  <div className="erp-user-callout erp-user-callout--warm">
                    <span className="erp-user-callout__ico erp-user-callout__ico--warm" aria-hidden="true">
                      <ErpIcon name="alert" size={15} />
                    </span>
                    <span>
                      El acceso de <strong>{usuarioBaja.nombre_completo}</strong> a <strong>SIGE Candy</strong> se bloqueará de inmediato. Su historial en la bitácora y registros permanecerá intacto.
                    </span>
                  </div>
                ) : (
                  <div className="erp-user-callout">
                    <span className="erp-user-callout__ico erp-user-callout__ico--uva" aria-hidden="true">
                      <ErpIcon name="check" size={15} />
                    </span>
                    <span>
                      Al confirmar, se restablecerá el acceso de <strong>{usuarioBaja.nombre_completo}</strong> a <strong>SIGE Candy</strong> con su rol asignado, manteniendo su historial intacto.
                    </span>
                  </div>
                )}

                {esBaja && (
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <h3 className="erp-form-section__title">Registro de motivo</h3>
                      <span className="erp-form-section__rule" aria-hidden="true" />
                    </div>
                    <div>
                      <label className="erp-label">Motivo de la baja (opcional)</label>
                      <input
                        type="text"
                        className="erp-input"
                        placeholder="Ej. Baja laboral, cambio de puesto, suspensión temporal..."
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
                  onClick={cerrarDrawerEstatus}
                  className="erp-btn erp-btn--secundario erp-btn--pill"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={procesandoEstatus}
                  className={`erp-btn erp-btn--pill ${esBaja ? 'erp-btn-user-confirm-baja' : 'erp-btn--primario'}`}
                >
                  <ErpIcon name="check" size={15} />
                  <span>
                    {procesandoEstatus
                      ? 'Aplicando...'
                      : esBaja
                      ? 'Confirmar baja'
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