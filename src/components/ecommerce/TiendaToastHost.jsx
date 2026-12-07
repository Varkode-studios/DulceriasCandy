// Ruta: src/components/ecommerce/TiendaToastHost.jsx
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { EVENTO_AVISO_TIENDA } from '@/lib/ecommerce/notificacionesTienda';

const DURACION_SALIDA_MS = 240;
const MAX_AVISOS_ACTIVOS = 2;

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

export default function TiendaToastHost() {
  const [avisos, setAvisos] = useState([]);
  const autoTimersRef = useRef(new Map());
  const exitTimersRef = useRef(new Map());
  const activosRef = useRef([]);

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
        .ct-card--error {
          background: rgba(255, 249, 248, 0.94);
          border-color: rgba(200, 50, 10, 0.14);
        }
        .ct-card.saliendo {
          pointer-events: none;
          animation: ctExit 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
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