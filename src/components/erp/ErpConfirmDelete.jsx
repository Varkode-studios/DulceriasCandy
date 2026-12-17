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
 * Los estilos `.erp-del-*` están centralizados en `src/app/globals.css` bajo el sistema de tokens `--erp-*`.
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
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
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