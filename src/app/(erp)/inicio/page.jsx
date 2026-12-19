'use client';

/**
 * @module src/app/(erp)/inicio/page.jsx
 * @description Vista universal de bienvenida editorial de SIGE Candy (`/inicio`).
 *
 * Alcance y diseño:
 * - Accesible para **todos los roles internos autenticados** (`admin`, `almacen_2norte`,
 *   `cajero_sucursal`, `asesor_crm` y cualquier perfil operativo futuro) sin restricciones ni
 *   bloqueos; el shell `(erp)/layout.jsx` garantiza sesión activa.
 * - Composición editorial abierta sobre el lienzo limpio `--erp-bg` (sin tarjetas envolventes,
 *   sin atajos rápidos ni recordatorios):
 *   - **Centro unido (`.erp-welcome__middle`):** centra armónicamente el bloque izquierdo
 *     (saludo dinámico con nombre corto e ícono SVG solar/lunar corporativo, píldora contextual de
 *     sucursal/turno/corte 4:30 p. m., marca `SIGE Candy` en un solo renglón con destello continuo
 *     y subtítulo corporativo) junto con la ilustración protagónica `public/img/abejitaCandy.png`
 *     (`opacity: 0.96`, sin difuminado) para desplazarse juntos al colapsar o expandir el sidebar.
 *   - **Formas orgánicas pastel:** dos círculos suaves rosa/magenta emergiendo desde el borde
 *     derecho detrás de la ilustración (`z-index: 0`, `pointer-events: none`).
 *   - **Esquina inferior derecha:** pestaña emergente blanca con el reloj digital en vivo
 *     (`America/Mexico_City`, hidratado en cliente vía `useEffect`) y fecha completa + `Puebla, Méx.`.
 *
 * Fuentes de datos:
 * - Lee únicamente `localStorage['candy_erp_sesion']` en cliente (sin consultas adicionales a BD).
 */

import { useEffect, useState } from 'react';
import ErpIcon from '@/components/erp/ErpIcon';

/* ─────────── CATÁLOGOS DE ETIQUETAS Y HELPERS DE BIENVENIDA ─────────── */

/** Títulos cortos y limpios por rol cuando se accede con un perfil de pruebas sin nombre personal. */
const TITULO_CORTO_ROL = {
  admin: 'Dirección',
  marketing: 'Marketing y Publicidad',
  almacen_2norte: 'Jefatura de Almacén',
  cajero_sucursal: 'Sucursal',
  asesor_crm: 'Comercial CRM'
};

/** Sucursal predeterminada por rol cuando la sesión no define `sucursal_asignada` explícita. */
const SUCURSAL_RESPALDO_ROL = {
  admin: 'Sucursal 2 Norte',
  marketing: 'Corporativo',
  almacen_2norte: 'Sucursal 2 Norte',
  cajero_sucursal: 'Sucursal Centro',
  asesor_crm: 'Corporativo'
};

/** Patrones que identifican nombres genéricos de cuentas de pruebas/roles (sin nombre personal). */
const PATRON_NOMBRE_ROL = /^(direcci[oó]n|administrador|marketing|jefatura|operador|ejecutivo|almac[eé]n|sucursal|crm)\b/i;

/**
 * Clasifica la franja horaria de Puebla (`00–23`) en periodo de saludo, turno operativo y tipo de ícono.
 * - `05:00 – 11:59`: `¡Buenos días`, turno `Matutino`, ícono `'manana'`
 * - `12:00 – 18:59`: `¡Buenas tardes`, turno `Matutino` (<14h) o `Vespertino` (≥14h), ícono `'tarde'`
 * - `19:00 – 04:59`: `¡Buenas noches`, turno `Vespertino` (19–20h) o `Nocturno` (≥21h / <5h), ícono `'noche'`
 *
 * @param {number} hora Hora en formato 24 horas (`0–23`).
 * @returns {{ saludoBase: string, periodoDia: 'manana'|'tarde'|'noche', turnoTexto: string }} Clasificación horaria.
 */
function clasificarFranjaHoraria(hora) {
  let saludoBase = '¡Buenas noches';
  let periodoDia = 'noche';
  if (hora >= 5 && hora < 12) {
    saludoBase = '¡Buenos días';
    periodoDia = 'manana';
  } else if (hora >= 12 && hora < 19) {
    saludoBase = '¡Buenas tardes';
    periodoDia = 'tarde';
  }

  let turnoTexto = 'Turno Nocturno';
  if (hora >= 5 && hora < 14) {
    turnoTexto = 'Turno Matutino';
  } else if (hora >= 14 && hora < 21) {
    turnoTexto = 'Turno Vespertino';
  }

  return { saludoBase, periodoDia, turnoTexto };
}

