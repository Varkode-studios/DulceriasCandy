/**
 * @module src/app/api/admin/entrega-qr/route
 * @description API Route administrativa de **SIGE Candy** para el módulo de
 * **Recepción y Entrega Click & Collect con Validación QR** (`CUS_06` / `CUB_05`).
 *
 * Seguridad y RBAC (`RN_S01`):
 * - Acceso exclusivo para personal activo en `tbl_perfiles_usuarios` con rol `'admin'` o `'cajero_sucursal'`.
 * - Opera en servidor mediante `SUPABASE_SERVICE_ROLE_KEY`.
 *
 * Reglas de negocio aplicadas:
 * - `RN_05_01`: gestión enfocada en pedidos Click & Collect (`tipo_entrega = 'sucursal'`) en sucursales autorizadas.
 * - `RN_05_02` y `RN_S13`: bloquea el cambio a estado `'entregado'` si el pedido no está `'pagado'`
 *   (o sin confirmar el cobro en efectivo en mostrador) y si el código QR o folio capturado no coincide exactamente.
 * - `FA_05_01` (tercero autorizado): registra el nombre de quien recibe el paquete y observaciones de entrega.
 * - `FA_05_02` (paquetes no reclamados): calcula días en resguardo (alerta >= 5 días; retorno a 2 Norte >= 10 días)
 *   y permite cancelar con abono automático a **Saldo a Favor** bajo política cero efectivo (`RN_03_03`).
 *
 * Tablas involucradas:
 * - `tbl_pedidos`, `tbl_detalle_pedidos`, `tbl_sucursales_pickup`, `tbl_clientes`,
 *   `tbl_movimientos_saldo` y `tbl_bitacora_auditoria`.
 */
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

/** Roles internos de SIGE Candy autorizados para recepción y entrega en sucursal. */
const ROLES_PERMITIDOS = ['admin', 'cajero_sucursal'];

/**
 * Instancia el cliente administrativo de Supabase (Service Role) sin persistencia de sesión.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceKey) {
    throw new Error('Falta configurar NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en .env.local.');
  }

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Valida el token JWT `Bearer` y confirma que el colaborador pertenezca a `tbl_perfiles_usuarios`
 * activo con rol `'admin'` o `'cajero_sucursal'` (`RN_S01`).
 *
 * @param {Request} request - Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @returns {Promise<{ user?: Object|null, perfil?: Object, error?: string, status?: number }>}
 */
async function verificarAccesoEntrega(request, supabaseAdmin) {
  const authHeader = request.headers.get('authorization');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace('Bearer ', '').trim();
    const {
      data: { user },
      error: authError,
    } = await supabaseAdmin.auth.getUser(token);

    if (authError || !user) {
      return {
        error: 'Sesión inválida o expirada. Vuelve a iniciar sesión en SIGE Candy.',
        status: 401,
      };
    }

    const { data: perfil, error: perfilError } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario, nombre_completo, email, rol, sucursal_asignada, activo')
      .eq('id_usuario', user.id)
      .single();

    if (perfilError || !perfil) {
      return {
        error: 'Acceso denegado: tu cuenta no pertenece al personal de SIGE Candy.',
        status: 403,
      };
    }

    if (perfil.activo === false) {
      return {
        error: 'Tu cuenta corporativa se encuentra dada de baja.',
        status: 403,
      };
    }

    if (!ROLES_PERMITIDOS.includes(String(perfil.rol || '').trim())) {
      return {
        error: 'Acceso denegado: se requiere rol de Administrador o Cajero / Entrega Sucursal.',
        status: 403,
      };
    }

    return { user, perfil };
  }

  const demoEmail = request.headers.get('x-erp-demo-admin');
  const permitirDemo =
    process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEMO_ADMIN === 'true';

  if (permitirDemo && demoEmail === 'admin@dulceriascandy.com') {
    return {
      user: null,
      perfil: {
        id_usuario: null,
        nombre_completo: 'Dirección / Administrador General (Demo)',
        email: demoEmail,
        rol: 'admin',
        sucursal_asignada: 'Sucursal 2 Norte',
      },
    };
  }

  return {
    error: 'Sesión no autenticada. Inicia sesión en SIGE Candy.',
    status: 401,
  };
}

/**
 * Registra un evento operativo del módulo de Recepción y Entrega QR en `tbl_bitacora_auditoria`.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @param {Object} operador - Perfil del colaborador que ejecuta la acción.
 * @param {Object} datos - Metadatos auditables del movimiento.
 * @returns {Promise<void>}
 */
