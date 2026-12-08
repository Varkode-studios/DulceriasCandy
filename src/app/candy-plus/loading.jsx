/**
 * @module src/app/candy-plus/loading
 * @description Estado de carga automático de Next.js App Router (Suspense) para la ruta `/candy-plus`.
 *
 * Muestra el esqueleto visual `CandyPlusSkeleton` mientras se resuelven el segmento de ruta
 * y los recursos iniciales de la landing de membresía Candy Plus.
 */

import { CandyPlusSkeleton } from '@/components/ecommerce/CandyPlusLanding';

/**
 * Renderiza el placeholder animado de la página Candy Plus durante transiciones de navegación.
 *
 * @returns {JSX.Element} Esqueleto de carga `CandyPlusSkeleton`.
 */
export default function CandyPlusLoading() {
  return <CandyPlusSkeleton />;
}
