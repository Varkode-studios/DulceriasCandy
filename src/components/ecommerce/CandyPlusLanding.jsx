'use client';

/**
 * @module src/components/ecommerce/CandyPlusLanding.jsx
 * @description Landing informativa pública de la membresía **Candy Plus** (`/candy-plus`),
 * renderizada dentro del cascarón compartido de `TiendaCandy.jsx`.
 *
 * Propósito y reglas de negocio:
 * - Comunica de forma dinámica las reglas vigentes del programa de fidelidad configuradas
 *   en Supabase (`tbl_config_clientes`, normalizadas por `src/lib/ecommerce/candyPlusConfig.js`):
 *   meta de pedidos confirmados, monto acumulado en MXN, envío gratis en Puebla y descuento
 *   porcentual adicional cuando esté habilitado desde SIGE Candy.
 * - Estructura en 6 bloques:
 *   1. Hero con vista previa interactiva de credencial (estado `estandar` inhabilitada vs. `plus` habilitada).
 *   2. Grid de beneficios reales.
 *   3. Comparativa de evolución de niveles (resalta automáticamente el nivel del cliente si tiene sesión).
 *   4. Guía "Cómo funciona en 3 pasos".
 *   5. Acordeón de preguntas frecuentes (FAQ).
 *   6. Bloque de cierre / CTA hacia la tarjeta real en `MiCuentaPanel` (`/mi-cuenta?tab=plus`).
 * - Los estilos visuales `.cplus*` y `.candy-plus-card*` residen en `src/app/globals.css`.
 */

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ESTADOS_TARJETA_PLUS,
  formatearMXN,
  normalizarConfigPlus,
  obtenerBeneficiosCandyPlus,
  obtenerNivelesCandyPlus,
  obtenerPasosCandyPlus,
  obtenerPreguntasCandyPlus
} from '@/lib/ecommerce/candyPlusConfig';

/**
 * Renderiza íconos SVG lineales exclusivos de la landing Candy Plus.
 *
 * @param {Object} props
 * @param {'star'|'card'|'lock'|'truck'|'tag'|'shield'|'user'|'bag'|'check'|'plus'|'chevron-right'|'chevron-down'} props.nombre - Identificador del ícono.
 * @param {number} [props.size=20] - Tamaño en píxeles (ancho y alto).
 * @returns {JSX.Element|null} Elemento `<svg>` decorativo o `null` si el nombre no coincide.
 */
function IconoPlus({ nombre, size = 20 }) {
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.9',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true'
  };

  switch (nombre) {
    case 'star':
      return (
        <svg {...props}>
          <polygon points="12 2.5 15.05 8.65 21.8 9.65 16.9 14.4 18.05 21.15 12 17.95 5.95 21.15 7.1 14.4 2.2 9.65 8.95 8.65 12 2.5" />
        </svg>
      );
    case 'card':
      return (
        <svg {...props}>
          <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
          <line x1="2.5" y1="10" x2="21.5" y2="10" />
          <line x1="6.5" y1="14.5" x2="11" y2="14.5" />
        </svg>
      );
    case 'lock':
      return (
        <svg {...props}>
          <rect x="4" y="11" width="16" height="9" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      );
    case 'truck':
      return (
        <svg {...props}>
          <path d="M3 7h11v9H3z" />
          <path d="M14 10h4l3 3v3h-7v-6z" />
          <circle cx="7.5" cy="17.5" r="1.5" />
          <circle cx="17.5" cy="17.5" r="1.5" />
        </svg>
      );
    case 'tag':
      return (
        <svg {...props}>
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
          <line x1="7" y1="7" x2="7.01" y2="7" />
        </svg>
      );
    case 'shield':
      return (
        <svg {...props}>
          <path d="M12 2.5l7 3v5.5c0 4.6-3 8.8-7 10.5-4-1.7-7-5.9-7-10.5V5.5l7-3z" />
          <polyline points="9 12.2 11.2 14.4 15.5 10" />
        </svg>
      );
    case 'user':
      return (
        <svg {...props}>
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </svg>
      );
    case 'bag':
      return (
        <svg {...props}>
          <path d="M6 7h12l-1 13H7L6 7z" />
          <path d="M9 7V6a3 3 0 0 1 6 0v1" />
        </svg>
      );
    case 'check':
      return (
        <svg {...props} strokeWidth="2.3">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...props} strokeWidth="2.2">
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      );
    case 'chevron-right':
      return (
        <svg {...props} strokeWidth="2.1">
          <polyline points="9 6 15 12 9 18" />
        </svg>
      );
    case 'chevron-down':
      return (
        <svg {...props} strokeWidth="2.1">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      );
    default:
      return null;
  }
}

