/**
 * @module src/app/not-found
 * @description Página global de respaldo para rutas inexistentes (404) en Next.js App Router.
 *
 * Reemplaza la pantalla de error 404 genérica por el aviso corporativo `<EnConstruccion />`,
 * el cual detecta automáticamente si el visitante proviene de la tienda pública o de
 * SIGE Candy para ofrecer los enlaces de retorno correspondientes.
 */

import EnConstruccion from '@/components/EnConstruccion';

/**
 * Renderiza la pantalla corporativa de sección no disponible para cualquier ruta sin coincidencia.
 *
 * @returns {JSX.Element} Componente `EnConstruccion` configurado con mensajes de página no disponible.
 */
export default function NotFoundPage() {
  return (
    <EnConstruccion
      etiqueta="En construcción"
      titulo="Esta página aún no está disponible"
      subtitulo="Estamos trabajando en este apartado o la dirección que ingresaste ya no existe. Mientras tanto, puedes volver a la tienda o al panel principal."
    />
  );
}