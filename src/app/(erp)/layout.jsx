'use client';

/**
 * @module src/app/(erp)/layout.jsx
 * @description Shell corporativo principal de SIGE Candy (grupo de rutas `(erp)`).
 * Envuelve todas las pantallas internas con la barra lateral RBAC, cabecera con
 * breadcrumbs, buscador rápido `Ctrl + K` (`ErpCommandPalette`), indicador `En línea`,
 * perfil del colaborador activo y host global de notificaciones.
 *
 * Cómo funciona internamente:
 * - Omite el shell en `/login` para renderizar la pantalla de autenticación a pantalla completa.
 * - Verifica la sesión activa del colaborador desde `localStorage.getItem('candy_erp_sesion')`
 *   y redirige a `/login` si no existe o está corrupta (`RN_S01`).
 * - Construye la navegación lateral con un acceso universal superior a `Inicio` (`/inicio`)
 *   visible para todos los roles autenticados, seguido de 5 secciones plegables (`Administración`,
 *   `Marketing y publicidad`, `Ventas`, `Almacén`, `Usuarios`) más `Áreas Personalizadas`,
 *   filtrando cada módulo según el rol autenticado (`admin`, `almacen_2norte`, `cajero_sucursal`, `asesor_crm`).
 * - Sincroniza en tiempo real los módulos personalizados desde `tbl_modulos_erp` vía
 *   Supabase Realtime y permite al rol `admin` crear nuevas áreas dinámicas (`/modulo/[slug]`).
 * - Incluye barra lateral moderna colapsable (`256px` expandida / `74px` modo solo íconos con
 *   persistencia en `localStorage['sige_erp_sidebar_colapsado']`, botón flotante en el borde
 *   derecho por encima del Topbar, tooltips portaleados sin recorte, emblema vectorial
 *   `<ErpAbejitaIcon variant="magenta" />` en círculo blanco limpio, transición anti-reflow y
 *   acción `Nueva Área / Módulo` integrada en `Administración`).
 * - Registra el cierre de sesión en `tbl_bitacora_auditoria` antes de limpiar `localStorage`
 *   y ejecutar `supabase.auth.signOut()`.
 *
 * Tablas de Supabase y eventos:
 * - `tbl_modulos_erp` (lectura, inserción y suscripción Realtime).
 * - `tbl_bitacora_auditoria` (registro de cierre de sesión vía `registrarCierreSesion`).
 * - `localStorage['candy_erp_sesion']` y evento `window` personalizado `sige-catalogo-tab`.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { registrarCierreSesion } from '@/lib/erp/auditoria';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import ErpAbejitaIcon from '@/components/erp/ErpAbejitaIcon';
import ErpCommandPalette from '@/components/erp/ErpCommandPalette';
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
        roles: ['admin']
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
        id: 'promociones-banners',
        href: '/catalogo-admin?tab=banners',
        pathnameBase: '/catalogo-admin',
        tabCatalogo: 'banners',
        nombre: 'Promociones y Banners',
        icono: 'megaphone',
        roles: ['admin', 'marketing']
      },
      {
        id: 'cupones-recetas',
        href: '/cupones-recetas',
        pathnameBase: '/cupones-recetas',
        nombre: 'Cupones y Recetas',
        icono: 'star',
        roles: ['admin', 'marketing']
      }
    ]
  },
  {
    id: 'ventas',
    titulo: 'Ventas',
    modulos: [
      {
        id: 'catalogo-admin',
        href: '/catalogo-admin',
        pathnameBase: '/catalogo-admin',
        tabCatalogo: 'productos',
        nombre: 'Catálogo y Precios',
        icono: 'tag',
        roles: ['admin', 'marketing', 'asesor_crm']
      },
      {
        id: 'pedidos-web',
        href: '/pedidos-web',
        pathnameBase: '/pedidos-web',
        nombre: 'Pedidos y Pagos Web',
        icono: 'truck',
        roles: ['admin', 'asesor_crm']
      },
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
      },
      {
        id: 'facturacion-cfdi',
        href: '/facturacion-cfdi',
        pathnameBase: '/facturacion-cfdi',
        nombre: 'Facturación CFDI 4.0',
        icono: 'wallet',
        roles: ['admin', 'asesor_crm']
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
  marketing: 'Marketing y Publicidad',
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

/* ─────────── COMPONENTE PRINCIPAL DEL SHELL SIGE CANDY ─────────── */

