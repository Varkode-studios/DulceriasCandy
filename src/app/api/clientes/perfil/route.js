// Ruta: src/app/api/clientes/perfil/route.js
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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

async function autenticarCliente(request, supabaseAdmin) {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { error: 'Sesión no autenticada.', status: 401 };
  }

  const token = authHeader.slice(7).trim();
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data?.user) {
    return { error: 'Tu sesión expiró. Inicia sesión de nuevo.', status: 401 };
  }

  return { user: data.user };
}

function generarFolioFiscal() {
  const f = new Date();
  const ymd = `${f.getFullYear()}${String(f.getMonth() + 1).padStart(2, '0')}${String(f.getDate()).padStart(2, '0')}`;
  const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `CFDI-CND-${ymd}-${rand}`;
}

function listaFavoritosVacia() {
  return {
    id: 'favoritos',
    id_db: null,
    nombre: 'Mis favoritos',
    esFavoritos: true,
    creadaEn: new Date().toISOString(),
    items: [],
  };
}

function formatearListas(filas = []) {
  const mapeadas = (filas || []).map((l) => ({
    id: l.es_favoritos ? 'favoritos' : l.id_lista,
    id_db: l.id_lista,
    nombre: l.nombre_lista,
    esFavoritos: Boolean(l.es_favoritos),
    creadaEn: l.fecha_creacion,
    items: (l.tbl_lista_items || [])
      .sort((a, b) => new Date(b.fecha_agregado) - new Date(a.fecha_agregado))
      .map((it) => ({
        id_item: it.id_item,
        id_producto: it.id_producto ?? null,
        codigo_barras: String(it.codigo_barras || ''),
        nombre_dulce: it.nombre_dulce || 'Producto Dulcerías Candy',
        presentacion: it.presentacion || 'Pieza',
        precio_unitario: Number(it.precio_unitario || 0),
        imagen_url: it.imagen_url || null,
        cantidad: Math.max(1, Number(it.cantidad_sugerida || 1)),
        agregadoEn: it.fecha_agregado,
      })),
  }));

  if (!mapeadas.some((l) => l.esFavoritos)) {
    return [listaFavoritosVacia(), ...mapeadas];
  }
  return mapeadas;
}

async function obtenerListasClienteDB(supabaseAdmin, idCliente) {
  const { data, error } = await supabaseAdmin
    .from('tbl_listas_cliente')
    .select(`
      id_lista,
      nombre_lista,
      es_favoritos,
      fecha_creacion,
      tbl_lista_items (
        id_item,
        id_producto,
        codigo_barras,
        nombre_dulce,
        presentacion,
        precio_unitario,
        imagen_url,
        cantidad_sugerida,
        fecha_agregado
      )
    `)
    .eq('id_cliente', idCliente)
    .order('es_favoritos', { ascending: false })
    .order('fecha_creacion', { ascending: true });

  if (error) {
    // Si aún no se ejecuta el SQL de listas, no rompemos la carga del perfil
    return [listaFavoritosVacia()];
  }
  return formatearListas(data || []);
}

async function asegurarListaFavoritosDB(supabaseAdmin, idCliente) {
  const { data: existente } = await supabaseAdmin
    .from('tbl_listas_cliente')
    .select('id_lista')
    .eq('id_cliente', idCliente)
    .eq('es_favoritos', true)
    .maybeSingle();

  if (existente?.id_lista) return existente.id_lista;

  const { data: creada, error } = await supabaseAdmin
    .from('tbl_listas_cliente')
    .insert([
      {
        id_cliente: idCliente,
        nombre_lista: 'Mis favoritos',
        es_favoritos: true,
      },
    ])
    .select('id_lista')
    .single();

  if (error) throw new Error(error.message);
  return creada.id_lista;
}

