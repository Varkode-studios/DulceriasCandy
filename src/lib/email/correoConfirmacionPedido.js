/**
 * @module src/lib/email/correoConfirmacionPedido
 * @description Servicio transaccional de correo de confirmación de pedido con **Folio Único**
 * y **Código QR embebido** (`RN_S10`) para la Tienda en Línea de Dulcerías Candy.
 *
 * Infraestructura y compatibilidad:
 * - Reutiliza `construirLayoutCorreo` (`src/lib/email/layoutCorreoBase.js`) en Variante Tienda
 *   (`cliente`), 100% basado en tablas y estilos en línea compatibles con Gmail, Outlook y Apple Mail.
 * - Genera la imagen PNG del Código QR en memoria con `qrcode.toBuffer(...)` y la adjunta como
 *   recurso CID (`cid:qr-pedido-candy`), garantizando visualización confiable sin bloqueos externos.
 * - Falla de forma controlada (`{ enviado: false }`) si no hay credenciales SMTP o hay timeout,
 *   sin bloquear jamás la confirmación de la compra en `/api/checkout`.
 */

import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import {
  construirLayoutCorreo,
  escaparHtml,
} from '@/lib/email/layoutCorreoBase';

const METODO_LABEL = {
  tarjeta: 'Tarjeta bancaria',
  spei: 'Transferencia SPEI',
  efectivo: 'Efectivo en sucursal',
  saldo_a_favor: 'Saldo a Favor',
};

