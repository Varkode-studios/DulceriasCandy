# AGENTS.md — Contexto Maestro: Dulcerías Candy & SIGE Candy

## 1. Identidad del Proyecto
- **Organización:** Dulcerías Candy ("Las de la abejita") — Puebla, Pue., México.
- **Fase piloto:** Almacén web exclusivo en **Sucursal 2 Norte** (sin integración bidireccional con POS físico en esta fase).
- **Líderes de arquitectura:** Sergio Mauricio Campos Carranza e Israel Fernández Carrera.
- **Nombre oficial del sistema interno (Back-Office):** **SIGE Candy**.
  - **REGLA ESTRICTA:** NO usar el término `"Mini-ERP"` ni códigos internos de documentación (`RN_XX`, `RN_SXX`, `FA_XX`, `FO_XX`, `RE_XX`, `CUS_XX`, `CUB_XX`) en textos visibles de interfaz, títulos, botones, alertas, correos ni PDFs impresos. Usar siempre **SIGE Candy** y lenguaje natural de negocio (los códigos internos solo van en comentarios técnicos/JSDoc).
- **Componentes principales:**
  1. **Front-Office (E-Commerce público):** Tienda en línea, catálogo, carrito, checkout, herramienta "Llenar Piñata", favoritos/listas, portal de cuenta (`MiCuentaPanel` / Candy Plus) y autofacturación CFDI 4.0.
  2. **Back-Office (SIGE Candy):** Panel administrativo bajo `src/app/(erp)/` con control de acceso por roles (RBAC).

## 2. Stack Tecnológico y Convenciones
- **Framework:** Next.js 16 (App Router, Turbopack), React, JavaScript (`.js` / `.jsx`). No migrar archivos a TypeScript salvo petición explícita.
- **Backend / BD:** Supabase (PostgreSQL, Auth, Storage, Realtime).
  - Cliente navegador: `import { createClient } from '@/lib/supabase/client';` → `const supabase = createClient();` (aisla automáticamente la sesión de **SIGE Candy** en la cookie `sb-sige-candy-erp-auth` respecto a la sesión del comprador de la **Tienda en Línea** para permitir ambas pestañas abiertas en el mismo navegador sin colisiones).
  - Operaciones privilegiadas en servidor: usar `@supabase/supabase-js` con `SUPABASE_SERVICE_ROLE_KEY` **solo** dentro de API Routes (`src/app/api/**`).
- **Correo transaccional (SMTP):** Hostinger (`smtp.hostinger.com`, remitente `administracion@dulceriascandy.com`) configurado en Supabase Custom SMTP.
- **Nomenclatura (Plan de Configuración 4.3.1):**
  - Casos de uso: `CUS_XX` (sistema), `CUB_XX` (negocio), `RN_XX` / `RN_SXX` (reglas de negocio).
  - Tablas BD: `snake_case` con prefijo `tbl_` (ej. `tbl_perfiles_usuarios`).
  - Variables y funciones JS: `camelCase`.
  - Componentes React / Vistas: `PascalCase` (ej. `TiendaCandy.jsx`, `ErpSelect.jsx`).
- **Git Flow y Commits:**
  - Ramas: `main` (producción), `develop` (integración), `backend-erp` (desarrollo activo actual).
  - Mensajes de commit en español estilo Conventional Commits: `feat(modulo): descripcion`, `fix(modulo): descripcion`, `refactor(modulo): descripcion`.

