'use client';

/**
 * @module src/components/erp/ErpConfirmDelete
 * @description Control inline de confirmación en dos pasos para acciones destructivas en SIGE Candy.
 *
 * Sustituye los cuadros nativos `window.confirm()` por una píldora animada con temporizador
 * visual, cierre automático tras inactividad, cancelación con tecla `Escape` o clic externo
 * y nota flotante opcional para advertencias contextuales (ej. eliminación en cascada o baja lógica).
 *
 * No consume tablas de Supabase directamente; delega la ejecución al callback `onConfirm`.
 */

import { useEffect, useRef, useState } from 'react';

/**
 * Botón destructivo con confirmación inline desplegable y cuenta regresiva visual.
 *
 * @param {object} props - Propiedades de configuración del control.
 * @param {string} [props.etiqueta='Eliminar'] - Texto del botón disparador inicial.
 * @param {string} [props.textoConfirmar='Sí, eliminar'] - Texto del botón de confirmación definitiva.
 * @param {string} [props.pregunta='¿Eliminar?'] - Pregunta corta mostrada dentro de la píldora de confirmación.
 * @param {string} [props.nota=''] - Nota informativa opcional mostrada en un globo inferior al abrir la confirmación.
 * @param {number} [props.duracionMs=6000] - Tiempo en milisegundos antes del cierre automático (`<= 0` lo desactiva).
 * @param {boolean} [props.cargando=false] - Bloquea controles, pausa el cierre automático y muestra estado "Eliminando...".
 * @param {boolean} [props.disabled=false] - Deshabilita el botón disparador inicial.
 * @param {() => (void|Promise<void>)} [props.onConfirm] - Callback síncrono o asíncrono ejecutado al confirmar.
 * @returns {JSX.Element} Contenedor inline con botón disparador o píldora de confirmación activa.
 */
