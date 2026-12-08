/**
 * @module src/app/(erp)/surtido-picking/page.jsx
 * @description Pantalla corporativa de estado "En mantenimiento" para el módulo de
 * Surtido (Picking) y Control de Corte 4:30 PM de SIGE Candy (`CUS_05`).
 *
 * Alcance funcional previsto:
 * - Generación de hojas de surtido (picking) priorizando automáticamente lotes con
 *   fecha de caducidad más próxima conforme a rotación PEPS (`RN_01_01` / `RN_S07`).
 * - Clasificación de pedidos según horario de corte operativo de las 16:30:00 hrs
 *   (`America/Mexico_City`, Puebla): pedidos previos entran a surtido mismo día y
 *   posteriores al turno siguiente.
 * - Tablas previstas en Supabase: `tbl_pedidos`, `tbl_detalle_pedidos`, `tbl_lotes_peps`
 *   y `tbl_bitacora_auditoria`.
 * - Control de acceso RBAC (`RN_S01`): roles `admin` y `almacen_2norte`.
 */

import EnConstruccion from '@/components/EnConstruccion';

/**
 * Componente de página de Surtido y Corte 4:30 PM en SIGE Candy.
 * Renderiza el aviso corporativo integrado dentro del shell administrativo mientras
 * se afinan las hojas de picking PEPS y el despacho por corte horario.
 *
 * @returns {JSX.Element} Vista temporal de módulo en mantenimiento.
 */
export default function SurtidoPickingPage() {
  return (
    <EnConstruccion
      integrado
      etiqueta="Próximamente"
      modulo="Surtido y Corte 4:30 PM"
      titulo="Módulo en mantenimiento"
      subtitulo="Estamos afinando la generación de hojas de picking PEPS y el control de horario de corte."
    />
  );
}