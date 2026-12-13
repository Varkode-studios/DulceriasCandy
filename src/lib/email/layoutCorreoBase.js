/**
 * @module src/lib/email/layoutCorreoBase
 * @description Helper reutilizable 100% email-safe para construir correos transaccionales
 * HTML de Dulcerías Candy (Front-Office) y SIGE Candy (Back-Office).
 *
 * Principios de compatibilidad y diseño:
 * - Usa exclusivamente tablas HTML (`role="presentation"`) y estilos CSS en línea
 *   compatibles con Gmail, Outlook (escritorio/web) y Apple Mail.
 * - Prohibido usar animaciones CSS, SVG en línea o recursos apuntando a `localhost`
 *   (la identidad en cabecera se construye con tipografía y píldoras HTML puras).
 * - Separa visualmente la marca pública (**Variante Tienda `cliente`**) del sistema
 *   interno (**Variante SIGE `interno`**) sin mezclar terminología entre ambas audiencias.
 */

/**
 * Configuraciones visuales de cabecera, acentos y pie por variante de marca.
 *
 * @type {Record<'cliente'|'interno', {
 *   insignia: string,
 *   subtituloDefault: string,
 *   fondoCabeceraSolido: string,
 *   fondoCabeceraGradiente: string,
 *   bordeInferiorCabecera: string,
 *   colorBordeSeguridad: string,
 *   firmaPie: string,
 *   notaPieDefault: string
 * }>}
 */
const VARIANTES_CORREO = {
  cliente: {
    insignia: 'DULCERÍAS CANDY',
    subtituloDefault: 'Las de la abejita · Tienda en línea',
    fondoCabeceraSolido: '#2e1038',
    fondoCabeceraGradiente: 'linear-gradient(135deg, #2e1038 0%, #6d105d 60%, #c80b78 100%)',
    bordeInferiorCabecera: 'none',
    colorBordeSeguridad: '#e6007e',
    firmaPie: 'Dulcerías Candy · Puebla, Pue.',
    notaPieDefault: 'Este es un correo automático enviado por Dulcerías Candy. Por favor no respondas a este mensaje.',
  },
  interno: {
    insignia: 'SIGE CANDY',
    subtituloDefault: 'Sistema de Gestión · Dulcerías Candy',
    fondoCabeceraSolido: '#2e1038',
    fondoCabeceraGradiente: 'linear-gradient(135deg, #2e1038 0%, #3d164c 72%, #52185c 100%)',
    bordeInferiorCabecera: '3px solid #e6007e',
    colorBordeSeguridad: '#2e1038',
    firmaPie: 'SIGE Candy · Dulcerías Candy',
    notaPieDefault: 'Correo automático de uso interno de SIGE Candy. Por favor no respondas ni reenvíes este mensaje.',
  },
};

/**
 * Escapa caracteres especiales de HTML para insertar texto dinámico de forma segura en correos
 * y prevenir inyección HTML/XSS en clientes de correo electrónico.
 *
 * @param {string} [texto=''] - Cadena de entrada potencialmente proporcionada por el usuario.
 * @returns {string} Texto seguro para interpolar dentro de HTML.
 */