function dineroMX(n) {
  return (
    '$' +
    Number(n || 0).toLocaleString('es-MX', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

/**
 * Crea el transporte SMTP de Nodemailer a partir de las variables de entorno del servidor.
 *
 * @returns {import('nodemailer').Transporter|null} Transporte listo o `null` si faltan credenciales.
 */
function obtenerTransporteSmtp() {
  const host = (process.env.SMTP_HOST || 'smtp.hostinger.com').trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;

  if (!user || !pass) return null;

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
 * Envía el correo transaccional de confirmación de pedido (`RN_S10`) con Folio Único,
 * resumen de artículos, turno de corte 4:30 PM (`RN_S12`) y Código QR embebido (Click & Collect).
 *
 * @param {Object} datos Información del pedido recién registrado.
 * @param {string} datos.correo Correo destinatario del comprador.
 * @param {string} datos.nombre Nombre completo del comprador.
 * @param {string} datos.folio Folio único del pedido (`CND-...`).
 * @param {string} [datos.codigoQr] Código oficial de recolección Click & Collect (`QR-CND-...`).
 * @param {'sucursal'|'domicilio'} datos.tipoEntrega Modalidad de entrega.
 * @param {string} [datos.sucursal] Nombre de la sucursal de recolección.
 * @param {string} [datos.direccionTexto] Dirección formateada para envíos a domicilio.
 * @param {'mismo_dia'|'siguiente_dia'} datos.turnoSurtido Turno asignado por corte 16:30 hrs.
 * @param {string} datos.metodoFinal Método de pago aplicado.
 * @param {number} datos.totalPagado Importe cubierto por método de pago.
 * @param {number} [datos.saldoAplicado=0] Saldo a Favor descontado en el pedido.
 * @param {Array<{ nombre_producto: string, cantidad: number, presentacion?: string, subtotal_linea: number }>} [datos.items=[]] Partidas del pedido.
 * @param {string} [datos.urlSitio] URL pública de la tienda.
 * @returns {Promise<{ enviado: boolean, motivo?: string }>} Resultado del envío.
 */
export async function enviarCorreoConfirmacionPedido({
  correo,
  nombre,
  folio,
  codigoQr = '',
  tipoEntrega = 'domicilio',
  sucursal = '',
  direccionTexto = '',
  turnoSurtido = 'mismo_dia',
  metodoFinal = 'tarjeta',
  totalPagado = 0,
  saldoAplicado = 0,
  items = [],
  urlSitio = '',
}) {
  try {
    const destinatario = String(correo || '').trim();
    if (!destinatario) return { enviado: false, motivo: 'sin_destinatario' };

    const transporter = obtenerTransporteSmtp();
    if (!transporter) {
      return { enviado: false, motivo: 'smtp_no_configurado' };
    }

    const remitente = process.env.SMTP_USER.trim();
    const primerNombre = String(nombre || 'Cliente').trim().split(/\s+/)[0] || 'Cliente';
    const baseUrl = String(
      urlSitio || process.env.NEXT_PUBLIC_SITE_URL || 'https://dulceriascandy.com'
    ).replace(/\/$/, '');

    const esSucursal = tipoEntrega === 'sucursal';
    const attachments = [];
    let bloqueQrHtml = '';

    if (esSucursal && codigoQr) {
      try {
        const pngBuffer = await QRCode.toBuffer(codigoQr, {
          width: 210,
          margin: 1,
          color: { dark: '#2E1038', light: '#FFFFFF' },
        });
        attachments.push({
          filename: `${folio}-qr.png`,
          content: pngBuffer,
          cid: 'qr-pedido-candy',
          contentType: 'image/png',
        });

        bloqueQrHtml = `
          <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="margin:18px 0;">
            <tr>
              <td align="center" bgcolor="#faf8fc" style="background-color:#faf8fc;border:1px solid #e7ddf0;border-radius:14px;padding:18px 16px;">
                <p style="margin:0 0 10px;font-family:'Segoe UI',Arial,sans-serif;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#6d105d;">
                  Tu Código QR Click &amp; Collect
                </p>
                <img src="cid:qr-pedido-candy" width="180" height="180" alt="Código QR ${escaparHtml(codigoQr)}" style="display:block;border-radius:10px;border:1px solid #ece6f2;background:#ffffff;padding:6px;" />
                <p style="margin:10px 0 0;font-family:Consolas,Monaco,monospace;font-size:13px;font-weight:700;color:#2e1038;">
                  ${escaparHtml(codigoQr)}
                </p>
                <p style="margin:6px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:12px;color:#5a4e68;">
                  Preséntalo en <b>${escaparHtml(sucursal || 'tu sucursal seleccionada')}</b> junto con tu folio al recoger tu pedido.
                </p>
              </td>
            </tr>
          </table>`;
      } catch (errQr) {
        console.warn('[Correo Pedido] No se pudo generar PNG del QR:', errQr?.message);
      }
    }

    const filasItems = (items || [])
      .slice(0, 20)
      .map(
        (it) => `
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #f0eaf6;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;color:#2e1038;">
              <b>${Number(it.cantidad || 1)} ×</b> ${escaparHtml(it.nombre_producto || 'Producto')}
              ${it.presentacion ? `<br/><span style="font-size:11.5px;color:#6b5d7a;">${escaparHtml(it.presentacion)}</span>` : ''}
            </td>
            <td align="right" style="padding:8px 0;border-bottom:1px solid #f0eaf6;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;font-weight:700;color:#2e1038;white-space:nowrap;">
              ${escaparHtml(dineroMX(it.subtotal_linea))}
            </td>
          </tr>`
      )
      .join('');

    const totalCubierto = Number((Number(totalPagado || 0) + Number(saldoAplicado || 0)).toFixed(2));
    const textoEntrega = esSucursal
      ? `Recolección sin costo en <b>${escaparHtml(sucursal || 'Sucursal autorizada')}</b>`
      : `Envío a domicilio: <b>${escaparHtml(direccionTexto || 'Puebla, Pue.')}</b>`;
    const textoCorte =
      turnoSurtido === 'siguiente_dia'
        ? 'Pedido recibido después del corte de las <b>4:30 PM</b>: se surtirá a primera hora del <b>siguiente día hábil</b>.'
        : 'Pedido recibido antes del corte de las <b>4:30 PM</b>: ya está programado en el surtido de hoy.';

    const cuerpoHtml = `
      <p style="margin:0 0 14px;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.55;color:#2e1038;">
        ¡Hola <b>${escaparHtml(primerNombre)}</b>! Recibimos correctamente tu pedido en <b>Dulcerías Candy</b>.
      </p>

      <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="margin:0 0 16px;">
        <tr>
          <td bgcolor="#f6f2fa" style="background-color:#f6f2fa;border:1px solid #e7ddf0;border-radius:12px;padding:14px 16px;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;line-height:1.6;color:#2e1038;">
            <div><b>Folio único:</b> <span style="font-family:Consolas,Monaco,monospace;font-weight:800;color:#c80b78;">${escaparHtml(folio)}</span></div>
            <div><b>Entrega:</b> ${textoEntrega}</div>
            <div><b>Método de pago:</b> ${escaparHtml(METODO_LABEL[metodoFinal] || metodoFinal)}</div>
            <div><b>Corte operativo:</b> ${textoCorte}</div>
          </td>
        </tr>
      </table>

      ${bloqueQrHtml}

      ${
        filasItems
          ? `<table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="margin:0 0 14px;">
              <tr>
                <td colspan="2" style="padding:0 0 6px;font-family:'Segoe UI',Arial,sans-serif;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#6b5d7a;">
                  Resumen de tu pedido
                </td>
              </tr>
              ${filasItems}
              ${
                Number(saldoAplicado || 0) > 0
                  ? `<tr>
                      <td style="padding:8px 0 4px;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;color:#047857;font-weight:700;">Saldo a Favor aplicado</td>
                      <td align="right" style="padding:8px 0 4px;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;color:#047857;font-weight:700;">-${escaparHtml(dineroMX(saldoAplicado))}</td>
                    </tr>`
                  : ''
              }
              <tr>
                <td style="padding:10px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;font-weight:800;color:#2e1038;">Total del pedido</td>
                <td align="right" style="padding:10px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:16px;font-weight:800;color:#c80b78;">${escaparHtml(dineroMX(totalCubierto))}</td>
              </tr>
            </table>`
          : ''
      }`;

    const html = construirLayoutCorreo({
      variante: 'cliente',
      preheader: `Confirmación de pedido ${folio} en Dulcerías Candy`,
      tituloDocumento: `Pedido confirmado ${folio} · Dulcerías Candy`,
      tituloCabecera: `¡Pedido confirmado ${folio}!`,
      cuerpoHtml,
      boton: {
        href: `${baseUrl}/mi-cuenta?tab=pedidos`,
        texto: 'Ver pedido, QR y autofacturación',
      },
      avisoSeguridad: {
        titulo: 'Garantías 24h y política de cambios',
        textoHtml:
          'Si algún dulce llega dañado o incompleto, repórtalo con fotografía dentro de las primeras <b>24 horas naturales</b> posteriores a la entrega. Conforme a nuestra política vigente, no realizamos reembolsos en efectivo; otorgamos reposición idéntica o abono inmediato a tu <b>Saldo a Favor</b>.',
      },
    });

    await transporter.sendMail({
      from: `"Dulcerías Candy" <${remitente}>`,
      to: destinatario,
      subject: `Pedido confirmado ${folio} · Dulcerías Candy`,
      html,
      attachments,
    });

    return { enviado: true };
  } catch (err) {
    console.warn('[Correo Pedido] Error no bloqueante al enviar correo:', err?.message || err);
    return { enviado: false, motivo: err?.message || 'error_envio' };
  }
}