## 3. Estructura Clave del Repositorio
- `src/app/(erp)/layout.jsx` — Shell, sidebar RBAC dividido en 5 secciones plegables (`Administración`, `Marketing y publicidad`, `Ventas`, `Almacén`, `Usuarios`), reloj de corte Puebla (16:30) y módulos dinámicos (`tbl_modulos_erp`). Sesión en cliente lee `localStorage.getItem('candy_erp_sesion')`.
- `src/app/(erp)/login/page.jsx` — Login corporativo (valida contra `tbl_perfiles_usuarios` y bloquea cuentas inactivas/clientes), recuperación de contraseña (`?modo=recuperar`), activación por invitación (`?modo=activar`) y confirmación de cambio de correo (`?modo=correo_confirmado`).
- `src/app/(erp)/usuarios-admin/page.jsx` — Gestión RBAC de personal interno (solo `admin`).
- `src/app/(erp)/clientes-admin/page.jsx` — Cartera de clientes web (`admin` y `asesor_crm`): expediente comercial, Candy Plus, Saldo a Favor auditable, CFDI 4.0 y exportación CSV.
- `src/app/(erp)/catalogo-admin/page.jsx` — Catálogo, borradores, galería multi-foto, subida masiva de carpeta de imágenes (`.webp`), importador Excel, temporadas, banners promocionales y bitácora (archivo muy grande: hacer cambios puntuales).
- `src/app/(erp)/almacen-peps/page.jsx` — Inventario y lotes PEPS.
- `src/app/(erp)/surtido-picking/page.jsx` — Surtido y Corte 4:30 PM (`admin` y `almacen_2norte`): cola por corte horario Puebla (16:30), Hoja de Picking Consolidada PEPS (CSV, Carta PDF, Térmica 80 mm), mesa de empaque con escáner USB/cámara, reporte de merma en anaquel, sellado inviolable, descuento real PEPS y Etiqueta de Despacho QR.
- `src/app/(erp)/entrega-qr/page.jsx` — Recepción y Entrega QR Click & Collect (`admin` y `cajero_sucursal`): escáner QR multi-cámara (`ErpQrScanner`), pistola USB/Folio, candado de pago + QR (`RN_S13`), tercero autorizado, alertas +5/+10 días con retorno a Saldo a Favor y sync en vivo.
- `src/app/(erp)/crm-cotizaciones/page.jsx` — CRM Mayorista y Garantías 24h (`admin` y `asesor_crm`): cotizador formal (`FO_03`) con envío a WhatsApp y conversión a pedido, más dictamen de garantías 24h (`FO_04`) con evidencia `.webp` y abono en vivo a Saldo a Favor.
- `src/app/(erp)/pedidos-web/page.jsx` — Pedidos y Pagos Web (`admin` y `asesor_crm`): monitor completo de órdenes domicilio y sucursal, conciliación SPEI/mostrador, avance de estados, exportación CSV y cancelación bajo política cero efectivo con abono en vivo a Saldo a Favor.
- `src/app/(erp)/facturacion-cfdi/page.jsx` — Facturación CFDI 4.0 (`admin` y `asesor_crm`): consulta de autofacturas, emisión asistida CFDI 4.0, representación impresa PDF, exportación contable CSV y cancelación fiscal SAT (`01`–`04`).
- `src/app/(erp)/cupones-recetas/page.jsx` — Cupones, Recetas y Aguinaldos (`admin` y `marketing`): cupones con vigencia automática 23:59:59 hrs, recetas interactivas con ingredientes del catálogo y sustitutos ante agotados, y 3 plantillas fijas de aguinaldos sincronizadas en vivo con la tienda.
- `src/app/api/admin/usuarios/route.js` — `GET` / `POST` (invite) / `PATCH` (editar, cambio de correo con confirmación, baja lógica con `ban_duration`, reenvío de verificación) + registro en `tbl_bitacora_auditoria`.
- `src/app/api/admin/clientes/route.js` — `GET` / `PATCH` para cartera de clientes, expediente CFDI 4.0, movimientos de saldo a favor (`tbl_movimientos_saldo`), suspensión segura y parámetros globales Candy Plus (`tbl_config_clientes`).
- `src/app/api/admin/entrega-qr/route.js` — `GET` / `PATCH` para bandeja Click & Collect, recepción en sucursal, cobro en mostrador, validación QR/Folio y retorno de no reclamados a Saldo a Favor.
- `src/app/api/admin/crm/route.js` — `GET` / `POST` / `PATCH` para cotizaciones mayoristas (`tbl_cotizaciones_crm`), conversión a pedido y dictamen de garantías 24h (`tbl_garantias_24h` + abono automático a `tbl_clientes.saldo_a_favor`).
- `src/app/api/admin/pedidos/route.js` — `GET` / `PATCH` para Pedidos y Pagos Web, confirmación de pago, transición de estados y cancelación controlada con abono automático a `tbl_clientes.saldo_a_favor`.
- `src/app/api/admin/facturacion/route.js` — `GET` / `POST` / `PATCH` para Facturación CFDI 4.0 (`tbl_facturas_clientes`), emisión asistida y cancelación fiscal SAT.
- `src/app/api/admin/surtido/route.js` — `GET` / `PATCH` para Surtido y Corte 4:30 PM: cola por turno Puebla, Hoja de Picking Consolidada PEPS, inicio de surtido, bloqueo de merma en anaquel y confirmación de empaque con descuento estricto en `tbl_lotes_peps`.
- `src/app/api/admin/cupones-recetas/route.js` y `src/app/api/marketing/publico/route.js` — Gestión RBAC (`admin`, `marketing`) y consumo público/validación en checkout de `tbl_cupones`, `tbl_recetas` y `tbl_plantillas_aguinaldo` (apoyados en `src/lib/cupones.js`).
- `src/app/api/clientes/perfil/route.js` — Expediente cliente, direcciones, facturación CFDI 4.0 y `PUT` de listas/favoritos.
- `src/app/not-found.jsx` y `src/components/EnConstruccion.jsx` — Pantalla corporativa de mantenimiento/construcción (reemplaza 404).
- `src/components/erp/` — Componentes reutilizables obligatorios: `ErpIcon.jsx`, `ErpSelect.jsx`, `ErpDatePicker.jsx`, `ErpAlerta.jsx`, `ErpAbejitaIcon.jsx`, `ErpQrScanner.jsx`, `ErpImageUpload.jsx`, `ErpImageGalleryUpload.jsx`, `ErpSubidaMasivaFotos.jsx`, `ErpImportarExcel.jsx`.
- `src/lib/erp/imagenesProducto.js` — Compresión `.webp` en navegador (preserva transparencia), agrupación por sufijo (`_frente`, `_lado`, `_atras`), emparejamiento inteligente de carpetas (800+ fotos) y sincronización con `tbl_producto_imagenes`.
- `src/components/ecommerce/` — `TiendaCandy.jsx`, `MiCuentaPanel.jsx`, `TiendaToastHost.jsx`.
- `src/lib/ecommerce/notificacionesTienda.js` — Sistema global de avisos (`notificarTienda`).
- **Documentación de referencia externa (`../DulceriasCandy-Docs/`, fuera del repo y solo lectura):** abrir **únicamente** cuando se necesiten detalles de flujos alternos, formatos o prioridades del Gantt:
  - `gantt-sige-candy.md` — Cronograma, hitos y actividades 1–25.
  - `modelado-negocio.md` — `CUB_01`–`CUB_06`, flujos alternos, `DE_01` y formatos `FO_01`–`FO_04`.
  - `modelado-sistemas.md` — `RN_S01`–`RN_S15`, `CUS_01`–`CUS_07`, `RE_01`/`RE_02` y riesgos.