export function escaparHtml(texto = '') {
  return String(texto).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

/**
 * Renderiza una dirección de correo electrónico dentro de una micro-píldora suave (`#f6f4f8`)
 * con texto en ciruela oscuro y `text-decoration: none` para evitar enlaces azules subrayados
 * automáticos en Gmail, Outlook y Apple Mail.
 *
 * @param {string} correo - Correo electrónico a mostrar.
 * @param {Object} [opciones]
 * @param {boolean} [opciones.escapar=true] - Si es `true`, escapa caracteres HTML (desactivar solo para tokens Go template).
 * @returns {string} Fragmento HTML en línea con la micro-píldora del correo.
 */
export function construirPildoraCorreo(correo, { escapar = true } = {}) {
  const valor = escapar ? escaparHtml(correo) : String(correo || '');
  return `<span style="display:inline-block;background-color:#f6f4f8;border:1px solid #ece6f2;border-radius:999px;padding:3px 11px;font-size:13.5px;font-weight:700;color:#2e1038;text-decoration:none;line-height:1.4;vertical-align:baseline;"><a style="color:#2e1038;text-decoration:none;pointer-events:none;">${valor}</a></span>`;
}

/**
 * Construye el botón principal en formato píldora (`border-radius: 999px`, `#e6007e`)
 * usando una tabla con celda `<td>` para conservar relleno y bordes en Outlook y Gmail.
 *
 * @param {Object} opciones
 * @param {string} opciones.href - URL destino del botón (debe ser HTTPS o variable de plantilla válida).
 * @param {string} opciones.texto - Etiqueta visible del botón.
 * @returns {string} Bloque HTML de tabla con el botón centrado.
 */
export function construirBotonPildora({ href, texto }) {
  const urlSegura = String(href || '').replace(/"/g, '&quot;');
  const etiquetaSegura = escaparHtml(texto);
  return `
              <table role="presentation" border="0" cellspacing="0" cellpadding="0" align="center" style="margin:26px auto 22px;">
                <tr>
                  <td align="center" bgcolor="#e6007e" style="background-color:#e6007e;border-radius:999px;">
                    <a href="${urlSegura}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:14px 30px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:14.5px;font-weight:700;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:999px;">
                      ${etiquetaSegura}
                    </a>
                  </td>
                </tr>
              </table>`;
}

/**
 * Construye el bloque de enlace de respaldo para correos con botón de acción o token,
 * permitiendo al destinatario copiar y pegar la URL manualmente si su cliente bloquea botones.
 *
 * @param {string} url - URL de respaldo completa (o token de plantilla).
 * @returns {string} Bloque HTML de tabla con caja `#faf8fc` y `word-break: break-all`.
 */
export function construirBloqueRespaldoEnlace(url) {
  const urlSegura = String(url || '').replace(/"/g, '&quot;');
  return `
              <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="margin:0 0 20px;">
                <tr>
                  <td style="padding:0 0 8px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12.5px;line-height:1.5;color:#6b5d7a;">
                    ¿El botón no funciona? Copia y pega este enlace en tu navegador:
                  </td>
                </tr>
                <tr>
                  <td bgcolor="#faf8fc" style="background-color:#faf8fc;border:1px solid #ece6f2;border-radius:12px;padding:12px 14px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12px;line-height:1.55;color:#524364;word-break:break-all;">
                    <a href="${urlSegura}" target="_blank" rel="noopener noreferrer" style="color:#6d105d;text-decoration:none;word-break:break-all;">${urlSegura}</a>
                  </td>
                </tr>
              </table>`;
}

/**
 * Construye el bloque de aviso de seguridad con fondo `#faf8fc` y borde izquierdo de `3px`
 * acorde a la variante de marca.
 *
 * @param {Object} opciones
 * @param {string} [opciones.titulo] - Encabezado breve en negrita opcional del aviso.
 * @param {string} opciones.textoHtml - Contenido HTML seguro del aviso de seguridad.
 * @param {string} [opciones.colorBorde='#e6007e'] - Color hexadecimal del borde izquierdo de `3px`.
 * @returns {string} Bloque HTML de tabla del aviso de seguridad.
 */
export function construirBloqueSeguridad({ titulo = '', textoHtml, colorBorde = '#e6007e' }) {
  const tituloHtml = titulo
    ? `<p style="margin:0 0 4px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12.5px;font-weight:700;color:#2e1038;">${escaparHtml(titulo)}</p>`
    : '';
  return `
              <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="margin:18px 0 0;">
                <tr>
                  <td bgcolor="#faf8fc" style="background-color:#faf8fc;border-left:3px solid ${colorBorde};border-radius:0 12px 12px 0;padding:13px 16px;">
                    ${tituloHtml}
                    <p style="margin:0;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12.5px;line-height:1.55;color:#5a4e68;">
                      ${textoHtml}
                    </p>
                  </td>
                </tr>
              </table>`;
}

/**
 * Construye un documento HTML completo de correo transaccional usando el layout corporativo
 * reutilizable de Dulcerías Candy / SIGE Candy.
 *
 * @param {Object} opciones - Configuración del correo a renderizar.
 * @param {'cliente'|'interno'} [opciones.variante='cliente'] - Variante visual (`cliente` Tienda o `interno` SIGE Candy).
 * @param {string} opciones.preheader - Texto breve oculto para la vista previa en bandeja de entrada.
 * @param {string} opciones.tituloDocumento - Contenido de `<title>` del documento HTML.
 * @param {string} opciones.tituloCabecera - Título principal en blanco mostrado en la cabecera.
 * @param {string} [opciones.subtituloCabecera] - Subtítulo personalizado debajo de la insignia píldora amarilla.
 * @param {string} opciones.cuerpoHtml - Bloques HTML internos del cuerpo principal (antes del botón).
 * @param {{ href: string, texto: string }} [opciones.boton] - Configuración opcional del botón píldora principal.
 * @param {string} [opciones.bloqueInferiorHtml=''] - Contenido HTML opcional debajo del botón principal (ej. lista de beneficios o accesos rápidos).
 * @param {string} [opciones.urlRespaldo] - Si se envía, inserta el bloque de enlace de respaldo copiable.
 * @param {{ titulo?: string, textoHtml: string }} [opciones.avisoSeguridad] - Bloque opcional de aviso de seguridad.
 * @param {string} [opciones.pieExtraHtml=''] - Línea informativa opcional sobre soporte/WhatsApp en el pie.
 * @param {string} [opciones.notaPie] - Nota final personalizada de correo automático.
 * @returns {string} Código HTML completo listo para enviarse por SMTP.
 */
export function construirLayoutCorreo({
  variante = 'cliente',
  preheader = '',
  tituloDocumento = 'Dulcerías Candy',
  tituloCabecera = '',
  subtituloCabecera = '',
  cuerpoHtml = '',
  boton = null,
  bloqueInferiorHtml = '',
  urlRespaldo = '',
  avisoSeguridad = null,
  pieExtraHtml = '',
  notaPie = '',
}) {
  const cfg = VARIANTES_CORREO[variante] || VARIANTES_CORREO.cliente;
  const subtitulo = escaparHtml(subtituloCabecera || cfg.subtituloDefault);
  const preheaderSeguro = escaparHtml(preheader);
  const tituloDocSeguro = escaparHtml(tituloDocumento);
  const tituloCabSeguro = escaparHtml(tituloCabecera);
  const notaPieSegura = escaparHtml(notaPie || cfg.notaPieDefault);

  const botonHtml = boton?.href && boton?.texto ? construirBotonPildora(boton) : '';
  const respaldoHtml = urlRespaldo ? construirBloqueRespaldoEnlace(urlRespaldo) : '';
  const seguridadHtml = avisoSeguridad?.textoHtml
    ? construirBloqueSeguridad({
        titulo: avisoSeguridad.titulo,
        textoHtml: avisoSeguridad.textoHtml,
        colorBorde: cfg.colorBordeSeguridad,
      })
    : '';

  const estiloBordeCabecera = cfg.bordeInferiorCabecera !== 'none'
    ? `border-bottom:${cfg.bordeInferiorCabecera};`
    : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
  <title>${tituloDocSeguro}</title>
</head>
<body style="margin:0;padding:0;background-color:#f6f4f8;font-family:'Segoe UI',Arial,Helvetica,sans-serif;color:#22182c;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <!-- Preheader oculto para vista previa limpia en bandeja de entrada -->
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
    ${preheaderSeguro}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>

  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" bgcolor="#f6f4f8" style="background-color:#f6f4f8;padding:30px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" bgcolor="#ffffff" style="max-width:560px;background-color:#ffffff;border-radius:20px;border:1px solid #ece6f2;overflow:hidden;">

          <!-- Cabecera de marca -->
          <tr>
            <td align="center" bgcolor="${cfg.fondoCabeceraSolido}" style="background-color:${cfg.fondoCabeceraSolido};background-image:${cfg.fondoCabeceraGradiente};${estiloBordeCabecera}padding:30px 30px 28px;text-align:center;">
              <table role="presentation" border="0" cellspacing="0" cellpadding="0" align="center" style="margin:0 auto 12px;">
                <tr>
                  <td align="center" bgcolor="#fedd00" style="background-color:#fedd00;border-radius:999px;padding:5px 15px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:11px;font-weight:800;letter-spacing:1.2px;text-transform:uppercase;color:#2e1038;line-height:1.2;">
                    ${cfg.insignia}
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 10px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12.5px;font-weight:600;color:#f3d8ea;letter-spacing:0.2px;line-height:1.3;">
                ${subtitulo}
              </p>
              <h1 style="margin:0;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:23px;line-height:1.25;font-weight:800;color:#ffffff;">
                ${tituloCabSeguro}
              </h1>
            </td>
          </tr>

          <!-- Cuerpo principal -->
          <tr>
            <td style="padding:32px 32px 28px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;color:#22182c;">
              ${cuerpoHtml}
              ${botonHtml}
              ${bloqueInferiorHtml}
              ${respaldoHtml}
              ${seguridadHtml}
            </td>
          </tr>

          <!-- Pie limpio -->
          <tr>
            <td align="center" bgcolor="#faf8fc" style="background-color:#faf8fc;border-top:1px solid #ece6f2;padding:22px 28px;text-align:center;">
              <p style="margin:0 0 6px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12.5px;font-weight:700;color:#2e1038;line-height:1.4;">
                ${cfg.firmaPie}
              </p>
              ${pieExtraHtml}
              <p style="margin:0;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:11.5px;line-height:1.5;color:#7a6d89;">
                ${notaPieSegura}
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
