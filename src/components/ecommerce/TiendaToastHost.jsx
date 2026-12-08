'use client';

/**
 * @module src/components/ecommerce/TiendaToastHost.jsx
 * @description Host global de notificaciones emergentes (toasts) para la Tienda en Línea
 * de Dulcerías Candy.
 *
 * Arquitectura y flujo de datos:
 * - Se monta una sola vez dentro de `TiendaCandy.jsx` y permanece escuchando el evento
 *   personalizado `candy-tienda-aviso` (`EVENTO_AVISO_TIENDA`) emitido por `notificarTienda(...)`
 *   desde `src/lib/ecommerce/notificacionesTienda.js`.
 * - Al montarse, inspecciona `sessionStorage` (`LLAVE_AVISO_PENDIENTE`) para mostrar avisos
 *   persistidos durante redirecciones inmediatas entre rutas (con vigencia máxima de 6 segundos).
 * - Limita la pila visible a `MAX_AVISOS_ACTIVOS` (2 tarjetas simultáneas) cerrando primero
 *   el aviso más antiguo para evitar saturación en móvil.
 * - Sigue el sistema visual de la tienda pública: tarjeta blanca limpia con borde izquierdo
 *   coloreado según variante (`marca`, `exito`, `neutro`, `alerta`, `error`), sin barra de
 *   progreso temporal y compatible con `prefers-reduced-motion`.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { EVENTO_AVISO_TIENDA, LLAVE_AVISO_PENDIENTE } from '@/lib/ecommerce/notificacionesTienda';

/** Duración en milisegundos de la animación CSS de salida (`ctExit`) antes de desmontar el aviso. */
const DURACION_SALIDA_MS = 240;

/** Número máximo de avisos visibles simultáneamente en pantalla. */
const MAX_AVISOS_ACTIVOS = 2;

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
 * Contenedor flotante de notificaciones de la tienda pública.
 *
 * Gestiona el ciclo de vida completo de cada aviso (entrada, autocierre programado,
 * cierre manual al hacer clic y animación de salida) manteniendo los temporizadores en `useRef`
 * para evitar cierres obsoletos y fugas de memoria al desmontar.
 *
 * @returns {JSX.Element|null} Pila de notificaciones activas o `null` cuando no hay avisos.
 */
