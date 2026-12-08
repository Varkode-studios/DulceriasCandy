/**
 * @module src/lib/email/correoBienvenidaCliente
 * @description Servicio de envío de correo transaccional de bienvenida para clientes recién
 * registrados en la Tienda en Línea de Dulcerías Candy. Es invocado en entorno servidor
 * (`runtime = 'nodejs'`) por `POST /api/clientes/registro`.
 *
 * Infraestructura y seguridad:
 * - Utiliza `nodemailer` contra Hostinger SMTP configurado vía variables de entorno
 *   (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`).
 * - Escapa todo contenido dinámico antes de interpolarlo en la plantilla HTML para evitar
 *   inyección HTML/XSS en clientes de correo.
 * - Falla de forma controlada (`{ enviado: false, motivo: 'smtp_no_configurado' }`) si las
 *   variables SMTP no existen, evitando bloquear el alta del cliente en desarrollo local.
 */
import nodemailer from 'nodemailer';

/**
 * Escapa caracteres especiales de HTML para insertar texto dinámico de forma segura en correos.
 *
 * @param {string} [texto=''] - Cadena de entrada potencialmente proporcionada por el usuario.
 * @returns {string} Texto seguro para interpolar en HTML.
 */
function escaparHtml(texto = '') {
  return String(texto).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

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
 * Construye el documento HTML del correo de bienvenida usando tablas con estilos en línea
 * para garantizar compatibilidad visual en Gmail, Outlook, Apple Mail y clientes móviles.
 *
 * @param {Object} datos - Datos personalizados del destinatario.
 * @param {string} datos.nombre - Nombre completo del cliente (se toma solo el primer nombre para el saludo).
 * @param {string} datos.correo - Correo electrónico registrado de la cuenta.
 * @param {string} datos.urlSitio - URL base pública de la tienda para resolver enlaces y logotipo.
 * @returns {string} Código HTML completo del correo electrónico.
 */
function construirHtmlBienvenida({ nombre, correo, urlSitio }) {
  const primerNombre = escaparHtml(String(nombre || 'Cliente').trim().split(/\s+/)[0]);
  const correoSeguro = escaparHtml(correo);
  const base = String(urlSitio || 'https://dulceriascandy.com').replace(/\/$/, '');

  const urlCatalogo = `${base}/#catalogo`;
  const urlMiCuenta = `${base}/mi-cuenta`;
  const urlPinata = `${base}/#pinata`;
  const urlLogo = `${base}/img/LOGO%20CANDY.png`;

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Bienvenido a la Familia Candy</title>
</head>
<body style="margin:0;padding:0;background-color:#F6F2FA;font-family:'Segoe UI',Arial,Helvetica,sans-serif;color:#22182C;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F6F2FA;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#FFFFFF;border-radius:16px;overflow:hidden;border:1px solid #E8DFF0;box-shadow:0 8px 24px rgba(60,16,83,0.08);">
          
          <!-- Encabezado corporativo -->
          <tr>
            <td style="background:linear-gradient(135deg,#3C1053 0%,#6E167A 65%,#EC008C 100%);padding:28px 32px;text-align:center;">
              <img src="${urlLogo}" alt="Dulcerías Candy" width="140" style="display:block;margin:0 auto 12px;max-width:140px;height:auto;border:0;" />
              <p style="margin:0;font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#FEDD00;">
                Tienda en Línea · Puebla
              </p>
              <h1 style="margin:8px 0 0;font-size:24px;line-height:1.25;font-weight:800;color:#FFFFFF;">
                ¡Bienvenido a la Familia Candy!
              </h1>
            </td>
          </tr>

          <!-- Cuerpo principal -->
          <tr>
            <td style="padding:32px 32px 24px;">
              <p style="margin:0 0 14px;font-size:16px;line-height:1.5;color:#22182C;">
                Hola <strong>${primerNombre}</strong>,
              </p>
              <p style="margin:0 0 18px;font-size:14.5px;line-height:1.65;color:#4E4658;">
                Tu cuenta en <strong>Dulcerías Candy</strong> quedó registrada y activa con el correo <strong>${correoSeguro}</strong>. Ya puedes comprar en línea, guardar tus direcciones de entrega y consultar precios actualizados y temporadas cuando quieras.
              </p>

              <!-- Botón principal -->
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px auto;">
                <tr>
                  <td align="center" style="border-radius:10px;background-color:#EC008C;">
                    <a href="${urlCatalogo}" target="_blank" style="display:inline-block;padding:13px 28px;font-size:14.5px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:10px;">
                      Explorar nuestros productos
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Beneficios de tu cuenta -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:10px;background-color:#FAF7FC;border:1px solid #ECE3F3;border-radius:12px;">
                <tr>
                  <td style="padding:18px 20px;">
                    <p style="margin:0 0 12px;font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:0.8px;color:#3C1053;">
                      Lo que puedes hacer con tu cuenta
                    </p>

                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                      <tr>
                        <td style="padding:6px 0;font-size:13.5px;line-height:1.5;color:#3B3345;">
                          <strong style="color:#3C1053;">• Pedidos y recolección QR:</strong> consulta tu historial de compras y presenta tu código QR en cualquiera de nuestras 8 sucursales de entrega en Puebla.
                        </td>
                      </tr>
                      <tr>
                        <td style="padding:6px 0;font-size:13.5px;line-height:1.5;color:#3B3345;">
                          <strong style="color:#3C1053;">• Ahorro automático:</strong> lleva 5 o más piezas del mismo producto y recibe 5% de descuento directo en esa línea, además de nuestras promociones de temporada.
                        </td>
                      </tr>
                      <tr>
                        <td style="padding:6px 0;font-size:13.5px;line-height:1.5;color:#3B3345;">
                          <strong style="color:#3C1053;">• Membresía Plus y Saldo a Favor:</strong> acumula compras para desbloquear beneficios de Miembro Plus y administra tu saldo disponible desde tu perfil.
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Accesos rápidos -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:20px;">
                <tr>
                  <td align="center" style="font-size:13px;color:#5A5363;">
                    <a href="${urlMiCuenta}" target="_blank" style="color:#3C1053;font-weight:700;text-decoration:underline;">Ir a Mi Cuenta</a>
                    &nbsp;&nbsp;·&nbsp;&nbsp;
                    <a href="${urlPinata}" target="_blank" style="color:#EC008C;font-weight:700;text-decoration:underline;">Armar Piñata o Aguinaldos</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Pie de correo -->
          <tr>
            <td style="background-color:#2C0B3E;padding:20px 32px;text-align:center;">
              <p style="margin:0 0 6px;font-size:12.5px;font-weight:700;color:#FFFFFF;">
                Dulcerías Candy · Desde 1974 endulzando Puebla
              </p>
              <p style="margin:0 0 8px;font-size:12px;color:#D8CCE2;line-height:1.5;">
                ¿Tienes dudas o necesitas cotizar mayoreo? Escríbenos por WhatsApp al <strong>221 434 9590</strong><br />
                Horario de atención: Lunes a domingo de 9:00 a 19:00 hrs.
              </p>
              <p style="margin:0;font-size:11px;color:#A998B8;">
                Este es un correo informativo enviado porque registraste tu cuenta en dulceriascandy.com.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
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