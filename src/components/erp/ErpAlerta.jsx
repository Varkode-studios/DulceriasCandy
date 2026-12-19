'use client';

/**
 * @module src/components/erp/ErpAlerta
 * @description Componente reutilizable de alertas, advertencias y franjas informativas
 * internas de SIGE Candy.
 *
 * Estándar visual corporativo (`globals.css` → `.erp-soft-alert*`):
 * - Sin contorno ni sombra de caja (`border: none; box-shadow: none;`).
 * - Degradado horizontal suave desde el borde izquierdo hacia transparente (`transparent`),
 *   integrándose limpiamente sobre cualquier superficie blanca o neutra del ERP.
 * - Ícono circular sólido (`26px`) con símbolo SVG vectorial blanco nítido y sin botón `×`.
 * - 4 variantes semánticas: `alerta` (ámbar), `error` (rojo), `morado` (ciruela corporativo)
 *   y `exito` (esmeralda).
 * - Animación de entrada fluida 100% GPU (`erpSoftAlertIn`) respetando
 *   `@media (prefers-reduced-motion: reduce)`.
 */

/** Mapa de variantes públicas del componente a modificadores CSS en `globals.css`. */
const CLASE_VARIANTE = {
  alerta: 'erp-soft-alert--warning',
  error: 'erp-soft-alert--error',
  morado: 'erp-soft-alert--morado',
  exito: 'erp-soft-alert--exito',
};

/** Ícono por defecto para cada variante semántica. */
const ICONO_POR_VARIANTE = {
  alerta: 'exclamacion',
  error: 'equis',
  morado: 'info',
  exito: 'check',
};

/**
 * Renderiza el trazo SVG vectorial blanco correspondiente al ícono de la alerta.
 *
 * @param {'exclamacion'|'equis'|'info'|'escudo'|'check'} tipo Tipo de símbolo a renderizar.
 * @returns {import('react').ReactElement} Elemento `<svg>` nítido para el círculo sólido.
 */
function renderIconoAlerta(tipo) {
  if (tipo === 'equis') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
        <line x1="7" y1="7" x2="17" y2="17" />
        <line x1="17" y1="7" x2="7" y2="17" />
      </svg>
    );
  }

  if (tipo === 'check') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="5 12.5 10 17.5 19 7.5" />
      </svg>
    );
  }

  if (tipo === 'escudo') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l7 3v5.2c0 4.6-2.9 8.5-7 9.8-4.1-1.3-7-5.2-7-9.8V6l7-3z" />
      </svg>
    );
  }

  if (tipo === 'info') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="7.5" r="1" fill="currentColor" stroke="none" />
        <line x1="12" y1="11.5" x2="12" y2="17.5" />
      </svg>
    );
  }

  // Por defecto: signo de exclamación (`alerta`)
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="6.5" x2="12" y2="13.5" />
      <circle cx="12" cy="17.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Alerta o banner interno unificado de SIGE Candy (sin contorno, con degradado lateral suave).
 *
 * @param {object} props Propiedades del componente.
 * @param {'alerta'|'error'|'morado'|'exito'} [props.variante='alerta'] Tono semántico de la alerta.
 * @param {'exclamacion'|'equis'|'info'|'escudo'|'check'} [props.icono] Símbolo SVG opcional (anula el predeterminado de la variante).
 * @param {import('react').ReactNode} [props.titulo] Título corto en negrita (opcional).
 * @param {import('react').ReactNode} [props.children] Descripción o contenido detallado de la alerta.
 * @param {import('react').ReactNode} [props.acciones] Controles o botones píldora opcionales alineados a la derecha.
 * @param {boolean} [props.compacto=false] Reduce el padding y alinea el ícono arriba (ideal para drawers y modales).
 * @param {boolean} [props.banner=false] Aplica espaciado estándar de franja horizontal superior.
 * @param {boolean} [props.apilado=false] Permite apilar contenido adicional debajo de la fila principal.
 * @param {string} [props.role] Rol ARIA (`'alert'` por defecto para `error`, `'status'` en el resto).
 * @param {string} [props.className=''] Clases CSS adicionales.
 * @param {import('react').CSSProperties} [props.style] Estilos inline opcionales.
 * @returns {import('react').ReactElement} Bloque de alerta corporativa SIGE Candy.
 */
export default function ErpAlerta({
  variante = 'alerta',
  icono,
  titulo,
  children,
  acciones,
  compacto = false,
  banner = false,
  apilado = false,
  role,
  className = '',
  style,
}) {
  const claseVariante = CLASE_VARIANTE[variante] || CLASE_VARIANTE.alerta;
  const tipoIcono = icono || ICONO_POR_VARIANTE[variante] || 'exclamacion';
  const rolAria = role || (variante === 'error' ? 'alert' : 'status');

  const clases = [
    'erp-soft-alert',
    claseVariante,
    banner ? 'erp-soft-alert--banner' : '',
    compacto ? 'erp-soft-alert--compact' : '',
    apilado ? 'erp-soft-alert--stack' : '',
    acciones ? 'erp-soft-alert--con-acciones' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={clases} role={rolAria} style={style}>
      <div className="erp-soft-alert__lead">
        <span className="erp-soft-alert__ico" aria-hidden="true">
          {renderIconoAlerta(tipoIcono)}
        </span>
        <div className="erp-soft-alert__body">
          {titulo && <strong className="erp-soft-alert__title">{titulo}</strong>}
          {children && <div className="erp-soft-alert__desc">{children}</div>}
        </div>
      </div>
      {acciones && <div className="erp-soft-alert__actions">{acciones}</div>}
    </div>
  );
}