export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarCliente(request, supabaseAdmin);
    if (auth.error) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const authUser = auth.user;
    const correoNorm = String(authUser.email || '').trim().toLowerCase();

    const [cliRes, cfgRes, movRes, pedRes, prodsRes, factRes, listas] = await Promise.all([
      supabaseAdmin
        .from('tbl_clientes')
        .select('*')
        .eq('id_cliente', authUser.id)
        .maybeSingle(),
      supabaseAdmin.from('tbl_config_clientes').select('*').eq('id', 1).maybeSingle(),
      supabaseAdmin
        .from('tbl_movimientos_saldo')
        .select('*')
        .eq('id_cliente', authUser.id)
        .order('created_at', { ascending: false })
        .limit(50),
      supabaseAdmin
        .from('tbl_pedidos')
        .select('*')
        .or(`id_cliente.eq.${authUser.id},cliente_correo.eq.${correoNorm}`)
        .order('id_pedido', { ascending: false })
        .limit(50),
      supabaseAdmin
        .from('tbl_productos')
        .select(
          'id_producto, codigo_barras, nombre_dulce, id_categoria, presentacion, precio_unitario, porcentaje_descuento, stock_web, activo, publicado_web, imagen_url, tbl_categorias(nombre_categoria)'
        )
        .order('id_producto'),
      supabaseAdmin
        .from('tbl_facturas_clientes')
        .select('*')
        .eq('id_cliente', authUser.id)
        .order('fecha_emision', { ascending: false })
        .limit(50),
      obtenerListasClienteDB(supabaseAdmin, authUser.id),
    ]);

    let cliente = cliRes.data;

    if (!cliente && correoNorm) {
      const { data: porCorreo } = await supabaseAdmin
        .from('tbl_clientes')
        .select('*')
        .eq('correo', correoNorm)
        .maybeSingle();

      if (porCorreo) {
        cliente = porCorreo;
      } else {
        const nombreFallback =
          authUser.user_metadata?.nombre_completo || correoNorm.split('@')[0];
        const telFallback = authUser.user_metadata?.telefono || '';
        const { data: creado } = await supabaseAdmin
          .from('tbl_clientes')
          .upsert(
            {
              id_cliente: authUser.id,
              nombre_completo: nombreFallback,
              correo: correoNorm,
              telefono: telFallback,
              tipo_cliente: 'menudeo',
              es_miembro_plus: false,
              plus_manual: false,
              saldo_a_favor: 0,
              activo: true,
            },
            { onConflict: 'id_cliente' }
          )
          .select('*')
          .single();
        cliente = creado;
      }
    }

    if (cliente?.activo === false) {
      return NextResponse.json(
        { error: 'Tu cuenta se encuentra desactivada. Escríbenos por WhatsApp para recibir apoyo.' },
        { status: 403 }
      );
    }

    const pedidos = pedRes.data || [];
    const detallesPorPedido = {};

    if (pedidos.length > 0) {
      const ids = pedidos.map((p) => p.id_pedido);
      const { data: dets } = await supabaseAdmin
        .from('tbl_detalle_pedidos')
        .select('*')
        .in('id_pedido', ids);

      for (const d of dets || []) {
        if (!detallesPorPedido[d.id_pedido]) detallesPorPedido[d.id_pedido] = [];
        detallesPorPedido[d.id_pedido].push(d);
      }
    }

    const catalogoStock = (prodsRes.data || []).map((p) => ({
      id_producto: p.id_producto,
      codigo_barras: String(p.codigo_barras || p.id_producto),
      nombre_dulce: p.nombre_dulce,
      id_categoria: p.id_categoria,
      categoria: p.tbl_categorias?.nombre_categoria || 'Dulces',
      presentacion: p.presentacion || 'Pieza',
      precio_unitario: Number(p.precio_unitario || 0),
      stock_web: Number(p.stock_web || 0),
      disponible: p.activo !== false && p.publicado_web !== false && Number(p.stock_web || 0) > 0,
      imagen_url: p.imagen_url || null,
    }));

    return NextResponse.json({
      cliente,
      configPlus: cfgRes.data || {
        plus_min_pedidos: 10,
        plus_min_monto: 5000,
        plus_envio_gratis: true,
        plus_envio_gratis_minimo: 400,
        plus_descuento_pct: 0,
      },
      movimientosSaldo: movRes.data || [],
      pedidos,
      detallesPorPedido,
      catalogoStock,
      facturas: factRes.data || [],
      listas,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error al cargar el expediente del cliente.' },
      { status: 500 }
    );
  }
}

