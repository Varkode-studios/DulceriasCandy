'use client';

/**
 * @module src/components/ecommerce/MiCuentaPanel.jsx
 * @description Portal integral "Mi Cuenta" del comprador en la Tienda en Línea de
 * Dulcerías Candy (accesible en `/mi-cuenta` y en la vista interna `#/cuenta/<seccion>`).
 *
 * Separación estricta de cuentas:
 * - Este módulo atiende EXCLUSIVAMENTE a compradores del E-Commerce registrados en
 *   `tbl_clientes` (nunca consulta ni modifica `tbl_perfiles_usuarios`, reservado para
 *   personal interno de SIGE Candy).
 *
 * Estructura de secciones (`NOMBRES_SECCION`):
 * - Resumen y operación: `inicio`, `pedidos` (con stepper de 4 pasos, modal QR Click & Collect
 *   y reorden inteligente), `plus` (credencial digital Candy Plus y barras de progreso),
 *   `saldo` (monedero auditable Saldo a Favor) y `mensajes` (bandeja derivada de actividad).
 * - Tus productos: `reordenar` (catálogo comprado anteriormente con filtro por categoría),
 *   `favoritos` (Mis favoritos y listas personalizadas sincronizadas con Supabase) y
 *   `listas` (accesos a Piñata y Aguinaldos guardados localmente).
 * - Configuración de cuenta: `config_inicio`, `contacto` (datos + cambio de contraseña),
 *   `direcciones` (envío en Puebla y sucursal preferida), `facturacion` (datos fiscales y
 *   autofacturación CFDI 4.0), `pagos` y `comunicaciones`.
 *
 * Integraciones y persistencia:
 * - API `/api/clientes/perfil`:
 *   - `GET`: carga expediente, pedidos, detalle de pedidos, catálogo/stock vigente,
 *     movimientos de saldo (`tbl_movimientos_saldo`), facturas (`tbl_facturas_clientes`),
 *     listas (`tbl_listas_cliente` / `tbl_lista_items`) y metas Candy Plus (`tbl_config_clientes`).
 *   - `PATCH`: guarda cambios de `perfil`, `direccion` o `facturacion` (CFDI 4.0).
 *   - `POST`: emite autofactura CFDI 4.0 vinculada a un pedido elegible.
 *   - `PUT`: sincroniza mutaciones de listas y favoritos (`crear_lista`, `eliminar_lista`,
 *     `alternar_item`, `actualizar_cantidad`, `quitar_item`).
 * - Supabase Auth (`createClient()`): obtención/refresco de JWT y actualización de contraseña.
 * - `localStorage`: `candy_entrega_v1`, `candy_pinata_v2`, `candy_aguinaldo_v1`,
 *   `candy_msgs_leidos_<id_cliente>` y caché de listas (`@/lib/ecommerce/listasCliente`).
 * - Eventos globales: escucha `candy-listas-actualizadas` (`EVENTO_LISTAS_ACTUALIZADAS`) y
 *   `storage` para reflejar en vivo los corazones marcados desde el catálogo de `TiendaCandy`.
 *
 * Reglas de negocio cubiertas:
 * - Política cero efectivo (`RN_03_03` / `RN_06_02`): seguimiento transparente de Saldo a Favor.
 * - Click & Collect (`RN_05_01` / `RN_05_02`): visualización de folio y código QR de recolección.
 * - Control de agotados (`RN_S08`): al reordenar pedidos o listas, detecta artículos sin stock
 *   y abre modal con hasta 3 alternativas disponibles calculadas en `O(n)` de forma perezosa
 *   (palabras clave en nombre, misma marca + categoría y proximidad de precio).
 * - Notificaciones globales: delega avisos a `notificarTienda(...)` (`@/lib/ecommerce/notificacionesTienda`)
 *   para renderizar el mismo toast píldora unificado (`<TiendaToastHost />`) de toda la tienda.
 * - Autofacturación CFDI 4.0: catálogos SAT (`REGIMENES_SAT`, `USOS_CFDI_SAT`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { createClient } from '@/lib/supabase/client';
import {
  EVENTO_LISTAS_ACTUALIZADAS,
  actualizarCantidadEnLista,
  alternarFavoritoCliente,
  alternarProductoEnLista,
  eliminarListaPersonalizada,
  guardarListasCliente,
  leerListasCliente,
  productoEstaEnLista,
  quitarProductoDeLista
} from '@/lib/ecommerce/listasCliente';
import { CONFIG_PLUS_BASE, normalizarSeccionCuenta } from '@/lib/ecommerce/candyPlusConfig';
import {
  CANAL_SYNC_CUENTA_CLIENTE,
  CANAL_SYNC_REABASTECIMIENTO,
  EVENTO_MENSAJES_ACTUALIZADOS,
  EVENTO_STOCK_ACTUALIZADO,
  notificarMensajesActualizados,
  notificarTienda
} from '@/lib/ecommerce/notificacionesTienda';
import {
  calcularRecomendacionesSimilares,
  normalizarTextoSimilares
} from '@/lib/ecommerce/similaresCatalogo';
import { obtenerEstadoStock } from '@/lib/ecommerce/stockEstado';

const WHATSAPP_TIENDA = '522214349590';
const LLAVE_ENTREGA = 'candy_entrega_v1';
const LLAVE_PINATA = 'candy_pinata_v2';
const LLAVE_BOLSA = 'candy_aguinaldo_v1';

const SUCURSALES = [
  { zona: 'Central de Abasto', lista: ['Corporativo Candy'] },
  {
    zona: 'Centro Histórico',
    lista: [
      '12 Poniente 114, Junior',
      '12 Poniente 119',
      '8 Poniente 318',
      '10 Poniente 109',
      '2 Norte y 8 Oriente',
      '14 Poniente 310-B'
    ]
  },
  { zona: 'Sur de Puebla', lista: ['11 Sur 9515, Club de Golf'] }
];

const REGIMENES_SAT = [
  { value: '601', label: '601 · General de Ley Personas Morales' },
  { value: '605', label: '605 · Sueldos y Salarios e Ingresos Asimilados' },
  { value: '606', label: '606 · Arrendamiento' },
  { value: '612', label: '612 · Personas Físicas con Actividades Empresariales y Profesionales' },
  { value: '616', label: '616 · Sin obligaciones fiscales' },
  { value: '621', label: '621 · Incorporación Fiscal' },
  { value: '626', label: '626 · Régimen Simplificado de Confianza (RESICO)' }
];

const USOS_CFDI_SAT = [
  { value: 'G01', label: 'G01 · Adquisición de mercancías' },
  { value: 'G03', label: 'G03 · Gastos en general' },
  { value: 'S01', label: 'S01 · Sin efectos fiscales' },
  { value: 'CP01', label: 'CP01 · Pagos' }
];

const ETIQUETA_ESTADO_PEDIDO = {
  recibido: { texto: 'Recibido', bg: '#F4EFFA', color: '#3C1053', paso: 1 },
  en_surtido: { texto: 'En surtido', bg: '#FEF3C7', color: '#92400E', paso: 2 },
  listo_recoger: { texto: 'Listo para recoger', bg: '#E0F2FE', color: '#0369A1', paso: 3 },
  en_camino: { texto: 'En camino', bg: '#E0F2FE', color: '#0369A1', paso: 3 },
  entregado: { texto: 'Entregado', bg: '#E8F7EF', color: '#007A3B', paso: 4 },
  completado: { texto: 'Completado', bg: '#E8F7EF', color: '#007A3B', paso: 4 },
  cancelado: { texto: 'Cancelado', bg: '#FDECE8', color: '#C8320A', paso: 0 },
  rechazado: { texto: 'Rechazado', bg: '#FDECE8', color: '#C8320A', paso: 0 }
};

const ETIQUETA_MOTIVO_SALDO = {
  garantia_24h: 'Garantía por producto dañado (24 h)',
  producto_agotado: 'Bonificación por producto agotado',
  ajuste_manual: 'Abono / ajuste administrativo',
  uso_en_pedido: 'Aplicado en compra web'
};

const NOMBRES_SECCION = {
  inicio: 'Inicio',
  pedidos: 'Pedidos',
  plus: 'Candy Plus',
  saldo: 'Saldo a Favor',
  mensajes: 'Mensajes',
  reordenar: 'Volver a pedir',
  favoritos: 'Listas y favoritos',
  listas: 'Piñata y aguinaldos',
  config_inicio: 'Configuración de la cuenta',
  contacto: 'Información de contacto y contraseña',
  direcciones: 'Direcciones y sucursal',
  facturacion: 'Facturación y autofactura',
  pagos: 'Pago y Saldo a Favor',
  comunicaciones: 'Comunicaciones y promociones'
};

/* ─────────── UTILIDADES DE FORMATO Y NORMALIZACIÓN ─────────── */

/**
 * Formatea una cantidad numérica como moneda mexicana (`$1,234.56`).
 *
 * @param {number|string} n - Importe a formatear.
 * @returns {string} Cadena formateada en `es-MX` con 2 decimales.
 */
