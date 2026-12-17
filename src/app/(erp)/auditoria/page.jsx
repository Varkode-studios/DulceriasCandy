'use client';

/**
 * @module src/app/(erp)/auditoria/page.jsx
 * @description Módulo de Bitácora y Control de Accesos de SIGE Candy (solo lectura).
 * Centraliza el historial inmutable de inicios/cierres de sesión, intentos de acceso fallidos,
 * movimientos operativos y alertas automáticas de seguridad (incluyendo cambios fuera de la
 * hora de corte de las 17:00 hrs en Puebla).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Exclusivo para el rol `admin`. Al montar, valida tanto la sesión local
 *   (`localStorage.candy_erp_sesion`) como el perfil real en `tbl_perfiles_usuarios`
 *   vía `supabase.auth.getUser()`; si el usuario no es `admin`, muestra bloqueo de acceso.
 *
 * Funcionalidades principales:
 * - Clasificación automática de seguridad (`critica`, `atencion`, `informativa`) y paleta
 *   corporativa de indicadores vía `src/lib/erp/seguridadAuditoria.js` sin alterar la BD ni el login.
 * - Control de alertas revisadas por operador (`localStorage`, desacoplado de Supabase) con
 *   descuento automático al abrir `Ver detalle` y acuse masivo sin alterar la inmutabilidad.
 * - Lectura opcional del parámetro `?modulo=...` para aterrizar pre-filtrado desde otro módulo.
 * - KPIs clicables calculados en zona horaria `America/Mexico_City` (Puebla) y píldora ejecutiva
 *   ciruela con colapso suave al llegar a `0` pendientes.
 * - Barra de filtros `.erp-workbar` con acordeón GPU `Más filtros` (`Tipo de evento`, `Colaborador`,
 *   `Desde` y `Hasta`) y paginación estilo píldora con elipsis reales (`…`).
 * - Drawer lateral derecho `"Detalle del movimiento"` vía `createPortal(..., document.body)`.
 * - Exportación del conjunto filtrado a archivo Excel (`.xlsx`) mediante `xlsx` con feedback toast.
 *
 * Tablas de Supabase:
 * - `tbl_bitacora_auditoria` (lectura de los últimos 500 movimientos ordenados descendentemente).
 * - `tbl_perfiles_usuarios` (verificación de rol de administrador).
 */

import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import * as XLSX from 'xlsx';
import { createClient } from '@/lib/supabase/client';
import { notificarExito, notificarError } from '@/lib/erp/notificaciones';
import {
  ETIQUETAS_EVENTO_AUDITORIA,
  evaluarSeguridadRegistros,
  limpiarTextoAuditoria,
  marcarAlertaRevisada,
  marcarMultiplesAlertasRevisadas,
  obtenerAlertasRevisadas,
  obtenerColorEventoAuditoria,
  obtenerEtiquetaEvento
} from '@/lib/erp/seguridadAuditoria';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpDatePicker from '@/components/erp/ErpDatePicker';

/* ─────────── HELPERS DE FECHA, INICIALES Y PAGINACIÓN ─────────── */

/**
 * Convierte una marca de tiempo ISO a clave de fecha `YYYY-MM-DD` en zona horaria
 * `America/Mexico_City` (Puebla) para agrupar métricas diarias y comparar rangos sin desfase UTC.
 *
 * @param {string|null|undefined} isoStr Marca de tiempo ISO proveniente de la base de datos.
 * @returns {string} Fecha en formato `YYYY-MM-DD` o cadena vacía si es inválida.
 */
function fechaMX(isoStr) {
  if (!isoStr) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Mexico_City',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(isoStr));
  } catch {
    return '';
  }
}

/**
 * Extrae hasta dos iniciales limpias del nombre de un colaborador para su avatar en el drawer.
 *
 * @param {string|null|undefined} nombre Nombre completo del colaborador.
 * @returns {string} Iniciales en mayúsculas o `'?'`.
 */
function obtenerIniciales(nombre) {
  const limpio = limpiarTextoAuditoria(nombre);
  const partes = limpio.split(/\s+/).filter(Boolean);
  if (partes.length === 0) return '?';
  if (partes.length === 1) return partes[0].charAt(0).toUpperCase();
  return `${partes[0].charAt(0)}${partes[1].charAt(0)}`.toUpperCase();
}

/**
 * Construye la secuencia de números de página con elipsis (`'...'`) reales cuando hay huecos,
 * evitando saltos secos como `1 2 6`.
 *
 * @param {number} actual Página actual (base 1).
 * @param {number} total Total de páginas disponibles.
 * @returns {Array<number|string>} Secuencia de números de página y separadores `'...'`.
 */
function construirSecuenciaPaginas(actual, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const visibles = new Set([1, total, actual - 1, actual, actual + 1]);
  const ordenadas = Array.from(visibles)
    .filter(n => n >= 1 && n <= total)
    .sort((a, b) => a - b);

  const resultado = [];
  for (let i = 0; i < ordenadas.length; i += 1) {
    const num = ordenadas[i];
    const prev = ordenadas[i - 1];
    if (prev !== undefined && num - prev > 1) {
      resultado.push(num - prev === 2 ? prev + 1 : `ellipsis-${prev}-${num}`);
    }
    resultado.push(num);
  }
  return resultado;
}

/* ─────────── COMPONENTE PRINCIPAL DE BITÁCORA Y ACCESOS ─────────── */

/**
 * Vista inmutable de bitácora, control de accesos y alertas de seguridad de SIGE Candy
 * (exclusiva para Dirección / `admin`).
 *
 * @returns {JSX.Element} Tablero ejecutivo de KPIs, alertas, filtros, tabla paginada y drawer de detalle.
 */