export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarCliente(request, supabaseAdmin);
    if (auth.error) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const body = await request.json();
    const seccion = body.seccion;
    const payload = {};

    if (seccion === 'perfil') {
      const nombre = String(body.nombre_completo || '').trim();
      const tel = String(body.telefono || '').replace(/\D/g, '');
      if (nombre.length < 2) {
        return NextResponse.json({ error: 'Escribe tu nombre completo.' }, { status: 400 });
      }
      if (tel && tel.length !== 10) {
        return NextResponse.json({ error: 'El celular debe tener 10 dígitos.' }, { status: 400 });
      }
      payload.nombre_completo = nombre;
      payload.telefono = tel;
      payload.acepta_promos_wa = Boolean(body.acepta_promos_wa);
    } else if (seccion === 'direccion') {
      const cp = String(body.direccion_cp || '').replace(/\D/g, '');
      if (cp && !/^72\d{3}$/.test(cp)) {
        return NextResponse.json(
          { error: 'Para envío a domicilio ingresa un código postal de Puebla (72XXX).' },
          { status: 400 }
        );
      }
      payload.direccion_calle = String(body.direccion_calle || '').trim() || null;
      payload.direccion_colonia = String(body.direccion_colonia || '').trim() || null;
      payload.direccion_cp = cp || null;
      payload.direccion_referencias = String(body.direccion_referencias || '').trim() || null;
      payload.sucursal_preferida = String(body.sucursal_preferida || '').trim() || null;
    } else if (seccion === 'facturacion') {
      const rfc = String(body.rfc || '').trim().toUpperCase().replace(/[^A-ZÑ&0-9]/g, '');
      const razon = String(body.razon_social || '').trim().toUpperCase();
      const regimen = String(body.regimen_fiscal || '').trim();
      const uso = String(body.uso_cfdi || 'G03').trim();
      const cpFiscal = String(body.cp_fiscal || '').replace(/\D/g, '');
      const correoFact = String(body.correo_facturacion || '').trim().toLowerCase();

      if (rfc && !/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(rfc)) {
        return NextResponse.json(
          { error: 'El RFC no tiene formato válido (12 caracteres para Persona Moral o 13 para Persona Física).' },
          { status: 400 }
        );
      }
      if (cpFiscal && cpFiscal.length !== 5) {
        return NextResponse.json({ error: 'El Código Postal fiscal debe tener 5 dígitos.' }, { status: 400 });
      }
      if (correoFact && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correoFact)) {
        return NextResponse.json({ error: 'Ingresa un correo electrónico válido para facturación.' }, { status: 400 });
      }

      payload.rfc = rfc || null;
      payload.razon_social = razon || null;
      payload.regimen_fiscal = regimen || null;
      payload.uso_cfdi = uso || 'G03';
      payload.cp_fiscal = cpFiscal || null;
      payload.correo_facturacion = correoFact || null;
    } else {
      return NextResponse.json({ error: 'Sección no válida.' }, { status: 400 });
    }

    const { data, error } = await supabaseAdmin
      .from('tbl_clientes')
      .update(payload)
      .eq('id_cliente', auth.user.id)
      .select('*')
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ cliente: data });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'No se pudieron guardar los cambios.' },
      { status: 500 }
    );
  }
}

