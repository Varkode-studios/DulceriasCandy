'use client';

/**
 * @module src/components/ecommerce/TiendaToastHost.jsx
 * @description Host global de notificaciones emergentes (toasts) para la Tienda en Línea
 * de Dulcerías Candy.
 *
 * Arquitectura y flujo de datos:
 * - Se monta una sola vez dentro de `TiendaCandy.jsx` y escucha `EVENTO_AVISO_TIENDA` emitido por
 *   `notificarTienda(...)` desde `src/lib/ecommerce/notificacionesTienda.js`.
 * - Al montarse, inspecciona `sessionStorage` (`LLAVE_AVISO_PENDIENTE`) para mostrar avisos
 *   persistidos durante redirecciones inmediatas entre rutas (vigencia máxima de 6 segundos).
 * - Mantiene el diseño minimalista en píldora abajo al centro (sin barra de progreso temporal),
 *   con soporte opcional de miniatura circular de producto (con fallback a ícono SVG), botón
 *   interno de acción (`accion: { texto, href, onClick }`), pausa de temporizador al pasar el
 *   cursor (`onMouseEnter`/`onMouseLeave`) y cola FIFO secuencial (`esperarCierreActual`).
 * - Regla anti-colisión: cualquier aviso de reabastecimiento o con `esperarCierreActual` espera
 *   automáticamente a que cierre el toast de bienvenida (`icono === 'cuenta'` o
 *   `prioridad === 'bienvenida'`) más un respiro de `900ms` antes de aparecer.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EVENTO_AVISO_TIENDA,
  EVENTO_LIMPIAR_TOASTS,
  LLAVE_AVISO_PENDIENTE
} from '@/lib/ecommerce/notificacionesTienda';

/** Duración en milisegundos de la animación CSS de salida (`ctExit`) antes de desmontar el aviso. */
const DURACION_SALIDA_MS = 240;

/** Número máximo de avisos simultáneos cuando no solicitan espera secuencial. */
const MAX_AVISOS_ACTIVOS = 2;

/** Respiro en milisegundos tras cerrarse un aviso de bienvenida antes de mostrar avisos en cola. */
const RESPIRO_TRAS_BIENVENIDA_MS = 900;

/** Pausa breve entre avisos normales despachados secuencialmente desde la cola FIFO. */
const RESPIRO_COLA_NORMAL_MS = 180;

/**
 * Renderiza el ícono SVG lineal correspondiente al tipo semántico del aviso.
 *
 * @param {Object} props
 * @param {'favorito'|'favorito-off'|'carrito'|'pinata'|'lock'|'cuenta'|'logout'|'error'|'alerta'|'info'|'check'} props.tipo - Clave del ícono enviada en el payload de `notificarTienda`.
 * @returns {JSX.Element} Elemento `<svg>` decorativo (`aria-hidden="true"`).
 */