/**
 * Construye una lectura sincronizada de hora en formato 12 h (`11:25:48 a. m.`), fecha larga en
 * español natural, turno operativo y estado del corte de las `16:30:00` hrs en Puebla.
 *
 * @param {Date} fecha Instancia `Date` actual.
 * @returns {{ horaCompleta: string, fechaLarga: string, saludoBase: string, periodoDia: 'manana'|'tarde'|'noche', turnoTexto: string, corteTexto: string }} Datos formateados.
 */
function calcularRelojPuebla(fecha) {
  const partes24 = new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(fecha);

  const p24 = tipo => partes24.find(p => p.type === tipo)?.value || '00';
  const hh24 = p24('hour');
  const mm24 = p24('minute');
  const ss24 = p24('second');
  const horaNum = Number(hh24);
  const antesDeCorte = `${hh24}:${mm24}:${ss24}` <= '16:30:00';

  const partes12 = new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).formatToParts(fecha);

  const p12 = tipo => partes12.find(p => p.type === tipo)?.value || '';
  const hh12 = p12('hour') || '12';
  const mm12 = p12('minute') || '00';
  const ss12 = p12('second') || '00';
  const periodo = p12('dayPeriod') || (horaNum >= 12 ? 'p. m.' : 'a. m.');

  const fechaCruda = new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  }).format(fecha);

  const fechaLarga = fechaCruda.charAt(0).toUpperCase() + fechaCruda.slice(1);
  const { saludoBase, periodoDia, turnoTexto } = clasificarFranjaHoraria(
    Number.isFinite(horaNum) ? horaNum : 12
  );

  return {
    horaCompleta: `${hh12}:${mm12}:${ss12} ${periodo}`,
    fechaLarga,
    saludoBase,
    periodoDia,
    turnoTexto,
    corteTexto: antesDeCorte
      ? 'Próximo corte: 4:30 p. m.'
      : 'Corte cerrado · Próximo mañana 4:30 p. m.'
  };
}

/**
 * Resuelve el nombre corto limpio del colaborador para el saludo en `/inicio`:
 * - Si es un colaborador real con nombre propio, toma limpiamente su primer nombre
 *   (el nombre completo permanece visible en el Topbar).
 * - Si es una sesión de pruebas o un cargo genérico, devuelve el título limpio del rol sin
 *   diagonales `/` sueltas ni `"(Demo)"`.
 *
 * @param {object|null} usuario Sesión activa parseada desde `localStorage.candy_erp_sesion`.
 * @returns {string} Nombre corto o título corporativo limpio.
 */
function resolverNombreCortoBienvenida(usuario) {
  if (!usuario) return 'Equipo';
  const rolLimpio = TITULO_CORTO_ROL[usuario.rol] || 'Equipo';

  if (usuario.modo === 'demo') {
    return rolLimpio;
  }

  const bruto = String(usuario.nombre || '')
    .replace(/\s*\(Demo\)\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!bruto || PATRON_NOMBRE_ROL.test(bruto) || bruto.includes('/')) {
    return rolLimpio;
  }

  if (bruto.includes('@')) {
    const alias = bruto.split('@')[0]?.split(/[._-]+/)[0]?.trim();
    if (!alias) return rolLimpio;
    return alias.charAt(0).toUpperCase() + alias.slice(1);
  }

  const palabras = bruto.split(/\s+/).filter(Boolean);
  if (palabras.length === 0) return rolLimpio;
  // Si el primer token es una abreviatura corta (ej. "Ma."), se conserva junto al segundo nombre
  if (palabras[0].length <= 3 && palabras[1]) {
    return `${palabras[0]} ${palabras[1]}`;
  }
  return palabras[0];
}

/**
 * Resuelve el nombre limpio de la sucursal activa (sin paréntesis largos innecesarios).
 *
 * @param {object|null} usuario Sesión activa parseada desde `localStorage.candy_erp_sesion`.
 * @returns {string} Etiqueta limpia de sucursal.
 */