// PUT: Gestión de Listas y Favoritos en Supabase
export async function PUT(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarCliente(request, supabaseAdmin);
    if (auth.error) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const idCliente = auth.user.id;
    const body = await request.json();
    const accion = String(body.accion || '');

    async function resolverIdListaDB(idListaParam) {
      if (!idListaParam || idListaParam === 'favoritos') {
        return asegurarListaFavoritosDB(supabaseAdmin, idCliente);
      }
      const { data: listaPropia } = await supabaseAdmin
        .from('tbl_listas_cliente')
        .select('id_lista')
        .eq('id_lista', idListaParam)
        .eq('id_cliente', idCliente)
        .maybeSingle();

      if (!listaPropia?.id_lista) {
        throw new Error('La lista seleccionada no existe o no pertenece a tu cuenta.');
      }
      return listaPropia.id_lista;
    }

    if (accion === 'crear_lista') {
      const nombre = String(body.nombre || '').trim().slice(0, 60);
      if (nombre.length < 2) {
        return NextResponse.json({ error: 'Escribe un nombre válido para tu lista.' }, { status: 400 });
      }

      const { data: nueva, error } = await supabaseAdmin
        .from('tbl_listas_cliente')
        .insert([{ id_cliente: idCliente, nombre_lista: nombre, es_favoritos: false }])
        .select('id_lista, nombre_lista')
        .single();

      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      const listas = await obtenerListasClienteDB(supabaseAdmin, idCliente);
      return NextResponse.json({ listas, nuevaId: nueva.id_lista }, { status: 201 });
    }

    if (accion === 'eliminar_lista') {
      const idLista = body.id_lista;
      if (!idLista || idLista === 'favoritos') {
        return NextResponse.json({ error: 'La lista Mis favoritos no puede eliminarse.' }, { status: 400 });
      }

      await supabaseAdmin
        .from('tbl_listas_cliente')
        .delete()
        .eq('id_lista', idLista)
        .eq('id_cliente', idCliente)
        .eq('es_favoritos', false);

      const listas = await obtenerListasClienteDB(supabaseAdmin, idCliente);
      return NextResponse.json({ listas });
    }

    if (accion === 'alternar_item') {
      const prod = body.producto || {};
      const codigo = String(prod.codigo_barras || prod.codigo || prod.id || '').trim();
      const nombre = String(prod.nombre_dulce || prod.nombre || '').trim();
      if (!codigo && !nombre) {
        return NextResponse.json({ error: 'Producto inválido.' }, { status: 400 });
      }

      const codigoFinal = codigo || nombre;
      const idListaDB = await resolverIdListaDB(body.id_lista);

      const { data: yaExiste } = await supabaseAdmin
        .from('tbl_lista_items')
        .select('id_item')
        .eq('id_lista', idListaDB)
        .eq('codigo_barras', codigoFinal)
        .maybeSingle();

      let agregado = false;
      if (yaExiste?.id_item) {
        await supabaseAdmin.from('tbl_lista_items').delete().eq('id_item', yaExiste.id_item);
      } else {
        const { error: errIns } = await supabaseAdmin.from('tbl_lista_items').insert([
          {
            id_lista: idListaDB,
            id_producto: Number.isInteger(Number(prod.id_producto)) && Number(prod.id_producto) > 0
              ? Number(prod.id_producto)
              : null,
            codigo_barras: codigoFinal,
            nombre_dulce: nombre || 'Producto Dulcerías Candy',
            presentacion: prod.presentacion || prod.unidad || 'Pieza',
            precio_unitario: Number(prod.precio_unitario ?? prod.precio ?? 0),
            imagen_url: prod.imagen_url || prod.imagen || prod.img || null,
            cantidad_sugerida: Math.max(1, Math.min(99, Number(prod.cantidad || 1))),
          },
        ]);
        if (errIns) return NextResponse.json({ error: errIns.message }, { status: 400 });
        agregado = true;
      }

      const listas = await obtenerListasClienteDB(supabaseAdmin, idCliente);
      return NextResponse.json({ listas, agregado });
    }

    if (accion === 'actualizar_cantidad') {
      const idListaDB = await resolverIdListaDB(body.id_lista);
      const codigo = String(body.codigo_barras || '').trim();
      const cantidad = Math.max(1, Math.min(99, Number(body.cantidad || 1)));

      await supabaseAdmin
        .from('tbl_lista_items')
        .update({ cantidad_sugerida: cantidad })
        .eq('id_lista', idListaDB)
        .eq('codigo_barras', codigo);

      const listas = await obtenerListasClienteDB(supabaseAdmin, idCliente);
      return NextResponse.json({ listas });
    }

    if (accion === 'quitar_item') {
      const idListaDB = await resolverIdListaDB(body.id_lista);
      const codigo = String(body.codigo_barras || '').trim();

      await supabaseAdmin
        .from('tbl_lista_items')
        .delete()
        .eq('id_lista', idListaDB)
        .eq('codigo_barras', codigo);

      const listas = await obtenerListasClienteDB(supabaseAdmin, idCliente);
      return NextResponse.json({ listas });
    }

    return NextResponse.json({ error: 'Acción de listas no reconocida.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'No se pudo actualizar tu lista.' },
      { status: 500 }
    );
  }
}

