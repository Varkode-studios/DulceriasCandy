/**
 * @module src/lib/email/correoBienvenidaCliente
 * @description Servicio de envío de correo transaccional de bienvenida para clientes recién
 * registrados en la Tienda en Línea de Dulcerías Candy. Es invocado en entorno servidor
 * (`runtime = 'nodejs'`) por `POST /api/clientes/registro`.
 *
 * Infraestructura y seguridad:
 * - Utiliza `nodemailer` contra Hostinger SMTP configurado vía variables de entorno
 *   (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`).
 * - Reutiliza `construirLayoutCorreo` (`src/lib/email/layoutCorreoBase.js`) en Variante Tienda
 *   (`cliente`), garantizando compatibilidad en Gmail, Outlook y Apple Mail sin dependencias
 *   de `localhost` ni SVG en línea.
 * - Escapa todo contenido dinámico antes de interpolarlo en la plantilla HTML para evitar
 *   inyección HTML/XSS en clientes de correo.
 * - Falla de forma controlada (`{ enviado: false, motivo: 'smtp_no_configurado' }`) si las
 *   variables SMTP no existen, evitando bloquear el alta del cliente en desarrollo local.
 */
import nodemailer from 'nodemailer';
import {
  construirLayoutCorreo,
  construirPildoraCorreo,
  escaparHtml,
} from '@/lib/email/layoutCorreoBase';

/**
 * Crea el transporte SMTP de Nodemailer a partir de las variables de entorno del servidor.
 *
 * @returns {import('nodemailer').Transporter|null} Instancia lista para enviar correos, o `null` si faltan credenciales SMTP.
 */
