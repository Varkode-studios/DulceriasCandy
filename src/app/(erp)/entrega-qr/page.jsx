/**
 * @module src/app/(erp)/entrega-qr/page.jsx
 * @description Pantalla corporativa de estado "En construcción" para el módulo de
 * Recepción y Entrega QR (Click & Collect) de SIGE Candy (`CUS_06`).
 *
 * Alcance funcional previsto:
 * - Recepción de paquetes despachados desde el Almacén 2 Norte hacia sucursales autorizadas
 *   (2 Norte, Corporativo 11 Sur, Central de Abasto y 6 tiendas Centro) (`RN_05_01` / `RN_S13`).
 * - Validación obligatoria de pedido en estado pagado y liberación física mediante escaneo
 *   de código QR o folio de recolección (`RN_05_02`).
 * - Control de vigencia de resguardo (10 días naturales antes de conversión a saldo a favor).
 * - Tablas previstas en Supabase: `tbl_pedidos`, `tbl_sucursales_pickup` y `tbl_bitacora_auditoria`.
 * - Control de acceso RBAC (`RN_S01`): roles `admin` y `cajero_sucursal`.
 */

import EnConstruccion from '@/components/EnConstruccion';

/**
 * Componente de página de Recepción y Entrega QR en SIGE Candy.
 * Renderiza la vista corporativa integrada dentro del shell administrativo mientras
 * se concluye la integración del escáner QR y el flujo de entrega en sucursal.
 *
 * @returns {JSX.Element} Vista temporal de módulo en construcción.
 */
export default function EntregaQrPage() {
  return (
    <EnConstruccion
      integrado
      etiqueta="Próximamente"
      modulo="Recepción y Entrega QR"
      titulo="Módulo en construcción"
      subtitulo="Pronto podrás escanear códigos QR y validar entregas Click & Collect directamente desde esta pantalla."
    />
  );
}