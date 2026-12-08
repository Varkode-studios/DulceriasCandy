/**
 * @module src/app/layout
 * @description Layout raíz de la aplicación Next.js 16 (App Router) compartido tanto por el
 * Front-Office (Tienda en Línea de Dulcerías Candy) como por el Back-Office (SIGE Candy).
 *
 * Carga la hoja de estilos global (`./globals.css`) con las variables CSS corporativas
 * (`--uva`, `--marca`, `--amarillo`, etc.) y define el idioma base del documento (`es-MX`)
 * junto con los metadatos SEO por defecto.
 */

import "./globals.css";

/**
 * Metadatos base del documento HTML heredados por todas las rutas salvo que una página
 * hija exporte su propio objeto `metadata`.
 * @type {import('next').Metadata}
 */
export const metadata = {
  title: "Dulcerías Candy",
  description: "Tienda en línea de Dulcerías Candy — confitería, botanas y piñatería en Puebla.",
};

/**
 * Envoltorio raíz del árbol HTML/body renderizado en servidor para todas las rutas.
 *
 * @param {object} props - Propiedades recibidas automáticamente por Next.js App Router.
 * @param {React.ReactNode} props.children - Segmento de página o layout anidado activo.
 * @returns {JSX.Element} Estructura base `<html>` y `<body>`.
 */
export default function RootLayout({ children }) {
  return (
    <html lang="es-MX" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
