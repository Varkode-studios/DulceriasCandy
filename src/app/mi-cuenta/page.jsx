'use client';

/**
 * @module src/app/mi-cuenta/page
 * @description Ruta pública del portal del comprador (`/mi-cuenta`) con soporte dual:
 *
 * 1. **Portal de cuenta del cliente:** cuando no hay parámetros de recuperación, normaliza
 *    `?tab=` o `?sec=` con `normalizarSeccionCuenta` (`src/lib/ecommerce/candyPlusConfig.js`) y
 *    delega en `<TiendaCandy vistaInicial="cuenta" seccionCuentaInicial={...} />` para mostrar
 *    pedidos, Candy Plus, Saldo a Favor, favoritos/listas, direcciones y datos fiscales CFDI 4.0.
 * 2. **Recuperación de contraseña (Supabase Auth):** cuando detecta `?modo=nueva-clave`,
 *    `?type=recovery`, `#type=recovery` o el evento `PASSWORD_RECOVERY`, valida el enlace
 *    (soportando PKCE `code`, OTP `token_hash` y tokens implícitos en el hash), limpia las
 *    credenciales sensibles de la URL, permite definir la nueva contraseña y cierra la sesión
 *    temporal (`supabase.auth.signOut()` + limpieza de `localStorage['candy_sesion_v1']`) para
 *    exigir un inicio de sesión limpio (`RN_03_02` / `RN_S02`). Si el enlace expiró, ofrece
 *    reenviar uno nuevo mediante `supabase.auth.resetPasswordForEmail`.
 *    Visualmente reutiliza el mismo lenguaje de `<dialog id="cuenta">` y checkout en
 *    `src/app/globals.css` (clases `.rec-*`, `.campo`, `.ver-clave`, `.candy-spinner` y
 *    animación de la abejita `cuenta-colgar`).
 */

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import TiendaCandy from '@/components/ecommerce/TiendaCandy';
import { normalizarSeccionCuenta } from '@/lib/ecommerce/candyPlusConfig';

/** Llave de caché local usada por la tienda pública para persistir el perfil del cliente activo. */
const LLAVE_SESION = 'candy_sesion_v1';

/**
 * Botón reutilizable de ojo / ojo tachado para alternar visibilidad de campos de contraseña,
 * alineado visual y semánticamente con el modal de acceso (`<dialog id="cuenta">`).
 *
 * @param {Object} props
 * @param {boolean} props.visible - Indica si el campo asociado muestra texto plano.
 * @param {() => void} props.onToggle - Manejador que alterna el estado de visibilidad.
 * @returns {JSX.Element} Botón accesible con íconos SVG lineales.
 */
function BotonVerClave({ visible, onToggle }) {
  return (
    <button
      type="button"
      className={`ver-clave${visible ? ' ver-clave--visible' : ''}`}
      aria-label={visible ? 'Ocultar contraseña' : 'Ver contraseña'}
      aria-pressed={visible}
      onClick={onToggle}
    >
      <svg className="ver-clave__ico ver-clave__ico--ver" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="12" cy="12" r="3" strokeWidth="1.9" />
      </svg>
      <svg className="ver-clave__ico ver-clave__ico--ocultar" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.77 21.77 0 0 1 5.06-5.94" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-2.16 3.19" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        <line x1="2" y1="2" x2="22" y2="22" strokeWidth="1.9" strokeLinecap="round" />
      </svg>
    </button>
  );
}

/**
 * Contenido interactivo de `/mi-cuenta` que lee `useSearchParams()` y decide entre mostrar
 * el portal de cuenta dentro de `TiendaCandy` o la pantalla dedicada de recuperación de contraseña.
 *
 * @returns {JSX.Element} Vista de `TiendaCandy` en modo cuenta o flujo de restablecimiento de clave.
 */
