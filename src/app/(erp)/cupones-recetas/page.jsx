/**
 * @module src/app/(erp)/cupones-recetas/page.jsx
 * @description Pantalla corporativa "Próximamente" para el módulo **Cupones, Recetas y Aguinaldos**
 * de SIGE Candy (`CUB_02` / `FA_02_01` / `FA_02_02` / `RN_S04`).
 *
 * Alcance previsto:
 * - Administración de cupones promocionales con baja automática a las `23:59:59 hrs` (`RN_S04`).
 * - Editor de recetas con ingredientes vinculados y botón "Agregar ingredientes al carrito" (`FA_02_01`).
 * - Configuración de plantillas prearmadas para Piñatas y Aguinaldos (`FA_02_02`).
 * - Control de acceso RBAC (`RN_S01`): rol `'admin'`.
 */

import EnConstruccion from '@/components/EnConstruccion';

/**
 * Vista temporal "Próximamente" para Cupones, Recetas y Aguinaldos.
 *
 * @returns {JSX.Element}
 */
export default function CuponesRecetasPage() {
  return (
    <EnConstruccion
      integrado
      etiqueta="Próximamente"
      modulo="Cupones, Recetas y Aguinaldos"
      titulo="Módulo en construcción"
      subtitulo="Estamos preparando el gestor de cupones promocionales (baja 23:59), recetas con carrito y plantillas de aguinaldos."
    />
  );
}