export default function ErpConfirmDelete({
  etiqueta = 'Eliminar',
  textoConfirmar = 'Sí, eliminar',
  pregunta = '¿Eliminar?',
  nota = '',
  duracionMs = 6000,
  cargando = false,
  disabled = false,
  onConfirm
}) {
  const [estado, setEstado] = useState('idle'); // 'idle' | 'open' | 'closing'
  const wrapRef = useRef(null);
  const timerAutoRef = useRef(null);
  const timerCloseRef = useRef(null);

  /**
   * Inicia la transición de salida (`closing`) y vuelve a `idle` tras 190 ms.
   * Por qué: mantiene montada la píldora el tiempo exacto que dura la animación CSS `erpDelOut`
   * para evitar un corte brusco al desaparecer.
   *
   * @returns {void}
   */
  function cerrarConAnimacion() {
    clearTimeout(timerAutoRef.current);
    setEstado(prev => {
      if (prev !== 'open') return prev;
      clearTimeout(timerCloseRef.current);
      timerCloseRef.current = setTimeout(() => {
        setEstado('idle');
      }, 190);
      return 'closing';
    });
  }

  /**
   * Expande la píldora de confirmación si el control está habilitado e inactivo.
   *
   * @returns {void}
   */
  function abrirConfirmacion() {
    if (disabled || cargando) return;
    clearTimeout(timerCloseRef.current);
    setEstado('open');
  }

  // Cierre automático si pasan los segundos sin confirmar, clic fuera o tecla Escape.
  // Por qué: mientras `cargando` es true se omiten los cierres para no interrumpir la petición en curso.
  useEffect(() => {
    if (estado !== 'open') return;

    if (!cargando && duracionMs > 0) {
      clearTimeout(timerAutoRef.current);
      timerAutoRef.current = setTimeout(() => {
        cerrarConAnimacion();
      }, duracionMs);
    }

    const alClickFuera = e => {
      if (wrapRef.current && !wrapRef.current.contains(e.target) && !cargando) {
        cerrarConAnimacion();
      }
    };
    const alTecla = e => {
      if (e.key === 'Escape' && !cargando) cerrarConAnimacion();
    };

    document.addEventListener('mousedown', alClickFuera);
    document.addEventListener('keydown', alTecla);

    return () => {
      clearTimeout(timerAutoRef.current);
      document.removeEventListener('mousedown', alClickFuera);
      document.removeEventListener('keydown', alTecla);
    };
  }, [estado, cargando, duracionMs]);

  // Limpia ambos temporizadores si el componente se desmonta durante una animación o cuenta regresiva.
  useEffect(() => {
    return () => {
      clearTimeout(timerAutoRef.current);
      clearTimeout(timerCloseRef.current);
    };
  }, []);

  /**
   * Ejecuta el callback `onConfirm` deteniendo el autocierre y restablece el control a `idle` al terminar.
   *
   * @returns {Promise<void>}
   */
  async function manejarConfirmar() {
    if (cargando) return;
    clearTimeout(timerAutoRef.current);
    try {
      await onConfirm?.();
    } finally {
      setEstado('idle');
    }
  }

  const visibleConfirm = estado === 'open' || estado === 'closing';
  const saliendo = estado === 'closing';

  return (
    <div ref={wrapRef} className="erp-del-wrap">
      <style>{`
        .erp-del-wrap {
          position: relative;
          display: inline-flex;
          align-items: center;
        }
        .erp-del-trigger {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 11px;
          border-radius: 9px;
          border: 1px solid #F2CBC2;
          background: #FFF8F6;
          color: #B91C1C;
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
        }
        .erp-del-trigger:hover:not(:disabled) {
          background: #FDECE8;
          border-color: #E59A8A;
          transform: translateY(-1px);
        }
        .erp-del-trigger:disabled {
          opacity: 0.55;
          cursor: not-allowed;
        }
        .erp-del-pill {
          position: relative;
          overflow: hidden;
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 4px 6px 6px 11px;
          border-radius: 10px;
          background: #FFF5F3;
          border: 1px solid #E9A698;
          box-shadow: 0 8px 20px rgba(185, 28, 28, 0.12);
          transform-origin: right center;
          animation: erpDelIn 0.22s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .erp-del-pill.saliendo {
          animation: erpDelOut 0.19s cubic-bezier(0.4, 0, 1, 1) forwards;
        }
        @keyframes erpDelIn {
          from { opacity: 0; transform: scale(0.92) translateX(8px); }
          to   { opacity: 1; transform: scale(1) translateX(0); }
        }
        @keyframes erpDelOut {
          from { opacity: 1; transform: scale(1) translateX(0); }
          to   { opacity: 0; transform: scale(0.92) translateX(8px); }
        }
        .erp-del-q {
          font-size: 11.5px;
          font-weight: 700;
          color: #991B1B;
          white-space: nowrap;
        }
        .erp-del-yes {
          border: none;
          background: #C8320A;
          color: #fff;
          font-size: 11.5px;
          font-weight: 700;
          padding: 5px 10px;
          border-radius: 7px;
          cursor: pointer;
          white-space: nowrap;
          transition: background 0.15s ease, transform 0.12s ease;
        }
        .erp-del-yes:hover:not(:disabled) {
          background: #A62606;
        }
        .erp-del-yes:disabled {
          opacity: 0.7;
          cursor: wait;
        }
        .erp-del-no {
          border: 1px solid #E5D7EC;
          background: #fff;
          color: var(--texto-2);
          width: 24px;
          height: 24px;
          border-radius: 7px;
          display: grid;
          place-items: center;
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.14s ease, color 0.14s ease;
        }
        .erp-del-no:hover:not(:disabled) {
          background: #F4EFFA;
          color: var(--uva);
        }
        .erp-del-progress {
          position: absolute;
          left: 0;
          bottom: 0;
          height: 2.5px;
          width: 100%;
          background: linear-gradient(90deg, #C8320A 0%, #EC008C 100%);
          transform-origin: left center;
          animation: erpDelTimer var(--del-dur, 6000ms) linear forwards;
        }
        @keyframes erpDelTimer {
          from { transform: scaleX(1); }
          to   { transform: scaleX(0); }
        }
        .erp-del-note {
          position: absolute;
          right: 0;
          top: calc(100% + 8px);
          width: max-content;
          max-width: 280px;
          padding: 8px 11px;
          border-radius: 10px;
          background: #2C0B3E;
          color: #F6F1FA;
          font-size: 11.5px;
          line-height: 1.4;
          box-shadow: 0 12px 26px rgba(24, 10, 34, 0.22);
          z-index: 70;
          pointer-events: none;
          animation: erpNoteIn 0.2s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .erp-del-note.saliendo {
          animation: erpNoteOut 0.18s ease forwards;
        }
        .erp-del-note::before {
          content: '';
          position: absolute;
          top: -5px;
          right: 18px;
          width: 10px;
          height: 10px;
          background: #2C0B3E;
          transform: rotate(45deg);
          border-radius: 2px;
        }
        @keyframes erpNoteIn {
          from { opacity: 0; transform: translateY(-5px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes erpNoteOut {
          from { opacity: 1; transform: translateY(0); }
          to   { opacity: 0; transform: translateY(-5px); }
        }
      `}</style>

      {!visibleConfirm ? (
        <button
          type="button"
          disabled={disabled || cargando}
          onClick={abrirConfirmacion}
          className="erp-del-trigger"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
          </svg>
          <span>{etiqueta}</span>
        </button>
      ) : (
        <>
          <div
            className={`erp-del-pill ${saliendo ? 'saliendo' : ''}`}
            style={{ '--del-dur': `${duracionMs}ms` }}
            role="group"
            aria-label={pregunta}
          >
            <span className="erp-del-q">{pregunta}</span>
            <button
              type="button"
              disabled={cargando}
              onClick={manejarConfirmar}
              className="erp-del-yes"
            >
              {cargando ? 'Eliminando...' : textoConfirmar}
            </button>
            <button
              type="button"
              disabled={cargando}
              onClick={cerrarConAnimacion}
              className="erp-del-no"
              title="Cancelar"
              aria-label="Cancelar eliminación"
            >
              ✕
            </button>
            {!cargando && !saliendo && duracionMs > 0 && <span className="erp-del-progress" />}
          </div>

          {nota && (
            <div className={`erp-del-note ${saliendo ? 'saliendo' : ''}`}>
              {nota}
            </div>
          )}
        </>
      )}
    </div>
  );
}