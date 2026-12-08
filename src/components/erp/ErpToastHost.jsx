'use client';

/**
 * @module src/components/erp/ErpToastHost
 * @description Anfitrión global de notificaciones flotantes (toasts) para el panel SIGE Candy.
 *
 * Se monta una sola vez en el layout del Back-Office (`src/app/(erp)/layout.jsx`) y escucha el
 * `CustomEvent` global `EVENTO_TOAST_ERP` (`'sige-candy:toast'`) emitido desde
 * `src/lib/erp/notificaciones.js` (`notificarErp`, `notificarExito`, `notificarInfo`,
 * `notificarAlerta`, `notificarError`).
 *
 * Se renderiza en `document.body` vía `createPortal` con un máximo de 3 notificaciones simultáneas,
 * barra de progreso animada y nota descriptiva secundaria opcional.
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EVENTO_TOAST_ERP } from '@/lib/erp/notificaciones';

/**
 * Paleta de variables CSS por severidad (`exito`, `info`, `alerta`, `error`) para cada píldora toast.
 * @type {Record<'exito'|'info'|'alerta'|'error', { pillBg: string, pillBorde: string, pillSombra: string, textoColor: string, icoColor: string, progreso: string }>}
 */
const ESTILOS_TIPO = {
  exito: {
    pillBg: '#FFFFFF',
    pillBorde: '#E2D6EE',
    pillSombra: 'rgba(60, 16, 83, 0.12)',
    textoColor: '#2E0B40',
    icoColor: '#00A650',
    progreso: 'linear-gradient(90deg, #3C1053 0%, #EC008C 100%)'
  },
  info: {
    pillBg: '#FFFFFF',
    pillBorde: '#E2D6EE',
    pillSombra: 'rgba(60, 16, 83, 0.12)',
    textoColor: '#2E0B40',
    icoColor: '#3C1053',
    progreso: 'linear-gradient(90deg, #3C1053 0%, #EC008C 100%)'
  },
  alerta: {
    pillBg: '#FFFFFF',
    pillBorde: '#F0C6E1',
    pillSombra: 'rgba(236, 0, 140, 0.12)',
    textoColor: '#2E0B40',
    icoColor: '#EC008C',
    progreso: 'linear-gradient(90deg, #EC008C 0%, #3C1053 100%)'
  },
  error: {
    pillBg: '#FFFBF9',
    pillBorde: '#F0C1B6',
    pillSombra: 'rgba(185, 28, 28, 0.12)',
    textoColor: '#7F1D1D',
    icoColor: '#C8320A',
    progreso: 'linear-gradient(90deg, #C8320A 0%, #EC008C 100%)'
  }
};

/**
 * Selecciona el ícono SVG acorde al tipo de notificación (con animación de trazo en `exito`).
 *
 * @param {object} props - Propiedades del ícono de estado.
 * @param {'exito'|'info'|'alerta'|'error'|string} props.tipo - Severidad del aviso.
 * @returns {JSX.Element} Ícono vectorial correspondiente al estado.
 */
function IconoEstado({ tipo }) {
  if (tipo === 'exito') {
    return (
      <svg className="erp-toast-check" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="20 6 9 17 4 12" />
      </svg>
    );
  }
  if (tipo === 'error') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" />
        <line x1="15" y1="9" x2="9" y2="15" />
        <line x1="9" y1="9" x2="15" y2="15" />
      </svg>
    );
  }
  if (tipo === 'alerta') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </svg>
  );
}

/**
 * Contenedor flotante global que recibe, apila y expira las notificaciones de SIGE Candy.
 *
 * @returns {React.ReactPortal|null} Portal montado sobre `document.body` cuando hay avisos activos, o `null`.
 */
