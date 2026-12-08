'use client';

/**
 * @module src/components/EnConstruccion
 * @description Pantalla corporativa reutilizable de mantenimiento / sección en construcción
 * compartida entre el Front-Office (Tienda en Línea) y el Back-Office (SIGE Candy).
 *
 * Se utiliza como reemplazo visual de la página 404 global (`src/app/not-found.jsx`) y como
 * vista temporal para módulos operativos de SIGE Candy aún en desarrollo (por ejemplo,
 * surtido/picking, entrega con QR o cotizaciones CRM).
 *
 * Detecta automáticamente el contexto del visitante (ruta de SIGE Candy, prop `integrado`
 * o existencia de la llave `candy_erp_sesion` en `localStorage`) para ajustar los enlaces
 * de salida hacia `/dashboard` o hacia la tienda pública `/`.
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

/**
 * Prefijos de rutas pertenecientes al panel administrativo SIGE Candy.
 * Se emplean para inferir si el aviso debe redirigir de vuelta al Back-Office.
 * @type {string[]}
 */
const RUTAS_SIGE = [
  '/dashboard',
  '/catalogo-admin',
  '/almacen-peps',
  '/surtido-picking',
  '/entrega-qr',
  '/crm-cotizaciones',
  '/usuarios-admin',
  '/modulo',
  '/login',
];

/**
 * Renderiza la tarjeta corporativa de sección en construcción con navegación contextual.
 *
 * @param {object} [props] - Propiedades de personalización del aviso.
 * @param {string} [props.titulo='Sección en construcción'] - Encabezado principal del mensaje.
 * @param {string} [props.subtitulo] - Texto descriptivo mostrado bajo el título.
 * @param {string} [props.etiqueta='En mantenimiento'] - Texto de la insignia amarilla superior.
 * @param {string|null} [props.modulo=null] - Nombre legible del módulo en construcción; si se omite, se muestra la ruta `pathname` solicitada.
 * @param {boolean} [props.integrado=false] - Indica si se renderiza incrustado dentro del layout de SIGE Candy (`true`) o a pantalla completa (`false`).
 * @returns {JSX.Element} Tarjeta centrada con logotipo corporativo, estado y botones de retorno.
 */