function obtenerTransporteSmtp() {
  const host = (process.env.SMTP_HOST || 'smtp.hostinger.com').trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;

  if (!user || !pass) {
    return null;
  }

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

/**
 * Construye el documento HTML del correo de bienvenida usando el layout base de la Tienda en Línea
 * (Variante `cliente`), 100% basado en tablas y estilos en línea compatibles con Gmail, Outlook y Apple Mail.
 *
 * @param {Object} datos - Datos personalizados del destinatario.
 * @param {string} datos.nombre - Nombre completo del cliente (se toma solo el primer nombre para el saludo).
 * @param {string} datos.correo - Correo electrónico registrado de la cuenta.
 * @param {string} datos.urlSitio - URL base pública de la tienda para resolver los enlaces de navegación.
 * @returns {string} Código HTML completo del correo electrónico.
 */
function construirHtmlBienvenida({ nombre, correo, urlSitio }) {
  const primerNombre = escaparHtml(String(nombre || 'Cliente').trim().split(/\s+/)[0]);
  const correoPildora = construirPildoraCorreo(correo);
  const base = String(urlSitio || 'https://dulceriascandy.com').replace(/\/$/, '');

  const urlCatalogo = `${base}/#catalogo`;
  const urlMiCuenta = `${base}/mi-cuenta`;
  const urlPinata = `${base}/#pinata`;

  const cuerpoHtml = `
              <p style="margin:0 0 12px;font-size:16px;line-height:1.5;color:#22182c;">
                Hola <strong>${primerNombre}</strong>,
              </p>
              <p style="margin:0 0 16px;font-size:14.5px;line-height:1.65;color:#4f465b;">
                Tu cuenta en <strong>Dulcerías Candy</strong> ya quedó registrada y activa con el correo ${correoPildora}. Ya puedes hacer tus pedidos en línea, guardar tus dulces favoritos y administrar tus compras cuando quieras.
              </p>`;

  const bloqueBeneficios = `
              <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" bgcolor="#faf8fc" style="margin:6px 0 20px;background-color:#faf8fc;border:1px solid #ece6f2;border-radius:14px;">
                <tr>
                  <td style="padding:18px 20px;">
                    <p style="margin:0 0 12px;font-size:11.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.9px;color:#2e1038;">
                      Beneficios de tu cuenta
                    </p>
                    <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0">
                      <tr>
                        <td width="24" valign="top" style="padding:5px 0;font-size:13px;font-weight:800;color:#e6007e;">&#10003;</td>
                        <td style="padding:5px 0;font-size:13.5px;line-height:1.5;color:#3d3448;">
                          <strong style="color:#2e1038;">5% de descuento automático</strong> al llevar 5 o más piezas del mismo producto.
                        </td>
                      </tr>
                      <tr>
                        <td width="24" valign="top" style="padding:5px 0;font-size:13px;font-weight:800;color:#e6007e;">&#10003;</td>
                        <td style="padding:5px 0;font-size:13.5px;line-height:1.5;color:#3d3448;">
                          <strong style="color:#2e1038;">Recolección sin costo</strong> en 8 sucursales de Puebla y seguimiento de tus pedidos en línea.
                        </td>
                      </tr>
                      <tr>
                        <td width="24" valign="top" style="padding:5px 0;font-size:13px;font-weight:800;color:#e6007e;">&#10003;</td>
                        <td style="padding:5px 0;font-size:13.5px;line-height:1.5;color:#3d3448;">
                          <strong style="color:#2e1038;">Membresía Candy Plus y autofacturación CFDI 4.0</strong> disponibles desde <em>Mi cuenta</em>.
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="center" style="font-size:13px;line-height:1.5;color:#6b5d7a;">
                    <a href="${urlMiCuenta}" target="_blank" rel="noopener noreferrer" style="color:#2e1038;font-weight:700;text-decoration:none;">Ir a Mi cuenta</a>
                    &nbsp;&nbsp;&middot;&nbsp;&nbsp;
                    <a href="${urlPinata}" target="_blank" rel="noopener noreferrer" style="color:#e6007e;font-weight:700;text-decoration:none;">Llenar Piñata</a>
                  </td>
                </tr>
              </table>`;

  const pieExtraHtml = `
              <p style="margin:0 0 8px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#5a4e68;">
                ¿Tienes dudas o necesitas cotizar mayoreo? Escríbenos por WhatsApp al <strong style="color:#2e1038;">221 434 9590</strong><br />
                Horario de atención: Lunes a domingo de 9:00 a 19:00 hrs.
              </p>`;

  return construirLayoutCorreo({
    variante: 'cliente',
    preheader: 'Tu cuenta en Dulcerías Candy ya está lista. Disfruta 5% desde 5 piezas, recolección gratis y Candy Plus.',
    tituloDocumento: '¡Bienvenido a la Familia Candy!',
    tituloCabecera: '¡Bienvenido a la Familia Candy!',
    cuerpoHtml,
    boton: {
      href: urlCatalogo,
      texto: 'Explorar nuestros productos',
    },
    bloqueInferiorHtml: bloqueBeneficios,
    avisoSeguridad: null,
    pieExtraHtml,
    notaPie: 'Recibiste este correo automático porque registraste tu cuenta en Dulcerías Candy.',
  });
}

/**
 * Envía el correo corporativo de bienvenida al cliente recién registrado en Dulcerías Candy,
 * incluyendo versión HTML y respaldo en texto plano para clientes sin soporte HTML.
 *
 * @param {Object} datos - Información del destinatario y origen del sitio.
 * @param {string} datos.nombre - Nombre completo del cliente.
 * @param {string} datos.correo - Correo electrónico destino.
 * @param {string} [datos.urlSitio] - Origen base de la aplicación (respaldo: `NEXT_PUBLIC_SITE_URL` o dominio oficial).
 * @returns {Promise<{ enviado: boolean, motivo?: string }>} Resultado del intento de envío.
 */
export async function enviarCorreoBienvenidaCliente({ nombre, correo, urlSitio }) {
  const transporter = obtenerTransporteSmtp();

  if (!transporter) {
    console.warn('[Correo Bienvenida] Variables SMTP_USER o SMTP_PASS no configuradas en .env.local.');
    return { enviado: false, motivo: 'smtp_no_configurado' };
  }

  const remitente = process.env.SMTP_USER.trim();
  const base = String(urlSitio || process.env.NEXT_PUBLIC_SITE_URL || 'https://dulceriascandy.com').replace(/\/$/, '');

  const html = construirHtmlBienvenida({ nombre, correo, urlSitio: base });
  const textoPlano = [
    `¡Hola ${nombre}!`,
    '',
    '¡Bienvenido a la Familia Candy!',
    `Tu cuenta en Dulcerías Candy ya está activa con el correo ${correo}.`,
    'Mantente al pendiente de nuestras actualizaciones de precios, novedades y temporadas.',
    '',
    `Explora nuestros productos: ${base}/#catalogo`,
    `Consulta tu perfil y pedidos: ${base}/mi-cuenta`,
    '',
    'WhatsApp de atención: 221 434 9590 (Lunes a domingo de 9:00 a 19:00 hrs).',
  ].join('\n');

  await transporter.sendMail({
    from: `"Dulcerías Candy" <${remitente}>`,
    to: correo,
    subject: '¡Bienvenido a la Familia Candy! Tu cuenta ya está lista',
    text: textoPlano,
    html,
  });

  return { enviado: true };
}