// POST: Autofacturación de un pedido
export async function POST(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarCliente(request, supabaseAdmin);
    if (auth.error) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const body = await request.json();
    const folioInput = String(body.folio_pedido || '').trim().toUpperCase();
    const idPedidoInput = body.id_pedido ? Number(body.id_pedido) : null;

    if (!folioInput && !idPedidoInput) {
      return NextResponse.json({ error: 'Indica el pedido o folio que deseas facturar.' }, { status: 400 });
    }

    const { data: cli } = await supabaseAdmin
      .from('tbl_clientes')
      .select('*')
      .eq('id_cliente', auth.user.id)
      .single();

    const rfc = String(body.rfc || cli?.rfc || '').trim().toUpperCase();
    const razon = String(body.razon_social || cli?.razon_social || '').trim().toUpperCase();
    const regimen = String(body.regimen_fiscal || cli?.regimen_fiscal || '').trim();
    const uso = String(body.uso_cfdi || cli?.uso_cfdi || 'G03').trim();
    const cpFiscal = String(body.cp_fiscal || cli?.cp_fiscal || '').replace(/\D/g, '');
    const correoEnvio = String(body.correo_facturacion || cli?.correo_facturacion || cli?.correo || '').trim().toLowerCase();

    if (!/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(rfc) || !razon || !regimen || cpFiscal.length !== 5) {
      return NextResponse.json(
        { error: 'Completa y guarda tus datos fiscales (RFC, Razón Social, Régimen Fiscal y C.P.) antes de autofacturar.' },
        { status: 400 }
      );
    }

    const correoCliente = String(auth.user.email || '').trim().toLowerCase();
    let queryPed = supabaseAdmin
      .from('tbl_pedidos')
      .select('*')
      .or(`id_cliente.eq.${auth.user.id},cliente_correo.eq.${correoCliente}`);

    if (idPedidoInput) {
      queryPed = queryPed.eq('id_pedido', idPedidoInput);
    } else {
      queryPed = queryPed.ilike('folio', folioInput);
    }

    const { data: pedido, error: errPed } = await queryPed.maybeSingle();

    if (errPed || !pedido) {
      return NextResponse.json(
        { error: 'No encontramos un pedido con ese folio asociado a tu cuenta.' },
        { status: 404 }
      );
    }

    const estadoPed = String(pedido.estado_pedido || '').toLowerCase();
    if (estadoPed === 'cancelado' || estadoPed === 'rechazado') {
      return NextResponse.json(
        { error: 'Los pedidos cancelados o rechazados no pueden facturarse.' },
        { status: 400 }
      );
    }

    const { data: yaFacturado } = await supabaseAdmin
      .from('tbl_facturas_clientes')
      .select('*')
      .eq('id_pedido', pedido.id_pedido)
      .neq('estatus', 'cancelada')
      .maybeSingle();

    if (yaFacturado) {
      return NextResponse.json(
        { error: `Este pedido ya cuenta con la factura ${yaFacturado.folio_fiscal}.` },
        { status: 409 }
      );
    }

    const totalPedido = Number((Number(pedido.total || 0) + Number(pedido.saldo_aplicado || 0)).toFixed(2));
    const subtotalSinIva = Number((totalPedido / 1.16).toFixed(2));
    const ivaCalculado = Number((totalPedido - subtotalSinIva).toFixed(2));

    const { data: facturaCreada, error: errFact } = await supabaseAdmin
      .from('tbl_facturas_clientes')
      .insert([
        {
          id_cliente: auth.user.id,
          id_pedido: pedido.id_pedido,
          folio_pedido: pedido.folio || `#${pedido.id_pedido}`,
          folio_fiscal: generarFolioFiscal(),
          rfc,
          razon_social: razon,
          regimen_fiscal: regimen,
          uso_cfdi: uso,
          cp_fiscal: cpFiscal,
          correo_envio: correoEnvio,
          subtotal: subtotalSinIva,
          iva: ivaCalculado,
          total: totalPedido,
          estatus: 'emitida',
        },
      ])
      .select('*')
      .single();

    if (errFact) {
      return NextResponse.json({ error: errFact.message }, { status: 400 });
    }

    return NextResponse.json({ factura: facturaCreada }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'No se pudo generar la autofactura.' },
      { status: 500 }
    );
  }
}