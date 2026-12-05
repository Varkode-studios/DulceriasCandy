// Ruta: src/app/not-found.jsx
import EnConstruccion from '@/components/EnConstruccion';

export default function NotFoundPage() {
  return (
    <EnConstruccion
      etiqueta="En construcción"
      titulo="Esta página aún no está disponible"
      subtitulo="Estamos trabajando en este apartado o la dirección que ingresaste ya no existe. Mientras tanto, puedes volver a la tienda o al panel principal."
    />
  );
}