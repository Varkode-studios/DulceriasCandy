import "./globals.css";

export const metadata = {
  title: "Dulcerías Candy",
  description: "Tienda en línea de Dulcerías Candy — confitería, botanas y piñatería en Puebla.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="es-MX" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
