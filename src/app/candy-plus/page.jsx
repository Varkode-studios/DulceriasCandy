/**
 * @module src/app/candy-plus/page
 * @description Ruta pública dedicada (`/candy-plus`) para la landing informativa y de progreso
 * del programa de lealtad Candy Plus (cuya meta base se configura en `tbl_config_clientes`).
 *
 * Monta `<TiendaCandy vistaInicial="candy-plus" />` para conservar sin saltos el encabezado,
 * carrito, estado de sesión del cliente y notificaciones globales del e-commerce.
 */

import TiendaCandy from '@/components/ecommerce/TiendaCandy';

/**
 * Metadatos SEO específicos de la página de membresía Candy Plus.
 * @type {import('next').Metadata}
 */
export const metadata = {
  title: 'Candy Plus · Membresía | Dulcerías Candy',
  description:
    'Conoce los beneficios reales de Candy Plus: acumula tus compras en línea en Puebla, desbloquea envío gratis y consulta tu tarjeta digital.'
};

/**
 * Renderiza la aplicación de tienda posicionada inicialmente en la vista de Candy Plus.
 *
 * @returns {JSX.Element} Instancia de `TiendaCandy` con `vistaInicial="candy-plus"`.
 */
export default function CandyPlusPage() {
  return <TiendaCandy vistaInicial="candy-plus" />;
}
