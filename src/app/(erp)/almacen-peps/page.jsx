'use client';

/**
 * @module src/app/(erp)/almacen-peps/page.jsx
 * @description Módulo de Control de Inventario y Rotación PEPS (Primeras Entradas,
 * Primeras Salidas) del Almacén Nodo Central Sucursal 2 Norte en SIGE Candy (`CUS_03`).
 *
 * Cómo funciona y reglas de negocio (`RN_01_01`, `RN_S06`, `RN_S07`, `RN_S08`):
 * - Consulta `tbl_lotes_peps` ordenados ascendentemente por `fecha_caducidad` junto con
 *   su producto asociado en `tbl_productos`.
 * - Asigna automáticamente la cola de prioridad de salida (`_turnoProducto`: `#1 EN SALIR`,
 *   `#2`, etc.) entre lotes activos con existencia positiva del mismo dulce para guiar el picking.
 * - Registra nuevas entradas de lotes exigiendo producto con código de barras, número de lote,
 *   fecha de caducidad (regla operativa de negocio: vida útil mínima de 90 días en recepción;
 *   el semáforo interno alerta con prioridad los lotes a ≤ 45 días y marca los caducados),
 *   cantidad inicial > 0 y ubicación física en pasillo/anaquel.
 * - Permite ajustar cantidades disponibles (cambiando automáticamente a `Agotado` al llegar a 0)
 *   o bloquear lotes completos como `Bloqueado_por_Merma_Dano`. Un trigger SQL en BD sincroniza
 *   estos movimientos con `tbl_productos.stock_web` (stock 0 bloquea venta web).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Roles autorizados en navegación: `admin` y `almacen_2norte`.
 *
 * Tablas de Supabase:
 * - `tbl_lotes_peps` (lectura, alta, ajuste de `cantidad_disponible` y baja por merma).
 * - `tbl_productos` (lectura de catálogo, códigos de barras y `stock_web`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import {
  CANAL_SYNC_CATALOGO,
  CANAL_SYNC_REABASTECIMIENTO,
  publicarPingReabastecimiento,
  publicarPingStock
} from '@/lib/ecommerce/notificacionesTienda';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpAlerta from '@/components/erp/ErpAlerta';

/**
 * Pantalla de administración de lotes PEPS en la Sucursal 2 Norte.
 * Ofrece KPIs de almacén, filtros por estatus/pasillo/texto, vista en tarjetas PEPS o tabla
 * compacta y formulario plegable para recepción de mercancía.
 *
 * @returns {JSX.Element} Interfaz operativa del Almacén Nodo Central 2 Norte.
 */