### Extensibilidad del Buscador Global (`Ctrl + K`)
- **Módulos automáticos (`0 ms`):** `ErpCommandPalette.jsx` indexa automáticamente los módulos fijos y dinámicos (`tbl_modulos_erp`) autorizados por rol desde `src/app/(erp)/layout.jsx`.
- **Nuevos módulos con tabla propia:** al habilitar una vista ERP con registros en Supabase (ej. Pedidos, Cotizaciones o Garantías 24h), agregar una entrada declarativa en `FUENTES_BUSQUEDA` dentro de `src/app/api/erp/busqueda-global/route.js` con sus `rolesPermitidos` validados en servidor (sin exponer campos sensibles).
- **Salto directo (*deep linking*):** la página destino debe leer `?ver=<id>` (y escuchar el evento `sige-ver-registro`), abrir el detalle o aplicar el filtro del registro y limpiar la URL con `router.replace('/ruta', { scroll: false })`.

## 4. Arquitectura de Base de Datos (Supabase)
- **Proyecto oficial (`project_id`):** `oasfdhltxdhwnihxhppb` (Dulcerías Candy / SIGE Candy). **REGLA ESTRICTA:** Desde este workspace NUNCA se deben consultar ni modificar otros proyectos de Supabase.

**Separación estricta de cuentas (ambas referencian a `auth.users(id)`):**
1. **`tbl_perfiles_usuarios` (SOLO personal interno de SIGE Candy):**
   - Columnas: `id_usuario` (uuid PK), `nombre_completo`, `email` (unique), `telefono`, `rol` (ENUM `rol_usuario`), `sucursal_asignada`, `fecha_registro`, `activo` (bool), `fecha_baja`, `motivo_baja`.
   - **Roles válidos en SIGE Candy:** `admin`, `almacen_2norte`, `asesor_crm`, `cajero_sucursal`, `marketing` (aunque el ENUM `rol_usuario` también incluye `cliente`, la columna `rol` ya tiene una restricción `CHECK` en BD que permite únicamente los 5 roles de SIGE Candy).
   - **NO tiene** `es_miembro_plus` ni `saldo_a_favor` (se migraron a `tbl_clientes`).
   - Trigger `trg_sync_email_perfil_usuario` en `auth.users` sincroniza automáticamente `email` al confirmarse un cambio de correo.