function MiCuentaContenido() {
  const supabase = useMemo(() => createClient(), []);
  const searchParams = useSearchParams();

  const modoParam = searchParams.get('modo');
  const typeQuery = searchParams.get('type');
  const tabParam = searchParams.get('tab') || searchParams.get('sec');
  const seccionInicial = normalizarSeccionCuenta(tabParam);
  const esRecuperacionPorQuery = modoParam === 'nueva-clave' || typeQuery === 'recovery';

  const [esRecuperacion, setEsRecuperacion] = useState(esRecuperacionPorQuery);
  const [estado, setEstado] = useState('validando'); // 'validando' | 'listo' | 'completado' | 'expirado'
  const [correoCuenta, setCorreoCuenta] = useState('');
  const [motivoExpirado, setMotivoExpirado] = useState('');
  const [correoReenvio, setCorreoReenvio] = useState('');
  const [reenviando, setReenviando] = useState(false);
  const [reenviadoOk, setReenviadoOk] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [formClave, setFormClave] = useState({ nueva: '', confirmar: '' });
  const [verNueva, setVerNueva] = useState(false);
  const [verConf, setVerConf] = useState(false);
  const [guardando, setGuardando] = useState(false);

  // Detecta y procesa enlaces de recuperación de Supabase Auth (PKCE, OTP o hash implícito).
  // Por qué: se usa la bandera `cancelado` para evitar actualizaciones de estado tras un desmontaje
  // y `history.replaceState` para retirar códigos/tokens de la barra de direcciones una vez consumidos.
  useEffect(() => {
    let cancelado = false;

    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelado) return;
      if (event === 'PASSWORD_RECOVERY') {
        setEsRecuperacion(true);
        setEstado('listo');
        setCorreoCuenta(session?.user?.email || '');
      }
    });

    /**
     * Inspecciona query string y fragmento hash al montar la ruta, intercambia el token de
     * recuperación por una sesión válida en Supabase y verifica al usuario autenticado.
     *
     * @returns {Promise<void>}
     */
    async function init() {
      const search = new URLSearchParams(window.location.search);
      const hashRaw = window.location.hash ? window.location.hash.replace(/^#/, '') : '';
      const hash = new URLSearchParams(hashRaw);

      const modoParam = search.get('modo');
      const code = search.get('code');
      const tokenHash = search.get('token_hash');
      const typeQuery = search.get('type');
      const typeHash = hash.get('type');
      const accessToken = hash.get('access_token');
      const refreshToken = hash.get('refresh_token');
      const errorCode = search.get('error_code') || hash.get('error_code');
      const errorDesc = search.get('error_description') || hash.get('error_description');

      const recupera =
        modoParam === 'nueva-clave' ||
        typeQuery === 'recovery' ||
        typeHash === 'recovery';

      if (!recupera) {
        return;
      }

      setEsRecuperacion(true);
      setEstado('validando');

      if (errorCode || errorDesc) {
        setMotivoExpirado('El enlace de recuperación expiró o ya fue utilizado.');
        setEstado('expirado');
        window.history.replaceState({}, '', '/mi-cuenta?modo=nueva-clave');
        return;
      }

      try {
        if (code) {
          await supabase.auth.exchangeCodeForSession(code);
        } else if (tokenHash) {
          await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
        } else if (accessToken && refreshToken) {
          await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
        }
      } catch (err) {
        console.warn('[Recuperacion]:', err);
      }

      // Por qué: elimina `code`, `token_hash` y tokens del historial del navegador inmediatamente
      // después del intercambio para evitar reenvíos accidentales al recargar la página.
      if (code || tokenHash || accessToken) {
        window.history.replaceState({}, '', '/mi-cuenta?modo=nueva-clave');
      }

      if (cancelado) return;
      const { data: userRes } = await supabase.auth.getUser();
      if (cancelado) return;

      if (userRes?.user) {
        setCorreoCuenta(userRes.user.email || '');
        setEstado('listo');
      } else {
        setMotivoExpirado('El enlace expiró o se abrió en un navegador distinto al que usaste para solicitarlo.');
        setEstado('expirado');
      }
    }

    init();
    return () => {
      cancelado = true;
      authSub?.subscription?.unsubscribe();
    };
  }, [supabase]);

  /**
   * Valida la nueva contraseña (mínimo 8 caracteres y confirmación idéntica), la guarda en
   * Supabase Auth y cierra la sesión temporal junto con `candy_sesion_v1` en `localStorage`
   * para obligar al cliente a autenticarse con su nueva clave.
   *
   * @param {React.FormEvent<HTMLFormElement>} e - Evento de envío del formulario de nueva contraseña.
   * @returns {Promise<void>}
   */
  async function guardarNuevaClave(e) {
    e.preventDefault();
    setErrorMsg('');

    if (formClave.nueva.length < 8) {
      setErrorMsg('La contraseña debe tener al menos 8 caracteres.');
      return;
    }
    if (formClave.nueva !== formClave.confirmar) {
      setErrorMsg('Las contraseñas no coinciden.');
      return;
    }

    setGuardando(true);
    const { error } = await supabase.auth.updateUser({ password: formClave.nueva });
    setGuardando(false);

    if (error) {
      setErrorMsg(
        /same password|different from the old/i.test(error.message)
          ? 'Tu nueva contraseña debe ser diferente a la anterior.'
          : error.message
      );
      return;
    }

    await supabase.auth.signOut();
    try { localStorage.removeItem(LLAVE_SESION); } catch (_) {}
    setFormClave({ nueva: '', confirmar: '' });
    setEstado('completado');
  }

  /**
   * Envía un nuevo correo de recuperación cuando el enlace original expiró o falló la validación PKCE.
   *
   * @param {React.FormEvent<HTMLFormElement>} e - Evento de envío del formulario de reenvío.
   * @returns {Promise<void>}
   */
  async function reenviarEnlace(e) {
    e.preventDefault();
    const correoLimpio = correoReenvio.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correoLimpio)) {
      setErrorMsg('Escribe un correo válido.');
      return;
    }

    setErrorMsg('');
    setReenviando(true);
    const { error } = await supabase.auth.resetPasswordForEmail(correoLimpio, {
      redirectTo: `${window.location.origin}/mi-cuenta?modo=nueva-clave`
    });
    setReenviando(false);

    if (error) {
      setErrorMsg(error.message);
      return;
    }
    setReenviadoOk(true);
  }

  if (!esRecuperacion && !esRecuperacionPorQuery) {
    return <TiendaCandy vistaInicial="cuenta" seccionCuentaInicial={seccionInicial} />;
  }

  const largoOk = formClave.nueva.length >= 8;
  const coincideOk = formClave.nueva.length > 0 && formClave.nueva === formClave.confirmar;

  return (
    <div className="rec-pagina">
      {/* ENCABEZADO ROSA OFICIAL DE LA TIENDA */}
      <header className="head">
        <div className="head__in" style={{ justifyContent: 'space-between' }}>
          <Link href="/" className="logo" aria-label="Dulcerías Candy">
            <img
              src="/img/LOGO%20CANDY.png"
              alt="Dulcerías Candy"
              onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
            />
          </Link>
          <Link href="/?cuenta=entrar" className="btn btn--amarillo btn--sm">
            Iniciar sesión
          </Link>
        </div>
      </header>

      <main className="rec-wrap">
        <section className="rec-shell">
          <aside className="rec-side">
            <img
              className="rec-side__logo"
              src="/img/LOGO%20CANDY.png"
              alt="Dulcerías Candy"
              onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
            />
            <div className="rec-side__copy">
              <h2 className="rec-side__lema">
                Recupera tu acceso <span>en segundos</span>
              </h2>
              <p className="rec-side__desc">
                Actualiza tu contraseña para volver a consultar tus pedidos, tu código QR y tu Saldo a Favor.
              </p>
            </div>
            <ul className="rec-side__lista">
              <li>
                <span className="rec-side__ico" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <rect x="4" y="11" width="16" height="10" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M8 11V7a4 4 0 0 1 8 0v4" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
                <span>Mínimo 8 caracteres</span>
              </li>
              <li>
                <span className="rec-side__ico" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    <polyline points="9 12 11 14 15 10" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
                <span>Tu historial sigue intacto</span>
              </li>
            </ul>
          </aside>

          <div className="rec-main">
            <div key={estado} className="rec-estado">
              {estado === 'validando' && (
                <div className="rec-validando" role="status" aria-live="polite">
                  <div className="candy-spinner" aria-hidden="true" />
                  <p className="rec-validando__t">Validando enlace de seguridad…</p>
                  <p className="rec-validando__sub">Un momento, estamos verificando tu solicitud.</p>
                </div>
              )}

              {estado === 'listo' && (
                <>
                  <h1 className="rec-titulo">Ingresa tu nueva contraseña</h1>
                  {correoCuenta ? (
                    <div className="rec-cuenta-pill">
                      <span className="rec-cuenta-pill__ico" aria-hidden="true">
                        <svg viewBox="0 0 24 24">
                          <rect x="3" y="5" width="18" height="14" rx="2.5" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                          <polyline points="3 7 12 13 21 7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </span>
                      <span className="rec-cuenta-pill__txt">
                        Cuenta: <b>{correoCuenta}</b>
                      </span>
                    </div>
                  ) : (
                    <p className="rec-sub">Elige una contraseña nueva para tu cuenta.</p>
                  )}

                  {errorMsg && (
                    <div className="rec-alerta" role="alert">
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" strokeWidth="1.9" />
                        <line x1="12" y1="8" x2="12" y2="12" strokeWidth="1.9" strokeLinecap="round" />
                        <line x1="12" y1="16" x2="12.01" y2="16" strokeWidth="2.2" strokeLinecap="round" />
                      </svg>
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  <form className="rec-form" onSubmit={guardarNuevaClave} noValidate>
                    <div className="campo">
                      <label htmlFor="rn1">Nueva contraseña</label>
                      <div className="campo__in campo__clave">
                        <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                          <rect x="4" y="11" width="16" height="10" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                          <path d="M8 11V7a4 4 0 0 1 8 0v4" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        <input
                          id="rn1"
                          type={verNueva ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          placeholder="Mínimo 8 caracteres"
                          value={formClave.nueva}
                          onChange={e => setFormClave({ ...formClave, nueva: e.target.value })}
                        />
                        <BotonVerClave visible={verNueva} onToggle={() => setVerNueva(v => !v)} />
                      </div>
                    </div>

                    <div className="campo">
                      <label htmlFor="rn2">Confirmar contraseña</label>
                      <div className="campo__in campo__clave">
                        <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                          <rect x="4" y="11" width="16" height="10" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                          <path d="M8 11V7a4 4 0 0 1 8 0v4" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        <input
                          id="rn2"
                          type={verConf ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          placeholder="Repite tu contraseña"
                          value={formClave.confirmar}
                          onChange={e => setFormClave({ ...formClave, confirmar: e.target.value })}
                        />
                        <BotonVerClave visible={verConf} onToggle={() => setVerConf(v => !v)} />
                      </div>
                    </div>

                    <div className="rec-reqs" aria-live="polite">
                      <div className={`rec-req${largoOk ? ' rec-req--ok' : ''}`}>
                        <span className="rec-req__ico" aria-hidden="true">
                          {largoOk ? (
                            <svg viewBox="0 0 24 24">
                              <polyline points="20 6 9 17 4 12" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          ) : (
                            <svg viewBox="0 0 24 24">
                              <circle cx="12" cy="12" r="4" strokeWidth="2.4" />
                            </svg>
                          )}
                        </span>
                        <span>Al menos 8 caracteres</span>
                      </div>
                      <div className={`rec-req${coincideOk ? ' rec-req--ok' : ''}`}>
                        <span className="rec-req__ico" aria-hidden="true">
                          {coincideOk ? (
                            <svg viewBox="0 0 24 24">
                              <polyline points="20 6 9 17 4 12" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          ) : (
                            <svg viewBox="0 0 24 24">
                              <circle cx="12" cy="12" r="4" strokeWidth="2.4" />
                            </svg>
                          )}
                        </span>
                        <span>Ambas contraseñas coinciden</span>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={guardando || !largoOk || !coincideOk}
                      className="rec-cta"
                    >
                      {guardando ? (
                        <>
                          <span className="giro" aria-hidden="true" />
                          <span>Guardando…</span>
                        </>
                      ) : (
                        <span>Guardar nueva contraseña</span>
                      )}
                    </button>
                  </form>
                </>
              )}

              {estado === 'completado' && (
                <div>
                  <div className="rec-emblema rec-emblema--ok" aria-hidden="true">
                    <svg viewBox="0 0 24 24">
                      <polyline points="20 6 9 17 4 12" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </div>
                  <h1 className="rec-titulo">¡Contraseña actualizada!</h1>
                  <p className="rec-sub">
                    Tu nueva contraseña quedó guardada. Regresa a la tienda para iniciar sesión nuevamente.
                  </p>
                  <Link href="/?cuenta=entrar" className="rec-cta">
                    <span>Regresar a la página para iniciar sesión</span>
                    <svg className="rec-cta__ico" viewBox="0 0 24 24" aria-hidden="true">
                      <polyline points="9 18 15 12 9 6" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </Link>
                </div>
              )}

              {estado === 'expirado' && (
                <div>
                  <div className="rec-emblema rec-emblema--alerta" aria-hidden="true">
                    <svg viewBox="0 0 24 24">
                      <circle cx="12" cy="12" r="9.5" strokeWidth="2" />
                      <polyline points="12 7.5 12 12.5 15 14.5" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </div>
                  <h1 className="rec-titulo">Enlace expirado</h1>
                  <p className="rec-sub">{motivoExpirado}</p>

                  {errorMsg && !reenviadoOk && (
                    <div className="rec-alerta" role="alert">
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" strokeWidth="1.9" />
                        <line x1="12" y1="8" x2="12" y2="12" strokeWidth="1.9" strokeLinecap="round" />
                        <line x1="12" y1="16" x2="12.01" y2="16" strokeWidth="2.2" strokeLinecap="round" />
                      </svg>
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  {reenviadoOk ? (
                    <div>
                      <div className="rec-ok-box" role="status">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" strokeWidth="2" />
                          <polyline points="8.5 12.5 11 15 16 9.5" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        <span>
                          Te enviamos un enlace nuevo a <b>{correoReenvio}</b>. Ábrelo desde este mismo navegador.
                        </span>
                      </div>
                      <Link href="/?cuenta=entrar" className="rec-cta">
                        <span>Volver a la tienda</span>
                        <svg className="rec-cta__ico" viewBox="0 0 24 24" aria-hidden="true">
                          <polyline points="9 18 15 12 9 6" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </Link>
                    </div>
                  ) : (
                    <form className="rec-form" onSubmit={reenviarEnlace} noValidate>
                      <div className="campo">
                        <label htmlFor="rec-correo">Correo electrónico</label>
                        <div className="campo__in">
                          <svg className="campo__ico" viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="3" y="5" width="18" height="14" rx="2.5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                            <polyline points="3 7 12 13 21 7" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                          <input
                            id="rec-correo"
                            type="email"
                            autoComplete="email"
                            inputMode="email"
                            required
                            placeholder="tucorreo@ejemplo.com"
                            value={correoReenvio}
                            onChange={e => setCorreoReenvio(e.target.value)}
                          />
                        </div>
                      </div>
                      <button type="submit" disabled={reenviando} className="rec-cta">
                        {reenviando ? (
                          <>
                            <span className="giro" aria-hidden="true" />
                            <span>Enviando…</span>
                          </>
                        ) : (
                          <span>Enviar nuevo enlace</span>
                        )}
                      </button>
                    </form>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

/**
 * Página `/mi-cuenta` envuelta en `<Suspense>`.
 * Por qué: Next.js App Router exige un límite `Suspense` alrededor de componentes cliente
 * que invocan `useSearchParams()` para permitir el prerenderizado estático sin errores de build.
 *
 * @returns {JSX.Element} Límite `Suspense` con fallback corporativo y `MiCuentaContenido`.
 */
export default function MiCuentaPage() {
  return (
    <Suspense
      fallback={
        <div className="cplus-loading" role="status" aria-live="polite">
          <div className="candy-spinner" aria-hidden="true" />
          <p>Cargando tu cuenta...</p>
        </div>
      }
    >
      <MiCuentaContenido />
    </Suspense>
  );
}