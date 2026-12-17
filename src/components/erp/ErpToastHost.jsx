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
 * Sus estilos `.erp-toast-*` viven centralizados en `src/app/globals.css` con tokens `--erp-*` y `var(--erp-z-toast)`.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { EVENTO_TOAST_ERP } from '@/lib/erp/notificaciones';

/**
 * Paleta de variables CSS por severidad (`exito`, `info`, `alerta`, `error`) para cada píldora toast.
 * @type {Record<'exito'|'info'|'alerta'|'error', { pillBg: string, pillBorde: string, pillSombra: string, textoColor: string, icoColor: string, progreso: string }>}
 */
const ESTILOS_TIPO = {
  exito: {
    pillBg: 'var(--erp-surface, #FFFFFF)',
    pillBorde: 'var(--erp-border, #EAE6F0)',
    pillSombra: 'rgba(36, 11, 48, 0.12)',
    textoColor: 'var(--erp-text, #181222)',
    icoColor: 'var(--erp-success-text, #047857)',
    progreso: 'linear-gradient(90deg, var(--erp-uva, #3C1053) 0%, var(--erp-magenta, #EC008C) 100%)'
  },
  info: {
    pillBg: 'var(--erp-surface, #FFFFFF)',
    pillBorde: 'var(--erp-border, #EAE6F0)',
    pillSombra: 'rgba(36, 11, 48, 0.12)',
    textoColor: 'var(--erp-text, #181222)',
    icoColor: 'var(--erp-uva, #3C1053)',
    progreso: 'linear-gradient(90deg, var(--erp-uva, #3C1053) 0%, var(--erp-magenta, #EC008C) 100%)'
  },
  alerta: {
    pillBg: 'var(--erp-surface, #FFFFFF)',
    pillBorde: 'var(--erp-magenta-border, rgba(236, 0, 140, 0.28))',
    pillSombra: 'rgba(236, 0, 140, 0.12)',
    textoColor: 'var(--erp-text, #181222)',
    icoColor: 'var(--erp-magenta, #EC008C)',
    progreso: 'linear-gradient(90deg, var(--erp-magenta, #EC008C) 0%, var(--erp-uva, #3C1053) 100%)'
  },
  error: {
    pillBg: 'var(--erp-danger-bg, #FEF2F2)',
    pillBorde: 'var(--erp-danger-border, #FECACA)',
    pillSombra: 'rgba(185, 28, 28, 0.12)',
    textoColor: 'var(--erp-danger-text, #991B1B)',
    icoColor: 'var(--erp-danger-text, #B91C1C)',
    progreso: 'linear-gradient(90deg, #B91C1C 0%, var(--erp-magenta, #EC008C) 100%)'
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

const suscribirVacio = () => () => {};

/**
 * Contenedor flotante global que recibe, apila y expira las notificaciones de SIGE Candy.
 *
 * @returns {React.ReactPortal|null} Portal montado sobre `document.body` cuando hay avisos activos, o `null`.
 */
export default function ErpToastHost() {
  // Por qué: `useSyncExternalStore` devuelve `false` en SSR y `true` en cliente sin efectos
  // ni renders en cascada, garantizando que `document.body` exista antes de crear el portal.
  const montado = useSyncExternalStore(suscribirVacio, () => true, () => false);
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef(new Map());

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
    const timers = timersRef.current;
    const alRecibir = e => {
      const item = e.detail;
      if (!item?.id) return;

      setToasts(prev => [...prev.slice(-2), { ...item, saliendo: false }]);

      const dur = Number(item.duracion || 4500);
      if (dur > 0) {
        const timer = setTimeout(() => {
          cerrarToast(item.id);
        }, dur);
        timers.set(item.id, timer);
      }
    };

    window.addEventListener(EVENTO_TOAST_ERP, alRecibir);
    return () => {
      window.removeEventListener(EVENTO_TOAST_ERP, alRecibir);
      timers.forEach(t => clearTimeout(t));
      timers.clear();
    };
  }, []);

  if (!montado || toasts.length === 0) return null;

  return createPortal(
    <div className="erp-toast-host" aria-live="polite" aria-atomic="true">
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
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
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