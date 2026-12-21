# Dulcerías Candy & SIGE Candy — Guía Técnica de Arquitectura

Plataforma integral de comercio electrónico (**Front-Office**) y sistema administrativo interno (**SIGE Candy / Back-Office**) para **Dulcerías Candy ("Las de la abejita")** en Puebla, Pue., México (fase piloto: almacén web exclusivo en **Sucursal 2 Norte**).

---

## 1. Stack Tecnológico

* **Framework:** Next.js 16 (App Router + Turbopack), React 19, JavaScript (`.js` / `.jsx`).
* **Base de Datos y Auth:** Supabase (PostgreSQL, Auth, Storage bucket `multimedia-candy`, Realtime).
* **Correo transaccional:** Nodemailer sobre SMTP de Hostinger (`smtp.hostinger.com`) y Supabase Custom SMTP.
* **Exportaciones y utilidades:** `exceljs` / `xlsx` (Excel), `qrcode` (QR de pedidos) e informes imprimibles a PDF.
* **Estilos:** Hoja corporativa unificada en `src/app/globals.css` (variables `--uva`, `--marca`, `--amarillo` y clases `.erp-*` exclusivas para SIGE Candy, sin utilidades Tailwind en `(erp)`).

---

## 2. Puesta en Marcha Local

### Requisitos previos
* Node.js 20+ y `npm`.
* Archivo `.env.local` en la raíz del repositorio (**nunca commitear**, protegido por `.gitignore`) con los siguientes nombres de variables:

```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# Correo de bienvenida (Nodemailer / Hostinger SMTP)
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_USER=
SMTP_PASS=
```

### Comandos principales
```bash
npm install        # Instalar dependencias
npm run dev        # Servidor local en http://localhost:3000
npm run build      # Compilación de producción
npm run lint       # Revisión ESLint
```

---

## 3. Mapa del Código Fuente

Todos los archivos de `src/` cuentan con encabezado JSDoc (`@module`, `@description`, tablas/endpoints y reglas de negocio) y documentación en funciones clave.

### A. Tienda en Línea (Front-Office)
| Ruta | Responsabilidad |
| :--- | :--- |
| `src/app/page.js` | Entrada principal `/` de la tienda pública. |
| `src/app/candy-plus/page.jsx` | Landing informativa del programa de lealtad **Candy Plus** (`/candy-plus`). |
| `src/app/mi-cuenta/page.jsx` | Portal de cuenta del cliente (`/mi-cuenta`) y flujo de recuperación de contraseña. |
| `src/app/not-found.jsx` | Pantalla corporativa de mantenimiento/construcción (respaldo 404). |
| `src/components/ecommerce/TiendaCandy.jsx` | Motor principal del e-commerce: catálogo vivo desde Supabase/Realtime, buscador inteligente, filtros, ficha de producto, carrito, herramienta **Llenar Piñata / Aguinaldos**, autenticación y checkout en 3 pasos. |
| `src/components/ecommerce/MiCuentaPanel.jsx` | Panel del comprador: pedidos con código QR, reorden con recomendaciones en cuadrícula ante agotados, listas/favoritos, tarjeta Candy Plus, Saldo a Favor, direcciones y autofacturación CFDI 4.0. |
| `src/components/ecommerce/CandyPlusLanding.jsx` | Vista de beneficios, requisitos dinámicos (`tbl_config_clientes`) y tarjeta digital Candy Plus. |
| `src/components/ecommerce/TiendaToastHost.jsx` | Host global de avisos flotantes (`candy-tienda-aviso`) con persistencia entre rutas. |