function resolverSucursalLimpia(usuario) {
  const cruda = String(usuario?.sucursal_asignada || '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cruda || SUCURSAL_RESPALDO_ROL[usuario?.rol] || 'Sucursal 2 Norte';
}

/**
 * Renderiza el ícono SVG lineal corporativo según la franja horaria (sin emojis):
 * - `'manana'`: sol lineal con rayos finos.
 * - `'tarde'`: sol de atardecer sobre línea de horizonte.
 * - `'noche'`: luna creciente con micro-destellos.
 *
 * @param {object} props Propiedades del ícono horario.
 * @param {'manana'|'tarde'|'noche'} props.periodo Franja horaria calculada.
 * @returns {JSX.Element} Elemento `<svg>` lineal en tono corporativo.
 */
function IconoHorario({ periodo }) {
  const baseProps = {
    width: 24,
    height: 24,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.8',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    className: 'erp-welcome__period-ico',
    'aria-hidden': true
  };

  if (periodo === 'noche') {
    return (
      <svg {...baseProps}>
        <path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10Z" />
        <path d="M17.5 5v2.6" />
        <path d="M16.2 6.3h2.6" />
      </svg>
    );
  }

  if (periodo === 'tarde') {
    return (
      <svg {...baseProps}>
        <path d="M12 4v2.2" />
        <path d="m5.6 7.6 1.5 1.5" />
        <path d="m18.4 7.6-1.5 1.5" />
        <path d="M7.5 15a4.5 4.5 0 0 1 9 0" />
        <path d="M3.5 15h17" />
        <path d="M6.5 18.5h11" />
      </svg>
    );
  }

  // Mañana: sol lineal con rayos finos
  return (
    <svg {...baseProps}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.8v2.2" />
      <path d="M12 19v2.2" />
      <path d="m5.5 5.5 1.6 1.6" />
      <path d="m16.9 16.9 1.6 1.6" />
      <path d="M2.8 12H5" />
      <path d="M19 12h2.2" />
      <path d="m5.5 18.5 1.6-1.6" />
      <path d="m16.9 7.1 1.6-1.6" />
    </svg>
  );
}

/* ─────────── COMPONENTE PRINCIPAL DE BIENVENIDA (/inicio) ─────────── */

/**
 * Pantalla universal editorial de Inicio / Bienvenida de SIGE Candy.
 * Despliega en un lienzo abierto el saludo dinámico con ícono horario lineal, la píldora de
 * contexto operativo, la marca `SIGE Candy` en un renglón con destello continuo, la ilustración
 * nítida `abejitaCandy.png` respaldada por formas orgánicas pastel y la pestaña inferior derecha
 * con el reloj oficial de Puebla.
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

  const nombreCorto = resolverNombreCortoBienvenida(usuario);
  const sucursalTexto = resolverSucursalLimpia(usuario);
  const saludoBase = reloj?.saludoBase || '¡Bienvenido';
  const periodoDia = reloj?.periodoDia || 'manana';
  const turnoTexto = reloj?.turnoTexto || 'Turno Matutino';
  const corteTexto = reloj?.corteTexto || 'Próximo corte: 4:30 p. m.';

  return (
    <section className="erp-welcome" aria-label="Bienvenida a SIGE Candy">
      {/* Dos círculos orgánicos pastel emergiendo suavemente desde el borde derecho (z-index: 0) */}
      <span className="erp-welcome__orb erp-welcome__orb--top" aria-hidden="true" />
      <span className="erp-welcome__orb erp-welcome__orb--bot" aria-hidden="true" />

      {/* Escenario central unido: bloque izquierdo + abejitaCandy.png protagónica */}
      <div className="erp-welcome__middle">
        <div className="erp-welcome__hero">
          <div className="erp-welcome__greeting-row erp-welcome__stagger-1">
            <p className="erp-welcome__greeting">
              {saludoBase}, <span>{nombreCorto}!</span>
            </p>
            <IconoHorario periodo={periodoDia} />
          </div>

          <div className="erp-welcome__context-pill erp-welcome__stagger-2">
            <ErpIcon name="map-pin" size={13} className="erp-welcome__context-ico" />
            <span>
              {sucursalTexto} · {turnoTexto} · {corteTexto}
            </span>
          </div>

          <h1 className="erp-welcome__headline erp-welcome__stagger-3">
            <span className="erp-welcome__headline-sige">SIGE</span>{' '}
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

      {/* Reloj en pestaña blanca emergente en la esquina inferior derecha (z-index: 2) */}
      <footer className="erp-welcome__clock-tab erp-welcome__stagger-5" aria-live="off">
        <div className="erp-welcome__clock-tab-time">
          {reloj ? reloj.horaCompleta : '--:--:--'}
        </div>
        <div className="erp-welcome__clock-tab-date">
          {reloj ? `${reloj.fechaLarga} · Puebla, Méx.` : '\u00A0'}
        </div>
      </footer>
    </section>
  );
}