2. **`tbl_clientes` (SOLO compradores del E-Commerce):**
   - Columnas: `id_cliente` (uuid PK), `nombre_completo`, `correo` (unique), `telefono`, `acepta_promos_wa`, `direccion_calle`, `direccion_colonia`, `direccion_cp`, `direccion_referencias`, `sucursal_preferida`, `es_miembro_plus` (bool), `saldo_a_favor` (numeric), datos fiscales CFDI (`rfc`, `razon_social`, `regimen_fiscal`, `uso_cfdi`, `cp_fiscal`, `correo_facturacion`), `activo`, `fecha_registro`.

**Otras tablas principales:**
- Catálogo, temporadas e inventario: `tbl_categorias`, `tbl_productos`, `tbl_producto_imagenes` (galería multi-imagen `1..N` sincronizada con `tbl_productos.imagen_url`), `tbl_temporadas`, `tbl_lotes_peps`, `tbl_promociones_banners`, `tbl_cupones`, `tbl_recetas`, `tbl_plantillas_aguinaldo`, `tbl_sucursales_pickup`.
- Pedidos y CRM: `tbl_pedidos`, `tbl_detalle_pedidos`, `tbl_cotizaciones_crm`, `tbl_garantias_24h`, `tbl_facturas_clientes`, `tbl_movimientos_saldo`, `tbl_config_clientes`. *(Nota: `tbl_ordenes_compra` y `tbl_detalle_orden` son tablas previas cuya FK `id_cliente` apunta a `tbl_perfiles_usuarios`; no mezclar con `tbl_pedidos` sin verificar).*
- Listas/Favoritos del cliente: `tbl_listas_cliente` (máx. una con `es_favoritos = true` por cliente) y `tbl_lista_items`.
- Administración dinámica, analítica web y auditoría: `tbl_modulos_erp`, `tbl_registros_modulos`, `tbl_metricas_web`, `tbl_bitacora_auditoria`.