export default function ErpToastHost() {
  const [montado, setMontado] = useState(false);
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef(new Map());

  // Por qué: diferir el montaje del portal al efecto de cliente garantiza que `document.body`
  // exista y evita discrepancias de hidratación con el renderizado inicial en servidor (SSR).
  useEffect(() => {
    setMontado(true);
  }, []);

  /**
   * Cancela el temporizador activo del toast, marca `saliendo: true` para ejecutar la animación CSS
   * de salida y lo elimina de la cola 200 ms después.
   *
   * @param {string} id - Identificador único del toast a descartar.
   * @returns {void}
   */
  function cerrarToast(id) {
    const tExistente = timersRef.current.get(id);
    if (tExistente) {
      clearTimeout(tExistente);
      timersRef.current.delete(id);
    }

    setToasts(prev => prev.map(t => (t.id === id ? { ...t, saliendo: true } : t)));
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 200);
  }

  // Suscripción global al bus de eventos de notificaciones de SIGE Candy; conserva como máximo
  // los 2 avisos previos más el entrante (3 visibles) para no saturar la esquina superior derecha.
  useEffect(() => {
    const alRecibir = e => {
      const item = e.detail;
      if (!item?.id) return;

      setToasts(prev => [...prev.slice(-2), { ...item, saliendo: false }]);

      const dur = Number(item.duracion || 4500);
      if (dur > 0) {
        const timer = setTimeout(() => {
          cerrarToast(item.id);
        }, dur);
        timersRef.current.set(item.id, timer);
      }
    };

    window.addEventListener(EVENTO_TOAST_ERP, alRecibir);
    return () => {
      window.removeEventListener(EVENTO_TOAST_ERP, alRecibir);
      timersRef.current.forEach(t => clearTimeout(t));
      timersRef.current.clear();
    };
  }, []);

  if (!montado || toasts.length === 0) return null;

  return createPortal(
    <div className="erp-toast-host" aria-live="polite" aria-atomic="true">
      <style>{`
        .erp-toast-host {
          position: fixed;
          top: 74px;
          right: 22px;
          z-index: 9999;
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 12px;
          pointer-events: none;
        }
        .erp-toast-item {
          pointer-events: auto;
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          max-width: min(360px, calc(100vw - 32px));
        }
        .erp-toast-pill {
          position: relative;
          overflow: hidden;
          display: inline-flex;
          align-items: center;
          gap: 9px;
          padding: 8px 9px 10px 13px;
          border-radius: 12px;
          background: var(--t-pill-bg);
          border: 1px solid var(--t-pill-borde);
          box-shadow: 0 12px 28px var(--t-pill-sombra);
          transform-origin: right center;
          animation: erpToastPillIn 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .erp-toast-pill.saliendo {
          animation: erpToastPillOut 0.19s cubic-bezier(0.4, 0, 1, 1) forwards;
        }
        @keyframes erpToastPillIn {
          from { opacity: 0; transform: scale(0.94) translateY(-6px); }
          to   { opacity: 1; transform: scale(1) translateY(0); }
        }
        @keyframes erpToastPillOut {
          from { opacity: 1; transform: scale(1) translateY(0); }
          to   { opacity: 0; transform: scale(0.94) translateY(-6px); }
        }
        .erp-toast-ico {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          color: var(--t-ico-color);
          flex-shrink: 0;
        }
        .erp-toast-check polyline {
          stroke-dasharray: 26;
          stroke-dashoffset: 26;
          animation: erpCheckDraw 0.32s cubic-bezier(0.22, 1, 0.36, 1) 0.08s forwards;
        }
        @keyframes erpCheckDraw {
          to { stroke-dashoffset: 0; }
        }
        .erp-toast-title {
          font-size: 12.5px;
          font-weight: 700;
          color: var(--t-texto);
          letter-spacing: -0.01em;
          white-space: nowrap;
        }
        .erp-toast-sep {
          width: 1px;
          height: 14px;
          background: #EAE2F2;
          margin-left: 2px;
        }
        .erp-toast-close {
          border: none;
          background: transparent;
          color: #8E839C;
          width: 22px;
          height: 22px;
          border-radius: 7px;
          display: grid;
          place-items: center;
          font-size: 11px;
          font-weight: 700;
          cursor: pointer;
          flex-shrink: 0;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .erp-toast-close:hover {
          background: #F4EFFA;
          color: #3C1053;
        }
        .erp-toast-progress {
          position: absolute;
          left: 0;
          bottom: 0;
          height: 2.5px;
          width: 100%;
          background: var(--t-progreso);
          transform-origin: left center;
          animation: erpToastTimer var(--t-dur, 4500ms) linear forwards;
        }
        @keyframes erpToastTimer {
          from { transform: scaleX(1); }
          to   { transform: scaleX(0); }
        }
        .erp-toast-note {
          position: relative;
          margin-top: 8px;
          padding: 9px 13px;
          border-radius: 11px;
          background: #2C0B3E;
          color: #F6F1FA;
          font-size: 11.5px;
          line-height: 1.45;
          box-shadow: 0 12px 26px rgba(24, 10, 34, 0.22);
          animation: erpToastNoteIn 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .erp-toast-note.saliendo {
          animation: erpToastNoteOut 0.18s ease forwards;
        }
        .erp-toast-note::before {
          content: '';
          position: absolute;
          top: -5px;
          right: 22px;
          width: 10px;
          height: 10px;
          background: #2C0B3E;
          transform: rotate(45deg);
          border-radius: 2px;
        }
        @keyframes erpToastNoteIn {
          from { opacity: 0; transform: translateY(-5px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes erpToastNoteOut {
          from { opacity: 1; transform: translateY(0); }
          to   { opacity: 0; transform: translateY(-5px); }
        }
      `}</style>

      {toasts.map(t => {
        const st = ESTILOS_TIPO[t.tipo] || ESTILOS_TIPO.exito;
        return (
          <div
            key={t.id}
            role="status"
            className="erp-toast-item"
            style={{
              '--t-pill-bg': st.pillBg,
              '--t-pill-borde': st.pillBorde,
              '--t-pill-sombra': st.pillSombra,
              '--t-texto': st.textoColor,
              '--t-ico-color': st.icoColor,
              '--t-progreso': st.progreso,
              '--t-dur': `${t.duracion || 4500}ms`
            }}
          >
            <div className={`erp-toast-pill ${t.saliendo ? 'saliendo' : ''}`}>
              <span className="erp-toast-ico">
                <IconoEstado tipo={t.tipo} />
              </span>
              <span className="erp-toast-title">{t.titulo}</span>
              <span className="erp-toast-sep" aria-hidden="true" />
              <button
                type="button"
                onClick={() => cerrarToast(t.id)}
                className="erp-toast-close"
                aria-label="Cerrar notificación"
              >
                ✕
              </button>
              {!t.saliendo && <span className="erp-toast-progress" />}
            </div>

            {t.mensaje && (
              <div className={`erp-toast-note ${t.saliendo ? 'saliendo' : ''}`}>
                {t.mensaje}
              </div>
            )}
          </div>
        );
      })}
    </div>,
    document.body
  );
}