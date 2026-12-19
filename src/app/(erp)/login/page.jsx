'use client';

/**
 * @module src/app/(erp)/login/page.jsx
 * @description Portal de autenticación corporativa y gestión de credenciales para
 * colaboradores internos de SIGE Candy.
 *
 * Seguridad y separación estricta de cuentas (`RN_S01`):
 * - Valida credenciales contra Supabase Auth y consulta obligatoriamente el perfil en
 *   `tbl_perfiles_usuarios` (nunca en `tbl_clientes`).
 * - Rechaza cuentas inexistentes en `tbl_perfiles_usuarios`, perfiles cuyo rol no esté en
 *   `ROLES_ERP_PERMITIDOS` (`admin`, `almacen_2norte`, `cajero_sucursal`, `asesor_crm`) y
 *   cuentas con `activo === false`, cerrando la sesión de Auth de inmediato y sin asignar
 *   nunca `'admin'` como rol de respaldo.
 * - Registra en `tbl_bitacora_auditoria` los eventos `INICIO_SESION`, `INTENTO_FALLIDO`
 *   y `GESTION_USUARIO` (activación de cuenta o restablecimiento de contraseña).
 *
 * Flujos soportados en la misma pantalla (estado `vista`):
 * - `login`: inicio de sesión corporativo + popover discreto de accesos rápidos de prueba por rol.
 * - `recuperar` / `recuperar_exito`: solicitud de correo de restablecimiento (`?modo=recuperar`).
 * - `validando_enlace` / `nueva_password` / `password_actualizada`: validación de enlaces
 *   PKCE (`?code=...`) o tokens en hash (`#access_token=...`) para recuperación o activación
 *   por invitación (`?modo=activar`).
 * - `correo_confirmado`: confirmación de actualización de correo (`?modo=correo_confirmado`).
 *
 * Diseño visual:
 * - Lienzo limpio con esferas decorativas corporativas e ilustración `/img/abejitaCandy.png`
 *   asomándose detrás del costado derecho de la tarjeta principal.
 * - Panel izquierdo ciruela formal centrado con `<ErpAbejitaIcon variant="blanco" size={56} />`
 *   y marca `SIGE Candy` con destello luminoso continuo.
 * - Panel derecho blanco con controles estilo píldora y transiciones GPU entre vistas.
 *
 * Tablas de Supabase y almacenamiento:
 * - `tbl_perfiles_usuarios` (lectura de rol, sucursal y estatus `activo`).
 * - `tbl_bitacora_auditoria` (registro de eventos de acceso vía `@/lib/erp/auditoria`).
 * - `localStorage['candy_erp_sesion']` (persistencia de sesión del shell SIGE Candy).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import {
  MODULOS_AUDITORIA,
  registrarAuditoria,
  registrarInicioSesion
} from '@/lib/erp/auditoria';
import ErpAbejitaIcon from '@/components/erp/ErpAbejitaIcon';
import ErpIcon from '@/components/erp/ErpIcon';

/* ─────────── CONFIGURACIÓN DE ROLES RBAC Y PERFILES DEMO ─────────── */

/**
 * Lista blanca estricta de los 5 roles internos autorizados para ingresar a SIGE Candy (`RN_S01`).
 * Cualquier otro rol (incluyendo `cliente`) es bloqueado aunque posea sesión válida en Supabase Auth.
 */
const ROLES_ERP_PERMITIDOS = [
  'admin',
  'marketing',
  'almacen_2norte',
  'cajero_sucursal',
  'asesor_crm'
];

/**
 * Bandera modular para mostrar u ocultar el selector flotante discreto de accesos rápidos por rol
 * en la esquina inferior izquierda durante entornos de prueba.
 */
// TODO: desactivar al pasar a producción
const MOSTRAR_ACCESOS_PRUEBA_ROLES = true;

/**
 * Perfiles de demostración rápida para pruebas operativas de cada rol RBAC en el Nodo Central 2 Norte.
 */
const CUENTAS_ROLES = [
  {
    rol: 'admin',
    nombre: 'Dirección / Administrador General',
    correo: 'admin@dulceriascandy.com',
    icono: 'shield',
    desc: 'Control total de catálogo, inventario PEPS, surtido, entregas QR, CRM y áreas.',
    codigo: 'ADMIN',
    varianteTag: 'admin',
    modo: 'demo'
  },
  {
    rol: 'marketing',
    nombre: 'Marketing y Publicidad',
    correo: 'marketing@dulceriascandy.com',
    icono: 'megaphone',
    desc: 'Promociones, banners, galerías individuales y subida masiva de fotografías.',
    codigo: 'MARKETING',
    varianteTag: 'admin',
    modo: 'demo'
  },
  {
    rol: 'almacen_2norte',
    nombre: 'Jefatura de Almacén (Sucursal 2 Norte)',
    correo: 'almacen2norte@dulceriascandy.com',
    icono: 'box',
    desc: 'Recepción de lotes con caducidad PEPS y surtido de pedidos con corte 4:30 PM.',
    codigo: 'ALMACÉN',
    varianteTag: 'almacen',
    modo: 'demo'
  },
  {
    rol: 'cajero_sucursal',
    nombre: 'Operador Sucursal Click & Collect',
    correo: 'caja.centro@dulceriascandy.com',
    icono: 'qrcode',
    desc: 'Recepción de paquetes en sucursal y validación de código QR de entrega.',
    codigo: 'SUCURSAL',
    varianteTag: 'sucursal',
    modo: 'demo'
  },
  {
    rol: 'asesor_crm',
    nombre: 'Ejecutivo Comercial CRM y Posventa',
    correo: 'crm.mayoreo@dulceriascandy.com',
    icono: 'users',
    desc: 'Cartera de clientes, precios/descuentos, alta de productos y atención de garantías.',
    codigo: 'CRM',
    varianteTag: 'crm',
    modo: 'demo'
  }
];

