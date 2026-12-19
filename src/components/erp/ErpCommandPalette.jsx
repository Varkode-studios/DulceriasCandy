'use client';

/**
 * @module src/components/erp/ErpCommandPalette
 * @description Paleta de comandos y búsqueda global (`Ctrl + K` / `⌘ K`) del Back-Office **SIGE Candy**.
 *
 * Arquitectura y comportamiento:
 * - **Módulos locales a `0 ms`:** filtra al instante (sin tildes ni mayúsculas) todos los módulos
 *   autorizados para el rol RBAC activo (`/inicio`, módulos fijos visibles y módulos dinámicos de
 *   `tbl_modulos_erp`). Nunca se oculta ni se desplaza durante la consulta remota.
 * - **Categorías remotas agnósticas (Paso 2):** cuando el término tiene `>= 2` caracteres, consulta
 *   `GET /api/erp/busqueda-global?q=` con debounce (`280 ms`) y `AbortController`, renderizando
 *   automáticamente cualquier categoría devuelta por el servidor (`Clientes`, `Catálogo`,
 *   `Almacén PEPS`, `Usuarios y Accesos` o futuros módulos registrados en `FUENTES_BUSQUEDA`).
 * - Se monta vía `createPortal(..., document.body)` en capa modal (`> 900`) para evitar recortes
 *   por `overflow` y soporta navegación continua por teclado (`↑`, `↓`, `Enter`, `Esc`).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ErpAbejitaIcon from '@/components/erp/ErpAbejitaIcon';
import ErpIcon from '@/components/erp/ErpIcon';

/* ─────────── CONSTANTES Y HELPERS DE NORMALIZACIÓN ─────────── */

/** Retardo de debounce en milisegundos para consultas remotas al servidor. */
const DEBOUNCE_BUSQUEDA_MS = 280;

/** Longitud mínima del término para disparar consulta remota a `/api/erp/busqueda-global`. */
const MIN_CARACTERES_REMOTO = 2;

/**
 * Normaliza texto eliminando diacríticos y pasando a minúsculas para búsquedas rápidas tolerantes.
 *
 * @param {string|null|undefined} texto Cadena de entrada.
 * @returns {string} Cadena normalizada sin acentos y en minúsculas.
 */
function normalizarBusqueda(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Determina si el foco actual del documento reside en un control editable donde el atajo
 * `Ctrl + K` no debe interceptar la escritura normal del operador.
 *
 * @param {EventTarget|null} target Elemento activo o emisor del evento de teclado.
 * @returns {boolean} `true` si el usuario está escribiendo dentro de un campo de entrada.
 */
function esCampoEditable(target) {
  if (!target || typeof target !== 'object') return false;
  const el = /** @type {HTMLElement} */ (target);
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest?.('[contenteditable="true"]'));
}

/* ─────────── COMPONENTE PRINCIPAL DE PALETA DE COMANDOS ─────────── */

/**
 * Modal de búsqueda global (`Ctrl + K` / `⌘ K`) agrupado por categorías y navegable por teclado.
 * Combina filtrado local inmediato de módulos RBAC con resultados remotos de registros internos.
 *
 * @param {object} props Propiedades de la paleta de comandos.
 * @param {boolean} props.abierto Controla si la paleta está visible.
 * @param {() => void} props.onAbrir Callback para abrir la paleta (invocado por atajo `Ctrl/⌘ + K`).
 * @param {() => void} props.onCerrar Callback para cerrar la paleta.
 * @param {Array<{ id: string, nombre: string, seccion: string, href: string, icono?: string, palabrasClave?: string, tabCatalogo?: string }>} [props.modulos=[]] Módulos autorizados para el rol actual.
 * @param {Array<{ id: string, titulo: string, items: Array<object> }>} [props.categoriasExtra=[]] Categorías adicionales inyectadas externamente.
 * @param {() => Promise<Record<string, string>|null>} [props.obtenerHeadersAuth] Proveedor de encabezados de autenticación para `/api/erp/busqueda-global`.
 * @param {(item: object) => void} props.onSeleccionar Callback ejecutado al elegir un módulo o registro.
 * @returns {JSX.Element|null} Portal modal de búsqueda global o `null` si está cerrada.
 */
