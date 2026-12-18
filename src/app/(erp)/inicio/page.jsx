'use client';

/**
 * @module src/app/(erp)/inicio/page.jsx
 * @description Vista universal de bienvenida editorial de SIGE Candy (`/inicio`).
 *
 * Alcance y diseño:
 * - Accesible para **todos los roles internos autenticados** (`admin`, `almacen_2norte`,
 *   `cajero_sucursal`, `asesor_crm` y cualquier perfil operativo futuro) sin restricciones ni
 *   bloqueos; el shell `(erp)/layout.jsx` garantiza sesión activa.
 * - Composición editorial abierta sobre el lienzo limpio `--erp-bg` (sin tarjetas ni bordes
 *   envolventes, sin botones ni atajos de navegación):
 *   - **Esquina superior izquierda fija (`z-index: 2`):** píldora ligera de estado
 *     (`• SESIÓN ACTIVA` + rol y sucursal) fuera del flujo vertical para liberar el 100% del alto.
 *   - **Centro unificado a alto completo (`.erp-welcome__middle`):** centra armónicamente el par
 *     bloque tipográfico izquierdo (`z-index: 1`) + ilustración `public/img/abejitaCandy.png`
 *     (`z-index: 0`, escala piso-a-techo con transparencia uniforme limpia sin difuminados) para
 *     que se desplacen juntos al colapsar o expandir el sidebar.
 *   - **Esquina inferior izquierda fija (`z-index: 2`):** reloj digital en vivo (`America/Mexico_City`,
 *     hidratado en cliente vía `useEffect` para cero warnings de hidratación) con fecha y `Puebla, Méx.`.
 *
 * Fuentes de datos:
 * - Lee únicamente `localStorage['candy_erp_sesion']` en cliente (sin consultas adicionales a BD).
 */

import { useEffect, useState } from 'react';
import ErpIcon from '@/components/erp/ErpIcon';

/* ─────────── CATÁLOGOS DE ETIQUETAS Y HELPERS DE BIENVENIDA ─────────── */

/** Etiquetas corporativas completas por rol (respaldo cuando no hay nombre personal). */
const ETIQUETAS_ROL_COMPLETO = {
  admin: 'Dirección / Administrador General',
  almacen_2norte: 'Jefatura de Almacén',
  cajero_sucursal: 'Operador de Sucursal',
  asesor_crm: 'Ejecutivo Comercial CRM'
};

/** Etiquetas concisas por rol para la píldora superior de sesión activa. */
const ETIQUETAS_ROL_CORTO = {
  admin: 'Dirección',
  almacen_2norte: 'Almacén',
  cajero_sucursal: 'Sucursal',
  asesor_crm: 'Comercial CRM'
};

/** Sucursal predeterminada por rol cuando la sesión no define `sucursal_asignada` explícita. */
const SUCURSAL_RESPALDO_ROL = {
  admin: 'Sucursal 2 Norte',
  almacen_2norte: 'Sucursal 2 Norte',
  cajero_sucursal: 'Sucursal Centro',
  asesor_crm: 'Corporativo'
};

/**
 * Determina el prefijo de saludo cordial según la hora actual en Puebla (`00–23`).
 * - `05:00 – 11:59`: `¡Buenos días`
 * - `12:00 – 18:59`: `¡Buenas tardes`
 * - `19:00 – 04:59`: `¡Buenas noches`
 *
 * @param {number} hora Hora en formato 24 horas (`0–23`).
 * @returns {string} Prefijo de saludo en español de México.
 */
function obtenerSaludoPorHora(hora) {
  if (hora >= 5 && hora < 12) return '¡Buenos días';
  if (hora >= 12 && hora < 19) return '¡Buenas tardes';
  return '¡Buenas noches';
}

/**
 * Construye una lectura sincronizada de hora en formato 12 h (`1:58 p. m.`), segundos sutiles,
 * fecha larga en español natural y saludo anclados a `America/Mexico_City` (Puebla).
 *
 * @param {Date} fecha Instancia `Date` actual.
 * @returns {{ horaMin: string, segundos: string, periodo: string, fechaLarga: string, saludoBase: string }} Datos formateados.
 */
function calcularRelojPuebla(fecha) {
  const partes24 = new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    hour: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(fecha);
  const hora24 = Number(partes24.find(p => p.type === 'hour')?.value || '12');

  const partes12 = new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).formatToParts(fecha);

  const obtenerParte = tipo => partes12.find(p => p.type === tipo)?.value || '';
  const hh = obtenerParte('hour') || '12';
  const mm = obtenerParte('minute') || '00';
  const ss = obtenerParte('second') || '00';
  const periodo = obtenerParte('dayPeriod') || (hora24 >= 12 ? 'p. m.' : 'a. m.');

  const fechaCruda = new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  }).format(fecha);

  const fechaLarga = fechaCruda.charAt(0).toUpperCase() + fechaCruda.slice(1);

  return {
    horaMin: `${hh}:${mm}`,
    segundos: ss,
    periodo,
    fechaLarga,
    saludoBase: obtenerSaludoPorHora(Number.isFinite(hora24) ? hora24 : 12)
  };
}

/**
 * Resuelve el nombre limpio del colaborador conectado para el saludo personalizado.
 * Elimina cualquier sufijo `"(Demo)"`, evita mostrar correos completos cuando existe nombre real
 * y usa la etiqueta corporativa limpia del rol en perfiles de pruebas sin nombre personal.
 *
 * @param {object|null} usuario Sesión activa parseada desde `localStorage.candy_erp_sesion`.
 * @returns {string} Nombre o cargo limpio para mostrar en el saludo.
 */