export default function EnConstruccion({
  titulo = 'Sección en construcción',
  subtitulo = 'Estamos preparando este apartado para ofrecerte la mejor experiencia en Dulcerías Candy. Muy pronto estará disponible.',
  etiqueta = 'En mantenimiento',
  modulo = null,
  integrado = false,
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [tieneSesionSige, setTieneSesionSige] = useState(false);

  // Por qué: `localStorage` solo existe en el navegador; leerlo dentro de `useEffect`
  // evita discrepancias entre el renderizado inicial en servidor (SSR) y la hidratación.
  useEffect(() => {
    try {
      const sesion = localStorage.getItem('candy_erp_sesion');
      setTieneSesionSige(Boolean(sesion));
    } catch {
      setTieneSesionSige(false);
    }
  }, []);

  // Heurística contextual: prioriza volver a SIGE Candy si la vista está embebida,
  // coincide con una ruta administrativa o el colaborador tiene sesión activa en el navegador.
  const esRutaSige =
    integrado ||
    RUTAS_SIGE.some((ruta) => pathname?.startsWith(ruta)) ||
    tieneSesionSige;

  const destinoPrincipal = esRutaSige
    ? { href: '/dashboard', texto: 'Volver a SIGE Candy' }
    : { href: '/', texto: 'Volver a la tienda' };

  const destinoSecundario = esRutaSige
    ? { href: '/', texto: 'Ir a la tienda en línea' }
    : { href: '/login', texto: 'Acceso colaboradores' };

  return (
    <div
      style={{
        minHeight: integrado ? 'calc(100vh - 150px)' : '100vh',
        background: integrado ? 'transparent' : 'var(--fondo, #F6F3F8)',
        display: 'grid',
        placeItems: 'center',
        padding: integrado ? '24px 12px' : '24px',
      }}
    >
      <div
        className="erp-anim-1"
        style={{
          width: 'min(560px, 100%)',
          background: '#FFFFFF',
          borderRadius: 18,
          overflow: 'hidden',
          border: '1px solid var(--linea, #E8DFEE)',
          boxShadow: '0 20px 50px rgba(38, 35, 43, 0.10)',
          textAlign: 'center',
        }}
      >
        {/* Franja superior corporativa */}
        <div
          style={{
            background: 'linear-gradient(155deg, var(--uva, #3B0D54) 0%, #230832 100%)',
            padding: '28px 28px 24px',
            color: '#FFFFFF',
            position: 'relative',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 18,
            }}
          >
            <img
              src="/img/LOGO CANDY.png"
              alt="Dulcerías Candy"
              style={{ height: 42, objectFit: 'contain' }}
              onError={(e) => {
                e.currentTarget.src = '/img/ICONO.png';
              }}
            />
          </div>

          {/* Ícono central */}
          <div
            style={{
              width: 68,
              height: 68,
              borderRadius: 16,
              margin: '0 auto 14px',
              background: 'rgba(254, 221, 0, 0.14)',
              border: '1px solid rgba(254, 221, 0, 0.42)',
              color: 'var(--amarillo, #FEDD00)',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <svg
              width="34"
              height="34"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
            </svg>
          </div>

          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 12px',
              borderRadius: 999,
              background: 'var(--amarillo, #FEDD00)',
              color: '#230832',
              fontSize: 11,
              fontWeight: 800,
              textTransform: 'uppercase',
              letterSpacing: '0.07em',
            }}
          >
            {etiqueta}
          </span>
        </div>

        {/* Cuerpo del aviso */}
        <div style={{ padding: '30px 30px 26px' }}>
          <h1
            style={{
              fontSize: 22,
              fontWeight: 800,
              color: 'var(--texto, #26232B)',
              margin: '0 0 10px',
              letterSpacing: '-0.02em',
            }}
          >
            {titulo}
          </h1>

          <p
            style={{
              fontSize: 14,
              color: 'var(--texto-2, #5A5563)',
              lineHeight: 1.6,
              margin: '0 auto 20px',
              maxWidth: 440,
            }}
          >
            {subtitulo}
          </p>

          {/* Indicador de ruta o módulo */}
          {(modulo || pathname) && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '7px 14px',
                borderRadius: 10,
                background: '#FAF8FC',
                border: '1px solid var(--linea, #E8DFEE)',
                fontSize: 12,
                color: 'var(--tenue, #7A7284)',
                marginBottom: 24,
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: 'var(--marca, #EC008C)',
                  display: 'inline-block',
                }}
              />
              <span>
                {modulo ? (
                  <>
                    Módulo: <strong style={{ color: 'var(--texto, #26232B)' }}>{modulo}</strong>
                  </>
                ) : (
                  <>
                    Ruta solicitada:{' '}
                    <code style={{ color: 'var(--uva, #3B0D54)', fontWeight: 700 }}>
                      {pathname}
                    </code>
                  </>
                )}
              </span>
            </div>
          )}

          {/* Botones de navegación */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'center',
              gap: 10,
            }}
          >
            <button
              type="button"
              onClick={() => router.back()}
              className="erp-btn erp-btn--secundario"
              style={{
                padding: '10px 16px',
                borderRadius: 10,
                border: '1px solid var(--linea, #DDD4E6)',
                background: '#FFFFFF',
                color: 'var(--texto, #26232B)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              ← Regresar
            </button>

            <Link
              href={destinoPrincipal.href}
              className="erp-btn erp-btn--primario"
              style={{
                padding: '10px 18px',
                borderRadius: 10,
                background: 'var(--marca, #EC008C)',
                color: '#FFFFFF',
                fontSize: 13.5,
                fontWeight: 700,
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {destinoPrincipal.texto}
            </Link>
          </div>
        </div>

        {/* Pie */}
        <div
          style={{
            padding: '14px 24px',
            background: '#FAF8FC',
            borderTop: '1px solid var(--linea, #EFE9F4)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            fontSize: 12,
            color: 'var(--tenue, #8D8696)',
          }}
        >
          <span>SIGE Candy · Dulcerías Candy</span>
          <Link
            href={destinoSecundario.href}
            style={{
              color: 'var(--uva, #3B0D54)',
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            {destinoSecundario.texto} →
          </Link>
        </div>
      </div>
    </div>
  );
}