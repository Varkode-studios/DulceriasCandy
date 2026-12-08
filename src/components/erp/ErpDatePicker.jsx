'use client';

/**
 * @module src/components/erp/ErpDatePicker
 * @description Selector de fecha corporativo reutilizable para SIGE Candy.
 *
 * Reemplaza a `<input type="date">` nativo para garantizar apariencia homogénea en todos los
 * navegadores, cálculo de "Hoy" anclado a la zona horaria oficial de Puebla (`America/Mexico_City`)
 * y soporte de fecha mínima (`min`), usado por ejemplo en validaciones de caducidad PEPS
 * (`RN_01_01` / `RN_S06`, mínimo 90 días) y vigencias de temporadas o banners promocionales.
 *
 * El calendario flotante se renderiza mediante `createPortal` en `document.body` para evitar
 * recortes dentro de modales, tarjetas o tablas con `overflow: hidden`.
 */

import { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';

const MESES_LARGOS = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
];

const MESES_CORTOS = [
  'ene', 'feb', 'mar', 'abr', 'may', 'jun',
  'jul', 'ago', 'sep', 'oct', 'nov', 'dic'
];

const DIAS_SEMANA = ['Do', 'Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá'];

/**
 * Obtiene la fecha actual en formato ISO corto `YYYY-MM-DD` usando la zona horaria de México Central.
 * Por qué: el locale `'en-CA'` formatea de manera determinista como `YYYY-MM-DD` sin depender
 * del desplazamiento UTC del equipo local ni sufrir desfases de día por la tarde/noche.
 *
 * @returns {string} Fecha de hoy en `America/Mexico_City` con formato `YYYY-MM-DD`.
 */
function obtenerHoyStr() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

/**
 * Descompone una cadena `YYYY-MM-DD` en partes numéricas listas para operar con `Date`.
 *
 * @param {string} str - Cadena de fecha esperada en formato `YYYY-MM-DD`.
 * @returns {{ anio: number, mes: number, dia: number } | null} Objeto con `mes` base 0 (`0-11`), o `null` si es inválida.
 */