export default function AuditoriaGlobalPage() {
  const supabase = useMemo(() => createClient(), []);

  const [usuarioActual, setUsuarioActual] = useState(null);
  const [verificandoAcceso, setVerificandoAcceso] = useState(true);
  const [registros, setRegistros] = useState([]);
  const [cargando, setCargando] = useState(true);

  // Filtros
  const [vistaRapida, setVistaRapida] = useState('todos'); // 'todos' | 'accesos' | 'operacion' | 'alertas'
  const [busqueda, setBusqueda] = useState('');
  const [filtroModulo, setFiltroModulo] = useState('todos');
  const [filtroNivel, setFiltroNivel] = useState('todos'); // 'todos' | 'pendiente' | 'critica' | 'atencion' | 'informativa'
  const [filtroAccion, setFiltroAccion] = useState('todos');
  const [filtroUsuario, setFiltroUsuario] = useState('todos');
  const [fechaDesde, setFechaDesde] = useState('');
  const [fechaHasta, setFechaHasta] = useState('');
  const [masFiltrosAbierto, setMasFiltrosAbierto] = useState(false);

  // Acuses locales de alertas revisadas por operador (la bitácora en BD es 100% inmutable)
  const [alertasRevisadas, setAlertasRevisadas] = useState(() => new Set());

  // Drawer de detalle de movimiento
  const [registroDetalle, setRegistroDetalle] = useState(null);
  const [cerrandoDetalle, setCerrandoDetalle] = useState(false);

  // Paginación
  const [pagina, setPagina] = useState(1);
  const porPagina = 40;

  const identificadorOperador =
    usuarioActual?.correo || usuarioActual?.id_usuario || usuarioActual?.nombre || '';

  useEffect(() => {
    const rafInit = requestAnimationFrame(() => {
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const mod = params.get('modulo');
        if (mod) setFiltroModulo(mod);
      }
      inicializar();
    });
    return () => cancelAnimationFrame(rafInit);
  }, []);

  useEffect(() => {
    const rafPag = requestAnimationFrame(() => setPagina(1));
    return () => cancelAnimationFrame(rafPag);
  }, [vistaRapida, busqueda, filtroModulo, filtroNivel, filtroAccion, filtroUsuario, fechaDesde, fechaHasta]);

  /**
   * Abre el drawer lateral derecho con la trazabilidad completa de un movimiento.
   * Si el registro corresponde a una alerta crítica aún pendiente, registra automáticamente
   * el acuse de revisión del operador actual para descontarla al instante sin alterar Supabase.
   *
   * @param {object} reg Registro seleccionado de `tbl_bitacora_auditoria`.
   * @returns {void}
   */
  function abrirDetalle(reg) {
    setCerrandoDetalle(false);
    setRegistroDetalle(reg);

    const idStr = String(reg?.id_auditoria ?? '');
    const ev = mapaSeguridad.get(reg?.id_auditoria);
    if (idStr && ev?.nivel === 'critica' && !alertasRevisadas.has(idStr)) {
      const actualizado = marcarAlertaRevisada(identificadorOperador, idStr);
      setAlertasRevisadas(actualizado);
    }
  }

  /**
   * Cierra el drawer de detalle respetando su transición CSS de salida (200 ms).
   *
   * @returns {void}
   */
  function cerrarDetalle() {
    if (cerrandoDetalle) return;
    setCerrandoDetalle(true);
    setTimeout(() => {
      setRegistroDetalle(null);
      setCerrandoDetalle(false);
    }, 200);
  }

  // Bloqueo seguro de scroll del body y cierre por Escape cuando el drawer está abierto
  useEffect(() => {
    if (registroDetalle) {
      document.body.style.overflow = 'hidden';
      const alEscape = e => {
        if (e.key === 'Escape') cerrarDetalle();
      };
      document.addEventListener('keydown', alEscape);
      return () => {
        document.body.style.overflow = '';
        document.removeEventListener('keydown', alEscape);
      };
    }
    document.body.style.overflow = '';
    return undefined;
  }, [registroDetalle]);

  /* ─────────── VERIFICACIÓN RBAC Y CARGA DE BITÁCORA ─────────── */

  /**
   * Resuelve el perfil autenticado combinando `localStorage.candy_erp_sesion` con la consulta
   * autoritativa en `tbl_perfiles_usuarios` y, si corresponde al rol `admin`, carga la bitácora.
   *
   * @returns {Promise<void>}
   */
  async function inicializar() {
    let perfil = null;

    try {
      const raw = localStorage.getItem('candy_erp_sesion');
      if (raw) perfil = JSON.parse(raw);
    } catch (_) {}

    try {
      const { data: authData } = await supabase.auth.getUser();
      if (authData?.user) {
        const { data: dbPerfil } = await supabase
          .from('tbl_perfiles_usuarios')
          .select('*')
          .eq('id_usuario', authData.user.id)
          .single();
        if (dbPerfil) {
          perfil = {
            id_usuario: authData.user.id,
            nombre: dbPerfil.nombre_completo || authData.user.email,
            correo: authData.user.email,
            rol: dbPerfil.rol
          };
        }
      }
    } catch (_) {}

    setUsuarioActual(perfil);
    setAlertasRevisadas(
      obtenerAlertasRevisadas(perfil?.correo || perfil?.id_usuario || perfil?.nombre || '')
    );
    setVerificandoAcceso(false);

    if (perfil?.rol === 'admin') {
      cargarBitacora(false);
    } else {
      setCargando(false);
    }
  }

  /**
   * Obtiene los últimos 500 registros de `tbl_bitacora_auditoria` ordenados del más reciente
   * al más antiguo.
   *
   * @param {boolean} [notificar=false] Si es `true`, emite confirmación toast al concluir.
   * @returns {Promise<void>}
   */
  async function cargarBitacora(notificar = false) {
    setCargando(true);
    const { data, error } = await supabase
      .from('tbl_bitacora_auditoria')
      .select('*')
      .order('fecha_registro', { ascending: false })
      .limit(500);

    if (error) {
      notificarError('Error al actualizar bitácora', error.message);
    } else if (data) {
      setRegistros(data);
      if (notificar) {
        notificarExito(
          'Bitácora actualizada',
          `${data.length} ${data.length === 1 ? 'registro cargado' : 'registros cargados'}.`
        );
      }
    }
    setCargando(false);
  }

  /* ─────────── EVALUACIÓN DE SEGURIDAD, KPIs, OPCIONES Y FILTRADO ─────────── */

  const hoyMX = fechaMX(new Date().toISOString());

  const mapaSeguridad = useMemo(() => evaluarSeguridadRegistros(registros), [registros]);

  const kpis = useMemo(() => {
    const deHoy = registros.filter(r => fechaMX(r.fecha_registro) === hoyMX);
    const iniciosHoy = deHoy.filter(r => r.tipo_accion === 'INICIO_SESION').length;
    const fallidos = registros.filter(r => r.tipo_accion === 'INTENTO_FALLIDO').length;

    let criticas = 0;
    let pendientes = 0;
    let atencion = 0;
    let fueraCorte = 0;
    let fueraCortePendientes = 0;
    for (const r of registros) {
      const ev = mapaSeguridad.get(r.id_auditoria);
      if (!ev) continue;
      const esRevisada = alertasRevisadas.has(String(r.id_auditoria));
      if (ev.nivel === 'critica') {
        criticas += 1;
        if (!esRevisada) {
          pendientes += 1;
          if (ev.fueraDeCorte) fueraCortePendientes += 1;
        }
      } else if (ev.nivel === 'atencion') {
        atencion += 1;
      }
      if (ev.fueraDeCorte && ev.nivel !== 'informativa') fueraCorte += 1;
    }

    return {
      total: registros.length,
      iniciosHoy,
      fallidos,
      criticas,
      pendientes,
      atencion,
      totalAlertas: criticas + atencion,
      fueraCorte,
      fueraCortePendientes
    };
  }, [registros, hoyMX, mapaSeguridad, alertasRevisadas]);

  const modulosDisponibles = useMemo(() => {
    const base = [
      'Accesos y Seguridad',
      'Catálogo y Precios',
      'Cartera de Clientes',
      'Almacén 2 Norte',
      'Surtido y Corte 4:30',
      'Recepción y Entrega QR',
      'CRM y Garantías 24h',
      'Usuarios y Roles'
    ];
    const enDB = registros.map(r => r.modulo).filter(Boolean);
    return Array.from(new Set([...base, ...enDB]));
  }, [registros]);

  const usuariosDisponibles = useMemo(() => {
    return Array.from(new Set(registros.map(r => r.usuario_nombre).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b, 'es')
    );
  }, [registros]);

  const accionesDisponibles = useMemo(() => {
    const presentes = Array.from(new Set(registros.map(r => r.tipo_accion).filter(Boolean)));
    return Array.from(new Set([...Object.keys(ETIQUETAS_EVENTO_AUDITORIA), ...presentes]));
  }, [registros]);

  const filtrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return registros.filter(r => {
      const ev = mapaSeguridad.get(r.id_auditoria) || {
        nivel: 'informativa',
        fueraDeCorte: false,
        motivosAlerta: [],
        etiqueta: obtenerEtiquetaEvento(r.tipo_accion),
        esAcceso: false
      };

      if (vistaRapida === 'accesos' && !ev.esAcceso) return false;
      if (vistaRapida === 'operacion' && ev.esAcceso) return false;
      if (vistaRapida === 'alertas' && ev.nivel === 'informativa') return false;

      if (filtroModulo !== 'todos' && r.modulo !== filtroModulo) return false;
      if (filtroNivel === 'pendiente') {
        if (ev.nivel !== 'critica' || alertasRevisadas.has(String(r.id_auditoria))) return false;
      } else if (filtroNivel !== 'todos' && ev.nivel !== filtroNivel) {
        return false;
      }
      if (filtroAccion !== 'todos' && r.tipo_accion !== filtroAccion) return false;
      if (filtroUsuario !== 'todos' && r.usuario_nombre !== filtroUsuario) return false;

      const fReg = fechaMX(r.fecha_registro);
      if (fechaDesde && fReg < fechaDesde) return false;
      if (fechaHasta && fReg > fechaHasta) return false;

      if (q) {
        const heno = `${r.modulo || ''} ${r.tipo_accion || ''} ${ev.etiqueta.texto} ${r.nombre_referencia || ''} ${
          r.descripcion_cambio || ''
        } ${r.usuario_nombre || ''} ${r.usuario_correo || ''} ${r.id_referencia || ''}`.toLowerCase();
        if (!heno.includes(q)) return false;
      }

      return true;
    });
  }, [
    registros,
    mapaSeguridad,
    alertasRevisadas,
    vistaRapida,
    filtroModulo,
    filtroNivel,
    filtroAccion,
    filtroUsuario,
    fechaDesde,
    fechaHasta,
    busqueda
  ]);

  const idsPendientesFiltrados = useMemo(() => {
    const ids = [];
    for (const r of filtrados) {
      const ev = mapaSeguridad.get(r.id_auditoria);
      const idStr = String(r.id_auditoria);
      if (ev?.nivel === 'critica' && !alertasRevisadas.has(idStr)) {
        ids.push(idStr);
      }
    }
    return ids;
  }, [filtrados, mapaSeguridad, alertasRevisadas]);

  const idsPendientesTotales = useMemo(() => {
    const ids = [];
    for (const r of registros) {
      const ev = mapaSeguridad.get(r.id_auditoria);
      const idStr = String(r.id_auditoria);
      if (ev?.nivel === 'critica' && !alertasRevisadas.has(idStr)) {
        ids.push(idStr);
      }
    }
    return ids;
  }, [registros, mapaSeguridad, alertasRevisadas]);

  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / porPagina));
  const pagSegura = Math.min(pagina, totalPaginas);
  const inicio = (pagSegura - 1) * porPagina;
  const visibles = filtrados.slice(inicio, inicio + porPagina);
  const secuenciaPaginas = useMemo(
    () => construirSecuenciaPaginas(pagSegura, totalPaginas),
    [pagSegura, totalPaginas]
  );

  const conteoFiltrosSecundarios = [
    filtroAccion !== 'todos',
    filtroUsuario !== 'todos',
    Boolean(fechaDesde),
    Boolean(fechaHasta)
  ].filter(Boolean).length;

  const hayFiltros =
    vistaRapida !== 'todos' ||
    Boolean(busqueda.trim()) ||
    filtroModulo !== 'todos' ||
    filtroNivel !== 'todos' ||
    conteoFiltrosSecundarios > 0;

  /* ─────────── ACCIONES DE FILTROS, COPIA Y EXPORTACIÓN EXCEL ─────────── */

  /**
   * Restablece todos los filtros activos de la bitácora.
   *
   * @returns {void}
   */
  function limpiarFiltros() {
    setVistaRapida('todos');
    setBusqueda('');
    setFiltroModulo('todos');
    setFiltroNivel('todos');
    setFiltroAccion('todos');
    setFiltroUsuario('todos');
    setFechaDesde('');
    setFechaHasta('');
  }

  /**
   * Registra el acuse de revisión masiva sobre las alertas pendientes actualmente filtradas
   * (o todas las pendientes si el filtro actual no contiene pendientes), manteniendo la bitácora
   * 100% inmutable en Supabase y notificando vía `ErpToastHost`.
   *
   * @returns {void}
   */
  function marcarPendientesComoRevisadas() {
    const objetivos = idsPendientesFiltrados.length > 0 ? idsPendientesFiltrados : idsPendientesTotales;
    if (objetivos.length === 0) return;

    const actualizado = marcarMultiplesAlertasRevisadas(identificadorOperador, objetivos);
    setAlertasRevisadas(actualizado);

    notificarExito(
      'Alertas marcadas como revisadas',
      `${objetivos.length} ${objetivos.length === 1 ? 'alerta marcada' : 'alertas marcadas'} como revisadas. Los registros permanecen intactos en la bitácora.`
    );
  }

  /**
   * Copia una referencia técnica o correo al portapapeles y notifica vía toast.
   *
   * @param {string} valor Texto a copiar.
   * @param {string} etiqueta Nombre amigable del dato.
   * @returns {void}
   */
  function copiarReferencia(valor, etiqueta = 'Referencia') {
    const limpio = String(valor || '').trim();
    if (!limpio || typeof navigator === 'undefined' || !navigator.clipboard) return;
    navigator.clipboard.writeText(limpio).then(
      () => notificarExito(`${etiqueta} copiada`, limpio),
      () => notificarError('No se pudo copiar', 'Tu navegador bloqueó el acceso al portapapeles.')
    );
  }

  /**
   * Genera y descarga un libro de Excel (`Bitacora_SIGE_Candy_YYYY-MM-DD.xlsx`)
   * conteniendo únicamente los registros actualmente filtrados en pantalla.
   *
   * @returns {void}
   */
  function exportarExcel() {
    if (filtrados.length === 0) return;

    const filas = filtrados.map(r => {
      const ev = mapaSeguridad.get(r.id_auditoria);
      const etiquetaNivel =
        ev?.nivel === 'critica' ? 'Crítica' : ev?.nivel === 'atencion' ? 'Atención' : 'Informativa';
      return {
        Fecha: new Date(r.fecha_registro).toLocaleDateString('es-MX'),
        Hora: new Date(r.fecha_registro).toLocaleTimeString('es-MX', { hour12: false }),
        Fuera_De_Corte_17h: ev?.fueraDeCorte ? 'Sí' : 'No',
        Nivel_Seguridad: etiquetaNivel,
        Modulo: r.modulo || '',
        Tipo_Evento: obtenerEtiquetaEvento(r.tipo_accion).texto,
        Usuario: limpiarTextoAuditoria(r.usuario_nombre),
        Correo: r.usuario_correo || '',
        Rol: r.usuario_rol || '',
        Referencia: r.nombre_referencia || '',
        ID_Ref: r.id_referencia || '',
        Detalle: limpiarTextoAuditoria(r.descripcion_cambio),
        Valor_Anterior: r.valor_anterior || '',
        Valor_Nuevo: r.valor_nuevo || '',
        Motivos_Alerta: ev?.motivosAlerta?.join(' · ') || ''
      };
    });

    const hoja = XLSX.utils.json_to_sheet(filas);
    hoja['!cols'] = [
      { wch: 12 }, { wch: 10 }, { wch: 16 }, { wch: 14 }, { wch: 22 }, { wch: 24 },
      { wch: 24 }, { wch: 26 }, { wch: 15 }, { wch: 28 }, { wch: 18 }, { wch: 44 },
      { wch: 22 }, { wch: 24 }, { wch: 42 }
    ];

    const libro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(libro, hoja, 'Bitacora_SIGE_Candy');
    XLSX.writeFile(libro, `Bitacora_SIGE_Candy_${hoyMX}.xlsx`);
    notificarExito(
      'Excel exportado',
      `Se descargaron ${filtrados.length} ${filtrados.length === 1 ? 'registro' : 'registros'} de la bitácora.`
    );
  }

  const etiquetasNivel = {
    pendiente: 'Alertas pendientes',
    critica: 'Crítica',
    atencion: 'Atención',
    informativa: 'Informativa'
  };

  if (verificandoAcceso) {
    return (
      <div className="erp-card" style={{ textAlign: 'center', padding: 48, color: 'var(--erp-text-muted)' }}>
        Verificando permisos de administrador...
      </div>
    );
  }

  if (usuarioActual?.rol !== 'admin') {
    return (
      <div className="erp-card erp-anim-1" style={{ textAlign: 'center', padding: 48, maxWidth: 520, margin: '40px auto' }}>
        <div
          style={{
            width: 52,
            height: 52,
            borderRadius: 14,
            background: '#F4F1F8',
            color: 'var(--erp-uva)',
            display: 'grid',
            placeItems: 'center',
            margin: '0 auto 14px'
          }}
        >
          <ErpIcon name="lock" size={24} />
        </div>
        <h2 style={{ fontSize: 18, fontWeight: 800, marginBottom: 6, color: 'var(--erp-text)' }}>
          Acceso exclusivo para Dirección
        </h2>
        <p style={{ fontSize: 13.5, color: 'var(--erp-text-2)', marginBottom: 18 }}>
          La bitácora de accesos y auditoría de SIGE Candy solo está disponible para el perfil de Administrador.
        </p>
        <Link href="/dashboard" className="erp-btn erp-btn--primario erp-btn--pill">
          Volver al Panel Principal
        </Link>
      </div>
    );
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* ENCABEZADO EJECUTIVO CORPORATIVO */}
      <div className="erp-page-header erp-anim-1" style={{ alignItems: 'flex-end', gap: 12 }}>
        <div>
          <h1 className="erp-page-title">Bitácora y Accesos</h1>
          <p className="erp-page-subtitle">
            Historial inmutable de movimientos operativos, accesos al sistema y alertas de seguridad (corte 17:00 hrs).
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            disabled={cargando}
            onClick={() => cargarBitacora(true)}
            className="erp-btn erp-btn--secundario erp-btn--pill"
          >
            <ErpIcon name="refresh" size={14} className={cargando ? 'erp-spin' : ''} />
            <span>Actualizar</span>
          </button>

          <button
            type="button"
            disabled={filtrados.length === 0}
            onClick={exportarExcel}
            className="erp-btn erp-btn--primario erp-btn--pill"
          >
            <ErpIcon name="download" size={14} />
            <span>Exportar Excel ({filtrados.length})</span>
          </button>
        </div>
      </div>

      {/* 4 TARJETAS KPI CLICABLES (--erp-*, ceros siempre neutros) */}
      <div className="erp-user-kpi-grid erp-anim-2">
        <button
          type="button"
          onClick={limpiarFiltros}
          className={`erp-client-kpi ${!hayFiltros ? 'activo' : ''}`}
          title="Ver todos los eventos registrados"
        >
          <span className="erp-user-kpi__label">Eventos registrados</span>
          <div className={`erp-client-kpi__value ${kpis.total === 0 ? 'erp-client-kpi__value--neutro' : ''}`}>
            {kpis.total}
          </div>
          <span className="erp-client-kpi__sub">Últimos 500 movimientos</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setFiltroNivel('todos');
            setFiltroAccion('todos');
            setVistaRapida(prev => (prev === 'accesos' ? 'todos' : 'accesos'));
          }}
          className={`erp-client-kpi ${vistaRapida === 'accesos' ? 'activo' : ''}`}
          title="Filtrar accesos y sesiones"
        >
          <span className="erp-user-kpi__label">Accesos hoy</span>
          <div className={`erp-client-kpi__value ${kpis.iniciosHoy > 0 ? 'erp-client-kpi__value--exito' : 'erp-client-kpi__value--neutro'}`}>
            {kpis.iniciosHoy}
          </div>
          <span className="erp-client-kpi__sub">
            {kpis.iniciosHoy === 1 ? 'Inicio de sesión exitoso hoy' : 'Inicios de sesión exitosos hoy'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setVistaRapida('todos');
            setFiltroAccion('todos');
            setFiltroNivel(prev => (prev === 'pendiente' ? 'todos' : 'pendiente'));
          }}
          className={`erp-client-kpi ${filtroNivel === 'pendiente' ? 'activo' : ''}`}
          title="Filtrar alertas críticas pendientes por revisar"
        >
          <span className="erp-user-kpi__label">Alertas pendientes</span>
          <div className={`erp-client-kpi__value ${kpis.pendientes > 0 ? 'erp-client-kpi__value--marca' : 'erp-client-kpi__value--neutro'}`}>
            {kpis.pendientes}
          </div>
          <span className="erp-client-kpi__sub">
            {kpis.pendientes === 0
              ? 'Todo al día'
              : kpis.fueraCortePendientes > 0
              ? `${kpis.fueraCortePendientes} fuera de horario (> 17:00 hrs)`
              : 'Requieren revisión de Dirección'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setVistaRapida('todos');
            setFiltroNivel('todos');
            setFiltroAccion(prev => (prev === 'INTENTO_FALLIDO' ? 'todos' : 'INTENTO_FALLIDO'));
          }}
          className={`erp-client-kpi ${filtroAccion === 'INTENTO_FALLIDO' ? 'activo' : ''}`}
          title="Filtrar intentos fallidos de acceso"
        >
          <span className="erp-user-kpi__label">Intentos fallidos</span>
          <div
            className={`erp-client-kpi__value ${kpis.fallidos === 0 ? 'erp-client-kpi__value--neutro' : ''}`}
            style={kpis.fallidos > 0 ? { color: 'var(--erp-danger-text)' } : undefined}
          >
            {kpis.fallidos}
          </div>
          <span className="erp-client-kpi__sub">
            {kpis.fallidos > 0 ? 'Accesos rechazados detectados' : 'Sin accesos rechazados'}
          </span>
        </button>
      </div>

      {/* PÍLDORA EJECUTIVA DE ALERTAS PENDIENTES (colapsa suavemente al llegar a 0) */}
      {usuarioActual?.rol === 'admin' && (
        <div
          className={`erp-audit-pill-wrap ${kpis.pendientes === 0 ? 'erp-audit-pill-wrap--hidden' : 'erp-anim-2'}`}
          aria-hidden={kpis.pendientes === 0}
        >
          <div className="erp-audit-pill-inner">
            <div className="erp-audit-alert-pill" role="status">
              <div className="erp-audit-alert-pill__left">
                <span className="erp-audit-alert-pill__dot" aria-hidden="true" />
                <span>
                  <strong style={{ color: '#FFFFFF' }}>
                    {kpis.pendientes > 0
                      ? `${kpis.pendientes} ${kpis.pendientes === 1 ? 'alerta pendiente por revisar' : 'alertas pendientes por revisar'}`
                      : 'Todas las alertas revisadas'}
                  </strong>
                  {kpis.pendientes > 0 && kpis.fueraCortePendientes > 0 && (
                    <span style={{ color: 'rgba(255, 255, 255, 0.78)' }}>
                      {' '}· {kpis.fueraCortePendientes} fuera de horario (&gt; 17:00)
                    </span>
                  )}
                </span>
              </div>

              <div className="erp-audit-alert-pill__actions">
                {(filtroNivel === 'pendiente' || kpis.pendientes > 1) && (
                  <button
                    type="button"
                    onClick={marcarPendientesComoRevisadas}
                    className="erp-btn erp-btn--sm erp-btn--pill erp-audit-pill-ghost"
                  >
                    <ErpIcon name="check" size={13} />
                    <span>Marcar como revisadas</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setVistaRapida('todos');
                    setFiltroAccion('todos');
                    setFiltroNivel('pendiente');
                  }}
                  className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                >
                  <span>Revisar alertas</span>
                  <span className="erp-btn-audit-detail__chev" aria-hidden="true">
                    <ErpIcon name="chevron-right" size={13} />
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* BARRA MODERNA DE FILTROS (.erp-workbar con acordeón GPU Más filtros) */}
      <div className="erp-workbar erp-anim-3" style={{ marginBottom: 0 }}>
        <div className="erp-workbar__top">
          <div className="erp-segmented" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className={vistaRapida === 'todos' ? 'activo' : ''}
              onClick={() => setVistaRapida('todos')}
            >
              <span>Todos los eventos</span>
            </button>
            <button
              type="button"
              className={vistaRapida === 'accesos' ? 'activo' : ''}
              onClick={() => setVistaRapida('accesos')}
            >
              <span>Accesos y sesiones</span>
            </button>
            <button
              type="button"
              className={vistaRapida === 'operacion' ? 'activo' : ''}
              onClick={() => setVistaRapida('operacion')}
            >
              <span>Cambios operativos</span>
            </button>
            <button
              type="button"
              className={vistaRapida === 'alertas' ? 'activo' : ''}
              onClick={() => setVistaRapida('alertas')}
            >
              <span>Alertas de seguridad ({kpis.totalAlertas})</span>
            </button>
          </div>

          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--erp-text-muted)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            {filtrados.length} {filtrados.length === 1 ? 'evento' : 'eventos'}
          </span>
        </div>

        <div className="erp-workbar__filters">
          <div className="erp-workbar__search">
            <input
              type="text"
              className="erp-input"
              style={{ paddingRight: busqueda ? 34 : 14 }}
              placeholder="Buscar por usuario, correo, producto o detalle..."
              value={busqueda}
              onChange={e => setBusqueda(e.target.value)}
              aria-label="Buscar en la bitácora por usuario, correo, producto o detalle"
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

          <div className="erp-workbar__select" style={{ width: 210 }}>
            <ErpSelect
              compact
              value={filtroModulo}
              onChange={setFiltroModulo}
              options={[
                { value: 'todos', label: 'Todos los módulos' },
                ...modulosDisponibles.map(m => ({ value: m, label: m }))
              ]}
            />
          </div>

          <div className="erp-workbar__select" style={{ width: 205 }}>
            <ErpSelect
              compact
              value={filtroNivel}
              onChange={setFiltroNivel}
              searchable={false}
              options={[
                { value: 'todos', label: 'Todos los niveles' },
                { value: 'pendiente', label: 'Alertas pendientes', badge: kpis.pendientes },
                { value: 'critica', label: 'Crítica (historial)', badge: kpis.criticas },
                { value: 'atencion', label: 'Atención', badge: kpis.atencion },
                { value: 'informativa', label: 'Informativa' }
              ]}
            />
          </div>

          <button
            type="button"
            onClick={() => setMasFiltrosAbierto(prev => !prev)}
            className={`erp-btn erp-btn--sm erp-btn--pill ${masFiltrosAbierto || conteoFiltrosSecundarios > 0 ? 'erp-btn--uva' : 'erp-btn--secundario'}`}
            style={{ height: 38, padding: '0 14px' }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="4" y1="6" x2="20" y2="6" />
              <line x1="7" y1="12" x2="17" y2="12" />
              <line x1="10" y1="18" x2="14" y2="18" />
            </svg>
            <span>
              Más filtros{conteoFiltrosSecundarios > 0 ? ` (${conteoFiltrosSecundarios})` : ''}
            </span>
          </button>
        </div>

        {/* Acordeón GPU con los 4 filtros secundarios perfectamente alineados en una sola fila */}
        <div className={`erp-workbar__more-wrap ${masFiltrosAbierto ? 'abierto' : ''}`}>
          <div className="erp-workbar__more-inner">
            <div className="erp-workbar__more-grid">
              <div>
                <label className="erp-label">Tipo de evento</label>
                <ErpSelect
                  compact
                  value={filtroAccion}
                  onChange={setFiltroAccion}
                  searchPlaceholder="Buscar evento..."
                  options={[
                    { value: 'todos', label: 'Todos los eventos' },
                    ...accionesDisponibles.map(a => ({
                      value: a,
                      label: obtenerEtiquetaEvento(a).texto
                    }))
                  ]}
                />
              </div>

              <div>
                <label className="erp-label">Colaborador</label>
                <ErpSelect
                  compact
                  value={filtroUsuario}
                  onChange={setFiltroUsuario}
                  searchPlaceholder="Buscar colaborador..."
                  options={[
                    { value: 'todos', label: 'Todos los colaboradores' },
                    ...usuariosDisponibles.map(u => ({ value: u, label: limpiarTextoAuditoria(u) }))
                  ]}
                />
              </div>

              <div>
                <label className="erp-label">Desde</label>
                <ErpDatePicker compact value={fechaDesde} onChange={setFechaDesde} />
              </div>

              <div>
                <label className="erp-label">Hasta</label>
                <ErpDatePicker compact value={fechaHasta} min={fechaDesde} onChange={setFechaHasta} />
              </div>
            </div>
          </div>
        </div>

        {hayFiltros && (
          <div className="erp-workbar__active-strip">
            <div className="erp-filter-chips">
              {vistaRapida !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setVistaRapida('todos')}>
                  <span>
                    Vista:{' '}
                    {vistaRapida === 'accesos'
                      ? 'Accesos y sesiones'
                      : vistaRapida === 'operacion'
                      ? 'Cambios operativos'
                      : 'Alertas de seguridad'}
                  </span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {busqueda.trim() && (
                <button type="button" className="erp-filter-chip" onClick={() => setBusqueda('')}>
                  <span>Búsqueda: &ldquo;{busqueda.trim()}&rdquo;</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroModulo !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroModulo('todos')}>
                  <span>Módulo: {filtroModulo}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroNivel !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroNivel('todos')}>
                  <span>Nivel: {etiquetasNivel[filtroNivel]}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroAccion !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroAccion('todos')}>
                  <span>Evento: {obtenerEtiquetaEvento(filtroAccion).texto}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {filtroUsuario !== 'todos' && (
                <button type="button" className="erp-filter-chip" onClick={() => setFiltroUsuario('todos')}>
                  <span>Colaborador: {limpiarTextoAuditoria(filtroUsuario)}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {fechaDesde && (
                <button type="button" className="erp-filter-chip" onClick={() => setFechaDesde('')}>
                  <span>Desde: {fechaDesde}</span>
                  <span aria-hidden="true">×</span>
                </button>
              )}
              {fechaHasta && (
                <button type="button" className="erp-filter-chip" onClick={() => setFechaHasta('')}>
                  <span>Hasta: {fechaHasta}</span>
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

      {/* TABLA SIMPLIFICADA DE BITÁCORA (5 COLUMNAS + DETALLE) */}
      <div
        key={`auditoria-${vistaRapida}-${filtroModulo}-${filtroNivel}-${pagSegura}`}
        className="erp-view-switch"
      >
        <div className="erp-tabla-wrap">
          <table className="erp-tabla">
            <thead>
              <tr>
                <th>Fecha y hora</th>
                <th>Colaborador</th>
                <th>Evento</th>
                <th>Elemento</th>
                <th>Cambio</th>
                <th style={{ textAlign: 'right' }}>Detalle</th>
              </tr>
            </thead>
            <tbody>
              {cargando ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 44, color: 'var(--erp-text-muted)' }}>
                    Cargando registros de auditoría...
                  </td>
                </tr>
              ) : visibles.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 44, color: 'var(--erp-text-muted)' }}>
                    <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontWeight: 600, color: 'var(--erp-text)' }}>
                        No se encontraron registros con los filtros seleccionados.
                      </span>
                      {hayFiltros && (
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
                visibles.map(reg => {
                  const ev = mapaSeguridad.get(reg.id_auditoria) || {
                    nivel: 'informativa',
                    fueraDeCorte: false,
                    motivosAlerta: [],
                    etiqueta: obtenerEtiquetaEvento(reg.tipo_accion)
                  };
                  const fechaTxt = new Date(reg.fecha_registro).toLocaleDateString('es-MX');
                  const horaTxt = new Date(reg.fecha_registro).toLocaleTimeString('es-MX', {
                    hour: '2-digit',
                    minute: '2-digit'
                  });
                  const colaboradorLimpio = limpiarTextoAuditoria(reg.usuario_nombre || 'Sistema');
                  const elementoLimpio = limpiarTextoAuditoria(reg.nombre_referencia || '—');
                  const detalleLimpio = limpiarTextoAuditoria(reg.descripcion_cambio);
                  const tieneDiff = Boolean(reg.valor_anterior || reg.valor_nuevo);
                  const esRevisada = alertasRevisadas.has(String(reg.id_auditoria));
                  const esCriticaPendiente = ev.nivel === 'critica' && !esRevisada;
                  const tonoPunto = obtenerColorEventoAuditoria(reg, ev);

                  return (
                    <tr
                      key={reg.id_auditoria}
                      className={esCriticaPendiente ? 'erp-audit-row--critica' : undefined}
                    >
                      {/* 1. Fecha y hora */}
                      <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                        <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-text)' }}>{fechaTxt}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>{horaTxt}</div>
                        {ev.fueraDeCorte && (
                          <span className="erp-audit-corte-tag" title="Registrado fuera de la hora de corte (17:00 hrs)">
                            &gt; 17:00
                          </span>
                        )}
                      </td>

                      {/* 2. Colaborador + módulo */}
                      <td>
                        <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--erp-text)' }}>
                          {colaboradorLimpio}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-muted)', marginTop: 2 }}>
                          {reg.modulo || 'General'}
                        </div>
                      </td>

                      {/* 3. Evento: punto indicador corporativo (8px) + texto nítido, sin píldoras pastel */}
                      <td>
                        <span
                          className="erp-audit-event"
                          title={
                            esCriticaPendiente
                              ? 'Alerta crítica pendiente de revisión'
                              : ev.nivel === 'critica'
                              ? 'Alerta crítica revisada'
                              : ev.etiqueta.texto
                          }
                        >
                          <span
                            className={`erp-audit-dot erp-audit-dot--${tonoPunto} ${esCriticaPendiente ? 'erp-audit-dot--pulse' : ''}`}
                            aria-hidden="true"
                          />
                          <span>{ev.etiqueta.texto}</span>
                        </span>
                      </td>

                      {/* 4. Elemento */}
                      <td>
                        <div
                          style={{
                            fontWeight: 600,
                            fontSize: 13,
                            color: 'var(--erp-text)',
                            maxWidth: 210,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis'
                          }}
                          title={elementoLimpio}
                        >
                          {elementoLimpio}
                        </div>
                      </td>

                      {/* 5. Cambio apilado en 2 líneas verticales */}
                      <td>
                        {tieneDiff ? (
                          <div className="erp-audit-diff-stack" title={`${reg.valor_anterior || ''} → ${reg.valor_nuevo || ''}`}>
                            {reg.valor_anterior && (
                              <span className="erp-audit-diff-stack__old">{reg.valor_anterior}</span>
                            )}
                            {reg.valor_nuevo && (
                              <span className="erp-audit-diff-stack__new">
                                {reg.valor_anterior && (
                                  <span className="erp-audit-diff-stack__arrow" aria-hidden="true">→</span>
                                )}
                                <span>{reg.valor_nuevo}</span>
                              </span>
                            )}
                          </div>
                        ) : (
                          <div
                            style={{
                              fontSize: 12,
                              color: 'var(--erp-text-2)',
                              maxWidth: 240,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis'
                            }}
                            title={detalleLimpio}
                          >
                            {detalleLimpio || '—'}
                          </div>
                        )}
                      </td>

                      {/* 6. Acción Detalle */}
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          onClick={() => abrirDetalle(reg)}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-audit-detail"
                        >
                          <span>Ver detalle</span>
                          <span className="erp-btn-audit-detail__chev" aria-hidden="true">
                            <ErpIcon name="chevron-right" size={13} />
                          </span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* PAGINACIÓN MODERNA ESTILO PÍLDORA CON ELIPSIS REALES */}
        {filtrados.length > porPagina && (
          <div className="erp-pagination">
            <span style={{ fontSize: 12.5, color: 'var(--erp-text-2)', fontVariantNumeric: 'tabular-nums' }}>
              Mostrando <strong style={{ color: 'var(--erp-text)' }}>{inicio + 1}–{Math.min(inicio + porPagina, filtrados.length)}</strong> de{' '}
              <strong style={{ color: 'var(--erp-text)' }}>{filtrados.length}</strong> registros
            </span>

            <div className="erp-pagination__btns">
              <button
                type="button"
                disabled={pagSegura === 1}
                onClick={() => setPagina(pagSegura - 1)}
                className="erp-page-btn"
              >
                <ErpIcon name="chevron-left" size={13} />
                <span>Anterior</span>
              </button>

              {secuenciaPaginas.map(item =>
                typeof item === 'string' ? (
                  <span key={item} className="erp-page-ellipsis" aria-hidden="true">
                    …
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setPagina(item)}
                    className={`erp-page-btn ${item === pagSegura ? 'activo' : ''}`}
                    aria-current={item === pagSegura ? 'page' : undefined}
                  >
                    {item}
                  </button>
                )
              )}

              <button
                type="button"
                disabled={pagSegura === totalPaginas}
                onClick={() => setPagina(pagSegura + 1)}
                className="erp-page-btn"
              >
                <span>Siguiente</span>
                <ErpIcon name="chevron-right" size={13} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ══════════ DRAWER LATERAL: DETALLE DEL MOVIMIENTO (PORTAL) ══════════ */}
      {registroDetalle && typeof document !== 'undefined' && createPortal((() => {
        const ev = mapaSeguridad.get(registroDetalle.id_auditoria) || {
          nivel: 'informativa',
          fueraDeCorte: false,
          motivosAlerta: [],
          etiqueta: obtenerEtiquetaEvento(registroDetalle.tipo_accion)
        };
        const esCritica = ev.nivel === 'critica';
        const esRevisada = alertasRevisadas.has(String(registroDetalle.id_auditoria));
        const colaboradorLimpio = limpiarTextoAuditoria(registroDetalle.usuario_nombre || 'Sistema');
        const elementoLimpio = limpiarTextoAuditoria(registroDetalle.nombre_referencia || 'Sin elemento especificado');
        const detalleLimpio = limpiarTextoAuditoria(registroDetalle.descripcion_cambio);
        const fechaCompleta = new Date(registroDetalle.fecha_registro).toLocaleString('es-MX', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        });

        return (
          <div
            className={`erp-drawer-backdrop ${cerrandoDetalle ? 'cerrando' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="erp-drawer-auditoria-titulo"
            onClick={cerrarDetalle}
          >
            <aside
              onClick={e => e.stopPropagation()}
              className={`erp-drawer erp-drawer--md ${esCritica ? 'erp-drawer--danger' : ''} ${cerrandoDetalle ? 'cerrando' : ''}`}
            >
              <header className="erp-drawer__head">
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <span className="erp-badge erp-badge--uva">{registroDetalle.modulo || 'General'}</span>
                    <span className={`erp-audit-nivel erp-audit-nivel--${ev.nivel}`}>
                      {etiquetasNivel[ev.nivel]}
                    </span>
                    {esCritica && esRevisada && (
                      <span className="erp-badge erp-badge--verde" style={{ fontSize: 10.5, padding: '2px 8px' }}>
                        <ErpIcon name="check" size={11} />
                        <span>Revisada</span>
                      </span>
                    )}
                    {ev.fueraDeCorte && (
                      <span className="erp-audit-corte-pill" style={{ marginTop: 0 }}>
                        &gt; 17:00 hrs
                      </span>
                    )}
                  </div>
                  <h2
                    id="erp-drawer-auditoria-titulo"
                    style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--erp-text)', margin: '6px 0 2px', lineHeight: 1.25 }}
                  >
                    {ev.etiqueta.texto}
                  </h2>
                  <p style={{ margin: 0, fontSize: 12, color: 'var(--erp-text-muted)' }}>
                    {elementoLimpio}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={cerrarDetalle}
                  className="erp-modal__close"
                  aria-label="Cerrar detalle del movimiento"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </header>

              <div className="erp-drawer__body">
                {/* SECCIÓN 01 — EVALUACIÓN DE SEGURIDAD Y HORARIO */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">01</span>
                    <h3 className="erp-form-section__title">Evaluación de seguridad y horario</h3>
                    <span className="erp-form-section__rule" aria-hidden="true" />
                  </div>

                  {ev.motivosAlerta.length > 0 || ev.fueraDeCorte ? (
                    <div className="erp-user-callout erp-user-callout--warm" style={{ alignItems: 'flex-start' }}>
                      <span className="erp-user-callout__ico erp-user-callout__ico--warm" aria-hidden="true">
                        <ErpIcon name="alert" size={15} />
                      </span>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <strong>
                          {esCritica
                            ? 'Alerta crítica detectada'
                            : ev.nivel === 'atencion'
                            ? 'Movimiento marcado para atención'
                            : 'Registrado fuera del horario operativo'}
                        </strong>
                        {ev.motivosAlerta.length > 0 ? (
                          <ul style={{ margin: '2px 0 0', paddingLeft: 16, fontSize: 12.5, lineHeight: 1.5 }}>
                            {ev.motivosAlerta.map(motivo => (
                              <li key={motivo}>{motivo}</li>
                            ))}
                          </ul>
                        ) : (
                          <span>Movimiento realizado fuera de la jornada operativa normal (corte 17:00 hrs).</span>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="erp-badge erp-badge--verde">
                        <ErpIcon name="check" size={12} />
                        <span>Movimiento dentro de horario operativo</span>
                      </span>
                    </div>
                  )}
                </section>

                {/* SECCIÓN 02 — RESPONSABLE Y TRAZABILIDAD */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">02</span>
                    <h3 className="erp-form-section__title">Responsable y trazabilidad</h3>
                    <span className="erp-form-section__rule" aria-hidden="true" />
                  </div>

                  <div className="erp-user-summary-card">
                    <div className="erp-user-avatar">
                      {obtenerIniciales(colaboradorLimpio)}
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--erp-text)' }}>
                        {colaboradorLimpio}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--erp-text-muted)', marginTop: 1 }}>
                        {registroDetalle.usuario_correo || registroDetalle.usuario_rol || 'Sin correo registrado'}
                      </div>
                    </div>
                  </div>

                  <div className="erp-form-row-2">
                    <div className="erp-mini-stat">
                      <span className="erp-mini-stat__label">Fecha y hora exacta</span>
                      <div className="erp-mini-stat__val" style={{ fontSize: 13, fontWeight: 700 }}>
                        {fechaCompleta}
                      </div>
                    </div>

                    <div className="erp-mini-stat">
                      <span className="erp-mini-stat__label">Módulo origen</span>
                      <div className="erp-mini-stat__val" style={{ fontSize: 13, fontWeight: 700, color: 'var(--erp-uva)' }}>
                        {registroDetalle.modulo || 'General'}
                      </div>
                    </div>
                  </div>

                  {registroDetalle.id_referencia && (
                    <div style={{ position: 'relative' }}>
                      <label className="erp-label">Referencia / ID técnico</label>
                      <input
                        readOnly
                        className="erp-input"
                        style={{ paddingRight: 38, color: 'var(--erp-text-2)', fontVariantNumeric: 'tabular-nums' }}
                        value={registroDetalle.id_referencia}
                      />
                      <button
                        type="button"
                        onClick={() => copiarReferencia(registroDetalle.id_referencia, 'Referencia')}
                        className="erp-copy-mini"
                        style={{ top: 'calc(50% + 11px)' }}
                        title="Copiar referencia"
                        aria-label="Copiar referencia técnica"
                      >
                        <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                        </svg>
                      </button>
                    </div>
                  )}
                </section>

                {/* SECCIÓN 03 — DETALLE DE LA OPERACIÓN */}
                <section className="erp-form-section">
                  <div className="erp-form-section__head">
                    <span className="erp-form-section__num">03</span>
                    <h3 className="erp-form-section__title">Detalle de la operación</h3>
                    <span className="erp-form-section__rule" aria-hidden="true" />
                  </div>

                  <div
                    style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      background: 'var(--erp-surface-subtle)',
                      border: '1px solid var(--erp-border)',
                      fontSize: 13,
                      color: 'var(--erp-text)',
                      lineHeight: 1.55
                    }}
                  >
                    {detalleLimpio || 'Sin descripción adicional registrada.'}
                  </div>

                  {(registroDetalle.valor_anterior || registroDetalle.valor_nuevo) && (
                    <div className="erp-audit-diff-drawer">
                      <div className="erp-audit-diff-box">
                        <span className="erp-audit-diff-box__label">Valor anterior</span>
                        <span className="erp-audit-diff-box__val">
                          {registroDetalle.valor_anterior || '—'}
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--erp-magenta)' }} aria-hidden="true">
                        <ErpIcon name="arrow-right" size={16} />
                      </div>

                      <div className="erp-audit-diff-box erp-audit-diff-box--new">
                        <span className="erp-audit-diff-box__label">Valor nuevo</span>
                        <span className="erp-audit-diff-box__val">
                          {registroDetalle.valor_nuevo || '—'}
                        </span>
                      </div>
                    </div>
                  )}
                </section>
              </div>

              <footer className="erp-drawer__foot erp-drawer__foot--split">
                <div>
                  {registroDetalle.usuario_nombre && (
                    <button
                      type="button"
                      onClick={() => {
                        setFiltroUsuario(registroDetalle.usuario_nombre);
                        setMasFiltrosAbierto(true);
                        cerrarDetalle();
                      }}
                      className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill erp-btn-audit-detail"
                    >
                      <ErpIcon name="users" size={13} />
                      <span>Filtrar por este colaborador</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={cerrarDetalle}
                  className="erp-btn erp-btn--secundario erp-btn--pill"
                >
                  Cerrar
                </button>
              </footer>
            </aside>
          </div>
        );
      })(), document.body)}
    </div>
  );
}