export default function TiendaToastHost() {
  const [avisos, setAvisos] = useState([]);
  // Por qué: las referencias de temporizadores y cola activa viven fuera del estado React
  // para poder cancelar autocierres y expulsar avisos excedentes de forma síncrona ante ráfagas.
  const autoTimersRef = useRef(new Map());
  const exitTimersRef = useRef(new Map());
  const activosRef = useRef([]);

  /**
   * Inicia la transición de salida de un aviso y lo elimina del estado al concluir `DURACION_SALIDA_MS`.
   * Es idempotente: si el aviso ya está saliendo, ignora invocaciones duplicadas.
   *
   * @param {string} id - Identificador único del aviso a cerrar.
   */
  const cerrarAviso = useCallback((id) => {
    if (exitTimersRef.current.has(id)) return;

    activosRef.current = activosRef.current.filter(x => x !== id);

    const autoTimer = autoTimersRef.current.get(id);
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimersRef.current.delete(id);
    }

    setAvisos(prev => prev.map(a => (a.id === id ? { ...a, saliendo: true } : a)));

    const exitTimer = setTimeout(() => {
      setAvisos(prev => prev.filter(a => a.id !== id));
      exitTimersRef.current.delete(id);
    }, DURACION_SALIDA_MS);

    exitTimersRef.current.set(id, exitTimer);
  }, []);

  useEffect(() => {
    /**
     * Encola un nuevo aviso recibido por evento global o recuperado de `sessionStorage`.
     * Expulsa los avisos más antiguos si se supera `MAX_AVISOS_ACTIVOS` y programa el autocierre.
     *
     * @param {{ detail: { id: string, titulo: string, mensaje?: string, tipo?: string, icono?: string, duracion?: number } }} e
     */
    function manejarEvento(e) {
      const item = e.detail;
      if (!item?.titulo) return;

      while (activosRef.current.length >= MAX_AVISOS_ACTIVOS) {
        cerrarAviso(activosRef.current[0]);
      }

      activosRef.current = [...activosRef.current, item.id];
      setAvisos(prev => [...prev, { ...item, saliendo: false }]);

      const duracion = Math.max(1800, Number(item.duracion || 2800));
      const timer = setTimeout(() => {
        cerrarAviso(item.id);
      }, duracion);

      autoTimersRef.current.set(item.id, timer);
    }

    const autoTimers = autoTimersRef.current;
    const exitTimers = exitTimersRef.current;

    window.addEventListener(EVENTO_AVISO_TIENDA, manejarEvento);

    // Por qué: al navegar entre rutas (p. ej. tras iniciar o cerrar sesión), `notificarTienda`
    // puede guardar el aviso en `sessionStorage`; se descarta si tiene más de 6 segundos para no mostrar mensajes obsoletos.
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
      autoTimers.forEach(t => clearTimeout(t));
      autoTimers.clear();
      exitTimers.forEach(t => clearTimeout(t));
      exitTimers.clear();
      activosRef.current = [];
    };
  }, [cerrarAviso]);

  if (avisos.length === 0) return null;

  return (
    <>
      <div className="ct-host" aria-live="polite" aria-atomic="false">
        {avisos.map(a => {
          const variante = a.tipo || 'marca';
          const icono = a.icono || 'check';
          return (
            <div
              key={a.id}
              role="status"
              onClick={() => cerrarAviso(a.id)}
              className={`ct-card ct-card--${variante} ${a.saliendo ? 'saliendo' : ''}`}
            >
              <span className={`ct-ico ct-ico--${icono}`} aria-hidden="true">
                <IconoAviso tipo={icono} />
              </span>

              <div className="ct-body">
                <b className="ct-title">{a.titulo}</b>
                {a.mensaje && <span className="ct-msg">{a.mensaje}</span>}
              </div>

              <button
                type="button"
                className="ct-close"
                aria-label="Cerrar aviso"
                onClick={e => {
                  e.stopPropagation();
                  cerrarAviso(a.id);
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>

      <style>{`
        .ct-host {
          position: fixed;
          bottom: 22px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 320;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 10px;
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
          min-width: min(290px, calc(100vw - 28px));
          max-width: min(430px, calc(100vw - 28px));
          box-sizing: border-box;
          display: inline-flex;
          align-items: center;
          gap: 12px;
          padding: 11px 12px 11px 14px;
          border-radius: 14px;
          background: rgba(255, 255, 255, 0.97);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          color: #22182C;
          border: 1px solid rgba(60, 16, 83, 0.10);
          border-left: 4px solid #EC008C;
          box-shadow:
            0 14px 34px rgba(45, 11, 66, 0.15),
            0 3px 10px rgba(45, 11, 66, 0.06);
          will-change: transform, opacity;
          animation: ctEnter 0.32s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .ct-card--exito {
          border-left-color: #00A650;
        }
        .ct-card--neutro {
          border-left-color: #3B0D54;
        }
        .ct-card--alerta {
          border-left-color: #F7941D;
        }
        .ct-card--error {
          background: rgba(255, 249, 248, 0.98);
          border-color: rgba(200, 50, 10, 0.16);
          border-left-color: #C8320A;
        }
        .ct-card.saliendo {
          pointer-events: none;
          animation: ctExit 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }

        .ct-ico {
          width: 36px;
          height: 36px;
          border-radius: 11px;
          display: grid;
          place-items: center;
          flex-shrink: 0;
          background: #FFF0F7;
          color: #EC008C;
          border: 1px solid rgba(236, 0, 140, 0.15);
          animation: ctIcoBounce 0.42s cubic-bezier(0.22, 1.35, 0.36, 1) both;
        }
        .ct-ico--cuenta {
          background: linear-gradient(135deg, #FFF0F7 0%, #FCE7F3 100%);
          color: #EC008C;
          border-color: rgba(236, 0, 140, 0.20);
        }
        .ct-ico--logout {
          background: #F4EFFA;
          color: #3B0D54;
          border-color: rgba(59, 13, 84, 0.15);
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
          border-color: rgba(0, 166, 80, 0.18);
        }
        .ct-ico--alerta {
          background: #FEF5E0;
          color: #B45309;
          border-color: rgba(247, 148, 29, 0.22);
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
          flex: 1;
          text-align: left;
        }
        .ct-title {
          display: block;
          font-size: 13.5px;
          font-weight: 800;
          color: #2D1142;
          line-height: 1.28;
        }
        .ct-card--error .ct-title {
          color: #B42318;
        }
        .ct-msg {
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
          font-size: 12px;
          font-weight: 500;
          color: #635773;
          margin-top: 2px;
          line-height: 1.36;
          white-space: normal;
        }

        .ct-close {
          width: 24px;
          height: 24px;
          border-radius: 7px;
          border: none;
          background: transparent;
          color: #8E809E;
          display: grid;
          place-items: center;
          flex-shrink: 0;
          cursor: pointer;
          padding: 0;
          margin-left: 2px;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .ct-close:hover {
          background: #F4EFFA;
          color: #3B0D54;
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
          .ct-svg--pop {
            animation: none !important;
          }
        }
      `}</style>
    </>
  );
}