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
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: '#FDF8FC' }}>
      <style>{`
        .rec-shell {
          max-width: 880px;
          margin: 34px auto 56px;
          background: #FFFFFF;
          border: 1px solid #ECE0F3;
          border-radius: 24px;
          overflow: hidden;
          display: grid;
          grid-template-columns: 350px 1fr;
          box-shadow: 0 22px 50px rgba(60, 16, 83, 0.14);
        }
        @media (max-width: 780px) {
          .rec-shell { grid-template-columns: 1fr; margin: 18px; }
        }
        .rec-side {
          position: relative;
          overflow: hidden;
          padding: 36px 28px;
          color: #FFFFFF;
          background:
            radial-gradient(rgba(255, 255, 255, 0.14) 1.5px, transparent 1.5px) 0 0 / 20px 20px,
            linear-gradient(155deg, #2D0940 0%, #6A167B 55%, #EC008C 100%);
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 22px;
        }
        .rec-main { padding: 38px 34px; display: flex; flex-direction: column; justify-content: center; }
        .rec-input {
          width: 100%;
          box-sizing: border-box;
          border: 1.5px solid #DFD3EA;
          border-radius: 11px;
          padding: 11px 68px 11px 13px;
          font-size: 14px;
          outline: none;
        }
        .rec-input:focus { border-color: #EC008C; box-shadow: 0 0 0 4px rgba(236, 0, 140, 0.12); }
        .rec-toggle {
          position: absolute;
          right: 8px;
          border: none;
          background: #F5EFFA;
          color: #3C1053;
          font-size: 11.5px;
          font-weight: 700;
          padding: 5px 10px;
          border-radius: 8px;
          cursor: pointer;
        }
        .rec-check-svg {
          width: 34px !important;
          height: 34px !important;
          fill: none !important;
          stroke: #00A650 !important;
        }
      `}</style>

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

      <main style={{ flex: 1, padding: '0 16px' }}>
        <section className="rec-shell">
          <aside className="rec-side">
            <img
              src="/img/LOGO%20CANDY.png"
              alt="Dulcerías Candy"
              style={{ height: 54, width: 'auto', objectFit: 'contain', alignSelf: 'flex-start' }}
              onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
            />
            <div>
              <h2 style={{ margin: '0 0 10px', fontSize: 25, fontWeight: 900, lineHeight: 1.2 }}>
                Recupera tu acceso <span style={{ color: '#FEDD00' }}>en segundos</span>
              </h2>
              <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: 'rgba(255,255,255,0.9)' }}>
                Actualiza tu contraseña para volver a consultar tus pedidos, tu código QR y tu Saldo a Favor.
              </p>
            </div>
            <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.9)', display: 'grid', gap: 6 }}>
              <span>✓ Mínimo 8 caracteres</span>
              <span>✓ Tu historial sigue intacto</span>
            </div>
          </aside>

          <div className="rec-main">
            {estado === 'validando' && (
              <p style={{ textAlign: 'center', color: '#665B73', fontWeight: 700 }}>Validando enlace de seguridad...</p>
            )}

            {estado === 'listo' && (
              <>
                <h1 style={{ margin: '0 0 6px', fontSize: 23, fontWeight: 900 }}>Ingresa tu nueva contraseña</h1>
                <p style={{ margin: '0 0 18px', fontSize: 13.5, color: '#665B73' }}>
                  {correoCuenta ? `Cuenta: ${correoCuenta}` : 'Elige una contraseña nueva para tu cuenta.'}
                </p>

                {errorMsg && (
                  <div style={{ background: '#FFF3F1', border: '1px solid #F5C2B8', color: '#B42318', padding: '10px 13px', borderRadius: 10, fontSize: 12.5, fontWeight: 600, marginBottom: 14 }}>
                    {errorMsg}
                  </div>
                )}

                <form onSubmit={guardarNuevaClave} style={{ display: 'grid', gap: 14 }}>
                  <div>
                    <label htmlFor="rn1" style={{ display: 'block', fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>Nueva contraseña</label>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <input
                        id="rn1"
                        type={verNueva ? 'text' : 'password'}
                        required
                        className="rec-input"
                        placeholder="Mínimo 8 caracteres"
                        value={formClave.nueva}
                        onChange={e => setFormClave({ ...formClave, nueva: e.target.value })}
                      />
                      <button type="button" className="rec-toggle" onClick={() => setVerNueva(v => !v)}>
                        {verNueva ? 'Ocultar' : 'Ver'}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="rn2" style={{ display: 'block', fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>Confirmar contraseña</label>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <input
                        id="rn2"
                        type={verConf ? 'text' : 'password'}
                        required
                        className="rec-input"
                        placeholder="Repite tu contraseña"
                        value={formClave.confirmar}
                        onChange={e => setFormClave({ ...formClave, confirmar: e.target.value })}
                      />
                      <button type="button" className="rec-toggle" onClick={() => setVerConf(v => !v)}>
                        {verConf ? 'Ocultar' : 'Ver'}
                      </button>
                    </div>
                  </div>

                  <div style={{ background: '#FAF7FC', border: '1px solid #ECE3F4', borderRadius: 11, padding: '10px 13px', fontSize: 12.5, display: 'grid', gap: 5 }}>
                    <span style={{ color: largoOk ? '#007A3B' : '#776C84', fontWeight: 600 }}>{largoOk ? '✓' : '○'} Al menos 8 caracteres</span>
                    <span style={{ color: coincideOk ? '#007A3B' : '#776C84', fontWeight: 600 }}>{coincideOk ? '✓' : '○'} Ambas contraseñas coinciden</span>
                  </div>

                  <button type="submit" disabled={guardando || !largoOk || !coincideOk} className="btn btn--primario btn--bloque">
                    {guardando ? 'Guardando...' : 'Guardar nueva contraseña'}
                  </button>
                </form>
              </>
            )}

            {estado === 'completado' && (
              <div>
                <div style={{ width: 64, height: 64, borderRadius: 18, background: '#E8F9F0', border: '1.5px solid #9ADBB8', display: 'grid', placeItems: 'center', marginBottom: 16 }}>
                  <svg className="rec-check-svg" viewBox="0 0 24 24" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </div>
                <h1 style={{ margin: '0 0 8px', fontSize: 23, fontWeight: 900 }}>¡Contraseña actualizada!</h1>
                <p style={{ margin: '0 0 20px', fontSize: 13.5, color: '#665B73', lineHeight: 1.5 }}>
                  Tu nueva contraseña quedó guardada. Regresa a la tienda para iniciar sesión nuevamente.
                </p>
                <Link href="/?cuenta=entrar" className="btn btn--primario btn--bloque">
                  Regresar a la página para iniciar sesión
                </Link>
              </div>
            )}

            {estado === 'expirado' && (
              <div>
                <h1 style={{ margin: '0 0 8px', fontSize: 23, fontWeight: 900 }}>Enlace expirado</h1>
                <p style={{ margin: '0 0 18px', fontSize: 13.5, color: '#665B73', lineHeight: 1.5 }}>{motivoExpirado}</p>

                {reenviadoOk ? (
                  <div style={{ display: 'grid', gap: 14 }}>
                    <div style={{ background: '#EEFBF4', border: '1px solid #B7E4C7', color: '#006B33', padding: '12px 14px', borderRadius: 11, fontSize: 13, fontWeight: 600 }}>
                      Te enviamos un enlace nuevo a <b>{correoReenvio}</b>. Ábrelo desde este mismo navegador.
                    </div>
                    <Link href="/?cuenta=entrar" className="btn btn--primario btn--bloque">
                      Volver a la tienda
                    </Link>
                  </div>
                ) : (
                  <form onSubmit={reenviarEnlace} style={{ display: 'grid', gap: 12 }}>
                    <input
                      type="email"
                      required
                      className="rec-input"
                      style={{ paddingRight: 13 }}
                      placeholder="tucorreo@ejemplo.com"
                      value={correoReenvio}
                      onChange={e => setCorreoReenvio(e.target.value)}
                    />
                    <button type="submit" disabled={reenviando} className="btn btn--primario btn--bloque">
                      {reenviando ? 'Enviando...' : 'Enviar nuevo enlace'}
                    </button>
                  </form>
                )}
              </div>
            )}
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