/**
 * Layout envolvente del Back-Office SIGE Candy.
 * Gestiona la sesión del colaborador en cliente, navegación RBAC fija y dinámica,
 * creación de módulos dinámicos y cierre de sesión.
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
  const [sidebarColapsado, setSidebarColapsado] = useState(false);
  const [tooltipSidebar, setTooltipSidebar] = useState(null);
  const [paletaAbierta, setPaletaAbierta] = useState(false);
  const [esMac, setEsMac] = useState(false);

  // Hidrata la preferencia de sidebar colapsado y plataforma de teclado en cliente sin warnings SSR.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      try {
        setSidebarColapsado(localStorage.getItem('sige_erp_sidebar_colapsado') === '1');
      } catch {
        setSidebarColapsado(false);
      }
      if (typeof navigator !== 'undefined') {
        const plat = String(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '');
        setEsMac(/mac|iphone|ipad/i.test(plat));
      }
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const abrirPaleta = useCallback(() => setPaletaAbierta(true), []);
  const cerrarPaleta = useCallback(() => setPaletaAbierta(false), []);

  /**
   * Construye los encabezados de autenticación para consultar `GET /api/erp/busqueda-global`.
   * Prioriza el token JWT de Supabase Auth y adjunta el correo de sesión local únicamente para
   * que el servidor aplique el respaldo controlado en entornos de desarrollo.
   *
   * @returns {Promise<Record<string, string>>} Encabezados HTTP para la petición de búsqueda.
   */
  const obtenerHeadersBusqueda = useCallback(async () => {
    const headers = {};
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }
    } catch {}

    if (usuario?.correo) {
      headers['x-erp-demo-email'] = usuario.correo;
    }
    return headers;
  }, [supabase, usuario]);

  /**
   * Alterna el modo expandido (`256px`) y colapsado solo íconos (`74px`) del sidebar,
   * persistiendo la preferencia en `localStorage` y limpiando tooltips activos.
   *
   * @returns {void}
   */
  const alternarSidebar = useCallback(() => {
    setTooltipSidebar(null);
    setSidebarColapsado(prev => {
      const siguiente = !prev;
      try {
        localStorage.setItem('sige_erp_sidebar_colapsado', siguiente ? '1' : '0');
      } catch {}
      return siguiente;
    });
  }, []);

  /**
   * Posiciona y muestra el tooltip corporativo flotante al pasar el cursor o enfocar un ícono
   * cuando el sidebar está en modo colapsado (renderizado vía portal para evitar recorte por scroll).
   *
   * @param {React.SyntheticEvent<HTMLElement>} e Evento `mouseenter` o `focus` del enlace/botón.
   * @param {string} texto Etiqueta completa del módulo o acción.
   * @returns {void}
   */
  const mostrarTooltipSidebar = useCallback(
    (e, texto) => {
      if (!sidebarColapsado || !texto) return;
      const rect = e.currentTarget.getBoundingClientRect();
      setTooltipSidebar({
        texto,
        top: rect.top + rect.height / 2,
        left: rect.right + 12
      });
    },
    [sidebarColapsado]
  );

  /**
   * Oculta el tooltip flotante del sidebar colapsado.
   *
   * @returns {void}
   */
  const ocultarTooltipSidebar = useCallback(() => {
    setTooltipSidebar(null);
  }, []);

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

  const esInicioActivo = pathname === '/inicio';
  let seccionActivaNombre = '';
  let moduloActivoObj = null;
  if (!esInicioActivo) {
    for (const sec of seccionesVisibles) {
      const hit = sec.items.find(it => esModuloActivo(it));
      if (hit) {
        seccionActivaNombre = sec.titulo;
        moduloActivoObj = hit;
        break;
      }
    }
  }
  const moduloDinamicoExtra = dinamicosPersonalizados.find(m => `/modulo/${m.slug}` === pathname);
  if (!esInicioActivo && !moduloActivoObj && moduloDinamicoExtra) {
    seccionActivaNombre = moduloDinamicoExtra.area_departamento || 'Áreas Personalizadas';
  }
  const tituloActual = esInicioActivo
    ? 'Inicio'
    : moduloActivoObj?.nombre || moduloDinamicoExtra?.nombre_modulo || 'Módulo Operativo';

  // Índice RBAC de módulos disponibles para la paleta de búsqueda rápida (Ctrl + K)
  const modulosPaleta = [
    {
      id: 'inicio',
      nombre: 'Inicio',
      seccion: 'General',
      href: '/inicio',
      pathnameBase: '/inicio',
      icono: 'home',
      palabrasClave: 'bienvenida home principal'
    },
    ...seccionesVisibles.flatMap(sec =>
      sec.items.map(m => ({
        id: m.id,
        nombre: m.nombre,
        seccion: sec.titulo,
        href: m.href,
        pathnameBase: m.pathnameBase,
        tabCatalogo: m.tabCatalogo,
        icono: m.icono
      }))
    ),
    ...dinamicosPersonalizados.map(mod => ({
      id: `din-per-${mod.id_modulo}`,
      nombre: mod.nombre_modulo,
      seccion: mod.area_departamento || 'Áreas Personalizadas',
      href: `/modulo/${mod.slug}`,
      pathnameBase: `/modulo/${mod.slug}`,
      icono: ICONOS_VALIDOS_MODULO.includes(mod.icono) ? mod.icono : 'folder'
    }))
  ];

  /**
   * Navega al módulo o registro seleccionado desde `ErpCommandPalette`, sincronizando la
   * sub-pestaña cuando el destino es `/catalogo-admin` y despachando `sige-ver-registro`
   * cuando el registro pertenece a la misma ruta ya montada para abrir su detalle al instante.
   *
   * @param {object} item Elemento seleccionado de la paleta (módulo local o registro remoto).
   * @returns {void}
   */
  function manejarSeleccionPaleta(item) {
    if (!item?.href) return;

    let rutaDestino = item.pathnameBase || item.href;
    let verParam = null;
    let buscarParam = null;
    let tabParam = null;

    if (typeof window !== 'undefined') {
      try {
        const parsed = new URL(item.href, window.location.origin);
        rutaDestino = parsed.pathname;
        verParam = parsed.searchParams.get('ver');
        buscarParam = parsed.searchParams.get('buscar');
        tabParam = parsed.searchParams.get('tab');
      } catch {}
    }

    if (rutaDestino === '/catalogo-admin') {
      const destTab =
        item.tabCatalogo === 'banners' || tabParam === 'banners' ? 'banners' : 'productos';
      setTabCatalogoActivo(destTab);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('sige-catalogo-tab', { detail: destTab }));
      }
    }

    router.push(item.href);

    if (typeof window !== 'undefined' && (verParam || buscarParam) && pathname === rutaDestino) {
      window.dispatchEvent(
        new CustomEvent('sige-ver-registro', {
          detail: { ruta: rutaDestino, ver: verParam, buscar: buscarParam },
        })
      );
    }
  }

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
    <div className={`erp-shell ${sidebarColapsado ? 'erp-shell--colapsado' : ''}`}>
      <style>{`
        /* Por qué: globals.css define border: 3px solid var(--fondo) en el thumb global;
           al reiniciar border: none aquí y separar Firefox vía @supports not selector(...),
           se elimina por completo la barra blanca sólida y las flechas nativas en Windows/Chrome. */
        .erp-sidebar__scroll {
          flex: 1;
          min-height: 0;
          overflow-x: hidden;
          overflow-y: auto;
          padding: 12px 10px 16px;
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
        /* Enlace superior universal Inicio (antes de ADMINISTRACIÓN) */
        .erp-nav__home-wrap {
          margin-bottom: 10px;
          padding-bottom: 10px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.07);
        }
        /* Secciones plegables con slot de altura fija (24px) para cero salto vertical al expandir */
        .erp-nav__seccion {
          margin-top: 12px;
        }
        .erp-nav__seccion:first-of-type {
          margin-top: 0;
        }
        .erp-nav__seccion-head {
          position: relative;
          height: 24px;
          min-height: 24px;
          margin: 0 0 3px;
          display: flex;
          align-items: center;
          flex-shrink: 0;
        }
        .erp-nav__seccion-line {
          position: absolute;
          left: 10px;
          right: 10px;
          top: 50%;
          height: 1px;
          background: rgba(255, 255, 255, 0.09);
          opacity: 0;
          pointer-events: none;
          transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-shell--colapsado .erp-nav__seccion-line {
          opacity: 1;
        }
        .erp-nav__grupo-btn {
          width: 100%;
          height: 24px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          background: none;
          border: none;
          cursor: pointer;
          padding: 0 10px;
          margin: 0;
          border-radius: 8px;
          font-size: 10.5px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: rgba(224, 206, 242, 0.5);
          white-space: nowrap;
          overflow: hidden;
          opacity: 1;
          transition:
            color 180ms cubic-bezier(0.22, 1, 0.36, 1),
            background-color 180ms cubic-bezier(0.22, 1, 0.36, 1),
            opacity 160ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-shell--colapsado .erp-nav__grupo-btn {
          opacity: 0;
          pointer-events: none;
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
        /* Pie anclado del sidebar unificado al estilo plano de los ítems del menú */
        .erp-sidebar__footer {
          background: transparent;
          border-top: 1px solid rgba(255, 255, 255, 0.08);
          padding: 10px 10px 22px;
          flex-shrink: 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .erp-sidebar__store-link {
          height: 38px;
          min-height: 38px;
          flex-shrink: 0;
          display: flex;
          align-items: center;
          gap: 11px;
          padding: 0 18px;
          border-radius: 10px;
          background: transparent;
          border: 1px solid transparent;
          color: rgba(237, 231, 242, 0.76);
          font-size: 13px;
          font-weight: 500;
          text-decoration: none;
          white-space: nowrap;
          overflow: hidden;
          transition:
            background-color 180ms cubic-bezier(0.22, 1, 0.36, 1),
            color 180ms cubic-bezier(0.22, 1, 0.36, 1),
            transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-sidebar__store-link > svg {
          opacity: 0.72;
          flex-shrink: 0;
          transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
        }
        .erp-sidebar__store-link:hover {
          background: rgba(255, 255, 255, 0.06);
          color: #FFFFFF;
        }
        .erp-sidebar__store-link:hover > svg {
          opacity: 1;
        }
        .erp-sidebar__store-link:active {
          transform: scale(0.985);
        }
        .erp-sidebar__store-ext {
          opacity: 0.55;
          transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
          flex-shrink: 0;
        }
        .erp-shell--colapsado .erp-sidebar__store-ext {
          opacity: 0;
          width: 0;
          pointer-events: none;
        }
        .erp-sidebar__store-link:hover .erp-sidebar__store-ext {
          transform: translate(2px, -2px);
          opacity: 0.95;
        }
        .erp-sidebar__logout-btn {
          height: 38px;
          min-height: 38px;
          flex-shrink: 0;
          display: flex;
          align-items: center;
          gap: 11px;
          width: 100%;
          padding: 0 18px;
          border-radius: 10px;
          border: 1px solid transparent;
          background: transparent;
          color: #FDA4AF;
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
          text-align: left;
          white-space: nowrap;
          overflow: hidden;
          transition:
            background-color 180ms cubic-bezier(0.22, 1, 0.36, 1),
            color 180ms ease,
            transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .erp-sidebar__logout-ico {
          display: inline-flex;
          transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
          flex-shrink: 0;
        }
        .erp-sidebar__logout-btn:hover:not(:disabled) {
          background: rgba(236, 0, 140, 0.14);
          color: #FFE4E6;
        }
        .erp-sidebar__logout-btn:hover:not(:disabled) .erp-sidebar__logout-ico {
          transform: translateX(-2px);
        }
        .erp-shell--colapsado .erp-sidebar__logout-btn:hover:not(:disabled) .erp-sidebar__logout-ico {
          transform: none;
        }
        .erp-sidebar__logout-btn:active:not(:disabled) {
          transform: scale(0.985);
        }
        .erp-sidebar__logout-btn:disabled {
          opacity: 0.55;
          cursor: default;
        }
        @media (prefers-reduced-motion: reduce) {
          .erp-nav__seccion-line,
          .erp-nav__grupo-btn,
          .erp-nav__chevron,
          .erp-nav__collapse,
          .erp-nav__collapse-inner > nav,
          .erp-sidebar__store-link,
          .erp-sidebar__store-ext,
          .erp-sidebar__logout-btn,
          .erp-sidebar__logout-ico {
            transition: none !important;
          }
          .erp-sidebar__store-link:active,
          .erp-sidebar__store-link:hover .erp-sidebar__store-ext,
          .erp-sidebar__logout-btn:active,
          .erp-sidebar__logout-btn:hover:not(:disabled) .erp-sidebar__logout-ico {
            transform: none !important;
          }
        }
      `}</style>

      <aside className="erp-sidebar">
        {/* Botón circular flotante en el borde derecho para colapsar / expandir el sidebar */}
        <button
          type="button"
          onClick={alternarSidebar}
          aria-expanded={!sidebarColapsado}
          aria-label={sidebarColapsado ? 'Expandir menú lateral' : 'Colapsar menú lateral'}
          title={sidebarColapsado ? 'Expandir menú' : 'Colapsar menú'}
          className="erp-sidebar__toggle"
        >
          <ErpIcon
            name="chevron-left"
            size={14}
            className={`erp-sidebar__toggle-chev ${sidebarColapsado ? 'rotado' : ''}`}
          />
        </button>

        <Link
          href="/inicio"
          className="erp-sidebar__brand erp-sidebar__brand--link"
          aria-label="Ir a Inicio de SIGE Candy"
          onMouseEnter={e => mostrarTooltipSidebar(e, 'SIGE Candy · Inicio')}
          onMouseLeave={ocultarTooltipSidebar}
          onFocus={e => mostrarTooltipSidebar(e, 'SIGE Candy · Inicio')}
          onBlur={ocultarTooltipSidebar}
        >
          <span className="erp-sidebar__brand-circle" aria-hidden="true">
            <ErpAbejitaIcon
              variant="magenta"
              size={22}
              className="erp-sidebar__brand-ico"
              aria-hidden
            />
          </span>
          <div className="erp-sidebar__brand-text erp-sidebar__label">
            <span className="erp-sidebar__brand-title">SIGE Candy</span>
            <span className="erp-sidebar__brand-sub">
              <span className="erp-sidebar__status-dot" aria-hidden="true" />
              <span>Sucursal 2 Norte</span>
            </span>
          </div>
        </Link>

        <div className="erp-sidebar__scroll" onScroll={ocultarTooltipSidebar}>
          {/* Acceso universal de Inicio visible para todos los roles autenticados */}
          <nav className="erp-nav__home-wrap" aria-label="Inicio de SIGE Candy">
            <Link
              href="/inicio"
              onClick={ocultarTooltipSidebar}
              onMouseEnter={e => mostrarTooltipSidebar(e, 'Inicio')}
              onMouseLeave={ocultarTooltipSidebar}
              onFocus={e => mostrarTooltipSidebar(e, 'Inicio')}
              onBlur={ocultarTooltipSidebar}
              aria-label="Inicio"
              className={`erp-nav__link ${esInicioActivo ? 'erp-nav__link--activo' : ''}`}
            >
              <ErpIcon name="home" size={16} />
              <span className="erp-sidebar__label">Inicio</span>
            </Link>
          </nav>

          {seccionesVisibles.map((sec, idxSec) => {
            const plegada = !sidebarColapsado && Boolean(seccionesPlegadas[sec.id]);
            return (
              <div key={sec.id} className="erp-nav__seccion">
                <div className="erp-nav__seccion-head">
                  {idxSec > 0 && <span className="erp-nav__seccion-line" aria-hidden="true" />}
                  <button
                    type="button"
                    tabIndex={sidebarColapsado ? -1 : undefined}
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
                </div>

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
                            aria-label={m.nombre}
                            onMouseEnter={e => mostrarTooltipSidebar(e, m.nombre)}
                            onMouseLeave={ocultarTooltipSidebar}
                            onFocus={e => mostrarTooltipSidebar(e, m.nombre)}
                            onBlur={ocultarTooltipSidebar}
                            onClick={() => {
                              ocultarTooltipSidebar();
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
                            <span className="erp-sidebar__label">{m.nombre}</span>
                          </Link>
                        );
                      })}
                      {/* Acción Nueva Área / Módulo integrada en ADMINISTRACIÓN con el mismo diseño de menú */}
                      {sec.id === 'administracion' && usuario.rol === 'admin' && (
                        <button
                          type="button"
                          tabIndex={plegada ? -1 : undefined}
                          aria-label="Nueva Área o Módulo"
                          onMouseEnter={e => mostrarTooltipSidebar(e, 'Nueva Área / Módulo')}
                          onMouseLeave={ocultarTooltipSidebar}
                          onFocus={e => mostrarTooltipSidebar(e, 'Nueva Área / Módulo')}
                          onBlur={ocultarTooltipSidebar}
                          onClick={() => {
                            ocultarTooltipSidebar();
                            setCerrandoModal(false);
                            setModalAbierto(true);
                          }}
                          className="erp-nav__link"
                        >
                          <ErpIcon name="plus" size={16} />
                          <span className="erp-sidebar__label">Nueva Área / Módulo</span>
                        </button>
                      )}
                    </nav>
                  </div>
                </div>
              </div>
            );
          })}

          {dinamicosPersonalizados.length > 0 && (
            <div className="erp-nav__seccion">
              <div className="erp-nav__seccion-head">
                <span className="erp-nav__seccion-line" aria-hidden="true" />
                <button
                  type="button"
                  tabIndex={sidebarColapsado ? -1 : undefined}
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
              </div>

              <div
                className={`erp-nav__collapse ${!sidebarColapsado && seccionesPlegadas.personalizadas ? 'erp-nav__collapse--plegado' : ''}`}
                aria-hidden={!sidebarColapsado && Boolean(seccionesPlegadas.personalizadas)}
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
                          tabIndex={!sidebarColapsado && seccionesPlegadas.personalizadas ? -1 : undefined}
                          aria-label={mod.nombre_modulo}
                          onClick={ocultarTooltipSidebar}
                          onMouseEnter={e => mostrarTooltipSidebar(e, mod.nombre_modulo)}
                          onMouseLeave={ocultarTooltipSidebar}
                          onFocus={e => mostrarTooltipSidebar(e, mod.nombre_modulo)}
                          onBlur={ocultarTooltipSidebar}
                          className={`erp-nav__link ${activo ? 'erp-nav__link--activo' : ''}`}
                        >
                          <ErpIcon name={nombreIcono} size={16} />
                          <span className="erp-sidebar__label" style={{ lineHeight: 1.25 }}>
                            {mod.nombre_modulo}
                          </span>
                        </Link>
                      );
                    })}
                  </nav>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="erp-sidebar__footer">
          <a
            href="/"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Tienda en Línea"
            onMouseEnter={e => mostrarTooltipSidebar(e, 'Tienda en Línea')}
            onMouseLeave={ocultarTooltipSidebar}
            onFocus={e => mostrarTooltipSidebar(e, 'Tienda en Línea')}
            onBlur={ocultarTooltipSidebar}
            className="erp-sidebar__store-link"
          >
            <ErpIcon name="store" size={16} />
            <span className="erp-sidebar__label">Tienda en Línea</span>
            <ErpIcon name="external" size={13} className="erp-sidebar__store-ext" />
          </a>
          <button
            type="button"
            onClick={() => {
              ocultarTooltipSidebar();
              cerrarSesion();
            }}
            disabled={cerrandoSesion}
            aria-label="Cerrar Sesión"
            onMouseEnter={e => mostrarTooltipSidebar(e, cerrandoSesion ? 'Cerrando sesión...' : 'Cerrar Sesión')}
            onMouseLeave={ocultarTooltipSidebar}
            onFocus={e => mostrarTooltipSidebar(e, cerrandoSesion ? 'Cerrando sesión...' : 'Cerrar Sesión')}
            onBlur={ocultarTooltipSidebar}
            className="erp-sidebar__logout-btn"
          >
            <span className="erp-sidebar__logout-ico" aria-hidden="true">
              <ErpIcon name="logout" size={16} />
            </span>
            <span className="erp-sidebar__label">
              {cerrandoSesion ? 'Cerrando sesión...' : 'Cerrar Sesión'}
            </span>
          </button>
        </div>
      </aside>

      <div className="erp-content-wrap">
        <header className="erp-topbar" style={{ zIndex: 'var(--erp-z-topbar)' }}>
          {/* Izquierda: Breadcrumb de ubicación */}
          <div className="erp-topbar__crumb">
            <span style={{ color: 'var(--erp-text-muted)', fontWeight: 500, flexShrink: 0 }}>SIGE Candy</span>
            {seccionActivaNombre && (
              <>
                <span style={{ color: 'var(--erp-border-strong)', flexShrink: 0 }}>/</span>
                <span className="erp-topbar__crumb-mid">{seccionActivaNombre}</span>
              </>
            )}
            <span style={{ color: 'var(--erp-border-strong)', flexShrink: 0 }}>/</span>
            <span className="erp-topbar__crumb-cur">{tituloActual}</span>
          </div>

          {/* Centro: Buscador rápido píldora Ctrl + K */}
          <button
            type="button"
            onClick={abrirPaleta}
            className="erp-topbar__search"
            aria-label="Abrir búsqueda rápida de módulos"
          >
            <ErpIcon name="search" size={15} className="erp-topbar__search-ico" />
            <span className="erp-topbar__search-placeholder">Buscar módulo, cliente, pedido...</span>
            <kbd className="erp-topbar__search-kbd">{esMac ? '⌘ K' : 'Ctrl + K'}</kbd>
          </button>

          {/* Derecha: Píldora En línea + Perfil de usuario */}
          <div className="erp-topbar__right">
            <span className="erp-topbar__online" title="Conexión activa con SIGE Candy">
              <span className="erp-topbar__online-dot" aria-hidden="true" />
              <span>En línea</span>
            </span>

            <div className="erp-topbar__user">
              <div className="erp-topbar__user-info">
                <b className="erp-topbar__user-name" title={usuario.nombre}>
                  {usuario.nombre}
                </b>
                <small className="erp-topbar__user-role">
                  {obtenerSubtituloPerfil(usuario)}
                </small>
              </div>
              <div className="erp-topbar__avatar" aria-hidden="true">
                {usuario.nombre?.charAt(0).toUpperCase()}
              </div>
            </div>
          </div>
        </header>

        <main key={pathname} className={`erp-main erp-page-transition ${esInicioActivo ? 'erp-main--welcome' : ''}`}>{children}</main>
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

      {sidebarColapsado && tooltipSidebar && typeof document !== 'undefined' && createPortal(
        <div
          className="erp-sidebar-tooltip"
          role="tooltip"
          style={{ top: tooltipSidebar.top, left: tooltipSidebar.left }}
        >
          {tooltipSidebar.texto}
        </div>,
        document.body
      )}

      <ErpCommandPalette
        abierto={paletaAbierta}
        onAbrir={abrirPaleta}
        onCerrar={cerrarPaleta}
        modulos={modulosPaleta}
        obtenerHeadersAuth={obtenerHeadersBusqueda}
        onSeleccionar={manejarSeleccionPaleta}
      />

      <ErpToastHost />
    </div>
  );
}