async function registrarAuditoriaEntrega(supabaseAdmin, operador, datos) {
  try {
    await supabaseAdmin.from('tbl_bitacora_auditoria').insert([
      {
        modulo: 'Recepción y Entrega QR',
        tipo_accion: datos.tipo_accion,
        id_referencia: datos.id_referencia ? String(datos.id_referencia) : null,
        nombre_referencia: datos.nombre_referencia || 'Pedido Click & Collect',
        descripcion_cambio: datos.descripcion_cambio,
        valor_anterior: datos.valor_anterior || null,
        valor_nuevo: datos.valor_nuevo || null,
        usuario_id: operador.id_usuario || null,
        usuario_nombre: operador.nombre_completo || 'Operador SIGE Candy',
        usuario_correo: operador.email || null,
        usuario_rol: operador.rol || 'cajero_sucursal',
      },
    ]);
  } catch {
    // No bloquear el flujo operativo principal si la bitácora falla temporalmente
  }
}

/**
 * Normaliza un código QR o folio para comparación estricta sin distinguir mayúsculas ni espacios.
 *
 * @param {string} valor - Texto escaneado o capturado manualmente.
 * @returns {string} Cadena limpia en mayúsculas.
 */
function normalizarCodigo(valor) {
  return String(valor || '').trim().toUpperCase();
}

/**
 * Calcula los días naturales transcurridos desde una fecha ISO hasta el momento actual.
 *
 * @param {string|null} fechaIso - Fecha de referencia (`fecha_recepcion_sucursal` o `fecha_pedido`).
 * @returns {number} Entero >= 0 con días transcurridos.
 */
function calcularDiasTranscurridos(fechaIso) {
  if (!fechaIso) return 0;
  const ms = Date.now() - new Date(fechaIso).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.floor(ms / (1000 * 60 * 60 * 24));
}

