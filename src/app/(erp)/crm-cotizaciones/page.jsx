/**
 * @module src/app/(erp)/crm-cotizaciones/page.jsx
 * @description Pantalla corporativa de estado "En construcción" para el módulo de
 * CRM Mayorista y Garantías 24 horas de SIGE Candy (`CUS_07`).
 *
 * Alcance funcional previsto:
 * - Cotizador mayorista asistido por WhatsApp para productos no transaccionales (`RN_S03`).
 * - Atención de reclamos y garantías con candado estricto de 24 horas naturales
 *   posteriores a la entrega y evidencia fotográfica (`RN_06_01` / `RN_S15`).
 * - Política cero efectivo: resolución únicamente mediante reposición idéntica o
 *   abono a saldo a favor (`RN_03_03` / `RN_06_02`).
 * - Tablas previstas en Supabase: `tbl_cotizaciones_crm` y `tbl_garantias_24h`.
 * - Control de acceso RBAC (`RN_S01`): roles `admin` y `asesor_crm`.
 */

import EnConstruccion from '@/components/EnConstruccion';

/**
 * Componente de página de CRM y Garantías 24h en SIGE Candy.
 * Renderiza el aviso corporativo integrado dentro del shell administrativo mientras
 * se habilita la operación completa del módulo.
 *
 * @returns {JSX.Element} Vista temporal de módulo en construcción.
 */
export default function CrmCotizacionesPage() {
  return (
    <EnConstruccion
      integrado
      etiqueta="Próximamente"
      modulo="CRM y Garantías 24h"
      titulo="Módulo en construcción"
      subtitulo="Estamos habilitando el cotizador mayorista por WhatsApp y el seguimiento de garantías."
    />
  );
}