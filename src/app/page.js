/**
 * @module src/app/page
 * @description Página principal pública (`/`) del Front-Office de Dulcerías Candy.
 *
 * Actúa como punto de entrada Server Component y delega toda la experiencia interactiva
 * del e-commerce (catálogo, temporadas, herramienta "Llenar Piñata", carrito, checkout
 * y portal de cliente) al componente cliente `TiendaCandy`.
 */

import TiendaCandy from '@/components/ecommerce/TiendaCandy';

/**
 * Renderiza la vista raíz de la Tienda en Línea con la vista inicial predeterminada (`tienda`).
 *
 * @returns {JSX.Element} Orquestador principal de la tienda pública.
 */
export default function HomePage() {
  return <TiendaCandy />;
}