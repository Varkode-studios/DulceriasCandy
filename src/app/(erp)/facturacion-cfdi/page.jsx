/**
 * @module src/app/(erp)/facturacion-cfdi/page.jsx
 * @description Pantalla corporativa "Próximamente" para el módulo **Facturación CFDI 4.0**
 * de SIGE Candy (`FA_03_02`).
 *
 * Alcance previsto:
 * - Consulta, validación y auditoría de solicitudes de autofacturación registradas por los
 *   clientes web en `tbl_facturas_clientes` (RFC, régimen fiscal, uso CFDI, UUID y estatus).
 * - Descarga de acuses XML/PDF y conciliación contable contra pedidos pagados.
 * - Control de acceso RBAC (`RN_S01`): roles `'admin'` y `'asesor_crm'`.
 */

import EnConstruccion from '@/components/EnConstruccion';

/**
 * Vista temporal "Próximamente" para Facturación CFDI 4.0.
 *
 * @returns {JSX.Element}
 */
export default function FacturacionCfdiPage() {
  return (
    <EnConstruccion
      integrado
      etiqueta="Próximamente"
      modulo="Facturación CFDI 4.0"
      titulo="Módulo en construcción"
      subtitulo="Estamos habilitando el panel de control, validación de timbrado y conciliación de facturas CFDI 4.0 emitidas por clientes."
    />
  );
}