### B. Sistema Interno SIGE Candy (Back-Office)
| Ruta | Roles RBAC | Responsabilidad |
| :--- | :--- | :--- |
| `src/app/(erp)/layout.jsx` | Todos | Shell corporativo, barra lateral en 5 secciones plegables (*Administración, Marketing y publicidad, Ventas, Almacén, Usuarios*), reloj de corte Puebla (16:30 hrs) y alta de áreas dinámicas. |
| `src/app/(erp)/login/page.jsx` | Público | Acceso corporativo (valida `tbl_perfiles_usuarios` y bloquea cuentas inactivas o clientes web), activación por invitación, recuperación de clave y cambio de correo. |
| `src/app/(erp)/dashboard/page.jsx` | Todos | Panel ejecutivo adaptable por rol con indicadores en vivo y alerta de corte 16:30. |
| `src/app/(erp)/metricas/page.jsx` | `admin` | Analítica ejecutiva (Web, Clientes y ERP), temporadas YoY (`tbl_temporadas`) y exportación a Excel/PDF. |
| `src/app/(erp)/catalogo-admin/page.jsx` | `admin` | Gestión de catálogo publicado, bandeja de borradores, galerías multi-foto (`tbl_producto_imagenes`), subida masiva de carpetas de imágenes (`.webp`), importación Excel, bajas, descuentos programados (23:59:59), banners promocionales (`?tab=banners`) y bitácora. |
| `src/app/(erp)/almacen-peps/page.jsx` | `admin`, `almacen_2norte` | Entradas por lote PEPS (caducidad mínima 90 días), semáforo de vencimiento, mermas y sincronización de `stock_web`. |
| `src/app/(erp)/usuarios-admin/page.jsx` | `admin` | Administración RBAC del personal interno (`tbl_perfiles_usuarios`), invitaciones y bajas lógicas. |
| `src/app/(erp)/clientes-admin/page.jsx` | `admin`, `asesor_crm` | **Cartera de Clientes** web (`tbl_clientes`): expediente comercial, Candy Plus, Saldo a Favor auditable (política cero efectivo), datos CFDI 4.0 y exportación CSV. |
| `src/app/(erp)/auditoria/page.jsx` | `admin` | Bitácora global inmutable de accesos y movimientos (`tbl_bitacora_auditoria`). |
| `src/app/(erp)/modulo/[slug]/page.jsx` | Dinámico | Motor CRUD para áreas personalizadas creadas desde `tbl_modulos_erp`. |
| `src/app/(erp)/entrega-qr/page.jsx` | `admin`, `cajero_sucursal` | **Recepción y Entrega QR** Click & Collect (`CUS_06`): lector QR/Folio, candados de pago y QR (`RN_S13`), tercero autorizado, retorno de no reclamados a Saldo a Favor y sincronización en vivo con la tienda. |
| `src/app/(erp)/crm-cotizaciones/page.jsx` | `admin`, `asesor_crm` | **CRM y Garantías 24h** (`CUS_07`): cotizador mayorista formal con WhatsApp y conversión a pedido (`FO_03`), y gestión de garantías 24h (`FO_04`) con evidencia `.webp` y abono automático en vivo a Saldo a Favor. |
| `src/app/(erp)/surtido-picking/`, `pedidos-web/`, `facturacion-cfdi/`, `cupones-recetas/` | Según rol | Módulos operativos en construcción (`EnConstruccion.jsx`). |

### C. API Routes (Servidor — `src/app/api/**`)
Las operaciones privilegiadas con `SUPABASE_SERVICE_ROLE_KEY` viven **exclusivamente** aquí:

* `POST /api/clientes/registro` — Alta de compradores en Auth + `tbl_clientes` (bloquea correos de personal interno, hace rollback ante fallo y envía correo de bienvenida vía SMTP).
* `GET | PATCH | PUT | POST /api/clientes/perfil` — Expediente del cliente autenticado, edición de datos/CFDI 4.0, sincronización de listas/favoritos y autofacturación.
* `POST /api/checkout` — Recálculo seguro de precios, descuentos y promociones en servidor, determinación del turno de corte 16:30 hrs (Puebla), generación de folio/QR y creación del pedido.
* `GET | POST | PATCH /api/admin/usuarios` — CRUD e invitaciones de personal interno de SIGE Candy con auditoría y bloqueo `ban_duration`.
* `GET | PATCH /api/admin/clientes` — Consulta enriquecida de cartera de clientes, ajustes auditables de Saldo a Favor (`tbl_movimientos_saldo`), suspensión protegida y parámetros Candy Plus (`tbl_config_clientes`).
* `GET | PATCH /api/admin/entrega-qr` — Operación Click & Collect: recepción en sucursal, cobro en mostrador, validación obligatoria QR/Folio (`RN_S13`) y retorno de paquetes no reclamados a Saldo a Favor.
* `GET | POST | PATCH /api/admin/crm` — Cotizaciones mayoristas CRM (`tbl_cotizaciones_crm`), conversión a pedido formal y dictamen de garantías 24h (`tbl_garantias_24h` con política cero efectivo).

### D. Librerías y Componentes Base (`src/lib/**` y `src/components/erp/**`)
* **Supabase y Correo:** `src/lib/supabase/client.js`, `src/lib/email/correoBienvenidaCliente.js`.
* **E-Commerce:** `busquedaInteligente.js` (motor fuzzy + sinónimos + facetas), `candyPlusConfig.js`, `listasCliente.js` (caché optimista + eventos), `metricasWeb.js` (telemetría) y `notificacionesTienda.js`.
* **SIGE Candy:** `auditoria.js`, `notificaciones.js`, `imagenesProducto.js` (compresión `.webp` y emparejamiento de carpetas), `exportarMetricasExcel.js` y `exportarMetricasPdf.js`.
* **Componentes UI SIGE Candy:** `ErpIcon.jsx`, `ErpSelect.jsx`, `ErpDatePicker.jsx`, `ErpImageUpload.jsx`, `ErpImageGalleryUpload.jsx`, `ErpSubidaMasivaFotos.jsx`, `ErpConfirmDelete.jsx`, `ErpImportarExcel.jsx`, `ErpToastHost.jsx` y `EnConstruccion.jsx`.

---

## 4. Arquitectura de Datos (Resumen)

Existe una **separación estricta de identidades** sobre `auth.users(id)`:
1. **`tbl_perfiles_usuarios`:** exclusivamente personal interno de SIGE Candy (`admin`, `almacen_2norte`, `asesor_crm`, `cajero_sucursal`).
2. **`tbl_clientes`:** exclusivamente compradores de la tienda en línea (perfil comercial, Candy Plus, Saldo a Favor y datos CFDI 4.0).

Tablas operativas complementarias: `tbl_categorias`, `tbl_productos`, `tbl_producto_imagenes`, `tbl_temporadas`, `tbl_promociones_banners`, `tbl_lotes_peps`, `tbl_sucursales_pickup`, `tbl_pedidos`, `tbl_detalle_pedidos`, `tbl_movimientos_saldo`, `tbl_config_clientes`, `tbl_facturas_clientes`, `tbl_listas_cliente`, `tbl_lista_items`, `tbl_modulos_erp`, `tbl_registros_modulos`, `tbl_metricas_web` y `tbl_bitacora_auditoria`.

---

## 5. Convenciones de Equipo y Documentación

* **Estándar obligatorio de documentación:** Todo archivo nuevo o modificado debe incluir encabezado JSDoc (`@module`, `@description`, tablas/APIs y reglas), JSDoc en componentes/funciones/endpoints y comentarios de intención en decisiones no obvias. Ver detalles en `AGENTS.md` (Sección 8).
* **Nomenclatura:** Tablas `tbl_snake_case`, variables/funciones `camelCase`, componentes `PascalCase` y el nombre oficial del back-office es siempre **SIGE Candy**.
* **Git Flow:** `main` (producción), `develop` (integración), `backend-erp` (desarrollo activo). Commits en español estilo Conventional Commits (`feat(modulo): ...`, `fix(modulo): ...`, `docs(modulo): ...`).