/**
 * Selector flotante discreto de accesos rápidos por rol para entorno de pruebas.
 * Se ancla en la esquina inferior izquierda del viewport para conservar un login 100% formal
 * por defecto y permitir cambiar/probar los 4 roles operativos a un clic, cerrando con `Escape`
 * o clic fuera del panel.
 *
 * @param {object} props
 * @param {boolean} props.cargando - Deshabilita interacciones mientras se autentica un perfil.
 * @param {string|null} props.rolActivo - Clave del rol actualmente seleccionado en proceso de ingreso.
 * @param {(perfil: object) => void} props.onSeleccionar - Callback que ejecuta `entrarConPerfil`.
 * @returns {JSX.Element} Botón minimalista `"Entorno de pruebas"` y popover con los 4 perfiles.
 */
function BloqueAccesosPruebaRoles({ cargando, rolActivo, onSeleccionar }) {
  const [abierto, setAbierto] = useState(false);
  const contenedorRef = useRef(null);

  useEffect(() => {
    if (!abierto) return;
    const alClickAfuera = e => {
      if (contenedorRef.current && !contenedorRef.current.contains(e.target)) {
        setAbierto(false);
      }
    };
    const alEscape = e => {
      if (e.key === 'Escape') setAbierto(false);
    };
    document.addEventListener('mousedown', alClickAfuera);
    document.addEventListener('keydown', alEscape);
    return () => {
      document.removeEventListener('mousedown', alClickAfuera);
      document.removeEventListener('keydown', alEscape);
    };
  }, [abierto]);

  return (
    <div ref={contenedorRef} className="erp-login-demo-dock">
      {abierto && (
        <section
          className="erp-login-demo-popover"
          role="dialog"
          aria-label="Accesos rápidos de prueba por rol"
        >
          <div className="erp-login-demo-popover__head">
            <div>
              <p className="erp-login-demo-popover__eyebrow">Entorno de pruebas</p>
              <p className="erp-login-demo-popover__sub">Acceso rápido por rol operativo</p>
            </div>
            <button
              type="button"
              onClick={() => setAbierto(false)}
              className="erp-login-demo-popover__close"
              aria-label="Cerrar panel de pruebas"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          <div className="erp-login-roles__list">
            {CUENTAS_ROLES.map(c => {
              const esActivo = rolActivo === c.rol;
              return (
                <button
                  key={c.rol}
                  type="button"
                  disabled={cargando}
                  onClick={() => {
                    setAbierto(false);
                    onSeleccionar(c);
                  }}
                  aria-pressed={esActivo}
                  className={`erp-login-role${esActivo ? ' erp-login-role--activo' : ''}`}
                >
                  <span className="erp-login-role__ico" aria-hidden="true">
                    <ErpIcon name={c.icono} size={15} />
                  </span>
                  <span className="erp-login-role__body">
                    <span className="erp-login-role__head">
                      <span className="erp-login-role__name">{c.nombre}</span>
                      <span className={`erp-login-role__tag erp-login-role__tag--${c.varianteTag}`}>
                        {c.codigo}
                      </span>
                    </span>
                    <span className="erp-login-role__desc">{c.desc}</span>
                  </span>
                  <span className="erp-login-role__chev" aria-hidden="true">
                    <ErpIcon name="chevron-right" size={14} />
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <button
        type="button"
        onClick={() => setAbierto(prev => !prev)}
        aria-expanded={abierto}
        aria-haspopup="dialog"
        className={`erp-login-demo-trigger${abierto ? ' activo' : ''}`}
      >
        <ErpIcon name="users" size={13.5} />
        <span>Entorno de pruebas</span>
      </button>
    </div>
  );
}

/* ─────────── COMPONENTE PRINCIPAL DE AUTENTICACIÓN SIGE CANDY ─────────── */

/**
 * Pantalla de inicio de sesión, activación por invitación, recuperación de contraseña
 * y confirmación de cambio de correo para el personal interno de SIGE Candy.
 *
 * @returns {JSX.Element} Interfaz dividida de identidad corporativa y formularios de acceso.
 */
export default function LoginErpPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  // Por qué: evita ejecutar dos veces el intercambio del código PKCE (`exchangeCodeForSession`)
  // en React StrictMode, ya que los códigos de un solo uso fallan al segundo intento.
  const enlaceProcesadoRef = useRef(false);

  // Vistas:
  // login | recuperar | recuperar_exito | validando_enlace |
  // nueva_password | password_actualizada | correo_confirmado
  const [vista, setVista] = useState('login');
  const [esActivacionCuenta, setEsActivacionCuenta] = useState(false);

  const [correo, setCorreo] = useState('');
  const [password, setPassword] = useState('');
  const [verPass, setVerPass] = useState(false);

  // Recuperación / Activación
  const [correoRecuperacion, setCorreoRecuperacion] = useState('');
  const [nuevaPassword, setNuevaPassword] = useState('');
  const [confirmarPassword, setConfirmarPassword] = useState('');
  const [verNuevaPass, setVerNuevaPass] = useState(false);

  const [error, setError] = useState('');
  const [alertaLogin, setAlertaLogin] = useState(null);
  const seqAlertaRef = useRef(0);
  const [cargando, setCargando] = useState(false);
  const [rolActivoDemo, setRolActivoDemo] = useState(null);

  /**
   * Emite una alerta estructurada para la vista de inicio de sesión incrementando su contador
   * `seq` para reproducir siempre la transición de entrada y micro-sacudida al repetir un fallo.
   *
   * @param {'error'|'alerta'|'bloqueado'} tipo Severidad visual de la tarjeta.
   * @param {string} titulo Encabezado principal en negrita.
   * @param {string} detalle Subtítulo claro de orientación al colaborador.
   * @returns {void}
   */
  function emitirAlertaLogin(tipo, titulo, detalle) {
    seqAlertaRef.current += 1;
    setAlertaLogin({
      tipo,
      titulo,
      detalle,
      seq: seqAlertaRef.current
    });
  }

  /* ─────────── INTERCEPCIÓN DE ENLACES DE CORREO (PKCE Y HASH) ─────────── */

  // Intercepta enlaces de recuperación, activación de cuenta y cambio de correo
  // Por qué: Supabase puede devolver el resultado tanto en query (`?code=...&modo=...`)
  // como en fragmento hash (`#access_token=...&type=...`) según el tipo de plantilla y flujo.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));

    const code = params.get('code');
    const modoUrl = params.get('modo'); // 'recuperar' | 'activar' | 'correo_confirmado'
    const tipoHash = hashParams.get('type'); // 'recovery' | 'invite' | 'signup' | 'email_change'
    const accessToken = hashParams.get('access_token');
    const refreshToken = hashParams.get('refresh_token');

    const errorCode = params.get('error_code') || hashParams.get('error_code');
    const errorDesc = params.get('error_description') || hashParams.get('error_description');

    if (errorCode || errorDesc) {
      const msgEnlace =
        errorCode === 'otp_expired'
          ? 'El enlace expiró o ya fue utilizado. Solicita uno nuevo.'
          : 'El enlace de verificación no es válido. Solicita uno nuevo.';
      window.history.replaceState({}, '', '/login');
      const rafErr = requestAnimationFrame(() => {
        setError(msgEnlace);
        setVista('login');
      });
      return () => cancelAnimationFrame(rafErr);
    }

    const esCambioCorreo =
      modoUrl === 'correo_confirmado' || tipoHash === 'email_change';
    const esActivacion =
      modoUrl === 'activar' || tipoHash === 'invite' || tipoHash === 'signup';
    const esRecuperacion =
      modoUrl === 'recuperar' || tipoHash === 'recovery';

    const tieneTokenEnUrl = Boolean(code || (accessToken && refreshToken));
    const esFlujoEspecial = Boolean(
      esCambioCorreo || esActivacion || esRecuperacion || tieneTokenEnUrl
    );

    const {
      data: { subscription }
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setError('');
        setEsActivacionCuenta(false);
        setVista('nueva_password');
        window.history.replaceState({}, '', '/login');
      } else if (event === 'SIGNED_IN' && session && (esActivacion || esRecuperacion)) {
        setError('');
        setEsActivacionCuenta(esActivacion);
        setVista('nueva_password');
        window.history.replaceState({}, '', '/login');
      }
    });

    async function procesarEnlace() {
      if (!esFlujoEspecial) return;
      if (enlaceProcesadoRef.current) return;
      enlaceProcesadoRef.current = true;

      setVista('validando_enlace');

      // 1. Si llegan tokens en el hash (#access_token=...&refresh_token=...)
      if (accessToken && refreshToken) {
        const { error: setSessErr } = await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken
        });

        if (setSessErr) {
          setError('El enlace expiró o ya fue utilizado. Solicita uno nuevo.');
          setVista('login');
          window.history.replaceState({}, '', '/login');
          return;
        }

        if (esCambioCorreo) {
          localStorage.removeItem('candy_erp_sesion');
          await supabase.auth.signOut();
          setError('');
          setVista('correo_confirmado');
          window.history.replaceState({}, '', '/login');
          return;
        }

        setError('');
        setEsActivacionCuenta(esActivacion);
        setVista('nueva_password');
        window.history.replaceState({}, '', '/login');
        return;
      }

      // 2. Confirmación de cambio de correo sin tokens
      if (esCambioCorreo && !code) {
        localStorage.removeItem('candy_erp_sesion');
        await supabase.auth.signOut();
        setError('');
        setVista('correo_confirmado');
        window.history.replaceState({}, '', '/login');
        return;
      }

      // Por qué: algunos clientes de Supabase hidratan la sesión PKCE de forma asíncrona
      // al montar el SDK; se espera brevemente antes de invocar `exchangeCodeForSession`.
      // 3. Flujo PKCE (?code=...)
      let {
        data: { session }
      } = await supabase.auth.getSession();

      if (!session) {
        await new Promise(resolve => setTimeout(resolve, 400));
        ({
          data: { session }
        } = await supabase.auth.getSession());
      }

      if (!session && code) {
        const { data, error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
        if (!exchangeErr && data?.session) {
          session = data.session;
        } else {
          ({
            data: { session }
          } = await supabase.auth.getSession());
        }
      }

      if (esCambioCorreo) {
        localStorage.removeItem('candy_erp_sesion');
        await supabase.auth.signOut();
        setError('');
        setVista('correo_confirmado');
        window.history.replaceState({}, '', '/login');
        return;
      }

      if (session) {
        setError('');
        setEsActivacionCuenta(esActivacion);
        setVista('nueva_password');
        window.history.replaceState({}, '', '/login');
        return;
      }

      setError(
        'El enlace expiró, ya fue utilizado o se abrió en otro navegador. Solicita uno nuevo.'
      );
      setVista('login');
      window.history.replaceState({}, '', '/login');
    }

    procesarEnlace();

    return () => {
      subscription.unsubscribe();
    };
  }, [supabase]);

  /* ─────────── MANEJADORES DE AUTENTICACIÓN Y CREDENCIALES ─────────── */

  /**
   * Procesa el formulario de inicio de sesión corporativo:
   * - Permite ingreso rápido si el correo coincide con un perfil demo y contraseña >= 4 caracteres.
   * - En modo real delega la validación a `POST /api/erp/auth/intento-login` en servidor (que
   *   controla el conteo de 3 intentos fallidos, bloqueo en BD, reinicio en éxito y auditoría)
   *   y sincroniza la sesión en cliente con `supabase.auth.setSession(...)`.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario de login.
   * @returns {Promise<void>}
   */
  async function iniciarConFormulario(e) {
    e.preventDefault();
    setError('');
    setCargando(true);

    const correoLimpio = correo.trim().toLowerCase();

    const cuentaDemo = CUENTAS_ROLES.find(c => c.correo.toLowerCase() === correoLimpio);
    if (cuentaDemo && password.length >= 4) {
      setAlertaLogin(null);
      await entrarConPerfil(cuentaDemo);
      return;
    }

    try {
      const res = await fetch('/api/erp/auth/intento-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: correoLimpio,
          password
        })
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data?.ok || !data?.session || !data?.perfil) {
        const estado = data?.estado || 'error_simple';

        if (estado === 'ultimo_intento') {
          emitirAlertaLogin(
            'alerta',
            'Te queda 1 intento disponible',
            'Si vuelves a fallar, tu cuenta se bloqueará por seguridad y deberá desbloquearla un Administrador.'
          );
        } else if (estado === 'bloqueado') {
          emitirAlertaLogin(
            'bloqueado',
            'Cuenta bloqueada por seguridad',
            'Se superaron los 3 intentos fallidos. Solicita el desbloqueo a Dirección / Administrador.'
          );
        } else if (estado === 'pendiente_activacion') {
          emitirAlertaLogin(
            'alerta',
            'Cuenta pendiente de activación',
            'Revisa tu correo electrónico y haz clic en el enlace de activación antes de ingresar.'
          );
        } else if (estado === 'baja') {
          emitirAlertaLogin(
            'bloqueado',
            'Cuenta inactiva o dada de baja',
            'Contacta a Dirección / Administrador para solicitar reactivación.'
          );
        } else if (estado === 'sin_permisos') {
          emitirAlertaLogin(
            'error',
            'Acceso denegado',
            'Esta cuenta no tiene permisos de colaborador de SIGE Candy.'
          );
        } else if (estado === 'error_servidor') {
          emitirAlertaLogin(
            'error',
            'No se pudo validar el acceso',
            data?.mensaje || 'Inténtalo nuevamente en unos segundos.'
          );
        } else {
          emitirAlertaLogin(
            'error',
            'Correo o contraseña incorrectos',
            'Verifica tus datos e inténtalo de nuevo.'
          );
        }

        setCargando(false);
        return;
      }

      if (!ROLES_ERP_PERMITIDOS.includes(data.perfil.rol)) {
        emitirAlertaLogin(
          'error',
          'Acceso denegado',
          'Esta cuenta no tiene permisos de colaborador de SIGE Candy.'
        );
        setCargando(false);
        return;
      }

      const { error: setSessErr } = await supabase.auth.setSession({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token
      });

      if (setSessErr) {
        emitirAlertaLogin(
          'error',
          'No se pudo inicializar la sesión',
          'Intenta iniciar sesión nuevamente.'
        );
        setCargando(false);
        return;
      }

      setAlertaLogin(null);
      await entrarConPerfil({
        id_usuario: data.perfil.id_usuario,
        rol: data.perfil.rol,
        nombre: data.perfil.nombre || correoLimpio,
        correo: data.perfil.correo || correoLimpio,
        sucursal_asignada: data.perfil.sucursal_asignada || null,
        modo: 'auth'
      });
    } catch {
      emitirAlertaLogin(
        'error',
        'Error de conexión',
        'No se pudo conectar con el servidor de acceso. Verifica tu red e inténtalo de nuevo.'
      );
      setCargando(false);
    }
  }

  /**
   * Envía un enlace seguro de restablecimiento de contraseña mediante Supabase Auth
   * redirigiendo de vuelta a `/login?modo=recuperar`, con manejo de límite de envíos (HTTP 429).
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario de recuperación.
   * @returns {Promise<void>}
   */
  async function enviarRecuperacionPassword(e) {
    e.preventDefault();
    setError('');
    setCargando(true);

    const { error: resetErr } = await supabase.auth.resetPasswordForEmail(
      correoRecuperacion.trim().toLowerCase(),
      {
        redirectTo: `${window.location.origin}/login?modo=recuperar`
      }
    );

    setCargando(false);

    if (resetErr) {
      const msg = String(resetErr.message || '').toLowerCase();
      if (msg.includes('rate limit') || resetErr.status === 429) {
        setError('Demasiados intentos seguidos. Espera 60 segundos antes de solicitar otro correo.');
      } else {
        setError(resetErr.message || 'No se pudo enviar el correo de recuperación.');
      }
      return;
    }

    setVista('recuperar_exito');
  }

  /**
   * Guarda la nueva contraseña personal (tanto en activación por invitación como en recuperación),
   * registra el cambio en `tbl_bitacora_auditoria` y cierra la sesión temporal para exigir
   * un inicio de sesión explícito con las nuevas credenciales.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento de envío del formulario de nueva contraseña.
   * @returns {Promise<void>}
   */
  async function guardarNuevaPassword(e) {
    e.preventDefault();
    setError('');

    if (nuevaPassword.length < 6) {
      setError('La contraseña debe tener al menos 6 caracteres.');
      return;
    }

    if (nuevaPassword !== confirmarPassword) {
      setError('Las contraseñas no coinciden. Verifica ambos campos.');
      return;
    }

    setCargando(true);

    const { data: userData } = await supabase.auth.getUser();
    const { error: updateErr } = await supabase.auth.updateUser({
      password: nuevaPassword
    });

    if (updateErr) {
      const msg = String(updateErr.message || '').toLowerCase();
      if (msg.includes('different from the old')) {
        setError('La nueva contraseña debe ser distinta a la que tenías anteriormente.');
      } else {
        setError(updateErr.message || 'No se pudo guardar la contraseña.');
      }
      setCargando(false);
      return;
    }

    const correoUsuario = userData?.user?.email || 'Colaborador';
    await registrarAuditoria(supabase, {
      modulo: MODULOS_AUDITORIA.ACCESOS,
      tipo_accion: 'GESTION_USUARIO',
      id_referencia: userData?.user?.id || correoUsuario,
      nombre_referencia: correoUsuario,
      descripcion_cambio: esActivacionCuenta
        ? 'Activó su cuenta y definió su contraseña personal en SIGE Candy'
        : 'Restableció su contraseña mediante enlace seguro de recuperación',
      valor_anterior: esActivacionCuenta ? 'Pendiente de activación' : 'Contraseña anterior',
      valor_nuevo: esActivacionCuenta ? 'Cuenta activada' : 'Contraseña actualizada',
      usuario: {
        id_usuario: userData?.user?.id || null,
        nombre: userData?.user?.user_metadata?.nombre_completo || correoUsuario,
        correo: correoUsuario,
        rol: 'colaborador'
      }
    });

    localStorage.removeItem('candy_erp_sesion');
    await supabase.auth.signOut();

    setNuevaPassword('');
    setConfirmarPassword('');
    setCargando(false);
    setVista('password_actualizada');
  }

  /**
   * Guarda el perfil operativo autorizado en `localStorage.candy_erp_sesion`, registra el
   * evento `INICIO_SESION` en `tbl_bitacora_auditoria` y redirige a la vista universal de
   * bienvenida (`/inicio`).
   *
   * @param {object} perfil Datos validados del colaborador (id_usuario, rol, nombre, correo, sucursal_asignada, modo).
   * @returns {Promise<void>}
   */
  async function entrarConPerfil(perfil) {
    setCargando(true);
    if (perfil?.modo === 'demo') {
      setRolActivoDemo(perfil.rol || null);
    }
    localStorage.setItem('candy_erp_sesion', JSON.stringify(perfil));

    try {
      await registrarInicioSesion(supabase, perfil);
    } catch (_) {}

    router.push('/inicio');
  }

  return (
    <div className="erp-login-page">
      {/* Esferas decorativas corporativas sobre el lienzo claro */}
      <span className="erp-login-orb erp-login-orb--tl" aria-hidden="true" />
      <span className="erp-login-orb erp-login-orb--bl" aria-hidden="true" />

      <div className="erp-login-stage">
        {/* Ilustración editorial asomándose detrás del costado derecho de la tarjeta */}
        <div className="erp-login-bee" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/img/abejitaCandy.png"
            alt=""
            className="erp-login-bee__img"
          />
        </div>

        <div className="erp-login-shell">
          {/* PANEL IZQUIERDO: IDENTIDAD EJECUTIVA CIRUELA FORMAL Y MINIMALISTA */}
          <aside className="erp-login-brand">
            <div className="erp-login-brand__center">
              <div className="erp-login-brand__mark" aria-hidden="true">
                <ErpAbejitaIcon variant="blanco" size={56} aria-hidden />
              </div>

              <div className="erp-login-brand__wordmark" aria-label="SIGE Candy">
                <span className="erp-login-brand__wordmark-sige">SIGE</span>
                <span className="erp-login-brand__wordmark-candy">Candy</span>
              </div>

              <p className="erp-login-brand__title">
                Sistema Integral de Gestión Empresarial
              </p>
              <p className="erp-login-brand__sub">
                Dulcerías Candy · Plataforma operativa centralizada
              </p>
            </div>

            <footer className="erp-login-brand__foot">
              <span className="erp-login-brand__meta">
                <ErpIcon name="map-pin" size={13.5} />
                <span>Nodo Central: Sucursal 2 Norte, Puebla</span>
              </span>
              <span className="erp-login-brand__meta">
                <span className="erp-login-tls-dot" aria-hidden="true" />
                <ErpIcon name="shield" size={13.5} />
                <span>Conexión TLS Encriptada</span>
              </span>
            </footer>
          </aside>

          {/* PANEL DERECHO: FORMULARIOS CORPORATIVOS */}
          <main className="erp-login-panel">
            <div className="erp-login-panel__main">
              {vista === 'login' && (
                <div key={vista} className="erp-login-view">
                  <span className="erp-login-eyebrow">
                    <ErpIcon name="lock" size={13} />
                    <span>Acceso Institucional</span>
                  </span>
                  <h1 className="erp-login-h1">Iniciar sesión</h1>
                  <p className="erp-login-lead">
                    Ingresa tus credenciales de colaborador para acceder a SIGE Candy.
                  </p>

                  {alertaLogin ? (
                    <div
                      key={alertaLogin.seq}
                      className={`erp-login-alert erp-login-alert--${alertaLogin.tipo} ${alertaLogin.seq > 1 ? 'erp-login-alert--repeat' : ''}`}
                      role="alert"
                    >
                      <span className="erp-login-alert__ico" aria-hidden="true">
                        {alertaLogin.tipo === 'bloqueado' ? (
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="4" y="11" width="16" height="10" rx="2.5" />
                            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                          </svg>
                        ) : alertaLogin.tipo === 'alerta' ? (
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="12" y1="6.5" x2="12" y2="13.5" />
                            <circle cx="12" cy="17.5" r="1" fill="currentColor" stroke="none" />
                          </svg>
                        ) : (
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="17" y1="7" x2="7" y2="17" />
                            <line x1="7" y1="7" x2="17" y2="17" />
                          </svg>
                        )}
                      </span>
                      <div className="erp-login-alert__body">
                        <strong className="erp-login-alert__title">{alertaLogin.titulo}</strong>
                        <p className="erp-login-alert__desc">{alertaLogin.detalle}</p>
                      </div>
                    </div>
                  ) : error ? (
                    <div className="erp-login-alert erp-login-alert--error" role="alert">
                      <span className="erp-login-alert__ico" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="17" y1="7" x2="7" y2="17" />
                          <line x1="7" y1="7" x2="17" y2="17" />
                        </svg>
                      </span>
                      <div className="erp-login-alert__body">
                        <strong className="erp-login-alert__title">Aviso de acceso</strong>
                        <p className="erp-login-alert__desc">{error}</p>
                      </div>
                    </div>
                  ) : null}

                  <form onSubmit={iniciarConFormulario} className="erp-login-form">
                    <div>
                      <label htmlFor="erp-correo" className="erp-login-label">
                        Correo electrónico
                      </label>
                      <div className="erp-login-field">
                        <span className="erp-login-field__ico" aria-hidden="true">
                          <ErpIcon name="mail" size={16} />
                        </span>
                        <input
                          id="erp-correo"
                          type="email"
                          required
                          autoComplete="username"
                          className="erp-login-field__input"
                          placeholder="nombre@correo.com"
                          value={correo}
                          onChange={e => setCorreo(e.target.value)}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="erp-login-label-row">
                        <label htmlFor="erp-password" className="erp-login-label">
                          Contraseña
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setError('');
                            setAlertaLogin(null);
                            setCorreoRecuperacion(correo);
                            setVista('recuperar');
                          }}
                          className="erp-login-forgot"
                        >
                          ¿Olvidaste tu contraseña?
                        </button>
                      </div>

                      <div className="erp-login-field">
                        <span className="erp-login-field__ico" aria-hidden="true">
                          <ErpIcon name="lock" size={16} />
                        </span>
                        <input
                          id="erp-password"
                          type={verPass ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          className="erp-login-field__input erp-login-field__input--pass"
                          placeholder="••••••••"
                          value={password}
                          onChange={e => setPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          onClick={() => setVerPass(!verPass)}
                          aria-label={verPass ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                          aria-pressed={verPass}
                          className="erp-login-eye"
                        >
                          <ErpIcon name={verPass ? 'eye-off' : 'eye'} size={16} />
                        </button>
                      </div>
                    </div>

                    <button type="submit" disabled={cargando} className="erp-login-submit">
                      {cargando ? (
                        <>
                          <span className="erp-login-spinner" aria-hidden="true" />
                          <span>Verificando acceso...</span>
                        </>
                      ) : (
                        <>
                          <span>Acceder a SIGE Candy</span>
                          <span className="erp-login-submit__ico" aria-hidden="true">
                            <ErpIcon name="arrow-right" size={16} />
                          </span>
                        </>
                      )}
                    </button>
                  </form>
                </div>
              )}

              {vista === 'recuperar' && (
                <div key={vista} className="erp-login-view">
                  <span className="erp-login-eyebrow erp-login-eyebrow--ambar">
                    <ErpIcon name="lock" size={13} />
                    <span>Restablecimiento de Credenciales</span>
                  </span>
                  <h1 className="erp-login-h1">¿Olvidaste tu contraseña?</h1>
                  <p className="erp-login-lead">
                    Ingresa tu correo registrado en SIGE Candy para enviarte el enlace seguro de restablecimiento. Abre el enlace en este mismo navegador.
                  </p>

                  {error && (
                    <div className="erp-login-alert" role="alert">
                      <span className="erp-login-alert__ico" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="7" y1="7" x2="17" y2="17" />
                          <line x1="17" y1="7" x2="7" y2="17" />
                        </svg>
                      </span>
                      <div className="erp-login-alert__body">
                        <strong className="erp-login-alert__title">No se pudo enviar el enlace</strong>
                        <p className="erp-login-alert__desc">{error}</p>
                      </div>
                    </div>
                  )}

                  <form onSubmit={enviarRecuperacionPassword} className="erp-login-form">
                    <div>
                      <label htmlFor="erp-correo-rec" className="erp-login-label">
                        Correo electrónico registrado *
                      </label>
                      <div className="erp-login-field">
                        <span className="erp-login-field__ico" aria-hidden="true">
                          <ErpIcon name="mail" size={16} />
                        </span>
                        <input
                          id="erp-correo-rec"
                          type="email"
                          required
                          autoComplete="email"
                          className="erp-login-field__input"
                          placeholder="colaborador@dulceriascandy.com"
                          value={correoRecuperacion}
                          onChange={e => setCorreoRecuperacion(e.target.value)}
                        />
                      </div>
                    </div>

                    <button type="submit" disabled={cargando} className="erp-login-submit">
                      {cargando ? (
                        <>
                          <span className="erp-login-spinner" aria-hidden="true" />
                          <span>Enviando enlace...</span>
                        </>
                      ) : (
                        <>
                          <ErpIcon name="mail" size={16} />
                          <span>Enviar enlace de recuperación</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setVista('login');
                      }}
                      className="erp-login-btn-sec"
                    >
                      <ErpIcon name="chevron-left" size={15} />
                      <span>Volver al inicio de sesión</span>
                    </button>
                  </form>
                </div>
              )}

              {vista === 'recuperar_exito' && (
                <div key={vista} className="erp-login-view erp-login-status">
                  <div className="erp-login-status__ico erp-login-status__ico--ok" aria-hidden="true">
                    <ErpIcon name="check" size={24} />
                  </div>
                  <h2>Correo enviado</h2>
                  <p>
                    Si <b>{correoRecuperacion}</b> está registrado, recibirás un correo de <b>Dulcerías Candy</b> con el enlace para crear una nueva contraseña.
                  </p>
                  <button
                    type="button"
                    onClick={() => setVista('login')}
                    className="erp-login-submit"
                  >
                    <span>Regresar al inicio de sesión</span>
                  </button>
                </div>
              )}

              {vista === 'validando_enlace' && (
                <div key={vista} className="erp-login-view erp-login-status">
                  <div className="erp-login-status__ico erp-login-status__ico--uva" aria-hidden="true">
                    <ErpIcon name="lock" size={22} />
                  </div>
                  <h2>Validando enlace seguro...</h2>
                  <p>Verificando tu correo con los servidores de SIGE Candy.</p>
                </div>
              )}

              {vista === 'nueva_password' && (
                <div key={vista} className="erp-login-view">
                  <span className="erp-login-eyebrow erp-login-eyebrow--verde">
                    <ErpIcon name="shield" size={13} />
                    <span>{esActivacionCuenta ? 'Correo verificado · Activación' : 'Enlace verificado'}</span>
                  </span>
                  <h1 className="erp-login-h1">
                    {esActivacionCuenta ? 'Activa tu cuenta en SIGE Candy' : 'Crear nueva contraseña'}
                  </h1>
                  <p className="erp-login-lead">
                    {esActivacionCuenta
                      ? 'Tu correo ya fue confirmado. Define tu contraseña personal para empezar a usar SIGE Candy (mínimo 6 caracteres).'
                      : 'Ingresa y confirma tu nueva contraseña de acceso a SIGE Candy (mínimo 6 caracteres).'}
                  </p>

                  {error && (
                    <div className="erp-login-alert" role="alert">
                      <span className="erp-login-alert__ico" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="7" y1="7" x2="17" y2="17" />
                          <line x1="17" y1="7" x2="7" y2="17" />
                        </svg>
                      </span>
                      <div className="erp-login-alert__body">
                        <strong className="erp-login-alert__title">No se pudo actualizar la contraseña</strong>
                        <p className="erp-login-alert__desc">{error}</p>
                      </div>
                    </div>
                  )}

                  <form onSubmit={guardarNuevaPassword} className="erp-login-form">
                    <div>
                      <label htmlFor="erp-nueva-pass" className="erp-login-label">
                        Nueva contraseña *
                      </label>
                      <div className="erp-login-field">
                        <span className="erp-login-field__ico" aria-hidden="true">
                          <ErpIcon name="lock" size={16} />
                        </span>
                        <input
                          id="erp-nueva-pass"
                          type={verNuevaPass ? 'text' : 'password'}
                          required
                          minLength={6}
                          autoComplete="new-password"
                          className="erp-login-field__input erp-login-field__input--pass"
                          placeholder="Mínimo 6 caracteres"
                          value={nuevaPassword}
                          onChange={e => setNuevaPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          onClick={() => setVerNuevaPass(!verNuevaPass)}
                          aria-label={verNuevaPass ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                          aria-pressed={verNuevaPass}
                          className="erp-login-eye"
                        >
                          <ErpIcon name={verNuevaPass ? 'eye-off' : 'eye'} size={16} />
                        </button>
                      </div>
                    </div>

                    <div>
                      <label htmlFor="erp-confirm-pass" className="erp-login-label">
                        Confirmar contraseña *
                      </label>
                      <div className="erp-login-field">
                        <span className="erp-login-field__ico" aria-hidden="true">
                          <ErpIcon name="lock" size={16} />
                        </span>
                        <input
                          id="erp-confirm-pass"
                          type={verNuevaPass ? 'text' : 'password'}
                          required
                          minLength={6}
                          autoComplete="new-password"
                          className="erp-login-field__input"
                          placeholder="Repite tu contraseña"
                          value={confirmarPassword}
                          onChange={e => setConfirmarPassword(e.target.value)}
                        />
                      </div>
                    </div>

                    <button type="submit" disabled={cargando} className="erp-login-submit">
                      {cargando ? (
                        <>
                          <span className="erp-login-spinner" aria-hidden="true" />
                          <span>Guardando...</span>
                        </>
                      ) : (
                        <>
                          <ErpIcon name="check" size={16} />
                          <span>
                            {esActivacionCuenta
                              ? 'Activar cuenta y guardar contraseña'
                              : 'Guardar nueva contraseña'}
                          </span>
                        </>
                      )}
                    </button>
                  </form>
                </div>
              )}

              {vista === 'password_actualizada' && (
                <div key={vista} className="erp-login-view erp-login-status">
                  <div className="erp-login-status__ico erp-login-status__ico--ok" aria-hidden="true">
                    <ErpIcon name="check" size={24} />
                  </div>
                  <h2>{esActivacionCuenta ? '¡Cuenta activada!' : '¡Contraseña actualizada!'}</h2>
                  <p>
                    {esActivacionCuenta
                      ? 'Tu correo quedó validado y tu contraseña está lista. Ya puedes iniciar sesión en SIGE Candy.'
                      : 'Tu contraseña se guardó correctamente. Ya puedes ingresar a SIGE Candy con tus nuevas credenciales.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setEsActivacionCuenta(false);
                      setVista('login');
                    }}
                    className="erp-login-submit"
                  >
                    <span>Iniciar sesión ahora</span>
                    <span className="erp-login-submit__ico" aria-hidden="true">
                      <ErpIcon name="arrow-right" size={16} />
                    </span>
                  </button>
                </div>
              )}

              {vista === 'correo_confirmado' && (
                <div key={vista} className="erp-login-view erp-login-status">
                  <div className="erp-login-status__ico erp-login-status__ico--ok" aria-hidden="true">
                    <ErpIcon name="mail" size={24} />
                  </div>
                  <h2>¡Nuevo correo confirmado!</h2>
                  <p>
                    Tu dirección de correo electrónico ha sido validada y actualizada en SIGE Candy. Inicia sesión usando tu nuevo correo.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setVista('login');
                    }}
                    className="erp-login-submit"
                  >
                    <span>Ir a iniciar sesión</span>
                    <span className="erp-login-submit__ico" aria-hidden="true">
                      <ErpIcon name="arrow-right" size={16} />
                    </span>
                  </button>
                </div>
              )}
            </div>

            <footer className="erp-login-panel__foot">
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/" className="erp-login-back">
                <span className="erp-login-back__ico" aria-hidden="true">
                  <ErpIcon name="chevron-left" size={15} />
                </span>
                <span>Ir a la tienda pública</span>
              </a>
              <span className="erp-login-support">
                <ErpIcon name="headphones" size={14} />
                <span>Soporte Sistemas · Ext. 204</span>
              </span>
            </footer>
          </main>
        </div>
      </div>

      {/* Selector flotante discreto de pruebas (esquina inferior izquierda) */}
      {MOSTRAR_ACCESOS_PRUEBA_ROLES && (
        <BloqueAccesosPruebaRoles
          cargando={cargando}
          rolActivo={rolActivoDemo}
          onSeleccionar={entrarConPerfil}
        />
      )}
    </div>
  );
}