## 5. Reglas de Negocio Obligatorias
- **RBAC (`RN_S01`):** Nunca asignar `'admin'` como rol fallback si un usuario no existe en `tbl_perfiles_usuarios`. Bloquear acceso a clientes y a cuentas con `activo = false`.
- **Login forzoso en tienda (`RN_03_02` / `RN_S02`):** Prohibidas compras anónimas; requiere nombre, teléfono y correo validado.
- **Catálogo (`RN_02_01` / `RN_S03` / `RN_S05`):** 500 productos transaccionales con tope máximo configurable por orden; el resto es solo visualización con cotización por WhatsApp.
- **Promociones (`RN_02_02` / `RN_02_03` / `RN_S04`):** Banners y cupones expiran a las `23:59:59`. Leyenda obligatoria: *"Exclusivo para compra en línea; no acumulable en tiendas físicas"*.
- **PEPS (`RN_01_01` / `RN_S06` / `RN_S07` / `RN_S08`):** Entradas obligan código de barras, lote y caducidad (mínimo 90 días). Picking prioriza caducidad más próxima. Stock `0` bloquea venta y muestra "Agotado".
- **Corte operativo:** **4:30 PM (16:30:00 hrs)** zona horaria `America/Mexico_City` (Puebla). Antes = surtido mismo día; después = turno siguiente.
- **Click & Collect (`RN_05_01` / `RN_05_02` / `RN_S13`):** Solo en sucursales autorizadas (2 Norte, Corporativo 11 Sur, Central de Abasto y 6 tiendas Centro). Entrega requiere estado pagado y validación por folio/QR.
- **Política cero efectivo (`RN_03_03` / `RN_06_02`):** No hay devoluciones en efectivo; solo reposición idéntica o saldo a favor.
- **Garantías 24h (`RN_06_01` / `RN_S15`):** Solo dentro de las primeras 24 horas naturales post-entrega con evidencia fotográfica.
- **Candy Plus:** Meta configurable en `tbl_config_clientes` (base: 10 pedidos y $5,000 MXN).

## 6. Sistema de Diseño y UI
- **SIGE Candy (`(erp)`):** NO usar clases utilitarias de Tailwind. Usar exclusivamente las clases y variables CSS de `src/app/globals.css`: `--uva` (`#3B0D54`), `--marca` (`#EC008C`), `--amarillo` (`#FEDD00`), `--fondo`, `--linea`, `--texto`, `--texto-2`, `--tenue`, `.erp-card`, `.erp-input`, `.erp-btn`, `.erp-badge`, `.cerrar`.
- **Selects e íconos en SIGE Candy:** Reutilizar siempre `<ErpSelect>` (`value`, `onChange(valorString)`, `options: [{ value, label, badge }]`) y `<ErpIcon>`. No usar `<select>` nativos salvo que ya exista una razón específica.
- **Notificaciones en la tienda pública:** Usar `notificarTienda(...)` + `<TiendaToastHost />` (diseño blanco limpio con borde izquierdo de color, sin barra de tiempo y sin fondos morados antiguos).

### Activos de Identidad Visual ERP
- **Ícono vectorial oficial (`src/components/erp/ErpAbejitaIcon.jsx`):** Reutilizar este componente SVG en 3 variantes según la superficie:
  - `magenta`: cabecera del sidebar dentro del círculo blanco limpio, favicon y acentos de marca sobre fondos claros o neutros.
  - `contorno`: estados vacíos (*empty states*), fondos claros y documentos/reportes.
  - `blanco`: superficies magenta, encabezados oscuros (`/login`) y estados de carga sobre fondo oscuro.
- **Regla de uso:** Al crear nuevos módulos, estados vacíos o pantallas de SIGE Candy, reutilizar siempre `ErpAbejitaIcon` (nunca insertar logos PNG antiguos ni emojis). Reservar la ilustración completa `public/img/abejitaCandy.png` exclusivamente para la pantalla de bienvenida `/inicio`.

