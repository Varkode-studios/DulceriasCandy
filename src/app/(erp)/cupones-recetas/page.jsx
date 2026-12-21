'use client';

/**
 * @module src/app/(erp)/cupones-recetas/page.jsx
 * @description Módulo administrativo **Cupones, Recetas y Aguinaldos** de **SIGE Candy**
 * (`CUB_02` / `FA_02_01` / `FA_02_02` / `RN_02_02` / `RN_02_03` / `RN_S04`).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Disponible exclusivamente para roles `'admin'` y `'marketing'`.
 *
 * Capacidades operativas:
 * - **Cupones promocionales:** alta, edición, activación y eliminación de códigos de descuento
 *   (porcentaje, monto fijo o envío gratis) con baja automática exacta a las `23:59:59 hrs`
 *   (Puebla) y leyenda legal obligatoria de tienda en línea.
 * - **Recetas interactivas:** editor completo de recetas con ingredientes vinculados en vivo
 *   al catálogo de `tbl_productos`, selección de **sustituto automático ante agotados** y
 *   habilitación del botón *"Agregar todos los ingredientes al carrito"* en el Front-Office.
 * - **3 Plantillas Fijas de Aguinaldos:** administración en vivo de las 3 plantillas base
 *   (`Económico`, `Clásico` y `Premium`) sincronizadas directamente con el configurador
 *   *Arma tus aguinaldos* de la tienda pública.
 * - **Buscador Global (`Ctrl + K`):** soporta salto directo vía `?ver=cupon-<id>`,
 *   `?ver=receta-<id>` o `?ver=aguinaldo-<id>` y evento `sige-ver-registro`.
 *
 * Sincronización en tiempo real (Cero F5):
 * - Suscrito vía Supabase Realtime a `tbl_cupones`, `tbl_recetas`, `tbl_plantillas_aguinaldo`
 *   y `tbl_productos`, complementado con `BroadcastChannel` (`CANAL_SYNC_MARKETING` y
 *   `CANAL_SYNC_CATALOGO`) y revalidación silenciosa en `focus`/`visibilitychange`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { notificarAlerta, notificarError, notificarExito } from '@/lib/erp/notificaciones';
import {
  CANAL_SYNC_CATALOGO,
  CANAL_SYNC_MARKETING,
  publicarPingMarketing,
} from '@/lib/ecommerce/notificacionesTienda';
import { LEYENDA_LEGAL_CUPON, obtenerFechaHoyPuebla } from '@/lib/cupones';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpAlerta from '@/components/erp/ErpAlerta';
import ErpAbejitaIcon from '@/components/erp/ErpAbejitaIcon';

/* ─────────── UTILIDADES DE FORMATO Y CATÁLOGOS VISUALES ─────────── */

const ESTADO_CUPON_META = {
  vigente: { label: 'Vigente', bg: '#ECFDF5', color: '#047857', dot: '#10B981' },
  programado: { label: 'Programado', bg: '#EFF6FF', color: '#1D4ED8', dot: '#2563EB' },
  expirado: { label: 'Expirado (23:59)', bg: '#F3F4F6', color: '#4B5563', dot: '#6B7280' },
  agotado: { label: 'Límite agotado', bg: '#FFFBEB', color: '#B45309', dot: '#D97706' },
  inactivo: { label: 'Pausado', bg: '#FEF2F2', color: '#B91C1C', dot: '#EF4444' },
};

const TIPO_CUPON_LABEL = {
  porcentaje: 'Porcentaje (%)',
  monto_fijo: 'Monto fijo ($ MXN)',
  envio_gratis: 'Envío gratis',
};

const CATEGORIAS_RECETA = [
  'Postres y Mesas de Dulces',
  'Botanas Enchiladas',
  'Fiestas Infantiles',
  'Temporada y Posadas',
  'Detalles y Regalos',
];

/**
 * Formatea una cantidad a pesos mexicanos (`$150.00`).
 *
 * @param {number|string} n Monto numérico.
 * @returns {string} Cadena formateada en MXN.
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
 * Formatea una fecha `YYYY-MM-DD` a lectura corta en español de México.
 *
 * @param {string|null|undefined} fecha Fecha ISO corta.
 * @returns {string} Fecha legible o guion largo.
 */
function fechaCorta(fecha) {
  if (!fecha) return '—';
  try {
    const d = new Date(`${String(fecha).slice(0, 10)}T12:00:00`);
    return new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Mexico_City',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(d);
  } catch {
    return String(fecha).slice(0, 10);
  }
}

/**
 * Construye el estado inicial para crear un cupón nuevo con vigencia de 15 días.
 *
 * @returns {Object} Campos iniciales del formulario de cupón.
 */
function crearFormCuponInicial() {
  const hoy = obtenerFechaHoyPuebla();
  const finDate = new Date(`${hoy}T12:00:00`);
  finDate.setDate(finDate.getDate() + 15);
  const finStr = obtenerFechaHoyPuebla(finDate);
  return {
    id_cupon: null,
    codigo: '',
    titulo: '',
    descripcion: '',
    tipo_descuento: 'porcentaje',
    valor_descuento: '10',
    monto_minimo: '300',
    descuento_maximo: '',
    usos_maximos: '',
    fecha_inicio: hoy,
    fecha_fin: finStr,
    solo_miembros_plus: false,
    activo: true,
  };
}

/**
 * Construye el estado inicial para crear una receta interactiva nueva.
 *
 * @returns {Object} Campos iniciales del formulario de receta.
 */
function crearFormRecetaInicial() {
  return {
    id_receta: null,
    titulo: '',
    descripcion: '',
    categoria: CATEGORIAS_RECETA[0],
    tiempo_minutos: '20',
    porciones: '10 porciones',
    dificultad: 'Fácil',
    imagen_url: '',
    pasosTexto: '',
    ingredientes: [],
    destacada: false,
    activo: true,
  };
}

/* ─────────── COMPONENTE PRINCIPAL DEL MÓDULO ─────────── */

/**
 * Página principal del módulo **Cupones, Recetas y Aguinaldos** en SIGE Candy.
 * Administra cupones promocionales, recetas con carrito e ingredientes sustitutos,
 * y las 3 plantillas fijas de aguinaldos conectadas a la tienda pública.
 *
 * @returns {JSX.Element} Vista completa del módulo de Marketing Web.
 */