function IconoAviso({ tipo }) {
  const base = {
    width: 17,
    height: 17,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '2',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true'
  };

  switch (tipo) {
    case 'favorito':
      return (
        <svg {...base} className="ct-svg ct-svg--fill ct-svg--pop">
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
        </svg>
      );
    case 'favorito-off':
      return (
        <svg {...base} className="ct-svg">
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
        </svg>
      );
    case 'carrito':
      return (
        <svg {...base} className="ct-svg">
          <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
          <line x1="3" y1="6" x2="21" y2="6" />
          <path d="M16 10a4 4 0 0 1-8 0" />
        </svg>
      );
    case 'pinata':
      return (
        <svg {...base} className="ct-svg">
          <polyline points="20 12 20 22 4 22 4 12" />
          <rect x="2" y="7" width="20" height="5" />
          <line x1="12" y1="22" x2="12" y2="7" />
          <path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z" />
          <path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z" />
        </svg>
      );
    case 'lock':
      return (
        <svg {...base} className="ct-svg">
          <rect x="3" y="11" width="18" height="11" rx="2" />
          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
        </svg>
      );
    case 'cuenta':
      return (
        <svg {...base} className="ct-svg">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <polyline points="16 11 18 13 22 9" />
        </svg>
      );
    case 'logout':
      return (
        <svg {...base} className="ct-svg">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <polyline points="16 17 21 12 16 7" />
          <line x1="21" y1="12" x2="9" y2="12" />
        </svg>
      );
    case 'error':
    case 'alerta':
      return (
        <svg {...base} className="ct-svg">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
      );
    case 'info':
      return (
        <svg {...base} className="ct-svg">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="16" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12.01" y2="8" />
        </svg>
      );
    case 'check':
    default:
      return (
        <svg {...base} className="ct-svg">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
  }
}

/**
 * Identifica si un aviso corresponde a la bienvenida de sesión para aplicar la regla
 * anti-colisión (`RESPIRO_TRAS_BIENVENIDA_MS`) antes de mostrar avisos de reabastecimiento.
 *
 * @param {Object} item - Payload normalizado del toast.
 * @returns {boolean} `true` si es un aviso de bienvenida/sesión iniciada.
 */
function esAvisoBienvenida(item) {
  return item?.prioridad === 'bienvenida' || item?.icono === 'cuenta';
}

/**
 * Contenedor flotante de notificaciones píldora de la tienda pública.
 *
 * Gestiona el ciclo de vida completo de cada aviso (cola FIFO secuencial, espera tras bienvenida,
 * pausa de autocierre en hover, acción opcional y animación de salida) manteniendo los
 * temporizadores en `useRef` para evitar fugas de memoria o colisiones visuales.
 *
 * @returns {JSX.Element|null} Pila de notificaciones activas o `null` cuando no hay avisos.
 */
export default function TiendaToastHost() {
  const [avisos, setAvisos] = useState([]);
  const [imgFallidas, setImgFallidas] = useState({});

  // Por qué: las referencias de temporizadores, cola FIFO y control de respiro viven fuera
  // del estado React para coordinar ráfagas y transiciones sin cierres obsoletos.
  const autoTimersRef = useRef(new Map());
  const exitTimersRef = useRef(new Map());
  const timersMetaRef = useRef(new Map());
  const activosRef = useRef([]);
  const colaPendienteRef = useRef([]);
  const timerColaRef = useRef(null);
  const respiroHastaRef = useRef(0);
  const ultimoFueBienvenidaRef = useRef(false);
  const mostrarItemRef = useRef(null);

  /**
   * Programa o reanuda el temporizador de autocierre para un aviso visible.
   *
   * @param {string} id - Identificador único del aviso.
   * @param {number} ms - Milisegundos restantes antes de iniciar su cierre.
   */
  const programarAutocierre = useCallback((id, ms, cerrarFn) => {
    const previo = autoTimersRef.current.get(id);
    if (previo) clearTimeout(previo);

    const restante = Math.max(450, Number(ms || 2800));
    timersMetaRef.current.set(id, {
      iniciadoEn: Date.now(),
      restanteMs: restante,
      pausado: false
    });

    const timer = setTimeout(() => {
      cerrarFn(id);
    }, restante);
    autoTimersRef.current.set(id, timer);
  }, []);

  /**
   * Drena el siguiente elemento de la cola FIFO respetando el tiempo de respiro activo
   * (p. ej. 900ms tras cerrarse el saludo de bienvenida).
   */
  const programarSiguienteDeCola = useCallback((retrasoMinimo = RESPIRO_COLA_NORMAL_MS) => {
    if (colaPendienteRef.current.length === 0) return;
    if (activosRef.current.length > 0) return;
    if (timerColaRef.current) return;

    const ahora = Date.now();
    const faltaRespiro = Math.max(0, respiroHastaRef.current - ahora);
    const espera = Math.max(retrasoMinimo, faltaRespiro);

    timerColaRef.current = setTimeout(() => {
      timerColaRef.current = null;
      if (activosRef.current.length > 0 || colaPendienteRef.current.length === 0) return;
      const siguiente = colaPendienteRef.current.shift();
      if (siguiente && mostrarItemRef.current) {
        mostrarItemRef.current(siguiente);
      }
    }, espera);
  }, []);

  /**
   * Inicia la transición de salida de un aviso y lo elimina del estado al concluir `DURACION_SALIDA_MS`.
   * Al vaciarse los avisos activos, dispara el drenado respetando la regla anti-colisión.
   *
   * @param {string} id - Identificador único del aviso a cerrar.
   */
  const cerrarAviso = useCallback((id) => {
    if (exitTimersRef.current.has(id)) return;

    const entradaActiva = activosRef.current.find(x => x.id === id);
    activosRef.current = activosRef.current.filter(x => x.id !== id);

    const autoTimer = autoTimersRef.current.get(id);
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimersRef.current.delete(id);
    }
    timersMetaRef.current.delete(id);

    setAvisos(prev => prev.map(a => (a.id === id ? { ...a, saliendo: true } : a)));

    const eraBienvenida = Boolean(entradaActiva?.esBienvenida);
    const exitTimer = setTimeout(() => {
      setAvisos(prev => prev.filter(a => a.id !== id));
      exitTimersRef.current.delete(id);

      if (eraBienvenida) {
        ultimoFueBienvenidaRef.current = true;
        respiroHastaRef.current = Math.max(
          respiroHastaRef.current,
          Date.now() + RESPIRO_TRAS_BIENVENIDA_MS
        );
      }

      if (activosRef.current.length === 0 && colaPendienteRef.current.length > 0) {
        programarSiguienteDeCola(
          eraBienvenida ? RESPIRO_TRAS_BIENVENIDA_MS : RESPIRO_COLA_NORMAL_MS
        );
      }
    }, DURACION_SALIDA_MS);

    exitTimersRef.current.set(id, exitTimer);
  }, [programarSiguienteDeCola]);

  /**
   * Monta visualmente un aviso en pantalla y activa su temporizador de autocierre.
   *
   * @param {Object} item - Payload del toast listo para mostrarse.
   */
  const mostrarItem = useCallback((item) => {
    const esBienv = esAvisoBienvenida(item);

    while (activosRef.current.length >= MAX_AVISOS_ACTIVOS) {
      cerrarAviso(activosRef.current[0].id);
    }

    activosRef.current = [
      ...activosRef.current,
      { id: item.id, esBienvenida: esBienv, esStock: item.prioridad === 'stock' }
    ];
    setAvisos(prev => [...prev, { ...item, saliendo: false }]);

    const duracion = Math.max(1800, Number(item.duracion || 2800));
    programarAutocierre(item.id, duracion, cerrarAviso);
  }, [cerrarAviso, programarAutocierre]);

  useEffect(() => {
    mostrarItemRef.current = mostrarItem;
  }, [mostrarItem]);

  /** Pausa el autocierre de un aviso mientras el cursor está encima (`onMouseEnter`). */
  const pausarAviso = useCallback((id) => {
    const meta = timersMetaRef.current.get(id);
    if (!meta || meta.pausado) return;
    const autoTimer = autoTimersRef.current.get(id);
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimersRef.current.delete(id);
    }
    const transcurrido = Date.now() - meta.iniciadoEn;
    timersMetaRef.current.set(id, {
      iniciadoEn: Date.now(),
      restanteMs: Math.max(600, meta.restanteMs - transcurrido),
      pausado: true
    });
  }, []);

  /** Reanuda el autocierre con el tiempo restante al retirar el cursor (`onMouseLeave`). */
  const reanudarAviso = useCallback((id) => {
    const meta = timersMetaRef.current.get(id);
    if (!meta || !meta.pausado) return;
    programarAutocierre(id, meta.restanteMs, cerrarAviso);
  }, [cerrarAviso, programarAutocierre]);

  useEffect(() => {
    /**
     * Recibe un nuevo aviso global o recuperado de `sessionStorage`, decide si se muestra
     * de inmediato o se encola en FIFO para respetar el saludo de bienvenida y la secuencialidad.
     *
     * @param {{ detail: Object }} e - Evento personalizado `candy-tienda-aviso`.
     */
    function manejarEvento(e) {
      const item = e.detail;
      if (!item?.titulo) return;

      const requiereEspera = Boolean(item.esperarCierreActual || item.prioridad === 'stock');
      const hayActivos = activosRef.current.length > 0;
      const enRespiroBienvenida = Date.now() < respiroHastaRef.current;

      if (requiereEspera && (hayActivos || enRespiroBienvenida || colaPendienteRef.current.length > 0)) {
        // Evita duplicados idénticos en la cola FIFO
        const yaEnCola = colaPendienteRef.current.some(
          x => x.titulo === item.titulo && x.mensaje === item.mensaje
        );
        if (!yaEnCola) {
          colaPendienteRef.current.push(item);
        }
        if (!hayActivos) {
          programarSiguienteDeCola(RESPIRO_COLA_NORMAL_MS);
        }
        return;
      }

      // Si llega una bienvenida mientras hay un aviso pendiente en espera, la bienvenida sale primero
      if (esAvisoBienvenida(item) && timerColaRef.current) {
        clearTimeout(timerColaRef.current);
        timerColaRef.current = null;
      }

      mostrarItem(item);
    }

    function manejarLimpiarCola() {
      colaPendienteRef.current = [];
      respiroHastaRef.current = 0;
      if (timerColaRef.current) {
        clearTimeout(timerColaRef.current);
        timerColaRef.current = null;
      }
      // Retira suavemente cualquier aviso de reabastecimiento que pudiera seguir visible al cerrar sesión
      const activosStock = activosRef.current.filter(x => x.esStock).map(x => x.id);
      activosStock.forEach(id => cerrarAviso(id));
    }

    const autoTimers = autoTimersRef.current;
    const exitTimers = exitTimersRef.current;
    const timersMeta = timersMetaRef.current;

    window.addEventListener(EVENTO_AVISO_TIENDA, manejarEvento);
    window.addEventListener(EVENTO_LIMPIAR_TOASTS, manejarLimpiarCola);

    // Por qué: al navegar entre rutas (p. ej. tras iniciar o cerrar sesión), `notificarTienda`
    // puede guardar el aviso en `sessionStorage`; se descarta si tiene más de 6 segundos.
    try {
      const pendienteRaw = sessionStorage.getItem(LLAVE_AVISO_PENDIENTE);
      if (pendienteRaw) {
        sessionStorage.removeItem(LLAVE_AVISO_PENDIENTE);
        const pendiente = JSON.parse(pendienteRaw);
        if (pendiente?.titulo && Date.now() - Number(pendiente.ts || 0) < 6000) {
          manejarEvento({ detail: pendiente });
        }
      }
    } catch (_) {}

    return () => {
      window.removeEventListener(EVENTO_AVISO_TIENDA, manejarEvento);
      window.removeEventListener(EVENTO_LIMPIAR_TOASTS, manejarLimpiarCola);
      autoTimers.forEach(t => clearTimeout(t));
      autoTimers.clear();
      exitTimers.forEach(t => clearTimeout(t));
      exitTimers.clear();
      timersMeta.clear();
      if (timerColaRef.current) {
        clearTimeout(timerColaRef.current);
        timerColaRef.current = null;
      }
      activosRef.current = [];
      colaPendienteRef.current = [];
    };
  }, [mostrarItem, programarSiguienteDeCola, cerrarAviso]);

  if (avisos.length === 0) return null;

  return (
    <>
      <div className="ct-host" aria-live="polite" aria-atomic="false">
        {avisos.map(a => {
          const variante = a.tipo || 'marca';
          const icono = a.icono || 'check';
          const usarImg = Boolean(a.imagen && !imgFallidas[a.id]);
          const tieneAccion = Boolean(a.accion?.texto);
          const esStock = a.prioridad === 'stock';

          return (
            <div
              key={a.id}
              role="status"
              onClick={() => cerrarAviso(a.id)}
              onMouseEnter={() => pausarAviso(a.id)}
              onMouseLeave={() => reanudarAviso(a.id)}
              className={`ct-card ct-card--${variante}${tieneAccion ? ' ct-card--con-accion' : ''}${esStock ? ' ct-card--stock' : ''} ${a.saliendo ? 'saliendo' : ''}`}
            >
              {esStock && <span className="ct-sheen" aria-hidden="true" />}

              {usarImg ? (
                <span className={`ct-thumb-wrap${esStock ? ' ct-thumb-wrap--pulse' : ''}`} aria-hidden="true">
                  <span className="ct-thumb">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={a.imagen}
                      alt=""
                      onError={() => setImgFallidas(prev => ({ ...prev, [a.id]: true }))}
                    />
                  </span>
                </span>
              ) : (
                <span className={`ct-ico ct-ico--${icono}${esStock ? ' ct-ico--pulse' : ''}`} aria-hidden="true">
                  <IconoAviso tipo={icono} />
                </span>
              )}

              <div className="ct-body">
                <b className="ct-title">{a.titulo}</b>
                {a.mensaje && <span className="ct-msg">{a.mensaje}</span>}
              </div>

              {tieneAccion && (
                <button
                  type="button"
                  className="ct-act"
                  onClick={e => {
                    e.stopPropagation();
                    if (typeof a.accion.onClick === 'function') {
                      a.accion.onClick();
                    } else if (a.accion.href) {
                      window.location.assign(a.accion.href);
                    }
                    cerrarAviso(a.id);
                  }}
                >
                  <span>{a.accion.texto}</span>
                  <svg className="ct-act__chev" viewBox="0 0 24 24" aria-hidden="true">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
      </div>

      <style>{`
        .ct-host {
          position: fixed;
          bottom: 20px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 320;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
          max-width: calc(100vw - 28px);
          pointer-events: none;
        }
        @media (max-width: 680px) {
          body.con-pedido .ct-host {
            bottom: 84px;
          }
        }

        .ct-card {
          pointer-events: auto;
          cursor: pointer;
          width: fit-content;
          max-width: min(420px, calc(100vw - 28px));
          box-sizing: border-box;
          display: inline-flex;
          align-items: center;
          gap: 11px;
          padding: 9px 18px 9px 10px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.90);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
          color: #22182C;
          border: 1px solid rgba(60, 16, 83, 0.08);
          box-shadow:
            0 12px 30px rgba(60, 16, 83, 0.12),
            0 2px 8px rgba(236, 0, 140, 0.06);
          will-change: transform, opacity;
          animation: ctEnter 0.32s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .ct-card--con-accion {
          position: relative;
          max-width: min(500px, calc(100vw - 28px));
          padding-right: 10px;
        }
        .ct-card--stock {
          position: relative;
          background: rgba(255, 255, 255, 0.95);
          border-color: rgba(236, 0, 140, 0.24);
          box-shadow:
            0 14px 34px rgba(46, 16, 56, 0.14),
            0 4px 16px rgba(236, 0, 140, 0.14);
        }
        .ct-sheen {
          position: absolute;
          inset: 0;
          border-radius: 999px;
          overflow: hidden;
          pointer-events: none;
          z-index: 0;
        }
        .ct-sheen::after {
          content: '';
          position: absolute;
          top: -30%;
          bottom: -30%;
          left: -45%;
          width: 42%;
          background: linear-gradient(
            105deg,
            transparent 0%,
            rgba(236, 0, 140, 0.08) 45%,
            rgba(255, 255, 255, 0.72) 52%,
            rgba(254, 221, 0, 0.14) 60%,
            transparent 100%
          );
          transform: translateX(0) skewX(-18deg);
          opacity: 0;
          animation: ctSheenPass 0.95s cubic-bezier(0.22, 1, 0.36, 1) 0.16s 1 forwards;
        }
        @keyframes ctSheenPass {
          0%   { opacity: 0; transform: translateX(0) skewX(-18deg); }
          18%  { opacity: 1; }
          85%  { opacity: 0.9; }
          100% { opacity: 0; transform: translateX(460%) skewX(-18deg); }
        }
        .ct-card--stock > *:not(.ct-sheen) {
          position: relative;
          z-index: 1;
        }
        .ct-card--error {
          background: rgba(255, 249, 248, 0.94);
          border-color: rgba(200, 50, 10, 0.14);
        }
        .ct-card.saliendo {
          pointer-events: none;
          animation: ctExit 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }

        .ct-thumb-wrap {
          position: relative;
          width: 32px;
          height: 32px;
          flex-shrink: 0;
          display: inline-grid;
          place-items: center;
        }
        .ct-thumb-wrap--pulse::after,
        .ct-ico--pulse::after {
          content: '';
          position: absolute;
          inset: -2px;
          border-radius: 50%;
          border: 2px solid #EC008C;
          opacity: 0;
          transform: scale(0.85);
          pointer-events: none;
          animation: ctThumbPulse 0.85s cubic-bezier(0.22, 1, 0.36, 1) 0.12s 1 forwards;
        }
        .ct-ico--pulse {
          position: relative;
        }
        @keyframes ctThumbPulse {
          0%   { opacity: 0.72; transform: scale(0.88); }
          100% { opacity: 0; transform: scale(1.52); }
        }
        .ct-thumb {
          width: 32px;
          height: 32px;
          border-radius: 50%;
          flex-shrink: 0;
          overflow: hidden;
          background: #FAF7FC;
          border: 1px solid rgba(236, 0, 140, 0.18);
          display: grid;
          place-items: center;
          animation: ctIcoBounce 0.42s cubic-bezier(0.22, 1.35, 0.36, 1) both;
        }
        .ct-thumb img {
          width: 100%;
          height: 100%;
          object-fit: cover;
          display: block;
        }

        .ct-ico {
          width: 32px;
          height: 32px;
          border-radius: 50%;
          display: grid;
          place-items: center;
          flex-shrink: 0;
          background: #FFF0F7;
          color: #EC008C;
          border: 1px solid rgba(236, 0, 140, 0.12);
          animation: ctIcoBounce 0.42s cubic-bezier(0.22, 1.35, 0.36, 1) both;
        }
        .ct-ico--cuenta {
          background: #FFF0F7;
          color: #EC008C;
          border-color: rgba(236, 0, 140, 0.12);
        }
        .ct-ico--logout {
          background: #F6F0FB;
          color: #3C1053;
          border-color: rgba(60, 16, 83, 0.10);
        }
        .ct-ico--favorito-off {
          background: #F6F0FB;
          color: #6B6178;
          border-color: rgba(60, 16, 83, 0.10);
        }
        .ct-ico--carrito,
        .ct-ico--pinata,
        .ct-ico--lock,
        .ct-ico--info {
          background: #FFF0F7;
          color: #3C1053;
          border-color: rgba(236, 0, 140, 0.12);
        }
        .ct-ico--check {
          background: #EBF9F1;
          color: #007A3B;
          border-color: rgba(0, 166, 80, 0.16);
        }
        .ct-ico--alerta {
          background: #FEF5E0;
          color: #B45309;
          border-color: rgba(247, 148, 29, 0.20);
        }
        .ct-ico--error {
          background: #FDECE8;
          color: #C8320A;
          border-color: rgba(200, 50, 10, 0.18);
        }

        .ct-svg,
        .ct-svg * {
          fill: none !important;
          stroke: currentColor !important;
        }
        .ct-svg--fill,
        .ct-svg--fill * {
          fill: currentColor !important;
          stroke: currentColor !important;
        }
        .ct-svg--pop {
          animation: ctHeartPop 0.42s cubic-bezier(0.22, 1.35, 0.36, 1) both;
        }

        .ct-body {
          min-width: 0;
          text-align: left;
        }
        .ct-title {
          display: block;
          font-size: 13.5px;
          font-weight: 700;
          color: #3C1053;
          line-height: 1.28;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .ct-card--error .ct-title {
          color: #B42318;
        }
        .ct-msg {
          display: block;
          font-size: 12px;
          color: #5A5068;
          margin-top: 1px;
          line-height: 1.32;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .ct-act {
          flex-shrink: 0;
          display: inline-flex;
          align-items: center;
          gap: 3px;
          padding: 6px 11px 6px 12px;
          margin-left: 4px;
          border: none;
          border-radius: 999px;
          background: #FDF2F8;
          color: #EC008C;
          font-size: 12px;
          font-weight: 700;
          line-height: 1.2;
          white-space: nowrap;
          cursor: pointer;
          transition: background-color 0.18s ease, color 0.18s ease, transform 0.15s ease, box-shadow 0.18s ease;
        }
        .ct-act:hover {
          background: #EC008C;
          color: #FFFFFF;
        }
        .ct-card--stock .ct-act {
          background: #EC008C;
          color: #FFFFFF;
          padding: 7px 12px 7px 13px;
          box-shadow: 0 4px 12px rgba(236, 0, 140, 0.28);
        }
        .ct-card--stock .ct-act:hover {
          background: #C40076;
          color: #FFFFFF;
          box-shadow: 0 6px 16px rgba(236, 0, 140, 0.36);
        }
        .ct-act:active {
          transform: scale(0.96);
        }
        .ct-act:focus:not(:focus-visible) {
          outline: none;
        }
        .ct-act:focus-visible {
          outline: 2px solid #3C1053;
          outline-offset: 2px;
        }
        .ct-act__chev {
          width: 13px;
          height: 13px;
          fill: none !important;
          stroke: currentColor !important;
          stroke-width: 2.3;
          stroke-linecap: round;
          stroke-linejoin: round;
          transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .ct-act:hover .ct-act__chev {
          transform: translateX(3px);
        }

        @keyframes ctEnter {
          0% {
            opacity: 0;
            transform: translateY(16px) scale(0.92);
          }
          100% {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
        @keyframes ctExit {
          0% {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
          100% {
            opacity: 0;
            transform: translateY(10px) scale(0.94);
          }
        }
        @keyframes ctIcoBounce {
          0%   { transform: scale(0.76); }
          55%  { transform: scale(1.1); }
          100% { transform: scale(1); }
        }
        @keyframes ctHeartPop {
          0%   { transform: scale(0.55); }
          45%  { transform: scale(1.28); }
          75%  { transform: scale(0.92); }
          100% { transform: scale(1); }
        }
        @keyframes ctFadeIn {
          0%   { opacity: 0; }
          100% { opacity: 1; }
        }
        @keyframes ctFadeOut {
          0%   { opacity: 1; }
          100% { opacity: 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          .ct-card {
            animation-name: ctFadeIn !important;
            animation-duration: 0.2s !important;
            animation-timing-function: ease !important;
            animation-fill-mode: forwards !important;
          }
          .ct-card.saliendo {
            animation-name: ctFadeOut !important;
            animation-duration: 0.2s !important;
            animation-timing-function: ease !important;
            animation-fill-mode: forwards !important;
          }
          .ct-ico,
          .ct-thumb,
          .ct-sheen::after,
          .ct-thumb-wrap--pulse::after,
          .ct-ico--pulse::after,
          .ct-svg--pop {
            animation: none !important;
          }
          .ct-act,
          .ct-act__chev {
            transition: none !important;
          }
          .ct-act:hover .ct-act__chev {
            transform: none !important;
          }
        }
      `}</style>
    </>
  );
}
