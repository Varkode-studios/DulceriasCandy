import TiendaCandy from '@/components/ecommerce/TiendaCandy';

export const metadata = {
  title: 'Candy Plus · Membresía | Dulcerías Candy',
  description:
    'Conoce los beneficios reales de Candy Plus: acumula tus compras en línea en Puebla, desbloquea envío gratis y consulta tu tarjeta digital.'
};

export default function CandyPlusPage() {
  return <TiendaCandy vistaInicial="candy-plus" />;
}