### Notificaciones Corporativas (Toast Superior Derecho)
- **Estándar obligatorio en SIGE Candy:** toda acción de escritura en el ERP (alta, baja, edición, actualización, suspensión, reactivación, desbloqueo, guardado o publicación) debe confirmar su resultado exclusivamente mediante `notificarExito`, `notificarInfo`, `notificarAlerta` o `notificarError` de `src/lib/erp/notificaciones.js` (renderizadas por `<ErpToastHost />` en `layout.jsx`).
- **Diseño preservado:** conservar siempre la posición superior derecha, el formato píldora corporativo limpio en ciruela/magenta y la animación simétrica de entrada/salida, sin agregar barras de progreso, alertas `window.alert()` ni contenedores de toast paralelos por módulo.

### Alertas y Banners Internos (`<ErpAlerta />`)
- **Estándar visual:** todos los avisos, advertencias, errores en formularios y franjas informativas de SIGE Candy deben usar `<ErpAlerta variante="alerta|error|morado|exito" />` (`src/components/erp/ErpAlerta.jsx` + `.erp-soft-alert--*` en `globals.css`): sin contorno ni sombra, degradado horizontal suave hacia `transparent`, ícono circular sólido con SVG blanco y sin botón `×`.

## 7. Reglas de Seguridad y Trabajo del Agente
- **Repositorio público:** NUNCA escribir ni commitear `.env.local`, `SUPABASE_SERVICE_ROLE_KEY`, tokens PAT ni contraseñas SMTP en código o documentación.
- **Archivos grandes:** En `catalogo-admin/page.jsx`, `TiendaCandy.jsx`, `MiCuentaPanel.jsx` y `globals.css`, hacer ediciones mínimas y quirúrgicas; evitar reescribir archivos completos innecesariamente.
- **Cambios en BD:** Antes de ejecutar `DROP`, `DELETE` o `ALTER` destructivos vía MCP o SQL, mostrar el script y pedir confirmación explícita.
- **Idioma:** Responder siempre en español y mantener todos los textos de UI y mensajes de error en español de México.

## 8. Estándar Obligatorio de Documentación Profesional de Código
**REGLA PERMANENTE PARA TODOS LOS AGENTES:** Todo archivo nuevo o modificado (tanto en la Tienda en Línea como en SIGE Candy, API Routes y librerías) **DEBE** incluir documentación clara y profesional en español de México para que el equipo pueda comprender fácilmente **qué hace el código, cómo funciona y por qué está diseñado así**.

1. **Encabezado JSDoc por archivo:**
   - Si el archivo usa `'use client';`, mantener `'use client';` en la primera línea y colocar el bloque JSDoc inmediatamente debajo.
   - Incluir `@module` (ruta relativa), `@description` (propósito, alcance y relación con otros módulos), tablas de Supabase o endpoints que consume/modifica y reglas de negocio relevantes cuando aplique.
2. **Documentación JSDoc en componentes, endpoints y funciones clave:**
   - Documentar todo componente React exportado, manejador HTTP (`GET`, `POST`, `PATCH`, `PUT`, `DELETE`) y función utilitaria/de negocio con descripción clara, `@param` (tipo y significado) y `@returns`.
3. **Comentarios de intención y arquitectura (no ruido obvio):**
   - Explicar el *por qué* de decisiones importantes (ej. separación `tbl_clientes` vs. `tbl_perfiles_usuarios`, protección de `ban_duration` para personal interno, sincronización optimista de favoritos, lógica PEPS, corte 16:30, manejo de zona horaria, prevención de conflictos React/DOM).
   - Evitar comentarios redundantes que solo repitan literalmente una línea trivial (ej. no escribir `// incrementar contador`).
   - En archivos extensos (`TiendaCandy.jsx`, `MiCuentaPanel.jsx`, `catalogo-admin/page.jsx`, `metricas/page.jsx`, `globals.css`), mantener separadores claros de sección para facilitar la navegación.
