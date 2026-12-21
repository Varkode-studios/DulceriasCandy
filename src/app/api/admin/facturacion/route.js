/**
 * @module src/app/api/admin/facturacion/route
 * @description API Route administrativa del módulo **Facturación CFDI 4.0** de **SIGE Candy**.
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Exclusiva para roles `'admin'` y `'asesor_crm'` validados en servidor contra `tbl_perfiles_usuarios`.
 *
 * Operaciones soportadas:
 * - `GET`: devuelve las últimas 300 facturas (`tbl_facturas_clientes`), los pedidos web
 *   elegibles sin factura vigente (`tbl_pedidos`) y el expediente fiscal CFDI 4.0 de sus
 *   clientes (`tbl_clientes`).
 * - `POST` (`accion: 'emitir_cfdi'`): emite un comprobante CFDI 4.0 para un pedido no cancelado,
 *   validando RFC, Razón Social, Régimen SAT, Uso CFDI y C.P. (5 dígitos), calculando Subtotal
 *   e IVA 16% sobre `total + saldo_aplicado` y guardando en `tbl_facturas_clientes`.
 * - `PATCH` (`accion: 'cancelar_cfdi'`): cancela una factura emitida registrando la clave de
 *   motivo SAT (`01`–`04`) en `tbl_bitacora_auditoria`.
 *
 * Tablas consultadas/modificadas:
 * - `tbl_facturas_clientes`, `tbl_pedidos`, `tbl_clientes`, `tbl_perfiles_usuarios`,
 *   `tbl_bitacora_auditoria`.
 */

import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ROLES_AUTORIZADOS = ['admin', 'asesor_crm'];
const MOTIVOS_SAT_VALIDOS = new Set(['01', '02', '03', '04']);

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceKey) {
    throw new Error('Faltan credenciales de Supabase en .env.local.');
  }

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function verificarOperadorFacturacion(request, supabaseAdmin) {
  const authHeader = request.headers.get('authorization');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace('Bearer ', '').trim();
    const {
      data: { user },
      error: authErr,
    } = await supabaseAdmin.auth.getUser(token);

    if (authErr || !user) {
      return { ok: false, status: 401, error: 'Sesión expirada. Inicia sesión nuevamente en SIGE Candy.' };
    }

    const { data: perfil, error: perfilErr } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario, nombre_completo, email, rol, activo')
      .eq('id_usuario', user.id)
      .maybeSingle();

    if (perfilErr || !perfil) {
      return { ok: false, status: 403, error: 'Acceso denegado: tu cuenta no pertenece al personal de SIGE Candy.' };
    }

    if (perfil.activo === false) {
      return { ok: false, status: 403, error: 'Tu cuenta corporativa se encuentra inactiva.' };
    }

    if (!ROLES_AUTORIZADOS.includes(perfil.rol)) {
      return {
        ok: false,
        status: 403,
        error: 'Acceso denegado: solo Dirección y Asesoría CRM pueden administrar Facturación CFDI 4.0.',
      };
    }

    return { ok: true, operador: perfil };
  }

  const demoEmail = request.headers.get('x-erp-demo-admin');
  const permitirDemo =
    process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEMO_ADMIN === 'true';

  if (permitirDemo && demoEmail) {
    const { data: perfilDemo } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario, nombre_completo, email, rol, activo')
      .eq('email', demoEmail.trim().toLowerCase())
      .maybeSingle();

    if (perfilDemo && perfilDemo.activo !== false && ROLES_AUTORIZADOS.includes(perfilDemo.rol)) {
      return { ok: true, operador: perfilDemo };
    }
  }

  return { ok: false, status: 401, error: 'Falta autorización corporativa de SIGE Candy.' };
}

/**
 * Genera un folio fiscal UUID en mayúsculas compatible con la convención de autofacturación.
 *
 * @returns {string} Folio fiscal tipo UUID.
 */
function generarFolioFiscal() {
  return crypto.randomUUID().toUpperCase();
}

async function registrarBitacora(supabaseAdmin, entrada) {
  try {
    await supabaseAdmin.from('tbl_bitacora_auditoria').insert([entrada]);
  } catch (err) {
    console.warn('[API Admin Facturacion] Error no bloqueante en bitácora:', err?.message);
  }
}

