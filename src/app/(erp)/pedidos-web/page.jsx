/**
 * @module src/app/(erp)/pedidos-web/page.jsx
 * @description Pantalla corporativa "Próximamente" para el módulo **Pedidos y Pagos Web**
 * de SIGE Candy (`CUB_03` / Gantt Actividades 19–20).
 *
 * Alcance previsto:
 * - Consola unificada de pedidos (Envío a domicilio y Click & Collect) desde `tbl_pedidos`.
 * - Conciliación de pagos digitales (Mercado Pago, Stripe, SPEI y OXXO 24h) y cancelación
 *   controlada con abono a Saldo a Favor bajo política cero efectivo.
 * - Control de acceso RBAC (`RN_S01`): roles `'admin'` y `'asesor_crm'`.
 */

import EnConstruccion from '@/components/EnConstruccion';

/**
 * Vista temporal "Próximamente" para Pedidos y Pagos Web.
 *
 * @returns {JSX.Element}
 */
export default function PedidosWebPage() {
  return (
    <EnConstruccion
      integrado
      etiqueta="Próximamente"
      modulo="Pedidos y Pagos Web"
      titulo="Módulo en construcción"
      subtitulo="Estamos construyendo la consola global de pedidos web y conciliación de pagos digitales (Mercado Pago, Stripe, SPEI y OXXO 24h)."
    />
  );
}