export default function AlmacenPepsPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const seqCargaRef = useRef(0);

  const [lotes, setLotes] = useState([]);
  const [productos, setProductos] = useState([]);
  const [modoVista, setModoVista] = useState('tarjetas'); // 'tarjetas' | 'tabla'
  const [filtroEstado, setFiltroEstado] = useState('Activo_en_Rotacion_PEPS');
  const [filtroPasillo, setFiltroPasillo] = useState('todos');
  const [busqueda, setBusqueda] = useState('');
  const [mostrarFormLote, setMostrarFormLote] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [autorizarMenor90, setAutorizarMenor90] = useState(false);

  const [nuevoLote, setNuevoLote] = useState({
    id_producto: '',
    numero_lote: '',
    fecha_caducidad: '',
    cantidad_inicial: '',
    ubicacion_anaquel: 'Pasillo A - Anaquel 1'
  });

  /* ─────────── CARGA DE DATOS Y UTILIDADES PEPS ─────────── */

  /**
   * Consulta en paralelo los lotes ordenados por fecha de caducidad más próxima (`tbl_lotes_peps`)
   * y el catálogo de productos (`tbl_productos`) para el selector de recepción de mercancía.
   *
   * @param {{ silencioso?: boolean }} [opciones] Si es `true`, refresca sin mostrar loader global.
   * @returns {Promise<void>}
   */
  const cargarInventarioPeps = useCallback(async ({ silencioso = false } = {}) => {
    const miSeq = ++seqCargaRef.current;
    if (!silencioso) setCargando(true);
    try {
      const [{ data: lotesDB }, { data: prodsDB }] = await Promise.all([
        supabase
          .from('tbl_lotes_peps')
          .select('*, tbl_productos(nombre_dulce, presentacion, stock_web, imagen_url)')
          .order('fecha_caducidad', { ascending: true }),
        supabase
          .from('tbl_productos')
          .select('id_producto, codigo_barras, nombre_dulce, presentacion, stock_web, imagen_url')
          .order('nombre_dulce')
      ]);

      if (miSeq !== seqCargaRef.current) return;

      if (lotesDB) setLotes(lotesDB);
      if (prodsDB) {
        setProductos(prodsDB);
        if (prodsDB.length > 0) {
          setNuevoLote(prev => (prev.id_producto ? prev : { ...prev, id_producto: String(prodsDB[0].id_producto) }));
        }
      }
    } catch (err) {
      if (!silencioso) {
        notificarError('Almacén PEPS', err?.message || 'No se pudo sincronizar el inventario PEPS.');
      }
    } finally {
      if (miSeq === seqCargaRef.current) {
        setCargando(false);
      }
    }
  }, [supabase]);

  // Carga inicial + sincronización en tiempo real (Cero F5: Realtime + BroadcastChannel + foco)
  useEffect(() => {
    const rafCarga = requestAnimationFrame(() => {
      cargarInventarioPeps();
    });

    let timerDebounce = null;
    let canalBroadcast = null;
    let canalBroadcastCat = null;
    let ultimoSyncFoco = 0;

    const disparar = (inmediato = false) => {
      if (timerDebounce) clearTimeout(timerDebounce);
      timerDebounce = setTimeout(
        () => cargarInventarioPeps({ silencioso: true }),
        inmediato ? 80 : 200
      );
    };

    const canalRealtime = supabase
      .channel('sige-almacen-peps-vivo')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_lotes_peps' }, () => disparar())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_productos' }, () => disparar())
      .subscribe();

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        canalBroadcast = new BroadcastChannel(CANAL_SYNC_REABASTECIMIENTO);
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
      cancelAnimationFrame(rafCarga);
      if (timerDebounce) clearTimeout(timerDebounce);
      document.removeEventListener('visibilitychange', alRetomarFoco);
      window.removeEventListener('focus', alRetomarFoco);
      try {
        canalBroadcast?.close();
        canalBroadcastCat?.close();
      } catch {}
      supabase.removeChannel(canalRealtime);
    };
  }, [cargarInventarioPeps, supabase]);

  // Salto directo desde el buscador global Ctrl + K (?ver=<lote> o ?buscar=<producto/codigo>)
  useEffect(() => {
    if (cargando || typeof window === 'undefined') return;

    const aplicarFiltroDeepLink = termino => {
      const limpio = String(termino || '').trim();
      if (!limpio) return;

      const norm = limpio.toLowerCase();
      const tieneEnActivos = lotes.some(l => {
        if (l.estado !== 'Activo_en_Rotacion_PEPS') return false;
        const txt = `${l.numero_lote} ${l.codigo_barras} ${l.tbl_productos?.nombre_dulce || ''} ${l.ubicacion_anaquel}`.toLowerCase();
        return txt.includes(norm);
      });

      setBusqueda(limpio);
      setFiltroPasillo('todos');
      if (!tieneEnActivos) {
        setFiltroEstado('todos');
      }
      router.replace('/almacen-peps', { scroll: false });
    };

    const rafDeepLink = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.search);
      const termino = params.get('ver') || params.get('buscar');
      if (termino) aplicarFiltroDeepLink(termino);
    });

    const alEventoRegistro = e => {
      if (e.detail?.ruta === '/almacen-peps') {
        const termino = e.detail?.ver || e.detail?.buscar;
        if (termino) aplicarFiltroDeepLink(termino);
      }
    };

    window.addEventListener('sige-ver-registro', alEventoRegistro);
    return () => {
      cancelAnimationFrame(rafDeepLink);
      window.removeEventListener('sige-ver-registro', alEventoRegistro);
    };
  }, [cargando, lotes, router]);

  /**
   * Emite la notificación corporativa oficial superior derecha de SIGE Candy.
   *
   * @param {string} texto Mensaje descriptivo de la operación.
   * @param {'exito'|'error'} [tipo='exito'] Variante visual del aviso.
   * @returns {void}
   */
  function notificar(texto, tipo = 'exito') {
    if (tipo === 'error') {
      notificarError('Almacén PEPS', texto);
    } else {
      notificarExito('Almacén PEPS', texto);
    }
  }

  /**
   * Normaliza la ruta de imagen de un producto soportando URLs absolutas, Data URLs,
   * rutas relativas del directorio `public/` y respaldo corporativo `/img/ICONO.png`.
   *
   * @param {string|null|undefined} url Ruta o URL guardada en `tbl_productos.imagen_url`.
   * @returns {string} URL lista para renderizar en `<img>`.
   */
  const resolverImagen = url => {
    if (!url) return '/img/ICONO.png';
    if (url.startsWith('http') || url.startsWith('data:') || url.startsWith('blob:')) return url;
    return `/${url.replace(/^\//, '')}`;
  };

  /**
   * Evalúa los días restantes hasta la caducidad de un lote conforme al reporte `RE_02`
   * (umbrales escalonados de **30, 60 y 90 días**):
   * - `<= 0` días: Caducado (rojo).
   * - `1–30` días: Crítico ≤ 30d (rojo).
   * - `31–60` días: Urgente ≤ 60d (naranja).
   * - `61–90` días: Preventivo ≤ 90d (ámbar).
   * - `> 90` días: Óptimo / Vigente (verde).
   *
   * @param {string} fechaCad Fecha en formato `YYYY-MM-DD`.
   * @returns {{ dias: number, pctVida: number, color: string, etiqueta: string, clase: string, nivel: string }} Metadatos de semáforo PEPS.
   */
  function evaluarCaducidad(fechaCad) {
    const hoy = new Date();
    const cad = new Date(fechaCad + 'T00:00:00');
    const dias = Math.ceil((cad - hoy) / (1000 * 60 * 60 * 24));
    const pctVida = Math.max(6, Math.min(100, Math.round((dias / 180) * 100)));

    if (dias <= 0) {
      return { dias, pctVida: 100, color: '#B91C1C', etiqueta: 'Caducado', clase: 'erp-badge--naranja', nivel: 'caducado' };
    }
    if (dias <= 30) {
      return { dias, pctVida, color: '#DC2626', etiqueta: `Crítico ≤30d (${dias}d)`, clase: 'erp-badge--naranja', nivel: '30d' };
    }
    if (dias <= 60) {
      return { dias, pctVida, color: '#D97706', etiqueta: `Urgente ≤60d (${dias}d)`, clase: 'erp-badge--amarillo', nivel: '60d' };
    }
    if (dias <= 90) {
      return { dias, pctVida, color: '#B45309', etiqueta: `Preventivo ≤90d (${dias}d)`, clase: 'erp-badge--amarillo', nivel: '90d' };
    }
    return { dias, pctVida, color: '#047857', etiqueta: `Vigente (${dias}d)`, clase: 'erp-badge--verde', nivel: 'optimo' };
  }

  // Determina el orden de salida PEPS por producto (qué lote de ese mismo dulce debe salir #1, #2, etc.)
  const mapaOrdenPorProducto = {};
  lotes
    .filter(l => l.estado === 'Activo_en_Rotacion_PEPS' && Number(l.cantidad_disponible) > 0)
    .forEach(l => {
      const pid = l.id_producto;
      mapaOrdenPorProducto[pid] = (mapaOrdenPorProducto[pid] || 0) + 1;
      l._turnoProducto = mapaOrdenPorProducto[pid];
    });

  /* ─────────── OPERACIONES DE ENTRADA, AJUSTE Y MERMA PEPS ─────────── */

  /**
   * Notifica de forma asíncrona y no bloqueante a `POST /api/admin/reabastecimiento` cuando
   * un movimiento PEPS saca a un producto de existencia cero (`stockAnterior <= 0 && stockNuevo > 0`).
   * Alinea sus encabezados de autenticación con `/api/admin/*` (`Authorization: Bearer` y respaldo
   * local `x-erp-demo-admin` desde `candy_erp_sesion`).
   *
   * @param {Object} datos - Identificador y transición de stock del producto afectado.
   * @param {number} datos.id_producto - ID del producto en `tbl_productos`.
   * @param {string} [datos.codigo_barras] - Código de barras para enlace directo.
   * @param {string} [datos.nombre_dulce] - Nombre visible del producto.
   * @param {number} datos.stock_anterior - Stock web previo al movimiento PEPS.
   * @param {number} datos.stock_nuevo - Stock resultante mayor a cero.
   */
  async function dispararAvisoReabastecimiento({ id_producto, codigo_barras, nombre_dulce, stock_anterior, stock_nuevo }) {
    if (Number(stock_anterior || 0) > 0 || Number(stock_nuevo || 0) <= 0) return;
    try {
      const headersReab = { 'Content-Type': 'application/json' };
      const { data: sess } = await supabase.auth.getSession();
      if (sess?.session?.access_token) {
        headersReab.Authorization = `Bearer ${sess.session.access_token}`;
      }
      try {
        const sesionLocal = JSON.parse(localStorage.getItem('candy_erp_sesion') || 'null');
        const correoSige = sesionLocal?.correo || sesionLocal?.email;
        if (correoSige && sesionLocal?.rol) {
          headersReab['x-erp-demo-admin'] = correoSige;
        }
      } catch (_) {}

      if (!headersReab.Authorization && !headersReab['x-erp-demo-admin']) return;

      const res = await fetch('/api/admin/reabastecimiento', {
        method: 'POST',
        headers: headersReab,
        body: JSON.stringify({
          id_producto,
          codigo_barras,
          nombre_dulce,
          stock_anterior: Number(stock_anterior || 0),
          stock_nuevo: Number(stock_nuevo || 0)
        })
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.warn(
          `[Almacén PEPS] Aviso de reabastecimiento rechazado (${res.status}):`,
          payload?.error || 'Sin detalle'
        );
        return;
      }
      // Ping ligero del mismo origen para reflejar avisos al instante en pestañas abiertas de la tienda
      if (Number(payload?.clientesNotificados || 0) > 0) {
        publicarPingReabastecimiento();
      }
    } catch (errReab) {
      console.warn('[Almacén PEPS] Error no crítico al notificar reabastecimiento:', errReab);
    }
  }

  /**
   * Da de alta un nuevo lote activo en rotación PEPS (`tbl_lotes_peps`) vinculando
   * automáticamente el `codigo_barras` del producto seleccionado. El trigger en PostgreSQL
   * recalcula `tbl_productos.stock_web` de manera inmediata.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario de recepción.
   * @returns {Promise<void>}
   */
  async function registrarEntradaLote(e) {
    e.preventDefault();
    const prodSeleccionado = productos.find(p => String(p.id_producto) === String(nuevoLote.id_producto));
    if (!prodSeleccionado) return;

    const cant = Number(nuevoLote.cantidad_inicial);
    if (cant <= 0) {
      notificar('La cantidad inicial debe ser mayor a 0', 'error');
      return;
    }

    // Validación estricta RN_01_01: mínimo 90 días naturales de vida útil en recepción
    const diasVidaNueva = nuevoLote.fecha_caducidad
      ? evaluarCaducidad(nuevoLote.fecha_caducidad).dias
      : 0;
    if (diasVidaNueva < 90 && !autorizarMenor90) {
      notificar(
        `El lote tiene solo ${diasVidaNueva} días de vida útil (mínimo 90 días). Recházalo al proveedor o marca la autorización excepcional de Dirección.`,
        'error'
      );
      return;
    }

    const { error } = await supabase.from('tbl_lotes_peps').insert([{
      id_producto: prodSeleccionado.id_producto,
      codigo_barras: prodSeleccionado.codigo_barras,
      numero_lote: nuevoLote.numero_lote.trim().toUpperCase(),
      fecha_caducidad: nuevoLote.fecha_caducidad,
      cantidad_inicial: cant,
      cantidad_disponible: cant,
      ubicacion_anaquel: nuevoLote.ubicacion_anaquel,
      estado: 'Activo_en_Rotacion_PEPS'
    }]);

    if (error) {
      notificar('Error al registrar lote: ' + error.message, 'error');
    } else {
      const stockPrevio = Number(prodSeleccionado.stock_web || 0);
      publicarPingStock([prodSeleccionado.id_producto, prodSeleccionado.codigo_barras]);
      if (stockPrevio <= 0 && cant > 0) {
        dispararAvisoReabastecimiento({
          id_producto: prodSeleccionado.id_producto,
          codigo_barras: prodSeleccionado.codigo_barras,
          nombre_dulce: prodSeleccionado.nombre_dulce,
          stock_anterior: stockPrevio,
          stock_nuevo: cant
        });
      }
      notificar(`Lote ${nuevoLote.numero_lote.toUpperCase()} registrado · Stock de "${prodSeleccionado.nombre_dulce}" actualizado`);
      setMostrarFormLote(false);
      setAutorizarMenor90(false);
      setNuevoLote(prev => ({
        ...prev,
        numero_lote: '',
        fecha_caducidad: '',
        cantidad_inicial: ''
      }));
      cargarInventarioPeps({ silencioso: true });
    }
  }

  /**
   * Persiste el ajuste manual de `cantidad_disponible` de un lote en `tbl_lotes_peps`.
   * Si la cantidad llega a `0`, cambia automáticamente el estado a `Agotado`; si es mayor a `0`,
   * lo mantiene en `Activo_en_Rotacion_PEPS`.
   *
   * @param {object} lote Registro del lote seleccionado.
   * @param {number|string} nuevaCant Nueva cantidad física disponible.
   * @returns {Promise<void>}
   */
  async function actualizarCantidadLote(lote, nuevaCant) {
    const cantNum = Math.max(0, Number(nuevaCant));
    const nuevoEstado = cantNum === 0 ? 'Agotado' : 'Activo_en_Rotacion_PEPS';

    const { error } = await supabase
      .from('tbl_lotes_peps')
      .update({
        cantidad_disponible: cantNum,
        estado: nuevoEstado
      })
      .eq('id_lote', lote.id_lote);

    if (error) {
      notificar('Error al guardar ajuste: ' + error.message, 'error');
    } else {
      const stockPrevio = Number(lote.tbl_productos?.stock_web || 0);
      publicarPingStock([lote.id_producto, lote.codigo_barras]);
      if (stockPrevio <= 0 && cantNum > 0 && lote.id_producto) {
        dispararAvisoReabastecimiento({
          id_producto: lote.id_producto,
          codigo_barras: lote.codigo_barras,
          nombre_dulce: lote.tbl_productos?.nombre_dulce,
          stock_anterior: stockPrevio,
          stock_nuevo: cantNum
        });
      }
      notificar(`Cambios guardados · Lote ${lote.numero_lote} (${cantNum} disponibles)`);
      cargarInventarioPeps({ silencioso: true });
    }
  }

  /**
   * Da de baja un lote físico por daño o merma estableciendo `estado = 'Bloqueado_por_Merma_Dano'`
   * y `cantidad_disponible = 0` para retirarlo de inmediato del stock disponible en la tienda web.
   *
   * @param {object} lote Registro del lote afectado.
   * @returns {Promise<void>}
   */
  async function bloquearPorMerma(lote) {
    const { error } = await supabase
      .from('tbl_lotes_peps')
      .update({
        estado: 'Bloqueado_por_Merma_Dano',
        cantidad_disponible: 0
      })
      .eq('id_lote', lote.id_lote);

    if (error) {
      notificar('Error al reportar merma: ' + error.message, 'error');
    } else {
      publicarPingStock([lote.id_producto, lote.codigo_barras]);
      notificar(`Lote ${lote.numero_lote} dado de baja por merma · Stock web actualizado`);
      cargarInventarioPeps({ silencioso: true });
    }
  }

  const lotesActivos = lotes.filter(l => l.estado === 'Activo_en_Rotacion_PEPS');
  const totalUnidades = lotesActivos.reduce((acc, l) => acc + Number(l.cantidad_disponible || 0), 0);
  const lotes30d = lotesActivos.filter(l => evaluarCaducidad(l.fecha_caducidad).dias <= 30);
  const lotes60d = lotesActivos.filter(l => {
    const d = evaluarCaducidad(l.fecha_caducidad).dias;
    return d > 30 && d <= 60;
  });
  const lotes90d = lotesActivos.filter(l => {
    const d = evaluarCaducidad(l.fecha_caducidad).dias;
    return d > 60 && d <= 90;
  });
  const lotesRe02 = lotesActivos.filter(l => evaluarCaducidad(l.fecha_caducidad).dias <= 90);
  const lotesPorVencer = lotesRe02.length;
  const lotesMerma = lotes.filter(l => l.estado === 'Bloqueado_por_Merma_Dano').length;

  const diasNuevoLote = nuevoLote.fecha_caducidad
    ? evaluarCaducidad(nuevoLote.fecha_caducidad).dias
    : null;

  /**
   * Exporta el Reporte de Caducidades Próximas (`RE_02`: lotes activos con < 90 días ordenados ASC) en CSV.
   *
   * @returns {void}
   */
  function exportarReporteRe02Csv() {
    if (lotesRe02.length === 0) {
      notificar('No hay lotes activos con caducidad menor a 90 días para exportar.', 'error');
      return;
    }
    const cabeceras = [
      'Prioridad Caducidad',
      'Lote',
      'Codigo Barras',
      'Producto',
      'Ubicacion Anaquel',
      'Fecha Caducidad',
      'Dias Restantes',
      'Existencia Disponible',
    ];
    const filas = lotesRe02.map(l => {
      const ev = evaluarCaducidad(l.fecha_caducidad);
      return [
        ev.etiqueta,
        l.numero_lote,
        l.codigo_barras,
        l.tbl_productos?.nombre_dulce || 'Producto',
        l.ubicacion_anaquel || '',
        l.fecha_caducidad,
        ev.dias,
        l.cantidad_disponible,
      ];
    });
    const csv = [cabeceras, ...filas]
      .map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `caducidades_proximas_90d_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notificar(`Reporte de caducidades exportado (${lotesRe02.length} lotes ≤ 90 días).`);
  }

  /**
   * Abre versión imprimible / PDF del Reporte de Caducidades Próximas (`RE_02`).
   *
   * @returns {void}
   */
  function imprimirReporteRe02Pdf() {
    if (lotesRe02.length === 0) {
      notificar('No hay lotes con caducidad ≤ 90 días para imprimir.', 'error');
      return;
    }
    const win = window.open('', '_blank', 'width=860,height=920');
    if (!win) {
      notificar('Permite ventanas emergentes para imprimir el reporte de caducidades.', 'error');
      return;
    }
    const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const filasHtml = lotesRe02.map(l => {
      const ev = evaluarCaducidad(l.fecha_caducidad);
      return `<tr>
        <td><b>${esc(l.numero_lote)}</b><br/><small>${esc(l.codigo_barras)}</small></td>
        <td>${esc(l.tbl_productos?.nombre_dulce || 'Producto')}</td>
        <td>${esc(l.ubicacion_anaquel)}</td>
        <td><b>${esc(l.fecha_caducidad)}</b></td>
        <td style="color:${ev.color};font-weight:700;">${esc(ev.etiqueta)}</td>
        <td style="text-align:right;font-weight:700;">${esc(l.cantidad_disponible)} u.</td>
      </tr>`;
    }).join('');

    win.document.open();
    win.document.write(`<!doctype html><html lang="es-MX"><head><meta charset="utf-8"/><title>Caducidades Próximas · SIGE Candy</title>
      <style>body{font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#181222;margin:28px;}h1{margin:0;color:#3B0D54;font-size:20px;}table{width:100%;border-collapse:collapse;margin-top:16px;font-size:12.5px;}th{text-align:left;background:#FAF8FC;border-bottom:2px solid #3B0D54;padding:9px 10px;}td{padding:9px 10px;border-bottom:1px solid #ECE7F2;}</style>
      </head><body>
      <h1>Reporte de Caducidades Próximas (≤ 90 días) · Sucursal 2 Norte</h1>
      <p style="font-size:12px;color:#5B5468;">Generado desde SIGE Candy · Críticos ≤30d: <b>${lotes30d.length}</b> · Urgentes 31–60d: <b>${lotes60d.length}</b> · Preventivos 61–90d: <b>${lotes90d.length}</b></p>
      <table><thead><tr><th>Lote / SKU</th><th>Producto</th><th>Anaquel</th><th>Caducidad</th><th>Semáforo</th><th style="text-align:right">Existencia</th></tr></thead><tbody>${filasHtml}</tbody></table>
      <script>window.onload=()=>window.print();</script></body></html>`);
    win.document.close();
  }

  const pasillosUnicos = [...new Set(lotes.map(l => l.ubicacion_anaquel).filter(Boolean))];

  const lotesFiltrados = lotes.filter(l => {
    const dias = evaluarCaducidad(l.fecha_caducidad).dias;
    if (filtroEstado === 'por_vencer') {
      if (l.estado !== 'Activo_en_Rotacion_PEPS' || dias > 90) return false;
    } else if (filtroEstado === 're02_30') {
      if (l.estado !== 'Activo_en_Rotacion_PEPS' || dias > 30) return false;
    } else if (filtroEstado === 're02_60') {
      if (l.estado !== 'Activo_en_Rotacion_PEPS' || dias <= 30 || dias > 60) return false;
    } else if (filtroEstado === 're02_90') {
      if (l.estado !== 'Activo_en_Rotacion_PEPS' || dias <= 60 || dias > 90) return false;
    } else if (filtroEstado !== 'todos' && l.estado !== filtroEstado) {
      return false;
    }
    if (filtroPasillo !== 'todos' && l.ubicacion_anaquel !== filtroPasillo) return false;

    const texto = `${l.numero_lote} ${l.codigo_barras} ${l.tbl_productos?.nombre_dulce || ''} ${l.ubicacion_anaquel}`.toLowerCase();
    return texto.includes(busqueda.toLowerCase());
  });

  return (
    <div>
      {/* ENCABEZADO CORPORATIVO */}
      <div className="erp-page-header erp-anim-1">
        <div>
          <span className="erp-badge erp-badge--uva">Control de Inventario · Sucursal 2 Norte</span>
          <h1 className="erp-page-title">Almacén Nodo Central 2 Norte y Rotación PEPS</h1>
          <p className="erp-page-subtitle">
            Cola inteligente de salida por fecha de caducidad: el lote que vence primero se posiciona automáticamente al frente.
          </p>
        </div>

        <div className="erp-segmented">
          <button
            type="button"
            className={modoVista === 'tarjetas' ? 'activo' : ''}
            onClick={() => setModoVista('tarjetas')}
          >
            <ErpIcon name="dashboard" size={14} />
            <span>Tarjetas PEPS</span>
          </button>
          <button
            type="button"
            className={modoVista === 'tabla' ? 'activo' : ''}
            onClick={() => setModoVista('tabla')}
          >
            <ErpIcon name="clipboard" size={14} />
            <span>Tabla General</span>
          </button>
        </div>
      </div>

      {/* INDICADORES KPI DE ALMACÉN */}
      <div className="erp-kpi-grid erp-anim-2">
        <div className="erp-kpi" style={{ '--c': '#00A650' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--texto-2)', fontWeight: 600 }}>Lotes Activos en Rotación</span>
            <span className="erp-kpi__ico" style={{ '--c': '#00A650' }}>
              <ErpIcon name="box" size={18} />
            </span>
          </div>
          <div className="erp-kpi__valor">{lotesActivos.length}</div>
          <span style={{ fontSize: 12, color: 'var(--verde)', fontWeight: 600 }}>Ordenados por caducidad PEPS</span>
        </div>

        <div className="erp-kpi" style={{ '--c': '#3C1053' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--texto-2)', fontWeight: 600 }}>Unidades Físicas (2 Norte)</span>
            <span className="erp-kpi__ico" style={{ '--c': '#3C1053' }}>
              <ErpIcon name="building" size={18} />
            </span>
          </div>
          <div className="erp-kpi__valor">{totalUnidades}</div>
          <span style={{ fontSize: 12, color: 'var(--texto-2)' }}>Sincronizadas en vivo con tienda web</span>
        </div>

        <div className="erp-kpi" style={{ '--c': '#F7941D' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--texto-2)', fontWeight: 600 }}>Caducidad Próxima (≤ 90 días)</span>
            <span className="erp-kpi__ico" style={{ '--c': '#F7941D' }}>
              <ErpIcon name="clock" size={18} />
            </span>
          </div>
          <div className="erp-kpi__valor">{lotesPorVencer}</div>
          <span style={{ fontSize: 12, color: 'var(--texto-2)' }}>
            ≤30d: <b>{lotes30d.length}</b> · 31–60d: <b>{lotes60d.length}</b> · 61–90d: <b>{lotes90d.length}</b>
          </span>
        </div>

        <div className="erp-kpi" style={{ '--c': '#F04E23' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--texto-2)', fontWeight: 600 }}>Bajas por Merma o Daño</span>
            <span className="erp-kpi__ico" style={{ '--c': '#F04E23' }}>
              <ErpIcon name="alert" size={18} />
            </span>
          </div>
          <div className="erp-kpi__valor">{lotesMerma}</div>
          <span style={{ fontSize: 12, color: 'var(--texto-2)' }}>Descontados automáticamente</span>
        </div>
      </div>

      {/* REPORTE PROACTIVO RE_02: CADUCIDADES PRÓXIMAS 30 / 60 / 90 DÍAS */}
      {lotesRe02.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <ErpAlerta
            variante={lotes30d.length > 0 ? 'error' : 'alerta'}
            banner
            titulo={`Caducidades próximas: ${lotesRe02.length} ${lotesRe02.length === 1 ? 'lote vence' : 'lotes vencen'} en menos de 90 días`}
            acciones={
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setFiltroEstado(prev => (prev === 're02_30' ? 'Activo_en_Rotacion_PEPS' : 're02_30'))}
                  className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                >
                  ≤ 30d ({lotes30d.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFiltroEstado(prev => (prev === 're02_60' ? 'Activo_en_Rotacion_PEPS' : 're02_60'))}
                  className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                >
                  31–60d ({lotes60d.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFiltroEstado(prev => (prev === 're02_90' ? 'Activo_en_Rotacion_PEPS' : 're02_90'))}
                  className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                >
                  61–90d ({lotes90d.length})
                </button>
                <button
                  type="button"
                  onClick={exportarReporteRe02Csv}
                  className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                >
                  <ErpIcon name="download" size={13} />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  onClick={imprimirReporteRe02Pdf}
                  className="erp-btn erp-btn--uva erp-btn--sm erp-btn--pill"
                >
                  <span>Imprimir reporte</span>
                </button>
              </div>
            }
          >
            Prioriza la salida PEPS de estos lotes en picking o programa promoción en línea antes de su vencimiento.
          </ErpAlerta>
        </div>
      )}

      {/* BARRA DE BÚSQUEDA, FILTROS Y BOTÓN CON ANIMACIÓN DE DESPLIEGUE */}
      <div
        className="erp-card erp-anim-3"
        style={{
          padding: '16px 20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 280, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: 230, maxWidth: 340 }}>
            <input
              className="erp-input"
              style={{ paddingLeft: 36 }}
              placeholder="Buscar lote, dulce o código..."
              value={busqueda}
              onChange={e => setBusqueda(e.target.value)}
            />
            <span style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--tenue)' }}>
              <ErpIcon name="search" size={15} />
            </span>
          </div>

          <div style={{ width: 210 }}>
            <select
              className="erp-select"
              value={filtroPasillo}
              onChange={e => setFiltroPasillo(e.target.value)}
            >
              <option value="todos">Todos los pasillos / anaqueles</option>
              {pasillosUnicos.map(pas => (
                <option key={pas} value={pas}>{pas}</option>
              ))}
            </select>
          </div>

          <div className="erp-segmented">
            <button
              type="button"
              className={filtroEstado === 'Activo_en_Rotacion_PEPS' ? 'activo' : ''}
              onClick={() => setFiltroEstado('Activo_en_Rotacion_PEPS')}
            >
              Activos ({lotesActivos.length})
            </button>
            <button
              type="button"
              className={filtroEstado === 'por_vencer' ? 'activo' : ''}
              onClick={() => setFiltroEstado('por_vencer')}
            >
              Por Vencer ({lotesPorVencer})
            </button>
            <button
              type="button"
              className={filtroEstado === 'Bloqueado_por_Merma_Dano' ? 'activo' : ''}
              onClick={() => setFiltroEstado('Bloqueado_por_Merma_Dano')}
            >
              Mermas ({lotesMerma})
            </button>
            <button
              type="button"
              className={filtroEstado === 'todos' ? 'activo' : ''}
              onClick={() => setFiltroEstado('todos')}
            >
              Todos ({lotes.length})
            </button>
          </div>
        </div>

        {/* BOTÓN QUE ACTIVA LA ANIMACIÓN DESPLEGABLE DE REGISTRO DE LOTE */}
        <button
          type="button"
          onClick={() => setMostrarFormLote(!mostrarFormLote)}
          className="erp-btn erp-btn--primario"
        >
          <span className={`erp-icon-rotate ${mostrarFormLote ? 'abierto' : ''}`} style={{ display: 'inline-flex' }}>
            <ErpIcon name="plus" size={16} />
          </span>
          <span>{mostrarFormLote ? 'Cerrar Registro de Lote' : 'Registrar Nuevo Lote'}</span>
        </button>
      </div>

      {/* ACORDEÓN ANIMADO FLUIDO PARA REGISTRAR UN NUEVO LOTE */}
      <div className={`erp-collapse ${mostrarFormLote ? 'abierto' : ''}`}>
        <div className="erp-collapse__inner">
          <form onSubmit={registrarEntradaLote} className="erp-card" style={{ margin: 0, border: '1.5px solid var(--marca)' }}>
            <div className="erp-card__header">
              <div className="erp-card__title">
                <ErpIcon name="box" size={17} style={{ color: 'var(--marca)' }} />
                <span>Recepción de Mercancía y Alta de Nuevo Lote PEPS (Nodo 2 Norte)</span>
              </div>
              <span className="erp-badge erp-badge--verde">Trigger SQL: Suma automática a Stock Web</span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14 }}>
              <div>
                <label className="erp-label">Producto / Dulce Recibido *</label>
                <select
                  required
                  className="erp-select"
                  value={nuevoLote.id_producto}
                  onChange={e => setNuevoLote({ ...nuevoLote, id_producto: e.target.value })}
                >
                  {productos.map(p => (
                    <option key={p.id_producto} value={p.id_producto}>
                      {p.codigo_barras} — {p.nombre_dulce} (Stock actual: {p.stock_web})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="erp-label">Código / Número de Lote *</label>
                <input
                  required
                  className="erp-input"
                  placeholder="Código identificador del lote"
                  value={nuevoLote.numero_lote}
                  onChange={e => setNuevoLote({ ...nuevoLote, numero_lote: e.target.value })}
                />
              </div>

              <div>
                <label className="erp-label">Fecha de Caducidad *</label>
                <input
                  required
                  type="date"
                  min={new Date().toISOString().split('T')[0]}
                  className="erp-input"
                  value={nuevoLote.fecha_caducidad}
                  onChange={e => setNuevoLote({ ...nuevoLote, fecha_caducidad: e.target.value })}
                />
              </div>

              <div>
                <label className="erp-label">Cantidad de Piezas / Cajas *</label>
                <input
                  required
                  type="number"
                  min="1"
                  className="erp-input"
                  placeholder="Cantidad de unidades"
                  value={nuevoLote.cantidad_inicial}
                  onChange={e => setNuevoLote({ ...nuevoLote, cantidad_inicial: e.target.value })}
                />
              </div>

              <div>
                <label className="erp-label">Ubicación Física en Almacén *</label>
                <select
                  className="erp-select"
                  value={nuevoLote.ubicacion_anaquel}
                  onChange={e => setNuevoLote({ ...nuevoLote, ubicacion_anaquel: e.target.value })}
                >
                  <option value="Pasillo A - Anaquel 1">Pasillo A - Anaquel 1 (Gomitas)</option>
                  <option value="Pasillo A - Anaquel 2">Pasillo A - Anaquel 2 (Chocolates)</option>
                  <option value="Pasillo A - Anaquel 3">Pasillo A - Anaquel 3 (Caramelos)</option>
                  <option value="Pasillo B - Anaquel 1">Pasillo B - Anaquel 1 (Paletas)</option>
                  <option value="Pasillo C - Anaquel 1">Pasillo C - Anaquel 1 (Enchilados)</option>
                  <option value="Zona Bultos - Tarima 1">Zona Bultos - Tarima 1 (Piñatero)</option>
                </select>
              </div>
            </div>

            {diasNuevoLote !== null && diasNuevoLote < 90 && (
              <div style={{ marginTop: 14 }}>
                <ErpAlerta
                  variante="alerta"
                  compacto
                  apilado
                  titulo={`Caducidad menor a 90 días (${diasNuevoLote} días)`}
                >
                  <div style={{ marginBottom: 8 }}>
                    La mercancía recibida debe contar con al menos <b>90 días naturales</b> de vida útil; de lo contrario, recházala al proveedor.
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 700, color: '#78350F' }}>
                    <input
                      type="checkbox"
                      checked={autorizarMenor90}
                      onChange={e => setAutorizarMenor90(e.target.checked)}
                    />
                    <span>Confirmo autorización excepcional de Dirección para recibir este lote con &lt; 90 días</span>
                  </label>
                </ErpAlerta>
              </div>
            )}

            <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--linea)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setMostrarFormLote(false)} className="erp-btn erp-btn--secundario">
                Cancelar
              </button>
              <button type="submit" className="erp-btn erp-btn--primario">
                <ErpIcon name="check" size={15} />
                <span>Guardar y Dar Entrada al Lote</span>
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* CONTENIDO PRINCIPAL: TARJETAS INTUITIVAS DE COLA PEPS O TABLA */}
      {cargando ? (
        <div className="erp-card" style={{ textAlign: 'center', padding: 48, color: 'var(--texto-2)' }}>
          Sincronizando lotes PEPS del almacén...
        </div>
      ) : lotesFiltrados.length === 0 ? (
        <div className="erp-card" style={{ textAlign: 'center', padding: 48, color: 'var(--tenue)' }}>
          No se encontraron lotes registrados bajo este criterio.
        </div>
      ) : modoVista === 'tarjetas' ? (
        <div className="erp-peps-grid erp-anim-4">
          {lotesFiltrados.map(l => {
            const semaforo = evaluarCaducidad(l.fecha_caducidad);
            const esActivo = l.estado === 'Activo_en_Rotacion_PEPS';
            const esPrimeroEnSalir = esActivo && l._turnoProducto === 1;
            const pctStock = l.cantidad_inicial > 0
              ? Math.round((Number(l.cantidad_disponible) / Number(l.cantidad_inicial)) * 100)
              : 0;

            return (
              <article
                key={l.id_lote}
                className={`erp-peps-card ${esPrimeroEnSalir ? 'erp-peps-card--primero' : ''}`}
              >
                {/* Fila superior: Turno PEPS y Estado */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  {esActivo ? (
                    esPrimeroEnSalir ? (
                      <span className="erp-badge erp-badge--verde">
                        <span className="erp-badge__dot" />
                        #1 EN SALIR (Prioridad PEPS)
                      </span>
                    ) : (
                      <span className="erp-badge erp-badge--uva">
                        #{l._turnoProducto} En Reserva PEPS
                      </span>
                    )
                  ) : l.estado === 'Agotado' ? (
                    <span className="erp-badge erp-badge--amarillo">Lote Agotado</span>
                  ) : (
                    <span className="erp-badge erp-badge--naranja">Baja por Merma / Daño</span>
                  )}

                  <span style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 800, color: 'var(--uva)' }}>
                    {l.numero_lote}
                  </span>
                </div>

                {/* Producto asociado con fotografía */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ width: 54, height: 54, borderRadius: 10, background: '#F8F6FA', border: '1px solid var(--linea)', padding: 6, display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                    <img
                      src={resolverImagen(l.tbl_productos?.imagen_url)}
                      alt=""
                      style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                      onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                    />
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--texto)', lineHeight: 1.25 }}>
                      {l.tbl_productos?.nombre_dulce || 'Producto'}
                    </h3>
                    <p style={{ fontSize: 12, color: 'var(--texto-2)', marginTop: 2 }}>
                      {l.tbl_productos?.presentacion || 'Pieza'} · Código: <span style={{ fontFamily: 'monospace' }}>{l.codigo_barras}</span>
                    </p>
                  </div>
                </div>

                {/* Bloque de Ubicación y Caducidad */}
                <div className="erp-peps-card__meta">
                  <div>
                    <small style={{ fontSize: 10.5, color: 'var(--tenue)', display: 'block', marginBottom: 2 }}>
                      Ubicación Anaquel
                    </small>
                    <b style={{ fontSize: 12.5, color: 'var(--texto)' }}>{l.ubicacion_anaquel}</b>
                  </div>
                  <div>
                    <small style={{ fontSize: 10.5, color: 'var(--tenue)', display: 'block', marginBottom: 2 }}>
                      Caducidad ({semaforo.etiqueta})
                    </small>
                    <b style={{ fontSize: 12.5, color: semaforo.color }}>{l.fecha_caducidad}</b>
                  </div>
                </div>

                {/* Barra de progreso de consumo del lote */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 5 }}>
                    <span style={{ color: 'var(--texto-2)', fontWeight: 600 }}>Existencia en el lote</span>
                    <b>{l.cantidad_disponible} de {l.cantidad_inicial} u. ({pctStock}%)</b>
                  </div>
                  <div style={{ height: 7, background: '#ECEAEF', borderRadius: 99, overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${pctStock}%`,
                        height: '100%',
                        background: esPrimeroEnSalir ? '#00A650' : 'var(--uva)',
                        borderRadius: 99,
                        transition: 'width 0.3s ease'
                      }}
                    />
                  </div>
                </div>

                {/* Controles inferiores intuitivos */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 10, borderTop: '1px solid var(--linea)', gap: 8 }}>
                  <div className="erp-stepper">
                    <button
                      type="button"
                      disabled={!esActivo}
                      onClick={() => actualizarCantidadLote(l, Number(l.cantidad_disponible) - 1)}
                    >
                      −
                    </button>
                    <input
                      type="number"
                      min="0"
                      disabled={!esActivo}
                      value={l.cantidad_disponible}
                      onChange={e => {
                        const copia = lotes.map(item =>
                          item.id_lote === l.id_lote ? { ...item, cantidad_disponible: e.target.value } : item
                        );
                        setLotes(copia);
                      }}
                    />
                    <button
                      type="button"
                      disabled={!esActivo}
                      onClick={() => actualizarCantidadLote(l, Number(l.cantidad_disponible) + 1)}
                    >
                      +
                    </button>
                  </div>

                  {esActivo ? (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => bloquearPorMerma(l)}
                        className="erp-btn erp-btn--secundario"
                        style={{ padding: '7px 10px', fontSize: 11.5, color: 'var(--naranja)' }}
                        title="Dar de baja por merma o daño físico"
                      >
                        <ErpIcon name="trash" size={13} />
                        <span>Merma</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => actualizarCantidadLote(l, l.cantidad_disponible)}
                        className="erp-btn erp-btn--primario"
                        style={{ padding: '7px 13px', fontSize: 12 }}
                      >
                        <ErpIcon name="check" size={14} />
                        <span>Guardar</span>
                      </button>
                    </div>
                  ) : (
                    <span style={{ fontSize: 11.5, color: 'var(--tenue)', fontWeight: 600 }}>Lote cerrado</span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* VISTA DE TABLA GENERAL COMPACTA */
        <div className="erp-tabla-wrap erp-anim-4">
          <table className="erp-tabla">
            <thead>
              <tr>
                <th>Turno PEPS</th>
                <th>Lote</th>
                <th>Producto</th>
                <th>Ubicación</th>
                <th>Caducidad</th>
                <th>Disponibilidad</th>
                <th>Estatus</th>
                <th style={{ textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {lotesFiltrados.map(l => {
                const semaforo = evaluarCaducidad(l.fecha_caducidad);
                const esActivo = l.estado === 'Activo_en_Rotacion_PEPS';
                return (
                  <tr key={l.id_lote}>
                    <td>
                      {esActivo ? (
                        <span className={`erp-badge ${l._turnoProducto === 1 ? 'erp-badge--verde' : 'erp-badge--uva'}`}>
                          #{l._turnoProducto} Salida
                        </span>
                      ) : (
                        <span style={{ fontSize: 11.5, color: 'var(--tenue)' }}>—</span>
                      )}
                    </td>
                    <td>
                      <b style={{ fontFamily: 'monospace' }}>{l.numero_lote}</b>
                      <small style={{ display: 'block', color: 'var(--tenue)', fontSize: 11 }}>{l.codigo_barras}</small>
                    </td>
                    <td>
                      <b style={{ display: 'block' }}>{l.tbl_productos?.nombre_dulce}</b>
                      <small style={{ color: 'var(--texto-2)' }}>{l.tbl_productos?.presentacion}</small>
                    </td>
                    <td>{l.ubicacion_anaquel}</td>
                    <td>
                      <b style={{ display: 'block', fontSize: 12.5 }}>{l.fecha_caducidad}</b>
                      <span className={`erp-badge ${semaforo.clase}`}>{semaforo.etiqueta}</span>
                    </td>
                    <td>
                      <div className="erp-stepper">
                        <button type="button" disabled={!esActivo} onClick={() => actualizarCantidadLote(l, Number(l.cantidad_disponible) - 1)}>−</button>
                        <input
                          type="number"
                          min="0"
                          disabled={!esActivo}
                          value={l.cantidad_disponible}
                          onChange={e => {
                            const copia = lotes.map(item =>
                              item.id_lote === l.id_lote ? { ...item, cantidad_disponible: e.target.value } : item
                            );
                            setLotes(copia);
                          }}
                        />
                        <button type="button" disabled={!esActivo} onClick={() => actualizarCantidadLote(l, Number(l.cantidad_disponible) + 1)}>+</button>
                      </div>
                    </td>
                    <td>
                      {esActivo ? (
                        <span className="erp-badge erp-badge--verde">En Rotación</span>
                      ) : l.estado === 'Agotado' ? (
                        <span className="erp-badge erp-badge--amarillo">Agotado</span>
                      ) : (
                        <span className="erp-badge erp-badge--naranja">Merma</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {esActivo && (
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button onClick={() => actualizarCantidadLote(l, l.cantidad_disponible)} className="erp-btn erp-btn--primario" style={{ padding: '6px 10px', fontSize: 11.5 }}>
                            <ErpIcon name="check" size={13} />
                            <span>Guardar</span>
                          </button>
                          <button onClick={() => bloquearPorMerma(l)} className="erp-btn erp-btn--secundario" style={{ padding: '6px 10px', fontSize: 11.5, color: 'var(--naranja)' }}>
                            <ErpIcon name="trash" size={13} />
                            <span>Merma</span>
                          </button>
                        </div>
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
  );
}