function resolverNombreBienvenida(usuario) {
  if (!usuario) return 'Equipo';
  const rolLimpio = ETIQUETAS_ROL_COMPLETO[usuario.rol] || usuario.rol || 'Equipo';
  const bruto = String(usuario.nombre || '')
    .replace(/\s*\(Demo\)\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!bruto) return rolLimpio;
  if (bruto.includes('@')) {
    const alias = bruto.split('@')[0]?.replace(/[._-]+/g, ' ').trim();
    if (!alias) return rolLimpio;
    return alias.charAt(0).toUpperCase() + alias.slice(1);
  }
  return bruto;
}

/**
 * Resuelve la etiqueta compacta de rol y sucursal para la píldora superior de sesión activa.
 *
 * @param {object|null} usuario Sesión activa parseada desde `localStorage.candy_erp_sesion`.
 * @returns {string} Texto conciso `"Rol · Sucursal"`.
 */
function resolverEtiquetaSesion(usuario) {
  const rolCorto = ETIQUETAS_ROL_CORTO[usuario?.rol] || usuario?.rol || 'Colaborador';
  const sucursal =
    String(usuario?.sucursal_asignada || '').trim() ||
    SUCURSAL_RESPALDO_ROL[usuario?.rol] ||
    'Sucursal 2 Norte';

  if (sucursal.toLowerCase().includes(rolCorto.toLowerCase())) {
    return sucursal;
  }
  return `${rolCorto} · ${sucursal}`;
}

/* ─────────── COMPONENTE PRINCIPAL DE BIENVENIDA (/inicio) ─────────── */

/**
 * Pantalla universal editorial de Inicio / Bienvenida de SIGE Candy.
 * Organiza en un lienzo abierto la identidad `SIGE Candy`, el saludo personalizado por horario,
 * la píldora de sesión activa y el reloj oficial en vivo sobre el eje izquierdo, integrando el
 * sello editorial de `abejitaCandy.png` en baja opacidad en el costado derecho.
 *
 * @returns {JSX.Element} Vista corporativa de bienvenida ajustada al viewport sin scroll.
 */
export default function InicioErpPage() {
  const [usuario, setUsuario] = useState(null);
  const [reloj, setReloj] = useState(null);

  useEffect(() => {
    // Por qué: se lee `localStorage` y se inicia el reloj en cliente vía rAF + setInterval
    // para evitar discrepancias de hidratación SSR/CSR en Next.js y cumplir React 19 ESLint.
    const hidratar = () => {
      try {
        const raw = localStorage.getItem('candy_erp_sesion');
        if (raw) setUsuario(JSON.parse(raw));
      } catch {
        setUsuario(null);
      }
      setReloj(calcularRelojPuebla(new Date()));
    };

    const raf = requestAnimationFrame(hidratar);
    const timer = setInterval(() => {
      setReloj(calcularRelojPuebla(new Date()));
    }, 1000);

    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, []);

  const nombreUsuario = resolverNombreBienvenida(usuario);
  const etiquetaSesion = resolverEtiquetaSesion(usuario);
  const saludoBase = reloj?.saludoBase || '¡Bienvenido';

  return (
    <section className="erp-welcome" aria-label="Bienvenida a SIGE Candy">
      {/* Esquina superior izquierda: píldora ligera de sesión activa */}
      <div className="erp-welcome__top erp-welcome__stagger-1">
        <div className="erp-welcome__status-pill" aria-label="Estado de sesión">
          <span className="erp-welcome__status-live">
            <span className="erp-welcome__status-dot" aria-hidden="true" />
            <span>SESIÓN ACTIVA</span>
          </span>
          <span className="erp-welcome__status-div" aria-hidden="true" />
          <span className="erp-welcome__status-role">
            <ErpIcon name="shield" size={13} />
            <span>{etiquetaSesion}</span>
          </span>
        </div>
      </div>

      {/* Centro unido: bloque tipográfico (z-index: 1) + abejitaCandy.png (z-index: 0) */}
      <div className="erp-welcome__middle">
        <div className="erp-welcome__hero">
          <p className="erp-welcome__greeting erp-welcome__stagger-2">
            {saludoBase}, <span>{nombreUsuario}</span>!
          </p>

          <h1 className="erp-welcome__headline erp-welcome__stagger-3">
            <span className="erp-welcome__headline-sige">SIGE</span>
            <span className="erp-welcome__headline-candy">Candy</span>
          </h1>

          <p className="erp-welcome__sub erp-welcome__stagger-4">
            Sistema Integral de Gestión Empresarial · Dulcerías Candy
          </p>
        </div>

        <div className="erp-welcome__art" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/img/abejitaCandy.png"
            alt=""
            className="erp-welcome__art-img"
          />
        </div>
      </div>

      {/* Esquina inferior izquierda: reloj digital en vivo y fecha completa */}
      <footer className="erp-welcome__clock erp-welcome__stagger-5" aria-live="off">
        <div className="erp-welcome__time-row">
          <span className="erp-welcome__clock-ico" aria-hidden="true">
            <ErpIcon name="clock" size={20} />
          </span>
          <span className="erp-welcome__time">
            <span>{reloj ? reloj.horaMin : '--:--'}</span>
            <span className="erp-welcome__secs">:{reloj ? reloj.segundos : '--'}</span>
            {reloj?.periodo && <span className="erp-welcome__period">{reloj.periodo}</span>}
          </span>
        </div>
        <div className="erp-welcome__date">
          {reloj ? `${reloj.fechaLarga} · Puebla, Méx.` : '\u00A0'}
        </div>
      </footer>
    </section>
  );
}