export default function ErpCommandPalette({
  abierto,
  onAbrir,
  onCerrar,
  modulos = [],
  categoriasExtra = [],
  obtenerHeadersAuth,
  onSeleccionar,
}) {
  const [consulta, setConsulta] = useState('');
  const [indiceActivo, setIndiceActivo] = useState(0);
  const [categoriasRemotas, setCategoriasRemotas] = useState([]);
  const [buscandoRemoto, setBuscandoRemoto] = useState(false);
  const [errorRemoto, setErrorRemoto] = useState('');
  const inputRef = useRef(null);
  const listaRef = useRef(null);

  // Atajo global Ctrl + K / Cmd + K (evita interferir si se escribe en inputs/textareas)
  useEffect(() => {
    const alKeyDown = e => {
      const esTeclaK = String(e.key || '').toLowerCase() === 'k';
      if (!(e.ctrlKey || e.metaKey) || !esTeclaK) return;

      if (abierto) {
        e.preventDefault();
        onCerrar();
        return;
      }
      if (esCampoEditable(e.target)) return;

      e.preventDefault();
      onAbrir();
    };

    window.addEventListener('keydown', alKeyDown);
    return () => window.removeEventListener('keydown', alKeyDown);
  }, [abierto, onAbrir, onCerrar]);

  // Al abrir: reinicia estado de búsqueda, bloquea scroll del fondo y enfoca el input
  useEffect(() => {
    if (!abierto) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const raf = requestAnimationFrame(() => {
      setConsulta('');
      setIndiceActivo(0);
      setCategoriasRemotas([]);
      setBuscandoRemoto(false);
      setErrorRemoto('');
      inputRef.current?.focus();
    });

    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = prevOverflow;
    };
  }, [abierto]);

  // Búsqueda remota debounced con AbortController sobre GET /api/erp/busqueda-global?q=
  useEffect(() => {
    const termino = consulta.trim();
    if (!abierto || termino.length < MIN_CARACTERES_REMOTO || typeof obtenerHeadersAuth !== 'function') {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setBuscandoRemoto(true);
      setErrorRemoto('');

      try {
        const headers = (await obtenerHeadersAuth()) || {};
        if (controller.signal.aborted) return;

        const res = await fetch(
          `/api/erp/busqueda-global?q=${encodeURIComponent(termino)}`,
          {
            method: 'GET',
            headers,
            signal: controller.signal,
          }
        );

        if (controller.signal.aborted) return;

        if (!res.ok) {
          setCategoriasRemotas([]);
          setErrorRemoto('No se pudieron consultar registros en este momento.');
          return;
        }

        const data = await res.json();
        if (controller.signal.aborted) return;

        setCategoriasRemotas(Array.isArray(data?.categorias) ? data.categorias : []);
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setCategoriasRemotas([]);
        setErrorRemoto('Sin conexión para buscar registros; los módulos siguen disponibles.');
      } finally {
        if (!controller.signal.aborted) {
          setBuscandoRemoto(false);
        }
      }
    }, DEBOUNCE_BUSQUEDA_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [abierto, consulta, obtenerHeadersAuth]);

  /**
   * Actualiza el texto de búsqueda y limpia resultados remotos si cae debajo del mínimo de caracteres.
   *
   * @param {string} nuevoValor Texto tecleado por el usuario.
   * @returns {void}
   */
  function actualizarConsulta(nuevoValor) {
    setConsulta(nuevoValor);
    setIndiceActivo(0);
    if (nuevoValor.trim().length < MIN_CARACTERES_REMOTO) {
      setCategoriasRemotas([]);
      setBuscandoRemoto(false);
      setErrorRemoto('');
    }
  }

  // Combinación modular agnóstica: Módulos locales (0 ms) + categorías remotas + categoriasExtra
  const gruposFiltrados = useMemo(() => {
    const q = normalizarBusqueda(consulta);

    const modulosCoincidentes = !q
      ? modulos
      : modulos.filter(m => {
          const texto = normalizarBusqueda(
            `${m.nombre || ''} ${m.seccion || ''} ${m.palabrasClave || ''}`
          );
          return texto.includes(q);
        });

    const grupos = [];
    if (modulosCoincidentes.length > 0) {
      grupos.push({
        id: 'modulos',
        titulo: 'Módulos',
        items: modulosCoincidentes,
      });
    }

    if (consulta.trim().length >= MIN_CARACTERES_REMOTO) {
      for (const cat of categoriasRemotas) {
        if (cat && Array.isArray(cat.items) && cat.items.length > 0) {
          grupos.push(cat);
        }
      }
    }

    if (Array.isArray(categoriasExtra)) {
      for (const cat of categoriasExtra) {
        if (cat && Array.isArray(cat.items) && cat.items.length > 0) {
          grupos.push(cat);
        }
      }
    }

    return grupos;
  }, [consulta, modulos, categoriasRemotas, categoriasExtra]);

  // Lista plana derivada para navegación continua por teclado (↑ / ↓ / Enter) entre todas las categorías
  const itemsPlanos = useMemo(() => {
    const planos = [];
    for (const grupo of gruposFiltrados) {
      for (const item of grupo.items) {
        planos.push({ ...item, _grupoId: grupo.id });
      }
    }
    return planos;
  }, [gruposFiltrados]);

  const indiceSeguro =
    itemsPlanos.length === 0 ? -1 : Math.min(indiceActivo, itemsPlanos.length - 1);

  // Asegura que el elemento seleccionado por teclado permanezca visible dentro del scroll
  useEffect(() => {
    if (!abierto || indiceSeguro < 0 || !listaRef.current) return;
    const activoEl = listaRef.current.querySelector(`[data-cmd-idx="${indiceSeguro}"]`);
    activoEl?.scrollIntoView?.({ block: 'nearest' });
  }, [abierto, indiceSeguro]);

  /**
   * Gestiona la navegación por teclado dentro del campo de búsqueda (`↑`, `↓`, `Enter`, `Escape`).
   *
   * @param {React.KeyboardEvent<HTMLInputElement>} e Evento de teclado.
   * @returns {void}
   */
  function manejarTeclado(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCerrar();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (itemsPlanos.length > 0) {
        setIndiceActivo(prev => (prev + 1) % itemsPlanos.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (itemsPlanos.length > 0) {
        setIndiceActivo(prev => (prev - 1 + itemsPlanos.length) % itemsPlanos.length);
      }
      return;
    }

    if (e.key === 'Enter' && indiceSeguro >= 0 && itemsPlanos[indiceSeguro]) {
      e.preventDefault();
      onSeleccionar(itemsPlanos[indiceSeguro]);
      onCerrar();
    }
  }

  if (!abierto || typeof document === 'undefined') return null;

  let contadorGlobal = -1;
  const terminoTrim = consulta.trim();

  return createPortal(
    <div
      className="erp-cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Búsqueda global de SIGE Candy"
      onClick={onCerrar}
    >
      <div className="erp-cmd-modal" onClick={e => e.stopPropagation()}>
        {/* Cabecera con input de búsqueda instantánea + indicador discreto de búsqueda remota */}
        <div className="erp-cmd-search">
          <span className="erp-cmd-search__ico" aria-hidden="true">
            <ErpIcon name="search" size={17} />
          </span>
          <input
            ref={inputRef}
            type="text"
            value={consulta}
            onChange={e => actualizarConsulta(e.target.value)}
            onKeyDown={manejarTeclado}
            placeholder="Buscar módulo, cliente, producto, lote..."
            aria-label="Buscar módulo o registro en SIGE Candy"
            className="erp-cmd-search__input"
          />
          {buscandoRemoto && (
            <span
              className="erp-cmd-spinner"
              role="status"
              aria-label="Buscando registros"
            />
          )}
          {consulta && (
            <button
              type="button"
              onClick={() => {
                actualizarConsulta('');
                inputRef.current?.focus();
              }}
              className="erp-cmd-search__clear"
              aria-label="Limpiar búsqueda"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
          <kbd className="erp-cmd-kbd">Esc</kbd>
        </div>

        {/* Lista agrupada por categorías (Módulos + categorías remotas agnósticas) */}
        <div ref={listaRef} className="erp-cmd-list" role="listbox" aria-label="Resultados de búsqueda">
          {gruposFiltrados.length === 0 ? (
            buscandoRemoto && terminoTrim.length >= MIN_CARACTERES_REMOTO ? (
              <div className="erp-cmd-status" role="status">
                <span className="erp-cmd-spinner" aria-hidden="true" />
                <span>Buscando registros en SIGE Candy...</span>
              </div>
            ) : (
              <div className="erp-cmd-empty">
                <ErpAbejitaIcon variant="contorno" size={40} aria-hidden />
                <p className="erp-cmd-empty__title">Sin coincidencias para &ldquo;{terminoTrim}&rdquo;</p>
                <p className="erp-cmd-empty__sub">
                  Prueba con otro nombre de módulo, cliente, producto, código o lote autorizado.
                </p>
              </div>
            )
          ) : (
            gruposFiltrados.map(grupo => (
              <div key={grupo.id} className="erp-cmd-group">
                <div className="erp-cmd-group__title">{grupo.titulo}</div>
                {grupo.items.map(item => {
                  contadorGlobal += 1;
                  const idx = contadorGlobal;
                  const seleccionado = idx === indiceSeguro;
                  const tituloItem = item.titulo || item.nombre || '';
                  const subtituloItem = item.subtitulo || item.seccion || '';

                  return (
                    <button
                      key={`${grupo.id}-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={seleccionado}
                      data-cmd-idx={idx}
                      onMouseEnter={() => setIndiceActivo(idx)}
                      onClick={() => {
                        onSeleccionar(item);
                        onCerrar();
                      }}
                      className={`erp-cmd-item ${seleccionado ? 'activo' : ''}`}
                    >
                      <span className="erp-cmd-item__ico" aria-hidden="true">
                        <ErpIcon name={item.icono || 'folder'} size={16} />
                      </span>
                      <span className="erp-cmd-item__body">
                        <span className="erp-cmd-item__name">{tituloItem}</span>
                        {subtituloItem && (
                          <span className="erp-cmd-item__meta">{subtituloItem}</span>
                        )}
                      </span>
                      {item.badge && (
                        <span className="erp-cmd-item__badge">{item.badge}</span>
                      )}
                      <span className="erp-cmd-item__go" aria-hidden="true">
                        <ErpIcon name="arrow-right" size={14} />
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}

          {errorRemoto && terminoTrim.length >= MIN_CARACTERES_REMOTO && (
            <div className="erp-cmd-note" role="status">
              {errorRemoto}
            </div>
          )}
        </div>

        {/* Pie discreto con guía de atajos y conteo total */}
        <footer className="erp-cmd-foot">
          <div className="erp-cmd-foot__hints">
            <span>
              <kbd className="erp-cmd-kbd">↑</kbd> <kbd className="erp-cmd-kbd">↓</kbd> navegar
            </span>
            <span>
              <kbd className="erp-cmd-kbd">Enter</kbd> abrir
            </span>
            <span>
              <kbd className="erp-cmd-kbd">Esc</kbd> cerrar
            </span>
          </div>
          <span className="erp-cmd-foot__count">
            {buscandoRemoto && gruposFiltrados.length > 0
              ? 'Buscando registros...'
              : `${itemsPlanos.length} ${itemsPlanos.length === 1 ? 'resultado' : 'resultados'}`}
          </span>
        </footer>
      </div>
    </div>,
    document.body
  );
}
