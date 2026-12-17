'use client';

/**
 * @module src/app/(erp)/layout.jsx
 * @description Shell corporativo principal de SIGE Candy (grupo de rutas `(erp)`).
 * Envuelve todas las pantallas internas con la barra lateral RBAC, cabecera con
 * breadcrumbs, reloj de corte operativo en Puebla y host global de notificaciones.
 *
 * Cómo funciona internamente:
 * - Omite el shell en `/login` para renderizar la pantalla de autenticación a pantalla completa.
 * - Verifica la sesión activa del colaborador desde `localStorage.getItem('candy_erp_sesion')`
 *   y redirige a `/login` si no existe o está corrupta (`RN_S01`).
 * - Construye la navegación lateral en 5 secciones plegables (`Administración`,
 *   `Marketing y publicidad`, `Ventas`, `Almacén`, `Usuarios`) más `Áreas Personalizadas`,
 *   filtrando cada módulo según el rol autenticado (`admin`, `almacen_2norte`, `cajero_sucursal`, `asesor_crm`).
 * - Sincroniza en tiempo real los módulos personalizados desde `tbl_modulos_erp` vía
 *   Supabase Realtime y permite al rol `admin` crear nuevas áreas dinámicas (`/modulo/[slug]`).
 * - Ejecuta un reloj en vivo en zona horaria `America/Mexico_City` para monitorear el
 *   corte operativo de las **16:30:00 hrs** (antes = surtido inmediato mismo día; después = turno siguiente).
 * - Registra el cierre de sesión en `tbl_bitacora_auditoria` antes de limpiar `localStorage`
 *   y ejecutar `supabase.auth.signOut()`.
 *
 * Tablas de Supabase y eventos:
 * - `tbl_modulos_erp` (lectura, inserción y suscripción Realtime).
 * - `tbl_bitacora_auditoria` (registro de cierre de sesión vía `registrarCierreSesion`).
 * - `localStorage['candy_erp_sesion']` y evento `window` personalizado `sige-catalogo-tab`.
 */

import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { registrarCierreSesion } from '@/lib/erp/auditoria';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpToastHost from '@/components/erp/ErpToastHost';

/* ─────────── CONFIGURACIÓN DE NAVEGACIÓN RBAC Y CONSTANTES ─────────── */

/**
 * Matriz estática de las 5 secciones plegables del menú lateral de SIGE Candy.
 * Cada módulo define su ruta base, ícono y los roles autorizados (`RN_S01`).
 */
const SECCIONES_SIDEBAR = [
  {
    id: 'administracion',
    titulo: 'Administración',
    modulos: [
      {
        id: 'dashboard',
        href: '/dashboard',
        pathnameBase: '/dashboard',
        nombre: 'Panel Ejecutivo',
        icono: 'dashboard',
        roles: ['admin', 'almacen_2norte', 'cajero_sucursal', 'asesor_crm']
      },
      {
        id: 'metricas',
        href: '/metricas',
        pathnameBase: '/metricas',
        nombre: 'Métricas',
        icono: 'chart',
        roles: ['admin']
      }
    ]
  },
  {
    id: 'marketing',
    titulo: 'Marketing y publicidad',
    modulos: [
      {
        id: 'catalogo-admin',
        href: '/catalogo-admin',
        pathnameBase: '/catalogo-admin',
        tabCatalogo: 'productos',
        nombre: 'Catálogo y Precios',
        icono: 'tag',
        roles: ['admin']
      },
      {
        id: 'promociones-banners',
        href: '/catalogo-admin?tab=banners',
        pathnameBase: '/catalogo-admin',
        tabCatalogo: 'banners',
        nombre: 'Promociones y Banners',
        icono: 'megaphone',
        roles: ['admin']
      }
    ]
  },
  {
    id: 'ventas',
    titulo: 'Ventas',
    modulos: [
      {
        id: 'crm-cotizaciones',
        href: '/crm-cotizaciones',
        pathnameBase: '/crm-cotizaciones',
        nombre: 'CRM y Garantías 24h',
        icono: 'briefcase',
        roles: ['admin', 'asesor_crm']
      },
      {
        id: 'entrega-qr',
        href: '/entrega-qr',
        pathnameBase: '/entrega-qr',
        nombre: 'Recepción y Entrega QR',
        icono: 'qrcode',
        roles: ['admin', 'cajero_sucursal']
      }
    ]
  },
  {
    id: 'almacen',
    titulo: 'Almacén',
    modulos: [
      {
        id: 'almacen-peps',
        href: '/almacen-peps',
        pathnameBase: '/almacen-peps',
        nombre: 'Almacén 2 Norte',
        icono: 'box',
        roles: ['admin', 'almacen_2norte']
      },
      {
        id: 'surtido-picking',
        href: '/surtido-picking',
        pathnameBase: '/surtido-picking',
        nombre: 'Surtido y Corte 4:30',
        icono: 'clipboard',
        roles: ['admin', 'almacen_2norte']
      }
    ]
  },
  {
    id: 'usuarios',
    titulo: 'Usuarios',
    modulos: [
      {
        id: 'usuarios-admin',
        href: '/usuarios-admin',
        pathnameBase: '/usuarios-admin',
        nombre: 'Usuarios y Accesos',
        icono: 'users',
        roles: ['admin']
      },
      {
        id: 'clientes-admin',
        href: '/clientes-admin',
        pathnameBase: '/clientes-admin',
        nombre: 'Cartera de Clientes',
        icono: 'star',
        roles: ['admin', 'asesor_crm']
      },
      {
        id: 'auditoria',
        href: '/auditoria',
        pathnameBase: '/auditoria',
        nombre: 'Bitácora y Accesos',
        icono: 'shield',
        roles: ['admin']
      }
    ]
  }
];