function parsearFecha(str) {
  if (!str || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
  const [anio, mes, dia] = str.split('-').map(Number);
  return { anio, mes: mes - 1, dia };
}

/**
 * Construye una cadena `YYYY-MM-DD` con relleno de ceros a partir de año, índice de mes y día.
 *
 * @param {number} anio - Año de cuatro dígitos.
 * @param {number} mesIdx - Índice de mes base 0 (`0` = enero, `11` = diciembre).
 * @param {number} dia - Día del mes (`1-31`).
 * @returns {string} Fecha formateada como `YYYY-MM-DD`.
 */
function construirFechaStr(anio, mesIdx, dia) {
  const m = String(mesIdx + 1).padStart(2, '0');
  const d = String(dia).padStart(2, '0');
  return `${anio}-${m}-${d}`;
}

/**
 * Convierte una fecha `YYYY-MM-DD` a etiqueta legible en español (ej. `"08 dic 2026"`).
 *
 * @param {string} str - Fecha en formato `YYYY-MM-DD`.
 * @returns {string} Texto formateado para el botón disparador o cadena vacía si no es válida.
 */
function formatearVisible(str) {
  const p = parsearFecha(str);
  if (!p) return '';
  return `${String(p.dia).padStart(2, '0')} ${MESES_CORTOS[p.mes]} ${p.anio}`;
}

/**
 * Selector de fecha flotante con navegación mensual, accesos rápidos ("Limpiar", "Hoy") y portal en `body`.
 *
 * @param {object} [props] - Propiedades del selector de fecha.
 * @param {string} [props.value=''] - Fecha seleccionada actualmente en formato `YYYY-MM-DD`.
 * @param {(fechaStr: string) => void} [props.onChange] - Callback invocado con la fecha `YYYY-MM-DD` elegida (o `''` al limpiar).
 * @param {string} [props.min=''] - Fecha mínima seleccionable en formato `YYYY-MM-DD`; los días anteriores se deshabilitan.
 * @param {string} [props.placeholder='dd/mm/aaaa'] - Texto guía cuando `value` está vacío.
 * @param {boolean} [props.disabled=false] - Deshabilita la apertura del calendario.
 * @param {boolean} [props.compact=false] - Aplica la variante compacta `.erp-cselect--compact` para barras de filtros.
 * @param {object} [props.style={}] - Estilos en línea adicionales para el botón disparador.
 * @param {string} [props.className=''] - Clases CSS adicionales para el botón disparador.
 * @returns {JSX.Element} Botón disparador y calendario emergente montado vía `createPortal`.
 */
export default function ErpDatePicker({
  value = '',
  onChange,
  min = '',
  placeholder = 'dd/mm/aaaa',
  disabled = false,
  compact = false,
  style = {},
  className = ''
}) {
  const hoyStr = useMemo(() => obtenerHoyStr(), []);
  const parsedHoy = useMemo(() => parsearFecha(hoyStr), [hoyStr]);

  const [abierto, setAbierto] = useState(false);
  const [vistaMes, setVistaMes] = useState({
    anio: parsedHoy.anio,
    mes: parsedHoy.mes
  });
  const [posicion, setPosicion] = useState({ top: 0, left: 0, abreArriba: false });

  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  /**
   * Calcula las coordenadas `fixed` del portal respecto al botón disparador.
   * Por qué: detecta si falta espacio inferior en el viewport para desplegar el calendario
   * hacia arriba (`abreArriba`) y acota `left` con un margen de 12 px para que nunca se salga de pantalla.
   *
   * @returns {void}
   */
  function calcularPosicion() {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const anchoCalendario = 296;
    const altoEstimado = 345;

    const espacioAbajo = window.innerHeight - rect.bottom;
    const espacioArriba = rect.top;
    const abreArriba = espacioAbajo < altoEstimado && espacioArriba > espacioAbajo;

    const maxLeft = Math.max(12, window.innerWidth - anchoCalendario - 12);
    const left = Math.min(Math.max(12, rect.left), maxLeft);

    setPosicion({
      top: abreArriba ? rect.top - 6 : rect.bottom + 6,
      left,
      abreArriba
    });
  }

  /**
   * Abre o cierra el calendario emergente.
   * Al abrir, posiciona la vista mensual priorizando `value`, luego `min` y finalmente hoy.
   *
   * @returns {void}
   */
  function alternarCalendario() {
    if (disabled) return;
    if (!abierto) {
      const refFecha = parsearFecha(value) || parsearFecha(min) || parsedHoy;
      setVistaMes({ anio: refFecha.anio, mes: refFecha.mes });
      calcularPosicion();
      setAbierto(true);
    } else {
      setAbierto(false);
    }
  }

  /**
   * Avanza o retrocede el mes visible ajustando el cambio de año automáticamente.
   *
   * @param {number} delta - Desplazamiento mensual (`-1` mes anterior, `+1` mes siguiente).
   * @returns {void}
   */
  function cambiarMes(delta) {
    setVistaMes(prev => {
      let nuevoMes = prev.mes + delta;
      let nuevoAnio = prev.anio;
      if (nuevoMes < 0) {
        nuevoMes = 11;
        nuevoAnio -= 1;
      } else if (nuevoMes > 11) {
        nuevoMes = 0;
        nuevoAnio += 1;
      }
      return { anio: nuevoAnio, mes: nuevoMes };
    });
  }

  /**
   * Valida la restricción `min`, cierra el calendario, notifica el nuevo valor y devuelve el foco al disparador.
   * Por qué: las cadenas `YYYY-MM-DD` permiten comparación lexicográfica directa (`fechaStr < min`).
   *
   * @param {string} fechaStr - Fecha elegida en formato `YYYY-MM-DD`.
   * @returns {void}
   */
  function seleccionarFecha(fechaStr) {
    if (min && fechaStr < min) return;
    setAbierto(false);
    if (onChange) onChange(fechaStr);
    triggerRef.current?.focus();
  }

  // Escucha clic externo, tecla Escape y scroll/resize en fase de captura (`true`) para
  // reposicionar el portal incluso cuando el usuario desplaza un contenedor interno con scroll.
  useEffect(() => {
    if (!abierto) return;

    calcularPosicion();

    function alHacerClicFuera(e) {
      if (
        triggerRef.current?.contains(e.target) ||
        menuRef.current?.contains(e.target)
      ) {
        return;
      }
      setAbierto(false);
    }

    function alPresionarTecla(e) {
      if (e.key === 'Escape') {
        setAbierto(false);
        triggerRef.current?.focus();
      }
    }

    function alDesplazar(e) {
      if (menuRef.current?.contains(e.target)) return;
      calcularPosicion();
    }

    document.addEventListener('mousedown', alHacerClicFuera);
    document.addEventListener('keydown', alPresionarTecla);
    window.addEventListener('scroll', alDesplazar, true);
    window.addEventListener('resize', alDesplazar);

    return () => {
      document.removeEventListener('mousedown', alHacerClicFuera);
      document.removeEventListener('keydown', alPresionarTecla);
      window.removeEventListener('scroll', alDesplazar, true);
      window.removeEventListener('resize', alDesplazar);
    };
  }, [abierto]);

  // Genera siempre 42 celdas fijas (6 semanas completas) del mes visible.
  // Por qué: mantener 6 filas constantes evita saltos de altura del calendario al cambiar de mes.
  const celdasCalendario = useMemo(() => {
    const primerDiaSemana = new Date(vistaMes.anio, vistaMes.mes, 1).getDay();
    const diasEnMes = new Date(vistaMes.anio, vistaMes.mes + 1, 0).getDate();
    const diasMesAnterior = new Date(vistaMes.anio, vistaMes.mes, 0).getDate();

    const celdas = [];

    // Días del mes anterior
    for (let i = primerDiaSemana - 1; i >= 0; i--) {
      const d = diasMesAnterior - i;
      const mPrev = vistaMes.mes === 0 ? 11 : vistaMes.mes - 1;
      const aPrev = vistaMes.mes === 0 ? vistaMes.anio - 1 : vistaMes.anio;
      celdas.push({
        dia: d,
        fechaStr: construirFechaStr(aPrev, mPrev, d),
        fueraDeMes: true
      });
    }

    // Días del mes actual
    for (let d = 1; d <= diasEnMes; d++) {
      celdas.push({
        dia: d,
        fechaStr: construirFechaStr(vistaMes.anio, vistaMes.mes, d),
        fueraDeMes: false
      });
    }

    // Completar hasta 42 celdas con el mes siguiente
    const restantes = 42 - celdas.length;
    for (let d = 1; d <= restantes; d++) {
      const mSig = vistaMes.mes === 11 ? 0 : vistaMes.mes + 1;
      const aSig = vistaMes.mes === 11 ? vistaMes.anio + 1 : vistaMes.anio;
      celdas.push({
        dia: d,
        fechaStr: construirFechaStr(aSig, mSig, d),
        fueraDeMes: true
      });
    }

    return celdas;
  }, [vistaMes]);

  const textoMostrado = formatearVisible(value);
  const hoyDeshabilitado = Boolean(min && hoyStr < min);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={abierto}
        onClick={alternarCalendario}
        className={`erp-cselect erp-datepicker-trigger ${compact ? 'erp-cselect--compact' : ''} ${abierto ? 'abierto' : ''} ${className}`}
        style={style}
      >
        <span className={`erp-cselect__label ${!textoMostrado ? 'placeholder' : ''}`}>
          {textoMostrado || placeholder}
        </span>

        <svg
          className="erp-datepicker-trigger__icon"
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="18" rx="2.5" ry="2.5" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      </button>

      {abierto && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="dialog"
            aria-label="Seleccionar fecha"
            className={`erp-datepicker-menu ${posicion.abreArriba ? 'arriba' : 'abajo'}`}
            style={{
              top: posicion.top,
              left: posicion.left
            }}
          >
            {/* Cabecera del mes */}
            <div className="erp-datepicker__head">
              <button
                type="button"
                className="erp-datepicker__nav"
                onClick={() => cambiarMes(-1)}
                aria-label="Mes anterior"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>

              <span className="erp-datepicker__month">
                {MESES_LARGOS[vistaMes.mes]} {vistaMes.anio}
              </span>

              <button
                type="button"
                className="erp-datepicker__nav"
                onClick={() => cambiarMes(1)}
                aria-label="Mes siguiente"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            </div>

            {/* Encabezados de días */}
            <div className="erp-datepicker__weekdays">
              {DIAS_SEMANA.map(d => (
                <span key={d}>{d}</span>
              ))}
            </div>

            {/* Cuadrícula de días */}
            <div className="erp-datepicker__grid">
              {celdasCalendario.map(celda => {
                const esSeleccionada = value === celda.fechaStr;
                const esHoy = hoyStr === celda.fechaStr;
                const bloqueada = Boolean(min && celda.fechaStr < min);

                return (
                  <button
                    key={celda.fechaStr}
                    type="button"
                    disabled={bloqueada}
                    onClick={() => seleccionarFecha(celda.fechaStr)}
                    className={`erp-datepicker__day ${celda.fueraDeMes ? 'fuera' : ''} ${esHoy ? 'hoy' : ''} ${esSeleccionada ? 'seleccionada' : ''}`}
                  >
                    {celda.dia}
                  </button>
                );
              })}
            </div>

            {/* Pie con accesos rápidos */}
            <div className="erp-datepicker__foot">
              <button
                type="button"
                className="erp-datepicker__foot-btn borrar"
                onClick={() => {
                  setAbierto(false);
                  if (onChange) onChange('');
                }}
              >
                Limpiar
              </button>
              <button
                type="button"
                disabled={hoyDeshabilitado}
                className="erp-datepicker__foot-btn hoy"
                onClick={() => seleccionarFecha(hoyStr)}
              >
                Hoy
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}