/**
 * Esqueleto de carga (shimmer) con la misma geometría del Hero y la franja de beneficios
 * de `/candy-plus`. Se utiliza tanto en la transición breve inicial de `CandyPlusLanding`
 * como en estados de carga externos para evitar saltos de layout (CLS).
 *
 * @returns {JSX.Element} Estructura skeleton accesible (`aria-busy="true"`).
 */
export function CandyPlusSkeleton() {
  return (
    <div className="cplus cplus-skel" aria-busy="true" aria-label="Cargando Candy Plus">
      <div className="banda banda--blanca">
        <div className="cplus__sec cplus__hero-wrap" aria-hidden="true">
          <span className="cplus-skel__shimmer cplus-skel__migas" />

          <div className="cplus__hero">
            <div className="cplus-skel__izq">
              <span className="cplus-skel__shimmer cplus-skel__eyebrow" />
              <span className="cplus-skel__shimmer cplus-skel__t1" />
              <span className="cplus-skel__shimmer cplus-skel__t2" />
              <span className="cplus-skel__shimmer cplus-skel__s1" />
              <span className="cplus-skel__shimmer cplus-skel__s2" />
              <div className="cplus-skel__btns">
                <span className="cplus-skel__shimmer cplus-skel__btn" />
                <span className="cplus-skel__shimmer cplus-skel__btn cplus-skel__btn--sec" />
              </div>
            </div>

            <div className="cplus__preview">
              <div className="cplus-skel__shimmer cplus-skel__card" />
              <span className="cplus-skel__shimmer cplus-skel__selector" />
            </div>
          </div>
        </div>
      </div>

      <div className="sep-seccion" aria-hidden="true" />

      <div className="banda banda--lila">
        <div className="cplus__sec" aria-hidden="true">
          <div className="cplus-skel__head">
            <span className="cplus-skel__shimmer cplus-skel__eyebrow" />
            <span className="cplus-skel__shimmer cplus-skel__sub-t" />
          </div>
          <div className="cplus__beneficios">
            {[0, 1, 2, 3].map(idx => (
              <div key={idx} className="cplus-skel__ben">
                <span className="cplus-skel__shimmer cplus-skel__ben-ico" />
                <span className="cplus-skel__shimmer cplus-skel__ben-t" />
                <span className="cplus-skel__shimmer cplus-skel__ben-l1" />
                <span className="cplus-skel__shimmer cplus-skel__ben-l2" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Vista principal de la página informativa Candy Plus.
 *
 * Muestra parámetros comerciales en tiempo real, selector interactivo de vista previa
 * de tarjeta (con efecto destello metálico cuando no está activo `prefers-reduced-motion`)
 * y accesos directos al portal de cuenta para revisar el avance real del comprador.
 *
 * @param {Object} props
 * @param {Object} [props.configPlus] - Configuración proveniente de `tbl_config_clientes` (se normaliza contra `CONFIG_PLUS_BASE`).
 * @param {boolean} [props.verificandoSesion=false] - Indica si `TiendaCandy` aún valida la sesión activa en Supabase Auth.
 * @param {{ es_miembro_plus?: boolean }|null} [props.usuarioActual=null] - Resumen de sesión del cliente autenticado, o `null` si es visitante.
 * @param {boolean} [props.redirigiendo=false] - Deshabilita el botón CTA mientras se navega hacia `/mi-cuenta?tab=plus`.
 * @param {() => void} [props.onVerMiTarjeta] - Callback ejecutado al pulsar "Ver mi tarjeta" (abre login si no hay sesión o redirige al portal).
 * @returns {JSX.Element} Landing completa de Candy Plus o `CandyPlusSkeleton` durante la transición de entrada.
 */
export default function CandyPlusLanding({
  configPlus,
  verificandoSesion = false,
  usuarioActual = null,
  redirigiendo = false,
  onVerMiTarjeta
}) {
  const cfg = normalizarConfigPlus(configPlus);
  const [mostrandoSkeleton, setMostrandoSkeleton] = useState(true);
  const [estadoPreview, setEstadoPreview] = useState('plus');
  const [destelloPlus, setDestelloPlus] = useState(false);
  const [preguntaAbierta, setPreguntaAbierta] = useState(0);
  const timerSkeletonRef = useRef(null);
  const timerDestelloRef = useRef(null);

  // Por qué: un skeleton breve (190 ms, o 0 ms con `prefers-reduced-motion`) suaviza la entrada
  // al cambiar de ruta desde la tienda principal y garantiza la limpieza de timers al desmontar.
  useEffect(() => {
    const reducido = Boolean(
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    );
    timerSkeletonRef.current = setTimeout(() => {
      timerSkeletonRef.current = null;
      setMostrandoSkeleton(false);
    }, reducido ? 0 : 190);

    return () => {
      if (timerSkeletonRef.current) {
        clearTimeout(timerSkeletonRef.current);
        timerSkeletonRef.current = null;
      }
      if (timerDestelloRef.current) {
        clearTimeout(timerDestelloRef.current);
        timerDestelloRef.current = null;
      }
    };
  }, []);

  const beneficios = obtenerBeneficiosCandyPlus(cfg);
  const niveles = obtenerNivelesCandyPlus(cfg);
  const pasos = obtenerPasosCandyPlus(cfg);
  const preguntas = obtenerPreguntasCandyPlus(cfg);

  const botonDeshabilitado = verificandoSesion || redirigiendo;

  /**
   * Alterna la vista previa interactiva entre la tarjeta inhabilitada (`estandar`)
   * y la credencial habilitada (`plus`), disparando un destello temporal si el usuario
   * no tiene movimiento reducido activado.
   *
   * @param {'estandar'|'plus'} nuevoEstado - Identificador del estado de tarjeta a mostrar.
   */
  function cambiarVistaTarjeta(nuevoEstado) {
    if (nuevoEstado === estadoPreview) return;
    setEstadoPreview(nuevoEstado);

    if (timerDestelloRef.current) {
      clearTimeout(timerDestelloRef.current);
      timerDestelloRef.current = null;
    }

    const reducido = Boolean(
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    );

    if (nuevoEstado === 'plus' && !reducido) {
      setDestelloPlus(true);
      timerDestelloRef.current = setTimeout(() => {
        setDestelloPlus(false);
        timerDestelloRef.current = null;
      }, 740);
    } else {
      setDestelloPlus(false);
    }
  }

  /**
   * Desplaza la ventana hacia el bloque de beneficios (`#cplus-beneficios`) compensando
   * dinámicamente la altura del encabezado fijo (`.head`) y la barra de categorías (`.catnav`)
   * cuando esta última opera en posición `sticky`.
   */
  function irABeneficios() {
    const el = document.getElementById('cplus-beneficios');
    if (!el) return;
    const reducido = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const head = document.querySelector('.head');
    const catnav = document.querySelector('.catnav');
    const headH = head ? head.getBoundingClientRect().height : 80;
    const catSticky = catnav && window.getComputedStyle(catnav).position === 'sticky';
    const catH = catSticky ? catnav.getBoundingClientRect().height : 0;
    const offset = headH + catH + 14;
    const destinoY = Math.max(0, window.scrollY + el.getBoundingClientRect().top - offset);
    window.scrollTo({ top: destinoY, behavior: reducido ? 'auto' : 'smooth' });
  }

  /**
   * Ejecuta el callback `onVerMiTarjeta` evitando disparos duplicados mientras se valida
   * la sesión o existe una redirección en curso.
   */
  function manejarClickVerTarjeta() {
    if (botonDeshabilitado) return;
    onVerMiTarjeta?.();
  }

  if (mostrandoSkeleton) {
    return <CandyPlusSkeleton />;
  }

  const textoBotonTarjeta = verificandoSesion
    ? 'Verificando sesión...'
    : redirigiendo
    ? 'Abriendo tarjeta...'
    : 'Ver mi tarjeta';

  return (
    <div className="cplus cplus--entrada">
      {/* BLOQUE 1 — HERO COMPACTO */}
      <div className="banda banda--blanca">
        <section className="cplus__sec cplus__hero-wrap" aria-labelledby="cplus-hero-titulo">
          <nav className="migas cplus__migas" aria-label="Ubicación">
            <Link href="/">Inicio</Link>
            <span aria-hidden="true">›</span>
            <span aria-current="page">Candy Plus</span>
          </nav>

          <div className="cplus__hero">
            <div className="cplus__hero-info">
              <p className="antetitulo cplus__eyebrow">
                <IconoPlus nombre="star" size={14} />
                <span>Membresía Dulcerías Candy</span>
              </p>

              <h1 id="cplus-hero-titulo" className="cplus__titulo">
                Tus compras en línea te premian con <span>Candy Plus</span>
              </h1>

              <p className="cplus__sub">
                Acumula <b>{cfg.plus_min_pedidos} pedidos</b> y <b>{formatearMXN(cfg.plus_min_monto)}</b> en
                compras para habilitar tu tarjeta digital
                {cfg.plus_envio_gratis
                  ? ` y disfrutar envío gratis en Puebla desde ${formatearMXN(cfg.plus_envio_gratis_minimo)}`
                  : ' y disfrutar tus beneficios exclusivos'}
                , sin cuotas ni inscripciones.
              </p>

              <div className="cplus__acciones">
                <button
                  type="button"
                  className="cplus__btn cplus__btn--primario"
                  onClick={manejarClickVerTarjeta}
                  disabled={botonDeshabilitado}
                  aria-busy={verificandoSesion ? 'true' : 'false'}
                >
                  <IconoPlus nombre="card" size={18} />
                  <span>{textoBotonTarjeta}</span>
                </button>

                <button
                  type="button"
                  className="cplus__btn cplus__btn--secundario"
                  onClick={irABeneficios}
                >
                  <span>Conocer beneficios</span>
                  <IconoPlus nombre="chevron-down" size={16} />
                </button>
              </div>

              {!verificandoSesion && !usuarioActual && (
                <p className="cplus__nota">
                  Inicia sesión o regístrate para ver tu tarjeta
                </p>
              )}
              {!verificandoSesion && usuarioActual && (
                <p className="cplus__nota cplus__nota--activa">
                  {usuarioActual.es_miembro_plus
                    ? 'Tu membresía Candy Plus está habilitada. Consulta tu credencial en Mi cuenta.'
                    : 'Ya tienes sesión activa. Consulta tu avance hacia Candy Plus en Mi cuenta.'}
                </p>
              )}
            </div>

            {/* Vista previa interactiva de la tarjeta apilada (crossfade + 3D sutil) */}
            <div className="cplus__preview">
              <div className="cplus-card-stage">
                {ESTADOS_TARJETA_PLUS.map(item => {
                  const esActiva = item.id === estadoPreview;
                  const mostrarDestello = item.id === 'plus' && destelloPlus;
                  return (
                    <article
                      key={item.id}
                      className={`cplus-card cplus-card--${item.variante} ${
                        esActiva ? 'cplus-card--visible' : 'cplus-card--oculta'
                      }`}
                      aria-hidden={!esActiva}
                      aria-label={esActiva ? `Vista previa de tarjeta: ${item.nombre}` : undefined}
                    >
                      {item.id === 'plus' && (
                        <span
                          className={`cplus-card__destello${mostrarDestello ? ' activo' : ''}`}
                          aria-hidden="true"
                        />
                      )}

                      <div className="cplus-card__top">
                        <div className="cplus-card__logo">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src="/img/LOGO%20CANDY.png"
                            alt="Dulcerías Candy"
                            onError={e => {
                              e.currentTarget.src = '/img/ICONO.png';
                            }}
                          />
                          <span>MEMBRESÍA PLUS</span>
                        </div>

                        {item.variante === 'activa' ? (
                          <span className="cplus-card__tag cplus-card__tag--activa">
                            {item.insignia}
                          </span>
                        ) : (
                          <span className="cplus-card__tag cplus-card__tag--bloqueada">
                            <IconoPlus nombre="lock" size={12} />
                            <span>{item.insignia}</span>
                          </span>
                        )}
                      </div>

                      <div className="cplus-card__mid">
                        <span className="cplus-card__kicker">{item.subtituloTarjeta}</span>
                        <div className="cplus-card__code">{item.claveEjemplo}</div>
                      </div>

                      <div className="cplus-card__bot">
                        <div>
                          <small className="cplus-card__lbl">Socio</small>
                          <b className="cplus-card__titular">{item.titularEjemplo}</b>
                          <small className="cplus-card__meta">{item.pieEjemplo}</small>
                        </div>
                        <div className="cplus-card__barcode" aria-hidden="true" />
                      </div>
                    </article>
                  );
                })}
              </div>

              <div
                className={`cplus__selector${estadoPreview === 'plus' ? ' cplus__selector--plus' : ''}`}
                role="tablist"
                aria-label="Cambiar vista previa de tarjeta"
              >
                <span className="cplus__selector-ind" aria-hidden="true" />
                {ESTADOS_TARJETA_PLUS.map(est => {
                  const activo = est.id === estadoPreview;
                  return (
                    <button
                      key={est.id}
                      type="button"
                      role="tab"
                      aria-selected={activo}
                      className={`cplus__selector-btn${activo ? ' activo' : ''}`}
                      onClick={() => cambiarVistaTarjeta(est.id)}
                    >
                      {est.etiquetaSelector}
                    </button>
                  );
                })}
              </div>
              <p className="cplus__preview-pie">
                Vista previa ilustrativa · Consulta tu progreso real al entrar a tu cuenta
              </p>
            </div>
          </div>
        </section>
      </div>

      <div className="sep-seccion" aria-hidden="true" />

      {/* BLOQUE 2 — BENEFICIOS PRINCIPALES */}
      <div className="banda cplus-banda cplus-banda--beneficios">
        <section id="cplus-beneficios" className="cplus__sec" aria-labelledby="cplus-beneficios-t">
          <div className="sec-head">
            <p className="antetitulo">
              <IconoPlus nombre="tag" size={14} />
              <span>Beneficios reales</span>
            </p>
            <br />
            <h2 id="cplus-beneficios-t" className="titulo">Lo que obtienes con Candy Plus</h2>
            <p className="subtitulo">
              Ventajas reales y automáticas pensadas para tus compras frecuentes en Puebla.
            </p>
          </div>

          <div className="cplus__beneficios">
            {beneficios.map(b => (
              <article key={b.id} className={`cplus-ben cplus-ben--${b.tono}`}>
                <span className={`cplus-ben__ico cplus-ben__ico--${b.tono}`}>
                  <IconoPlus nombre={b.icono} size={22} />
                </span>
                <h3>{b.titulo}</h3>
                <p>{b.descripcion}</p>
              </article>
            ))}
          </div>
        </section>
      </div>

      <div className="sep-seccion" aria-hidden="true" />

      {/* BLOQUE 3 — ESTADOS / NIVELES DE LA MEMBRESÍA */}
      <div className="banda cplus-banda cplus-banda--niveles">
        <section id="cplus-niveles" className="cplus__sec" aria-labelledby="cplus-niveles-t">
          <div className="sec-head">
            <p className="antetitulo">
              <IconoPlus nombre="star" size={14} />
              <span>Tu progreso</span>
            </p>
            <br />
            <h2 id="cplus-niveles-t" className="titulo">Cómo evoluciona tu membresía</h2>
            <p className="subtitulo">
              Desde que creas tu cuenta comienzas a sumar hacia tu credencial Candy Plus habilitada.
            </p>
          </div>

          <div className="cplus__niveles">
            {niveles.map(nv => {
              const esNivelActual =
                Boolean(usuarioActual) &&
                ((nv.esPlus && usuarioActual.es_miembro_plus) ||
                  (!nv.esPlus && !usuarioActual.es_miembro_plus));

              return (
                <article
                  key={nv.id}
                  className={`cplus-nivel${nv.esPlus ? ' cplus-nivel--plus' : ''}${esNivelActual ? ' cplus-nivel--actual' : ''}`}
                >
                  <div className="cplus-nivel__head">
                    <div className="cplus-nivel__top">
                      <span className={`cplus-nivel__pill${nv.esPlus ? ' cplus-nivel__pill--plus' : ''}`}>
                        {nv.distintivo}
                      </span>
                      {esNivelActual && (
                        <span className="cplus-nivel__actual">
                          <span className="cplus-nivel__actual-dot" aria-hidden="true" />
                          <IconoPlus nombre="check" size={12} />
                          <span>Tu nivel actual</span>
                        </span>
                      )}
                    </div>
                    <h3>{nv.titulo}</h3>
                  </div>

                  <div className="cplus-nivel__meta">
                    {nv.esPlus ? (
                      <div className="cplus-nivel__metricas" aria-label={nv.requisito}>
                        <div className="cplus-nivel__metrica">
                          <b>{cfg.plus_min_pedidos} pedidos</b>
                          <span>confirmados en línea</span>
                        </div>
                        <div className="cplus-nivel__metrica">
                          <b>{formatearMXN(cfg.plus_min_monto)} MXN</b>
                          <span>en compras acumuladas</span>
                        </div>
                      </div>
                    ) : (
                      <div className="cplus-nivel__req-box">
                        <IconoPlus nombre="star" size={15} />
                        <span>{nv.requisito}</span>
                      </div>
                    )}
                    <p className="cplus-nivel__desc">{nv.descripcion}</p>
                  </div>

                  <ul className="cplus-nivel__lista">
                    {nv.beneficios.map((item, idx) => (
                      <li key={idx}>
                        <span className={`cplus-nivel__chk${nv.esPlus ? ' cplus-nivel__chk--plus' : ''}`}>
                          <IconoPlus nombre="check" size={13} />
                        </span>
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>
        </section>
      </div>

      <div className="sep-seccion" aria-hidden="true" />

      {/* BLOQUE 4 — CÓMO FUNCIONA (3 PASOS) */}
      <div className="banda cplus-banda cplus-banda--pasos">
        <section id="cplus-pasos" className="cplus__sec" aria-labelledby="cplus-pasos-t">
          <div className="sec-head">
            <p className="antetitulo">
              <IconoPlus nombre="bag" size={14} />
              <span>Sin complicaciones</span>
            </p>
            <br />
            <h2 id="cplus-pasos-t" className="titulo">Cómo funciona en 3 pasos</h2>
            <p className="subtitulo">
              Sin tarjetas físicas que perder ni cupones que recordar. Todo se registra con tu cuenta.
            </p>
          </div>

          <ol className="cplus__pasos">
            {pasos.map(p => (
              <li key={p.numero} className={`cplus-paso cplus-paso--${p.tono}`}>
                <span className="cplus-paso__marca" aria-hidden="true">{p.marcaAgua}</span>
                <div className="cplus-paso__head">
                  <span className={`cplus-paso__ico cplus-paso__ico--${p.tono}`}>
                    <IconoPlus nombre={p.icono} size={22} />
                  </span>
                  <span className={`cplus-paso__num cplus-paso__num--${p.tono}`}>Paso {p.numero}</span>
                </div>
                <h3>{p.titulo}</h3>
                <p>{p.descripcion}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>

      <div className="sep-seccion" aria-hidden="true" />

      {/* BLOQUE 5 — DUDAS RÁPIDAS (MISMO DISEÑO FAQ) */}
      <div className="banda cplus-banda cplus-banda--dudas">
        <section id="cplus-dudas" className="cplus__sec" aria-labelledby="cplus-dudas-t">
          <div className="sec-head">
            <p className="antetitulo">
              <IconoPlus nombre="shield" size={14} />
              <span>Dudas rápidas</span>
            </p>
            <br />
            <h2 id="cplus-dudas-t" className="titulo">Preguntas sobre Candy Plus</h2>
            <p className="subtitulo">
              Todo lo que necesitas saber para empezar a acumular y activar tu tarjeta digital.
            </p>
          </div>

          <div className="cplus__faq">
            {preguntas.map((item, idx) => {
              const abierta = preguntaAbierta === idx;
              const panelId = `cplus-faq-p-${idx}`;
              return (
                <div key={idx} className={`qa${abierta ? ' on' : ''}`}>
                  <button
                    type="button"
                    className="qa__q"
                    aria-expanded={abierta}
                    aria-controls={panelId}
                    onClick={() => setPreguntaAbierta(abierta ? null : idx)}
                  >
                    <span>{item.pregunta}</span>
                    <span className="qa__i" aria-hidden="true">
                      <IconoPlus nombre="plus" size={14} />
                    </span>
                  </button>
                  <div className="qa__a" id={panelId}>
                    <div className="qa__a-in">
                      <p>{item.respuesta}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* BLOQUE 6 — CIERRE / CTA FINAL */}
      <div className="banda cplus-banda cplus-banda--cierre cplus__cierre-banda">
        <section className="cplus__sec cplus__cierre-wrap" aria-labelledby="cplus-cierre-t">
          <div className="cplus__cierre">
            <div className="cplus__cierre-txt">
              <span className="cplus__cierre-eyebrow">
                <IconoPlus nombre="star" size={13} />
                <span>Tu credencial digital</span>
              </span>
              <h2 id="cplus-cierre-t">¿Listo para revisar tu tarjeta Candy Plus?</h2>
              <p>
                Consulta tus pedidos acumulados, tu avance hacia la meta y tus beneficios activos en un solo lugar.
              </p>
            </div>

            <div className="cplus__cierre-btns">
              <button
                type="button"
                className="cplus__btn cplus__btn--primario"
                onClick={manejarClickVerTarjeta}
                disabled={botonDeshabilitado}
              >
                <IconoPlus nombre="card" size={18} />
                <span>{textoBotonTarjeta}</span>
              </button>

              <Link href="/" className="cplus__btn cplus__btn--glass">
                <span>Explorar el catálogo</span>
                <span className="cplus__btn-desliza">
                  <IconoPlus nombre="chevron-right" size={16} />
                </span>
              </Link>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