export default function CuponesRecetasPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  /* ── Estado de datos y sincronización ── */
  const [cupones, setCupones] = useState([]);
  const [recetas, setRecetas] = useState([]);
  const [plantillas, setPlantillas] = useState([]);
  const [productos, setProductos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [errorCarga, setErrorCarga] = useState('');
  const [guardando, setGuardando] = useState(false);

  /* ── Pestañas y filtros ── */
  const [tab, setTab] = useState('cupones'); // 'cupones' | 'recetas' | 'aguinaldos'
  const [busqueda, setBusqueda] = useState('');
  const [filtroEstadoCupon, setFiltroEstadoCupon] = useState('todos');
  const [filtroEstadoReceta, setFiltroEstadoReceta] = useState('todos');

  /* ── Drawers (Cupón / Receta / Aguinaldo) ── */
  const [drawerTipo, setDrawerTipo] = useState(null); // null | 'cupon' | 'receta' | 'aguinaldo'
  const [cerrandoDrawer, setCerrandoDrawer] = useState(false);
  const [formCupon, setFormCupon] = useState(() => crearFormCuponInicial());
  const [formReceta, setFormReceta] = useState(() => crearFormRecetaInicial());
  const [formAguinaldo, setFormAguinaldo] = useState(null);

  /* ── Selectores auxiliares dentro de drawers ── */
  const [prodIngNuevo, setProdIngNuevo] = useState('');
  const [cantIngNuevo, setCantIngNuevo] = useState('1');
  const [sustIngNuevo, setSustIngNuevo] = useState('');
  const [notaIngNuevo, setNotaIngNuevo] = useState('');
  const [prodAgNuevo, setProdAgNuevo] = useState('');
  const [piezasAgNuevo, setPiezasAgNuevo] = useState('3');

  /* ── Referencias anti-carrera y deep linking ── */
  const seqCargaRef = useRef(0);
  const debounceRef = useRef(null);
  const verPendienteRef = useRef(null);

  /**
   * Obtiene cabeceras autenticadas para las peticiones a `/api/admin/cupones-recetas`.
   *
   * @returns {Promise<Record<string, string>>} Cabeceras HTTP.
   */
  const obtenerHeadersAuth = useCallback(async () => {
    const headers = { 'Content-Type': 'application/json' };
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }
    } catch {
      // Continuar con respaldo local si existe.
    }

    if (!headers.Authorization && typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem('candy_erp_sesion');
        const ses = raw ? JSON.parse(raw) : null;
        if (ses?.email) headers['x-erp-demo-admin'] = ses.email;
      } catch {
        // Ignorar parseo.
      }
    }
    return headers;
  }, [supabase]);

  /* ── Índice rápido de productos del catálogo ── */
  const mapaProductos = useMemo(() => {
    const porId = new Map();
    const porCod = new Map();
    for (const p of productos) {
      porId.set(Number(p.id_producto), p);
      if (p.codigo_barras) porCod.set(String(p.codigo_barras).trim(), p);
    }
    return { porId, porCod };
  }, [productos]);

  const opcionesProductos = useMemo(
    () =>
      productos.map((p) => ({
        value: String(p.id_producto),
        label: `${p.nombre_dulce}${p.presentacion ? ` (${p.presentacion})` : ''} · ${dineroMX(p.precio_unitario)}`,
        badge: Number(p.stock_web || 0) > 0 ? `Stock ${p.stock_web}` : 'Agotado',
      })),
    [productos]
  );

  /* ── Apertura / cierre de Drawers ── */
  const cerrarDrawer = useCallback(() => {
    if (cerrandoDrawer || guardando) return;
    setCerrandoDrawer(true);
    setTimeout(() => {
      setDrawerTipo(null);
      setCerrandoDrawer(false);
    }, 200);
  }, [cerrandoDrawer, guardando]);

  const abrirDrawerCupon = useCallback((cupon = null) => {
    setCerrandoDrawer(false);
    if (!cupon) {
      setFormCupon(crearFormCuponInicial());
    } else {
      setFormCupon({
        id_cupon: cupon.id_cupon,
        codigo: cupon.codigo || '',
        titulo: cupon.titulo || '',
        descripcion: cupon.descripcion || '',
        tipo_descuento: cupon.tipo_descuento || 'porcentaje',
        valor_descuento: String(cupon.valor_descuento ?? 0),
        monto_minimo: String(cupon.monto_minimo ?? 0),
        descuento_maximo: cupon.descuento_maximo != null ? String(cupon.descuento_maximo) : '',
        usos_maximos: cupon.usos_maximos != null ? String(cupon.usos_maximos) : '',
        fecha_inicio: String(cupon.fecha_inicio || obtenerFechaHoyPuebla()).slice(0, 10),
        fecha_fin: String(cupon.fecha_fin || obtenerFechaHoyPuebla()).slice(0, 10),
        solo_miembros_plus: Boolean(cupon.solo_miembros_plus),
        activo: cupon.activo !== false,
      });
    }
    setDrawerTipo('cupon');
  }, []);

  const abrirDrawerReceta = useCallback((receta = null) => {
    setCerrandoDrawer(false);
    setProdIngNuevo('');
    setCantIngNuevo('1');
    setSustIngNuevo('');
    setNotaIngNuevo('');

    if (!receta) {
      setFormReceta(crearFormRecetaInicial());
    } else {
      setFormReceta({
        id_receta: receta.id_receta,
        titulo: receta.titulo || '',
        descripcion: receta.descripcion || '',
        categoria: receta.categoria || CATEGORIAS_RECETA[0],
        tiempo_minutos: String(receta.tiempo_minutos ?? 20),
        porciones: receta.porciones || '10 porciones',
        dificultad: receta.dificultad || 'Fácil',
        imagen_url: receta.imagen_url || '',
        pasosTexto: Array.isArray(receta.pasos) ? receta.pasos.join('\n') : '',
        ingredientes: Array.isArray(receta.ingredientes) ? receta.ingredientes : [],
        destacada: Boolean(receta.destacada),
        activo: receta.activo !== false,
      });
    }
    setDrawerTipo('receta');
  }, []);

  const abrirDrawerAguinaldo = useCallback((plantilla) => {
    if (!plantilla) return;
    setCerrandoDrawer(false);
    setProdAgNuevo('');
    setPiezasAgNuevo('3');
    setFormAguinaldo({
      id_plantilla: plantilla.id_plantilla,
      clave: plantilla.clave,
      nombre: plantilla.nombre || '',
      subtitulo: plantilla.subtitulo || '',
      descripcion: plantilla.descripcion || '',
      etiqueta_badge: plantilla.etiqueta_badge || '',
      bolsas_sugeridas: String(plantilla.bolsas_sugeridas ?? 25),
      peso_estimado_gr: String(plantilla.peso_estimado_gr ?? 250),
      items: Array.isArray(plantilla.items) ? plantilla.items : [],
      activo: plantilla.activo !== false,
    });
    setDrawerTipo('aguinaldo');
  }, []);

  /* ── Escape + scroll lock del drawer ── */
  useEffect(() => {
    if (!drawerTipo) {
      document.body.style.overflow = '';
      return undefined;
    }
    document.body.style.overflow = 'hidden';
    const alEscape = (e) => {
      if (e.key === 'Escape') cerrarDrawer();
    };
    document.addEventListener('keydown', alEscape);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', alEscape);
    };
  }, [drawerTipo, cerrarDrawer]);

  /**
   * Carga todos los datos del módulo desde `GET /api/admin/cupones-recetas` con secuencia
   * monotónica y soporte silencioso para sincronización en segundo plano.
   *
   * @param {{ silencioso?: boolean }} [opts] Opciones de recarga.
   * @returns {Promise<void>}
   */
  const cargarDatos = useCallback(
    async ({ silencioso = false } = {}) => {
      const miSeq = ++seqCargaRef.current;
      if (!silencioso) {
        setCargando(true);
        setErrorCarga('');
      }

      try {
        const headers = await obtenerHeadersAuth();
        const resp = await fetch('/api/admin/cupones-recetas', {
          method: 'GET',
          headers,
          cache: 'no-store',
        });
        const data = await resp.json().catch(() => ({}));
        if (miSeq !== seqCargaRef.current) return;

        if (!resp.ok) {
          setErrorCarga(data.error || 'No se pudo cargar Cupones, Recetas y Aguinaldos.');
          return;
        }

        const listaCupones = Array.isArray(data.cupones) ? data.cupones : [];
        const listaRecetas = Array.isArray(data.recetas) ? data.recetas : [];
        const listaPlantillas = Array.isArray(data.plantillas) ? data.plantillas : [];

        setCupones(listaCupones);
        setRecetas(listaRecetas);
        setPlantillas(listaPlantillas);
        setProductos(Array.isArray(data.productos) ? data.productos : []);
        setErrorCarga('');

        // Resolver deep link pendiente desde Ctrl + K
        if (verPendienteRef.current) {
          const clave = String(verPendienteRef.current);
          verPendienteRef.current = null;
          if (clave.startsWith('cupon-')) {
            const id = clave.replace('cupon-', '');
            const c = listaCupones.find((x) => String(x.id_cupon) === id);
            if (c) {
              setTab('cupones');
              abrirDrawerCupon(c);
            }
          } else if (clave.startsWith('receta-')) {
            const id = clave.replace('receta-', '');
            const r = listaRecetas.find((x) => String(x.id_receta) === id);
            if (r) {
              setTab('recetas');
              abrirDrawerReceta(r);
            }
          } else if (clave.startsWith('aguinaldo-')) {
            const id = clave.replace('aguinaldo-', '');
            const pl = listaPlantillas.find((x) => String(x.id_plantilla) === id);
            if (pl) {
              setTab('aguinaldos');
              abrirDrawerAguinaldo(pl);
            }
          }
        }
      } catch {
        if (miSeq === seqCargaRef.current) {
          setErrorCarga('Error de conexión al sincronizar Marketing Web.');
        }
      } finally {
        if (miSeq === seqCargaRef.current) {
          setCargando(false);
        }
      }
    },
    [obtenerHeadersAuth, abrirDrawerCupon, abrirDrawerReceta, abrirDrawerAguinaldo]
  );

  const programarRecargaSilenciosa = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      cargarDatos({ silencioso: true });
    }, 180);
  }, [cargarDatos]);

  /* ── Carga inicial + Deep link ?ver=... ── */
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const ver = params.get('ver');
      if (ver) {
        verPendienteRef.current = ver;
        router.replace('/cupones-recetas', { scroll: false });
      }
    }
    const t = setTimeout(() => {
      cargarDatos({ silencioso: true });
    }, 0);
    return () => clearTimeout(t);
  }, [cargarDatos, router]);

  useEffect(() => {
    const manejarSalto = (ev) => {
      if (ev?.detail?.ruta && ev.detail.ruta !== '/cupones-recetas') return;
      const ver = ev?.detail?.ver || ev?.detail?.id;
      if (!ver) return;
      verPendienteRef.current = String(ver);
      cargarDatos({ silencioso: true });
    };
    window.addEventListener('sige-ver-registro', manejarSalto);
    return () => window.removeEventListener('sige-ver-registro', manejarSalto);
  }, [cargarDatos]);

  /* ── Doble canal en tiempo real (Supabase Realtime + BroadcastChannel + focus) ── */
  useEffect(() => {
    const canalRt = supabase
      .channel('sige-cupones-recetas-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_cupones' }, () => {
        programarRecargaSilenciosa();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_recetas' }, () => {
        programarRecargaSilenciosa();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_plantillas_aguinaldo' }, () => {
        programarRecargaSilenciosa();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_productos' }, () => {
        programarRecargaSilenciosa();
      })
      .subscribe();

    let bcMkt = null;
    let bcCat = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bcMkt = new BroadcastChannel(CANAL_SYNC_MARKETING);
        bcMkt.onmessage = () => programarRecargaSilenciosa();
      } catch {
        bcMkt = null;
      }
      try {
        bcCat = new BroadcastChannel(CANAL_SYNC_CATALOGO);
        bcCat.onmessage = () => programarRecargaSilenciosa();
      } catch {
        bcCat = null;
      }
    }

    const alFocus = () => programarRecargaSilenciosa();
    const alVis = () => {
      if (document.visibilityState === 'visible') programarRecargaSilenciosa();
    };
    window.addEventListener('focus', alFocus);
    document.addEventListener('visibilitychange', alVis);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      supabase.removeChannel(canalRt);
      try {
        bcMkt?.close();
        bcCat?.close();
      } catch {
        // Ignorar cierre.
      }
      window.removeEventListener('focus', alFocus);
      document.removeEventListener('visibilitychange', alVis);
    };
  }, [supabase, programarRecargaSilenciosa]);

  /* ─────────── KPIs Y FILTRADO ─────────── */

  const kpis = useMemo(() => {
    const vigentes = cupones.filter((c) => c.estado_vigencia === 'vigente').length;
    const usosTotales = cupones.reduce((acc, c) => acc + Number(c.usos_actuales || 0), 0);
    const recetasActivas = recetas.filter((r) => r.activo !== false).length;
    const plantillasActivas = plantillas.filter((p) => p.activo !== false).length;
    return { vigentes, usosTotales, recetasActivas, plantillasActivas };
  }, [cupones, recetas, plantillas]);

  const cuponesFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return cupones.filter((c) => {
      if (filtroEstadoCupon !== 'todos' && c.estado_vigencia !== filtroEstadoCupon) return false;
      if (!q) return true;
      return `${c.codigo} ${c.titulo} ${c.descripcion}`.toLowerCase().includes(q);
    });
  }, [cupones, busqueda, filtroEstadoCupon]);

  const recetasFiltradas = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return recetas.filter((r) => {
      if (filtroEstadoReceta === 'activas' && r.activo === false) return false;
      if (filtroEstadoReceta === 'pausadas' && r.activo !== false) return false;
      if (!q) return true;
      const textoIng = (r.ingredientes || []).map((i) => i.nombre_producto).join(' ');
      return `${r.titulo} ${r.categoria} ${r.descripcion} ${textoIng}`.toLowerCase().includes(q);
    });
  }, [recetas, busqueda, filtroEstadoReceta]);

  const hayFiltrosActivos =
    Boolean(busqueda.trim()) ||
    (tab === 'cupones' && filtroEstadoCupon !== 'todos') ||
    (tab === 'recetas' && filtroEstadoReceta !== 'todos');

  const limpiarFiltros = () => {
    setBusqueda('');
    setFiltroEstadoCupon('todos');
    setFiltroEstadoReceta('todos');
  };

  /* ─────────── ACCIONES CRUD (CUPONES, RECETAS, AGUINALDOS) ─────────── */

  /**
   * Crea o actualiza un cupón promocional en `tbl_cupones`.
   *
   * @param {React.FormEvent} e Evento submit del formulario.
   */
  const guardarCupon = async (e) => {
    e.preventDefault();
    setGuardando(true);
    try {
      const headers = await obtenerHeadersAuth();
      const esEdicion = Boolean(formCupon.id_cupon);
      const resp = await fetch('/api/admin/cupones-recetas', {
        method: esEdicion ? 'PATCH' : 'POST',
        headers,
        body: JSON.stringify({
          tipo: 'cupon',
          ...formCupon,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        notificarError('No se pudo guardar el cupón', data.error || 'Verifica los datos capturados.');
        return;
      }

      notificarExito(esEdicion ? 'Cupón actualizado' : 'Cupón creado', data.mensaje);
      publicarPingMarketing('cupon');
      setCerrandoDrawer(true);
      setTimeout(() => {
        setDrawerTipo(null);
        setCerrandoDrawer(false);
      }, 180);
      await cargarDatos({ silencioso: true });
    } catch {
      notificarError('Error de conexión', 'No se pudo guardar el cupón promocional.');
    } finally {
      setGuardando(false);
    }
  };

  /**
   * Alterna rápidamente el estado activo/pausado de un cupón o receta desde la tabla.
   *
   * @param {'cupon'|'receta'} tipo Tipo de entidad.
   * @param {Object} registro Registro actual.
   */
  const alternarActivo = async (tipo, registro) => {
    setGuardando(true);
    try {
      const headers = await obtenerHeadersAuth();
      const nuevoEstado = registro.activo === false;
      const payload =
        tipo === 'cupon'
          ? { tipo: 'cupon', id_cupon: registro.id_cupon, activo: nuevoEstado }
          : { tipo: 'receta', id_receta: registro.id_receta, activo: nuevoEstado };

      const resp = await fetch('/api/admin/cupones-recetas', {
        method: 'PATCH',
        headers,
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        notificarError('No se pudo cambiar el estatus', data.error || 'Intenta nuevamente.');
        return;
      }

      notificarExito(
        nuevoEstado ? 'Reactivado en tienda' : 'Pausado en tienda',
        data.mensaje || 'Cambio reflejado en tiempo real.'
      );
      publicarPingMarketing(tipo);
      await cargarDatos({ silencioso: true });
    } catch {
      notificarError('Error de conexión', 'No se pudo actualizar el estatus.');
    } finally {
      setGuardando(false);
    }
  };

  /**
   * Elimina un cupón promocional o una receta interactiva tras confirmación del operador.
   *
   * @param {'cupon'|'receta'} tipo Entidad a eliminar.
   * @param {number} id Identificador numérico.
   * @param {string} etiqueta Nombre o código legible.
   */
  const eliminarRegistro = async (tipo, id, etiqueta) => {
    const ok = window.confirm(`¿Eliminar ${tipo === 'cupon' ? 'el cupón' : 'la receta'} "${etiqueta}"? Esta acción no se puede deshacer.`);
    if (!ok) return;

    setGuardando(true);
    try {
      const headers = await obtenerHeadersAuth();
      const resp = await fetch(`/api/admin/cupones-recetas?tipo=${tipo}&id=${id}`, {
        method: 'DELETE',
        headers,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        notificarError('No se pudo eliminar', data.error || 'Intenta nuevamente.');
        return;
      }
      notificarExito('Eliminado', data.mensaje || `"${etiqueta}" fue eliminado.`);
      publicarPingMarketing(tipo);
      await cargarDatos({ silencioso: true });
    } catch {
      notificarError('Error de conexión', 'No se pudo completar la eliminación.');
    } finally {
      setGuardando(false);
    }
  };

  /**
   * Agrega un ingrediente del catálogo (con sustituto opcional ante agotados) a la receta en edición.
   */
  const agregarIngredienteAReceta = () => {
    const prod = mapaProductos.porId.get(Number(prodIngNuevo));
    if (!prod) {
      notificarAlerta('Selecciona un producto', 'Elige un dulce del catálogo para vincularlo a la receta.');
      return;
    }
    const sust = sustIngNuevo ? mapaProductos.porId.get(Number(sustIngNuevo)) : null;
    if (sust && sust.id_producto === prod.id_producto) {
      notificarAlerta('Sustituto repetido', 'Elige un producto sustituto diferente al ingrediente principal.');
      return;
    }

    const nuevoIng = {
      id_producto: prod.id_producto,
      codigo_barras: prod.codigo_barras || '',
      nombre_producto: prod.nombre_dulce,
      cantidad: Math.max(1, Math.round(Number(cantIngNuevo || 1) || 1)),
      nota: notaIngNuevo.trim(),
      id_sustituto: sust ? sust.id_producto : null,
      codigo_sustituto: sust ? sust.codigo_barras || '' : '',
      nombre_sustituto: sust ? sust.nombre_dulce : '',
    };

    setFormReceta((prev) => ({
      ...prev,
      ingredientes: [...prev.ingredientes, nuevoIng],
    }));
    setProdIngNuevo('');
    setCantIngNuevo('1');
    setSustIngNuevo('');
    setNotaIngNuevo('');
  };

  /**
   * Guarda una receta nueva o edita una existente en `tbl_recetas`.
   *
   * @param {React.FormEvent} e Evento submit.
   */
  const guardarReceta = async (e) => {
    e.preventDefault();
    if (formReceta.ingredientes.length === 0) {
      notificarAlerta('Ingredientes requeridos', 'Agrega al menos un producto del catálogo a la receta.');
      return;
    }

    setGuardando(true);
    try {
      const headers = await obtenerHeadersAuth();
      const esEdicion = Boolean(formReceta.id_receta);
      const pasos = formReceta.pasosTexto
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      const resp = await fetch('/api/admin/cupones-recetas', {
        method: esEdicion ? 'PATCH' : 'POST',
        headers,
        body: JSON.stringify({
          tipo: 'receta',
          id_receta: formReceta.id_receta,
          titulo: formReceta.titulo,
          descripcion: formReceta.descripcion,
          categoria: formReceta.categoria,
          tiempo_minutos: Number(formReceta.tiempo_minutos || 20),
          porciones: formReceta.porciones,
          dificultad: formReceta.dificultad,
          imagen_url: formReceta.imagen_url,
          pasos,
          ingredientes: formReceta.ingredientes,
          destacada: formReceta.destacada,
          activo: formReceta.activo,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        notificarError('No se pudo guardar la receta', data.error || 'Revisa los campos capturados.');
        return;
      }

      notificarExito(esEdicion ? 'Receta actualizada' : 'Receta publicada', data.mensaje);
      publicarPingMarketing('receta');
      setCerrandoDrawer(true);
      setTimeout(() => {
        setDrawerTipo(null);
        setCerrandoDrawer(false);
      }, 180);
      await cargarDatos({ silencioso: true });
    } catch {
      notificarError('Error de conexión', 'No se pudo guardar la receta.');
    } finally {
      setGuardando(false);
    }
  };

  /**
   * Agrega un dulce del catálogo a la plantilla fija de aguinaldos en edición.
   */
  const agregarDulceAPlantilla = () => {
    if (!formAguinaldo) return;
    const prod = mapaProductos.porId.get(Number(prodAgNuevo));
    if (!prod) {
      notificarAlerta('Selecciona un dulce', 'Elige un producto del catálogo para incluirlo en la bolsita.');
      return;
    }

    const yaExiste = formAguinaldo.items.some((i) => Number(i.id_producto) === Number(prod.id_producto));
    if (yaExiste) {
      notificarAlerta('Dulce ya incluido', 'Puedes ajustar la cantidad de piezas directamente en la lista.');
      return;
    }

    setFormAguinaldo((prev) => ({
      ...prev,
      items: [
        ...prev.items,
        {
          id_producto: prod.id_producto,
          codigo_barras: prod.codigo_barras || '',
          nombre_producto: prod.nombre_dulce,
          piezas_por_bolsa: Math.max(1, Math.min(50, Math.round(Number(piezasAgNuevo || 2) || 2))),
        },
      ],
    }));
    setProdAgNuevo('');
    setPiezasAgNuevo('3');
  };

  /**
   * Guarda cambios en una de las 3 plantillas fijas de aguinaldos (`tbl_plantillas_aguinaldo`).
   *
   * @param {React.FormEvent} e Evento submit.
   */
  const guardarPlantillaAguinaldo = async (e) => {
    e.preventDefault();
    if (!formAguinaldo || formAguinaldo.items.length === 0) {
      notificarAlerta('Plantilla vacía', 'Incluye al menos un dulce del catálogo en esta plantilla.');
      return;
    }

    setGuardando(true);
    try {
      const headers = await obtenerHeadersAuth();
      const resp = await fetch('/api/admin/cupones-recetas', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          tipo: 'aguinaldo',
          ...formAguinaldo,
          bolsas_sugeridas: Number(formAguinaldo.bolsas_sugeridas || 25),
          peso_estimado_gr: Number(formAguinaldo.peso_estimado_gr || 250),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        notificarError('No se pudo actualizar la plantilla', data.error || 'Intenta nuevamente.');
        return;
      }

      notificarExito('Plantilla sincronizada', data.mensaje);
      publicarPingMarketing('aguinaldo');
      setCerrandoDrawer(true);
      setTimeout(() => {
        setDrawerTipo(null);
        setCerrandoDrawer(false);
      }, 180);
      await cargarDatos({ silencioso: true });
    } catch {
      notificarError('Error de conexión', 'No se pudo guardar la plantilla de aguinaldos.');
    } finally {
      setGuardando(false);
    }
  };

  /* ─────────── RENDER ESTANDARIZADO SIGE CANDY ─────────── */
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* 1. ENCABEZADO EJECUTIVO CORPORATIVO */}
      <div className="erp-page-header erp-users-header erp-anim-1" style={{ alignItems: 'flex-end', gap: 14 }}>
        <div>
          <h1 className="erp-page-title erp-users-title">Cupones, Recetas y Aguinaldos</h1>
          <p className="erp-page-subtitle erp-users-subtitle">
            Administra códigos promocionales con baja automática a las 23:59:59 hrs, recetas con carrito y las 3 plantillas fijas de aguinaldos.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => abrirDrawerReceta(null)}
            className="erp-btn erp-btn--secundario erp-btn--pill"
          >
            <ErpIcon name="plus" size={15} />
            <span>Nueva Receta</span>
          </button>

          <button
            type="button"
            onClick={() => abrirDrawerCupon(null)}
            className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
          >
            <ErpIcon name="plus" size={15} />
            <span>Nuevo Cupón</span>
          </button>
        </div>
      </div>

      {errorCarga && (
        <ErpAlerta variante="error" banner titulo="No se pudo sincronizar el módulo">
          {errorCarga}
        </ErpAlerta>
      )}

      {/* 2. 4 TARJETAS KPI EJECUTIVAS CLICABLES */}
      <div className="erp-user-kpi-grid erp-anim-2">
        <button
          type="button"
          onClick={() => {
            setTab('cupones');
            setFiltroEstadoCupon((prev) => (prev === 'vigente' ? 'todos' : 'vigente'));
          }}
          className={`erp-user-kpi erp-user-kpi--clickable ${
            tab === 'cupones' && filtroEstadoCupon === 'vigente' ? 'erp-user-kpi--active' : ''
          }`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Cupones vigentes</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--exito" aria-hidden="true">
              <ErpIcon name="tag" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.vigentes > 0 ? 'erp-user-kpi__value--exito' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.vigentes}
          </div>
          <span className="erp-user-kpi__meta">Activos en checkout web</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setTab('cupones');
            setFiltroEstadoCupon('todos');
          }}
          className="erp-user-kpi erp-user-kpi--clickable"
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Canjes registrados</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--uva" aria-hidden="true">
              <ErpIcon name="zap" size={16} />
            </span>
          </div>
          <div className={`erp-user-kpi__value ${kpis.usosTotales === 0 ? 'erp-user-kpi__value--neutro' : ''}`}>
            {kpis.usosTotales}
          </div>
          <span className="erp-user-kpi__meta">Cupones aplicados en pedidos</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('recetas')}
          className={`erp-user-kpi erp-user-kpi--clickable ${tab === 'recetas' ? 'erp-user-kpi--active' : ''}`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Recetas publicadas</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--alerta" aria-hidden="true">
              <ErpIcon name="star" size={16} />
            </span>
          </div>
          <div
            className={`erp-user-kpi__value ${
              kpis.recetasActivas > 0 ? 'erp-user-kpi__value--alerta' : 'erp-user-kpi__value--neutro'
            }`}
          >
            {kpis.recetasActivas}
          </div>
          <span className="erp-user-kpi__meta">Con carrito y sustitutos en vivo</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('aguinaldos')}
          className={`erp-user-kpi erp-user-kpi--clickable ${tab === 'aguinaldos' ? 'erp-user-kpi--active' : ''}`}
        >
          <div className="erp-user-kpi__head">
            <span className="erp-user-kpi__label">Plantillas aguinaldos</span>
            <span className="erp-user-kpi__ico erp-user-kpi__ico--uva" aria-hidden="true">
              <ErpIcon name="box" size={16} />
            </span>
          </div>
          <div className="erp-user-kpi__value">{kpis.plantillasActivas} / 3</div>
          <span className="erp-user-kpi__meta">Plantillas fijas sincronizadas</span>
        </button>
      </div>

      {/* 3. BARRA CORPORATIVA UNIFICADA */}
      <div className="erp-workbar erp-workbar--users erp-anim-3" style={{ marginBottom: 0 }}>
        <div className="erp-workbar__top">
          <div className="erp-segmented">
            <button
              type="button"
              className={tab === 'cupones' ? 'activo' : ''}
              onClick={() => setTab('cupones')}
            >
              <ErpIcon name="tag" size={14} />
              <span>Cupones ({cupones.length})</span>
            </button>
            <button
              type="button"
              className={tab === 'recetas' ? 'activo' : ''}
              onClick={() => setTab('recetas')}
            >
              <ErpIcon name="star" size={14} />
              <span>Recetas ({recetas.length})</span>
            </button>
            <button
              type="button"
              className={tab === 'aguinaldos' ? 'activo' : ''}
              onClick={() => setTab('aguinaldos')}
            >
              <ErpIcon name="box" size={14} />
              <span>Plantillas de Aguinaldos (3)</span>
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="erp-users-count-pill">
              {tab === 'cupones'
                ? `${cuponesFiltrados.length} ${cuponesFiltrados.length === 1 ? 'cupón' : 'cupones'}`
                : tab === 'recetas'
                  ? `${recetasFiltradas.length} ${recetasFiltradas.length === 1 ? 'receta' : 'recetas'}`
                  : `${plantillas.length} plantillas fijas`}
            </span>
            <button
              type="button"
              onClick={() => cargarDatos({ silencioso: false })}
              disabled={cargando}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
            >
              <ErpIcon name="refresh" size={14} className={cargando ? 'erp-spin' : ''} />
              <span>Actualizar</span>
            </button>
          </div>
        </div>

        {tab !== 'aguinaldos' && (
          <div className="erp-workbar__filters" style={{ justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, flexWrap: 'wrap', minWidth: 260 }}>
              <div className="erp-workbar__search erp-users-search" style={{ maxWidth: 380 }}>
                <input
                  type="text"
                  className="erp-input erp-users-search__input"
                  style={{ paddingRight: busqueda ? 34 : 14 }}
                  placeholder={
                    tab === 'cupones'
                      ? 'Buscar por código, nombre o descripción...'
                      : 'Buscar receta por título, categoría o ingrediente...'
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

              {tab === 'cupones' ? (
                <div className="erp-workbar__select" style={{ width: 215 }}>
                  <ErpSelect
                    compact
                    value={filtroEstadoCupon}
                    onChange={setFiltroEstadoCupon}
                    searchable={false}
                    options={[
                      { value: 'todos', label: 'Todos los estatus', badge: cupones.length },
                      { value: 'vigente', label: 'Vigentes', badge: kpis.vigentes },
                      {
                        value: 'programado',
                        label: 'Programados',
                        badge: cupones.filter((c) => c.estado_vigencia === 'programado').length,
                      },
                      {
                        value: 'expirado',
                        label: 'Expirados',
                        badge: cupones.filter((c) => c.estado_vigencia === 'expirado').length,
                      },
                      {
                        value: 'inactivo',
                        label: 'Pausados',
                        badge: cupones.filter((c) => c.estado_vigencia === 'inactivo').length,
                      },
                    ]}
                  />
                </div>
              ) : (
                <div className="erp-workbar__select" style={{ width: 205 }}>
                  <ErpSelect
                    compact
                    value={filtroEstadoReceta}
                    onChange={setFiltroEstadoReceta}
                    searchable={false}
                    options={[
                      { value: 'todos', label: 'Todas las recetas', badge: recetas.length },
                      { value: 'activas', label: 'Publicadas', badge: kpis.recetasActivas },
                      {
                        value: 'pausadas',
                        label: 'Ocultas / Borrador',
                        badge: recetas.filter((r) => r.activo === false).length,
                      },
                    ]}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {hayFiltrosActivos && (
          <div className="erp-workbar__active-strip">
            <div className="erp-filter-chips">
              {busqueda.trim() && (
                <button type="button" className="erp-filter-chip" onClick={() => setBusqueda('')}>
                  <span>Búsqueda: &ldquo;{busqueda.trim()}&rdquo;</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {tab === 'cupones' && filtroEstadoCupon !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroEstadoCupon('todos')}>
                  <span>Estatus: {ESTADO_CUPON_META[filtroEstadoCupon]?.label || filtroEstadoCupon}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {tab === 'recetas' && filtroEstadoReceta !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroEstadoReceta('todos')}>
                  <span>Estado: {filtroEstadoReceta === 'activas' ? 'Publicadas' : 'Ocultas'}</span>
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

      {/* 4. CONTENIDO POR PESTAÑA */}
      {tab === 'cupones' && (
        <div
          key={`cup-tab-${filtroEstadoCupon}`}
          className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch"
        >
          <table className="erp-tabla erp-tabla--users">
            <thead>
              <tr>
                <th>Código y Promoción</th>
                <th>Beneficio y Mínimo</th>
                <th>Vigencia (23:59:59 hrs)</th>
                <th>Canjes</th>
                <th>Estatus</th>
                <th style={{ textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={6} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                    Sincronizando cupones promocionales...
                  </td>
                </tr>
              ) : cuponesFiltrados.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 24, textAlign: 'center' }}>
                    <div className="erp-empty-bee">
                      <span className="erp-empty-bee__ico" aria-hidden="true">
                        <ErpAbejitaIcon variant="contorno" size={38} />
                      </span>
                      <span className="erp-empty-bee__title">No hay cupones promocionales en esta vista</span>
                      <span className="erp-empty-bee__desc">
                        Crea tu primer cupón en línea con expiración automática a las 23:59:59 hrs. Tus clientes podrán canjearlo directo en el checkout.
                      </span>
                      <button
                        type="button"
                        onClick={() => abrirDrawerCupon(null)}
                        className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                        style={{ marginTop: 4 }}
                      >
                        <ErpIcon name="plus" size={14} />
                        <span>Crear cupón</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                cuponesFiltrados.map((c) => {
                  const meta = ESTADO_CUPON_META[c.estado_vigencia] || ESTADO_CUPON_META.inactivo;
                  const textoBeneficio =
                    c.tipo_descuento === 'porcentaje'
                      ? `${Number(c.valor_descuento)}% de descuento${c.descuento_maximo ? ` (tope ${dineroMX(c.descuento_maximo)})` : ''}`
                      : c.tipo_descuento === 'monto_fijo'
                        ? `${dineroMX(c.valor_descuento)} de descuento`
                        : 'Envío a domicilio gratis';

                  return (
                    <tr key={c.id_cupon}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <code
                            style={{
                              background: '#F4EEFA',
                              color: 'var(--erp-uva)',
                              padding: '3px 9px',
                              borderRadius: 7,
                              fontWeight: 800,
                              fontSize: 13,
                              letterSpacing: '0.4px',
                            }}
                          >
                            {c.codigo}
                          </code>
                          {c.solo_miembros_plus && (
                            <span
                              className="erp-badge"
                              style={{ background: '#FEF3C7', color: '#92400E', fontSize: 10.5, padding: '2px 7px' }}
                            >
                              Solo Plus
                            </span>
                          )}
                        </div>
                        <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13, marginTop: 4 }}>
                          {c.titulo}
                        </div>
                      </td>

                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--erp-uva)', fontSize: 13 }}>{textoBeneficio}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                          {Number(c.monto_minimo || 0) > 0
                            ? `Compra mínima: ${dineroMX(c.monto_minimo)}`
                            : 'Sin monto mínimo'}
                        </div>
                      </td>

                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 12.5 }}>
                          {fechaCorta(c.fecha_inicio)} → {fechaCorta(c.fecha_fin)}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                          Expira 23:59:59 hrs (Puebla)
                        </div>
                      </td>

                      <td style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700, fontSize: 13 }}>
                        {c.usos_actuales || 0}
                        {c.usos_maximos ? ` / ${c.usos_maximos}` : ' / ∞'}
                      </td>

                      <td>
                        <span className="erp-badge" style={{ background: meta.bg, color: meta.color }}>
                          <span className="erp-badge__dot" style={{ background: meta.dot }} />
                          <span>{meta.label}</span>
                        </span>
                      </td>

                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div className="erp-user-actions-row">
                          <button
                            type="button"
                            disabled={guardando}
                            onClick={() => alternarActivo('cupon', c)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                          >
                            <span>{c.activo === false ? 'Activar' : 'Pausar'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => abrirDrawerCupon(c)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                          >
                            <span>Editar</span>
                          </button>
                          <button
                            type="button"
                            disabled={guardando}
                            onClick={() => eliminarRegistro('cupon', c.id_cupon, c.codigo)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                            style={{ color: '#B91C1C' }}
                            title="Eliminar cupón"
                          >
                            <ErpIcon name="trash" size={13} />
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

      {tab === 'recetas' && (
        <div
          key={`rec-tab-${filtroEstadoReceta}`}
          className="erp-tabla-wrap erp-tabla-wrap--users erp-view-switch"
        >
          <table className="erp-tabla erp-tabla--users">
            <thead>
              <tr>
                <th>Receta Interactiva</th>
                <th>Categoría y Tiempo</th>
                <th>Ingredientes y Sustitutos</th>
                <th>Estatus</th>
                <th style={{ textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={5} style={{ padding: 44, textAlign: 'center', color: 'var(--erp-text-muted)' }}>
                    Sincronizando recetas del catálogo...
                  </td>
                </tr>
              ) : recetasFiltradas.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: 24, textAlign: 'center' }}>
                    <div className="erp-empty-bee">
                      <span className="erp-empty-bee__ico" aria-hidden="true">
                        <ErpAbejitaIcon variant="contorno" size={38} />
                      </span>
                      <span className="erp-empty-bee__title">No hay recetas publicadas todavía</span>
                      <span className="erp-empty-bee__desc">
                        Redacta recetas dulces vinculando productos del catálogo y sustitutos para que tus clientes agreguen todos los ingredientes al carrito en un clic.
                      </span>
                      <button
                        type="button"
                        onClick={() => abrirDrawerReceta(null)}
                        className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                        style={{ marginTop: 4 }}
                      >
                        <ErpIcon name="plus" size={14} />
                        <span>Crear receta</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                recetasFiltradas.map((r) => {
                  const ings = Array.isArray(r.ingredientes) ? r.ingredientes : [];
                  const conSust = ings.filter((i) => i.id_sustituto || i.nombre_sustituto).length;

                  return (
                    <tr key={r.id_receta}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div className="erp-user-avatar" style={{ background: '#FDF2F8', color: 'var(--marca)' }}>
                            <ErpIcon name="star" size={16} />
                          </div>
                          <div>
                            <div style={{ fontWeight: 800, color: 'var(--erp-uva)', fontSize: 13.5 }}>
                              {r.titulo}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                              {r.descripcion ? r.descripcion.slice(0, 75) : 'Receta con carrito directo'}
                              {r.descripcion && r.descripcion.length > 75 ? '…' : ''}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13 }}>{r.categoria}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                          {r.tiempo_minutos} min · {r.porciones} · {r.dificultad}
                        </div>
                      </td>

                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--erp-text)', fontSize: 13 }}>
                          {ings.length} {ings.length === 1 ? 'producto' : 'productos'} ligados
                        </div>
                        <div style={{ fontSize: 11.5, color: conSust > 0 ? '#047857' : 'var(--erp-text-muted)', marginTop: 2 }}>
                          {conSust > 0
                            ? `${conSust} con sustituto ante agotados`
                            : 'Sin sustitutos configurados'}
                        </div>
                      </td>

                      <td>
                        <span
                          className="erp-badge"
                          style={{
                            background: r.activo !== false ? '#ECFDF5' : '#FEF2F2',
                            color: r.activo !== false ? '#047857' : '#B91C1C',
                          }}
                        >
                          <span
                            className="erp-badge__dot"
                            style={{ background: r.activo !== false ? '#10B981' : '#EF4444' }}
                          />
                          <span>{r.activo !== false ? 'Publicada' : 'Oculta'}</span>
                        </span>
                      </td>

                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div className="erp-user-actions-row">
                          <button
                            type="button"
                            disabled={guardando}
                            onClick={() => alternarActivo('receta', r)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                          >
                            <span>{r.activo === false ? 'Publicar' : 'Ocultar'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => abrirDrawerReceta(r)}
                            className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                          >
                            <span>Editar</span>
                          </button>
                          <button
                            type="button"
                            disabled={guardando}
                            onClick={() => eliminarRegistro('receta', r.id_receta, r.titulo)}
                            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-user-compact"
                            style={{ color: '#B91C1C' }}
                            title="Eliminar receta"
                          >
                            <ErpIcon name="trash" size={13} />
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

      {tab === 'aguinaldos' && (
        <div style={{ display: 'grid', gap: 14 }}>
          <ErpAlerta variante="morado" banner titulo="3 plantillas fijas conectadas a la Tienda en Línea">
            Los cambios que guardes en cualquiera de estas 3 plantillas se reflejan en tiempo real dentro de la herramienta &ldquo;Arma tus aguinaldos&rdquo; de la tienda pública.
          </ErpAlerta>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
              gap: 16,
            }}
          >
            {plantillas.map((pl) => {
              const items = Array.isArray(pl.items) ? pl.items : [];
              const totalPiezasBolsa = items.reduce((acc, i) => acc + Number(i.piezas_por_bolsa || 0), 0);

              return (
                <article
                  key={pl.id_plantilla}
                  className="erp-card"
                  style={{
                    padding: 20,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 14,
                    opacity: pl.activo === false ? 0.68 : 1,
                  }}
                >
                  <div style={{ display: 'grid', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span
                        className="erp-badge"
                        style={{ background: '#F4EEFA', color: 'var(--erp-uva)', fontWeight: 800 }}
                      >
                        Plantilla #{pl.id_plantilla} {pl.etiqueta_badge ? `· ${pl.etiqueta_badge}` : ''}
                      </span>
                      <span
                        className="erp-badge"
                        style={{
                          background: pl.activo !== false ? '#ECFDF5' : '#FEF2F2',
                          color: pl.activo !== false ? '#047857' : '#B91C1C',
                        }}
                      >
                        <span
                          className="erp-badge__dot"
                          style={{ background: pl.activo !== false ? '#10B981' : '#EF4444' }}
                        />
                        <span>{pl.activo !== false ? 'Activa en tienda' : 'Oculta'}</span>
                      </span>
                    </div>

                    <div>
                      <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: 'var(--erp-uva)' }}>
                        {pl.nombre}
                      </h3>
                      {pl.subtitulo && (
                        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--erp-text-muted)' }}>
                          {pl.subtitulo}
                        </p>
                      )}
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        gap: 10,
                        flexWrap: 'wrap',
                        fontSize: 12,
                        color: 'var(--erp-uva)',
                        background: '#FAF7FC',
                        border: '1px solid var(--linea)',
                        borderRadius: 10,
                        padding: '8px 12px',
                      }}
                    >
                      <span><strong>{pl.bolsas_sugeridas}</strong> bolsitas base</span>
                      <span>·</span>
                      <span><strong>{totalPiezasBolsa}</strong> dulces/bolsa</span>
                      <span>·</span>
                      <span><strong>~{pl.peso_estimado_gr} g</strong></span>
                    </div>

                    <div style={{ display: 'grid', gap: 6 }}>
                      {items.map((it, idx) => {
                        const prodVivo =
                          mapaProductos.porId.get(Number(it.id_producto)) ||
                          mapaProductos.porCod.get(String(it.codigo_barras || '').trim());
                        const sinStock = !prodVivo || Number(prodVivo.stock_web || 0) <= 0;
                        return (
                          <div
                            key={`${pl.id_plantilla}-${it.id_producto || idx}`}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 12.5,
                              padding: '5px 0',
                              borderBottom: '1px dashed var(--linea)',
                            }}
                          >
                            <span style={{ color: 'var(--erp-text)', fontWeight: 600 }}>
                              {it.piezas_por_bolsa}× {prodVivo?.nombre_dulce || it.nombre_producto}
                            </span>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                color: sinStock ? '#B91C1C' : '#047857',
                              }}
                            >
                              {sinStock ? 'Agotado' : `Stock ${prodVivo.stock_web}`}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => abrirDrawerAguinaldo(pl)}
                    className="erp-btn erp-btn--primario erp-btn--pill"
                    style={{ width: '100%', justifyContent: 'center' }}
                  >
                    <ErpIcon name="box" size={14} />
                    <span>Editar plantilla #{pl.id_plantilla}</span>
                  </button>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* ═══════════ DRAWER 1: CREAR / EDITAR CUPÓN PROMOCIONAL ═══════════ */}
      {drawerTipo === 'cupon' &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawer ? 'cerrando' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) cerrarDrawer();
            }}
          >
            <aside className="erp-drawer erp-drawer--md erp-drawer--uva" role="dialog" aria-modal="true">
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Promoción en Línea · Baja 23:59:59 hrs</span>
                  <h3 className="erp-drawer__title">
                    {formCupon.id_cupon ? `Editar cupón ${formCupon.codigo}` : 'Nuevo Cupón Promocional'}
                  </h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawer} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <form onSubmit={guardarCupon} style={{ display: 'contents' }}>
                <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <span className="erp-form-section__title">Identidad del código</span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.3fr', gap: 12 }}>
                      <div>
                        <label className="erp-label">Código del cupón *</label>
                        <input
                          type="text"
                          required
                          className="erp-input"
                          style={{ textTransform: 'uppercase', fontFamily: 'monospace', fontWeight: 700 }}
                          placeholder="Ej. DULCE15"
                          value={formCupon.codigo}
                          onChange={(e) =>
                            setFormCupon((prev) => ({
                              ...prev,
                              codigo: e.target.value.toUpperCase().replace(/\s+/g, ''),
                            }))
                          }
                        />
                      </div>
                      <div>
                        <label className="erp-label">Nombre de la campaña *</label>
                        <input
                          type="text"
                          required
                          className="erp-input"
                          placeholder="Ej. Descuento fin de semana"
                          value={formCupon.titulo}
                          onChange={(e) => setFormCupon((prev) => ({ ...prev, titulo: e.target.value }))}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="erp-label">Descripción breve (opcional)</label>
                      <input
                        type="text"
                        className="erp-input"
                        placeholder="Ej. Aplica en compras web mayores a $300 MXN"
                        value={formCupon.descripcion}
                        onChange={(e) => setFormCupon((prev) => ({ ...prev, descripcion: e.target.value }))}
                      />
                    </div>
                  </section>

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">02</span>
                      <span className="erp-form-section__title">Reglas de descuento</span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <div>
                        <label className="erp-label">Tipo de beneficio *</label>
                        <ErpSelect
                          value={formCupon.tipo_descuento}
                          onChange={(val) => setFormCupon((prev) => ({ ...prev, tipo_descuento: val }))}
                          searchable={false}
                          options={Object.entries(TIPO_CUPON_LABEL).map(([value, label]) => ({
                            value,
                            label,
                          }))}
                        />
                      </div>

                      {formCupon.tipo_descuento !== 'envio_gratis' && (
                        <div>
                          <label className="erp-label">
                            {formCupon.tipo_descuento === 'porcentaje' ? 'Porcentaje (%) *' : 'Descuento ($ MXN) *'}
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="1"
                            max={formCupon.tipo_descuento === 'porcentaje' ? '90' : '99999'}
                            required
                            className="erp-input"
                            value={formCupon.valor_descuento}
                            onChange={(e) => setFormCupon((prev) => ({ ...prev, valor_descuento: e.target.value }))}
                          />
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                      <div>
                        <label className="erp-label">Compra mínima ($)</label>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          className="erp-input"
                          value={formCupon.monto_minimo}
                          onChange={(e) => setFormCupon((prev) => ({ ...prev, monto_minimo: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Tope descuento ($)</label>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          className="erp-input"
                          placeholder="Sin tope"
                          disabled={formCupon.tipo_descuento !== 'porcentaje'}
                          value={formCupon.descuento_maximo}
                          onChange={(e) => setFormCupon((prev) => ({ ...prev, descuento_maximo: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Límite de usos</label>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          className="erp-input"
                          placeholder="Ilimitado"
                          value={formCupon.usos_maximos}
                          onChange={(e) => setFormCupon((prev) => ({ ...prev, usos_maximos: e.target.value }))}
                        />
                      </div>
                    </div>
                  </section>

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">03</span>
                      <span className="erp-form-section__title">Vigencia automática (23:59:59 hrs)</span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <div>
                        <label className="erp-label">Fecha de inicio *</label>
                        <input
                          type="date"
                          required
                          className="erp-input"
                          value={formCupon.fecha_inicio}
                          onChange={(e) => setFormCupon((prev) => ({ ...prev, fecha_inicio: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Fecha límite (expira 23:59:59) *</label>
                        <input
                          type="date"
                          required
                          className="erp-input"
                          value={formCupon.fecha_fin}
                          onChange={(e) => setFormCupon((prev) => ({ ...prev, fecha_fin: e.target.value }))}
                        />
                      </div>
                    </div>

                    <div style={{ display: 'grid', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={formCupon.solo_miembros_plus}
                          onChange={(e) => setFormCupon((prev) => ({ ...prev, solo_miembros_plus: e.target.checked }))}
                          style={{ accentColor: '#EC008C', width: 16, height: 16 }}
                        />
                        <span>Exclusivo para miembros Candy Plus</span>
                      </label>

                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={formCupon.activo}
                          onChange={(e) => setFormCupon((prev) => ({ ...prev, activo: e.target.checked }))}
                          style={{ accentColor: '#EC008C', width: 16, height: 16 }}
                        />
                        <span>Cupón activo en la tienda en línea</span>
                      </label>
                    </div>

                    <ErpAlerta variante="morado" titulo="Leyenda obligatoria en checkout">
                      {LEYENDA_LEGAL_CUPON}
                    </ErpAlerta>
                  </section>
                </div>

                <footer className="erp-drawer__foot">
                  <button type="button" onClick={cerrarDrawer} className="erp-btn erp-btn--secundario erp-btn--pill">
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={guardando}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{guardando ? 'Guardando...' : 'Guardar cupón'}</span>
                  </button>
                </footer>
              </form>
            </aside>
          </div>,
          document.body
        )}

      {/* ═══════════ DRAWER 2: CREAR / EDITAR RECETA INTERACTIVA ═══════════ */}
      {drawerTipo === 'receta' &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawer ? 'cerrando' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) cerrarDrawer();
            }}
          >
            <aside className="erp-drawer erp-drawer--wide erp-drawer--uva" role="dialog" aria-modal="true">
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Recetario Dulcerías Candy · Carrito 1 Clic</span>
                  <h3 className="erp-drawer__title">
                    {formReceta.id_receta ? `Editar receta` : 'Nueva Receta Interactiva'}
                  </h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawer} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <form onSubmit={guardarReceta} style={{ display: 'contents' }}>
                <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <span className="erp-form-section__title">Datos de la receta</span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 12 }}>
                      <div>
                        <label className="erp-label">Título de la receta *</label>
                        <input
                          type="text"
                          required
                          className="erp-input"
                          placeholder="Ej. Vasitos Locos de Gomitas y Pulparindo"
                          value={formReceta.titulo}
                          onChange={(e) => setFormReceta((prev) => ({ ...prev, titulo: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Categoría</label>
                        <ErpSelect
                          value={formReceta.categoria}
                          onChange={(val) => setFormReceta((prev) => ({ ...prev, categoria: val }))}
                          searchable={false}
                          options={CATEGORIAS_RECETA.map((c) => ({ value: c, label: c }))}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="erp-label">Descripción breve</label>
                      <input
                        type="text"
                        className="erp-input"
                        placeholder="Ideal para mesas de dulces infantiles o reuniones familiares..."
                        value={formReceta.descripcion}
                        onChange={(e) => setFormReceta((prev) => ({ ...prev, descripcion: e.target.value }))}
                      />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                      <div>
                        <label className="erp-label">Tiempo (min)</label>
                        <input
                          type="number"
                          min="1"
                          className="erp-input"
                          value={formReceta.tiempo_minutos}
                          onChange={(e) => setFormReceta((prev) => ({ ...prev, tiempo_minutos: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Rendimiento</label>
                        <input
                          type="text"
                          className="erp-input"
                          placeholder="Ej. 12 vasitos"
                          value={formReceta.porciones}
                          onChange={(e) => setFormReceta((prev) => ({ ...prev, porciones: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Dificultad</label>
                        <ErpSelect
                          value={formReceta.dificultad}
                          onChange={(val) => setFormReceta((prev) => ({ ...prev, dificultad: val }))}
                          searchable={false}
                          options={[
                            { value: 'Fácil', label: 'Fácil' },
                            { value: 'Media', label: 'Media' },
                            { value: 'Avanzada', label: 'Avanzada' },
                          ]}
                        />
                      </div>
                    </div>
                  </section>

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">02</span>
                      <span className="erp-form-section__title">Ingredientes ligados al catálogo y sustitutos</span>
                    </div>

                    <div
                      style={{
                        background: '#FAF7FC',
                        border: '1px solid var(--linea)',
                        borderRadius: 12,
                        padding: 12,
                        display: 'grid',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 10 }}>
                        <div>
                          <label className="erp-label">Producto principal del catálogo *</label>
                          <ErpSelect
                            value={prodIngNuevo}
                            onChange={setProdIngNuevo}
                            searchable
                            placeholder="Buscar dulce del catálogo..."
                            options={opcionesProductos}
                          />
                        </div>
                        <div>
                          <label className="erp-label">Cant.</label>
                          <input
                            type="number"
                            min="1"
                            max="50"
                            className="erp-input"
                            value={cantIngNuevo}
                            onChange={(e) => setCantIngNuevo(e.target.value)}
                          />
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div>
                          <label className="erp-label">Sustituto si se agota (opcional)</label>
                          <ErpSelect
                            value={sustIngNuevo}
                            onChange={setSustIngNuevo}
                            searchable
                            placeholder="Elegir sustituto automático..."
                            options={[{ value: '', label: 'Sin sustituto' }, ...opcionesProductos]}
                          />
                        </div>
                        <div>
                          <label className="erp-label">Nota / preparación (opcional)</label>
                          <input
                            type="text"
                            className="erp-input"
                            placeholder="Ej. Para decorar arriba"
                            value={notaIngNuevo}
                            onChange={(e) => setNotaIngNuevo(e.target.value)}
                          />
                        </div>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          onClick={agregarIngredienteAReceta}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                        >
                          <ErpIcon name="plus" size={14} />
                          <span>Agregar ingrediente</span>
                        </button>
                      </div>
                    </div>

                    {formReceta.ingredientes.length === 0 ? (
                      <ErpAlerta variante="morado" titulo="Sin ingredientes vinculados">
                        Agrega los productos del catálogo necesarios para habilitar el botón &ldquo;Agregar todos los ingredientes al carrito&rdquo; en la tienda.
                      </ErpAlerta>
                    ) : (
                      <div style={{ display: 'grid', gap: 8 }}>
                        {formReceta.ingredientes.map((ing, idx) => (
                          <div
                            key={`${ing.id_producto || idx}-${idx}`}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 10,
                              padding: '9px 12px',
                              borderRadius: 10,
                              border: '1px solid var(--linea)',
                              background: '#FFF',
                            }}
                          >
                            <div>
                              <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--erp-uva)' }}>
                                {ing.cantidad}× {ing.nombre_producto}
                                {ing.nota ? ` · ${ing.nota}` : ''}
                              </div>
                              {ing.nombre_sustituto && (
                                <div style={{ fontSize: 11.5, color: '#047857', marginTop: 2 }}>
                                  Sustituto automático si se agota: <strong>{ing.nombre_sustituto}</strong>
                                </div>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setFormReceta((prev) => ({
                                  ...prev,
                                  ingredientes: prev.ingredientes.filter((_, i) => i !== idx),
                                }))
                              }
                              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                              style={{ color: '#B91C1C' }}
                            >
                              <ErpIcon name="trash" size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">03</span>
                      <span className="erp-form-section__title">Pasos de preparación y publicación</span>
                    </div>

                    <div>
                      <label className="erp-label">Pasos (escribe un paso por línea)</label>
                      <textarea
                        rows={4}
                        className="erp-input"
                        style={{ resize: 'vertical', minHeight: 92 }}
                        placeholder={'1. Acomoda una capa de gomitas en la base del vaso.\n2. Agrega trozos de Pulparindo y limón al gusto.\n3. Corona con chile en polvo y sirve frío.'}
                        value={formReceta.pasosTexto}
                        onChange={(e) => setFormReceta((prev) => ({ ...prev, pasosTexto: e.target.value }))}
                      />
                    </div>

                    <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={formReceta.destacada}
                          onChange={(e) => setFormReceta((prev) => ({ ...prev, destacada: e.target.checked }))}
                          style={{ accentColor: '#EC008C', width: 16, height: 16 }}
                        />
                        <span>Destacar al inicio del recetario</span>
                      </label>

                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={formReceta.activo}
                          onChange={(e) => setFormReceta((prev) => ({ ...prev, activo: e.target.checked }))}
                          style={{ accentColor: '#EC008C', width: 16, height: 16 }}
                        />
                        <span>Publicar en la Tienda en Línea</span>
                      </label>
                    </div>
                  </section>
                </div>

                <footer className="erp-drawer__foot">
                  <button type="button" onClick={cerrarDrawer} className="erp-btn erp-btn--secundario erp-btn--pill">
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={guardando}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{guardando ? 'Guardando...' : 'Guardar receta'}</span>
                  </button>
                </footer>
              </form>
            </aside>
          </div>,
          document.body
        )}

      {/* ═══════════ DRAWER 3: EDITAR PLANTILLA FIJA DE AGUINALDOS ═══════════ */}
      {drawerTipo === 'aguinaldo' &&
        formAguinaldo &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`erp-drawer-backdrop ${cerrandoDrawer ? 'cerrando' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) cerrarDrawer();
            }}
          >
            <aside className="erp-drawer erp-drawer--wide erp-drawer--uva" role="dialog" aria-modal="true">
              <header className="erp-drawer__head">
                <div>
                  <span className="erp-drawer__eyebrow">Plantilla Fija #{formAguinaldo.id_plantilla} · Arma tus Aguinaldos</span>
                  <h3 className="erp-drawer__title">{formAguinaldo.nombre}</h3>
                </div>
                <button type="button" className="cerrar" onClick={cerrarDrawer} aria-label="Cerrar">
                  ✕
                </button>
              </header>

              <form onSubmit={guardarPlantillaAguinaldo} style={{ display: 'contents' }}>
                <div className="erp-drawer__body" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">01</span>
                      <span className="erp-form-section__title">Presentación en la tienda</span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 12 }}>
                      <div>
                        <label className="erp-label">Nombre de la plantilla *</label>
                        <input
                          type="text"
                          required
                          className="erp-input"
                          value={formAguinaldo.nombre}
                          onChange={(e) => setFormAguinaldo((prev) => ({ ...prev, nombre: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Etiqueta destacada</label>
                        <input
                          type="text"
                          className="erp-input"
                          placeholder="Ej. Más popular"
                          value={formAguinaldo.etiqueta_badge}
                          onChange={(e) => setFormAguinaldo((prev) => ({ ...prev, etiqueta_badge: e.target.value }))}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="erp-label">Subtítulo breve</label>
                      <input
                        type="text"
                        className="erp-input"
                        value={formAguinaldo.subtitulo}
                        onChange={(e) => setFormAguinaldo((prev) => ({ ...prev, subtitulo: e.target.value }))}
                      />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <div>
                        <label className="erp-label">Bolsitas sugeridas por defecto</label>
                        <input
                          type="number"
                          min="1"
                          max="1000"
                          className="erp-input"
                          value={formAguinaldo.bolsas_sugeridas}
                          onChange={(e) => setFormAguinaldo((prev) => ({ ...prev, bolsas_sugeridas: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Peso estimado por bolsita (g)</label>
                        <input
                          type="number"
                          min="50"
                          max="5000"
                          className="erp-input"
                          value={formAguinaldo.peso_estimado_gr}
                          onChange={(e) => setFormAguinaldo((prev) => ({ ...prev, peso_estimado_gr: e.target.value }))}
                        />
                      </div>
                    </div>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={formAguinaldo.activo}
                        onChange={(e) => setFormAguinaldo((prev) => ({ ...prev, activo: e.target.checked }))}
                        style={{ accentColor: '#EC008C', width: 16, height: 16 }}
                      />
                      <span>Visible para clientes en &ldquo;Arma tus aguinaldos&rdquo;</span>
                    </label>
                  </section>

                  <section className="erp-form-section">
                    <div className="erp-form-section__head">
                      <span className="erp-form-section__num">02</span>
                      <span className="erp-form-section__title">Dulces incluidos por bolsita</span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 100px auto', gap: 8, alignItems: 'end' }}>
                      <div>
                        <label className="erp-label">Agregar dulce del catálogo</label>
                        <ErpSelect
                          value={prodAgNuevo}
                          onChange={setProdAgNuevo}
                          searchable
                          placeholder="Buscar dulce..."
                          options={opcionesProductos}
                        />
                      </div>
                      <div>
                        <label className="erp-label">Pzas/bolsa</label>
                        <input
                          type="number"
                          min="1"
                          max="50"
                          className="erp-input"
                          value={piezasAgNuevo}
                          onChange={(e) => setPiezasAgNuevo(e.target.value)}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={agregarDulceAPlantilla}
                        className="erp-btn erp-btn--secundario erp-btn--pill"
                      >
                        <ErpIcon name="plus" size={14} />
                        <span>Añadir</span>
                      </button>
                    </div>

                    <div style={{ display: 'grid', gap: 8 }}>
                      {formAguinaldo.items.map((it, idx) => (
                        <div
                          key={`${it.id_producto || idx}-${idx}`}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            padding: '8px 12px',
                            borderRadius: 10,
                            border: '1px solid var(--linea)',
                            background: '#FFF',
                          }}
                        >
                          <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--erp-uva)' }}>
                            {it.nombre_producto}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <input
                              type="number"
                              min="1"
                              max="50"
                              className="erp-input"
                              style={{ width: 72, padding: '5px 8px', textAlign: 'center' }}
                              value={it.piezas_por_bolsa}
                              onChange={(e) => {
                                const v = Math.max(1, Math.min(50, Number(e.target.value || 1) || 1));
                                setFormAguinaldo((prev) => ({
                                  ...prev,
                                  items: prev.items.map((item, i) =>
                                    i === idx ? { ...item, piezas_por_bolsa: v } : item
                                  ),
                                }));
                              }}
                            />
                            <span style={{ fontSize: 12, color: 'var(--erp-text-muted)' }}>pzas</span>
                            <button
                              type="button"
                              onClick={() =>
                                setFormAguinaldo((prev) => ({
                                  ...prev,
                                  items: prev.items.filter((_, i) => i !== idx),
                                }))
                              }
                              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                              style={{ color: '#B91C1C' }}
                            >
                              <ErpIcon name="trash" size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                </div>

                <footer className="erp-drawer__foot">
                  <button type="button" onClick={cerrarDrawer} className="erp-btn erp-btn--secundario erp-btn--pill">
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={guardando}
                    className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                  >
                    <ErpIcon name="check" size={15} />
                    <span>{guardando ? 'Sincronizando...' : 'Guardar y sincronizar con tienda'}</span>
                  </button>
                </footer>
              </form>
            </aside>
          </div>,
          document.body
        )}
    </div>
  );
}