const OPCIONES_SECCION_MODULO = [
  { value: 'Administración', label: 'Administración' },
  { value: 'Marketing y publicidad', label: 'Marketing y publicidad' },
  { value: 'Ventas', label: 'Ventas' },
  { value: 'Almacén', label: 'Almacén' },
  { value: 'Usuarios', label: 'Usuarios' },
  { value: 'Áreas Personalizadas', label: 'Áreas Personalizadas' }
];

/**
 * Clasifica el texto libre del área/departamento de un módulo dinámico (`tbl_modulos_erp`)
 * en una de las 5 secciones fijas del menú lateral o en la sección `personalizadas`.
 *
 * @param {string} [area=''] Nombre del área o departamento capturado al crear el módulo.
 * @returns {'administracion'|'marketing'|'ventas'|'almacen'|'usuarios'|'personalizadas'} Identificador de sección destino.
 */
function resolverSeccionDinamica(area = '') {
  const norm = String(area || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  if (norm.includes('administracion') || norm.includes('direccion') || norm.includes('operacion')) {
    return 'administracion';
  }
  if (norm.includes('marketing') || norm.includes('publicidad') || norm.includes('catalogo')) {
    return 'marketing';
  }
  if (norm.includes('venta') || norm.includes('comercial') || norm.includes('crm') || norm.includes('sucursal')) {
    return 'ventas';
  }
  if (norm.includes('almacen') || norm.includes('inventario') || norm.includes('compra') || norm.includes('abasto') || norm.includes('logistica')) {
    return 'almacen';
  }
  if (norm.includes('usuario') || norm.includes('personal') || norm.includes('rh') || norm.includes('recurso')) {
    return 'usuarios';
  }
  return 'personalizadas';
}

/**
 * Etiquetas legibles para mostrar el cargo corporativo en la cabecera según el rol RBAC.
 */
const ETIQUETA_ROL = {
  admin: 'Dirección / Administrador',
  almacen_2norte: 'Jefe de Almacén 2 Norte',
  cajero_sucursal: 'Operador Punto de Venta',
  asesor_crm: 'Ejecutivo Comercial CRM'
};

/**
 * Resuelve la línea secundaria del perfil en la topbar evitando duplicar texto
 * cuando el nombre del perfil ya coincide con la etiqueta del rol (ej. perfiles demo).
 *
 * @param {object} usuario Sesión activa leída de `candy_erp_sesion`.
 * @returns {string} Subtítulo claro (rol corporativo o sucursal asignada).
 */
function obtenerSubtituloPerfil(usuario) {
  const rolTexto = ETIQUETA_ROL[usuario?.rol] || usuario?.rol || 'Colaborador';
  const nombreNorm = String(usuario?.nombre || '').trim().toLowerCase();
  const rolNorm = String(rolTexto).trim().toLowerCase();
  const sucursal = usuario?.sucursal_asignada || 'Sucursal 2 Norte';

  if (nombreNorm && (nombreNorm === rolNorm || nombreNorm.startsWith(rolNorm) || rolNorm.startsWith(nombreNorm))) {
    return sucursal;
  }
  return rolTexto;
}

const ICONOS_VALIDOS_MODULO = ['truck', 'building', 'folder', 'shield', 'box', 'users', 'tag', 'megaphone', 'briefcase', 'chart'];

const ICONOS_DISPONIBLES = [
  { value: 'truck', label: 'Logística / Proveedores' },
  { value: 'building', label: 'Sucursales / Corporativo' },
  { value: 'folder', label: 'Archivo / Documentación' },
  { value: 'shield', label: 'Auditoría / Calidad' },
  { value: 'box', label: 'Inventario / Insumos' },
  { value: 'users', label: 'Personal / Recursos Humanos' },
  { value: 'megaphone', label: 'Campañas / Publicidad' },
  { value: 'briefcase', label: 'Comercial / Ventas' }
];

/**
 * Píldora aislada del reloj de corte operativo 16:30 hrs (Puebla) en la barra superior.
 * Por qué: aislar el intervalo de 1 segundo en un subcomponente memoizado evita re-renderizar
 * todo el shell `ErpLayout` (y sus árboles hijos) 60 veces por minuto.
 *
 * @returns {JSX.Element} Indicador de corte operativo con hora exacta en tooltip.
 */
const TopbarCortePill = memo(function TopbarCortePill() {
  const [estado, setEstado] = useState({ horaPuebla: '', antesDeCorte: true });

  useEffect(() => {
    const actualizarReloj = () => {
      const ahora = new Date();
      const formato = new Intl.DateTimeFormat('es-MX', {
        timeZone: 'America/Mexico_City',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).format(ahora);
      setEstado({ horaPuebla: formato, antesDeCorte: formato <= '16:30:00' });
    };

    const raf = requestAnimationFrame(actualizarReloj);
    const timer = setInterval(actualizarReloj, 1000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, []);

  return (
    <span
      title={estado.horaPuebla ? `Hora oficial Puebla: ${estado.horaPuebla}` : undefined}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 7,
        padding: '5px 11px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 600,
        background: estado.antesDeCorte ? 'var(--erp-success-bg)' : 'var(--erp-amber-bg)',
        color: estado.antesDeCorte ? 'var(--erp-success-text)' : 'var(--erp-amber-text)',
        border: `1px solid ${estado.antesDeCorte ? 'var(--erp-success-border)' : 'var(--erp-amber-border)'}`,
        whiteSpace: 'nowrap',
        transition: 'background 200ms var(--erp-ease), color 200ms var(--erp-ease), border-color 200ms var(--erp-ease)'
      }}
    >
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: '50%',
          background: estado.antesDeCorte ? '#10B981' : 'var(--erp-amber-accent)',
          flexShrink: 0
        }}
      />
      <ErpIcon name="clock" size={13} />
      <span>
        {estado.antesDeCorte ? 'Surtido Inmediato · < 16:30' : 'Turno Siguiente · > 16:30'}
      </span>
    </span>
  );
});