/* ─────────── GET: FACTURAS EMITIDAS Y PEDIDOS ELEGIBLES SIN FACTURA ─────────── */

/**
 * Devuelve facturas emitidas/canceladas, pedidos elegibles pendientes de facturar y datos fiscales.
 *
 * @param {Request} request Petición HTTP entrante.
 * @returns {Promise<NextResponse>} JSON con `{ facturas, pedidos_sin_factura, operador_rol }`.
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorFacturacion(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const [{ data: facturasRaw, error: errFact }, { data: pedidosRaw }, { data: clientesRaw }] =
      await Promise.all([
        supabaseAdmin
          .from('tbl_facturas_clientes')
          .select('*')
          .order('fecha_emision', { ascending: false })
          .limit(300),
        supabaseAdmin
          .from('tbl_pedidos')
          .select(
            'id_pedido, folio, id_cliente, cliente_nombre, cliente_correo, cliente_telefono, estado_pedido, estado_pago, metodo_pago, total, saldo_aplicado, fecha_pedido'
          )
          .neq('estado_pedido', 'cancelado')
          .order('fecha_pedido', { ascending: false })
          .limit(250),
        supabaseAdmin
          .from('tbl_clientes')
          .select(
            'id_cliente, nombre_completo, correo, telefono, rfc, razon_social, regimen_fiscal, uso_cfdi, cp_fiscal, correo_facturacion'
          )
          .limit(500),
      ]);

    if (errFact) {
      return NextResponse.json(
        { error: `No se pudieron cargar las facturas CFDI 4.0: ${errFact.message}` },
        { status: 500 }
      );
    }

    const clientesMap = new Map();
    for (const c of clientesRaw || []) {
      clientesMap.set(String(c.id_cliente), c);
    }

    const pedidosFacturadosIds = new Set(
      (facturasRaw || [])
        .filter((f) => f.estatus !== 'cancelada' && f.id_pedido)
        .map((f) => Number(f.id_pedido))
    );

    const facturas = (facturasRaw || []).map((f) => {
      const cli = clientesMap.get(String(f.id_cliente)) || null;
      return {
        ...f,
        cliente_telefono: cli?.telefono || '',
        cliente_nombre_cuenta: cli?.nombre_completo || f.razon_social,
      };
    });

    const pedidosSinFactura = (pedidosRaw || [])
      .filter((p) => !pedidosFacturadosIds.has(Number(p.id_pedido)))
      .map((p) => {
        const cli = p.id_cliente ? clientesMap.get(String(p.id_cliente)) || null : null;
        const montoTotal = Number((Number(p.total || 0) + Number(p.saldo_aplicado || 0)).toFixed(2));
        return {
          ...p,
          monto_facturable: montoTotal,
          datos_fiscales_cliente: cli
            ? {
                rfc: cli.rfc || '',
                razon_social: cli.razon_social || '',
                regimen_fiscal: cli.regimen_fiscal || '612',
                uso_cfdi: cli.uso_cfdi || 'G03',
                cp_fiscal: cli.cp_fiscal || '',
                correo_facturacion: cli.correo_facturacion || cli.correo || p.cliente_correo || '',
              }
            : null,
        };
      });

    return NextResponse.json({
      facturas,
      pedidos_sin_factura: pedidosSinFactura,
      operador_rol: auth.operador.rol,
    });
  } catch (err) {
    console.error('[API Admin Facturacion GET]:', err);
    return NextResponse.json(
      { error: err.message || 'Error interno al consultar Facturación CFDI 4.0.' },
      { status: 500 }
    );
  }
}

/* ─────────── POST: EMITIR FACTURA CFDI 4.0 ASISTIDA ─────────── */

/**
 * Emite una factura CFDI 4.0 para un pedido elegible y opcionalmente actualiza el expediente fiscal
 * del cliente en `tbl_clientes`.
 *
 * @param {Request} request Petición HTTP entrante.
 * @returns {Promise<NextResponse>} JSON con `{ factura, id_cliente, mensaje }`.
 */
