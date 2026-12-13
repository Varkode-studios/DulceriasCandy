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

import { useEffect, useMemo, useState } from 'react';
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
  const [horaPuebla, setHoraPuebla] = useState('');
  const [antesDeCorte, setAntesDeCorte] = useState(true);
  const [modalAbierto, setModalAbierto] = useState(false);
  const [cerrandoModal, setCerrandoModal] = useState(false);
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

  // Por qué: el corte operativo oficial de Sucursal 2 Norte es a las 16:30:00 hrs hora local de Puebla;
  // al formatear en 24h (`HH:mm:ss`) con padding de dos dígitos, la comparación lexicográfica es exacta.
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
      setHoraPuebla(formato);
      setAntesDeCorte(formato <= '16:30:00');
    };
    actualizarReloj();
    const timer = setInterval(actualizarReloj, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (pathname === '/login') {
      setCerrandoSesion(false);
      return;
    }

    const sesionGuardada = localStorage.getItem('candy_erp_sesion');
    if (!sesionGuardada) {
      router.push('/login');
      return;
    }
    try {
      setUsuario(JSON.parse(sesionGuardada));
    } catch {
      router.push('/login');
    }

    cargarModulosDinamicos();

    const canal = supabase
      .channel('menu-modulos-erp')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_modulos_erp' }, () => {
        cargarModulosDinamicos();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(canal);
    };
  }, [pathname, router, supabase]);

  /* ─────────── MANEJADORES DE MÓDULOS DINÁMICOS Y SESIÓN ─────────── */

  /**
   * Cierra el modal de alta de módulo dinámico respetando la duración de la animación CSS (200 ms).
   *
   * @returns {void}
   */
  function cerrarModalModulo() {
    if (cerrandoModal) return;
    setCerrandoModal(true);
    setTimeout(() => {
      setModalAbierto(false);
      setCerrandoModal(false);
    }, 200);
  }

  useEffect(() => {
    if (!modalAbierto) return;
    const alEscape = e => {
      if (e.key === 'Escape') cerrarModalModulo();
    };
    document.addEventListener('keydown', alEscape);
    return () => document.removeEventListener('keydown', alEscape);
  }, [modalAbierto, cerrandoModal]);

  /**
   * Consulta los módulos dinámicos activos registrados en `tbl_modulos_erp`
   * para inyectarlos en el menú lateral según el área y permisos RBAC.
   *
   * @returns {Promise<void>}
   */
  async function cargarModulosDinamicos() {
    const { data } = await supabase
      .from('tbl_modulos_erp')
      .select('*')
      .eq('activo', true)
      .order('id_modulo');
    if (data) setModulosDinamicos(data);
  }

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
      cerrarModalModulo();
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
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--fondo)', fontSize: 13.5, color: 'var(--texto-2)' }}>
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
        /* Por qué: overflow-x: hidden evita que transform: translateX(3px) al hacer hover
           en .erp-nav__link genere una barra de scroll horizontal blanca en Chromium/Opera;
           el track transparente y scrollbar-color mantienen el scroll vertical discreto sobre uva. */
        .erp-sidebar__scroll {
          flex: 1;
          min-height: 0;
          overflow-x: hidden;
          overflow-y: auto;
          padding-right: 4px;
          scrollbar-width: thin;
          scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
        }
        .erp-sidebar__scroll::-webkit-scrollbar {
          width: 4px;
          height: 0;
        }
        .erp-sidebar__scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .erp-sidebar__scroll::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.16);
          border-radius: 4px;
        }
        .erp-sidebar__scroll::-webkit-scrollbar-corner {
          background: transparent;
        }
        .erp-nav__seccion {
          padding-top: 8px;
          margin-top: 8px;
          border-top: 1px solid rgba(255, 255, 255, 0.07);
        }
        .erp-nav__seccion:first-child {
          padding-top: 0;
          margin-top: 0;
          border-top: none;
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
          border-radius: 6px;
          font-size: 10.5px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.07em;
          color: rgba(237, 231, 242, 0.52);
          transition: color 0.16s ease, background 0.16s ease;
        }
        .erp-nav__grupo-btn:hover {
          color: rgba(255, 255, 255, 0.88);
          background: rgba(255, 255, 255, 0.04);
        }
        .erp-nav__chevron {
          transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
          opacity: 0.7;
        }
        .erp-nav__chevron--plegado {
          transform: rotate(-90deg);
        }
        /* Acordeon suave con grid-template-rows (0fr -> 1fr) + deslizamiento vertical y opacidad
           para que cada seccion del sidebar se despliegue y contraiga de forma fluida */
        .erp-nav__collapse {
          display: grid;
          grid-template-rows: 1fr;
          opacity: 1;
          transition:
            grid-template-rows 0.28s cubic-bezier(0.22, 1, 0.36, 1),
            opacity 0.22s ease;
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
          transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-nav__collapse--plegado .erp-nav__collapse-inner > nav {
          transform: translateY(-6px);
        }
        .erp-layout-overlay {
          position: fixed;
          inset: 0;
          background: rgba(24, 10, 34, 0.55);
          backdrop-filter: blur(4px);
          z-index: 110;
          display: grid;
          place-items: center;
          padding: 16px;
          animation: erpLayFadeIn 0.2s ease forwards;
        }
        .erp-layout-overlay.saliendo {
          animation: erpLayFadeOut 0.2s ease forwards;
        }
        .erp-layout-modal {
          width: min(520px, 100%);
          margin: 0;
          animation: erpLayModalIn 0.22s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .erp-layout-modal.saliendo {
          animation: erpLayModalOut 0.2s cubic-bezier(0.4, 0, 1, 1) forwards;
        }
        @keyframes erpLayFadeIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes erpLayFadeOut { from { opacity: 1; } to { opacity: 0; } }
        @keyframes erpLayModalIn {
          from { opacity: 0; transform: translateY(12px) scale(0.97); }
          to   { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes erpLayModalOut {
          from { opacity: 1; transform: translateY(0) scale(1); }
          to   { opacity: 0; transform: translateY(12px) scale(0.97); }
        }
      `}</style>

      <aside className="erp-sidebar">
        <div className="erp-sidebar__brand" style={{ flexShrink: 0 }}>
          <img src="/img/LOGO CANDY.png" alt="Dulcerías Candy" onError={e => { e.currentTarget.src = '/img/ICONO.png'; }} />
          <div>
            <span className="erp-sidebar__tag">SIGE Candy</span>
            <p style={{ fontSize: 11.5, marginTop: 3, color: 'rgba(255,255,255,0.7)', fontWeight: 500 }}>
              Sucursal 2 Norte
            </p>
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
                            style={{ padding: '8px 11px' }}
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
                          style={{ padding: '8px 11px' }}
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
            <div className="erp-nav__seccion">
              <button
                type="button"
                onClick={() => {
                  setCerrandoModal(false);
                  setModalAbierto(true);
                }}
                className="erp-nav__link"
                style={{
                  padding: '8px 11px',
                  border: '1px dashed rgba(254, 221, 0, 0.35)',
                  color: 'var(--amarillo)',
                  fontWeight: 600
                }}
              >
                <ErpIcon name="plus" size={16} />
                <span>Nueva Área / Módulo</span>
              </button>
            </div>
          )}
        </div>

        <div style={{ borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 10, marginTop: 10, flexShrink: 0 }}>
          <a href="/" target="_blank" rel="noopener noreferrer" className="erp-nav__link" style={{ color: 'rgba(255,255,255,0.82)', padding: '8px 11px' }}>
            <ErpIcon name="store" size={16} />
            <span style={{ flex: 1 }}>Tienda en Línea</span>
            <ErpIcon name="external" size={13} style={{ opacity: 0.6 }} />
          </a>
          <button
            type="button"
            onClick={cerrarSesion}
            disabled={cerrandoSesion}
            className="erp-nav__link"
            style={{ color: '#FF9494', opacity: cerrandoSesion ? 0.6 : 1, padding: '8px 11px', marginBottom: 0 }}
          >
            <ErpIcon name="logout" size={16} />
            <span>{cerrandoSesion ? 'Cerrando sesión...' : 'Cerrar Sesión'}</span>
          </button>
        </div>
      </aside>

      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <header className="erp-topbar" style={{ zIndex: 60 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <span style={{ color: 'var(--tenue)', fontWeight: 500 }}>SIGE Candy</span>
            {seccionActivaNombre && (
              <>
                <span style={{ color: 'var(--linea-2)' }}>/</span>
                <span style={{ color: 'var(--texto-2)', fontWeight: 600 }}>{seccionActivaNombre}</span>
              </>
            )}
            <span style={{ color: 'var(--linea-2)' }}>/</span>
            <span style={{ fontWeight: 700, color: 'var(--texto)' }}>
              {tituloActual}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <span className={`erp-badge ${antesDeCorte ? 'erp-badge--verde' : 'erp-badge--amarillo'}`}>
              <span className="erp-badge__dot" />
              <ErpIcon name="clock" size={13} />
              <span>
                Puebla {horaPuebla} · {antesDeCorte ? 'Surtido Inmediato (< 16:30)' : 'Turno Siguiente (> 16:30)'}
              </span>
            </span>

            <div style={{ height: 24, width: 1, background: 'var(--linea)' }} />

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ textAlign: 'right', lineHeight: 1.2 }}>
                <b style={{ fontSize: 13, display: 'block', color: 'var(--texto)' }}>{usuario.nombre}</b>
                <small style={{ fontSize: 11, color: 'var(--texto-2)', fontWeight: 600 }}>
                  {ETIQUETA_ROL[usuario.rol] || usuario.rol}
                </small>
              </div>
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 8,
                  background: 'var(--uva)',
                  color: 'var(--amarillo)',
                  display: 'grid',
                  placeItems: 'center',
                  fontWeight: 700,
                  fontSize: 13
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
          className={`erp-layout-overlay ${cerrandoModal ? 'saliendo' : ''}`}
          onClick={cerrarModalModulo}
        >
          <form
            onSubmit={crearModuloDinamico}
            onClick={e => e.stopPropagation()}
            className={`erp-card erp-layout-modal ${cerrandoModal ? 'saliendo' : ''}`}
          >
            <div className="erp-card__header">
              <div className="erp-card__title">
                <ErpIcon name="plus" size={18} style={{ color: 'var(--marca)' }} />
                <span>Registrar Nueva Área o Módulo en SIGE Candy</span>
              </div>
              <button type="button" onClick={cerrarModalModulo} className="cerrar">✕</button>
            </div>

            <div style={{ display: 'grid', gap: 14 }}>
              <div>
                <label className="erp-label">Nombre del Módulo *</label>
                <input
                  required
                  className="erp-input"
                  placeholder="Nombre del departamento o módulo"
                  value={nuevoModulo.nombre_modulo}
                  onChange={e => setNuevoModulo({ ...nuevoModulo, nombre_modulo: e.target.value })}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label className="erp-label">Sección / Área *</label>
                  <ErpSelect
                    value={nuevoModulo.area_departamento}
                    onChange={val => setNuevoModulo({ ...nuevoModulo, area_departamento: val })}
                    options={OPCIONES_SECCION_MODULO}
                  />
                </div>
                <div>
                  <label className="erp-label">Ícono Corporativo</label>
                  <ErpSelect
                    value={nuevoModulo.icono}
                    onChange={val => setNuevoModulo({ ...nuevoModulo, icono: val })}
                    options={ICONOS_DISPONIBLES}
                  />
                </div>
              </div>

              <div>
                <label className="erp-label">Objetivo operativo del módulo</label>
                <input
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
                  className="erp-input"
                  value={nuevoModulo.campos_texto}
                  onChange={e => setNuevoModulo({ ...nuevoModulo, campos_texto: e.target.value })}
                />
                <small style={{ fontSize: 11.5, color: 'var(--tenue)', display: 'block', marginTop: 4 }}>
                  Se generará la estructura de tabla y formulario automáticamente en la base de datos.
                </small>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 22, paddingTop: 14, borderTop: '1px solid var(--linea)' }}>
              <button type="button" onClick={cerrarModalModulo} className="erp-btn erp-btn--secundario">
                Cancelar
              </button>
              <button type="submit" className="erp-btn erp-btn--primario">
                <ErpIcon name="check" size={16} />
                <span>Crear Módulo</span>
              </button>
            </div>
          </form>
        </div>
      )}

      <ErpToastHost />
    </div>
  );
}