/* ─────────── COMPONENTE PRINCIPAL DEL SHELL SIGE CANDY ─────────── */

/**
 * Layout envolvente del Back-Office SIGE Candy.
 * Gestiona la sesión del colaborador en cliente, navegación RBAC fija y dinámica,
 * reloj de corte 16:30 hrs (Puebla), creación de módulos dinámicos y cierre de sesión.
 *
 * @param {object} props Propiedades del layout de Next.js App Router.
 * @param {React.ReactNode} props.children Contenido de la página activa dentro de `(erp)`.
 * @returns {JSX.Element} Shell administrativo completo o vista limpia en `/login`.
 */
export default function ErpLayout({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  // Por qué: se memoiza el cliente Supabase para mantener estable su referencia en los
  // efectos de suscripción Realtime y evitar reconexiones innecesarias por re-render.
  const supabase = useMemo(() => createClient(), []);

  const [usuario, setUsuario] = useState(null);
  const [modulosDinamicos, setModulosDinamicos] = useState([]);
  const [modalAbierto, setModalAbierto] = useState(false);
  const [cerrandoModal, setCerrandoModal] = useState(false);
  const [guardandoModulo, setGuardandoModulo] = useState(false);
  const [cerrandoSesion, setCerrandoSesion] = useState(false);
  const [tabCatalogoActivo, setTabCatalogoActivo] = useState('productos');
  const [seccionesPlegadas, setSeccionesPlegadas] = useState({});

  const [nuevoModulo, setNuevoModulo] = useState({
    nombre_modulo: '',
    area_departamento: 'Almacén',
    icono: 'truck',
    descripcion: '',
    campos_texto: 'Empresa, Responsable, Teléfono, Estatus'
  });

  /* ─────────── SINCRONIZACIÓN DE SUB-TABS, RELOJ DE CORTE Y SESIÓN ─────────── */

  // Por qué: "Catálogo y Precios" y "Promociones y Banners" comparten la ruta `/catalogo-admin`
  // y se distinguen por `?tab=banners` o el evento custom `sige-catalogo-tab` para resaltar el enlace activo.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const leerQueryCatalogo = () => {
      if (window.location.pathname !== '/catalogo-admin') {
        setTabCatalogoActivo('productos');
        return;
      }
      const params = new URLSearchParams(window.location.search);
      setTabCatalogoActivo(params.get('tab') === 'banners' ? 'banners' : 'productos');
    };
    const escucharCambioTab = e => {
      setTabCatalogoActivo(e.detail === 'banners' ? 'banners' : 'productos');
    };
    leerQueryCatalogo();
    window.addEventListener('popstate', leerQueryCatalogo);
    window.addEventListener('sige-catalogo-tab', escucharCambioTab);
    return () => {
      window.removeEventListener('popstate', leerQueryCatalogo);
      window.removeEventListener('sige-catalogo-tab', escucharCambioTab);
    };
  }, [pathname]);

  /**
   * Consulta los módulos dinámicos activos registrados en `tbl_modulos_erp`
   * para inyectarlos en el menú lateral según el área y permisos RBAC.
   *
   * @returns {Promise<void>}
   */
  const cargarModulosDinamicos = useCallback(async () => {
    const { data } = await supabase
      .from('tbl_modulos_erp')
      .select('*')
      .eq('activo', true)
      .order('id_modulo');
    if (data) setModulosDinamicos(data);
  }, [supabase]);

  useEffect(() => {
    if (pathname === '/login') {
      const rafLogin = requestAnimationFrame(() => setCerrandoSesion(false));
      return () => cancelAnimationFrame(rafLogin);
    }

    const sesionGuardada = localStorage.getItem('candy_erp_sesion');
    if (!sesionGuardada) {
      router.push('/login');
      return;
    }

    let usuarioParseado = null;
    try {
      usuarioParseado = JSON.parse(sesionGuardada);
    } catch {
      router.push('/login');
      return;
    }

    const rafSesion = requestAnimationFrame(() => {
      setUsuario(usuarioParseado);
      cargarModulosDinamicos();
    });

    const canal = supabase
      .channel('menu-modulos-erp')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_modulos_erp' }, () => {
        cargarModulosDinamicos();
      })
      .subscribe();

    return () => {
      cancelAnimationFrame(rafSesion);
      supabase.removeChannel(canal);
    };
  }, [pathname, router, supabase, cargarModulosDinamicos]);

  /* ─────────── MANEJADORES DE MÓDULOS DINÁMICOS Y SESIÓN ─────────── */

  /**
   * Cierra el modal de alta de módulo dinámico respetando la duración de la animación CSS (200 ms).
   *
   * @returns {void}
   */
  const cerrarModalModulo = useCallback(() => {
    if (cerrandoModal || guardandoModulo) return;
    setCerrandoModal(true);
    setTimeout(() => {
      setModalAbierto(false);
      setCerrandoModal(false);
    }, 200);
  }, [cerrandoModal, guardandoModulo]);

  // Bloquea el scroll del fondo y habilita cierre con tecla Escape mientras el modal está abierto.
  useEffect(() => {
    if (!modalAbierto) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const alEscape = e => {
      if (e.key === 'Escape') cerrarModalModulo();
    };
    document.addEventListener('keydown', alEscape);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', alEscape);
    };
  }, [modalAbierto, cerrarModalModulo]);

  /**
   * Crea un nuevo módulo dinámico en `tbl_modulos_erp` (solo disponible para rol `admin`),
   * normaliza su `slug` URL-safe, convierte los campos separados por coma en `campos_json`
   * y navega inmediatamente a la nueva vista `/modulo/[slug]`.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario del modal.
   * @returns {Promise<void>}
   */
  async function crearModuloDinamico(e) {
    e.preventDefault();
    if (guardandoModulo) return;
    setGuardandoModulo(true);

    try {
      const slug = nuevoModulo.nombre_modulo
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');

      const listaCampos = nuevoModulo.campos_texto
        .split(',')
        .map(c => c.trim())
        .filter(Boolean);

      const nombreCreado = nuevoModulo.nombre_modulo.trim();

      const { error } = await supabase.from('tbl_modulos_erp').insert([{
        nombre_modulo: nombreCreado,
        slug,
        area_departamento: nuevoModulo.area_departamento,
        icono: nuevoModulo.icono || 'folder',
        descripcion: nuevoModulo.descripcion,
        roles_permitidos: ['admin', 'almacen_2norte', 'cajero_sucursal', 'asesor_crm'],
        campos_json: listaCampos.length > 0 ? listaCampos : ['Concepto', 'Detalle']
      }]);

      if (!error) {
        setGuardandoModulo(false);
        setCerrandoModal(true);
        setTimeout(() => {
          setModalAbierto(false);
          setCerrandoModal(false);
        }, 200);
        setNuevoModulo({
          nombre_modulo: '',
          area_departamento: 'Almacén',
          icono: 'truck',
          descripcion: '',
          campos_texto: 'Empresa, Responsable, Teléfono, Estatus'
        });
        await cargarModulosDinamicos();
        notificarExito('Área creada', `El módulo "${nombreCreado}" ya está disponible en el menú.`);
        router.push(`/modulo/${slug}`);
      } else {
        notificarError('Error al crear módulo', error.message);
      }
    } finally {
      setGuardandoModulo(false);
    }
  }

  /**
   * Cierra de forma segura la sesión del colaborador en SIGE Candy:
   * 1) Registra el evento `CIERRE_SESION` en `tbl_bitacora_auditoria` (tolerando fallos de red).
   * 2) Elimina `candy_erp_sesion` de `localStorage` y cierra sesión en Supabase Auth.
   * 3) Redirige a `/login`.
   *
   * @returns {Promise<void>}
   */
  async function cerrarSesion() {
    if (cerrandoSesion) return;
    setCerrandoSesion(true);

    try {
      if (usuario) {
        await registrarCierreSesion(supabase, usuario);
      }
    } catch (_) {}

    localStorage.removeItem('candy_erp_sesion');
    await supabase.auth.signOut();
    setUsuario(null);
    router.push('/login');
  }

  if (pathname === '/login') {
    return <>{children}</>;
  }

  if (!usuario) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--erp-bg)', fontSize: 13.5, color: 'var(--erp-text-2)' }}>
        Cargando entorno corporativo SIGE Candy...
      </div>
    );
  }

  /* ─────────── RESOLUCIÓN DE MENÚ VISIBLE Y BREADCRUMBS ─────────── */

  /**
   * Determina si un elemento del menú lateral corresponde a la ruta y sub-pestaña actual.
   *
   * @param {object} m Definición del módulo del sidebar.
   * @returns {boolean} `true` cuando el enlace debe marcarse como activo.
   */
  const esModuloActivo = m => {
    if (m.pathnameBase === '/catalogo-admin') {
      if (pathname !== '/catalogo-admin') return false;
      return m.tabCatalogo === 'banners'
        ? tabCatalogoActivo === 'banners'
        : tabCatalogoActivo !== 'banners';
    }
    return pathname === m.pathnameBase;
  };

  const seccionesVisibles = SECCIONES_SIDEBAR.map(sec => {
    const fijosPermitidos = sec.modulos.filter(m => m.roles.includes(usuario.rol));
    const dinamicosEnSeccion = modulosDinamicos
      .filter(mod => {
        const permitidos = Array.isArray(mod.roles_permitidos) ? mod.roles_permitidos : ['admin'];
        return permitidos.includes(usuario.rol) && resolverSeccionDinamica(mod.area_departamento) === sec.id;
      })
      .map(mod => ({
        id: `din-${mod.id_modulo}`,
        href: `/modulo/${mod.slug}`,
        pathnameBase: `/modulo/${mod.slug}`,
        nombre: mod.nombre_modulo,
        icono: ICONOS_VALIDOS_MODULO.includes(mod.icono) ? mod.icono : 'folder',
        esDinamico: true
      }));

    return {
      ...sec,
      items: [...fijosPermitidos, ...dinamicosEnSeccion]
    };
  }).filter(sec => sec.items.length > 0);

  const dinamicosPersonalizados = modulosDinamicos.filter(mod => {
    const permitidos = Array.isArray(mod.roles_permitidos) ? mod.roles_permitidos : ['admin'];
    return permitidos.includes(usuario.rol) && resolverSeccionDinamica(mod.area_departamento) === 'personalizadas';
  });

  let seccionActivaNombre = '';
  let moduloActivoObj = null;
  for (const sec of seccionesVisibles) {
    const hit = sec.items.find(it => esModuloActivo(it));
    if (hit) {
      seccionActivaNombre = sec.titulo;
      moduloActivoObj = hit;
      break;
    }
  }
  const moduloDinamicoExtra = dinamicosPersonalizados.find(m => `/modulo/${m.slug}` === pathname);
  if (!moduloActivoObj && moduloDinamicoExtra) {
    seccionActivaNombre = moduloDinamicoExtra.area_departamento || 'Áreas Personalizadas';
  }
  const tituloActual = moduloActivoObj?.nombre || moduloDinamicoExtra?.nombre_modulo || 'Módulo Operativo';

  /**
   * Alterna el estado plegado/expandido de una sección del menú lateral.
   *
   * @param {string} idSec Identificador de la sección a alternar.
   * @returns {void}
   */
  function alternarSeccion(idSec) {
    setSeccionesPlegadas(prev => ({ ...prev, [idSec]: !prev[idSec] }));
  }

  return (
    <div className="erp-shell">
      <style>{`
        /* Por qué: globals.css define border: 3px solid var(--fondo) en el thumb global;
           al reiniciar border: none aquí y separar Firefox vía @supports not selector(...),
           se elimina por completo la barra blanca sólida y las flechas nativas en Windows/Chrome. */
        .erp-sidebar__scroll {
          flex: 1;
          min-height: 0;
          overflow-x: hidden;
          overflow-y: auto;
          padding: 12px 10px 16px 12px;
          -webkit-mask-image: linear-gradient(
            to bottom,
            transparent 0%,
            #000 10px,
            #000 calc(100% - 14px),
            transparent 100%
          );
          mask-image: linear-gradient(
            to bottom,
            transparent 0%,
            #000 10px,
            #000 calc(100% - 14px),
            transparent 100%
          );
        }
        @supports not selector(::-webkit-scrollbar) {
          .erp-sidebar__scroll {
            scrollbar-width: thin;
            scrollbar-color: rgba(255, 255, 255, 0.14) transparent;
          }
        }
        .erp-sidebar__scroll::-webkit-scrollbar {
          width: 4px;
          height: 0;
        }
        .erp-sidebar__scroll::-webkit-scrollbar-button {
          display: none;
          width: 0;
          height: 0;
        }
        .erp-sidebar__scroll::-webkit-scrollbar-track {
          background: transparent;
          border: none;
        }
        .erp-sidebar__scroll::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.1);
          border: none;
          border-radius: 999px;
          transition: background-color 200ms ease;
        }
        .erp-sidebar__scroll:hover::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.26);
        }
        .erp-sidebar__scroll::-webkit-scrollbar-thumb:hover {
          background: rgba(255, 255, 255, 0.38);
        }
        .erp-sidebar__scroll::-webkit-scrollbar-corner {
          background: transparent;
        }
        /* Secciones plegables limpias (espaciado respirable sin líneas divisorias) */
        .erp-nav__seccion {
          margin-top: 14px;
        }
        .erp-nav__seccion:first-child {
          margin-top: 0;
        }
        .erp-nav__grupo-btn {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          background: none;
          border: none;
          cursor: pointer;
          padding: 5px 10px;
          margin: 0 0 3px;
          border-radius: 8px;
          font-size: 10.5px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: rgba(224, 206, 242, 0.5);
          transition: color 180ms cubic-bezier(0.22, 1, 0.36, 1), background-color 180ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-nav__grupo-btn:hover {
          color: rgba(255, 255, 255, 0.88);
          background: rgba(255, 255, 255, 0.04);
        }
        .erp-nav__chevron {
          transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
          opacity: 0.68;
          flex-shrink: 0;
        }
        .erp-nav__chevron--plegado {
          transform: rotate(-90deg);
        }
        /* Acordeón sedoso: grid-template-rows (0fr -> 1fr) + opacity + translateY(-4px -> 0) */
        .erp-nav__collapse {
          display: grid;
          grid-template-rows: 1fr;
          opacity: 1;
          transition:
            grid-template-rows 240ms cubic-bezier(0.22, 1, 0.36, 1),
            opacity 200ms ease;
        }
        .erp-nav__collapse--plegado {
          grid-template-rows: 0fr;
          opacity: 0;
          pointer-events: none;
        }
        .erp-nav__collapse-inner {
          overflow: hidden;
          min-height: 0;
        }
        .erp-nav__collapse-inner > nav {
          transform: translateY(0);
          transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-nav__collapse--plegado .erp-nav__collapse-inner > nav {
          transform: translateY(-4px);
        }
        /* Botón estilizado + Nueva Área / Módulo */
        .erp-nav__add-wrap {
          margin-top: 14px;
        }
        .erp-nav__add-btn {
          width: 100%;
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 8px 11px;
          border-radius: 10px;
          border: 1px dashed rgba(255, 255, 255, 0.18);
          background: rgba(255, 255, 255, 0.02);
          color: rgba(237, 231, 242, 0.82);
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
          text-align: left;
          transition: border-color 180ms cubic-bezier(0.22, 1, 0.36, 1), background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 180ms ease, transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-nav__add-btn:hover {
          border-color: rgba(236, 0, 140, 0.55);
          background: rgba(236, 0, 140, 0.09);
          color: #FFFFFF;
        }
        .erp-nav__add-btn:active {
          transform: scale(0.985);
        }
        .erp-nav__add-ico {
          width: 22px;
          height: 22px;
          border-radius: 7px;
          background: rgba(255, 255, 255, 0.08);
          color: rgba(255, 255, 255, 0.9);
          display: grid;
          place-items: center;
          flex-shrink: 0;
          transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), background-color 180ms ease, color 180ms ease;
        }
        .erp-nav__add-btn:hover .erp-nav__add-ico {
          transform: rotate(90deg);
          background: rgba(236, 0, 140, 0.25);
          color: #FFFFFF;
        }
        /* Pie anclado del sidebar con superficie diferenciada */
        .erp-sidebar__footer {
          background: rgba(12, 3, 18, 0.32);
          border-top: 1px solid rgba(255, 255, 255, 0.07);
          padding: 12px;
          flex-shrink: 0;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .erp-sidebar__store-link {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 9px 12px;
          border-radius: 10px;
          background: rgba(255, 255, 255, 0.05);
          border: 1px solid rgba(255, 255, 255, 0.1);
          color: rgba(255, 255, 255, 0.9);
          font-size: 12.5px;
          font-weight: 600;
          text-decoration: none;
          transition: background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 180ms ease, transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-sidebar__store-link:hover {
          background: rgba(255, 255, 255, 0.09);
          border-color: rgba(236, 0, 140, 0.38);
          color: #FFFFFF;
        }
        .erp-sidebar__store-link:active {
          transform: scale(0.985);
        }
        .erp-sidebar__store-ext {
          opacity: 0.65;
          transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
          flex-shrink: 0;
        }
        .erp-sidebar__store-link:hover .erp-sidebar__store-ext {
          transform: translate(2px, -2px);
          opacity: 1;
        }
        .erp-sidebar__logout-btn {
          display: flex;
          align-items: center;
          gap: 10px;
          width: 100%;
          padding: 8.5px 12px;
          border-radius: 10px;
          border: 1px solid transparent;
          background: transparent;
          color: #FDA4AF;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
          text-align: left;
          transition: background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 180ms ease, border-color 180ms ease, transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-sidebar__logout-ico {
          display: inline-flex;
          transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
          flex-shrink: 0;
        }
        .erp-sidebar__logout-btn:hover:not(:disabled) {
          background: rgba(244, 63, 94, 0.14);
          border-color: rgba(251, 113, 133, 0.24);
          color: #FFE4E6;
        }
        .erp-sidebar__logout-btn:hover:not(:disabled) .erp-sidebar__logout-ico {
          transform: translateX(-2px);
        }
        .erp-sidebar__logout-btn:active:not(:disabled) {
          transform: scale(0.985);
        }
        .erp-sidebar__logout-btn:disabled {
          opacity: 0.55;
          cursor: default;
        }
        @media (prefers-reduced-motion: reduce) {
          .erp-nav__chevron,
          .erp-nav__collapse,
          .erp-nav__collapse-inner > nav,
          .erp-nav__add-btn,
          .erp-nav__add-ico,
          .erp-sidebar__store-link,
          .erp-sidebar__store-ext,
          .erp-sidebar__logout-btn,
          .erp-sidebar__logout-ico {
            transition: none !important;
          }
          .erp-nav__add-btn:active,
          .erp-nav__add-btn:hover .erp-nav__add-ico,
          .erp-sidebar__store-link:active,
          .erp-sidebar__store-link:hover .erp-sidebar__store-ext,
          .erp-sidebar__logout-btn:active,
          .erp-sidebar__logout-btn:hover:not(:disabled) .erp-sidebar__logout-ico {
            transform: none !important;
          }
        }
      `}</style>

      <aside className="erp-sidebar">
        <div className="erp-sidebar__brand">
          <div className="erp-sidebar__logo-wrap">
            <img src="/img/LOGO CANDY.png" alt="Dulcerías Candy" onError={e => { e.currentTarget.src = '/img/ICONO.png'; }} />
          </div>
          <div className="erp-sidebar__brand-text">
            <div className="erp-sidebar__brand-row">
              <span className="erp-sidebar__brand-title">SIGE Candy</span>
              <span className="erp-sidebar__erp-badge">ERP</span>
            </div>
            <span className="erp-sidebar__brand-sub">
              <span className="erp-sidebar__status-dot" aria-hidden="true" />
              <span>Sucursal 2 Norte</span>
            </span>
          </div>
        </div>

        <div className="erp-sidebar__scroll">
          {seccionesVisibles.map(sec => {
            const plegada = Boolean(seccionesPlegadas[sec.id]);
            return (
              <div key={sec.id} className="erp-nav__seccion">
                <button
                  type="button"
                  onClick={() => alternarSeccion(sec.id)}
                  className="erp-nav__grupo-btn"
                  aria-expanded={!plegada}
                >
                  <span>{sec.titulo}</span>
                  <ErpIcon
                    name="chevron-down"
                    size={13}
                    className={`erp-nav__chevron ${plegada ? 'erp-nav__chevron--plegado' : ''}`}
                  />
                </button>

                <div
                  className={`erp-nav__collapse ${plegada ? 'erp-nav__collapse--plegado' : ''}`}
                  aria-hidden={plegada}
                >
                  <div className="erp-nav__collapse-inner">
                    <nav>
                      {sec.items.map(m => {
                        const activo = esModuloActivo(m);
                        return (
                          <Link
                            key={m.id}
                            href={m.href}
                            tabIndex={plegada ? -1 : undefined}
                            onClick={() => {
                              if (m.pathnameBase === '/catalogo-admin') {
                                const destTab = m.tabCatalogo === 'banners' ? 'banners' : 'productos';
                                setTabCatalogoActivo(destTab);
                                if (typeof window !== 'undefined') {
                                  window.dispatchEvent(new CustomEvent('sige-catalogo-tab', { detail: destTab }));
                                }
                              }
                            }}
                            className={`erp-nav__link ${activo ? 'erp-nav__link--activo' : ''}`}
                          >
                            <ErpIcon name={m.icono} size={16} />
                            <span style={{ flex: 1 }}>{m.nombre}</span>
                          </Link>
                        );
                      })}
                    </nav>
                  </div>
                </div>
              </div>
            );
          })}

          {dinamicosPersonalizados.length > 0 && (
            <div className="erp-nav__seccion">
              <button
                type="button"
                onClick={() => alternarSeccion('personalizadas')}
                className="erp-nav__grupo-btn"
                aria-expanded={!seccionesPlegadas.personalizadas}
              >
                <span>Áreas Personalizadas</span>
                <ErpIcon
                  name="chevron-down"
                  size={13}
                  className={`erp-nav__chevron ${seccionesPlegadas.personalizadas ? 'erp-nav__chevron--plegado' : ''}`}
                />
              </button>

              <div
                className={`erp-nav__collapse ${seccionesPlegadas.personalizadas ? 'erp-nav__collapse--plegado' : ''}`}
                aria-hidden={Boolean(seccionesPlegadas.personalizadas)}
              >
                <div className="erp-nav__collapse-inner">
                  <nav>
                    {dinamicosPersonalizados.map(mod => {
                      const ruta = `/modulo/${mod.slug}`;
                      const activo = pathname === ruta;
                      const nombreIcono = ICONOS_VALIDOS_MODULO.includes(mod.icono) ? mod.icono : 'folder';
                      return (
                        <Link
                          key={mod.id_modulo}
                          href={ruta}
                          tabIndex={seccionesPlegadas.personalizadas ? -1 : undefined}
                          className={`erp-nav__link ${activo ? 'erp-nav__link--activo' : ''}`}
                        >
                          <ErpIcon name={nombreIcono} size={16} />
                          <div style={{ flex: 1, lineHeight: 1.25 }}>
                            <div style={{ fontSize: 13 }}>{mod.nombre_modulo}</div>
                            <small style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.5)' }}>{mod.area_departamento}</small>
                          </div>
                        </Link>
                      );
                    })}
                  </nav>
                </div>
              </div>
            </div>
          )}

          {usuario.rol === 'admin' && (
            <div className="erp-nav__add-wrap">
              <button
                type="button"
                onClick={() => {
                  setCerrandoModal(false);
                  setModalAbierto(true);
                }}
                className="erp-nav__add-btn"
              >
                <span className="erp-nav__add-ico" aria-hidden="true">
                  <ErpIcon name="plus" size={13} />
                </span>
                <span>Nueva Área / Módulo</span>
              </button>
            </div>
          )}
        </div>

        <div className="erp-sidebar__footer">
          <a href="/" target="_blank" rel="noopener noreferrer" className="erp-sidebar__store-link">
            <ErpIcon name="store" size={16} />
            <span style={{ flex: 1 }}>Tienda en Línea</span>
            <ErpIcon name="external" size={13} className="erp-sidebar__store-ext" />
          </a>
          <button
            type="button"
            onClick={cerrarSesion}
            disabled={cerrandoSesion}
            className="erp-sidebar__logout-btn"
          >
            <span className="erp-sidebar__logout-ico" aria-hidden="true">
              <ErpIcon name="logout" size={16} />
            </span>
            <span>{cerrandoSesion ? 'Cerrando sesión...' : 'Cerrar Sesión'}</span>
          </button>
        </div>
      </aside>

      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <header className="erp-topbar" style={{ zIndex: 'var(--erp-z-topbar)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, minWidth: 0 }}>
            <span style={{ color: 'var(--erp-text-muted)', fontWeight: 500 }}>SIGE Candy</span>
            {seccionActivaNombre && (
              <>
                <span style={{ color: 'var(--erp-border-strong)' }}>/</span>
                <span style={{ color: 'var(--erp-text-2)', fontWeight: 500 }}>{seccionActivaNombre}</span>
              </>
            )}
            <span style={{ color: 'var(--erp-border-strong)' }}>/</span>
            <span style={{ fontWeight: 700, color: 'var(--erp-text)' }}>
              {tituloActual}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexShrink: 0 }}>
            <TopbarCortePill />

            <div style={{ height: 22, width: 1, background: 'var(--erp-border)' }} />

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ textAlign: 'right', lineHeight: 1.25 }}>
                <b style={{ fontSize: 13, fontWeight: 600, display: 'block', color: 'var(--erp-text)' }}>
                  {usuario.nombre}
                </b>
                <small style={{ fontSize: 11, color: 'var(--erp-text-muted)', fontWeight: 500 }}>
                  {obtenerSubtituloPerfil(usuario)}
                </small>
              </div>
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 10,
                  background: 'var(--erp-uva)',
                  color: '#FFFFFF',
                  display: 'grid',
                  placeItems: 'center',
                  fontWeight: 700,
                  fontSize: 13,
                  letterSpacing: '0.02em',
                  flexShrink: 0
                }}
              >
                {usuario.nombre?.charAt(0).toUpperCase()}
              </div>
            </div>
          </div>
        </header>

        <main key={pathname} className="erp-main erp-page-transition">{children}</main>
      </div>

      {modalAbierto && (
        <div
          className={`erp-modal-overlay ${cerrandoModal ? 'saliendo' : ''}`}
          onClick={cerrarModalModulo}
          role="dialog"
          aria-modal="true"
          aria-labelledby="erp-modal-modulo-titulo"
        >
          <form
            onSubmit={crearModuloDinamico}
            onClick={e => e.stopPropagation()}
            className={`erp-modal ${cerrandoModal ? 'saliendo' : ''}`}
          >
            <div className="erp-modal__head">
              <div className="erp-modal__title" id="erp-modal-modulo-titulo">
                <span className="erp-modal__title-ico">
                  <ErpIcon name="plus" size={17} />
                </span>
                <div>
                  <div>Nueva Área o Módulo</div>
                  <div className="erp-modal__subtitle">Se integra al menú lateral de SIGE Candy al guardar.</div>
                </div>
              </div>
              <button
                type="button"
                onClick={cerrarModalModulo}
                disabled={guardandoModulo}
                className="erp-modal__close"
                aria-label="Cerrar ventana"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            <div className="erp-modal__body">
              <div style={{ display: 'grid', gap: 15 }}>
                <div>
                  <label className="erp-label">Nombre del Módulo *</label>
                  <input
                    required
                    disabled={guardandoModulo}
                    className="erp-input"
                    placeholder="Ej. Proveedores, Compras o Insumos"
                    value={nuevoModulo.nombre_modulo}
                    onChange={e => setNuevoModulo({ ...nuevoModulo, nombre_modulo: e.target.value })}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label className="erp-label">Sección / Área *</label>
                    <ErpSelect
                      disabled={guardandoModulo}
                      value={nuevoModulo.area_departamento}
                      onChange={val => setNuevoModulo({ ...nuevoModulo, area_departamento: val })}
                      options={OPCIONES_SECCION_MODULO}
                    />
                  </div>
                  <div>
                    <label className="erp-label">Ícono Corporativo</label>
                    <ErpSelect
                      disabled={guardandoModulo}
                      value={nuevoModulo.icono}
                      onChange={val => setNuevoModulo({ ...nuevoModulo, icono: val })}
                      options={ICONOS_DISPONIBLES}
                    />
                  </div>
                </div>

                <div>
                  <label className="erp-label">Objetivo operativo del módulo</label>
                  <input
                    disabled={guardandoModulo}
                    className="erp-input"
                    placeholder="Descripción breve de las funciones del área"
                    value={nuevoModulo.descripcion}
                    onChange={e => setNuevoModulo({ ...nuevoModulo, descripcion: e.target.value })}
                  />
                </div>

                <div>
                  <label className="erp-label">Campos de captura (separados por coma) *</label>
                  <input
                    required
                    disabled={guardandoModulo}
                    className="erp-input"
                    value={nuevoModulo.campos_texto}
                    onChange={e => setNuevoModulo({ ...nuevoModulo, campos_texto: e.target.value })}
                  />
                  <small style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', display: 'block', marginTop: 5 }}>
                    Se generará la estructura de tabla y formulario automáticamente en la base de datos.
                  </small>
                </div>
              </div>
            </div>

            <div className="erp-modal__foot">
              <button
                type="button"
                onClick={cerrarModalModulo}
                disabled={guardandoModulo}
                className="erp-btn erp-btn--secundario erp-btn--pill"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={guardandoModulo}
                className="erp-btn erp-btn--primario erp-btn--pill"
              >
                <ErpIcon name="check" size={15} />
                <span>{guardandoModulo ? 'Creando...' : 'Crear Módulo'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      <ErpToastHost />
    </div>
  );
}