export async function POST(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorFacturacion(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const body = await request.json();
    const idPedido = Number(body.id_pedido);
    const rfc = String(body.rfc || '').trim().toUpperCase();
    const razonSocial = String(body.razon_social || '').trim().toUpperCase();
    const regimenFiscal = String(body.regimen_fiscal || '').trim();
    const usoCfdi = String(body.uso_cfdi || 'G03').trim().toUpperCase();
    const cpFiscal = String(body.cp_fiscal || '').replace(/\D/g, '');
    const correoEnvio = String(body.correo_envio || '').trim().toLowerCase();
    const guardarEnPerfil = Boolean(body.guardar_en_perfil);

    if (!Number.isFinite(idPedido) || idPedido <= 0) {
      return NextResponse.json({ error: 'Selecciona un pedido válido para facturar.' }, { status: 400 });
    }
    if (!/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(rfc)) {
      return NextResponse.json({ error: 'RFC inválido. Verifica el formato SAT (12 o 13 caracteres).' }, { status: 400 });
    }
    if (razonSocial.length < 3) {
      return NextResponse.json({ error: 'Captura la Razón Social o nombre fiscal del receptor.' }, { status: 400 });
    }
    if (!regimenFiscal) {
      return NextResponse.json({ error: 'Selecciona un Régimen Fiscal SAT.' }, { status: 400 });
    }
    if (cpFiscal.length !== 5) {
      return NextResponse.json({ error: 'El Código Postal fiscal debe tener exactamente 5 dígitos.' }, { status: 400 });
    }
    if (!correoEnvio || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correoEnvio)) {
      return NextResponse.json({ error: 'Captura un correo electrónico válido para envío del CFDI.' }, { status: 400 });
    }

    const { data: pedido, error: errPed } = await supabaseAdmin
      .from('tbl_pedidos')
      .select('*')
      .eq('id_pedido', idPedido)
      .maybeSingle();

    if (errPed || !pedido) {
      return NextResponse.json({ error: 'Pedido no encontrado.' }, { status: 404 });
    }
    if (String(pedido.estado_pedido || '').toLowerCase() === 'cancelado') {
      return NextResponse.json({ error: 'No se puede facturar un pedido cancelado.' }, { status: 400 });
    }
    if (!pedido.id_cliente) {
      return NextResponse.json(
        { error: 'Este pedido no tiene un cliente web vinculado en tbl_clientes.' },
        { status: 400 }
      );
    }

    const { data: existente } = await supabaseAdmin
      .from('tbl_facturas_clientes')
      .select('id_factura, folio_fiscal')
      .eq('id_pedido', idPedido)
      .neq('estatus', 'cancelada')
      .maybeSingle();

    if (existente) {
      return NextResponse.json(
        { error: `Este pedido ya cuenta con la factura vigente ${existente.folio_fiscal}.` },
        { status: 409 }
      );
    }

    const totalFacturable = Number(
      (Number(pedido.total || 0) + Number(pedido.saldo_aplicado || 0)).toFixed(2)
    );
    const subtotal = Number((totalFacturable / 1.16).toFixed(2));
    const iva = Number((totalFacturable - subtotal).toFixed(2));
    const folioFiscal = generarFolioFiscal();

    const { data: facturaCreada, error: errIns } = await supabaseAdmin
      .from('tbl_facturas_clientes')
      .insert([
        {
          id_cliente: pedido.id_cliente,
          id_pedido: pedido.id_pedido,
          folio_pedido: pedido.folio || `#${pedido.id_pedido}`,
          folio_fiscal: folioFiscal,
          rfc,
          razon_social: razonSocial,
          regimen_fiscal: regimenFiscal,
          uso_cfdi: usoCfdi,
          cp_fiscal: cpFiscal,
          correo_envio: correoEnvio,
          subtotal,
          iva,
          total: totalFacturable,
          estatus: 'emitida',
        },
      ])
      .select('*')
      .single();

    if (errIns) {
      return NextResponse.json({ error: errIns.message }, { status: 500 });
    }

    if (guardarEnPerfil) {
      await supabaseAdmin
        .from('tbl_clientes')
        .update({
          rfc,
          razon_social: razonSocial,
          regimen_fiscal: regimenFiscal,
          uso_cfdi: usoCfdi,
          cp_fiscal: cpFiscal,
          correo_facturacion: correoEnvio,
        })
        .eq('id_cliente', pedido.id_cliente);
    }

    await registrarBitacora(supabaseAdmin, {
      usuario_operador: `${auth.operador.nombre_completo} (${auth.operador.rol})`,
      modulo_afectado: 'Facturación CFDI 4.0',
      accion_realizada: 'EMITIR_CFDI',
      registro_id: folioFiscal,
      descripcion_cambio: `Emitió CFDI 4.0 para pedido ${pedido.folio} · RFC ${rfc} · Total $${totalFacturable.toFixed(2)} MXN.`,
    });

    return NextResponse.json(
      {
        factura: facturaCreada,
        id_cliente: pedido.id_cliente,
        mensaje: `Factura CFDI 4.0 emitida (${folioFiscal.slice(0, 13)}…) para el pedido ${pedido.folio}.`,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error('[API Admin Facturacion POST]:', err);
    return NextResponse.json(
      { error: err.message || 'No se pudo emitir la factura CFDI 4.0.' },
      { status: 500 }
    );
  }
}

/* ─────────── PATCH: CANCELACIÓN FISCAL CONTROLADA (SAT 01-04) ─────────── */

/**
 * Cancela una factura CFDI 4.0 emitida registrando la clave de motivo SAT y dejando auditoría.
 *
 * @param {Request} request Petición HTTP entrante.
 * @returns {Promise<NextResponse>} JSON con `{ ok, id_cliente, mensaje }`.
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorFacturacion(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const body = await request.json();
    const accion = String(body.accion || '').trim();
    const idFactura = Number(body.id_factura);

    if (accion !== 'cancelar_cfdi' || !Number.isFinite(idFactura) || idFactura <= 0) {
      return NextResponse.json({ error: 'Solicitud de cancelación fiscal inválida.' }, { status: 400 });
    }

    const motivoSat = String(body.motivo_sat || '02').trim();
    if (!MOTIVOS_SAT_VALIDOS.has(motivoSat)) {
      return NextResponse.json({ error: 'Selecciona un motivo de cancelación SAT válido (01 a 04).' }, { status: 400 });
    }

    const { data: factura, error: errFact } = await supabaseAdmin
      .from('tbl_facturas_clientes')
      .select('*')
      .eq('id_factura', idFactura)
      .maybeSingle();

    if (errFact || !factura) {
      return NextResponse.json({ error: 'Factura no encontrada.' }, { status: 404 });
    }

    if (factura.estatus === 'cancelada') {
      return NextResponse.json({ error: 'Esta factura ya fue cancelada.' }, { status: 400 });
    }

    const { error: errUpd } = await supabaseAdmin
      .from('tbl_facturas_clientes')
      .update({ estatus: 'cancelada' })
      .eq('id_factura', idFactura);

    if (errUpd) {
      return NextResponse.json({ error: errUpd.message }, { status: 500 });
    }

    await registrarBitacora(supabaseAdmin, {
      usuario_operador: `${auth.operador.nombre_completo} (${auth.operador.rol})`,
      modulo_afectado: 'Facturación CFDI 4.0',
      accion_realizada: 'CANCELAR_CFDI',
      registro_id: factura.folio_fiscal,
      descripcion_cambio: `Canceló CFDI 4.0 del pedido ${factura.folio_pedido} (RFC ${factura.rfc}) · Motivo SAT clave ${motivoSat}.`,
    });

    return NextResponse.json({
      ok: true,
      id_cliente: factura.id_cliente,
      mensaje: `Factura ${factura.folio_fiscal.slice(0, 13)}… cancelada (Motivo SAT ${motivoSat}). El pedido volvió a quedar elegible para re-facturar.`,
    });
  } catch (err) {
    console.error('[API Admin Facturacion PATCH]:', err);
    return NextResponse.json(
      { error: err.message || 'No se pudo cancelar la factura.' },
      { status: 500 }
    );
  }
}
