'use client';

/**
 * @module src/components/erp/ErpAbejitaIcon
 * @description Ícono SVG vectorial oficial de la silueta minimalista de la abejita de
 * Dulcerías Candy para el entorno corporativo **SIGE Candy**.
 *
 * Proporciona 3 variantes escalables (`20px` a `64px+`) sin pixelación ni dependencias externas:
 * - `'magenta'` (predeterminada): relleno sólido magenta corporativo (`#EC008C`) para la
 *   cabecera del sidebar sobre ciruela oscuro, favicon y acentos de marca.
 * - `'contorno'`: trazo limpio en ciruela oscuro (`#3C1053` por defecto, heredable vía
 *   `currentColor`) con brillo interno en las puntas de las antenas para estados vacíos,
 *   fondos claros y reportes.
 * - `'blanco'`: trazo limpio en blanco (`#FFFFFF`) para superficies magenta, encabezados
 *   oscuros (`/login`) y estados de carga sobre fondo oscuro.
 */

/**
 * Renderiza el ícono vectorial minimalista de la abejita de Dulcerías Candy.
 *
 * @param {object} [props] Propiedades de renderizado del ícono.
 * @param {'magenta'|'contorno'|'blanco'} [props.variant='magenta'] Variante visual corporativa.
 * @param {number} [props.size=32] Tamaño base (ancho en píxeles; alto proporcional al `viewBox`).
 * @param {string} [props.className=''] Clases CSS adicionales para el elemento `<svg>`.
 * @param {object} [props.style={}] Estilos en línea adicionales.
 * @param {string} [props['aria-label']] Etiqueta accesible opcional; si se proporciona se expone con `role="img"`.
 * @param {boolean} [props['aria-hidden']] Permite controlar explícitamente la visibilidad ante lectores de pantalla.
 * @returns {JSX.Element} Elemento `<svg>` vectorial de la cabecita de la abejita.
 */
export default function ErpAbejitaIcon({
  variant = 'magenta',
  size = 32,
  className = '',
  style = {},
  'aria-label': ariaLabel,
  'aria-hidden': ariaHidden
}) {
  const height = Math.round(size * (60 / 64));
  const oculto = ariaHidden !== undefined ? ariaHidden : !ariaLabel;

  const propsBase = {
    width: size,
    height,
    viewBox: '0 0 64 60',
    fill: 'none',
    xmlns: 'http://www.w3.org/2000/svg',
    className,
    role: ariaLabel ? 'img' : undefined,
    'aria-label': ariaLabel || undefined,
    'aria-hidden': oculto ? true : undefined,
    style: { display: 'block', flexShrink: 0, ...style }
  };

  if (variant === 'contorno') {
    const colorContorno = style?.color ? 'currentColor' : '#3C1053';
    return (
      <svg {...propsBase}>
        {/* Antenas curvas simétricas con bolita y brillo interno */}
        <path
          d="M24.4 23.6C23.1 13.2 18.2 8.2 10.6 13.4"
          stroke={colorContorno}
          strokeWidth="2.9"
          strokeLinecap="round"
        />
        <path
          d="M39.6 23.6C40.9 13.2 45.8 8.2 53.4 13.4"
          stroke={colorContorno}
          strokeWidth="2.9"
          strokeLinecap="round"
        />
        <circle cx="9.2" cy="14.6" r="3.8" fill={colorContorno} />
        <circle cx="8.3" cy="15.5" r="1.45" fill="#FFFFFF" />
        <circle cx="54.8" cy="14.6" r="3.8" fill={colorContorno} />
        <circle cx="55.7" cy="15.5" r="1.45" fill="#FFFFFF" />
        {/* Óvalo limpio de la cabecita */}
        <ellipse
          cx="32"
          cy="39.2"
          rx="22.4"
          ry="16.4"
          fill="none"
          stroke={colorContorno}
          strokeWidth="3.1"
        />
      </svg>
    );
  }

  if (variant === 'blanco') {
    return (
      <svg {...propsBase}>
        {/* Antenas curvas simétricas en blanco nítido */}
        <path
          d="M24.4 23.6C23.1 13.2 18.2 8.2 10.6 13.4"
          stroke="#FFFFFF"
          strokeWidth="2.9"
          strokeLinecap="round"
        />
        <path
          d="M39.6 23.6C40.9 13.2 45.8 8.2 53.4 13.4"
          stroke="#FFFFFF"
          strokeWidth="2.9"
          strokeLinecap="round"
        />
        <circle cx="9.2" cy="14.6" r="3.6" fill="#FFFFFF" />
        <circle cx="54.8" cy="14.6" r="3.6" fill="#FFFFFF" />
        {/* Óvalo limpio de la cabecita en blanco */}
        <ellipse
          cx="32"
          cy="39.2"
          rx="22.4"
          ry="16.4"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="3.1"
        />
      </svg>
    );
  }

  // Variante predeterminada: 'magenta' (sólida corporativa #EC008C)
  return (
    <svg {...propsBase}>
      <path
        d="M24.4 24.4C23.1 13.4 18.2 8.2 10.6 13.4"
        stroke="#EC008C"
        strokeWidth="3.1"
        strokeLinecap="round"
      />
      <path
        d="M39.6 24.4C40.9 13.4 45.8 8.2 53.4 13.4"
        stroke="#EC008C"
        strokeWidth="3.1"
        strokeLinecap="round"
      />
      <circle cx="9.2" cy="14.6" r="3.9" fill="#EC008C" />
      <circle cx="54.8" cy="14.6" r="3.9" fill="#EC008C" />
      <ellipse cx="32" cy="39.4" rx="23.2" ry="17" fill="#EC008C" />
    </svg>
  );
}