function dineroMX(n) {
  return '$' + Number(n || 0).toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Convierte una fecha ISO a formato corto legible con hora en `es-MX`.
 *
 * @param {string|null|undefined} iso - Marca temporal ISO 8601.
 * @returns {string} Fecha formateada o `'—'` si es inválida.
 */
function formatoFecha(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

/**
 * Convierte una fecha ISO a formato extendido con día de la semana (p. ej. "lunes, 8 de diciembre").
 *
 * @param {string|null|undefined} iso - Marca temporal ISO 8601.
 * @returns {string} Fecha legible o `'Fecha reciente'` como respaldo.
 */
function formatoFechaLarga(iso) {
  if (!iso) return 'Fecha reciente';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'Fecha reciente';
  return d.toLocaleDateString('es-MX', {
    weekday: 'long',
    day: 'numeric',
    month: 'long'
  });
}

/**
 * Extrae únicamente dígitos numéricos de una cadena (útil para teléfonos y CP).
 *
 * @param {string|number} v - Valor de entrada.
 * @returns {string} Cadena compuesta exclusivamente por dígitos `0-9`.
 */
function soloDigitos(v) {
  return String(v || '').replace(/\D/g, '');
}

/**
 * Enmascara un número celular mostrando solo los últimos 4 dígitos por privacidad en pantalla.
 *
 * @param {string} tel - Teléfono registrado del cliente.
 * @returns {string} Número enmascarado `(xxx)-xxx-1234` o aviso si no hay registro.
 */
function telEnmascarado(tel) {
  const d = soloDigitos(tel);
  if (d.length < 4) return 'Sin celular registrado';
  return `(xxx)-xxx-${d.slice(-4)}`;
}

/**
 * Genera el enlace directo a WhatsApp oficial de Dulcerías Candy con mensaje prellenado.
 *
 * @param {string} msg - Texto del mensaje a codificar en la URL.
 * @returns {string} URL `https://wa.me/...`.
 */
function waLink(msg) {
  return `https://wa.me/${WHATSAPP_TIENDA}?text=${encodeURIComponent(msg)}`;
}

/**
 * Deriva una clave visual determinista de socio Candy Plus (`CANDY-XXXX-XXXX`)
 * a partir del UUID del cliente en `tbl_clientes`.
 *
 * @param {string} [uuid=''] - Identificador `id_cliente`.
 * @returns {string} Clave formateada para mostrar en la credencial digital.
 */
function codigoSocioMembresia(uuid = '') {
  const limpio = String(uuid || '').replace(/[^a-f0-9]/gi, '').toUpperCase();
  const base = (limpio + '74195208').slice(0, 8);
  return `CANDY-${base.slice(0, 4)}-${base.slice(4, 8)}`;
}

/**
 * Formatea la fecha de alta del comprador como etiqueta corta de antigüedad (p. ej. `ABR 2026`).
 *
 * @param {string|null|undefined} iso - Fecha de registro del cliente.
 * @returns {string} Mes y año en mayúsculas.
 */
function miembroDesde(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (isNaN(d.getTime())) return '2026';
  return d.toLocaleDateString('es-MX', { month: 'short', year: 'numeric' }).toUpperCase();
}

/**
 * Normaliza rutas de imagen de producto garantizando una URL relativa válida o ícono de respaldo.
 *
 * @param {string|null|undefined} url - URL absoluta, data URI o ruta relativa de la imagen.
 * @returns {string} Ruta lista para `<img src={...}>`.
 */
function resolverImg(url) {
  if (!url) return '/img/ICONO.png';
  if (url.startsWith('http') || url.startsWith('data:') || url.startsWith('/')) return url;
  return `/${url}`;
}

/**
 * Catálogo interno de íconos SVG lineales utilizados en el portal Mi Cuenta.
 *
 * @param {Object} props
 * @param {string} props.name - Nombre semántico del ícono (`user`, `bag`, `box`, `star`, `wallet`, `heart-filled`, etc.).
 * @param {number} [props.size=18] - Dimensión cuadrada en píxeles.
 * @returns {JSX.Element|null} Elemento `<svg>` decorativo o `null` si no existe.
 */
function Icono({ name, size = 18 }) {
  const esRelleno = name === 'heart-filled';
  const props = {
    className: esRelleno ? 'wmc-svg wmc-svg--filled' : 'wmc-svg',
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: esRelleno ? 'currentColor' : 'none',
    stroke: 'currentColor',
    strokeWidth: '1.85',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true'
  };

  switch (name) {
    case 'user':
      return <svg {...props}><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>;
    case 'bag':
      return <svg {...props}><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" /><line x1="3" y1="6" x2="21" y2="6" /><path d="M16 10a4 4 0 0 1-8 0" /></svg>;
    case 'box':
      return <svg {...props}><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" y1="22.08" x2="12" y2="12" /></svg>;
    case 'star':
      return <svg {...props}><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" /></svg>;
    case 'wallet':
      return <svg {...props}><rect x="2" y="5" width="20" height="14" rx="2.5" /><path d="M16 10h6v4h-6a2 2 0 0 1 0-4z" /></svg>;
    case 'mail':
      return <svg {...props}><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" /><polyline points="22,6 12,13 2,6" /></svg>;
    case 'gear':
      return <svg {...props}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>;
    case 'pin':
      return <svg {...props}><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" /></svg>;
    case 'card':
      return <svg {...props}><rect x="2" y="5" width="20" height="14" rx="2" /><line x1="2" y1="10" x2="22" y2="10" /></svg>;
    case 'file':
      return <svg {...props}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="8" y1="13" x2="16" y2="13" /><line x1="8" y1="17" x2="13" y2="17" /></svg>;
    case 'bell':
      return <svg {...props}><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" /></svg>;
    case 'repeat':
      return <svg {...props}><polyline points="17 1 21 5 17 9" /><path d="M3 11V9a4 4 0 0 1 4-4h14" /><polyline points="7 23 3 19 7 15" /><path d="M21 13v2a4 4 0 0 1-4 4H3" /></svg>;
    case 'truck':
      return <svg {...props}><rect x="1" y="3" width="15" height="13" /><polygon points="16 8 20 8 23 11 23 16 16 16 16 8" /><circle cx="5.5" cy="18.5" r="2.5" /><circle cx="18.5" cy="18.5" r="2.5" /></svg>;
    case 'tag':
      return <svg {...props}><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><line x1="7" y1="7" x2="7.01" y2="7" /></svg>;
    case 'gift':
      return <svg {...props}><polyline points="20 12 20 22 4 22 4 12" /><rect x="2" y="7" width="20" height="5" /><line x1="12" y1="22" x2="12" y2="7" /><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z" /><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z" /></svg>;
    case 'lock':
      return <svg {...props}><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>;
    case 'logout':
      return <svg {...props}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></svg>;
    case 'chevron-right':
      return <svg {...props}><polyline points="9 18 15 12 9 6" /></svg>;
    case 'chevron-down':
      return <svg {...props}><polyline points="6 9 12 15 18 9" /></svg>;
    case 'arrow-left':
      return <svg {...props}><line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" /></svg>;
    case 'search':
      return <svg {...props}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>;
    case 'qr':
      return <svg {...props}><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><path d="M14 14h3v3h-3zM18 18h3v3h-3zM18 14h3M14 19v2" /></svg>;
    case 'shield':
      return <svg {...props}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>;
    case 'check':
      return <svg {...props}><polyline points="20 6 9 17 4 12" /></svg>;
    case 'heart':
    case 'heart-filled':
      return <svg {...props}><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" /></svg>;
    case 'plus':
      return <svg {...props}><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>;
    case 'trash':
      return <svg {...props}><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></svg>;
    case 'list':
      return <svg {...props}><line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" /></svg>;
    default:
      return null;
  }
}

/**
 * Componente principal del portal de cuenta del cliente (`MiCuentaPanel`).
 *
 * Coordina la carga inicial autenticada contra `/api/clientes/perfil`, la sincronización
 * optimista de listas/favoritos, la emisión de autofacturas CFDI 4.0, el reorden con
 * detección de agotados y los formularios de perfil, dirección y contraseña.
 *
 * @param {Object} props
 * @param {string} [props.seccion='inicio'] - Sección activa del portal (clave válida de `NOMBRES_SECCION`).
 * @param {(destino: string) => void} [props.onCambiarSeccion] - Callback para cambiar la sección activa y sincronizar la ruta.
 * @param {(codigo: string, nombre: string, cantidad: number) => void} [props.onAgregarCarrito] - Puente hacia el carrito global de `TiendaCandy`.
 * @param {(agotado: Object, sustituto: Object, cantidad: number) => void} [props.onSustituirAgotado] - Callback opcional para flujos de carrito activo que sustituyen un agotado por una alternativa.
 * @param {(clienteActualizado: Object) => void} [props.onActualizarUsuario] - Notifica a `TiendaCandy` cambios en nombre, saldo o estatus Candy Plus.
 * @param {(silencioso?: boolean) => void} [props.onCerrarSesion] - Cierra sesión en Supabase Auth y limpia estado local del comprador.
 * @param {(destinoHash?: string) => void} [props.onIrATienda] - Regresa al catálogo público o a un ancla específica (p. ej. `#pinata`).
 * @returns {JSX.Element} Interfaz completa del portal Mi Cuenta con menú lateral y modales.
 */
export default function MiCuentaPanel({
  seccion = 'inicio',
  onCambiarSeccion,
  onAgregarCarrito,
  onSustituirAgotado,
  onActualizarUsuario,
  onCerrarSesion,
  onIrATienda
}) {
  const supabase = useMemo(() => createClient(), []);
  const seccionActiva = NOMBRES_SECCION[seccion] ? seccion : 'inicio';

  // Por qué: enlaces profundos externos (como `/mi-cuenta?tab=plus` desde CandyPlusLanding)
  // llegan por query param `?tab=`; se normalizan hacia el estado del panel y se limpia la URL
  // con `replaceState` para no dejar parámetros redundantes en el historial.
  useEffect(() => {
    if (typeof window === 'undefined' || !onCambiarSeccion) return;
    const qs = new URLSearchParams(window.location.search);
    const tabParam = qs.get('tab');
    if (!tabParam) return;
    const destino = normalizarSeccionCuenta(tabParam);
    if (destino !== seccionActiva) {
      onCambiarSeccion(destino);
    }
    try {
      qs.delete('tab');
      const resto = qs.toString();
      window.history.replaceState({}, '', window.location.pathname + (resto ? `?${resto}` : '') + window.location.hash);
    } catch (_) {}
  }, [onCambiarSeccion, seccionActiva]);

  const [cargando, setCargando] = useState(true);
  const [cliente, setCliente] = useState(null);
  const [pedidos, setPedidos] = useState([]);
  const [detallesPorPedido, setDetallesPorPedido] = useState({});
  const [movimientosSaldo, setMovimientosSaldo] = useState([]);
  const [catalogoStock, setCatalogoStock] = useState([]);
  const [facturas, setFacturas] = useState([]);
  const [mensajesDB, setMensajesDB] = useState([]);
  const [configPlus, setConfigPlus] = useState(() => ({ ...CONFIG_PLUS_BASE }));

  // Favoritos y Listas (sincronizados con Supabase)
  const [listasCliente, setListasCliente] = useState([]);
  const [listaActivaId, setListaActivaId] = useState(null);
  const [modalCrearLista, setModalCrearLista] = useState(false);
  const [nombreNuevaLista, setNombreNuevaLista] = useState('');
  const [guardandoLista, setGuardandoLista] = useState(false);
  const [modalAsignarProducto, setModalAsignarProducto] = useState(null);
  const [modalAgregarDesdeCatalogo, setModalAgregarDesdeCatalogo] = useState(false);
  const [busquedaCatalogoLista, setBusquedaCatalogoLista] = useState('');
  const [filtroCatReordenar, setFiltroCatReordenar] = useState('Todos');

  const [resumenListas, setResumenListas] = useState({ pinataPiezas: 0, bolsaPiezas: 0, nBolsas: 20 });
  const [grupoCuentaAbierto, setGrupoCuentaAbierto] = useState(true);
  const [grupoConfigAbierto, setGrupoConfigAbierto] = useState(true);

  const [busquedaPedidos, setBusquedaPedidos] = useState('');
  const [filtroPedidos, setFiltroPedidos] = useState('todo');
  const [pedidoExpandido, setPedidoExpandido] = useState(null);
  const [pedidoQR, setPedidoQR] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [cerrandoQR, setCerrandoQR] = useState(false);
  const [reordenModal, setReordenModal] = useState(null);
  const [cerrandoReorden, setCerrandoReorden] = useState(false);
  const [cantidadesReco, setCantidadesReco] = useState({});
  const [agregadosReco, setAgregadosReco] = useState({});
  const [corazonBurstId, setCorazonBurstId] = useState('');
  const [facturaVista, setFacturaVista] = useState(null);

  const timerCerrarReordenRef = useRef(null);
  const timerCorazonBurstRef = useRef(null);
  const timersAgregadoRecoRef = useRef(new Map());

  // Formularios
  const [formPerfil, setFormPerfil] = useState({
    nombre_completo: '',
    telefono: '',
    acepta_promos_wa: false
  });
  const [formDir, setFormDir] = useState({
    direccion_calle: '',
    direccion_colonia: '',
    direccion_cp: '',
    direccion_referencias: '',
    sucursal_preferida: 'Corporativo Candy'
  });
  const [formFiscal, setFormFiscal] = useState({
    rfc: '',
    razon_social: '',
    regimen_fiscal: '612',
    uso_cfdi: 'G03',
    cp_fiscal: '',
    correo_facturacion: ''
  });
  const [folioAutofactura, setFolioAutofactura] = useState('');
  const [facturandoId, setFacturandoId] = useState(null);
  const [formClave, setFormClave] = useState({ nueva: '', confirmar: '' });
  const [verNuevaClave, setVerNuevaClave] = useState(false);
  const [verConfClave, setVerConfClave] = useState(false);
  const [guardandoPerfil, setGuardandoPerfil] = useState(false);
  const [guardandoDir, setGuardandoDir] = useState(false);
  const [guardandoFiscal, setGuardandoFiscal] = useState(false);
  const [guardandoClave, setGuardandoClave] = useState(false);

  /* ─────────── AVISOS GLOBALES (TOAST PÍLDORA), SESIÓN Y SINCRONIZACIÓN ─────────── */

  /**
   * Despacha notificaciones usando el bus global `notificarTienda` (`<TiendaToastHost />`),
   * unificando el estilo píldora y sus animaciones entre la tienda pública y Mi Cuenta.
   *
   * @param {string} titulo - Encabezado breve del aviso.
   * @param {string} [mensaje=''] - Detalle complementario opcional (p. ej. nombre del producto).
   * @param {'exito'|'error'|'marca'|'neutro'|'alerta'} [tipo='exito'] - Variante semántica.
   * @param {'check'|'error'|'alerta'|'favorito'|'favorito-off'|'carrito'|'info'|null} [icono=null] - Ícono SVG opcional.
   */
  function mostrarAviso(titulo, mensaje = '', tipo = 'exito', icono = null) {
    const tipoFinal = tipo === 'error' ? 'error' : tipo === 'marca' ? 'marca' : tipo === 'neutro' ? 'neutro' : tipo === 'alerta' ? 'alerta' : 'exito';
    const iconoFinal = icono || (tipoFinal === 'error' ? 'error' : tipoFinal === 'alerta' ? 'alerta' : 'check');
    notificarTienda({
      titulo,
      mensaje,
      tipo: tipoFinal,
      icono: iconoFinal
    });
  }

  /**
   * Cierra el modal de productos agotados / similares con animación simétrica de salida
   * (`210ms`) antes de desmontarlo y limpia las cantidades/estados temporales.
   */
  const cerrarReordenModal = useCallback(() => {
    if (!reordenModal || cerrandoReorden) return;
    setCerrandoReorden(true);
    if (timerCerrarReordenRef.current) clearTimeout(timerCerrarReordenRef.current);
    timerCerrarReordenRef.current = setTimeout(() => {
      setReordenModal(null);
      setCerrandoReorden(false);
      setCantidadesReco({});
      setAgregadosReco({});
      timerCerrarReordenRef.current = null;
    }, 210);
  }, [reordenModal, cerrandoReorden]);

  // Cierre accesible con tecla Escape cuando el modal de similares/agotados está abierto.
  useEffect(() => {
    if (!reordenModal) return undefined;
    function alPresionarTecla(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        cerrarReordenModal();
      }
    }
    window.addEventListener('keydown', alPresionarTecla);
    return () => window.removeEventListener('keydown', alPresionarTecla);
  }, [reordenModal, cerrarReordenModal]);

  // Limpieza segura de temporizadores al desmontar MiCuentaPanel.
  useEffect(() => {
    const mapaTimers = timersAgregadoRecoRef.current;
    return () => {
      if (timerCerrarReordenRef.current) clearTimeout(timerCerrarReordenRef.current);
      if (timerCorazonBurstRef.current) clearTimeout(timerCorazonBurstRef.current);
      mapaTimers.forEach(t => clearTimeout(t));
      mapaTimers.clear();
    };
  }, []);

  /**
   * Lee de `localStorage` el conteo de piezas guardadas en las herramientas locales
   * "Llena tu piñata" (`candy_pinata_v2`) y "Arma tus aguinaldos" (`candy_aguinaldo_v1`).
   */
  function leerListasLocales() {
    try {
      const pin = JSON.parse(localStorage.getItem(LLAVE_PINATA) || '{}');
      const pinPzas = Object.values(pin).reduce((a, b) => a + (Number(b) > 0 ? Number(b) : 0), 0);
      const bol = JSON.parse(localStorage.getItem(LLAVE_BOLSA) || '{}');
      const bolPzas = Object.values(bol.items || {}).reduce((a, b) => a + (Number(b) > 0 ? Number(b) : 0), 0);
      setResumenListas({ pinataPiezas: pinPzas, bolsaPiezas: bolPzas, nBolsas: Number(bol.n || 20) });
    } catch (_) {}
  }

  /**
   * Obtiene el `access_token` vigente de Supabase Auth intentando refrescar la sesión
   * automáticamente si el token local expiró antes de invocar endpoints protegidos.
   *
   * @returns {Promise<string|null>} JWT Bearer válido o `null` si no existe sesión activa.
   */
  const obtenerTokenActivo = useCallback(async () => {
    const { data: sessData } = await supabase.auth.getSession();
    if (sessData?.session?.access_token) return sessData.session.access_token;
    const { data: refData } = await supabase.auth.refreshSession();
    return refData?.session?.access_token || null;
  }, [supabase]);

  // Referencias estables para refresco en segundo plano sin re-suscribir canales Realtime
  const seqExpedienteRef = useRef(0);
  const saldoPrevioRef = useRef(null);
  const onActualizarUsuarioRef = useRef(onActualizarUsuario);
  const onCerrarSesionRef = useRef(onCerrarSesion);

  useEffect(() => {
    onActualizarUsuarioRef.current = onActualizarUsuario;
    onCerrarSesionRef.current = onCerrarSesion;
  }, [onActualizarUsuario, onCerrarSesion]);

  /**
   * Envía una mutación de listas o favoritos mediante `PUT /api/clientes/perfil` y,
   * cuando el servidor responde con la lista canónica actualizada, reconcilia estado
   * local y `localStorage` (notificando también a `TiendaCandy` vía `EVENTO_LISTAS_ACTUALIZADAS`).
   *
   * @param {Object} bodyPayload - Cuerpo de acción (`accion`, `id_lista`, `nombre`, `producto`, `codigo_barras`, `cantidad`).
   * @returns {Promise<{ ok: boolean, data?: Object, error?: string }>} Resultado de la operación remota.
   */
  async function sincronizarListaServidor(bodyPayload) {
    if (!cliente?.id_cliente) return { ok: false, error: 'Sesión no disponible.' };
    try {
      const token = await obtenerTokenActivo();
      if (!token) return { ok: false, error: 'Tu sesión expiró. Inicia sesión de nuevo.' };

      const res = await fetch('/api/clientes/perfil', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify(bodyPayload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: data.error || 'No se pudo actualizar tu lista.' };
      }

      if (Array.isArray(data.listas)) {
        setListasCliente(data.listas);
        guardarListasCliente(cliente.id_cliente, data.listas);
      }
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err.message || 'Error de conexión al guardar la lista.' };
    }
  }

  /**
   * Consulta `GET /api/clientes/perfil` para sincronizar el expediente del comprador, Saldo a Favor,
   * movimientos, pedidos, facturas, listas y reglas Candy Plus.
   *
   * Por qué: se soporta modo `silencioso: true` para actualizaciones en tiempo real (Supabase Realtime
   * y `BroadcastChannel`) sin mostrar loader de pantalla completa, sin mover el scroll y sin
   * sobrescribir formularios que el cliente pudiera estar editando.
   *
   * @param {{ silencioso?: boolean }} [opciones]
   * @returns {Promise<void>}
   */
  const cargarExpedienteCompleto = useCallback(
    async ({ silencioso = false } = {}) => {
      const miSeq = ++seqExpedienteRef.current;
      if (!silencioso) setCargando(true);

      try {
        const token = await obtenerTokenActivo();
        if (miSeq !== seqExpedienteRef.current) return;

        if (!token) {
          onCerrarSesionRef.current?.(true);
          return;
        }

        const res = await fetch('/api/clientes/perfil', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store'
        });
        const payload = await res.json().catch(() => ({}));
        if (miSeq !== seqExpedienteRef.current) return;

        if (!res.ok || !payload.cliente) {
          if (res.status === 401 || res.status === 403) {
            onCerrarSesionRef.current?.(true);
          }
          if (!silencioso) setCargando(false);
          return;
        }

        const cliData = payload.cliente;
        const saldoNuevo = Number(cliData.saldo_a_favor || 0);
        const saldoAnterior = saldoPrevioRef.current;
        saldoPrevioRef.current = saldoNuevo;

        setCliente(cliData);

        if (Array.isArray(payload.listas)) {
          setListasCliente(payload.listas);
          guardarListasCliente(cliData.id_cliente, payload.listas);
        } else if (!silencioso) {
          setListasCliente(leerListasCliente(cliData.id_cliente));
        }

        onActualizarUsuarioRef.current?.(cliData);

        // Solo inicializamos los formularios editables en la carga inicial para no pisar capturas activas
        if (!silencioso) {
          setFormPerfil({
            nombre_completo: cliData.nombre_completo || '',
            telefono: cliData.telefono || '',
            acepta_promos_wa: Boolean(cliData.acepta_promos_wa)
          });
          setFormDir({
            direccion_calle: cliData.direccion_calle || '',
            direccion_colonia: cliData.direccion_colonia || '',
            direccion_cp: cliData.direccion_cp || '',
            direccion_referencias: cliData.direccion_referencias || '',
            sucursal_preferida: cliData.sucursal_preferida || 'Corporativo Candy'
          });
          setFormFiscal({
            rfc: cliData.rfc || '',
            razon_social: cliData.razon_social || '',
            regimen_fiscal: cliData.regimen_fiscal || '612',
            uso_cfdi: cliData.uso_cfdi || 'G03',
            cp_fiscal: cliData.cp_fiscal || cliData.direccion_cp || '',
            correo_facturacion: cliData.correo_facturacion || cliData.correo || ''
          });
        } else if (saldoAnterior !== null && Math.abs(saldoNuevo - saldoAnterior) > 0.001) {
          const subio = saldoNuevo > saldoAnterior;
          notificarTienda({
            titulo: 'Saldo a Favor actualizado',
            mensaje: `Nuevo disponible: ${dineroMX(saldoNuevo)}`,
            tipo: subio ? 'exito' : 'marca',
            icono: 'check',
            duracion: 3400
          });
        }

        if (payload.configPlus) {
          setConfigPlus({
            plus_min_pedidos: Number(payload.configPlus.plus_min_pedidos ?? 10),
            plus_min_monto: Number(payload.configPlus.plus_min_monto ?? 5000),
            plus_envio_gratis: Boolean(payload.configPlus.plus_envio_gratis ?? true),
            plus_envio_gratis_minimo: Number(payload.configPlus.plus_envio_gratis_minimo ?? 400),
            plus_descuento_pct: Number(payload.configPlus.plus_descuento_pct ?? 0)
          });
        }

        setMovimientosSaldo(payload.movimientosSaldo || []);
        setPedidos(payload.pedidos || []);
        setDetallesPorPedido(payload.detallesPorPedido || {});
        setCatalogoStock(payload.catalogoStock || []);
        setFacturas(payload.facturas || []);
        const msgsPersistidos = Array.isArray(payload.mensajesDB) ? payload.mensajesDB : [];
        setMensajesDB(msgsPersistidos);
        notificarMensajesActualizados(msgsPersistidos.filter(m => !m.leido).length);
      } catch (err) {
        console.error('[MiCuentaPanel]:', err);
      } finally {
        if (!silencioso && miSeq === seqExpedienteRef.current) setCargando(false);
      }
    },
    [obtenerTokenActivo]
  );

  // Carga inicial completa del expediente del comprador (GET /api/clientes/perfil).
  useEffect(() => {
    leerListasLocales();
    cargarExpedienteCompleto({ silencioso: false });
    return () => {
      seqExpedienteRef.current += 1;
    };
  }, [cargarExpedienteCompleto]);

  // Sincronización en tiempo real sin F5 (Saldo a Favor, historial de movimientos, Candy Plus,
  // pedidos y estatus de cuenta): combina Supabase Realtime + BroadcastChannel local + foco/visibilidad.
  useEffect(() => {
    const idCli = cliente?.id_cliente;
    if (!idCli) return;

    let timerDebounce = null;
    let canalBroadcast = null;
    let ultimoSyncFoco = 0;

    const dispararRefresco = (inmediato = false) => {
      if (timerDebounce) clearTimeout(timerDebounce);
      timerDebounce = setTimeout(
        () => {
          timerDebounce = null;
          cargarExpedienteCompleto({ silencioso: true });
        },
        inmediato ? 60 : 180
      );
    };

    const canalRealtime = supabase
      .channel(`mi-cuenta-vivo-${idCli}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'tbl_clientes', filter: `id_cliente=eq.${idCli}` },
        () => dispararRefresco()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tbl_movimientos_saldo', filter: `id_cliente=eq.${idCli}` },
        () => dispararRefresco()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tbl_pedidos', filter: `id_cliente=eq.${idCli}` },
        () => dispararRefresco()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tbl_config_clientes' },
        () => dispararRefresco()
      )
      .subscribe();

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        canalBroadcast = new BroadcastChannel(CANAL_SYNC_CUENTA_CLIENTE);
        canalBroadcast.onmessage = (ev) => {
          const destino = ev?.data?.id_cliente;
          if (!destino || String(destino) === String(idCli)) {
            dispararRefresco(true);
          }
        };
      }
    } catch (_) {}

    const alRetomarFoco = () => {
      if (document.visibilityState !== 'visible') return;
      const ahora = Date.now();
      if (ahora - ultimoSyncFoco < 2000) return;
      ultimoSyncFoco = ahora;
      dispararRefresco();
    };

    document.addEventListener('visibilitychange', alRetomarFoco);
    window.addEventListener('focus', alRetomarFoco);

    return () => {
      if (timerDebounce) clearTimeout(timerDebounce);
      document.removeEventListener('visibilitychange', alRetomarFoco);
      window.removeEventListener('focus', alRetomarFoco);
      try {
        canalBroadcast?.close();
      } catch (_) {}
      supabase.removeChannel(canalRealtime);
    };
  }, [cliente?.id_cliente, supabase, cargarExpedienteCompleto]);

  // Sincronización en tiempo real si se modifica un favorito desde la tienda
  useEffect(() => {
    if (!cliente?.id_cliente) return;
    const sincronizar = () => setListasCliente(leerListasCliente(cliente.id_cliente));
    window.addEventListener(EVENTO_LISTAS_ACTUALIZADAS, sincronizar);
    window.addEventListener('storage', sincronizar);
    return () => {
      window.removeEventListener(EVENTO_LISTAS_ACTUALIZADAS, sincronizar);
      window.removeEventListener('storage', sincronizar);
    };
  }, [cliente?.id_cliente]);

  const stockListasEnVueloRef = useRef(false);
  const ultimoSyncStockListasRef = useRef(0);
  const listasClienteRef = useRef(listasCliente);

  useEffect(() => {
    listasClienteRef.current = listasCliente;
  }, [listasCliente]);

  /**
   * Fusiona en sitio los registros actualizados provenientes de `GET /api/productos/stock`
   * dentro de `catalogoStock` sin reiniciar el scroll ni perder el estado de Favoritos/Listas.
   *
   * @param {Array<Object>} [productosStock=[]] - Productos con `stock_web`, `disponible` y `precio_unitario`.
   */
  const aplicarActualizacionStock = useCallback((productosStock = []) => {
    if (!Array.isArray(productosStock) || productosStock.length === 0) return;

    const porId = new Map();
    const porCod = new Map();
    productosStock.forEach(p => {
      if (p.id_producto != null) porId.set(Number(p.id_producto), p);
      if (p.codigo_barras) porCod.set(String(p.codigo_barras).trim().toLowerCase(), p);
    });

    setCatalogoStock(prev => {
      if (!Array.isArray(prev) || prev.length === 0) return prev;
      let huboCambio = false;
      const siguiente = prev.map(item => {
        const hit =
          porId.get(Number(item.id_producto)) ||
          porCod.get(String(item.codigo_barras || '').trim().toLowerCase());
        if (!hit) return item;

        const nuevoStock = Math.max(0, Number(hit.stock_web || 0));
        const nuevaDisp = Boolean(hit.disponible);
        const nuevoPrecio = Number(hit.precio_unitario ?? item.precio_unitario ?? 0);

        if (
          Number(item.stock_web || 0) === nuevoStock &&
          Boolean(item.disponible) === nuevaDisp &&
          Number(item.precio_unitario || 0) === nuevoPrecio
        ) {
          return item;
        }
        huboCambio = true;
        return {
          ...item,
          stock_web: nuevoStock,
          disponible: nuevaDisp,
          precio_unitario: nuevoPrecio,
          imagen_url: hit.imagen_url || item.imagen_url
        };
      });
      return huboCambio ? siguiente : prev;
    });
  }, []);

  /**
   * Revalida de forma ligera (`GET /api/productos/stock?ids=...`) únicamente las existencias de los
   * productos presentes en Favoritos y Listas personalizadas del cliente para que el estado
   * `Disponible` <-> `Agotado` ("Ver similares") se actualice sin refrescar (`F5`).
   *
   * @param {{ forzar?: boolean, idsExtra?: Array<string|number> }} [opciones]
   * @returns {Promise<void>}
   */
  const revalidarStockListasEnVivo = useCallback(async ({ forzar = false, idsExtra = [] } = {}) => {
    if (stockListasEnVueloRef.current) return;
    const ahora = Date.now();
    if (!forzar && ahora - ultimoSyncStockListasRef.current < 5000) return;

    const idsSet = new Set();
    (idsExtra || []).forEach(v => {
      const s = String(v || '').trim();
      if (s && idsSet.size < 100) idsSet.add(s);
    });
    (listasClienteRef.current || []).forEach(l => {
      (l.items || []).forEach(it => {
        if (idsSet.size >= 100) return;
        const clave = String(it.codigo_barras || it.id_producto || '').trim();
        if (clave) idsSet.add(clave);
      });
    });

    if (idsSet.size === 0) return;

    stockListasEnVueloRef.current = true;
    ultimoSyncStockListasRef.current = ahora;

    try {
      const res = await fetch(
        `/api/productos/stock?ids=${encodeURIComponent(Array.from(idsSet).join(','))}`,
        { cache: 'no-store' }
      );
      if (!res.ok) return;
      const payload = await res.json().catch(() => ({}));
      if (Array.isArray(payload.productos) && payload.productos.length > 0) {
        aplicarActualizacionStock(payload.productos);
      }
    } catch (_) {
      // Silencioso: no interrumpe la navegación en Mi cuenta
    } finally {
      stockListasEnVueloRef.current = false;
    }
  }, [aplicarActualizacionStock]);

  // Al entrar a Favoritos/Listas o Volver a pedir, valida stock fresco de inmediato sin F5
  useEffect(() => {
    if (seccionActiva !== 'listas' && seccionActiva !== 'reordenar') return;
    const timer = setTimeout(() => {
      revalidarStockListasEnVivo({ forzar: true });
    }, 0);
    return () => clearTimeout(timer);
  }, [seccionActiva, revalidarStockListasEnVivo]);

  // Escucha existencias actualizadas desde TiendaCandy, cambio de visibilidad y pings de SIGE Candy
  useEffect(() => {
    const manejarEventoStock = (e) => {
      const lista = e?.detail?.productos;
      if (Array.isArray(lista) && lista.length > 0) {
        aplicarActualizacionStock(lista);
      }
    };
    const manejarVisibilidad = () => {
      if (document.visibilityState === 'visible') {
        revalidarStockListasEnVivo();
      }
    };

    window.addEventListener(EVENTO_STOCK_ACTUALIZADO, manejarEventoStock);
    document.addEventListener('visibilitychange', manejarVisibilidad);

    let canal = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        canal = new BroadcastChannel(CANAL_SYNC_REABASTECIMIENTO);
        canal.onmessage = (ev) => {
          const tipo = ev?.data?.tipo;
          if (tipo === 'stock_actualizado' || tipo === 'reabastecimiento') {
            const idsPing = Array.isArray(ev?.data?.ids) ? ev.data.ids : [];
            revalidarStockListasEnVivo({ forzar: true, idsExtra: idsPing });
          }
        };
      }
    } catch (_) {}

    return () => {
      window.removeEventListener(EVENTO_STOCK_ACTUALIZADO, manejarEventoStock);
      document.removeEventListener('visibilitychange', manejarVisibilidad);
      try {
        canal?.close();
      } catch (_) {}
    };
  }, [aplicarActualizacionStock, revalidarStockListasEnVivo]);

  /* ─────────── REORDEN INTELIGENTE Y RECOMENDACIONES ANTE AGOTADOS ─────────── */

  // Mapa rápido de disponibilidad y buscador de recomendaciones similares
  const mapaCatalogo = useMemo(() => {
    const porCodigo = new Map();
    const porNombre = new Map();
    catalogoStock.forEach(p => {
      porCodigo.set(String(p.codigo_barras).trim().toLowerCase(), p);
      porNombre.set(String(p.nombre_dulce || '').trim().toLowerCase(), p);
    });
    return { porCodigo, porNombre };
  }, [catalogoStock]);

  /**
   * Localiza un producto en el snapshot vigente de catálogo/stock usando primero
   * código de barras exacto y, como respaldo, coincidencia normalizada por nombre.
   *
   * @param {string} codigo - Código de barras o identificador guardado en pedido/lista.
   * @param {string} nombre - Nombre del dulce para respaldo si el código cambió.
   * @returns {Object|null} Registro del catálogo con disponibilidad y `stock_web`, o `null`.
   */
  const buscarProductoEnCatalogo = useCallback((codigo, nombre) => {
    if (codigo) {
      const hitCod = mapaCatalogo.porCodigo.get(String(codigo).trim().toLowerCase());
      if (hitCod) return hitCod;
    }
    if (nombre) {
      const hitNom = mapaCatalogo.porNombre.get(String(nombre).trim().toLowerCase());
      if (hitNom) return hitNom;
    }
    return null;
  }, [mapaCatalogo]);

  /**
   * Sugiere hasta 3 productos disponibles en `O(n)` excluyendo duplicados del contexto activo.
   *
   * @param {Object|null} prodCatalogo - Registro original en catálogo (si aún existe).
   * @param {string} nombreOriginal - Nombre histórico del dulce agotado.
   * @param {Set<string>|null} [excluidosSet=null] - Conjunto opcional de claves ya presentes en la lista o pedido.
   * @param {number} [precioRef=0] - Precio de referencia para desempatar por cercanía.
   * @returns {Object[]} Arreglo de hasta 3 productos sustitutos con stock disponible.
   */
  const recomendarAlternativas = useCallback(
    (prodCatalogo, nombreOriginal, excluidosSet = null, precioRef = 0) =>
      calcularRecomendacionesSimilares(catalogoStock, prodCatalogo, nombreOriginal, excluidosSet, precioRef),
    [catalogoStock]
  );

  // Cálculo perezoso de similares únicamente mientras el modal de agotados esté abierto.
  // Por qué: evita recalcular recomendaciones sobre 500+ productos en segundo plano cuando el modal está cerrado.
  const reordenAgotadosResueltos = useMemo(() => {
    if (!reordenModal || !Array.isArray(reordenModal.agotados)) return [];

    const excluidos = new Set();
    (reordenModal.codigosContexto || []).forEach(c => {
      const k = String(c || '').trim().toLowerCase();
      if (k) excluidos.add(k);
    });

    return reordenModal.agotados.map(ag => {
      const prodCat = ag.prodCatalogo || buscarProductoEnCatalogo(ag.codigo_barras, ag.nombre);
      return {
        ...ag,
        recomendaciones: calcularRecomendacionesSimilares(
          catalogoStock,
          prodCat,
          ag.nombre,
          excluidos,
          Number(ag.precio_unitario || 0)
        )
      };
    });
  }, [reordenModal, catalogoStock, buscarProductoEnCatalogo]);

  /**
   * Abre el modal de productos agotados / similares reiniciando estados transitorios de cierre y cantidad.
   *
   * @param {Object} configModal - Contexto del modal (`folio`, `origen`, `agregados`, `agotados`, `codigosContexto`).
   */
  function abrirReordenModal(configModal) {
    if (timerCerrarReordenRef.current) {
      clearTimeout(timerCerrarReordenRef.current);
      timerCerrarReordenRef.current = null;
    }
    setCerrandoReorden(false);
    setCantidadesReco({});
    setAgregadosReco({});
    setReordenModal(configModal);
  }

  /**
   * Vuelve a agregar al carrito todos los artículos disponibles de un pedido previo,
   * respetando el `stock_web` vigente. Si alguno está agotado, abre el modal de
   * reorden (`reordenModal`) con sugerencias sustitutas calculadas perezosamente.
   *
   * @param {Object} pedidoObj - Registro del pedido (`tbl_pedidos`) seleccionado por el cliente.
   */
  function volverAPedirCompleto(pedidoObj) {
    const items = detallesPorPedido[pedidoObj.id_pedido] || [];
    if (items.length === 0) {
      mostrarAviso('Sin productos', 'Este pedido no tiene artículos para volver a pedir.', 'error');
      return;
    }

    const agregados = [];
    const agotados = [];
    const codigosContexto = [];

    items.forEach(it => {
      const enCat = buscarProductoEnCatalogo(it.codigo_barras, it.nombre_producto);
      const disponible = catalogoStock.length === 0 ? true : Boolean(enCat?.disponible);
      if (enCat?.codigo_barras) codigosContexto.push(enCat.codigo_barras);
      if (it.codigo_barras) codigosContexto.push(it.codigo_barras);
      if (it.nombre_producto) codigosContexto.push(normalizarTextoSimilares(it.nombre_producto));

      if (disponible && (enCat?.codigo_barras || it.codigo_barras)) {
        const codigoFinal = enCat?.codigo_barras || it.codigo_barras;
        const cant = Math.min(Number(it.cantidad || 1), enCat?.stock_web || 20);
        if (onAgregarCarrito) onAgregarCarrito(codigoFinal, it.nombre_producto, cant);
        agregados.push({ nombre: it.nombre_producto, cantidad: cant });
      } else {
        agotados.push({
          codigo_barras: enCat?.codigo_barras || it.codigo_barras || '',
          nombre: it.nombre_producto,
          presentacion: it.presentacion || 'Pieza',
          precio_unitario: Number(enCat?.precio_unitario ?? it.precio_unitario ?? 0),
          prodCatalogo: enCat
        });
      }
    });

    if (agotados.length > 0) {
      abrirReordenModal({
        folio: pedidoObj.folio || `#${pedidoObj.id_pedido}`,
        origen: 'pedido',
        agregados,
        agotados,
        codigosContexto
      });
    } else if (agregados.length > 0) {
      mostrarAviso(
        'Productos listos en tu carrito',
        `Se agregaron ${agregados.length} artículo(s) del pedido ${pedidoObj.folio || `#${pedidoObj.id_pedido}`}.`,
        'exito',
        'carrito'
      );
    }
  }

  // Acciones de Favoritos y Listas (optimistas + persistidas en Supabase)
  const listaFavoritos = useMemo(
    () =>
      listasCliente.find(l => l.esFavoritos || l.id === 'favoritos') || {
        id: 'favoritos',
        nombre: 'Mis favoritos',
        esFavoritos: true,
        items: []
      },
    [listasCliente]
  );

  // Índice O(1) de favoritos para validar el estado del corazón sin recorridos lineales por tarjeta.
  const favoritosSet = useMemo(() => {
    const set = new Set();
    (listaFavoritos.items || []).forEach(it => {
      const cod = String(it.codigo_barras || '').trim().toLowerCase();
      const nom = String(it.nombre_dulce || '').trim().toLowerCase();
      if (cod) set.add(cod);
      if (nom) set.add(nom);
    });
    return set;
  }, [listaFavoritos]);

  /**
   * Verifica en tiempo `O(1)` si un producto pertenece a "Mis favoritos".
   *
   * @param {string} [codigo] - Código de barras del producto.
   * @param {string} [nombre] - Nombre del producto como respaldo.
   * @returns {boolean} `true` si el producto ya está guardado en favoritos.
   */
  const esFavoritoRapido = useCallback(
    (codigo, nombre) => {
      const cod = String(codigo || '').trim().toLowerCase();
      if (cod && favoritosSet.has(cod)) return true;
      const nom = String(nombre || '').trim().toLowerCase();
      return Boolean(nom && favoritosSet.has(nom));
    },
    [favoritosSet]
  );

  const listaSeleccionada = useMemo(
    () => listasCliente.find(l => l.id === listaActivaId) || null,
    [listasCliente, listaActivaId]
  );

  const totalArticulosGuardados = useMemo(
    () => listasCliente.reduce((acc, l) => acc + (l.items?.length || 0), 0),
    [listasCliente]
  );

  const catalogoFiltradoParaLista = useMemo(() => {
    const q = busquedaCatalogoLista.trim().toLowerCase();
    const base = catalogoStock.filter(p => p.disponible !== false);
    if (!q) return base.slice(0, 14);
    return base
      .filter(p =>
        `${p.nombre_dulce || ''} ${p.codigo_barras || ''} ${p.presentacion || ''}`
          .toLowerCase()
          .includes(q)
      )
      .slice(0, 20);
  }, [catalogoStock, busquedaCatalogoLista]);

  /* ─────────── GESTIÓN DE LISTAS Y FAVORITOS (UI OPTIMISTA + SUPABASE) ─────────── */

  /**
   * Normaliza un producto proveniente de pedidos, catálogo o listas al contrato esperado
   * por `@/lib/ecommerce/listasCliente` y `PUT /api/clientes/perfil`.
   *
   * @param {Object} prod - Objeto producto en formato de catálogo, pedido o ítem de lista.
   * @returns {{ id_producto: number|null, codigo_barras: string, nombre_dulce: string, presentacion: string, precio_unitario: number, imagen_url: string|null, cantidad: number }}
   */
  function construirPayloadProducto(prod) {
    return {
      id_producto: prod?.id_producto ?? null,
      codigo_barras: String(prod?.codigo_barras || prod?.codigo || prod?.nombre_dulce || prod?.nombre || '').trim(),
      nombre_dulce: String(prod?.nombre_dulce || prod?.nombre || 'Producto Dulcerías Candy').trim(),
      presentacion: prod?.presentacion || 'Pieza',
      precio_unitario: Number(prod?.precio_unitario ?? prod?.precio ?? 0),
      imagen_url: prod?.imagen_url || prod?.imagen || null,
      cantidad: Math.max(1, Number(prod?.cantidad || 1))
    };
  }

  /**
   * Agrega o quita un producto de la lista principal "Mis favoritos" aplicando actualización
   * optimista local, destello temporal en el corazón activado, toast píldora global y
   * persistencia posterior en Supabase (`tbl_lista_items`).
   *
   * @param {Object} prod - Producto a alternar en favoritos.
   * @param {string} [claveAnim=''] - Clave única de tarjeta para activar la animación temporal `.like-burst`.
   */
  async function manejarToggleFavorito(prod, claveAnim = '') {
    if (!cliente?.id_cliente) return;
    const payloadProd = construirPayloadProducto(prod);

    // Respuesta inmediata
    const { listas, agregado } = alternarFavoritoCliente(cliente.id_cliente, payloadProd);
    setListasCliente(listas);

    if (agregado) {
      const claveBurst = claveAnim || String(payloadProd.codigo_barras || payloadProd.nombre_dulce);
      setCorazonBurstId(claveBurst);
      if (timerCorazonBurstRef.current) clearTimeout(timerCorazonBurstRef.current);
      timerCorazonBurstRef.current = setTimeout(() => {
        setCorazonBurstId('');
        timerCorazonBurstRef.current = null;
      }, 580);
    }

    notificarTienda({
      titulo: agregado ? 'Guardado en Mis favoritos' : 'Quitado de Mis favoritos',
      mensaje: payloadProd.nombre_dulce,
      tipo: agregado ? 'marca' : 'neutro',
      icono: agregado ? 'favorito' : 'favorito-off'
    });

    const r = await sincronizarListaServidor({
      accion: 'alternar_item',
      id_lista: 'favoritos',
      producto: payloadProd
    });
    if (!r.ok) {
      mostrarAviso('No se pudo sincronizar', r.error, 'error');
    }
  }

  /**
   * Crea una nueva lista personalizada en servidor (`tbl_listas_cliente`) y la selecciona
   * automáticamente al completarse el guardado.
   *
   * @param {React.FormEvent} e - Evento submit del formulario del modal de creación.
   */
  async function manejarCrearLista(e) {
    e.preventDefault();
    const nombreLimpio = nombreNuevaLista.trim();
    if (!cliente?.id_cliente || !nombreLimpio || guardandoLista) return;

    setGuardandoLista(true);
    try {
      const r = await sincronizarListaServidor({
        accion: 'crear_lista',
        nombre: nombreLimpio
      });
      if (!r.ok) {
        mostrarAviso('No se pudo crear la lista', r.error, 'error');
        return;
      }

      setNombreNuevaLista('');
      setModalCrearLista(false);
      if (r.data?.nuevaId) {
        setListaActivaId(r.data.nuevaId);
      }
      mostrarAviso('Lista creada', `Ya puedes agregar dulces a "${nombreLimpio}".`);
    } finally {
      setGuardandoLista(false);
    }
  }

  /**
   * Elimina una lista personalizada (nunca permite borrar la lista protegida `esFavoritos`).
   *
   * @param {{ id: string, nombre: string, esFavoritos?: boolean }} lista - Lista objetivo.
   */
  async function manejarEliminarLista(lista) {
    if (!cliente?.id_cliente || lista.esFavoritos) return;

    const actualizadas = eliminarListaPersonalizada(cliente.id_cliente, lista.id);
    setListasCliente(actualizadas);
    if (listaActivaId === lista.id) setListaActivaId(null);
    mostrarAviso('Lista eliminada', `Se eliminó "${lista.nombre}".`);

    const r = await sincronizarListaServidor({
      accion: 'eliminar_lista',
      id_lista: lista.id
    });
    if (!r.ok) {
      mostrarAviso('Error al eliminar en servidor', r.error, 'error');
    }
  }

  /**
   * Agrega o retira un producto dentro de una lista específica (`favoritos` o personalizada).
   *
   * @param {string} idLista - Identificador de la lista destino.
   * @param {Object} prod - Producto a alternar.
   * @param {string} [nombreLista=''] - Nombre legible para el aviso al usuario.
   */
  async function manejarToggleEnListaEspecifica(idLista, prod, nombreLista = '') {
    if (!cliente?.id_cliente) return;
    const payloadProd = construirPayloadProducto(prod);

    const { listas, agregado } = alternarProductoEnLista(cliente.id_cliente, idLista, payloadProd);
    setListasCliente(listas);
    mostrarAviso(
      agregado ? `Agregado a ${nombreLista || 'tu lista'}` : `Quitado de ${nombreLista || 'tu lista'}`,
      payloadProd.nombre_dulce
    );

    const r = await sincronizarListaServidor({
      accion: 'alternar_item',
      id_lista: idLista,
      producto: payloadProd
    });
    if (!r.ok) {
      mostrarAviso('No se pudo sincronizar', r.error, 'error');
    }
  }

  /**
   * Ajusta la cantidad deseada (`1..99`) de un artículo dentro de una lista y sincroniza el servidor.
   *
   * @param {string} idLista - Identificador de la lista.
   * @param {Object} item - Ítem actual dentro de la lista.
   * @param {number} delta - Incremento o decremento (`+1` o `-1`).
   */
  async function manejarCambiarCantidadEnLista(idLista, item, delta) {
    if (!cliente?.id_cliente) return;
    const clave = String(item.codigo_barras || item.nombre_dulce || '').trim();
    const nuevaCantidad = Math.max(1, Math.min(99, Number(item.cantidad || 1) + delta));

    setListasCliente(actualizarCantidadEnLista(cliente.id_cliente, idLista, clave, delta));

    const r = await sincronizarListaServidor({
      accion: 'actualizar_cantidad',
      id_lista: idLista,
      codigo_barras: clave,
      cantidad: nuevaCantidad
    });
    if (!r.ok) {
      mostrarAviso('No se pudo actualizar la cantidad', r.error, 'error');
    }
  }

  /**
   * Quita definitivamente un artículo de una lista específica y refleja el cambio en servidor.
   *
   * @param {string} idLista - Identificador de la lista.
   * @param {Object} item - Ítem a remover.
   * @param {string} [nombreLista=''] - Nombre de la lista para retroalimentación visual.
   */
  async function manejarQuitarItemDeLista(idLista, item, nombreLista = '') {
    if (!cliente?.id_cliente) return;
    const clave = String(item.codigo_barras || item.nombre_dulce || '').trim();

    const actualizadas = quitarProductoDeLista(cliente.id_cliente, idLista, clave);
    setListasCliente(actualizadas);
    mostrarAviso('Producto quitado', `Se quitó de "${nombreLista}".`);

    const r = await sincronizarListaServidor({
      accion: 'quitar_item',
      id_lista: idLista,
      codigo_barras: clave
    });
    if (!r.ok) {
      mostrarAviso('No se pudo sincronizar', r.error, 'error');
    }
  }

  /**
   * Transfiere todos los artículos disponibles de una lista al carrito principal;
   * si alguno está agotado, despliega `reordenModal` con alternativas en stock sin borrar
   * el producto agotado de la lista original del cliente.
   *
   * @param {{ nombre: string, items: Object[] }} lista - Lista seleccionada por el comprador.
   */
  function manejarAgregarListaAlCarrito(lista) {
    if (!lista || !lista.items || lista.items.length === 0) {
      mostrarAviso('Lista vacía', 'Agrega dulces a esta lista primero.', 'error');
      return;
    }

    const agregados = [];
    const agotados = [];
    const codigosContexto = [];

    lista.items.forEach(it => {
      const enCat = buscarProductoEnCatalogo(it.codigo_barras, it.nombre_dulce);
      const disponible = catalogoStock.length === 0 ? true : Boolean(enCat?.disponible);
      if (enCat?.codigo_barras) codigosContexto.push(enCat.codigo_barras);
      if (it.codigo_barras) codigosContexto.push(it.codigo_barras);
      if (it.nombre_dulce) codigosContexto.push(normalizarTextoSimilares(it.nombre_dulce));

      if (disponible && (enCat?.codigo_barras || it.codigo_barras)) {
        const codigoFinal = enCat?.codigo_barras || it.codigo_barras;
        const cant = Math.min(Number(it.cantidad || 1), enCat?.stock_web || 20);
        if (onAgregarCarrito) onAgregarCarrito(codigoFinal, it.nombre_dulce, cant);
        agregados.push({ nombre: it.nombre_dulce, cantidad: cant });
      } else {
        agotados.push({
          codigo_barras: enCat?.codigo_barras || it.codigo_barras || '',
          nombre: it.nombre_dulce,
          presentacion: it.presentacion || 'Pieza',
          precio_unitario: Number(enCat?.precio_unitario ?? it.precio_unitario ?? 0),
          prodCatalogo: enCat
        });
      }
    });

    if (agotados.length > 0) {
      abrirReordenModal({
        folio: `Lista "${lista.nombre}"`,
        origen: 'lista',
        agregados,
        agotados,
        codigosContexto
      });
    } else if (agregados.length > 0) {
      mostrarAviso(
        'Lista agregada al carrito',
        `Se agregaron ${agregados.length} producto(s) desde "${lista.nombre}".`,
        'exito',
        'carrito'
      );
    }
  }

  /**
   * Agrega un producto sustituto al carrito desde el modal de agotados aplicando la regla
   * de negocio por origen:
   * - Desde `lista` o `pedido`: agrega el sustituto al carrito con feedback breve `"Agregado ✓"`
   *   conservando el artículo agotado intacto en la lista del comprador.
   * - Desde `carrito`: invoca `onSustituirAgotado` (si existe) para retirar el agotado del carrito
   *   y emite aviso claro de sustitución en el toast píldora global.
   *
   * @param {Object} agotado - Datos del producto agotado original.
   * @param {Object} sustituto - Producto disponible seleccionado por el cliente.
   * @param {number} cantidad - Cantidad seleccionada en la píldora `- N +`.
   * @param {string} claveBoton - Clave única de tarjeta para feedback visual breve `"Agregado ✓"`.
   */
  function manejarAgregarSustitutoModal(agotado, sustituto, cantidad, claveBoton) {
    if (reordenModal?.origen === 'carrito' && onSustituirAgotado) {
      onSustituirAgotado(agotado, sustituto, cantidad);
      notificarTienda({
        titulo: 'Producto sustituido',
        mensaje: `${sustituto.nombre_dulce} (×${cantidad}) en lugar de ${agotado.nombre}`,
        tipo: 'exito',
        icono: 'carrito'
      });
    } else if (onAgregarCarrito) {
      onAgregarCarrito(sustituto.codigo_barras, sustituto.nombre_dulce, cantidad);
    }

    setAgregadosReco(prev => ({ ...prev, [claveBoton]: true }));
    const mapaTimers = timersAgregadoRecoRef.current;
    if (mapaTimers.has(claveBoton)) clearTimeout(mapaTimers.get(claveBoton));
    const timer = setTimeout(() => {
      setAgregadosReco(prev => {
        if (!prev[claveBoton]) return prev;
        const copia = { ...prev };
        delete copia[claveBoton];
        return copia;
      });
      mapaTimers.delete(claveBoton);
    }, 1500);
    mapaTimers.set(claveBoton, timer);
  }

  /* ─────────── NAVEGACIÓN, PERFIL, DIRECCIONES, CFDI 4.0 Y SEGURIDAD ─────────── */

  /**
   * Cambia la sección activa del portal y desplaza suavemente al inicio de la pantalla.
   *
   * @param {string} dest - Clave de sección en `NOMBRES_SECCION`.
   */
  function navegarSeccion(dest) {
    if (dest !== 'favoritos') setListaActivaId(null);
    if (onCambiarSeccion) onCambiarSeccion(dest);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /**
   * Replica en `localStorage` (`candy_entrega_v1`) los datos de contacto y domicilio del
   * cliente para que el paso 1 del checkout en `TiendaCandy` los precargue automáticamente.
   *
   * @param {Object} cli - Registro actualizado de `tbl_clientes`.
   */
  function guardarEntregaLocal(cli) {
    try {
      localStorage.setItem(
        LLAVE_ENTREGA,
        JSON.stringify({
          nombre: cli.nombre_completo,
          correo: cli.correo,
          tel: cli.telefono || '',
          calle: cli.direccion_calle || '',
          colonia: cli.direccion_colonia || '',
          cp: cli.direccion_cp || '',
          ref: cli.direccion_referencias || '',
          sucursal: cli.sucursal_preferida || ''
        })
      );
    } catch (_) {}
  }

  /**
   * Persiste datos de contacto y consentimiento promocional por WhatsApp (`PATCH /api/clientes/perfil`).
   *
   * @param {React.FormEvent} e - Evento submit del formulario de perfil/comunicaciones.
   */
  async function guardarPerfil(e) {
    e.preventDefault();
    if (!cliente) return;
    setGuardandoPerfil(true);
    try {
      const token = await obtenerTokenActivo();
      const res = await fetch('/api/clientes/perfil', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ seccion: 'perfil', ...formPerfil })
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        mostrarAviso('No se pudo guardar', payload.error || 'Intenta de nuevo.', 'error');
        return;
      }
      setCliente(payload.cliente);
      guardarEntregaLocal(payload.cliente);
      if (onActualizarUsuario) onActualizarUsuario(payload.cliente);
      mostrarAviso('Cambios guardados', 'Tu información quedó actualizada.');
    } finally {
      setGuardandoPerfil(false);
    }
  }

  /**
   * Persiste la dirección de envío en Puebla y sucursal Click & Collect preferida (`PATCH /api/clientes/perfil`).
   *
   * @param {React.FormEvent} e - Evento submit del formulario de direcciones.
   */
  async function guardarDireccion(e) {
    e.preventDefault();
    if (!cliente) return;
    setGuardandoDir(true);
    try {
      const token = await obtenerTokenActivo();
      const res = await fetch('/api/clientes/perfil', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ seccion: 'direccion', ...formDir })
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        mostrarAviso('Revisa tu dirección', payload.error || 'No se pudo guardar.', 'error');
        return;
      }
      setCliente(payload.cliente);
      guardarEntregaLocal(payload.cliente);
      if (onActualizarUsuario) onActualizarUsuario(payload.cliente);
      mostrarAviso('Dirección guardada', 'Se llenará automáticamente en tu próximo pedido.');
    } finally {
      setGuardandoDir(false);
    }
  }

  /**
   * Persiste el perfil fiscal CFDI 4.0 (RFC, razón social, régimen SAT, uso de CFDI,
   * código postal fiscal y correo de facturación) mediante `PATCH /api/clientes/perfil`.
   *
   * @param {React.FormEvent} e - Evento submit del formulario fiscal.
   */
  async function guardarDatosFiscales(e) {
    e.preventDefault();
    if (!cliente) return;
    setGuardandoFiscal(true);
    try {
      const token = await obtenerTokenActivo();
      const res = await fetch('/api/clientes/perfil', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ seccion: 'facturacion', ...formFiscal })
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        mostrarAviso('Revisa tus datos fiscales', payload.error || 'No se pudo guardar.', 'error');
        return;
      }
      setCliente(payload.cliente);
      mostrarAviso('Datos fiscales guardados', 'Ya puedes autofacturar tus compras en un clic.');
    } finally {
      setGuardandoFiscal(false);
    }
  }

  /**
   * Emite una autofactura electrónica CFDI 4.0 contra `POST /api/clientes/perfil` usando
   * el identificador o folio del pedido junto con los datos fiscales capturados, y abre
   * de inmediato el comprobante recién generado.
   *
   * @param {{ id_pedido?: number|null, folio_pedido?: string }} params - Referencia del pedido a facturar.
   */
  async function emitirAutofactura({ id_pedido = null, folio_pedido = '' }) {
    setFacturandoId(id_pedido || folio_pedido || 'manual');
    try {
      const token = await obtenerTokenActivo();
      const res = await fetch('/api/clientes/perfil', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          id_pedido,
          folio_pedido,
          ...formFiscal
        })
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        mostrarAviso('No se pudo facturar', payload.error || 'Verifica tus datos fiscales y el folio.', 'error');
        return;
      }
      setFacturas(prev => [payload.factura, ...prev]);
      setFolioAutofactura('');
      setFacturaVista(payload.factura);
      mostrarAviso('Autofactura generada', `Se emitió el comprobante ${payload.factura.folio_fiscal}.`);
    } finally {
      setFacturandoId(null);
    }
  }

  /**
   * Actualiza la contraseña del comprador directamente en Supabase Auth tras validar
   * longitud mínima (8 caracteres) y coincidencia de confirmación.
   *
   * @param {React.FormEvent} e - Evento submit del formulario de seguridad.
   */
  async function cambiarContrasenaPerfil(e) {
    e.preventDefault();
    if (formClave.nueva.length < 8) {
      mostrarAviso('Contraseña corta', 'Debe tener al menos 8 caracteres.', 'error');
      return;
    }
    if (formClave.nueva !== formClave.confirmar) {
      mostrarAviso('No coinciden', 'Verifica que ambas contraseñas sean iguales.', 'error');
      return;
    }

    setGuardandoClave(true);
    const { error } = await supabase.auth.updateUser({ password: formClave.nueva });
    setGuardandoClave(false);

    if (error) {
      mostrarAviso('No se pudo actualizar', error.message, 'error');
      return;
    }
    setFormClave({ nueva: '', confirmar: '' });
    mostrarAviso('Contraseña actualizada', 'Tu nueva clave ya está activa.');
  }

  /**
   * Cierra el modal del código QR Click & Collect respetando la duración de su animación de salida (200 ms).
   */
  // Genera el Código QR localmente (sin depender de APIs externas) al abrir la modal de recolección
  useEffect(() => {
    if (!pedidoQR?.codigo_qr) {
      return undefined;
    }
    let cancelado = false;
    QRCode.toDataURL(pedidoQR.codigo_qr, {
      width: 280,
      margin: 1,
      color: { dark: '#2E1038', light: '#FFFFFF' },
    })
      .then((url) => {
        if (!cancelado) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelado) setQrDataUrl('');
      });
    return () => {
      cancelado = true;
    };
  }, [pedidoQR]);

  function cerrarModalQR() {
    if (cerrandoQR) return;
    setCerrandoQR(true);
    setTimeout(() => {
      setPedidoQR(null);
      setQrDataUrl('');
      setCerrandoQR(false);
    }, 200);
  }

  /**
   * Descarga el Código QR de recolección del pedido como imagen PNG lista para guardar o compartir.
   *
   * @param {Object} ped Pedido con `folio` y `codigo_qr`.
   * @returns {Promise<void>}
   */
  async function descargarQrCliente(ped) {
    try {
      const dataUrl =
        qrDataUrl ||
        (await QRCode.toDataURL(ped.codigo_qr || ped.folio, {
          width: 420,
          margin: 2,
          color: { dark: '#2E1038', light: '#FFFFFF' },
        }));
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `QR-${ped.folio || 'pedido'}.png`;
      a.click();
      notificarTienda({
        titulo: 'Código QR descargado',
        mensaje: `Guardado como QR-${ped.folio || 'pedido'}.png`,
        tipo: 'exito',
        icono: 'check',
        duracion: 2800,
      });
    } catch {
      notificarTienda({
        titulo: 'No se pudo descargar el QR',
        mensaje: 'Intenta nuevamente o toma captura de pantalla.',
        tipo: 'error',
        icono: 'alert',
        duracion: 3000,
      });
    }
  }

  /**
   * Abre una versión imprimible / PDF del pase de recolección Click & Collect con el Código QR.
   *
   * @param {Object} ped Pedido con `folio`, `codigo_qr` y `sucursal_recoleccion`.
   * @returns {Promise<void>}
   */
  async function imprimirQrCliente(ped) {
    try {
      const dataUrl =
        qrDataUrl ||
        (await QRCode.toDataURL(ped.codigo_qr || ped.folio, {
          width: 320,
          margin: 1,
          color: { dark: '#2E1038', light: '#FFFFFF' },
        }));
      const win = window.open('', '_blank', 'width=640,height=780');
      if (!win) {
        notificarTienda({
          titulo: 'Ventana bloqueada',
          mensaje: 'Permite ventanas emergentes para imprimir tu pase de recolección.',
          tipo: 'alerta',
          icono: 'alert',
          duracion: 3200,
        });
        return;
      }
      const esc = (s) =>
        String(s ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
      win.document.open();
      win.document.write(`<!doctype html><html lang="es-MX"><head><meta charset="utf-8"/>
        <title>Pase de Recolección ${esc(ped.folio)} · Dulcerías Candy</title>
        <style>
          body{font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#181222;margin:28px;text-align:center;}
          .card{border:2px solid #3B0D54;border-radius:18px;padding:24px;max-width:440px;margin:0 auto;}
          .brand{font-size:22px;font-weight:900;color:#3B0D54;}.brand span{color:#EC008C;}
          .qr{margin:16px auto;padding:14px;background:#FAF7FC;border:1px solid #E7DDF0;border-radius:14px;display:inline-block;}
          .code{font-family:monospace;font-size:15px;font-weight:800;color:#3B0D54;background:#F4EFFA;padding:8px 14px;border-radius:10px;display:inline-block;margin-bottom:12px;}
          .info{font-size:13px;color:#5B5468;line-height:1.55;}
        </style></head><body>
        <div class="card">
          <div class="brand">Dulcerías <span>Candy</span></div>
          <div style="font-size:12px;color:#6B627B;margin-top:2px;">Pase de Recolección en Sucursal</div>
          <h2 style="margin:14px 0 4px;font-size:20px;color:#22182C;">Pedido ${esc(ped.folio)}</h2>
          <p class="info" style="margin:0 0 8px;">Presenta este código en <b>${esc(ped.sucursal_recoleccion || 'tu sucursal seleccionada')}</b>.</p>
          <div class="qr"><img src="${dataUrl}" width="220" height="220" alt="QR" style="display:block;" /></div><br/>
          <div class="code">${esc(ped.codigo_qr)}</div>
          <p class="info" style="font-size:12px;margin-top:8px;">Si recoge un tercero autorizado, deberá presentar este código QR o folio completo junto con el nombre del titular.</p>
        </div>
        <script>window.onload=()=>window.print();</script></body></html>`);
      win.document.close();
    } catch {}
  }

  const primerNombre = cliente
    ? String(cliente.nombre_completo || 'Cliente').trim().split(/\s+/)[0]
    : '';

  /* ─────────── INDICADORES DERIVADOS Y HELPERS DE RENDERIZADO ─────────── */

  // Por qué: el avance hacia Candy Plus suma tanto el monto pagado (`total`) como el
  // `saldo_aplicado`, excluyendo únicamente pedidos cancelados o rechazados.
  const resumenCompras = useMemo(() => {
    const validos = pedidos.filter(p => {
      const est = String(p.estado_pedido || '').toLowerCase();
      return est !== 'cancelado' && est !== 'rechazado';
    });
    const totalPedidos = validos.length;
    const montoAcumulado = validos.reduce(
      (acc, p) => acc + Number(p.total || 0) + Number(p.saldo_aplicado || 0),
      0
    );
    const pctPedidos = Math.min(100, Math.round((totalPedidos / Math.max(1, configPlus.plus_min_pedidos)) * 100));
    const pctMonto = Math.min(100, Math.round((montoAcumulado / Math.max(1, configPlus.plus_min_monto)) * 100));
    return { totalPedidos, montoAcumulado, pctPedidos, pctMonto };
  }, [pedidos, configPlus]);

  const pedidosFiltrados = useMemo(() => {
    const q = busquedaPedidos.trim().toLowerCase();
    const hace30d = Date.now() - 30 * 24 * 60 * 60 * 1000;

    return pedidos.filter(p => {
      const est = String(p.estado_pedido || 'recibido').toLowerCase();
      const fechaMs = new Date(p.fecha_pedido || p.created_at || 0).getTime();

      if (filtroPedidos === '30d' && fechaMs < hace30d) return false;
      if (filtroPedidos === 'en_proceso' && ['entregado', 'completado', 'cancelado', 'rechazado'].includes(est)) return false;
      if (filtroPedidos === 'entregados' && !['entregado', 'completado'].includes(est)) return false;
      if (filtroPedidos === 'sucursal' && p.tipo_entrega !== 'sucursal') return false;

      if (q) {
        const items = detallesPorPedido[p.id_pedido] || [];
        const txtProductos = items.map(it => it.nombre_producto).join(' ');
        const heno = `${p.folio || ''} ${p.sucursal_recoleccion || ''} ${p.direccion_colonia || ''} ${txtProductos}`.toLowerCase();
        if (!heno.includes(q)) return false;
      }
      return true;
    });
  }, [pedidos, detallesPorPedido, busquedaPedidos, filtroPedidos]);

  const productosAnteriores = useMemo(() => {
    const mapa = new Map();
    pedidos.forEach(p => {
      const items = detallesPorPedido[p.id_pedido] || [];
      items.forEach(it => {
        const key = String(it.codigo_barras || it.nombre_producto);
        if (!mapa.has(key)) {
          const enCat = buscarProductoEnCatalogo(it.codigo_barras, it.nombre_producto);
          const disponible = catalogoStock.length === 0 ? true : Boolean(enCat?.disponible);
          mapa.set(key, {
            id_producto: enCat?.id_producto ?? null,
            codigo: enCat?.codigo_barras || it.codigo_barras,
            nombre: it.nombre_producto,
            categoria: enCat?.categoria || 'Dulces',
            presentacion: it.presentacion || 'Pieza',
            precio: enCat ? enCat.precio_unitario : Number(it.precio_unitario || 0),
            veces: Number(it.cantidad || 1),
            disponible,
            stock: enCat?.stock_web ?? 1,
            imagen: enCat?.imagen_url || null,
            recomendaciones:
              seccionActiva === 'reordenar' && !disponible
                ? recomendarAlternativas(enCat, it.nombre_producto, null, Number(it.precio_unitario || 0))
                : []
          });
        } else {
          mapa.get(key).veces += Number(it.cantidad || 1);
        }
      });
    });
    return Array.from(mapa.values());
  }, [pedidos, detallesPorPedido, catalogoStock, seccionActiva, recomendarAlternativas, buscarProductoEnCatalogo]);

  const categoriasReordenar = useMemo(() => {
    const mapa = new Map();
    productosAnteriores.forEach(p => {
      const cat = p.categoria || 'Dulces';
      if (!mapa.has(cat)) {
        mapa.set(cat, { nombre: cat, imagen: p.imagen || null, count: 0 });
      }
      mapa.get(cat).count += 1;
    });
    return Array.from(mapa.values());
  }, [productosAnteriores]);

  const productosAnterioresFiltrados = useMemo(() => {
    if (filtroCatReordenar === 'Todos') return productosAnteriores;
    return productosAnteriores.filter(p => (p.categoria || 'Dulces') === filtroCatReordenar);
  }, [productosAnteriores, filtroCatReordenar]);

  const pedidosFacturables = useMemo(() => {
    const idsFacturados = new Set(
      facturas.filter(f => f.estatus !== 'cancelada').map(f => Number(f.id_pedido))
    );
    return pedidos.filter(p => {
      const est = String(p.estado_pedido || '').toLowerCase();
      return est !== 'cancelado' && est !== 'rechazado' && !idsFacturados.has(Number(p.id_pedido));
    });
  }, [pedidos, facturas]);

  const mensajesCuenta = useMemo(() => {
    const lista = [];
    if (!cliente) return lista;

    // Avisos persistidos en BD (p. ej. reabastecimiento de productos en Favoritos/Listas)
    mensajesDB.forEach(m => {
      lista.push({
        id: `db-${m.id_mensaje}`,
        idMensajeDB: m.id_mensaje,
        esPersistido: true,
        leidoDB: Boolean(m.leido),
        esNotificable: true,
        titulo: m.titulo || '¡Ya está disponible!',
        cuerpo: m.cuerpo || '',
        fecha: m.fecha_creacion,
        accionTexto: m.url_accion ? 'Ver producto' : 'Ir a favoritos',
        accionSeccion: 'favoritos',
        urlAccion: m.url_accion || ''
      });
    });

    if (cliente.es_miembro_plus) {
      lista.push({
        id: 'candy-plus-desbloqueado',
        esNotificable: true,
        titulo: '¡Membresía Candy Plus desbloqueada!',
        cuerpo: 'Completaste los requisitos y tu tarjeta digital Candy Plus ya está habilitada. Disfruta tus beneficios automáticos en cada compra.',
        fecha: new Date().toISOString(),
        accionTexto: 'Ver mi tarjeta Plus',
        accionSeccion: 'plus'
      });
    }

    facturas.slice(0, 3).forEach(f => {
      lista.push({
        id: `fact-${f.id_factura}`,
        esNotificable: true,
        titulo: `Factura emitida · ${f.folio_fiscal}`,
        cuerpo: `Tu comprobante fiscal del pedido ${f.folio_pedido} por ${dineroMX(f.total)} está disponible para consulta.`,
        fecha: f.fecha_emision,
        accionTexto: 'Ver factura',
        accionSeccion: 'facturacion'
      });
    });

    movimientosSaldo.slice(0, 5).forEach(m => {
      lista.push({
        id: `mov-${m.id_movimiento}`,
        esNotificable: m.tipo === 'abono',
        titulo: m.tipo === 'abono'
          ? `Abono a tu Saldo a Favor (+${dineroMX(m.monto)})`
          : `Uso de Saldo a Favor (${dineroMX(m.monto)})`,
        cuerpo: m.descripcion || (ETIQUETA_MOTIVO_SALDO[m.motivo] || 'Movimiento registrado en tu monedero.'),
        fecha: m.created_at,
        accionTexto: 'Ver mi saldo',
        accionSeccion: 'saldo'
      });
    });

    pedidos.slice(0, 4).forEach(p => {
      const est = ETIQUETA_ESTADO_PEDIDO[String(p.estado_pedido || 'recibido').toLowerCase()] || { texto: 'Recibido' };
      lista.push({
        id: `ped-${p.id_pedido}-${p.estado_pedido}`,
        esNotificable: ['listo_recoger', 'en_camino'].includes(String(p.estado_pedido || '').toLowerCase()),
        titulo: `Pedido ${p.folio || `#${p.id_pedido}`} · ${est.texto}`,
        cuerpo: p.tipo_entrega === 'sucursal'
          ? `Recolección en sucursal ${p.sucursal_recoleccion || 'Dulcerías Candy'} por ${dineroMX(p.total)}.`
          : `Envío a domicilio en Puebla por ${dineroMX(p.total)}.`,
        fecha: p.fecha_pedido || p.created_at,
        accionTexto: 'Ver pedido',
        accionSeccion: 'pedidos'
      });
    });

    lista.push({
      id: 'bienvenida-candy',
      esNotificable: true,
      titulo: '¡Bienvenido a la Familia Candy!',
      cuerpo: 'Tu cuenta está activa. Desde 5 piezas del mismo dulce obtienes 5% de descuento directo y tus compras acumulan para desbloquear Candy Plus.',
      fecha: cliente.fecha_registro,
      accionTexto: 'Ver Candy Plus',
      accionSeccion: 'plus'
    });

    return lista;
  }, [cliente, pedidos, movimientosSaldo, facturas, mensajesDB]);

  // Única fuente de verdad para contadores: avisos persistidos en `tbl_mensajes_cliente` con `leido = false`.
  const nuevosMensajes = useMemo(
    () => mensajesDB.filter(m => !m.leido).length,
    [mensajesDB]
  );

  // Sincronización en vivo del buzón: cuando la revalidación silenciosa de `TiendaCandy`
  // recibe avisos nuevos desde `?soloMensajes=1`, actualiza suavemente `mensajesDB` en pantalla
  // sin reiniciar scroll ni alterar la pestaña abierta.
  useEffect(() => {
    function manejarMensajesSincronizados(e) {
      const listaNueva = e?.detail?.mensajesDB;
      if (!Array.isArray(listaNueva)) return;
      setMensajesDB(listaNueva);
    }

    window.addEventListener(EVENTO_MENSAJES_ACTUALIZADOS, manejarMensajesSincronizados);
    return () => {
      window.removeEventListener(EVENTO_MENSAJES_ACTUALIZADOS, manejarMensajesSincronizados);
    };
  }, []);

  /**
   * Marca como leído un único mensaje persistido en `tbl_mensajes_cliente` (comportamiento tipo correo),
   * restando 1 inmediatamente al contador global y emitiendo `candy-mensajes-actualizados`.
   *
   * @param {string} idMensaje - UUID del mensaje en `tbl_mensajes_cliente`.
   * @returns {Promise<void>}
   */
  async function marcarMensajeIndividualLeido(idMensaje) {
    if (!cliente?.id_cliente || !idMensaje) return;
    const objetivo = mensajesDB.find(m => m.id_mensaje === idMensaje);
    if (!objetivo || objetivo.leido) return;

    const siguienteLista = mensajesDB.map(m =>
      m.id_mensaje === idMensaje ? { ...m, leido: true } : m
    );
    const siguienteConteo = siguienteLista.filter(m => !m.leido).length;
    setMensajesDB(siguienteLista);
    notificarMensajesActualizados(siguienteConteo);

    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) return;
      await fetch('/api/clientes/perfil', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ seccion: 'mensajes_leidos', ids: [idMensaje] })
      });
    } catch (_) {}
  }

  /**
   * Marca todos los avisos pendientes en `tbl_mensajes_cliente` como leídos en una sola petición
   * y sincroniza todos los contadores en pantalla a `0`.
   *
   * @returns {Promise<void>}
   */
  async function marcarTodosMensajesLeidos() {
    if (!cliente?.id_cliente || nuevosMensajes === 0) return;

    setMensajesDB(prev => prev.map(m => (m.leido ? m : { ...m, leido: true })));
    notificarMensajesActualizados(0);

    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) return;
      await fetch('/api/clientes/perfil', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ seccion: 'mensajes_leidos' })
      });
    } catch (_) {}
  }

  const esSeccionConfig = ['config_inicio', 'contacto', 'direcciones', 'facturacion', 'pagos', 'comunicaciones'].includes(seccionActiva);
  const datosFiscalesCompletos = Boolean(
    formFiscal.rfc && formFiscal.razon_social && formFiscal.regimen_fiscal && soloDigitos(formFiscal.cp_fiscal).length === 5
  );

  /**
   * Renderiza la barra horizontal de pestañas compartida entre las vistas
   * "Volver a pedir", "Listas y favoritos" y "Piñata y aguinaldos".
   *
   * @returns {JSX.Element} Barra `role="tablist"`.
   */
  function renderTabsTusProductos() {
    const tabs = [
      { id: 'reordenar', label: 'Volver a pedir' },
      { id: 'favoritos', label: `Listas y favoritos (${totalArticulosGuardados})` },
      { id: 'listas', label: 'Piñata y aguinaldos' }
    ];
    return (
      <div className="wmc-prod-tabs" role="tablist" aria-label="Tus productos">
        {tabs.map(t => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={seccionActiva === t.id}
            className={`wmc-prod-tab ${seccionActiva === t.id ? 'activo' : ''}`}
            onClick={() => {
              if (t.id === 'favoritos') setListaActivaId(null);
              navegarSeccion(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
    );
  }

  /**
   * Renderiza el indicador visual de progreso en 4 pasos para un pedido (`Recibido` →
   * `En surtido` → `Listo en sucursal`/`En camino` → `Entregado`), o un banner informativo
   * si el pedido fue cancelado/rechazado (`paso === 0`).
   *
   * @param {Object} p - Registro del pedido (`tbl_pedidos`).
   * @returns {JSX.Element} Stepper horizontal de seguimiento.
   */
  function renderStepperPedido(p) {
    const estKey = String(p.estado_pedido || 'recibido').toLowerCase();
    const info = ETIQUETA_ESTADO_PEDIDO[estKey] || { paso: 1 };
    if (info.paso === 0) {
      return (
        <div style={{ margin: '0 20px 14px', padding: '8px 12px', borderRadius: 10, background: '#FFF3F1', color: '#C8320A', fontSize: 12, fontWeight: 700 }}>
          Pedido cancelado · No continúa en surtido.
        </div>
      );
    }

    const pasos = [
      { n: 1, label: 'Recibido' },
      { n: 2, label: 'En surtido' },
      { n: 3, label: p.tipo_entrega === 'sucursal' ? 'Listo en sucursal' : 'En camino' },
      { n: 4, label: 'Entregado' }
    ];
    const pctLinea = ((info.paso - 1) / (pasos.length - 1)) * 100;

    return (
      <div className="wmc-stepper" aria-label={`Progreso del pedido: paso ${info.paso} de 4`}>
        <div className="wmc-stepper__track">
          <div className="wmc-stepper__fill" style={{ width: `${pctLinea}%` }} />
        </div>
        <div className="wmc-stepper__nodes">
          {pasos.map(st => {
            const hecho = st.n < info.paso;
            const actual = st.n === info.paso;
            return (
              <div key={st.n} className={`wmc-step ${hecho ? 'hecho' : ''} ${actual ? 'actual' : ''}`}>
                <span className="wmc-step__dot">
                  {hecho ? <Icono name="check" size={11} /> : st.n}
                </span>
                <span className="wmc-step__lbl">{st.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <section className="wmc-wrap" aria-label="Mi cuenta de Dulcerías Candy">
      <style>{`
        .wmc-wrap {
          background: #FFFFFF;
          min-height: 68vh;
          color: #22182C;
        }
        .wmc-wrap svg.wmc-svg,
        .wmc-wrap svg.wmc-svg * {
          fill: none !important;
          stroke: currentColor !important;
        }
        .wmc-wrap svg.wmc-svg--filled,
        .wmc-wrap svg.wmc-svg--filled * {
          fill: currentColor !important;
          stroke: currentColor !important;
        }

        .wmc-subbar {
          max-width: 1200px;
          margin: 0 auto;
          padding: 20px 20px 10px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }
        .wmc-migas {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 13px;
          color: #6B6178;
        }
        .wmc-migas button {
          border: none;
          background: transparent;
          padding: 0;
          color: #3C1053;
          font-size: 13px;
          font-weight: 600;
          text-decoration: underline;
          cursor: pointer;
        }
        .wmc-migas button:hover { color: #EC008C; }
        .wmc-migas .actual { color: #22182C; font-weight: 800; }

        .wmc-quick-icons { display: flex; align-items: center; gap: 10px; }
        .wmc-ico-btn {
          position: relative;
          width: 38px;
          height: 38px;
          border-radius: 50%;
          border: 1px solid #E8DFF0;
          background: #FFFFFF;
          color: #3C1053;
          display: grid;
          place-items: center;
          cursor: pointer;
          transition: background 0.16s ease, transform 0.16s ease, border-color 0.16s ease, color 0.16s ease;
        }
        .wmc-ico-btn:hover { background: #FFF2F9; border-color: #F5B8DC; color: #EC008C; transform: translateY(-1px); }
        .wmc-ico-btn.activo { background: #EC008C; color: #FFFFFF; border-color: #EC008C; }
        .wmc-ico-dot {
          position: absolute;
          top: -4px;
          right: -4px;
          min-width: 18px;
          height: 18px;
          padding: 0 4px;
          border-radius: 999px;
          background: #2E1038;
          color: #FFFFFF;
          font-size: 10px;
          font-weight: 800;
          line-height: 1;
          font-variant-numeric: tabular-nums;
          display: grid;
          place-items: center;
          border: 2px solid #FFFFFF;
          box-shadow: 0 2px 6px rgba(46, 16, 56, 0.24);
        }
        .wmc-msg-leer-todo {
          border: none;
          background: transparent;
          padding: 4px 10px;
          border-radius: 999px;
          font-size: 12.5px;
          font-weight: 700;
          color: #EC008C;
          cursor: pointer;
          transition: background-color 0.16s ease, color 0.16s ease;
        }
        .wmc-msg-leer-todo:hover {
          background: #FDF2F8;
          color: #C40076;
        }
        .wmc-msg-leer-todo:focus:not(:focus-visible) {
          outline: none;
        }
        .wmc-msg-leer-todo:focus-visible {
          outline: 2px solid #EC008C;
          outline-offset: 2px;
        }
        .wmc-msg-card {
          margin-bottom: 0;
          padding: 18px 20px;
          display: flex;
          justify-content: space-between;
          align-items: center;
          flex-wrap: wrap;
          gap: 12px;
          transition: background-color 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
        }
        .wmc-msg-card--nuevo {
          cursor: pointer;
          background: #FDF9FC;
          border-color: rgba(236, 0, 140, 0.28);
          box-shadow: 0 4px 16px rgba(236, 0, 140, 0.07);
        }
        .wmc-msg-card--nuevo:hover {
          background: #FDF2F8;
          border-color: rgba(236, 0, 140, 0.42);
        }
        .wmc-msg-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: #EC008C;
          flex-shrink: 0;
        }
        .wmc-msg-pill-nuevo {
          display: inline-flex;
          align-items: center;
          padding: 2px 8px;
          border-radius: 999px;
          background: #FCE7F3;
          color: #EC008C;
          font-size: 10.5px;
          font-weight: 800;
          letter-spacing: 0.02em;
        }

        .wmc-shell {
          max-width: 1200px;
          margin: 0 auto;
          padding: 8px 20px 56px;
          display: grid;
          grid-template-columns: 270px 1fr;
          gap: 34px;
          align-items: start;
        }
        @media (max-width: 860px) {
          .wmc-shell { grid-template-columns: 1fr; gap: 20px; }
        }

        .wmc-sidebar { border-right: 1px solid #ECE4F2; padding-right: 22px; }
        @media (max-width: 860px) {
          .wmc-sidebar { border-right: none; border-bottom: 1px solid #ECE4F2; padding-right: 0; padding-bottom: 16px; }
        }
        .wmc-greet { display: flex; align-items: center; gap: 11px; margin-bottom: 18px; padding: 4px; }
        .wmc-greet__mark {
          width: 34px;
          height: 34px;
          border-radius: 11px;
          background: linear-gradient(135deg, #EC008C 0%, #3C1053 100%);
          color: #FEDD00;
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }
        .wmc-greet h1 { margin: 0; font-size: 19px; font-weight: 800; color: #22182C; line-height: 1.2; }
        .wmc-greet small { display: block; font-size: 11.5px; color: #6B6178; font-weight: 600; }

        .wmc-group { border-bottom: 1px solid #EFE8F5; padding: 10px 0; }
        .wmc-group:last-of-type { border-bottom: none; }
        .wmc-group__head {
          width: 100%;
          border: none;
          background: transparent;
          padding: 8px 6px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          cursor: pointer;
          color: #22182C;
          font-size: 14.5px;
          font-weight: 800;
          border-radius: 10px;
          transition: background 0.15s ease;
        }
        .wmc-group__head:hover { background: #FAF7FC; }
        .wmc-group__left { display: flex; align-items: center; gap: 10px; }
        .wmc-group__ico {
          width: 32px;
          height: 32px;
          border-radius: 50%;
          background: #F6F0FB;
          color: #3C1053;
          display: grid;
          place-items: center;
        }
        .wmc-chev { color: #6B6178; transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1); display: inline-flex; }
        .wmc-chev.abierto { transform: rotate(180deg); }

        .wmc-collapse { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 0.26s cubic-bezier(0.22, 1, 0.36, 1); }
        .wmc-collapse.abierto { grid-template-rows: 1fr; }
        .wmc-collapse__inner { overflow: hidden; }

        .wmc-nav-list { padding: 4px 0 6px 42px; display: flex; flex-direction: column; gap: 2px; }
        .wmc-nav-sublabel { font-size: 12px; font-weight: 800; color: #22182C; margin: 12px 0 4px; padding-left: 8px; }
        .wmc-nav-item {
          position: relative;
          border: none;
          background: transparent;
          text-align: left;
          padding: 8px 10px;
          border-radius: 9px;
          font-size: 13.5px;
          font-weight: 500;
          color: #463B54;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          transition: background 0.15s ease, color 0.15s ease, transform 0.14s ease;
        }
        .wmc-nav-item:hover { background: #FAF5FD; color: #3C1053; transform: translateX(2px); }
        .wmc-nav-item.activo { color: #EC008C; font-weight: 800; background: #FFF2F9; }
        .wmc-nav-item.activo::before {
          content: '';
          position: absolute;
          left: -10px;
          top: 7px;
          bottom: 7px;
          width: 3px;
          border-radius: 99px;
          background: #EC008C;
        }
        .wmc-nav-pill { font-size: 10.5px; font-weight: 800; padding: 2px 7px; border-radius: 6px; background: #FEDD00; color: #3C1053; }
        .wmc-dot-new { width: 7px; height: 7px; border-radius: 50%; background: #EC008C; display: inline-block; margin-right: 6px; }

        .wmc-logout-btn {
          margin-top: 10px;
          width: 100%;
          border: none;
          background: transparent;
          padding: 10px 6px;
          border-radius: 10px;
          display: flex;
          align-items: center;
          gap: 10px;
          cursor: pointer;
          font-size: 14px;
          font-weight: 700;
          color: #22182C;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .wmc-logout-btn:hover { background: #FFF3F1; color: #C8320A; }
        .wmc-logout-ico { width: 32px; height: 32px; border-radius: 50%; background: #F6F0FB; color: #3C1053; display: grid; place-items: center; }
        .wmc-logout-btn:hover .wmc-logout-ico { background: #FDECE8; color: #C8320A; }

        @keyframes wmcFadeSlide { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes wmcPopIn { from { opacity: 0; transform: scale(0.92); } to { opacity: 1; transform: scale(1); } }
        @keyframes wmcShimmer { 0% { transform: translateX(-140%) skewX(-22deg); } 100% { transform: translateX(280%) skewX(-22deg); } }
        @keyframes wmcSilverSheen {
          0%   { transform: translateX(-140%) skewX(-20deg); opacity: 0; }
          14%  { opacity: 1; }
          48%  { transform: translateX(260%) skewX(-20deg); opacity: 1; }
          60%, 100% { transform: translateX(260%) skewX(-20deg); opacity: 0; }
        }
        @keyframes wmcSilverGlow {
          0%, 100% { opacity: 0.42; }
          50%      { opacity: 0.88; }
        }
        @keyframes wmcSpin { to { transform: rotate(360deg); } }
        @keyframes wmcPulseNode {
          0%   { box-shadow: 0 0 0 0 rgba(236, 0, 140, 0.45); }
          70%  { box-shadow: 0 0 0 10px rgba(236, 0, 140, 0); }
          100% { box-shadow: 0 0 0 0 rgba(236, 0, 140, 0); }
        }
        @keyframes wmcFlowLine {
          0%   { background-position: 0% 50%; }
          100% { background-position: 200% 50%; }
        }

        .wmc-panel { animation: wmcFadeSlide 0.28s cubic-bezier(0.22, 1, 0.36, 1) both; }
        .wmc-spinner { width: 34px; height: 34px; border-radius: 50%; border: 3px solid #EAE0F3; border-top-color: #EC008C; margin: 0 auto 14px; animation: wmcSpin 0.8s linear infinite; }
        .wmc-contenido-fade { animation: wmcFadeIn 0.22s cubic-bezier(0.22, 1, 0.36, 1) both; }
        @keyframes wmcFadeIn {
          from { opacity: 0; transform: translateY(6px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @media (prefers-reduced-motion: reduce) {
          .wmc-contenido-fade { animation: none; }
        }
        .wmc-h2 { margin: 0 0 6px; font-size: 24px; font-weight: 900; color: #22182C; letter-spacing: -0.02em; }
        .wmc-sub { margin: 0 0 20px; font-size: 13.5px; color: #665B73; line-height: 1.5; }
        .wmc-section-lbl { margin: 0 0 12px; font-size: 15px; font-weight: 800; color: #22182C; }

        /* Pestañas estilo Walmart para Tus productos */
        .wmc-prod-tabs {
          display: flex;
          align-items: center;
          gap: 22px;
          border-bottom: 1px solid #EAE0F2;
          margin-bottom: 18px;
          overflow-x: auto;
        }
        .wmc-prod-tab {
          position: relative;
          border: none;
          background: transparent;
          padding: 10px 2px 12px;
          font-size: 14px;
          font-weight: 700;
          color: #6B6178;
          cursor: pointer;
          white-space: nowrap;
          transition: color 0.16s ease;
        }
        .wmc-prod-tab:hover { color: #3C1053; }
        .wmc-prod-tab.activo { color: #22182C; font-weight: 900; }
        .wmc-prod-tab.activo::after {
          content: '';
          position: absolute;
          left: 0;
          right: 0;
          bottom: -1px;
          height: 3px;
          border-radius: 99px 99px 0 0;
          background: #EC008C;
        }

        /* Chips horizontales de categorías en Volver a pedir (estilo Walmart) */
        .wmc-cat-chips {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
          margin-bottom: 18px;
        }
        .wmc-cat-chip {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 6px 13px;
          border-radius: 999px;
          border: 1px solid #E4D8EE;
          background: #FFFFFF;
          color: #3B3147;
          font-size: 12.5px;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
        }
        .wmc-cat-chip:hover { background: #FAF5FD; border-color: #D2B8E5; }
        .wmc-cat-chip.activo {
          background: #FFF2F9;
          border-color: #EC008C;
          color: #EC008C;
        }
        .wmc-cat-chip img {
          width: 22px;
          height: 22px;
          object-fit: contain;
          border-radius: 50%;
          background: #FAF7FC;
        }

        /* Tarjetas de Listas estilo Walmart */
        .wmc-lists-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
          gap: 16px;
        }
        .wmc-list-card {
          border: 1px solid #E7DDF1;
          border-radius: 16px;
          background: linear-gradient(180deg, #FAF7FD 0%, #F4EEF9 100%);
          padding: 18px 20px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 14px;
          cursor: pointer;
          text-align: left;
          transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
        }
        .wmc-list-card:hover {
          transform: translateY(-2px);
          border-color: #EC008C;
          box-shadow: 0 12px 24px rgba(236, 0, 140, 0.1);
        }
        .wmc-list-thumbs {
          width: 68px;
          height: 68px;
          border-radius: 12px;
          background: #FFFFFF;
          border: 1px solid #E8DFF0;
          padding: 5px;
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 3px;
          place-items: center;
          flex-shrink: 0;
          overflow: hidden;
        }
        .wmc-list-thumbs--single {
          grid-template-columns: 1fr;
        }
        .wmc-list-thumbs img {
          width: 100%;
          height: 100%;
          object-fit: contain;
        }

        /* Tarjeta de producto estilo Walmart (Volver a pedir y dentro de Listas) */
        .wmc-prod-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
          gap: 16px;
        }
        .wmc-prod-card {
          position: relative;
          border: 1px solid #E8DFF0;
          border-radius: 16px;
          background: #FFFFFF;
          padding: 14px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 10px;
          transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
        }
        .wmc-prod-card:hover {
          transform: translateY(-2px);
          border-color: #F3B3D8;
          box-shadow: 0 10px 22px rgba(60, 16, 83, 0.08);
        }
        .wmc-heart-btn {
          position: absolute;
          top: 10px;
          right: 10px;
          z-index: 3;
          width: 34px;
          height: 34px;
          border-radius: 50%;
          border: 1px solid #ECE2F4;
          background: rgba(255, 255, 255, 0.95);
          color: #5A5068;
          display: grid;
          place-items: center;
          cursor: pointer;
          overflow: visible;
          box-shadow: 0 4px 10px rgba(42, 12, 62, 0.08);
          transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), color 0.16s ease, border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
        }
        .wmc-heart-btn:hover {
          transform: scale(1.09);
          color: #EC008C;
          border-color: #F5B8DC;
          background: #FFF2F9;
        }
        .wmc-heart-btn:active {
          transform: scale(0.92);
        }
        .wmc-heart-btn:focus:not(:focus-visible) {
          outline: none;
        }
        .wmc-heart-btn:focus-visible {
          outline: 2px solid #EC008C;
          outline-offset: 2px;
        }
        .wmc-heart-btn.activo {
          color: #EC008C;
          border-color: #F5B8DC;
          background: #FFF2F9;
          box-shadow: 0 6px 14px rgba(236, 0, 140, 0.20);
        }
        .wmc-heart-btn::after {
          content: '';
          position: absolute;
          inset: -2px;
          border-radius: 50%;
          border: 2px solid #EC008C;
          opacity: 0;
          transform: scale(0.6);
          pointer-events: none;
        }
        .wmc-heart-btn::before {
          content: '';
          position: absolute;
          top: 50%;
          left: 50%;
          width: 4px;
          height: 4px;
          border-radius: 50%;
          opacity: 0;
          pointer-events: none;
          transform: translate(-50%, -50%) scale(0.4);
          box-shadow:
            0 -21px 0 0 #EC008C,
            18px -10px 0 0 #FEDD00,
            18px 10px 0 0 #EC008C,
            0 21px 0 0 #F7941D,
            -18px 10px 0 0 #EC008C,
            -18px -10px 0 0 #FEDD00;
        }
        .wmc-heart-btn.like-burst svg {
          animation: wmcHeartBurst 0.52s cubic-bezier(0.17, 0.89, 0.32, 1.49);
        }
        .wmc-heart-btn.like-burst::after {
          animation: wmcHeartRing 0.52s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .wmc-heart-btn.like-burst::before {
          animation: wmcHeartSparks 0.56s cubic-bezier(0.22, 1, 0.36, 1);
        }
        @keyframes wmcHeartBurst {
          0%   { transform: scale(1); }
          25%  { transform: scale(0.72); }
          55%  { transform: scale(1.36); }
          80%  { transform: scale(0.92); }
          100% { transform: scale(1); }
        }
        @keyframes wmcHeartRing {
          0%   { opacity: 0.75; transform: scale(0.75); }
          100% { opacity: 0; transform: scale(1.72); }
        }
        @keyframes wmcHeartSparks {
          0%   { opacity: 0; transform: translate(-50%, -50%) scale(0.35); }
          25%  { opacity: 1; }
          100% { opacity: 0; transform: translate(-50%, -50%) scale(1.32); }
        }
        .wmc-prod-imgbox {
          height: 128px;
          border-radius: 12px;
          background: #FAF7FC;
          display: grid;
          place-items: center;
          padding: 10px;
          overflow: hidden;
        }
        .wmc-prod-imgbox img {
          max-height: 108px;
          max-width: 100%;
          object-fit: contain;
          transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .wmc-prod-card:hover .wmc-prod-imgbox img {
          transform: scale(1.05);
        }

        .wmc-qty-ctrl {
          display: inline-flex;
          align-items: center;
          border: 1px solid #DFD3EA;
          border-radius: 999px;
          background: #FFFFFF;
          overflow: hidden;
        }
        .wmc-qty-ctrl button {
          border: none;
          background: transparent;
          width: 28px;
          height: 28px;
          font-size: 15px;
          font-weight: 800;
          color: #3C1053;
          cursor: pointer;
        }
        .wmc-qty-ctrl button:hover { background: #FAF5FD; color: #EC008C; }
        .wmc-qty-ctrl span {
          min-width: 26px;
          text-align: center;
          font-size: 12.5px;
          font-weight: 800;
          color: #22182C;
        }

        .wmc-row-card {
          width: 100%;
          border: 1px solid #E8DFF0;
          border-radius: 15px;
          background: #FFFFFF;
          padding: 18px 20px;
          margin-bottom: 16px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          text-align: left;
          cursor: pointer;
          box-shadow: 0 3px 12px rgba(60, 16, 83, 0.04);
          transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.18s ease, border-color 0.18s ease;
        }
        .wmc-row-card:hover { transform: translateY(-2px); border-color: #F3B3D8; box-shadow: 0 12px 26px rgba(236, 0, 140, 0.09); }
        .wmc-row-card__left { display: flex; align-items: center; gap: 14px; min-width: 0; }
        .wmc-row-card__ico { width: 44px; height: 44px; border-radius: 13px; background: #F6F0FB; color: #3C1053; display: grid; place-items: center; flex-shrink: 0; }
        .wmc-row-card__ico--rosa { background: #FCE7F3; color: #EC008C; }
        .wmc-row-card__ico--verde { background: #E8F7EF; color: #007A3B; }
        .wmc-row-card__ico--oro { background: #FFF8D6; color: #9A6B00; }

        .wmc-config-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-bottom: 20px; }
        @media (max-width: 680px) { .wmc-config-grid { grid-template-columns: 1fr; } }
        .wmc-config-grid .wmc-row-card { margin-bottom: 0; align-items: flex-start; }

        .wmc-plus-strip {
          border: 1px solid #E9D9F2;
          border-radius: 16px;
          background: linear-gradient(135deg, #FFFFFF 0%, #FDF8FF 55%, #FFF2F9 100%);
          padding: 20px 22px;
          margin-bottom: 18px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 18px;
          box-shadow: 0 4px 16px rgba(60, 16, 83, 0.05);
          transition: transform 0.18s ease, box-shadow 0.18s ease;
        }
        .wmc-plus-strip:hover { transform: translateY(-2px); box-shadow: 0 12px 28px rgba(236, 0, 140, 0.1); }
        .wmc-plus-logo { display: inline-flex; align-items: center; gap: 7px; font-size: 20px; font-weight: 900; color: #3C1053; letter-spacing: -0.02em; }
        .wmc-plus-logo span { color: #3C1053; background: #FEDD00; padding: 2px 8px; border-radius: 8px; font-size: 12px; font-weight: 900; }
        .wmc-plus-perks { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
        .wmc-perk { display: flex; align-items: center; gap: 10px; font-size: 12.5px; font-weight: 700; color: #3B3147; max-width: 175px; line-height: 1.3; }
        .wmc-perk__ico { width: 38px; height: 38px; border-radius: 50%; background: #FCE7F3; color: #EC008C; display: grid; place-items: center; flex-shrink: 0; }

        /* ───── CREDENCIAL DE MEMBRESÍA CANDY PLUS (INHABILITADA CON BRILLO PLATEADO VS DESBLOQUEADA) ───── */
        .wmc-plus-showcase {
          display: grid;
          grid-template-columns: minmax(290px, 415px) 1fr;
          gap: 22px;
          align-items: stretch;
          margin-bottom: 20px;
        }
        @media (max-width: 960px) { .wmc-plus-showcase { grid-template-columns: 1fr; } }

        .wmc-member-card {
          position: relative;
          overflow: hidden;
          isolation: isolate;
          aspect-ratio: 1.62 / 1;
          width: 100%;
          border-radius: 22px;
          padding: 22px 24px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          box-sizing: border-box;
          transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.28s ease;
        }
        .wmc-member-card--activa {
          color: #FFFFFF;
          background:
            radial-gradient(circle at 86% 12%, rgba(254, 221, 0, 0.28) 0%, transparent 44%),
            radial-gradient(circle at 8% 90%, rgba(236, 0, 140, 0.38) 0%, transparent 48%),
            linear-gradient(135deg, #27073A 0%, #5B1377 52%, #C90A7D 100%);
          border: 1.5px solid #FEDD00;
          box-shadow: 0 22px 42px rgba(60, 16, 83, 0.28);
        }
        .wmc-member-card--activa:hover { transform: translateY(-4px) scale(1.01); }
        .wmc-member-card--activa::after {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          width: 46%;
          height: 100%;
          background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.24), transparent);
          animation: wmcShimmer 4.8s ease-in-out infinite;
          pointer-events: none;
        }

        /* Estado INHABILITADA: Acabado plata metálica cepillada + brillo plateado continuo */
        .wmc-member-card--bloqueada {
          color: #4D4559;
          background:
            repeating-linear-gradient(
              -42deg,
              rgba(255, 255, 255, 0.24) 0 9px,
              rgba(92, 78, 118, 0.045) 9px 18px
            ),
            linear-gradient(
              135deg,
              #DCD7E5 0%,
              #F4F2F8 22%,
              #C9C3D6 47%,
              #ECE9F3 72%,
              #BFC0CE 100%
            );
          border: 1.5px solid rgba(255, 255, 255, 0.88);
          box-shadow:
            inset 0 1px 1px rgba(255, 255, 255, 0.95),
            inset 0 -1px 2px rgba(84, 72, 108, 0.18),
            0 14px 30px rgba(60, 16, 83, 0.1);
        }
        .wmc-member-card--bloqueada:hover {
          transform: translateY(-3px) scale(1.008);
          box-shadow:
            inset 0 1px 2px rgba(255, 255, 255, 0.98),
            inset 0 -1px 2px rgba(84, 72, 108, 0.22),
            0 18px 36px rgba(60, 16, 83, 0.15);
        }
        /* Barrido diagonal de brillo plateado */
        .wmc-member-card--bloqueada::before {
          content: '';
          position: absolute;
          top: -20%;
          left: -10%;
          width: 52%;
          height: 140%;
          z-index: 1;
          pointer-events: none;
          background: linear-gradient(
            100deg,
            transparent 0%,
            rgba(255, 255, 255, 0.18) 28%,
            rgba(255, 255, 255, 0.86) 49%,
            rgba(232, 239, 255, 0.52) 56%,
            rgba(255, 255, 255, 0.14) 72%,
            transparent 100%
          );
          animation: wmcSilverSheen 4.4s cubic-bezier(0.4, 0, 0.2, 1) infinite;
        }
        /* Destello metálico ambiental suave */
        .wmc-member-card--bloqueada::after {
          content: '';
          position: absolute;
          inset: 0;
          z-index: 1;
          pointer-events: none;
          background: radial-gradient(
            circle at 18% 14%,
            rgba(255, 255, 255, 0.56) 0%,
            rgba(255, 255, 255, 0.1) 40%,
            transparent 68%
          );
          animation: wmcSilverGlow 4.4s ease-in-out infinite;
        }
        .wmc-member-card--bloqueada .wmc-member-logo img {
          filter: grayscale(1) opacity(0.62);
        }
        @media (prefers-reduced-motion: reduce) {
          .wmc-member-card--bloqueada::before,
          .wmc-member-card--bloqueada::after,
          .wmc-member-card--activa::after {
            animation: none;
          }
        }

        .wmc-member-lock-tag {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 4px 10px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.56);
          border: 1px solid rgba(93, 86, 104, 0.2);
          backdrop-filter: blur(6px);
          color: #4D435B;
          font-size: 10.5px;
          font-weight: 800;
          letter-spacing: 0.05em;
          text-transform: uppercase;
        }
        .wmc-member-active-tag {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 4px 10px;
          border-radius: 999px;
          background: #FEDD00;
          color: #2B083E;
          font-size: 10.5px;
          font-weight: 900;
          letter-spacing: 0.05em;
          text-transform: uppercase;
        }
        .wmc-member-top,
        .wmc-member-mid,
        .wmc-member-bot {
          position: relative;
          z-index: 2;
        }
        .wmc-member-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }
        .wmc-member-logo {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .wmc-member-logo img {
          height: 32px;
          width: auto;
          object-fit: contain;
        }
        .wmc-member-code {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 15px;
          font-weight: 800;
          letter-spacing: 0.12em;
        }
        .wmc-member-barcode {
          height: 22px;
          width: 112px;
          border-radius: 4px;
          background: repeating-linear-gradient(
            90deg,
            currentColor 0 2px,
            transparent 2px 4px,
            currentColor 4px 5px,
            transparent 5px 8px,
            currentColor 8px 11px,
            transparent 11px 13px
          );
          opacity: 0.55;
        }

        .wmc-plus-progress-panel {
          background: linear-gradient(145deg, #FFFFFF 0%, #FAF5FD 100%);
          border: 1px solid #E6D8F0;
          border-radius: 20px;
          padding: 22px 24px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 16px;
          box-shadow: 0 6px 20px rgba(60, 16, 83, 0.05);
        }
        .wmc-prog-track { height: 10px; border-radius: 999px; background: #EAE1F2; overflow: hidden; margin-top: 6px; }
        .wmc-prog-fill {
          height: 100%;
          border-radius: 999px;
          background: linear-gradient(90deg, #3C1053 0%, #EC008C 65%, #FEDD00 100%);
          background-size: 200% 100%;
          animation: wmcFlowLine 3.5s linear infinite;
          transition: width 0.65s cubic-bezier(0.22, 1, 0.36, 1);
        }

        /* ───── STEPPER MODERNO ANIMADO EN PEDIDOS ───── */
        .wmc-stepper {
          position: relative;
          padding: 4px 20px 18px;
        }
        .wmc-stepper__track {
          position: absolute;
          top: 16px;
          left: 48px;
          right: 48px;
          height: 4px;
          border-radius: 999px;
          background: #EDE5F5;
          overflow: hidden;
        }
        .wmc-stepper__fill {
          height: 100%;
          border-radius: 999px;
          background: linear-gradient(90deg, #3C1053 0%, #EC008C 50%, #F7941D 100%);
          background-size: 200% 100%;
          animation: wmcFlowLine 2.8s linear infinite;
          transition: width 0.55s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .wmc-stepper__nodes {
          position: relative;
          z-index: 2;
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 8px;
        }
        .wmc-step {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 6px;
          text-align: center;
        }
        .wmc-step__dot {
          width: 24px;
          height: 24px;
          border-radius: 50%;
          background: #FFFFFF;
          border: 2px solid #D8CBE6;
          color: #8A7E96;
          font-size: 11px;
          font-weight: 800;
          display: grid;
          place-items: center;
          transition: all 0.25s ease;
        }
        .wmc-step.hecho .wmc-step__dot {
          background: #3C1053;
          border-color: #3C1053;
          color: #FFFFFF;
        }
        .wmc-step.actual .wmc-step__dot {
          background: #EC008C;
          border-color: #EC008C;
          color: #FFFFFF;
          transform: scale(1.12);
          animation: wmcPulseNode 1.9s infinite;
        }
        .wmc-step__lbl {
          font-size: 11.5px;
          font-weight: 600;
          color: #8A7E96;
          line-height: 1.2;
        }
        .wmc-step.hecho .wmc-step__lbl { color: #3C1053; font-weight: 700; }
        .wmc-step.actual .wmc-step__lbl { color: #EC008C; font-weight: 800; }

        .wmc-btn {
          position: relative;
          overflow: hidden;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 7px;
          border: none;
          border-radius: 999px;
          padding: 10px 20px;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
          text-decoration: none;
          transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.18s ease, background 0.16s ease, border-color 0.16s ease;
        }
        .wmc-btn:hover:not(:disabled) { transform: translateY(-1.5px); }
        .wmc-btn:active:not(:disabled) { transform: scale(0.98); }
        .wmc-btn:disabled { opacity: 0.52; cursor: not-allowed; }
        .wmc-btn--rosa { background: linear-gradient(135deg, #EC008C 0%, #C90079 100%); color: #FFFFFF; box-shadow: 0 8px 18px rgba(236, 0, 140, 0.24); }
        .wmc-btn--rosa:hover:not(:disabled) { box-shadow: 0 12px 24px rgba(236, 0, 140, 0.34); }
        .wmc-btn--uva { background: #3C1053; color: #FFFFFF; box-shadow: 0 6px 14px rgba(60, 16, 83, 0.2); }
        .wmc-btn--uva:hover:not(:disabled) { background: #2D0B40; }
        .wmc-btn--outline { background: #FFFFFF; color: #22182C; border: 1.5px solid #22182C; }
        .wmc-btn--outline:hover:not(:disabled) { background: #FFF2F9; border-color: #EC008C; color: #EC008C; }
        .wmc-btn--claro { background: #FFFFFF; color: #3C1053; border: 1px solid #DFD3EA; }
        .wmc-btn--claro:hover:not(:disabled) { background: #FAF7FC; border-color: #C7B0DC; }
        .wmc-btn--wa { background: #E8F7EF; color: #007A3B; border: 1px solid #B7E4C7; }
        .wmc-btn--wa:hover { background: #D7F3E3; }

        .wmc-card {
          background: #FFFFFF;
          border: 1px solid #E8DFF0;
          border-radius: 16px;
          padding: 24px;
          box-shadow: 0 4px 16px rgba(60, 16, 83, 0.04);
          margin-bottom: 18px;
        }

        .wmc-order-search { position: relative; max-width: 340px; margin-bottom: 14px; }
        .wmc-order-search input {
          width: 100%;
          box-sizing: border-box;
          background: #F4F1F8;
          border: 1.5px solid transparent;
          border-radius: 999px;
          padding: 10px 16px 10px 38px;
          font-size: 13.5px;
          color: #22182C;
          outline: none;
          transition: background 0.16s ease, border-color 0.16s ease;
        }
        .wmc-order-search input:focus { background: #FFFFFF; border-color: #EC008C; }
        .wmc-order-search__ico { position: absolute; left: 13px; top: 50%; transform: translateY(-50%); color: #6B6178; pointer-events: none; display: inline-flex; }
        .wmc-pills { display: flex; gap: 8px; flex-wrap: wrap; padding-bottom: 16px; margin-bottom: 18px; border-bottom: 1px solid #EFE8F5; }
        .wmc-filter-pill {
          border: 1px solid #DDD2EA;
          background: #F4F1F8;
          color: #3B3147;
          padding: 7px 15px;
          border-radius: 999px;
          font-size: 12.5px;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
        }
        .wmc-filter-pill:hover { background: #EAE2F4; }
        .wmc-filter-pill.activo { background: #EC008C; border-color: #EC008C; color: #FFFFFF; }

        .wmc-order-card {
          border: 1px solid #E8DFF0;
          border-radius: 16px;
          overflow: hidden;
          background: #FFFFFF;
          margin-bottom: 16px;
          box-shadow: 0 3px 12px rgba(60, 16, 83, 0.04);
          transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
        }
        .wmc-order-card:hover { transform: translateY(-2px); border-color: #F3B3D8; box-shadow: 0 10px 24px rgba(60, 16, 83, 0.08); }
        .wmc-order-card__top { padding: 18px 20px 14px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
        .wmc-badge { display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px; font-size: 11.5px; font-weight: 800; }

        .wmc-field { display: flex; flex-direction: column; gap: 6px; }
        .wmc-field label { font-size: 12.5px; font-weight: 700; color: #3B3147; }
        .wmc-input, .wmc-select {
          width: 100%;
          box-sizing: border-box;
          border: 1.5px solid #DFD3EA;
          border-radius: 11px;
          padding: 11px 13px;
          font-size: 13.5px;
          color: #22182C;
          background: #FFFFFF;
          outline: none;
          transition: border-color 0.16s ease, box-shadow 0.16s ease;
        }
        .wmc-input:focus, .wmc-select:focus { border-color: #EC008C; box-shadow: 0 0 0 4px rgba(236, 0, 140, 0.12); }
        .wmc-input:disabled { background: #F6F3F9; color: #776C84; }
        .wmc-grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
        .wmc-pass-wrap { position: relative; display: flex; align-items: center; }
        .wmc-pass-wrap .wmc-input { padding-right: 70px; }
        .wmc-pass-toggle {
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

        .wmc-feedback { background: #F8F3FC; border-top: 1px solid #ECE2F4; padding: 28px 20px; text-align: center; }
        .wmc-feedback p { margin: 0 0 12px; font-size: 14px; font-weight: 600; color: #3B3147; }

        /* ───── MODAL DE AGOTADOS Y SIMILARES ───── */
        .wmc-reorden-backdrop {
          position: fixed;
          inset: 0;
          z-index: 140;
          background: rgba(24, 10, 34, 0.54);
          backdrop-filter: blur(4px);
          -webkit-backdrop-filter: blur(4px);
          display: grid;
          place-items: center;
          padding: 18px;
          animation: wmcFadeInBg 0.22s ease both;
        }
        .wmc-reorden-backdrop.saliendo {
          animation: wmcFadeOutBg 0.2s ease forwards;
        }
        @keyframes wmcFadeInBg {
          from { opacity: 0; }
          to   { opacity: 1; }
        }
        @keyframes wmcFadeOutBg {
          from { opacity: 1; }
          to   { opacity: 0; }
        }
        .wmc-reorden-modal {
          width: min(880px, 100%);
          max-height: min(88vh, 780px);
          background: #FFFFFF;
          border-radius: 22px;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          box-shadow: 0 26px 60px rgba(24, 10, 34, 0.28), 0 4px 16px rgba(236, 0, 140, 0.08);
          animation: wmcReordenIn 0.26s cubic-bezier(0.22, 1, 0.36, 1) both;
        }
        .wmc-reorden-modal.saliendo {
          animation: wmcReordenOut 0.2s cubic-bezier(0.4, 0, 1, 1) forwards;
        }
        @keyframes wmcReordenIn {
          from { opacity: 0; transform: translateY(10px) scale(0.97); }
          to   { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes wmcReordenOut {
          from { opacity: 1; transform: translateY(0) scale(1); }
          to   { opacity: 0; transform: translateY(8px) scale(0.97); }
        }
        .wmc-reorden-head {
          flex-shrink: 0;
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 16px;
          padding: 22px 24px 16px;
          border-bottom: 1px solid rgba(46, 16, 56, 0.07);
          background: #FFFFFF;
        }
        .wmc-reorden-eyebrow {
          display: inline-flex;
          align-items: center;
          padding: 4px 11px;
          border-radius: 999px;
          background: #FDF2F8;
          color: #EC008C;
          font-size: 11.5px;
          font-weight: 800;
          margin-bottom: 8px;
        }
        .wmc-reorden-title {
          margin: 0 0 4px;
          font-size: 20px;
          font-weight: 900;
          color: #2E1038;
          line-height: 1.22;
        }
        .wmc-reorden-sub {
          margin: 0;
          font-size: 13px;
          color: #665B73;
          line-height: 1.48;
        }
        .wmc-reorden-cerrar {
          flex-shrink: 0;
          width: 34px;
          height: 34px;
          border-radius: 50%;
          border: none;
          background: #F6F4F8;
          color: #5A5068;
          display: grid;
          place-items: center;
          cursor: pointer;
          transition: background-color 0.18s ease, color 0.18s ease, transform 0.14s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .wmc-reorden-cerrar:hover {
          background: #FDF2F8;
          color: #EC008C;
        }
        .wmc-reorden-cerrar:active {
          transform: scale(0.93);
        }
        .wmc-reorden-cerrar:focus:not(:focus-visible) {
          outline: none;
        }
        .wmc-reorden-cerrar:focus-visible {
          outline: 2px solid #EC008C;
          outline-offset: 2px;
        }
        .wmc-reorden-cerrar svg {
          width: 15px;
          height: 15px;
          fill: none;
          stroke: currentColor;
        }
        .wmc-reorden-body {
          flex: 1;
          min-height: 0;
          overflow-y: auto;
          overscroll-behavior: contain;
          padding: 18px 24px 20px;
          display: grid;
          gap: 16px;
          scrollbar-width: thin;
          scrollbar-color: rgba(60, 16, 83, 0.20) transparent;
        }
        .wmc-reorden-body::-webkit-scrollbar {
          width: 6px;
        }
        .wmc-reorden-body::-webkit-scrollbar-track {
          background: transparent;
          margin: 8px 0;
        }
        .wmc-reorden-body::-webkit-scrollbar-thumb {
          background: rgba(60, 16, 83, 0.18);
          border-radius: 999px;
          border: none;
        }
        .wmc-reorden-body::-webkit-scrollbar-thumb:hover {
          background: rgba(236, 0, 140, 0.36);
        }
        .wmc-reorden-grupo {
          border: 1px solid rgba(46, 16, 56, 0.08);
          border-radius: 18px;
          padding: 16px;
          background: #FAF8FC;
        }
        .wmc-reorden-grupo__top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
        }
        .wmc-reorden-badge-off {
          display: inline-flex;
          align-items: center;
          padding: 3px 10px;
          border-radius: 999px;
          background: #FEECE8;
          color: #C8320A;
          font-size: 11px;
          font-weight: 800;
        }
        .wmc-reorden-badge-ok {
          display: inline-flex;
          align-items: center;
          padding: 3px 9px;
          border-radius: 999px;
          background: #E8F7EF;
          color: #007A3B;
          font-size: 10.5px;
          font-weight: 800;
        }
        .wmc-reorden-card {
          border: 1px solid rgba(46, 16, 56, 0.08);
          box-shadow: 0 2px 10px rgba(46, 16, 56, 0.04);
        }
        .wmc-reorden-card:hover {
          transform: translateY(-2px);
          border-color: rgba(236, 0, 140, 0.26);
          box-shadow: 0 12px 24px rgba(46, 16, 56, 0.09);
        }
        .wmc-reorden-actions {
          display: flex;
          align-items: center;
          gap: 8px;
          margin-top: 4px;
        }
        .wmc-reorden-qty {
          display: inline-flex;
          align-items: center;
          height: 36px;
          padding: 0 3px;
          border-radius: 999px;
          background: #F6F4F8;
          border: 1px solid rgba(46, 16, 56, 0.07);
          flex-shrink: 0;
        }
        .wmc-reorden-qty button {
          border: none;
          background: transparent;
          width: 28px;
          height: 28px;
          border-radius: 50%;
          display: grid;
          place-items: center;
          font-size: 15px;
          font-weight: 700;
          color: #3C1053;
          cursor: pointer;
          transition: background-color 0.16s ease, color 0.16s ease, transform 0.12s ease;
        }
        .wmc-reorden-qty button:hover {
          background: #FDF2F8;
          color: #EC008C;
        }
        .wmc-reorden-qty button:active {
          transform: scale(0.92);
        }
        .wmc-reorden-qty span {
          min-width: 24px;
          text-align: center;
          font-size: 13px;
          font-weight: 800;
          color: #22182C;
          font-variant-numeric: tabular-nums;
        }
        .wmc-reorden-add {
          flex: 1;
          height: 36px;
          padding: 0 12px;
          border: none;
          border-radius: 999px;
          background: #EC008C;
          color: #FFFFFF;
          font-size: 12.5px;
          font-weight: 700;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          white-space: nowrap;
          cursor: pointer;
          box-shadow: 0 5px 14px rgba(236, 0, 140, 0.22);
          transition: background-color 0.18s ease, transform 0.15s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.18s ease;
        }
        .wmc-reorden-add:hover {
          background: #C40076;
          transform: translateY(-1px);
          box-shadow: 0 8px 18px rgba(236, 0, 140, 0.30);
        }
        .wmc-reorden-add:active {
          transform: scale(0.97);
        }
        .wmc-reorden-add.ok {
          background: #00A650;
          box-shadow: 0 5px 14px rgba(0, 166, 80, 0.24);
        }
        .wmc-reorden-add:focus:not(:focus-visible) {
          outline: none;
        }
        .wmc-reorden-add:focus-visible {
          outline: 2px solid #3C1053;
          outline-offset: 2px;
        }
        .wmc-reorden-foot {
          flex-shrink: 0;
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 12px;
          padding: 14px 24px 18px;
          border-top: 1px solid rgba(46, 16, 56, 0.07);
          background: #FFFFFF;
        }
        .wmc-reorden-listo {
          min-width: 164px;
          height: 44px;
          padding: 0 26px;
          border: none;
          border-radius: 999px;
          background: #EC008C;
          color: #FFFFFF;
          font-size: 14.5px;
          font-weight: 700;
          letter-spacing: 0.01em;
          cursor: pointer;
          box-shadow: 0 8px 20px rgba(236, 0, 140, 0.24);
          transition: background-color 0.18s ease, transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.18s ease;
        }
        .wmc-reorden-listo:hover {
          background: #C40076;
          transform: translateY(-1px);
          box-shadow: 0 12px 24px rgba(236, 0, 140, 0.32);
        }
        .wmc-reorden-listo:active {
          transform: scale(0.98);
          box-shadow: 0 4px 12px rgba(236, 0, 140, 0.20);
        }
        .wmc-reorden-listo:focus:not(:focus-visible) {
          outline: none;
        }
        .wmc-reorden-listo:focus-visible {
          outline: 2px solid #3C1053;
          outline-offset: 2px;
        }

        .wmc-qr-backdrop {
          position: fixed;
          inset: 0;
          z-index: 120;
          background: rgba(24, 10, 34, 0.58);
          backdrop-filter: blur(5px);
          display: grid;
          place-items: center;
          padding: 16px;
        }
        .wmc-qr-backdrop.saliendo { opacity: 0; transition: opacity 0.2s ease; }
        .wmc-qr-modal {
          background: #FFFFFF;
          border-radius: 20px;
          padding: 26px;
          width: min(460px, 100%);
          max-height: 88vh;
          overflow-y: auto;
          box-shadow: 0 22px 48px rgba(24, 10, 34, 0.3);
          animation: wmcPopIn 0.24s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .wmc-qr-modal.saliendo { transform: scale(0.94); opacity: 0; transition: transform 0.2s ease, opacity 0.2s ease; }

        .wmc-reco-box {
          margin-top: 12px;
          padding: 12px;
          border-radius: 12px;
          background: #FAF7FC;
          border: 1px solid #EAE0F2;
        }
        .wmc-reco-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 8px 0;
          border-bottom: 1px solid #EFE8F5;
        }
        .wmc-reco-item:last-child { border-bottom: none; padding-bottom: 0; }
        .wmc-reco-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 14px;
        }
        @media (max-width: 780px) {
          .wmc-reco-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .wmc-reorden-head { padding: 18px 18px 14px; }
          .wmc-reorden-body { padding: 14px 18px 16px; }
          .wmc-reorden-foot { padding: 12px 18px 16px; justify-content: center; }
          .wmc-reorden-listo { width: 100%; max-width: 260px; }
        }
        @media (max-width: 520px) {
          .wmc-reco-grid { grid-template-columns: 1fr; }
        }
        @media (prefers-reduced-motion: reduce) {
          .wmc-heart-btn.like-burst svg,
          .wmc-heart-btn.like-burst::after,
          .wmc-heart-btn.like-burst::before,
          .wmc-reorden-backdrop,
          .wmc-reorden-backdrop.saliendo,
          .wmc-reorden-modal,
          .wmc-reorden-modal.saliendo {
            animation: none !important;
          }
          .wmc-prod-card,
          .wmc-prod-imgbox img,
          .wmc-heart-btn,
          .wmc-reorden-cerrar,
          .wmc-reorden-add,
          .wmc-reorden-listo {
            transition: none !important;
          }
          .wmc-prod-card:hover,
          .wmc-prod-card:hover .wmc-prod-imgbox img,
          .wmc-reorden-add:hover,
          .wmc-reorden-listo:hover {
            transform: none !important;
          }
        }
      `}</style>

      {cargando || !cliente ? (
        <div style={{ textAlign: 'center', padding: '72px 20px', color: '#665B73' }}>
          <div className="wmc-spinner" />
          <p style={{ margin: 0, fontWeight: 600 }}>Cargando tu cuenta...</p>
        </div>
      ) : (
        <div className="wmc-contenido-fade">
          <div className="wmc-subbar">
            <nav className="wmc-migas" aria-label="Ubicación">
              <button type="button" onClick={() => onIrATienda && onIrATienda('#/')}>Inicio</button>
              <span>/</span>
              <button type="button" onClick={() => navegarSeccion('inicio')}>Cuenta</button>
              <span>/</span>
              <span className="actual">{NOMBRES_SECCION[seccionActiva] || 'Inicio'}</span>
            </nav>

            <div className="wmc-quick-icons">
              <button
                type="button"
                title="Mensajes y avisos"
                onClick={() => navegarSeccion('mensajes')}
                className={`wmc-ico-btn ${seccionActiva === 'mensajes' ? 'activo' : ''}`}
              >
                <Icono name="mail" size={18} />
                {nuevosMensajes > 0 && (
                  <span className="wmc-ico-dot" aria-label={`${nuevosMensajes} mensajes sin leer`}>
                    {nuevosMensajes > 99 ? '99+' : nuevosMensajes}
                  </span>
                )}
              </button>
              <button
                type="button"
                title="Configuración de la cuenta"
                onClick={() => navegarSeccion('config_inicio')}
                className={`wmc-ico-btn ${esSeccionConfig ? 'activo' : ''}`}
              >
                <Icono name="gear" size={18} />
              </button>
            </div>
          </div>

          <div className="wmc-shell">
            {/* MENÚ LATERAL DESPLEGABLE */}
            <aside className="wmc-sidebar" aria-label="Menú de tu cuenta">
              <div className="wmc-greet">
                <span className="wmc-greet__mark"><Icono name="star" size={16} /></span>
                <div>
                  <h1>Hola, {primerNombre}</h1>
                  <small>
                    {cliente.es_miembro_plus ? 'Miembro Plus · ' : ''}
                    {cliente.tipo_cliente === 'mayorista' ? 'Mayorista' : 'Menudeo'}
                  </small>
                </div>
              </div>

              <div className="wmc-group">
                <button
                  type="button"
                  className="wmc-group__head"
                  onClick={() => setGrupoCuentaAbierto(v => !v)}
                  aria-expanded={grupoCuentaAbierto}
                >
                  <span className="wmc-group__left">
                    <span className="wmc-group__ico"><Icono name="user" size={16} /></span>
                    <span>Cuenta</span>
                  </span>
                  <span className={`wmc-chev ${grupoCuentaAbierto ? 'abierto' : ''}`}>
                    <Icono name="chevron-down" size={16} />
                  </span>
                </button>

                <div className={`wmc-collapse ${grupoCuentaAbierto ? 'abierto' : ''}`}>
                  <div className="wmc-collapse__inner">
                    <div className="wmc-nav-list">
                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'inicio' ? 'activo' : ''}`} onClick={() => navegarSeccion('inicio')}>
                        <span>Inicio</span>
                      </button>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'pedidos' ? 'activo' : ''}`} onClick={() => navegarSeccion('pedidos')}>
                        <span>Pedidos</span>
                        {pedidos.length > 0 && <span style={{ fontSize: 11.5, color: '#6B6178', fontWeight: 700 }}>{pedidos.length}</span>}
                      </button>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'plus' ? 'activo' : ''}`} onClick={() => navegarSeccion('plus')}>
                        <span>Candy Plus</span>
                        {cliente.es_miembro_plus && <span className="wmc-nav-pill">Activo</span>}
                      </button>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'saldo' ? 'activo' : ''}`} onClick={() => navegarSeccion('saldo')}>
                        <span>Saldo a Favor</span>
                        <span style={{ fontSize: 11.5, fontWeight: 800, color: '#007A3B' }}>{dineroMX(cliente.saldo_a_favor)}</span>
                      </button>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'mensajes' ? 'activo' : ''}`} onClick={() => navegarSeccion('mensajes')}>
                        <span>Mensajes</span>
                        {nuevosMensajes > 0 && (
                          <span style={{ fontSize: 11.5, color: '#EC008C', fontWeight: 800 }}>
                            {nuevosMensajes > 99 ? '99+' : nuevosMensajes}
                          </span>
                        )}
                      </button>

                      <span className="wmc-nav-sublabel">Tus productos</span>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'reordenar' ? 'activo' : ''}`} onClick={() => navegarSeccion('reordenar')}>
                        <span>Volver a pedir</span>
                        {productosAnteriores.length > 0 && (
                          <span style={{ fontSize: 11.5, color: '#6B6178', fontWeight: 700 }}>{productosAnteriores.length}</span>
                        )}
                      </button>

                      <button
                        type="button"
                        className={`wmc-nav-item ${seccionActiva === 'favoritos' ? 'activo' : ''}`}
                        onClick={() => {
                          setListaActivaId(null);
                          navegarSeccion('favoritos');
                        }}
                      >
                        <span>Listas y favoritos</span>
                        {totalArticulosGuardados > 0 && (
                          <span style={{ fontSize: 11.5, color: '#EC008C', fontWeight: 800 }}>{totalArticulosGuardados}</span>
                        )}
                      </button>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'listas' ? 'activo' : ''}`} onClick={() => navegarSeccion('listas')}>
                        <span>Piñata y aguinaldos</span>
                        {(resumenListas.pinataPiezas > 0 || resumenListas.bolsaPiezas > 0) && (
                          <span className="wmc-nav-pill">Guardado</span>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="wmc-group">
                <button
                  type="button"
                  className="wmc-group__head"
                  onClick={() => setGrupoConfigAbierto(v => !v)}
                  aria-expanded={grupoConfigAbierto}
                >
                  <span className="wmc-group__left">
                    <span className="wmc-group__ico"><Icono name="gear" size={16} /></span>
                    <span>Configuración</span>
                  </span>
                  <span className={`wmc-chev ${grupoConfigAbierto ? 'abierto' : ''}`}>
                    <Icono name="chevron-down" size={16} />
                  </span>
                </button>

                <div className={`wmc-collapse ${grupoConfigAbierto ? 'abierto' : ''}`}>
                  <div className="wmc-collapse__inner">
                    <div className="wmc-nav-list">
                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'config_inicio' ? 'activo' : ''}`} onClick={() => navegarSeccion('config_inicio')}>
                        <span>Inicio</span>
                      </button>

                      <span className="wmc-nav-sublabel">Datos personales</span>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'contacto' ? 'activo' : ''}`} onClick={() => navegarSeccion('contacto')}>
                        <span>Información de contacto y contraseña</span>
                      </button>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'direcciones' ? 'activo' : ''}`} onClick={() => navegarSeccion('direcciones')}>
                        <span>Direcciones y sucursal</span>
                      </button>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'facturacion' ? 'activo' : ''}`} onClick={() => navegarSeccion('facturacion')}>
                        <span>Facturación y autofactura</span>
                      </button>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'pagos' ? 'activo' : ''}`} onClick={() => navegarSeccion('pagos')}>
                        <span>Pago y Saldo a Favor</span>
                      </button>

                      <span className="wmc-nav-sublabel">Comunicaciones y privacidad</span>

                      <button type="button" className={`wmc-nav-item ${seccionActiva === 'comunicaciones' ? 'activo' : ''}`} onClick={() => navegarSeccion('comunicaciones')}>
                        <span>Comunicaciones</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onCerrarSesion && onCerrarSesion(false)}
                className="wmc-logout-btn"
              >
                <span className="wmc-logout-ico"><Icono name="logout" size={16} /></span>
                <span>Cerrar sesión</span>
              </button>
            </aside>

            {/* PANEL DERECHO */}
            <div key={seccionActiva} className="wmc-panel">
              {seccionActiva === 'inicio' && (
                <div>
                  <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('pedidos')}>
                    <div className="wmc-row-card__left">
                      <span className="wmc-row-card__ico"><Icono name="box" size={21} /></span>
                      <div>
                        <b style={{ display: 'block', fontSize: 16.5, color: '#22182C' }}>Pedidos</b>
                        <span style={{ fontSize: 13, color: '#665B73' }}>
                          {pedidos.length > 0
                            ? `Tienes ${pedidos.length} pedido(s) registrados · Último: ${pedidos[0].folio || `#${pedidos[0].id_pedido}`}`
                            : 'Consulta tus compras, rastrea envíos y muestra tu código QR en sucursal.'}
                        </span>
                      </div>
                    </div>
                    <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={20} /></span>
                  </button>

                  <div className="wmc-config-grid">
                    <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('saldo')}>
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico wmc-row-card__ico--verde"><Icono name="wallet" size={21} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15.5, color: '#22182C' }}>
                            Saldo a Favor · <span style={{ color: '#007A3B' }}>{dineroMX(cliente.saldo_a_favor)}</span>
                          </b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>
                            Úsalo al finalizar tu compra o revisa abonos por garantía 24 h.
                          </span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>

                    <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('facturacion')}>
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico wmc-row-card__ico--rosa"><Icono name="file" size={21} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15.5, color: '#22182C' }}>Autofacturación</b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>
                            {cliente.rfc
                              ? `RFC guardado: ${cliente.rfc} · Factura tus pedidos en un clic.`
                              : 'Guarda tus datos fiscales y factura tus compras cuando lo necesites.'}
                          </span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>
                  </div>

                  <section className="wmc-plus-strip">
                    <div className="wmc-plus-logo">
                      Candy <span>PLUS</span>
                    </div>

                    <div className="wmc-plus-perks">
                      <div className="wmc-perk">
                        <span className="wmc-perk__ico"><Icono name="truck" size={18} /></span>
                        <span>
                          {configPlus.plus_envio_gratis
                            ? `Envío sin costo desde ${dineroMX(configPlus.plus_envio_gratis_minimo)}`
                            : 'Envío preferencial en Puebla'}
                        </span>
                      </div>

                      <div className="wmc-perk">
                        <span className="wmc-perk__ico"><Icono name="tag" size={18} /></span>
                        <span>
                          {Number(configPlus.plus_descuento_pct) > 0
                            ? `${configPlus.plus_descuento_pct}% de descuento adicional Plus`
                            : '5% desde 5 piezas + promos Plus'}
                        </span>
                      </div>

                      <div className="wmc-perk">
                        <span className="wmc-perk__ico"><Icono name="gift" size={18} /></span>
                        <span>Acceso prioritario a temporadas y aguinaldos</span>
                      </div>
                    </div>

                    <div style={{ textAlign: 'center' }}>
                      <button type="button" onClick={() => navegarSeccion('plus')} className="wmc-btn wmc-btn--outline">
                        {cliente.es_miembro_plus ? 'Ver mi membresía Plus' : 'Ver mi progreso Plus'}
                      </button>
                      <small style={{ display: 'block', fontSize: 11, color: '#6B6178', marginTop: 4 }}>
                        {cliente.es_miembro_plus
                          ? 'Membresía habilitada'
                          : `${resumenCompras.totalPedidos}/${configPlus.plus_min_pedidos} pedidos acumulados`}
                      </small>
                    </div>
                  </section>

                  <div className="wmc-config-grid">
                    <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('reordenar')}>
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico"><Icono name="repeat" size={20} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15, color: '#22182C' }}>Volver a pedir</b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>
                            {productosAnteriores.length > 0
                              ? `${productosAnteriores.length} producto(s) de tus compras anteriores`
                              : 'Aquí aparecerán los dulces que pidas con frecuencia.'}
                          </span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>

                    <button
                      type="button"
                      className="wmc-row-card"
                      onClick={() => {
                        setListaActivaId(null);
                        navegarSeccion('favoritos');
                      }}
                    >
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico wmc-row-card__ico--rosa"><Icono name="heart" size={20} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15, color: '#22182C' }}>Listas y favoritos</b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>
                            {totalArticulosGuardados > 0
                              ? `${listasCliente.length} lista(s) · ${totalArticulosGuardados} dulce(s) guardados`
                              : 'Guarda tus dulces favoritos y arma listas para fiestas o surtidos.'}
                          </span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>

                    <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('listas')}>
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico wmc-row-card__ico--oro"><Icono name="gift" size={20} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15, color: '#22182C' }}>Mi Piñata y Aguinaldos</b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>
                            {resumenListas.pinataPiezas > 0 || resumenListas.bolsaPiezas > 0
                              ? `${resumenListas.pinataPiezas} en piñata · ${resumenListas.bolsaPiezas} por bolsita`
                              : 'Arma tu surtido interactivo y retómalo cuando quieras.'}
                          </span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>
                  </div>
                </div>
              )}

              {/* ────────── PEDIDOS CON STEPPER ANIMADO Y VOLVER A PEDIR INTELIGENTE ────────── */}
              {seccionActiva === 'pedidos' && (
                <div>
                  <h2 className="wmc-h2">Pedidos</h2>

                  <div className="wmc-order-search">
                    <span className="wmc-order-search__ico"><Icono name="search" size={16} /></span>
                    <input
                      type="search"
                      placeholder="Busca tus compras por folio o producto"
                      value={busquedaPedidos}
                      onChange={e => setBusquedaPedidos(e.target.value)}
                    />
                  </div>

                  <div className="wmc-pills">
                    {[
                      { id: 'todo', label: 'Todo' },
                      { id: '30d', label: 'Últimos 30 días' },
                      { id: 'en_proceso', label: 'En proceso' },
                      { id: 'entregados', label: 'Entregados' },
                      { id: 'sucursal', label: 'Recolección QR' }
                    ].map(f => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setFiltroPedidos(f.id)}
                        className={`wmc-filter-pill ${filtroPedidos === f.id ? 'activo' : ''}`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  {pedidosFiltrados.length === 0 ? (
                    <div className="wmc-card" style={{ textAlign: 'center', padding: '44px 20px' }}>
                      <div style={{ width: 56, height: 56, borderRadius: 16, background: '#FCE7F3', color: '#EC008C', display: 'grid', placeItems: 'center', margin: '0 auto 12px' }}>
                        <Icono name="bag" size={26} />
                      </div>
                      <b style={{ display: 'block', fontSize: 16, marginBottom: 6 }}>
                        {pedidos.length === 0 ? 'Aún no tienes pedidos registrados' : 'No encontramos pedidos con este filtro'}
                      </b>
                      <p style={{ fontSize: 13.5, color: '#665B73', margin: '0 0 18px' }}>
                        {pedidos.length === 0
                          ? 'Explora nuestro catálogo o arma tu piñata y aguinaldos en línea.'
                          : 'Prueba limpiando la búsqueda o selecciona "Todo".'}
                      </p>
                      {pedidos.length === 0 ? (
                        <button type="button" onClick={() => onIrATienda && onIrATienda('#catalogo')} className="wmc-btn wmc-btn--rosa">
                          Explorar catálogo
                        </button>
                      ) : (
                        <button type="button" onClick={() => { setFiltroPedidos('todo'); setBusquedaPedidos(''); }} className="wmc-btn wmc-btn--claro">
                          Ver todos mis pedidos
                        </button>
                      )}
                    </div>
                  ) : (
                    pedidosFiltrados.map(p => {
                      const estKey = String(p.estado_pedido || 'recibido').toLowerCase();
                      const est = ETIQUETA_ESTADO_PEDIDO[estKey] || { texto: p.estado_pedido || 'Recibido', bg: '#F4EFFA', color: '#3C1053', paso: 1 };
                      const abierto = pedidoExpandido === p.id_pedido;
                      const items = detallesPorPedido[p.id_pedido] || [];
                      const facturaDelPedido = facturas.find(f => Number(f.id_pedido) === Number(p.id_pedido) && f.estatus !== 'cancelada');

                      return (
                        <article key={p.id_pedido} className="wmc-order-card">
                          <div className="wmc-order-card__top">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                              <span className="wmc-row-card__ico">
                                <Icono name={p.tipo_entrega === 'sucursal' ? 'bag' : 'truck'} size={20} />
                              </span>
                              <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 2 }}>
                                  <span style={{ fontSize: 12, color: '#6B6178', fontWeight: 600 }}>
                                    {p.tipo_entrega === 'sucursal'
                                      ? `Recolección en Sucursal ${p.sucursal_recoleccion || ''}`
                                      : 'Envío a domicilio en Puebla'}
                                  </span>
                                  <span className="wmc-badge" style={{ background: est.bg, color: est.color }}>
                                    {est.texto}
                                  </span>
                                </div>
                                <h3 style={{ margin: '0 0 2px', fontSize: 16.5, fontWeight: 900, color: '#22182C' }}>
                                  {est.texto} · {formatoFechaLarga(p.fecha_pedido || p.created_at)}
                                </h3>
                                <div style={{ fontSize: 12.5, color: '#665B73' }}>
                                  Folio <b style={{ fontFamily: 'monospace', color: '#3C1053' }}>{p.folio || `#${p.id_pedido}`}</b> · Total <b>{dineroMX(p.total)}</b>
                                  {Number(p.saldo_aplicado || 0) > 0 && ` · Saldo usado: ${dineroMX(p.saldo_aplicado)}`}
                                </div>
                              </div>
                            </div>

                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                onClick={() => volverAPedirCompleto(p)}
                                className="wmc-btn wmc-btn--rosa"
                              >
                                <Icono name="repeat" size={14} />
                                <span>Volver a pedir</span>
                              </button>

                              {p.tipo_entrega === 'sucursal' && p.codigo_qr && (
                                <button
                                  type="button"
                                  onClick={() => { setCerrandoQR(false); setPedidoQR(p); }}
                                  className="wmc-btn wmc-btn--uva"
                                >
                                  <Icono name="qr" size={15} />
                                  <span>Código QR</span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => setPedidoExpandido(abierto ? null : p.id_pedido)}
                                className="wmc-btn wmc-btn--outline"
                              >
                                {abierto ? 'Ocultar detalles' : 'Ver detalles'}
                              </button>
                            </div>
                          </div>

                          {renderStepperPedido(p)}

                          <div className={`wmc-collapse ${abierto ? 'abierto' : ''}`}>
                            <div className="wmc-collapse__inner">
                              <div style={{ padding: '16px 20px', borderTop: '1px solid #EFE8F5', background: '#FCF9FE' }}>
                                {items.length === 0 ? (
                                  <p style={{ margin: 0, fontSize: 13, color: '#6B6178' }}>Sin líneas registradas.</p>
                                ) : (
                                  <div style={{ display: 'grid', gap: 10, marginBottom: 14 }}>
                                    {items.map((it, idx) => {
                                      const enCat = buscarProductoEnCatalogo(it.codigo_barras, it.nombre_producto);
                                      const disponible = catalogoStock.length === 0 ? true : Boolean(enCat?.disponible);
                                      return (
                                        <div
                                          key={it.id_detalle || idx}
                                          style={{
                                            display: 'flex',
                                            justifyContent: 'space-between',
                                            alignItems: 'center',
                                            flexWrap: 'wrap',
                                            gap: 10,
                                            paddingBottom: 8,
                                            borderBottom: '1px solid #EFE7F5'
                                          }}
                                        >
                                          <div>
                                            <b style={{ fontSize: 13.5, color: '#22182C' }}>{it.cantidad} × {it.nombre_producto}</b>
                                            <small style={{ display: 'block', fontSize: 12, color: '#6B6178' }}>
                                              {it.presentacion || 'Pieza'} · {dineroMX(it.precio_unitario)} c/u
                                              {!disponible && <span style={{ color: '#C8320A', fontWeight: 700 }}> · Sin existencia actual</span>}
                                            </small>
                                          </div>
                                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                            <b style={{ fontSize: 13.5 }}>{dineroMX(it.subtotal_linea)}</b>
                                            {disponible ? (
                                              <button
                                                type="button"
                                                onClick={() => onAgregarCarrito && onAgregarCarrito(enCat?.codigo_barras || it.codigo_barras, it.nombre_producto, 1)}
                                                className="wmc-btn wmc-btn--claro"
                                                style={{ padding: '5px 12px', fontSize: 11.5 }}
                                              >
                                                Volver a pedir
                                              </button>
                                            ) : (
                                              <button
                                                type="button"
                                                onClick={() => abrirReordenModal({
                                                  folio: p.folio || `#${p.id_pedido}`,
                                                  origen: 'pedido',
                                                  agregados: [],
                                                  agotados: [{
                                                    codigo_barras: enCat?.codigo_barras || it.codigo_barras || '',
                                                    nombre: it.nombre_producto,
                                                    presentacion: it.presentacion || 'Pieza',
                                                    precio_unitario: Number(enCat?.precio_unitario ?? it.precio_unitario ?? 0),
                                                    prodCatalogo: enCat
                                                  }],
                                                  codigosContexto: (detallesPorPedido[p.id_pedido] || []).flatMap(x => [
                                                    x.codigo_barras,
                                                    normalizarTextoSimilares(x.nombre_producto || '')
                                                  ])
                                                })}
                                                className="wmc-btn wmc-btn--claro"
                                                style={{ padding: '5px 12px', fontSize: 11.5, color: '#EC008C', borderColor: '#F3B3D8' }}
                                              >
                                                Ver similares
                                              </button>
                                            )}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}

                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                                  <small style={{ fontSize: 12, color: '#665B73' }}>
                                    ¿Algún dulce llegó dañado? Tienes <b>24 horas</b> desde la entrega para reportarlo y recibir bonificación en Saldo a Favor.
                                  </small>
                                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                    {facturaDelPedido ? (
                                      <button
                                        type="button"
                                        onClick={() => setFacturaVista(facturaDelPedido)}
                                        className="wmc-btn wmc-btn--claro"
                                        style={{ padding: '7px 14px', fontSize: 12 }}
                                      >
                                        Ver factura ({facturaDelPedido.folio_fiscal})
                                      </button>
                                    ) : est.paso > 0 ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setFolioAutofactura(p.folio || '');
                                          navegarSeccion('facturacion');
                                        }}
                                        className="wmc-btn wmc-btn--claro"
                                        style={{ padding: '7px 14px', fontSize: 12 }}
                                      >
                                        Autofacturar pedido
                                      </button>
                                    ) : null}

                                    <a
                                      href={waLink(`¡Hola! Quiero reportar garantía 24h en mi pedido ${p.folio || `#${p.id_pedido}`}.`)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="wmc-btn wmc-btn--wa"
                                      style={{ padding: '7px 14px', fontSize: 12 }}
                                    >
                                      Reportar garantía (WhatsApp)
                                    </a>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              )}

              {/* ────────── CANDY PLUS: CREDENCIAL DE MEMBRESÍA CON BRILLO PLATEADO ────────── */}
              {seccionActiva === 'plus' && (
                <div>
                  <h2 className="wmc-h2">Candy Plus</h2>
                  <p className="wmc-sub">
                    {cliente.es_miembro_plus
                      ? 'Tu membresía está habilitada. Presenta o disfruta tus beneficios automáticos en la tienda.'
                      : 'Completa los requisitos de compras para desbloquear tu tarjeta de membresía y recibir tu aviso de activación en Mensajes.'}
                  </p>

                  <div className="wmc-plus-showcase">
                    <article
                      className={`wmc-member-card ${cliente.es_miembro_plus ? 'wmc-member-card--activa' : 'wmc-member-card--bloqueada'}`}
                      aria-label="Tarjeta de membresía Candy Plus"
                    >
                      <div className="wmc-member-top">
                        <div className="wmc-member-logo">
                          <img
                            src="/img/LOGO%20CANDY.png"
                            alt="Dulcerías Candy"
                            onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                          />
                          <span style={{ fontSize: 12, fontWeight: 900, letterSpacing: '0.08em' }}>
                            MEMBRESÍA PLUS
                          </span>
                        </div>

                        {cliente.es_miembro_plus ? (
                          <span className="wmc-member-active-tag">Habilitada</span>
                        ) : (
                          <span className="wmc-member-lock-tag">
                            <Icono name="lock" size={12} />
                            <span>Inhabilitada</span>
                          </span>
                        )}
                      </div>

                      <div className="wmc-member-mid">
                        <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '0.1em', textTransform: 'uppercase', opacity: 0.72, marginBottom: 4 }}>
                          {cliente.es_miembro_plus ? 'Clave de socio Candy Plus' : 'Se activará al completar tu meta'}
                        </div>
                        <div className="wmc-member-code">
                          {cliente.es_miembro_plus ? codigoSocioMembresia(cliente.id_cliente) : 'CANDY-••••-••••'}
                        </div>
                      </div>

                      <div className="wmc-member-bot" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12 }}>
                        <div>
                          <small style={{ display: 'block', fontSize: 9.5, letterSpacing: '0.08em', textTransform: 'uppercase', opacity: 0.72 }}>
                            Socio
                          </small>
                          <b style={{ display: 'block', fontSize: 13.5, fontWeight: 800, textTransform: 'uppercase', maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {cliente.nombre_completo}
                          </b>
                          <small style={{ display: 'block', fontSize: 10, opacity: 0.75, marginTop: 2 }}>
                            Desde {miembroDesde(cliente.fecha_registro)}
                          </small>
                        </div>

                        <div className="wmc-member-barcode" aria-hidden="true" />
                      </div>
                    </article>

                    <div className="wmc-plus-progress-panel">
                      <div>
                        <span
                          className="wmc-badge"
                          style={{
                            background: cliente.es_miembro_plus ? '#E8F7EF' : '#F3EFF8',
                            color: cliente.es_miembro_plus ? '#007A3B' : '#5D5668',
                            marginBottom: 8
                          }}
                        >
                          {cliente.es_miembro_plus ? 'Membresía habilitada' : 'Bloqueada · En progreso'}
                        </span>
                        <h3 style={{ margin: '0 0 6px', fontSize: 18, fontWeight: 900, color: '#22182C' }}>
                          {cliente.es_miembro_plus
                            ? '¡Tu tarjeta Candy Plus ya está activa!'
                            : 'Requisitos para desbloquear tu membresía'}
                        </h3>
                        <p style={{ margin: 0, fontSize: 13, color: '#665B73', lineHeight: 1.5 }}>
                          {cliente.es_miembro_plus
                            ? 'Tus beneficios se aplican automáticamente al finalizar cada compra.'
                            : `Al llegar a ${configPlus.plus_min_pedidos} pedidos y ${dineroMX(configPlus.plus_min_monto)} acumulados, tu tarjeta se habilitará y te avisaremos en tu buzón de Mensajes.`}
                        </p>
                      </div>

                      <div style={{ display: 'grid', gap: 14 }}>
                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, fontWeight: 700, color: '#22182C' }}>
                            <span>Pedidos acumulados</span>
                            <span style={{ color: '#3C1053' }}>
                              {resumenCompras.totalPedidos} / {configPlus.plus_min_pedidos}
                            </span>
                          </div>
                          <div className="wmc-prog-track">
                            <div className="wmc-prog-fill" style={{ width: `${cliente.es_miembro_plus ? 100 : resumenCompras.pctPedidos}%` }} />
                          </div>
                        </div>

                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, fontWeight: 700, color: '#22182C' }}>
                            <span>Monto acumulado</span>
                            <span style={{ color: '#3C1053' }}>
                              {dineroMX(resumenCompras.montoAcumulado)} / {dineroMX(configPlus.plus_min_monto)}
                            </span>
                          </div>
                          <div className="wmc-prog-track">
                            <div className="wmc-prog-fill" style={{ width: `${cliente.es_miembro_plus ? 100 : resumenCompras.pctMonto}%` }} />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="wmc-config-grid">
                    <div className="wmc-card" style={{ marginBottom: 0 }}>
                      <div className="wmc-row-card__ico" style={{ marginBottom: 12 }}><Icono name="truck" size={20} /></div>
                      <b style={{ display: 'block', fontSize: 15, marginBottom: 4 }}>Envío gratis en Puebla</b>
                      <p style={{ margin: 0, fontSize: 13, color: '#665B73', lineHeight: 1.5 }}>
                        {configPlus.plus_envio_gratis
                          ? `Al desbloquear Candy Plus tu envío a domicilio en Puebla va sin costo en pedidos desde ${dineroMX(configPlus.plus_envio_gratis_minimo)}.`
                          : 'Recoge sin costo en cualquiera de nuestras 8 sucursales de entrega.'}
                      </p>
                    </div>

                    <div className="wmc-card" style={{ marginBottom: 0 }}>
                      <div className="wmc-row-card__ico wmc-row-card__ico--rosa" style={{ marginBottom: 12 }}><Icono name="tag" size={20} /></div>
                      <b style={{ display: 'block', fontSize: 15, marginBottom: 4 }}>Descuento y temporadas exclusivas</b>
                      <p style={{ margin: 0, fontSize: 13, color: '#665B73', lineHeight: 1.5 }}>
                        {Number(configPlus.plus_descuento_pct) > 0
                          ? `Recibes ${configPlus.plus_descuento_pct}% de descuento extra sobre el total de tus productos en cada pedido.`
                          : 'Además del 5% automático desde 5 piezas por producto, tendrás acceso prioritario a temporadas especiales.'}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {seccionActiva === 'saldo' && (
                <div>
                  <h2 className="wmc-h2">Saldo a Favor</h2>
                  <p className="wmc-sub">
                    Se abona por faltantes en surtido o garantías de producto dañado reportadas dentro de las 24 horas y puedes aplicarlo directo al finalizar tu compra.
                  </p>

                  <div className="wmc-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, background: 'linear-gradient(135deg, #FAF7FC 0%, #FFFFFF 100%)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                      <span className="wmc-row-card__ico wmc-row-card__ico--verde" style={{ width: 52, height: 52 }}>
                        <Icono name="wallet" size={24} />
                      </span>
                      <div>
                        <small style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#665B73' }}>SALDO DISPONIBLE PARA COMPRAR</small>
                        <b style={{ fontSize: 30, fontWeight: 900, color: '#007A3B' }}>{dineroMX(cliente.saldo_a_favor)}</b>
                      </div>
                    </div>
                    <button type="button" onClick={() => onIrATienda && onIrATienda('#catalogo')} className="wmc-btn wmc-btn--rosa">
                      Usar en la tienda
                    </button>
                  </div>

                  <div className="wmc-card">
                    <h3 className="wmc-section-lbl">Historial de movimientos</h3>
                    {movimientosSaldo.length === 0 ? (
                      <p style={{ margin: 0, fontSize: 13, color: '#6B6178', background: '#FAF7FC', padding: 20, borderRadius: 12, textAlign: 'center' }}>
                        Aún no tienes abonos ni cargos registrados en tu Saldo a Favor.
                      </p>
                    ) : (
                      <div style={{ display: 'grid', gap: 10 }}>
                        {movimientosSaldo.map(m => {
                          const esAbono = m.tipo === 'abono';
                          return (
                            <div
                              key={m.id_movimiento}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 12,
                                padding: '13px 15px',
                                borderRadius: 12,
                                border: '1px solid #ECE3F4',
                                background: '#FCF9FE'
                              }}
                            >
                              <div>
                                <b style={{ display: 'block', fontSize: 13.5 }}>{ETIQUETA_MOTIVO_SALDO[m.motivo] || m.motivo}</b>
                                <small style={{ display: 'block', fontSize: 12, color: '#665B73' }}>
                                  {m.descripcion || (m.folio_pedido ? `Pedido ${m.folio_pedido}` : 'Movimiento registrado')}
                                </small>
                                <small style={{ fontSize: 11, color: '#8A7E96' }}>{formatoFecha(m.created_at)}</small>
                              </div>
                              <div style={{ textAlign: 'right' }}>
                                <b style={{ fontSize: 15.5, color: esAbono ? '#007A3B' : '#C8320A' }}>
                                  {esAbono ? '+' : '−'}{dineroMX(m.monto)}
                                </b>
                                <small style={{ display: 'block', fontSize: 11, color: '#776C84' }}>
                                  Saldo: {dineroMX(m.saldo_nuevo)}
                                </small>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {seccionActiva === 'mensajes' && (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 6 }}>
                    <h2 className="wmc-h2" style={{ margin: 0 }}>Mensajes y avisos</h2>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      {nuevosMensajes > 0 ? (
                        <>
                          <span className="wmc-badge" style={{ background: '#FDF2F8', color: '#EC008C' }}>
                            {nuevosMensajes === 1 ? '1 sin leer' : `${nuevosMensajes} sin leer`}
                          </span>
                          <button
                            type="button"
                            className="wmc-msg-leer-todo"
                            onClick={marcarTodosMensajesLeidos}
                          >
                            Marcar todos como leídos
                          </button>
                        </>
                      ) : (
                        <span className="wmc-badge" style={{ background: '#E8F7EF', color: '#007A3B' }}>
                          Todos leídos
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="wmc-sub">Avisos de disponibilidad de tus favoritos, actualizaciones de cuenta, Candy Plus, facturas y bonificaciones de Saldo a Favor.</p>

                  <div style={{ display: 'grid', gap: 12 }}>
                    {mensajesCuenta.map(msg => {
                      const esNoLeido = Boolean(msg.esPersistido && !msg.leidoDB);
                      return (
                        <article
                          key={msg.id}
                          className={`wmc-card wmc-msg-card${esNoLeido ? ' wmc-msg-card--nuevo' : ''}`}
                          onClick={() => {
                            if (esNoLeido && msg.idMensajeDB) {
                              marcarMensajeIndividualLeido(msg.idMensajeDB);
                            }
                          }}
                        >
                          <div style={{ maxWidth: 560 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
                              {esNoLeido && <span className="wmc-msg-dot" aria-hidden="true" />}
                              <b style={{ fontSize: 14.5, color: '#22182C' }}>{msg.titulo}</b>
                              {esNoLeido && <span className="wmc-msg-pill-nuevo">Nuevo</span>}
                            </div>
                            <p style={{ margin: '0 0 4px', fontSize: 13, color: '#5A5068', lineHeight: 1.48 }}>{msg.cuerpo}</p>
                            <small style={{ fontSize: 11.5, color: '#8A7E96' }}>{formatoFecha(msg.fecha)}</small>
                          </div>
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              if (esNoLeido && msg.idMensajeDB) {
                                marcarMensajeIndividualLeido(msg.idMensajeDB);
                              }
                              if (msg.urlAccion && onIrATienda) {
                                onIrATienda(msg.urlAccion.replace(/^\//, ''));
                              } else {
                                navegarSeccion(msg.accionSeccion);
                              }
                            }}
                            className={`wmc-btn ${esNoLeido ? 'wmc-btn--rosa' : 'wmc-btn--claro'}`}
                          >
                            {msg.accionTexto}
                          </button>
                        </article>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* ────────── TUS PRODUCTOS: VOLVER A PEDIR (ESTILO WALMART CON CHIPS Y CORAZÓN ♡) ────────── */}
              {seccionActiva === 'reordenar' && (
                <div>
                  <h2 className="wmc-h2">Tus productos</h2>
                  {renderTabsTusProductos()}

                  <p className="wmc-sub">
                    Tus dulces de compras anteriores. Guárdalos en tus favoritos con el corazón o agrégalos directo al carrito.
                  </p>

                  {productosAnteriores.length === 0 ? (
                    <div className="wmc-card" style={{ textAlign: 'center', padding: '42px 20px' }}>
                      <div style={{ width: 54, height: 54, borderRadius: 16, background: '#F6F0FB', color: '#3C1053', display: 'grid', placeItems: 'center', margin: '0 auto 12px' }}>
                        <Icono name="repeat" size={24} />
                      </div>
                      <b style={{ display: 'block', fontSize: 15.5, marginBottom: 6 }}>Aún no hay productos frecuentes</b>
                      <p style={{ fontSize: 13, color: '#665B73', margin: '0 0 18px' }}>
                        En cuanto realices tu primer pedido, aquí aparecerán tus dulces para volver a pedirlos en segundos.
                      </p>
                      <button type="button" onClick={() => onIrATienda && onIrATienda('#catalogo')} className="wmc-btn wmc-btn--rosa">
                        Ver los más vendidos
                      </button>
                    </div>
                  ) : (
                    <>
                      {categoriasReordenar.length > 1 && (
                        <div className="wmc-cat-chips" role="group" aria-label="Filtrar por categoría">
                          <button
                            type="button"
                            className={`wmc-cat-chip ${filtroCatReordenar === 'Todos' ? 'activo' : ''}`}
                            onClick={() => setFiltroCatReordenar('Todos')}
                          >
                            Todos ({productosAnteriores.length})
                          </button>
                          {categoriasReordenar.map(cat => (
                            <button
                              key={cat.nombre}
                              type="button"
                              className={`wmc-cat-chip ${filtroCatReordenar === cat.nombre ? 'activo' : ''}`}
                              onClick={() => setFiltroCatReordenar(cat.nombre)}
                            >
                              {cat.imagen && (
                                <img
                                  src={resolverImg(cat.imagen)}
                                  alt=""
                                  onError={e => { e.currentTarget.style.display = 'none'; }}
                                />
                              )}
                              <span>{cat.nombre} ({cat.count})</span>
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="wmc-prod-grid">
                        {productosAnterioresFiltrados.map(prod => {
                          const claveBurst = `reord_${prod.codigo || prod.nombre}`;
                          const esFav = esFavoritoRapido(prod.codigo, prod.nombre);
                          const animando = corazonBurstId === claveBurst;
                          return (
                            <article key={prod.codigo || prod.nombre} className="wmc-prod-card">
                              <button
                                type="button"
                                className={`wmc-heart-btn ${esFav ? 'activo' : ''} ${animando ? 'like-burst' : ''}`}
                                aria-label={esFav ? 'Quitar de favoritos' : 'Guardar en Mis favoritos'}
                                aria-pressed={esFav}
                                onClick={() => manejarToggleFavorito(prod, claveBurst)}
                              >
                                <Icono name={esFav ? 'heart-filled' : 'heart'} size={17} />
                              </button>

                              <div>
                                <div className="wmc-prod-imgbox">
                                  <img
                                    src={resolverImg(prod.imagen)}
                                    alt={prod.nombre}
                                    onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                                  />
                                </div>

                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 10, marginBottom: 6 }}>
                                  <span style={{ fontSize: 17, fontWeight: 900, color: '#22182C' }}>
                                    {dineroMX(prod.precio)}
                                  </span>
                                  {(() => {
                                    const estProd = obtenerEstadoStock(prod.disponible ? prod.stock : 0);
                                    if (estProd.esBajo) {
                                      return (
                                        <span className="wmc-badge wmc-badge--stock-bajo">
                                          <i className="stock-bajo-dot" aria-hidden="true" />
                                          {estProd.etiquetaCorta}
                                        </span>
                                      );
                                    }
                                    return (
                                      <span
                                        className="wmc-badge"
                                        style={{
                                          background: prod.disponible ? '#E8F7EF' : '#FDECE8',
                                          color: prod.disponible ? '#007A3B' : '#C8320A',
                                          fontSize: 10.5
                                        }}
                                      >
                                        {prod.disponible ? 'Disponible' : 'Agotado'}
                                      </span>
                                    );
                                  })()}
                                </div>

                                <h3 style={{ margin: '0 0 4px', fontSize: 13.5, fontWeight: 800, color: '#22182C', lineHeight: 1.35 }}>
                                  {prod.nombre}
                                </h3>
                                <small style={{ display: 'block', fontSize: 11.5, color: '#665B73' }}>
                                  {prod.presentacion} · Comprado ({prod.veces} pzas)
                                </small>

                                {!prod.disponible && prod.recomendaciones.length > 0 && (
                                  <div className="wmc-reco-box" style={{ padding: 9 }}>
                                    <small style={{ display: 'block', fontSize: 11, fontWeight: 800, color: '#3C1053', marginBottom: 4 }}>
                                      Similares con stock:
                                    </small>
                                    {prod.recomendaciones.slice(0, 2).map(rec => (
                                      <div key={rec.id_producto} className="wmc-reco-item" style={{ padding: '5px 0' }}>
                                        <span style={{ fontSize: 11.5, color: '#22182C', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                          {rec.nombre_dulce}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => onAgregarCarrito && onAgregarCarrito(rec.codigo_barras, rec.nombre_dulce, 1)}
                                          className="wmc-btn wmc-btn--claro"
                                          style={{ padding: '3px 8px', fontSize: 10.5, flexShrink: 0 }}
                                        >
                                          + Agregar
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>

                              <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                                {prod.disponible ? (
                                  <button
                                    type="button"
                                    onClick={() => onAgregarCarrito && onAgregarCarrito(prod.codigo, prod.nombre, 1)}
                                    className="wmc-btn wmc-btn--rosa"
                                    style={{ flex: 1, padding: '8px 12px', fontSize: 12.5 }}
                                  >
                                    + Agregar
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled
                                    className="wmc-btn wmc-btn--claro"
                                    style={{ flex: 1, padding: '8px 12px', fontSize: 12 }}
                                  >
                                    Agotado
                                  </button>
                                )}

                                <button
                                  type="button"
                                  title="Agregar a una lista"
                                  onClick={() => setModalAsignarProducto(prod)}
                                  className="wmc-btn wmc-btn--claro"
                                  style={{ padding: '8px 11px', fontSize: 12 }}
                                >
                                  <Icono name="list" size={14} />
                                </button>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* ────────── TUS PRODUCTOS: LISTAS Y FAVORITOS (ESTILO WALMART) ────────── */}
              {seccionActiva === 'favoritos' && (
                <div>
                  <h2 className="wmc-h2">Tus productos</h2>
                  {renderTabsTusProductos()}

                  {!listaSeleccionada ? (
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
                        <button
                          type="button"
                          onClick={() => {
                            setNombreNuevaLista('');
                            setModalCrearLista(true);
                          }}
                          className="wmc-btn wmc-btn--rosa"
                        >
                          <Icono name="plus" size={16} />
                          <span>Crear lista</span>
                        </button>

                        <span style={{ fontSize: 12.5, color: '#665B73' }}>
                          Organiza tus favoritos para fiestas, eventos o surtidos recurrentes.
                        </span>
                      </div>

                      <div className="wmc-lists-grid">
                        {listasCliente.map(lista => {
                          const totalItems = lista.items?.length || 0;
                          const previews = (lista.items || []).slice(0, 4);
                          return (
                            <article
                              key={lista.id}
                              role="button"
                              tabIndex={0}
                              className="wmc-list-card"
                              onClick={() => setListaActivaId(lista.id)}
                              onKeyDown={e => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setListaActivaId(lista.id);
                                }
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                                  <span style={{ color: lista.esFavoritos ? '#EC008C' : '#3C1053', display: 'inline-flex' }}>
                                    <Icono name={lista.esFavoritos ? 'heart-filled' : 'list'} size={17} />
                                  </span>
                                  <b style={{ fontSize: 15.5, color: '#22182C', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {lista.nombre}
                                  </b>
                                </div>
                                <span style={{ display: 'block', fontSize: 12.5, color: '#665B73' }}>
                                  {lista.esFavoritos ? 'Favoritos' : 'Lista personalizada'} · {totalItems} {totalItems === 1 ? 'artículo' : 'artículos'}
                                </span>
                              </div>

                              <div className={`wmc-list-thumbs ${previews.length <= 1 ? 'wmc-list-thumbs--single' : ''}`}>
                                {previews.length === 0 ? (
                                  <span style={{ color: '#B7A8C9' }}>
                                    <Icono name={lista.esFavoritos ? 'heart' : 'bag'} size={24} />
                                  </span>
                                ) : (
                                  previews.map((it, idx) => (
                                    <img
                                      key={it.codigo_barras || idx}
                                      src={resolverImg(it.imagen_url)}
                                      alt=""
                                      onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                                    />
                                  ))
                                )}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => setListaActivaId(null)}
                            className="wmc-btn wmc-btn--claro"
                            style={{ padding: '7px 14px', fontSize: 12.5 }}
                          >
                            <Icono name="arrow-left" size={14} />
                            <span>Todas las listas</span>
                          </button>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                            <span style={{ color: listaSeleccionada.esFavoritos ? '#EC008C' : '#3C1053', display: 'inline-flex' }}>
                              <Icono name={listaSeleccionada.esFavoritos ? 'heart-filled' : 'list'} size={18} />
                            </span>
                            <h3 style={{ margin: 0, fontSize: 19, fontWeight: 900, color: '#22182C' }}>
                              {listaSeleccionada.nombre}
                            </h3>
                            <span className="wmc-badge" style={{ background: '#F4EFFA', color: '#3C1053' }}>
                              {listaSeleccionada.items.length} {listaSeleccionada.items.length === 1 ? 'artículo' : 'artículos'}
                            </span>
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {catalogoStock.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setBusquedaCatalogoLista('');
                                setModalAgregarDesdeCatalogo(true);
                              }}
                              className="wmc-btn wmc-btn--claro"
                            >
                              <Icono name="plus" size={15} />
                              <span>Agregar dulce</span>
                            </button>
                          )}

                          {listaSeleccionada.items.length > 0 && (
                            <button
                              type="button"
                              onClick={() => manejarAgregarListaAlCarrito(listaSeleccionada)}
                              className="wmc-btn wmc-btn--rosa"
                            >
                              <Icono name="bag" size={15} />
                              <span>Agregar lista al carrito</span>
                            </button>
                          )}

                          {!listaSeleccionada.esFavoritos && (
                            <button
                              type="button"
                              onClick={() => manejarEliminarLista(listaSeleccionada)}
                              className="wmc-btn wmc-btn--claro"
                              style={{ color: '#C8320A', borderColor: '#F7C5B8', padding: '10px 13px' }}
                              title="Eliminar lista"
                            >
                              <Icono name="trash" size={15} />
                            </button>
                          )}
                        </div>
                      </div>

                      {listaSeleccionada.items.length === 0 ? (
                        <div className="wmc-card" style={{ textAlign: 'center', padding: '42px 20px' }}>
                          <div style={{ width: 54, height: 54, borderRadius: 16, background: '#FCE7F3', color: '#EC008C', display: 'grid', placeItems: 'center', margin: '0 auto 12px' }}>
                            <Icono name="heart" size={24} />
                          </div>
                          <b style={{ display: 'block', fontSize: 15.5, marginBottom: 6 }}>
                            Esta lista todavía no tiene productos
                          </b>
                          <p style={{ fontSize: 13, color: '#665B73', margin: '0 0 18px' }}>
                            Agrega tus dulces favoritos desde aquí o tocando el corazón en el catálogo.
                          </p>
                          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                            {catalogoStock.length > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setBusquedaCatalogoLista('');
                                  setModalAgregarDesdeCatalogo(true);
                                }}
                                className="wmc-btn wmc-btn--rosa"
                              >
                                <Icono name="plus" size={15} />
                                <span>Buscar dulces para agregar</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onIrATienda && onIrATienda('#catalogo')}
                              className="wmc-btn wmc-btn--claro"
                            >
                              Explorar catálogo
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="wmc-prod-grid">
                          {listaSeleccionada.items.map(it => {
                            const enCat = buscarProductoEnCatalogo(it.codigo_barras, it.nombre_dulce);
                            const disponible = catalogoStock.length === 0 ? true : Boolean(enCat?.disponible);
                            const estItemLista = obtenerEstadoStock(
                              catalogoStock.length === 0 ? undefined : (disponible ? enCat?.stock_web : 0)
                            );
                            const precioActual = enCat ? Number(enCat.precio_unitario || 0) : Number(it.precio_unitario || 0);
                            const imgActual = enCat?.imagen_url || it.imagen_url;
                            const clave = it.codigo_barras || it.nombre_dulce;

                            return (
                              <article key={clave} className="wmc-prod-card">
                                <button
                                  type="button"
                                  className="wmc-heart-btn"
                                  title="Quitar de esta lista"
                                  aria-label="Quitar de esta lista"
                                  onClick={() => manejarQuitarItemDeLista(listaSeleccionada.id, it, listaSeleccionada.nombre)}
                                >
                                  <Icono name="trash" size={15} />
                                </button>

                                <div>
                                  <div className="wmc-prod-imgbox">
                                    <img
                                      src={resolverImg(imgActual)}
                                      alt={it.nombre_dulce}
                                      onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                                    />
                                  </div>

                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 10, marginBottom: 6 }}>
                                    <span style={{ fontSize: 17, fontWeight: 900, color: '#22182C' }}>
                                      {dineroMX(precioActual)}
                                    </span>
                                    {estItemLista.esBajo ? (
                                      <span className="wmc-badge wmc-badge--stock-bajo">
                                        <i className="stock-bajo-dot" aria-hidden="true" />
                                        {estItemLista.etiquetaCorta}
                                      </span>
                                    ) : (
                                      <span
                                        className="wmc-badge"
                                        style={{
                                          background: disponible ? '#E8F7EF' : '#FDECE8',
                                          color: disponible ? '#007A3B' : '#C8320A',
                                          fontSize: 10.5
                                        }}
                                      >
                                        {disponible ? 'Disponible' : 'Agotado'}
                                      </span>
                                    )}
                                  </div>

                                  <h4 style={{ margin: '0 0 4px', fontSize: 13.5, fontWeight: 800, color: '#22182C', lineHeight: 1.35 }}>
                                    {it.nombre_dulce}
                                  </h4>
                                  <small style={{ display: 'block', fontSize: 11.5, color: '#665B73' }}>
                                    {it.presentacion || 'Pieza'}
                                  </small>
                                </div>

                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4 }}>
                                  {disponible ? (
                                    <>
                                      <div className="wmc-qty-ctrl" aria-label="Cantidad sugerida">
                                        <button
                                          type="button"
                                          onClick={() => manejarCambiarCantidadEnLista(listaSeleccionada.id, it, -1)}
                                        >
                                          −
                                        </button>
                                        <span>{it.cantidad || 1}</span>
                                        <button
                                          type="button"
                                          onClick={() => manejarCambiarCantidadEnLista(listaSeleccionada.id, it, 1)}
                                        >
                                          +
                                        </button>
                                      </div>

                                      <button
                                        type="button"
                                        onClick={() =>
                                          onAgregarCarrito &&
                                          onAgregarCarrito(
                                            enCat?.codigo_barras || it.codigo_barras,
                                            it.nombre_dulce,
                                            Number(it.cantidad || 1)
                                          )
                                        }
                                        className="wmc-btn wmc-btn--rosa"
                                        style={{ flex: 1, padding: '8px 12px', fontSize: 12 }}
                                      >
                                        + Agregar
                                      </button>
                                    </>
                                  ) : (
                                    <div style={{ width: '100%', display: 'grid', gap: 6 }}>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          abrirReordenModal({
                                            folio: listaSeleccionada.nombre,
                                            origen: 'lista',
                                            agregados: [],
                                            agotados: [
                                              {
                                                codigo_barras: enCat?.codigo_barras || it.codigo_barras || '',
                                                nombre: it.nombre_dulce,
                                                presentacion: it.presentacion || 'Pieza',
                                                precio_unitario: Number(precioActual || 0),
                                                prodCatalogo: enCat
                                              }
                                            ],
                                            codigosContexto: (listaSeleccionada.items || []).flatMap(x => [
                                              x.codigo_barras,
                                              normalizarTextoSimilares(x.nombre_dulce || '')
                                            ])
                                          })
                                        }
                                        className="wmc-btn wmc-btn--claro"
                                        style={{ width: '100%', padding: '9px 12px', fontSize: 12, color: '#EC008C', borderColor: '#F3B3D8' }}
                                      >
                                        Ver similares
                                      </button>
                                      {Boolean(cliente?.id_cliente) && (
                                        <span
                                          style={{
                                            display: 'block',
                                            textAlign: 'center',
                                            fontSize: 11,
                                            lineHeight: 1.35,
                                            color: '#7A6F88'
                                          }}
                                        >
                                          Te avisaremos en Mensajes cuando vuelva
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {seccionActiva === 'listas' && (
                <div>
                  <h2 className="wmc-h2">Tus productos</h2>
                  {renderTabsTusProductos()}
                  <p className="wmc-sub">Retoma tus surtidos interactivos de piñata y aguinaldos sin empezar desde cero.</p>

                  <div className="wmc-config-grid">
                    <div className="wmc-card" style={{ marginBottom: 0 }}>
                      <div className="wmc-row-card__ico wmc-row-card__ico--rosa" style={{ marginBottom: 12 }}><Icono name="gift" size={20} /></div>
                      <h3 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 800 }}>Mi Piñata</h3>
                      <p style={{ margin: '0 0 16px', fontSize: 13, color: '#665B73' }}>
                        {resumenListas.pinataPiezas > 0
                          ? `Tienes ${resumenListas.pinataPiezas} dulce(s) guardados dentro de tu piñata.`
                          : 'Todavía no has echado dulces a tu piñata en este dispositivo.'}
                      </p>
                      <button type="button" onClick={() => onIrATienda && onIrATienda('#pinata')} className="wmc-btn wmc-btn--uva">
                        {resumenListas.pinataPiezas > 0 ? 'Continuar llenando mi piñata' : 'Armar mi piñata'}
                      </button>
                    </div>

                    <div className="wmc-card" style={{ marginBottom: 0 }}>
                      <div className="wmc-row-card__ico wmc-row-card__ico--oro" style={{ marginBottom: 12 }}><Icono name="bag" size={20} /></div>
                      <h3 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 800 }}>Mis Aguinaldos</h3>
                      <p style={{ margin: '0 0 16px', fontSize: 13, color: '#665B73' }}>
                        {resumenListas.bolsaPiezas > 0
                          ? `${resumenListas.bolsaPiezas} dulce(s) por bolsita calculados para ${resumenListas.nBolsas} aguinaldos.`
                          : 'Calcula cuántos paquetes necesitas para tus bolsitas de fiesta.'}
                      </p>
                      <button type="button" onClick={() => onIrATienda && onIrATienda('#pinata')} className="wmc-btn wmc-btn--claro">
                        Ir al calculador de aguinaldos
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {seccionActiva === 'config_inicio' && (
                <div>
                  <h2 className="wmc-h2">Configuración</h2>
                  <p className="wmc-section-lbl" style={{ marginTop: 14 }}>Información personal y fiscal</p>

                  <div className="wmc-config-grid">
                    <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('contacto')}>
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico"><Icono name="user" size={20} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15, color: '#22182C', marginBottom: 3 }}>Información de contacto y contraseña</b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>{telEnmascarado(cliente.telefono)} · {cliente.correo}</span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>

                    <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('direcciones')}>
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico wmc-row-card__ico--rosa"><Icono name="pin" size={20} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15, color: '#22182C', marginBottom: 3 }}>Direcciones y sucursal</b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>
                            {cliente.direccion_calle
                              ? `${cliente.direccion_calle}, ${cliente.direccion_colonia || 'Puebla'}`
                              : `Sucursal: ${cliente.sucursal_preferida || 'Por definir'}`}
                          </span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>

                    <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('facturacion')}>
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico"><Icono name="file" size={20} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15, color: '#22182C', marginBottom: 3 }}>Facturación y autofactura</b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>
                            {cliente.rfc ? `RFC: ${cliente.rfc} · ${facturas.length} factura(s)` : 'Agrega tus datos fiscales para autofacturar'}
                          </span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>

                    <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('pagos')}>
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico wmc-row-card__ico--verde"><Icono name="card" size={20} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15, color: '#22182C', marginBottom: 3 }}>Pago y Saldo a Favor</b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>
                            Saldo disponible: {dineroMX(cliente.saldo_a_favor)} · Tarjeta, SPEI y efectivo
                          </span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>

                    <button type="button" className="wmc-row-card" onClick={() => navegarSeccion('comunicaciones')}>
                      <div className="wmc-row-card__left">
                        <span className="wmc-row-card__ico wmc-row-card__ico--oro"><Icono name="bell" size={20} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15, color: '#22182C', marginBottom: 3 }}>Comunicaciones</b>
                          <span style={{ fontSize: 12.5, color: '#665B73' }}>
                            Promociones WhatsApp: {cliente.acepta_promos_wa ? 'Activadas' : 'Desactivadas'}
                          </span>
                        </div>
                      </div>
                      <span style={{ color: '#6B6178' }}><Icono name="chevron-right" size={18} /></span>
                    </button>
                  </div>
                </div>
              )}

              {/* ────────── FACTURACIÓN Y AUTOFACTURACIÓN (CFDI 4.0) ────────── */}
              {seccionActiva === 'facturacion' && (
                <div>
                  <h2 className="wmc-h2">Facturación y autofactura</h2>
                  <p className="wmc-sub">
                    Guarda tus datos fiscales CFDI 4.0 una sola vez y genera la factura de cualquiera de tus compras en línea al instante.
                  </p>

                  <section className="wmc-card">
                    <h3 className="wmc-section-lbl">1. Mis datos fiscales (CFDI 4.0)</h3>
                    <form onSubmit={guardarDatosFiscales} style={{ display: 'grid', gap: 14 }}>
                      <div className="wmc-grid2">
                        <div className="wmc-field">
                          <label htmlFor="f-rfc">RFC *</label>
                          <input
                            id="f-rfc"
                            required
                            maxLength={13}
                            className="wmc-input"
                            style={{ textTransform: 'uppercase', fontFamily: 'monospace', fontWeight: 700 }}
                            placeholder="Ej. XAXX010101000"
                            value={formFiscal.rfc}
                            onChange={e => setFormFiscal({ ...formFiscal, rfc: e.target.value.toUpperCase() })}
                          />
                        </div>

                        <div className="wmc-field">
                          <label htmlFor="f-cp">Código Postal fiscal (5 dígitos) *</label>
                          <input
                            id="f-cp"
                            required
                            maxLength={5}
                            className="wmc-input"
                            placeholder="72000"
                            value={formFiscal.cp_fiscal}
                            onChange={e => setFormFiscal({ ...formFiscal, cp_fiscal: soloDigitos(e.target.value).slice(0, 5) })}
                          />
                        </div>
                      </div>

                      <div className="wmc-field">
                        <label htmlFor="f-razon">Nombre o Razón Social (como aparece en tu Constancia SAT) *</label>
                        <input
                          id="f-razon"
                          required
                          className="wmc-input"
                          style={{ textTransform: 'uppercase' }}
                          placeholder="SIN REGIMEN SOCIETARIO (EJ. DULCERIAS CANDY)"
                          value={formFiscal.razon_social}
                          onChange={e => setFormFiscal({ ...formFiscal, razon_social: e.target.value.toUpperCase() })}
                        />
                      </div>

                      <div className="wmc-grid2">
                        <div className="wmc-field">
                          <label htmlFor="f-regimen">Régimen Fiscal *</label>
                          <select
                            id="f-regimen"
                            className="wmc-select"
                            value={formFiscal.regimen_fiscal}
                            onChange={e => setFormFiscal({ ...formFiscal, regimen_fiscal: e.target.value })}
                          >
                            {REGIMENES_SAT.map(r => (
                              <option key={r.value} value={r.value}>{r.label}</option>
                            ))}
                          </select>
                        </div>

                        <div className="wmc-field">
                          <label htmlFor="f-uso">Uso de CFDI *</label>
                          <select
                            id="f-uso"
                            className="wmc-select"
                            value={formFiscal.uso_cfdi}
                            onChange={e => setFormFiscal({ ...formFiscal, uso_cfdi: e.target.value })}
                          >
                            {USOS_CFDI_SAT.map(u => (
                              <option key={u.value} value={u.value}>{u.label}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="wmc-field">
                        <label htmlFor="f-correo">Correo para envío de factura (XML y PDF)</label>
                        <input
                          id="f-correo"
                          type="email"
                          className="wmc-input"
                          placeholder="facturacion@ejemplo.com"
                          value={formFiscal.correo_facturacion}
                          onChange={e => setFormFiscal({ ...formFiscal, correo_facturacion: e.target.value })}
                        />
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button type="submit" disabled={guardandoFiscal} className="wmc-btn wmc-btn--uva">
                          {guardandoFiscal ? 'Guardando...' : 'Guardar datos fiscales'}
                        </button>
                      </div>
                    </form>
                  </section>

                  <section className="wmc-card">
                    <h3 className="wmc-section-lbl">2. Autofacturar una compra</h3>
                    <p style={{ margin: '0 0 14px', fontSize: 13, color: '#665B73' }}>
                      Ingresa el folio de tu pedido web o selecciona una compra elegible de tu historial.
                    </p>

                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
                      <input
                        className="wmc-input"
                        style={{ flex: 1, minWidth: 220, fontFamily: 'monospace', textTransform: 'uppercase' }}
                        placeholder="Folio del pedido (Ej. CND-20261202-A1B2)"
                        value={folioAutofactura}
                        onChange={e => setFolioAutofactura(e.target.value.toUpperCase())}
                      />
                      <button
                        type="button"
                        disabled={!folioAutofactura.trim() || !datosFiscalesCompletos || facturandoId !== null}
                        onClick={() => emitirAutofactura({ folio_pedido: folioAutofactura.trim() })}
                        className="wmc-btn wmc-btn--rosa"
                      >
                        {facturandoId === folioAutofactura.trim() ? 'Generando...' : 'Generar autofactura'}
                      </button>
                    </div>

                    {!datosFiscalesCompletos && (
                      <p style={{ margin: '0 0 14px', fontSize: 12.5, color: '#92400E', background: '#FFFBEB', border: '1px solid #FDE68A', padding: '9px 12px', borderRadius: 10 }}>
                        Primero completa y guarda tu RFC, Razón Social, Régimen Fiscal y C.P. en el paso 1.
                      </p>
                    )}

                    {pedidosFacturables.length > 0 && (
                      <div style={{ display: 'grid', gap: 8 }}>
                        <small style={{ fontSize: 12, fontWeight: 700, color: '#3C1053' }}>
                          Pedidos recientes disponibles para autofacturar:
                        </small>
                        {pedidosFacturables.slice(0, 6).map(p => (
                          <div
                            key={p.id_pedido}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: 10,
                              padding: '11px 14px',
                              borderRadius: 12,
                              border: '1px solid #ECE3F4',
                              background: '#FCF9FE'
                            }}
                          >
                            <div>
                              <b style={{ fontFamily: 'monospace', fontSize: 13.5, color: '#3C1053' }}>{p.folio || `#${p.id_pedido}`}</b>
                              <small style={{ display: 'block', fontSize: 12, color: '#665B73' }}>
                                {formatoFecha(p.fecha_pedido || p.created_at)} · Total: <b>{dineroMX(Number(p.total || 0) + Number(p.saldo_aplicado || 0))}</b>
                              </small>
                            </div>
                            <button
                              type="button"
                              disabled={!datosFiscalesCompletos || facturandoId !== null}
                              onClick={() => emitirAutofactura({ id_pedido: p.id_pedido, folio_pedido: p.folio })}
                              className="wmc-btn wmc-btn--claro"
                              style={{ padding: '7px 14px', fontSize: 12 }}
                            >
                              {facturandoId === p.id_pedido ? 'Facturando...' : 'Facturar ahora'}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="wmc-card">
                    <h3 className="wmc-section-lbl">3. Mis facturas emitidas ({facturas.length})</h3>
                    {facturas.length === 0 ? (
                      <p style={{ margin: 0, fontSize: 13, color: '#6B6178', background: '#FAF7FC', padding: 18, borderRadius: 12, textAlign: 'center' }}>
                        Aún no has generado facturas desde tu cuenta.
                      </p>
                    ) : (
                      <div style={{ display: 'grid', gap: 10 }}>
                        {facturas.map(f => (
                          <div
                            key={f.id_factura}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: 12,
                              padding: '13px 15px',
                              borderRadius: 12,
                              border: '1px solid #ECE3F4',
                              background: '#FCF9FE'
                            }}
                          >
                            <div>
                              <b style={{ display: 'block', fontSize: 13.5, fontFamily: 'monospace', color: '#3C1053' }}>{f.folio_fiscal}</b>
                              <small style={{ display: 'block', fontSize: 12, color: '#665B73' }}>
                                Pedido {f.folio_pedido} · RFC: <b>{f.rfc}</b> · Total: <b>{dineroMX(f.total)}</b>
                              </small>
                              <small style={{ fontSize: 11, color: '#8A7E96' }}>{formatoFecha(f.fecha_emision)}</small>
                            </div>
                            <button
                              type="button"
                              onClick={() => setFacturaVista(f)}
                              className="wmc-btn wmc-btn--claro"
                              style={{ padding: '7px 14px', fontSize: 12 }}
                            >
                              Ver comprobante
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {seccionActiva === 'contacto' && (
                <div>
                  <h2 className="wmc-h2">Información de contacto y contraseña</h2>
                  <p className="wmc-sub">Administra tus datos personales y la seguridad de tu cuenta.</p>

                  <section className="wmc-card">
                    <h3 className="wmc-section-lbl">Datos de contacto</h3>
                    <form onSubmit={guardarPerfil} style={{ display: 'grid', gap: 14 }}>
                      <div className="wmc-grid2">
                        <div className="wmc-field">
                          <label htmlFor="pf-nombre">Nombre completo</label>
                          <input
                            id="pf-nombre"
                            required
                            className="wmc-input"
                            value={formPerfil.nombre_completo}
                            onChange={e => setFormPerfil({ ...formPerfil, nombre_completo: e.target.value })}
                          />
                        </div>

                        <div className="wmc-field">
                          <label htmlFor="pf-tel">Celular (10 dígitos)</label>
                          <input
                            id="pf-tel"
                            className="wmc-input"
                            maxLength={10}
                            value={formPerfil.telefono}
                            onChange={e => setFormPerfil({ ...formPerfil, telefono: soloDigitos(e.target.value).slice(0, 10) })}
                          />
                        </div>
                      </div>

                      <div className="wmc-field">
                        <label htmlFor="pf-correo">Correo electrónico</label>
                        <input id="pf-correo" disabled className="wmc-input" value={cliente.correo || ''} />
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button type="submit" disabled={guardandoPerfil} className="wmc-btn wmc-btn--rosa">
                          {guardandoPerfil ? 'Guardando...' : 'Guardar datos'}
                        </button>
                      </div>
                    </form>
                  </section>

                  <section className="wmc-card">
                    <h3 className="wmc-section-lbl">Cambiar contraseña</h3>
                    <form onSubmit={cambiarContrasenaPerfil} style={{ display: 'grid', gap: 14 }}>
                      <div className="wmc-grid2">
                        <div className="wmc-field">
                          <label htmlFor="cl-nueva">Nueva contraseña</label>
                          <div className="wmc-pass-wrap">
                            <input
                              id="cl-nueva"
                              type={verNuevaClave ? 'text' : 'password'}
                              required
                              minLength={8}
                              className="wmc-input"
                              placeholder="Mínimo 8 caracteres"
                              value={formClave.nueva}
                              onChange={e => setFormClave({ ...formClave, nueva: e.target.value })}
                            />
                            <button type="button" className="wmc-pass-toggle" onClick={() => setVerNuevaClave(v => !v)}>
                              {verNuevaClave ? 'Ocultar' : 'Ver'}
                            </button>
                          </div>
                        </div>

                        <div className="wmc-field">
                          <label htmlFor="cl-conf">Confirmar contraseña</label>
                          <div className="wmc-pass-wrap">
                            <input
                              id="cl-conf"
                              type={verConfClave ? 'text' : 'password'}
                              required
                              minLength={8}
                              className="wmc-input"
                              placeholder="Repite la contraseña"
                              value={formClave.confirmar}
                              onChange={e => setFormClave({ ...formClave, confirmar: e.target.value })}
                            />
                            <button type="button" className="wmc-pass-toggle" onClick={() => setVerConfClave(v => !v)}>
                              {verConfClave ? 'Ocultar' : 'Ver'}
                            </button>
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button type="submit" disabled={guardandoClave} className="wmc-btn wmc-btn--uva">
                          {guardandoClave ? 'Actualizando...' : 'Actualizar contraseña'}
                        </button>
                      </div>
                    </form>
                  </section>
                </div>
              )}

              {seccionActiva === 'direcciones' && (
                <div>
                  <h2 className="wmc-h2">Direcciones y sucursal</h2>
                  <p className="wmc-sub">
                    Guarda tu dirección de envío dentro de Puebla y tu sucursal preferida para recoger sin costo.
                  </p>

                  <section className="wmc-card">
                    <form onSubmit={guardarDireccion} style={{ display: 'grid', gap: 14 }}>
                      <div className="wmc-field">
                        <label htmlFor="dir-calle">Calle y número</label>
                        <input
                          id="dir-calle"
                          className="wmc-input"
                          placeholder="Ej. 5 de Mayo 1204, int. 3"
                          value={formDir.direccion_calle}
                          onChange={e => setFormDir({ ...formDir, direccion_calle: e.target.value })}
                        />
                      </div>

                      <div className="wmc-grid2">
                        <div className="wmc-field">
                          <label htmlFor="dir-col">Colonia</label>
                          <input
                            id="dir-col"
                            className="wmc-input"
                            placeholder="Nombre de tu colonia"
                            value={formDir.direccion_colonia}
                            onChange={e => setFormDir({ ...formDir, direccion_colonia: e.target.value })}
                          />
                        </div>
                        <div className="wmc-field">
                          <label htmlFor="dir-cp">Código postal (Puebla)</label>
                          <input
                            id="dir-cp"
                            className="wmc-input"
                            maxLength={5}
                            placeholder="72000"
                            value={formDir.direccion_cp}
                            onChange={e => setFormDir({ ...formDir, direccion_cp: soloDigitos(e.target.value).slice(0, 5) })}
                          />
                        </div>
                      </div>

                      <div className="wmc-field">
                        <label htmlFor="dir-ref">Referencias de entrega</label>
                        <input
                          id="dir-ref"
                          className="wmc-input"
                          placeholder="Portón verde, entre calles..."
                          value={formDir.direccion_referencias}
                          onChange={e => setFormDir({ ...formDir, direccion_referencias: e.target.value })}
                        />
                      </div>

                      <div className="wmc-field">
                        <label htmlFor="dir-suc">Sucursal preferida para recoger gratis</label>
                        <select
                          id="dir-suc"
                          className="wmc-select"
                          value={formDir.sucursal_preferida}
                          onChange={e => setFormDir({ ...formDir, sucursal_preferida: e.target.value })}
                        >
                          {SUCURSALES.map(g => (
                            <optgroup key={g.zona} label={g.zona}>
                              {g.lista.map(s => (
                                <option key={s} value={s}>{s}</option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                        <button type="submit" disabled={guardandoDir} className="wmc-btn wmc-btn--rosa">
                          {guardandoDir ? 'Guardando...' : 'Guardar dirección y sucursal'}
                        </button>
                      </div>
                    </form>
                  </section>
                </div>
              )}

              {seccionActiva === 'pagos' && (
                <div>
                  <h2 className="wmc-h2">Pago y Saldo a Favor</h2>
                  <p className="wmc-sub">Opciones disponibles al finalizar tu compra en Dulcerías Candy.</p>

                  <div className="wmc-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <span className="wmc-row-card__ico wmc-row-card__ico--verde"><Icono name="wallet" size={20} /></span>
                        <div>
                          <b style={{ display: 'block', fontSize: 15 }}>Monedero Saldo a Favor</b>
                          <span style={{ fontSize: 13, color: '#665B73' }}>Disponible: <b style={{ color: '#007A3B' }}>{dineroMX(cliente.saldo_a_favor)}</b></span>
                        </div>
                      </div>
                      <button type="button" onClick={() => navegarSeccion('saldo')} className="wmc-btn wmc-btn--claro">
                        Ver movimientos
                      </button>
                    </div>
                  </div>

                  <div className="wmc-config-grid">
                    <div className="wmc-card" style={{ marginBottom: 0 }}>
                      <b style={{ display: 'block', fontSize: 14.5, marginBottom: 4 }}>Tarjeta de crédito o débito</b>
                      <p style={{ margin: 0, fontSize: 13, color: '#665B73', lineHeight: 1.5 }}>
                        Aceptamos Visa, Mastercard y American Express con procesamiento cifrado. Por seguridad no guardamos el número completo de tu tarjeta.
                      </p>
                    </div>
                    <div className="wmc-card" style={{ marginBottom: 0 }}>
                      <b style={{ display: 'block', fontSize: 14.5, marginBottom: 4 }}>Transferencia SPEI o efectivo en sucursal</b>
                      <p style={{ margin: 0, fontSize: 13, color: '#665B73', lineHeight: 1.5 }}>
                        Apartamos tu pedido 24 horas para SPEI, o paga directamente en caja al recoger en cualquiera de nuestras 8 sucursales habilitadas.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {seccionActiva === 'comunicaciones' && (
                <div>
                  <h2 className="wmc-h2">Comunicaciones y privacidad</h2>
                  <p className="wmc-sub">Elige cómo prefieres enterarte de novedades, cambios de precios y temporadas.</p>

                  <section className="wmc-card">
                    <form onSubmit={guardarPerfil} style={{ display: 'grid', gap: 16 }}>
                      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 12, cursor: 'pointer', background: '#FAF7FC', padding: 16, borderRadius: 12, border: '1px solid #ECE3F4' }}>
                        <input
                          type="checkbox"
                          checked={formPerfil.acepta_promos_wa}
                          onChange={e => setFormPerfil({ ...formPerfil, acepta_promos_wa: e.target.checked })}
                          style={{ width: 18, height: 18, marginTop: 2, accentColor: '#EC008C' }}
                        />
                        <div>
                          <b style={{ display: 'block', fontSize: 14, color: '#22182C', marginBottom: 2 }}>
                            Promociones y temporadas por WhatsApp
                          </b>
                          <span style={{ fontSize: 12.5, color: '#665B73', lineHeight: 1.45 }}>
                            Recibe avisos cuando lancemos temporadas (Día del Niño, Halloween, Posadas, San Valentín) y descuentos especiales en tu celular.
                          </span>
                        </div>
                      </label>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12.5, color: '#665B73', padding: '0 4px' }}>
                        <Icono name="shield" size={16} />
                        <span>Tus correos de confirmación de pedido y seguridad siempre llegarán a <b>{cliente.correo}</b>.</span>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button type="submit" disabled={guardandoPerfil} className="wmc-btn wmc-btn--rosa">
                          {guardandoPerfil ? 'Guardando...' : 'Guardar preferencias'}
                        </button>
                      </div>
                    </form>
                  </section>
                </div>
              )}
            </div>
          </div>

          <div className="wmc-feedback">
            <p>Queremos mejorar para ti, cuéntanos sobre tu experiencia de compra en Dulcerías Candy.</p>
            <a
              href={waLink('¡Hola! Quiero compartir un comentario sobre mi experiencia en la tienda en línea.')}
              target="_blank"
              rel="noopener noreferrer"
              className="wmc-btn wmc-btn--outline"
            >
              Dar comentarios
            </a>
          </div>
        </div>
      )}

      {/* MODAL CREAR NUEVA LISTA */}
      {modalCrearLista && (
        <div className="wmc-qr-backdrop" onClick={() => !guardandoLista && setModalCrearLista(false)}>
          <form className="wmc-qr-modal" onSubmit={manejarCrearLista} onClick={e => e.stopPropagation()}>
            <span className="wmc-badge" style={{ background: '#FCE7F3', color: '#EC008C', marginBottom: 8 }}>
              Nueva lista
            </span>
            <h3 style={{ margin: '0 0 6px', fontSize: 18, fontWeight: 900, color: '#22182C' }}>
              Crear una lista de dulces
            </h3>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: '#665B73' }}>
              Ejemplos: Fiesta de cumpleaños, Posada, Surtido semanal o Mesa de dulces.
            </p>

            <div className="wmc-field" style={{ marginBottom: 18 }}>
              <label htmlFor="nueva-lista-nombre">Nombre de la lista *</label>
              <input
                id="nueva-lista-nombre"
                required
                minLength={2}
                maxLength={60}
                autoFocus
                className="wmc-input"
                placeholder="Ej. Piñata de Mateo"
                value={nombreNuevaLista}
                onChange={e => setNombreNuevaLista(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                disabled={guardandoLista}
                onClick={() => setModalCrearLista(false)}
                className="wmc-btn wmc-btn--claro"
                style={{ flex: 1 }}
              >
                Cancelar
              </button>
              <button type="submit" disabled={guardandoLista} className="wmc-btn wmc-btn--rosa" style={{ flex: 1 }}>
                {guardandoLista ? 'Creando...' : 'Crear lista'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL ASIGNAR UN PRODUCTO A LISTAS */}
      {modalAsignarProducto && (
        <div className="wmc-qr-backdrop" onClick={() => setModalAsignarProducto(null)}>
          <div className="wmc-qr-modal" onClick={e => e.stopPropagation()}>
            <span className="wmc-badge" style={{ background: '#F4EFFA', color: '#3C1053', marginBottom: 8 }}>
              Guardar en listas
            </span>
            <h3 style={{ margin: '0 0 4px', fontSize: 17, fontWeight: 900, color: '#22182C' }}>
              {modalAsignarProducto.nombre_dulce || modalAsignarProducto.nombre}
            </h3>
            <p style={{ margin: '0 0 14px', fontSize: 12.5, color: '#665B73' }}>
              Selecciona en qué listas quieres guardar este dulce:
            </p>

            <div style={{ display: 'grid', gap: 8, marginBottom: 16 }}>
              {listasCliente.map(lista => {
                const clave = modalAsignarProducto.codigo_barras || modalAsignarProducto.codigo || modalAsignarProducto.nombre;
                const incluido = productoEstaEnLista(lista, clave);
                return (
                  <button
                    key={lista.id}
                    type="button"
                    onClick={() => manejarToggleEnListaEspecifica(lista.id, modalAsignarProducto, lista.nombre)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '11px 14px',
                      borderRadius: 12,
                      border: `1.5px solid ${incluido ? '#EC008C' : '#E7DDF0'}`,
                      background: incluido ? '#FFF2F9' : '#FFFFFF',
                      cursor: 'pointer',
                      textAlign: 'left'
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13.5, fontWeight: 700, color: '#22182C' }}>
                      <span style={{ color: lista.esFavoritos ? '#EC008C' : '#3C1053', display: 'inline-flex' }}>
                        <Icono name={lista.esFavoritos ? 'heart-filled' : 'list'} size={16} />
                      </span>
                      <span>{lista.nombre}</span>
                    </span>
                    <span style={{ fontSize: 12, fontWeight: 800, color: incluido ? '#EC008C' : '#6B6178' }}>
                      {incluido ? 'Guardado' : '+ Agregar'}
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setModalAsignarProducto(null)}
              className="wmc-btn wmc-btn--rosa"
              style={{ width: '100%' }}
            >
              Listo
            </button>
          </div>
        </div>
      )}

      {/* MODAL AGREGAR DULCES DEL CATÁLOGO A LA LISTA ACTIVA */}
      {modalAgregarDesdeCatalogo && listaSeleccionada && (
        <div className="wmc-qr-backdrop" onClick={() => setModalAgregarDesdeCatalogo(false)}>
          <div className="wmc-qr-modal" style={{ width: 'min(520px, 100%)' }} onClick={e => e.stopPropagation()}>
            <span className="wmc-badge" style={{ background: '#FCE7F3', color: '#EC008C', marginBottom: 8 }}>
              Agregar a {listaSeleccionada.nombre}
            </span>
            <h3 style={{ margin: '0 0 10px', fontSize: 18, fontWeight: 900, color: '#22182C' }}>
              Busca dulces del catálogo
            </h3>

            <div className="wmc-order-search" style={{ maxWidth: '100%', marginBottom: 14 }}>
              <span className="wmc-order-search__ico"><Icono name="search" size={16} /></span>
              <input
                type="search"
                autoFocus
                placeholder="Buscar gomitas, chocolates, paletas..."
                value={busquedaCatalogoLista}
                onChange={e => setBusquedaCatalogoLista(e.target.value)}
              />
            </div>

            <div style={{ display: 'grid', gap: 8, maxHeight: 330, overflowY: 'auto', marginBottom: 16 }}>
              {catalogoFiltradoParaLista.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: '#6B6178', textAlign: 'center', padding: 20 }}>
                  No encontramos coincidencias en el catálogo disponible.
                </p>
              ) : (
                catalogoFiltradoParaLista.map(prod => {
                  const yaEsta = productoEstaEnLista(listaSeleccionada, prod.codigo_barras || prod.nombre_dulce);
                  return (
                    <div
                      key={prod.id_producto || prod.codigo_barras}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '9px 11px',
                        borderRadius: 12,
                        border: '1px solid #ECE3F4',
                        background: yaEsta ? '#FFF7FB' : '#FCF9FE'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <img
                          src={resolverImg(prod.imagen_url)}
                          alt=""
                          style={{ width: 38, height: 38, objectFit: 'contain', borderRadius: 8, background: '#FFFFFF', border: '1px solid #ECE3F4', flexShrink: 0 }}
                          onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <b style={{ display: 'block', fontSize: 13, color: '#22182C', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {prod.nombre_dulce}
                          </b>
                          <small style={{ fontSize: 11.5, color: '#665B73' }}>
                            {dineroMX(prod.precio_unitario)}
                          </small>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => manejarToggleEnListaEspecifica(listaSeleccionada.id, prod, listaSeleccionada.nombre)}
                        className={`wmc-btn ${yaEsta ? 'wmc-btn--uva' : 'wmc-btn--claro'}`}
                        style={{ padding: '6px 12px', fontSize: 11.5, flexShrink: 0 }}
                      >
                        {yaEsta ? 'En la lista' : '+ Agregar'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <button
              type="button"
              onClick={() => setModalAgregarDesdeCatalogo(false)}
              className="wmc-btn wmc-btn--rosa"
              style={{ width: '100%' }}
            >
              Listo
            </button>
          </div>
        </div>
      )}

      {/* MODAL CÓDIGO QR */}
      {pedidoQR && (
        <div className={`wmc-qr-backdrop ${cerrandoQR ? 'saliendo' : ''}`} onClick={cerrarModalQR}>
          <div className={`wmc-qr-modal ${cerrandoQR ? 'saliendo' : ''}`} style={{ textAlign: 'center' }} onClick={e => e.stopPropagation()}>
            <span className="wmc-badge" style={{ background: '#F4EFFA', color: '#3C1053', marginBottom: 8 }}>
              Recolección en Sucursal
            </span>
            <h3 style={{ margin: '0 0 4px', fontSize: 18, fontWeight: 900, color: '#22182C' }}>
              Pedido {pedidoQR.folio}
            </h3>
            <p style={{ margin: '0 0 16px', fontSize: 13, color: '#665B73' }}>
              Presenta este código en <b>Sucursal {pedidoQR.sucursal_recoleccion}</b> al recoger tus dulces.
            </p>

            <div style={{ background: '#FAF7FC', border: '1px solid #E7DDF0', borderRadius: 14, padding: 16, display: 'inline-block', marginBottom: 14 }}>
              <img
                src={qrDataUrl || `https://api.qrserver.com/v1/create-qr-code/?size=210x210&data=${encodeURIComponent(pedidoQR.codigo_qr)}`}
                alt={`Código QR ${pedidoQR.codigo_qr}`}
                width={210}
                height={210}
                style={{ display: 'block', borderRadius: 8 }}
              />
            </div>

            <div style={{ fontFamily: 'monospace', fontSize: 13.5, fontWeight: 800, color: '#3C1053', background: '#F4EFFA', padding: '8px 12px', borderRadius: 10, marginBottom: 14 }}>
              {pedidoQR.codigo_qr}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
              <button
                type="button"
                onClick={() => descargarQrCliente(pedidoQR)}
                className="wmc-btn wmc-btn--uva"
                style={{ width: '100%', justifyContent: 'center' }}
              >
                Descargar QR
              </button>
              <button
                type="button"
                onClick={() => imprimirQrCliente(pedidoQR)}
                className="wmc-btn wmc-btn--sec"
                style={{ width: '100%', justifyContent: 'center' }}
              >
                Imprimir pase
              </button>
            </div>

            <button type="button" onClick={cerrarModalQR} className="wmc-btn wmc-btn--rosa" style={{ width: '100%' }}>
              Cerrar
            </button>
          </div>
        </div>
      )}

      {/* MODAL DE RECOMENDACIONES CUANDO HAY PRODUCTOS AGOTADOS */}
      {reordenModal && (
        <div
          className={`wmc-reorden-backdrop${cerrandoReorden ? ' saliendo' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="wmc-reorden-titulo"
          onClick={cerrarReordenModal}
        >
          <div
            className={`wmc-reorden-modal${cerrandoReorden ? ' saliendo' : ''}`}
            onClick={e => e.stopPropagation()}
          >
            <header className="wmc-reorden-head">
              <div>
                <span className="wmc-reorden-eyebrow">
                  {reordenModal.origen === 'lista'
                    ? `Opciones similares · ${reordenModal.folio}`
                    : `Volver a pedir · ${reordenModal.folio}`}
                </span>
                <h3 id="wmc-reorden-titulo" className="wmc-reorden-title">
                  Algunos productos están agotados
                </h3>
                <p className="wmc-reorden-sub">
                  {reordenModal.agregados.length > 0
                    ? `Ya agregamos ${reordenModal.agregados.length} artículo(s) disponibles a tu carrito. Te recomendamos estas alternativas para los agotados:`
                    : reordenModal.origen === 'lista'
                    ? 'Estos artículos no tienen existencia hoy. Agrega una alternativa disponible a tu carrito sin perder el producto de tu lista:'
                    : 'Estos artículos no tienen existencia hoy. Puedes sustituirlos por cualquiera de estas recomendaciones disponibles:'}
                </p>
              </div>

              <button
                type="button"
                className="wmc-reorden-cerrar"
                aria-label="Cerrar ventana"
                onClick={cerrarReordenModal}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" strokeWidth="2.1" strokeLinecap="round" />
                  <line x1="6" y1="6" x2="18" y2="18" strokeWidth="2.1" strokeLinecap="round" />
                </svg>
              </button>
            </header>

            <div className="wmc-reorden-body">
              {reordenAgotadosResueltos.map((ag, idx) => (
                <div key={`${ag.codigo_barras || ag.nombre}_${idx}`} className="wmc-reorden-grupo">
                  <div className="wmc-reorden-grupo__top">
                    <b style={{ fontSize: 14.5, color: '#22182C' }}>{ag.nombre}</b>
                    <span className="wmc-reorden-badge-off">Agotado</span>
                  </div>

                  {ag.recomendaciones.length > 0 ? (
                    <div style={{ marginTop: 12 }}>
                      <small style={{ display: 'block', fontSize: 11.5, fontWeight: 800, color: '#3C1053', marginBottom: 10 }}>
                        Opciones similares con stock:
                      </small>
                      <div className="wmc-reco-grid">
                        {ag.recomendaciones.map(rec => {
                          const claveRec = `${idx}_${String(rec.codigo_barras || rec.id_producto)}`;
                          const cantRec = cantidadesReco[claveRec] || 1;
                          const maxStock = Math.max(1, Number(rec.stock_web || 99));
                          const esFav = esFavoritoRapido(rec.codigo_barras, rec.nombre_dulce);
                          const claveBurst = `modal_${claveRec}`;
                          const animando = corazonBurstId === claveBurst;
                          const recienAgregado = Boolean(agregadosReco[claveRec]);

                          return (
                            <article key={rec.id_producto || claveRec} className="wmc-prod-card wmc-reorden-card">
                              <button
                                type="button"
                                className={`wmc-heart-btn ${esFav ? 'activo' : ''} ${animando ? 'like-burst' : ''}`}
                                aria-label={esFav ? 'Quitar de favoritos' : 'Guardar en Mis favoritos'}
                                aria-pressed={esFav}
                                onClick={() => manejarToggleFavorito(rec, claveBurst)}
                              >
                                <Icono name={esFav ? 'heart-filled' : 'heart'} size={16} />
                              </button>

                              <div>
                                <div className="wmc-prod-imgbox">
                                  <img
                                    src={resolverImg(rec.imagen_url)}
                                    alt={rec.nombre_dulce}
                                    onError={e => { e.currentTarget.src = '/img/ICONO.png'; }}
                                  />
                                </div>

                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 10, marginBottom: 6 }}>
                                  <span style={{ fontSize: 17, fontWeight: 900, color: '#22182C' }}>
                                    {dineroMX(rec.precio_unitario)}
                                  </span>
                                  {(() => {
                                    const estRec = obtenerEstadoStock(rec.stock_web);
                                    if (estRec.esBajo) {
                                      return (
                                        <span className="wmc-badge wmc-badge--stock-bajo">
                                          <i className="stock-bajo-dot" aria-hidden="true" />
                                          {estRec.etiquetaCorta}
                                        </span>
                                      );
                                    }
                                    return <span className="wmc-reorden-badge-ok">Disponible</span>;
                                  })()}
                                </div>

                                <h4 style={{ margin: '0 0 4px', fontSize: 13.5, fontWeight: 800, color: '#22182C', lineHeight: 1.35 }}>
                                  {rec.nombre_dulce}
                                </h4>
                                <small style={{ display: 'block', fontSize: 11.5, color: '#665B73' }}>
                                  {rec.marca ? `${rec.marca} · ` : ''}
                                  {rec.presentacion || 'Pieza'}
                                </small>
                              </div>

                              <div className="wmc-reorden-actions">
                                <div className="wmc-reorden-qty" aria-label="Cantidad sugerida">
                                  <button
                                    type="button"
                                    aria-label="Restar cantidad"
                                    onClick={() =>
                                      setCantidadesReco(prev => ({
                                        ...prev,
                                        [claveRec]: Math.max(1, (prev[claveRec] || 1) - 1)
                                      }))
                                    }
                                  >
                                    −
                                  </button>
                                  <span>{cantRec}</span>
                                  <button
                                    type="button"
                                    aria-label="Sumar cantidad"
                                    onClick={() =>
                                      setCantidadesReco(prev => ({
                                        ...prev,
                                        [claveRec]: Math.min(maxStock, (prev[claveRec] || 1) + 1)
                                      }))
                                    }
                                  >
                                    +
                                  </button>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => manejarAgregarSustitutoModal(ag, rec, cantRec, claveRec)}
                                  className={`wmc-reorden-add${recienAgregado ? ' ok' : ''}`}
                                >
                                  {recienAgregado ? (
                                    <>
                                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <polyline points="20 6 9 17 4 12" />
                                      </svg>
                                      <span>Agregado</span>
                                    </>
                                  ) : (
                                    <span>+ Agregar</span>
                                  )}
                                </button>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <p style={{ margin: '10px 0 0', fontSize: 12.5, color: '#665B73' }}>
                      Por el momento no encontramos opciones similares con existencia disponible.
                    </p>
                  )}
                </div>
              ))}
            </div>

            <footer className="wmc-reorden-foot">
              <button
                type="button"
                onClick={cerrarReordenModal}
                className="wmc-reorden-listo"
              >
                Listo
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* MODAL COMPROBANTE DE AUTOFACTURA */}
      {facturaVista && (
        <div className="wmc-qr-backdrop" onClick={() => setFacturaVista(null)}>
          <div className="wmc-qr-modal" onClick={e => e.stopPropagation()}>
            <span className="wmc-badge" style={{ background: '#E8F7EF', color: '#007A3B', marginBottom: 8 }}>
              Comprobante de Autofactura · CFDI 4.0
            </span>
            <h3 style={{ margin: '0 0 4px', fontSize: 18, fontWeight: 900, fontFamily: 'monospace', color: '#3C1053' }}>
              {facturaVista.folio_fiscal}
            </h3>
            <p style={{ margin: '0 0 14px', fontSize: 12.5, color: '#665B73' }}>
              Emitida el {formatoFecha(facturaVista.fecha_emision)} · Pedido {facturaVista.folio_pedido}
            </p>

            <div style={{ background: '#FAF7FC', border: '1px solid #EAE0F2', borderRadius: 13, padding: 14, fontSize: 12.5, display: 'grid', gap: 6, marginBottom: 16 }}>
              <div><span style={{ color: '#665B73' }}>RFC Receptor:</span> <b>{facturaVista.rfc}</b></div>
              <div><span style={{ color: '#665B73' }}>Razón Social:</span> <b>{facturaVista.razon_social}</b></div>
              <div><span style={{ color: '#665B73' }}>Régimen / Uso CFDI:</span> <b>{facturaVista.regimen_fiscal} · {facturaVista.uso_cfdi}</b></div>
              <div><span style={{ color: '#665B73' }}>C.P. Fiscal:</span> <b>{facturaVista.cp_fiscal}</b></div>
              <div><span style={{ color: '#665B73' }}>Envío a correo:</span> <b>{facturaVista.correo_envio}</b></div>
              <div style={{ borderTop: '1px dashed #DFD3EA', marginTop: 6, paddingTop: 8, display: 'flex', justifyContent: 'space-between' }}>
                <span>Subtotal: <b>{dineroMX(facturaVista.subtotal)}</b></span>
                <span>IVA (16%): <b>{dineroMX(facturaVista.iva)}</b></span>
                <span>Total: <b style={{ color: '#3C1053' }}>{dineroMX(facturaVista.total)}</b></span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => window.print()}
                className="wmc-btn wmc-btn--claro"
                style={{ flex: 1 }}
              >
                Imprimir / PDF
              </button>
              <button
                type="button"
                onClick={() => setFacturaVista(null)}
                className="wmc-btn wmc-btn--rosa"
                style={{ flex: 1 }}
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}