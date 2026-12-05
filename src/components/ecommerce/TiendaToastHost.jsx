// Ruta: src/components/ecommerce/TiendaToastHost.jsx
'use client';

import { useEffect, useRef, useState } from 'react';
import { EVENTO_AVISO_TIENDA } from '@/lib/ecommerce/notificacionesTienda';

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
  const timersRef = useRef(new Map());

  function cerrarAviso(id) {
    setAvisos(prev => prev.map(a => (a.id === id ? { ...a, saliendo: true } : a)));
    setTimeout(() => {
      setAvisos(prev => prev.filter(a => a.id !== id));
      const t = timersRef.current.get(id);
      if (t) {
        clearTimeout(t);
        timersRef.current.delete(id);
      }
    }, 240);
  }

  useEffect(() => {
    function manejarEvento(e) {
      const item = e.detail;
      if (!item?.titulo) return;

      setAvisos(prev => {
        const recortados = prev.slice(-2);
        return [...recortados, { ...item, saliendo: false }];
      });

      const duracion = Math.max(1800, Number(item.duracion || 2800));
      const timer = setTimeout(() => {
        cerrarAviso(item.id);
      }, duracion);

      timersRef.current.set(item.id, timer);
    }

    window.addEventListener(EVENTO_AVISO_TIENDA, manejarEvento);
    return () => {
      window.removeEventListener(EVENTO_AVISO_TIENDA, manejarEvento);
      timersRef.current.forEach(t => clearTimeout(t));
      timersRef.current.clear();
    };
  }, []);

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
          bottom: 26px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 320;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 10px;
          width: min(430px, calc(100vw - 28px));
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
          width: 100%;
          box-sizing: border-box;
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 12px 16px;
          border-radius: 15px;
          background: rgba(255, 255, 255, 0.98);
          backdrop-filter: blur(10px);
          color: #22182C;
          border: 1px solid #E6DAF0;
          border-left: 5px solid #EC008C;
          box-shadow:
            0 16px 38px rgba(45, 11, 66, 0.16),
            0 2px 6px rgba(45, 11, 66, 0.06);
          animation: ctEnter 0.34s cubic-bezier(0.22, 1.18, 0.36, 1) forwards;
        }
        .ct-card--exito {
          border-left-color: #00A650;
        }
        .ct-card--alerta {
          border-left-color: #F7941D;
        }
        .ct-card--error {
          border-left-color: #C8320A;
          background: #FFF9F8;
        }
        .ct-card--neutro {
          border-left-color: #9A8BA8;
        }
        .ct-card.saliendo {
          animation: ctExit 0.24s cubic-bezier(0.4, 0, 1, 1) forwards;
        }

        .ct-ico {
          width: 34px;
          height: 34px;
          border-radius: 50%;
          display: grid;
          place-items: center;
          flex-shrink: 0;
          background: #FFF2F9;
          color: #EC008C;
          border: 1px solid #F6CBE4;
        }
        .ct-ico--favorito-off {
          background: #F6F0FB;
          color: #6B6178;
          border-color: #E5DCF0;
        }
        .ct-ico--carrito,
        .ct-ico--pinata,
        .ct-ico--lock,
        .ct-ico--info {
          background: #F6F0FB;
          color: #3C1053;
          border-color: #E5DCF0;
        }
        .ct-ico--check {
          background: #E8F7EF;
          color: #007A3B;
          border-color: #BFEAD2;
        }
        .ct-ico--alerta {
          background: #FEF3C7;
          color: #B45309;
          border-color: #FDE68A;
        }
        .ct-ico--error {
          background: #FDECE8;
          color: #C8320A;
          border-color: #F7C5B8;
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
          flex: 1;
        }
        .ct-title {
          display: block;
          font-size: 13.5px;
          font-weight: 800;
          color: #3C1053;
          line-height: 1.3;
        }
        .ct-card--error .ct-title {
          color: #B42318;
        }
        .ct-msg {
          display: block;
          font-size: 12.5px;
          color: #5A5068;
          margin-top: 2px;
          line-height: 1.38;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        @keyframes ctEnter {
          0% {
            opacity: 0;
            transform: translateY(18px) scale(0.94);
            filter: blur(2px);
          }
          100% {
            opacity: 1;
            transform: translateY(0) scale(1);
            filter: blur(0);
          }
        }
        @keyframes ctExit {
          0% {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
          100% {
            opacity: 0;
            transform: translateY(10px) scale(0.96);
          }
        }
        @keyframes ctHeartPop {
          0%   { transform: scale(0.55); }
          45%  { transform: scale(1.28); }
          75%  { transform: scale(0.92); }
          100% { transform: scale(1); }
        }
        @media (prefers-reduced-motion: reduce) {
          .ct-card,
          .ct-card.saliendo,
          .ct-svg--pop {
            animation: none;
          }
        }
      `}</style>
    </>
  );
}