/**
 * `GET /api/admin/entrega-qr`
 * Devuelve la bandeja de pedidos Click & Collect (`tipo_entrega = 'sucursal'`) enriquecidos
 * con sus partidas (`tbl_detalle_pedidos`), días en resguardo y catálogo de sucursales.
 *
 * @param {Request} request - Petición HTTP con token corporativo.
 * @returns {Promise<NextResponse>} JSON con `{ pedidos, sucursales, operador }`.
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const acceso = await verificarAccesoEntrega(request, supabaseAdmin);
    if (acceso.error) {
      return NextResponse.json({ error: acceso.error }, { status: acceso.status });
    }

    const [{ data: pedidosDB, error: errPedidos }, { data: detallesDB }, { data: sucursalesDB }] =
      await Promise.all([
        supabaseAdmin
          .from('tbl_pedidos')
          .select('*')
          .eq('tipo_entrega', 'sucursal')
          .order('fecha_pedido', { ascending: false })
          .limit(250),
        supabaseAdmin.from('tbl_detalle_pedidos').select('*'),
        supabaseAdmin
          .from('tbl_sucursales_pickup')
          .select('*')
          .eq('activa', true)
          .order('id_sucursal'),
      ]);

    if (errPedidos) {
      return NextResponse.json(
        { error: `No se pudieron consultar los pedidos Click & Collect: ${errPedidos.message}` },
        { status: 500 }
      );
    }

    const detallesPorPedido = new Map();
    (detallesDB || []).forEach((d) => {
      if (!detallesPorPedido.has(d.id_pedido)) detallesPorPedido.set(d.id_pedido, []);
      detallesPorPedido.get(d.id_pedido).push(d);
    });

    const pedidos = (pedidosDB || []).map((p) => {
      const items = detallesPorPedido.get(p.id_pedido) || [];
      const diasResguardo =
        p.estado_pedido === 'listo_recoger'
          ? calcularDiasTranscurridos(p.fecha_recepcion_sucursal || p.fecha_pedido)
          : 0;
      const totalPiezas = items.reduce((acc, it) => acc + Number(it.cantidad || 0), 0);
      const montoTotalCubierto = Number(
        (Number(p.total || 0) + Number(p.saldo_aplicado || 0)).toFixed(2)
      );

      return {
        ...p,
        items,
        total_piezas: totalPiezas,
        monto_total_cubierto: montoTotalCubierto,
        dias_resguardo: diasResguardo,
        alerta_recordatorio_5d: p.estado_pedido === 'listo_recoger' && diasResguardo >= 5 && diasResguardo < 10,
        alerta_retorno_10d: p.estado_pedido === 'listo_recoger' && diasResguardo >= 10,
      };
    });

    return NextResponse.json({
      pedidos,
      sucursales: sucursalesDB || [],
      operador: {
        nombre: acceso.perfil.nombre_completo,
        rol: acceso.perfil.rol,
        sucursal_asignada: acceso.perfil.sucursal_asignada || null,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al consultar Recepción y Entrega QR.' },
      { status: 500 }
    );
  }
}

/**
 * `PATCH /api/admin/entrega-qr`
 * Ejecuta transiciones controladas sobre un pedido Click & Collect:
 * - `recibir_sucursal`: marca llegada del paquete a sucursal (`listo_recoger`).
 * - `marcar_pagado_mostrador`: confirma cobro en efectivo en caja para habilitar entrega (`RN_05_02`).
 * - `confirmar_entrega`: exige validación exacta de QR/Folio + estado pagado (`RN_S13`), soporta
 *   tercero autorizado (`FA_05_01`) y registra `fecha_entrega` (base del candado de 24h de garantías).
 * - `retornar_no_reclamado`: retorna paquete sin reclamar a 2 Norte y abona a Saldo a Favor (`FA_05_02`).
 *
 * @param {Request} request - Petición JSON con `{ accion, id_pedido, ... }`.
 * @returns {Promise<NextResponse>} JSON con el pedido actualizado y mensaje de confirmación.
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const acceso = await verificarAccesoEntrega(request, supabaseAdmin);
    if (acceso.error) {
      return NextResponse.json({ error: acceso.error }, { status: acceso.status });
    }

    const body = await request.json();
    const { accion, id_pedido } = body || {};

    if (!accion || !id_pedido) {
      return NextResponse.json(
        { error: 'Faltan parámetros obligatorios (`accion` e `id_pedido`).' },
        { status: 400 }
      );
    }

    const { data: pedido, error: errPed } = await supabaseAdmin
      .from('tbl_pedidos')
      .select('*')
      .eq('id_pedido', Number(id_pedido))
      .single();

    if (errPed || !pedido) {
      return NextResponse.json(
        { error: 'No se encontró el pedido especificado.' },
        { status: 404 }
      );
    }

    const ahoraIso = new Date().toISOString();

    /* ── ACCIÓN 1: RECIBIR PAQUETE EN SUCURSAL (CLICK & COLLECT) ── */
    if (accion === 'recibir_sucursal') {
      if (['entregado', 'cancelado'].includes(pedido.estado_pedido)) {
        return NextResponse.json(
          { error: `El pedido ${pedido.folio} ya se encuentra en estado "${pedido.estado_pedido}".` },
          { status: 400 }
        );
      }

      const obs = String(body.observaciones_entrega || '').trim() || pedido.observaciones_entrega || null;
      const { data: actualizado, error: errUpd } = await supabaseAdmin
        .from('tbl_pedidos')
        .update({
          estado_pedido: 'listo_recoger',
          fecha_recepcion_sucursal: ahoraIso,
          observaciones_entrega: obs,
        })
        .eq('id_pedido', pedido.id_pedido)
        .select('*')
        .single();

      if (errUpd) {
        return NextResponse.json({ error: errUpd.message }, { status: 500 });
      }

      await registrarAuditoriaEntrega(supabaseAdmin, acceso.perfil, {
        tipo_accion: 'RECEPCION_SUCURSAL',
        id_referencia: pedido.folio,
        nombre_referencia: `${pedido.folio} · ${pedido.cliente_nombre}`,
        descripcion_cambio: `Recibió paquete en sucursal (${pedido.sucursal_recoleccion || 'Click & Collect'}) y lo marcó Listo para Recoger.`,
        valor_anterior: pedido.estado_pedido,
        valor_nuevo: 'listo_recoger',
      });

      return NextResponse.json({
        ok: true,
        pedido: actualizado,
        mensaje: `Pedido ${pedido.folio} recibido en sucursal y listo para entrega al cliente.`,
      });
    }

    /* ── ACCIÓN 2: CONFIRMAR COBRO EN MOSTRADOR (EFECTIVO / SPEI PENDIENTE) ── */
    if (accion === 'marcar_pagado_mostrador') {
      if (pedido.estado_pago === 'pagado') {
        return NextResponse.json(
          { error: `El pedido ${pedido.folio} ya cuenta con pago confirmado.` },
          { status: 400 }
        );
      }
      if (pedido.estado_pedido === 'cancelado') {
        return NextResponse.json(
          { error: 'No es posible confirmar pago de un pedido cancelado.' },
          { status: 400 }
        );
      }

      const { data: actualizado, error: errUpd } = await supabaseAdmin
        .from('tbl_pedidos')
        .update({ estado_pago: 'pagado' })
        .eq('id_pedido', pedido.id_pedido)
        .select('*')
        .single();

      if (errUpd) {
        return NextResponse.json({ error: errUpd.message }, { status: 500 });
      }

      await registrarAuditoriaEntrega(supabaseAdmin, acceso.perfil, {
        tipo_accion: 'PAGO_MOSTRADOR',
        id_referencia: pedido.folio,
        nombre_referencia: `${pedido.folio} · ${pedido.cliente_nombre}`,
        descripcion_cambio: `Confirmó cobro de $${Number(pedido.total || 0).toFixed(2)} MXN (${pedido.metodo_pago}) en sucursal.`,
        valor_anterior: pedido.estado_pago,
        valor_nuevo: 'pagado',
      });

      return NextResponse.json({
        ok: true,
        pedido: actualizado,
        mensaje: `Cobro confirmado para el pedido ${pedido.folio}. Ya está habilitado para entrega QR.`,
      });
    }

    /* ── ACCIÓN 3: VALIDAR QR/FOLIO Y CONFIRMAR ENTREGA FINAL (RN_S13 / RN_05_02 / FA_05_01) ── */
    if (accion === 'confirmar_entrega') {
      if (pedido.estado_pedido === 'entregado') {
        return NextResponse.json(
          { error: `El pedido ${pedido.folio} ya fue entregado anteriormente.` },
          { status: 400 }
        );
      }
      if (pedido.estado_pedido === 'cancelado') {
        return NextResponse.json(
          { error: `El pedido ${pedido.folio} está cancelado y no puede entregarse.` },
          { status: 400 }
        );
      }

      // Candado obligatorio RN_S13: validación exacta de QR o Folio
      const codigoIngresado = normalizarCodigo(body.codigo_verificacion);
      const qrEsperado = normalizarCodigo(pedido.codigo_qr);
      const folioEsperado = normalizarCodigo(pedido.folio);

      if (!codigoIngresado || (codigoIngresado !== qrEsperado && codigoIngresado !== folioEsperado)) {
        return NextResponse.json(
          {
            error:
              'Validación bloqueada: debes escanear el Código QR oficial del cliente o capturar el folio exacto del pedido antes de entregar.',
          },
          { status: 400 }
        );
      }

      // Candado obligatorio RN_05_02: bloquear entrega si el pago sigue pendiente
      const cobraEfectivoAhora =
        Boolean(body.confirmar_cobro_efectivo) && pedido.metodo_pago === 'efectivo';
      if (pedido.estado_pago !== 'pagado' && !cobraEfectivoAhora) {
        return NextResponse.json(
          {
            error:
              'Entrega bloqueada: el pedido aún tiene pago pendiente. Confirma primero el cobro antes de liberar el paquete.',
          },
          { status: 400 }
        );
      }

      // Soporte FA_05_01 (recolección por tercero autorizado)
      const esTercero = Boolean(body.es_tercero_autorizado);
      const nombreQuienRecibe = esTercero
        ? String(body.recibido_por_nombre || '').trim()
        : pedido.cliente_nombre;

      if (esTercero && nombreQuienRecibe.length < 3) {
        return NextResponse.json(
          { error: 'Captura el nombre completo del tercero autorizado que recoge el pedido.' },
          { status: 400 }
        );
      }

      const obsEntrega = [
        esTercero ? `Recogió tercero autorizado: ${nombreQuienRecibe}` : 'Recogió el titular',
        cobraEfectivoAhora ? `Cobro en efectivo confirmado ($${Number(pedido.total || 0).toFixed(2)})` : null,
        String(body.observaciones_entrega || '').trim() || null,
      ]
        .filter(Boolean)
        .join(' · ');

      const { data: actualizado, error: errUpd } = await supabaseAdmin
        .from('tbl_pedidos')
        .update({
          estado_pedido: 'entregado',
          estado_pago: 'pagado',
          fecha_entrega: ahoraIso,
          fecha_recepcion_sucursal: pedido.fecha_recepcion_sucursal || ahoraIso,
          recibido_por_nombre: nombreQuienRecibe,
          entregado_por: acceso.perfil.nombre_completo || 'Cajero SIGE Candy',
          observaciones_entrega: obsEntrega,
        })
        .eq('id_pedido', pedido.id_pedido)
        .select('*')
        .single();

      if (errUpd) {
        return NextResponse.json({ error: errUpd.message }, { status: 500 });
      }

      await registrarAuditoriaEntrega(supabaseAdmin, acceso.perfil, {
        tipo_accion: 'ENTREGA_QR_CLICK_COLLECT',
        id_referencia: pedido.folio,
        nombre_referencia: `${pedido.folio} · ${pedido.cliente_nombre}`,
        descripcion_cambio: `Validó ${codigoIngresado} y entregó pedido en ${pedido.sucursal_recoleccion || 'sucursal'}. ${obsEntrega}`,
        valor_anterior: `${pedido.estado_pedido} (${pedido.estado_pago})`,
        valor_nuevo: 'entregado (pagado)',
      });

      return NextResponse.json({
        ok: true,
        pedido: actualizado,
        mensaje: `Entrega confirmada para ${pedido.folio}. El cliente verá su pedido como Entregado al instante.`,
      });
    }

    /* ── ACCIÓN 4: RETORNO DE PAQUETE NO RECLAMADO CON ABONO A SALDO A FAVOR (FA_05_02) ── */
    if (accion === 'retornar_no_reclamado') {
      if (['entregado', 'cancelado'].includes(pedido.estado_pedido)) {
        return NextResponse.json(
          { error: `El pedido ${pedido.folio} ya está en estado "${pedido.estado_pedido}".` },
          { status: 400 }
        );
      }

      const montoReembolsoSaldo =
        pedido.estado_pago === 'pagado'
          ? Number((Number(pedido.total || 0) + Number(pedido.saldo_aplicado || 0)).toFixed(2))
          : Number(Number(pedido.saldo_aplicado || 0).toFixed(2));

      const obsRetorno =
        String(body.observaciones_entrega || '').trim() ||
        'Retornado a Sucursal 2 Norte por falta de recolección (política cero efectivo: abono a Saldo a Favor).';

      const { data: actualizado, error: errUpd } = await supabaseAdmin
        .from('tbl_pedidos')
        .update({
          estado_pedido: 'cancelado',
          observaciones_entrega: obsRetorno,
        })
        .eq('id_pedido', pedido.id_pedido)
        .select('*')
        .single();

      if (errUpd) {
        return NextResponse.json({ error: errUpd.message }, { status: 500 });
      }

      let saldoAbonado = 0;
      if (pedido.id_cliente && montoReembolsoSaldo > 0) {
        const { data: cli } = await supabaseAdmin
          .from('tbl_clientes')
          .select('id_cliente, saldo_a_favor')
          .eq('id_cliente', pedido.id_cliente)
          .single();

        if (cli) {
          const saldoAnterior = Number(cli.saldo_a_favor || 0);
          const saldoNuevo = Number((saldoAnterior + montoReembolsoSaldo).toFixed(2));

          await supabaseAdmin
            .from('tbl_clientes')
            .update({ saldo_a_favor: saldoNuevo })
            .eq('id_cliente', cli.id_cliente);

          await supabaseAdmin.from('tbl_movimientos_saldo').insert([
            {
              id_cliente: cli.id_cliente,
              tipo: 'abono',
              motivo: 'retorno_no_reclamado',
              descripcion: `Retorno a 2 Norte de pedido no reclamado ${pedido.folio} (política cero efectivo)`,
              monto: montoReembolsoSaldo,
              saldo_anterior: saldoAnterior,
              saldo_nuevo: saldoNuevo,
              folio_pedido: pedido.folio,
              registrado_por: acceso.perfil.nombre_completo || 'Operador SIGE Candy',
            },
          ]);
          saldoAbonado = montoReembolsoSaldo;
        }
      }

      await registrarAuditoriaEntrega(supabaseAdmin, acceso.perfil, {
        tipo_accion: 'RETORNO_NO_RECLAMADO',
        id_referencia: pedido.folio,
        nombre_referencia: `${pedido.folio} · ${pedido.cliente_nombre}`,
        descripcion_cambio: `Retornó paquete no reclamado a 2 Norte.${saldoAbonado > 0 ? ` Abonó $${saldoAbonado.toFixed(2)} a Saldo a Favor.` : ''}`,
        valor_anterior: pedido.estado_pedido,
        valor_nuevo: 'cancelado',
      });

      return NextResponse.json({
        ok: true,
        pedido: actualizado,
        saldo_abonado: saldoAbonado,
        id_cliente: pedido.id_cliente || null,
        mensaje:
          saldoAbonado > 0
            ? `Pedido ${pedido.folio} retornado a 2 Norte y se abonaron $${saldoAbonado.toFixed(2)} MXN a Saldo a Favor.`
            : `Pedido ${pedido.folio} marcado como retornado a 2 Norte.`,
      });
    }

    return NextResponse.json(
      { error: `Acción "${accion}" no reconocida en Recepción y Entrega QR.` },
      { status: 400 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error interno al procesar la entrega.' },
      { status: 500 }
    );
  }
}
