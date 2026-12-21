/**
 * @module src/app/api/admin/pedidos/route
 * @description API Route administrativa del módulo **Pedidos y Pagos Web** de **SIGE Candy**
 * (`CUB_03` / `RN_03_03`).
 *
 * Control de acceso RBAC (`RN_S01`):
 * - Exclusiva para roles `'admin'` y `'asesor_crm'` validados en servidor contra `tbl_perfiles_usuarios`.
 *
 * Operaciones soportadas:
 * - `GET`: devuelve los últimos 300 pedidos web (`tbl_pedidos`, domicilio y Click & Collect)
 *   enriquecidos con partidas (`tbl_detalle_pedidos`) y referencia de factura CFDI 4.0 vigente
 *   (`tbl_facturas_clientes`).
 * - `PATCH`:
 *   - `accion: 'confirmar_pago'`: marca un pedido SPEI/Efectivo como `pagado`.
 *   - `accion: 'cambiar_estado'`: actualiza `estado_pedido` (`recibido`, `en_surtido`,
 *     `listo_recoger`, `entregado`) registrando marcas de tiempo de entrega cuando aplica.
 *   - `accion: 'cancelar_con_saldo'`: cancela el pedido bajo **política cero efectivo (`RN_03_03`)**,
 *     abonando automáticamente el importe cubierto al `saldo_a_favor` del cliente en `tbl_clientes`
 *     y dejando rastro auditable en `tbl_movimientos_saldo` y `tbl_bitacora_auditoria`.
 *
 * Tablas consultadas/modificadas:
 * - `tbl_pedidos`, `tbl_detalle_pedidos`, `tbl_facturas_clientes`, `tbl_clientes`,
 *   `tbl_movimientos_saldo`, `tbl_perfiles_usuarios`, `tbl_bitacora_auditoria`.
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ROLES_AUTORIZADOS = ['admin', 'asesor_crm'];
const ESTADOS_VALIDOS = ['recibido', 'en_surtido', 'listo_recoger', 'entregado'];

/**
 * Crea cliente Supabase privilegiado con `SUPABASE_SERVICE_ROLE_KEY`.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente administrativo.
 */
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

/**
 * Verifica que la petición proviene de un colaborador activo de SIGE Candy con rol `admin` o `asesor_crm`.
 *
 * @param {Request} request Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @returns {Promise<{ ok: boolean, operador?: Object, status?: number, error?: string }>} Resultado RBAC.
 */