4. **Actualización continua:**
   - Al modificar una función, flujo o endpoint existente, actualizar su JSDoc y comentarios asociados en el mismo cambio para evitar documentación desactualizada.
   - Si se agrega un nuevo módulo, ruta API o tabla relevante, reflejarlo también en `README.md` y en la sección 3 de este archivo (`AGENTS.md`).
   - **Nunca** escribir contraseñas, llaves API, tokens ni datos sensibles reales dentro de comentarios o documentación.

## 9. Estándar Obligatorio de Sincronización en Tiempo Real (Cero F5 — Tienda y SIGE Candy)
**REGLA PERMANENTE PARA TODOS LOS AGENTES:** **TODA** funcionalidad nueva o modificación conectada a base de datos (tanto en la **Tienda en Línea** como dentro de cualquier módulo de **SIGE Candy**: catálogo, precios, descuentos, galería de fotos, stock PEPS, banners, temporadas, **Saldo a Favor**, expediente/estatus del cliente, reglas **Candy Plus**, pedidos web, entregas QR, cotizaciones CRM, garantías 24h, facturación CFDI 4.0, usuarios, módulos dinámicos o notificaciones) **DEBE implementarse desde el inicio con sincronización automática en tiempo real sin necesidad de recargar la página (F5)**.

1. **Doble canal obligatorio en Tienda y en SIGE Candy (Multidispositivo + Mismo navegador):**
   - **Supabase Realtime (`postgres_changes`):** suscribir desde el primer día todas las pantallas afectadas (Front-Office y Back-Office) a las tablas relevantes (`tbl_productos`, `tbl_producto_imagenes`, `tbl_promociones_banners`, `tbl_temporadas`, `tbl_clientes`, `tbl_movimientos_saldo`, `tbl_config_clientes`, `tbl_pedidos`, `tbl_cotizaciones_crm`, `tbl_garantias_24h`, `tbl_facturas_clientes`, etc.) y **verificar siempre** que cada tabla esté registrada en la publicación `supabase_realtime` (`ALTER PUBLICATION supabase_realtime ADD TABLE public.<tabla>;`).
   - **`BroadcastChannel` local (`src/lib/ecommerce/notificacionesTienda.js`):** emitir el ping correspondiente tras toda operación de escritura (`publicarPingCatalogo`, `publicarPingStock`, `publicarPingCuentaCliente`, `publicarPingReabastecimiento`) y escucharlo tanto en la tienda como en los módulos internos de SIGE Candy para actualización instantánea (< 50 ms) entre pestañas del mismo navegador, complementado siempre con revalidación en `visibilitychange` y `focus`.
   - **Lecturas frescas sin bloqueos RLS:** las revalidaciones en segundo plano de tablas protegidas con RLS (`tbl_clientes`, `tbl_pedidos`, etc.) deben pasar por sus API Routes autenticadas con `cache: 'no-store'` para garantizar siempre datos reales y actualizados desde PostgreSQL.
2. **Estabilidad de UI y prevención de condiciones de carrera:**
   - Agrupar escrituras multi-fila o multi-tabla con **debounce (~180 ms)** y proteger las lecturas asíncronas con una **secuencia monotónica** para descartar respuestas atrasadas.
   - Las actualizaciones en segundo plano deben ejecutarse en **modo silencioso**: nunca mostrar loaders de pantalla completa, nunca reiniciar el scroll ni sobrescribir campos de formularios que el usuario esté editando, pero sí mantener sincronizados precios de catálogo, saldos y drawers abiertos.
3. **Caché de archivos en Storage:**
   - Al sobrescribir archivos en rutas deterministas de Supabase Storage (`upsert: true`), anexar siempre un parámetro de versión (`?v=<timestamp>`) a la URL guardada para evitar que el navegador o CDN muestre la imagen anterior en caché.