async function verificarOperadorPedidos(request, supabaseAdmin) {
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
        error: 'Acceso denegado: solo Dirección y Asesoría CRM pueden gestionar Pedidos y Pagos Web.',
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
 * Registra un evento en `tbl_bitacora_auditoria` de forma segura.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin Cliente Service Role.
 * @param {Object} entrada Campos de bitácora.
 * @returns {Promise<void>}
 */
async function registrarBitacora(supabaseAdmin, entrada) {
  try {
    await supabaseAdmin.from('tbl_bitacora_auditoria').insert([entrada]);
  } catch (err) {
    console.warn('[API Admin Pedidos] Error no bloqueante en bitácora:', err?.message);
  }
}

/* ─────────── GET: LISTADO DE PEDIDOS Y PAGOS WEB ─────────── */

/**
 * Devuelve la bandeja completa de pedidos web enriquecida con partidas y estado de facturación CFDI 4.0.
 *
 * @param {Request} request Petición HTTP entrante.
 * @returns {Promise<NextResponse>} JSON con `{ pedidos, operador_rol }`.
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorPedidos(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { data: pedidosRaw, error: errPed } = await supabaseAdmin
      .from('tbl_pedidos')
      .select('*')
      .order('fecha_pedido', { ascending: false })
      .limit(300);

    if (errPed) {
      return NextResponse.json(
        { error: `No se pudieron cargar los pedidos web: ${errPed.message}` },
        { status: 500 }
      );
    }

    const pedidosLista = pedidosRaw || [];
    const idsPedidos = pedidosLista.map((p) => p.id_pedido);

    const detallesPorPedido = {};
    const facturaPorPedido = {};

    if (idsPedidos.length > 0) {
      const [{ data: dets }, { data: facts }] = await Promise.all([
        supabaseAdmin.from('tbl_detalle_pedidos').select('*').in('id_pedido', idsPedidos),
        supabaseAdmin
          .from('tbl_facturas_clientes')
          .select('id_factura, id_pedido, folio_fiscal, estatus')
          .in('id_pedido', idsPedidos)
          .neq('estatus', 'cancelada'),
      ]);

      for (const d of dets || []) {
        if (!detallesPorPedido[d.id_pedido]) detallesPorPedido[d.id_pedido] = [];
        detallesPorPedido[d.id_pedido].push(d);
      }

      for (const f of facts || []) {
        if (f.id_pedido) facturaPorPedido[f.id_pedido] = f;
      }
    }

    const pedidos = pedidosLista.map((p) => {
      const items = detallesPorPedido[p.id_pedido] || [];
      const totalPiezas = items.reduce((acc, it) => acc + Number(it.cantidad || 0), 0);
      const montoTotalCubierto = Number(
        (Number(p.total || 0) + Number(p.saldo_aplicado || 0)).toFixed(2)
      );

      return {
        ...p,
        items,
        total_piezas: totalPiezas,
        monto_total_cubierto: montoTotalCubierto,
        factura_vigente: facturaPorPedido[p.id_pedido] || null,
      };
    });

    return NextResponse.json({
      pedidos,
      operador_rol: auth.operador.rol,
    });
  } catch (err) {
    console.error('[API Admin Pedidos GET]:', err);
    return NextResponse.json(
      { error: err.message || 'Error interno al consultar Pedidos y Pagos Web.' },
      { status: 500 }
    );
  }
}

/* ─────────── PATCH: CONFIRMAR PAGO, CAMBIAR ESTADO O CANCELAR CON SALDO ─────────── */

/**
 * Ejecuta transiciones controladas sobre un pedido web (`confirmar_pago`, `cambiar_estado`
 * o `cancelar_con_saldo` bajo política cero efectivo `RN_03_03`).
 *
 * @param {Request} request Petición HTTP entrante.
 * @returns {Promise<NextResponse>} JSON con resultado, `id_cliente` y `saldo_abonado`.
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await verificarOperadorPedidos(request, supabaseAdmin);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const body = await request.json();
    const accion = String(body.accion || '').trim();
    const idPedido = Number(body.id_pedido);

    if (!Number.isFinite(idPedido) || idPedido <= 0) {
      return NextResponse.json({ error: 'Identificador de pedido inválido.' }, { status: 400 });
    }

    const { data: pedido, error: errPed } = await supabaseAdmin
      .from('tbl_pedidos')
      .select('*')
      .eq('id_pedido', idPedido)
      .maybeSingle();

    if (errPed || !pedido) {
      return NextResponse.json({ error: 'Pedido no encontrado.' }, { status: 404 });
    }

    /* ── ACCIÓN 1: CONFIRMAR PAGO RECIBIDO (SPEI / EFECTIVO) ── */
    if (accion === 'confirmar_pago') {
      if (pedido.estado_pedido === 'cancelado') {
        return NextResponse.json(
          { error: 'No es posible confirmar el pago de un pedido cancelado.' },
          { status: 400 }
        );
      }
      if (pedido.estado_pago === 'pagado') {
        return NextResponse.json({
          ok: true,
          id_cliente: pedido.id_cliente,
          mensaje: `El pedido ${pedido.folio} ya tenía su pago confirmado.`,
        });
      }

      const { error: errUpd } = await supabaseAdmin
        .from('tbl_pedidos')
        .update({ estado_pago: 'pagado' })
        .eq('id_pedido', idPedido);

      if (errUpd) {
        return NextResponse.json({ error: errUpd.message }, { status: 500 });
      }

      await registrarBitacora(supabaseAdmin, {
        usuario_operador: `${auth.operador.nombre_completo} (${auth.operador.rol})`,
        modulo_afectado: 'Pedidos y Pagos Web',
        accion_realizada: 'CONFIRMAR_PAGO',
        registro_id: pedido.folio,
        descripcion_cambio: `Confirmó pago (${pedido.metodo_pago}) por $${Number(pedido.total || 0).toFixed(2)} MXN.`,
      });

      return NextResponse.json({
        ok: true,
        id_cliente: pedido.id_cliente,
        mensaje: `Pago confirmado para el pedido ${pedido.folio}.`,
      });
    }

    /* ── ACCIÓN 2: CAMBIAR ESTADO OPERATIVO ── */
    if (accion === 'cambiar_estado') {
      const nuevoEstado = String(body.estado_pedido || '').trim();
      if (!ESTADOS_VALIDOS.includes(nuevoEstado)) {
        return NextResponse.json({ error: 'Estado operativo no válido.' }, { status: 400 });
      }
      if (pedido.estado_pedido === 'cancelado') {
        return NextResponse.json(
          { error: 'Un pedido cancelado no puede reactivarse desde este flujo.' },
          { status: 400 }
        );
      }

      const ahoraIso = new Date().toISOString();
      const updateData = { estado_pedido: nuevoEstado };
      if (nuevoEstado === 'listo_recoger' && !pedido.fecha_recepcion_sucursal) {
        updateData.fecha_recepcion_sucursal = ahoraIso;
      }
      if (nuevoEstado === 'entregado') {
        updateData.fecha_entrega = ahoraIso;
        updateData.entregado_por = auth.operador.nombre_completo;
        if (!pedido.recibido_por_nombre) {
          updateData.recibido_por_nombre = pedido.cliente_nombre;
        }
      }
      if (typeof body.observaciones_entrega === 'string' && body.observaciones_entrega.trim()) {
        updateData.observaciones_entrega = body.observaciones_entrega.trim();
      }

      const { error: errUpd } = await supabaseAdmin
        .from('tbl_pedidos')
        .update(updateData)
        .eq('id_pedido', idPedido);

      if (errUpd) {
        return NextResponse.json({ error: errUpd.message }, { status: 500 });
      }

      await registrarBitacora(supabaseAdmin, {
        usuario_operador: `${auth.operador.nombre_completo} (${auth.operador.rol})`,
        modulo_afectado: 'Pedidos y Pagos Web',
        accion_realizada: 'CAMBIO_ESTADO_PEDIDO',
        registro_id: pedido.folio,
        descripcion_cambio: `Actualizó estado de "${pedido.estado_pedido}" a "${nuevoEstado}".`,
      });

      return NextResponse.json({
        ok: true,
        id_cliente: pedido.id_cliente,
        mensaje: `Pedido ${pedido.folio} actualizado a "${nuevoEstado}".`,
      });
    }

    /* ── ACCIÓN 3: CANCELACIÓN CONTROLADA CON ABONO A SALDO A FAVOR (RN_03_03) ── */
    if (accion === 'cancelar_con_saldo') {
      if (pedido.estado_pedido === 'cancelado') {
        return NextResponse.json({ error: 'Este pedido ya fue cancelado.' }, { status: 400 });
      }
      if (pedido.estado_pedido === 'entregado') {
        return NextResponse.json(
          { error: 'Los pedidos entregados no se cancelan; utiliza el módulo de Garantías 24h.' },
          { status: 400 }
        );
      }

      const motivo = String(body.motivo_cancelacion || '').trim();
      if (motivo.length < 5) {
        return NextResponse.json(
          { error: 'Indica el motivo de la cancelación (mínimo 5 caracteres) para bitácora.' },
          { status: 400 }
        );
      }

      const pagado = pedido.estado_pago === 'pagado';
      const montoAbonar = Number(
        ((pagado ? Number(pedido.total || 0) : 0) + Number(pedido.saldo_aplicado || 0)).toFixed(2)
      );

      const { error: errCancel } = await supabaseAdmin
        .from('tbl_pedidos')
        .update({
          estado_pedido: 'cancelado',
          observaciones_entrega: `Cancelado por ${auth.operador.nombre_completo}: ${motivo}`,
        })
        .eq('id_pedido', idPedido);

      if (errCancel) {
        return NextResponse.json({ error: errCancel.message }, { status: 500 });
      }

      let saldoAbonado = 0;
      if (montoAbonar > 0 && pedido.id_cliente) {
        const { data: cli } = await supabaseAdmin
          .from('tbl_clientes')
          .select('id_cliente, saldo_a_favor')
          .eq('id_cliente', pedido.id_cliente)
          .maybeSingle();

        if (cli) {
          const saldoAnterior = Number(cli.saldo_a_favor || 0);
          const saldoNuevo = Number((saldoAnterior + montoAbonar).toFixed(2));

          const { error: errSaldo } = await supabaseAdmin
            .from('tbl_clientes')
            .update({ saldo_a_favor: saldoNuevo })
            .eq('id_cliente', pedido.id_cliente);

          if (!errSaldo) {
            saldoAbonado = montoAbonar;
            await supabaseAdmin.from('tbl_movimientos_saldo').insert([
              {
                id_cliente: pedido.id_cliente,
                tipo: 'abono',
                monto: montoAbonar,
                saldo_anterior: saldoAnterior,
                saldo_nuevo: saldoNuevo,
                motivo: 'Cancelación de pedido web (Política cero efectivo)',
                descripcion: motivo,
                folio_pedido: pedido.folio,
                operador_nombre: auth.operador.nombre_completo,
              },
            ]);
          }
        }
      }

      await registrarBitacora(supabaseAdmin, {
        usuario_operador: `${auth.operador.nombre_completo} (${auth.operador.rol})`,
        modulo_afectado: 'Pedidos y Pagos Web',
        accion_realizada: 'SALDO_A_FAVOR',
        registro_id: pedido.folio,
        descripcion_cambio: `Canceló pedido web (${motivo}).${saldoAbonado > 0 ? ` Abonó $${saldoAbonado.toFixed(2)} MXN a Saldo a Favor.` : ''}`,
      });

      return NextResponse.json({
        ok: true,
        id_cliente: pedido.id_cliente,
        saldo_abonado: saldoAbonado,
        mensaje:
          saldoAbonado > 0
            ? `Pedido ${pedido.folio} cancelado y se abonaron $${saldoAbonado.toFixed(2)} MXN al Saldo a Favor del cliente.`
            : `Pedido ${pedido.folio} cancelado correctamente.`,
      });
    }

    return NextResponse.json({ error: 'Acción no reconocida.' }, { status: 400 });
  } catch (err) {
    console.error('[API Admin Pedidos PATCH]:', err);
    return NextResponse.json(
      { error: err.message || 'Error interno al actualizar el pedido.' },
      { status: 500 }
    );
  }
}
