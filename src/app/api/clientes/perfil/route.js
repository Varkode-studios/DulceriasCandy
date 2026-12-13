/**
 * @module src/app/api/clientes/perfil/route
 * @description API Route del portal del comprador (`MiCuentaPanel` y sincronización de favoritos
 * en `TiendaCandy`). Centraliza la lectura del expediente del cliente, la edición de perfil/dirección/CFDI 4.0,
 * la persistencia en BD de listas personalizadas/favoritos y la autofacturación de pedidos.
 *
 * Seguridad y ejecución:
 * - Se ejecuta en `runtime = 'nodejs'` y `dynamic = 'force-dynamic'` para garantizar datos en vivo sin caché.
 * - Autentica cada petición verificando el JWT `Bearer` del cliente mediante `supabaseAdmin.auth.getUser(token)`,
 *   y restringe todas las mutaciones estrictamente al `id_cliente` del usuario autenticado.
 *
 * Tablas de Supabase involucradas:
 * - `tbl_clientes`, `tbl_config_clientes`, `tbl_movimientos_saldo`, `tbl_pedidos`, `tbl_detalle_pedidos`,
 *   `tbl_productos`, `tbl_categorias`, `tbl_facturas_clientes`, `tbl_listas_cliente`, `tbl_lista_items`
 *   y `tbl_mensajes_cliente`.
 */
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/* ============================================================================
 * 1. HELPERS DE SUPABASE, AUTENTICACIÓN, CFDI Y LISTAS/FAVORITOS
 * ========================================================================== */

/**
 * Crea el cliente Service Role de Supabase para operar las tablas del expediente del cliente en servidor.
 *
 * @returns {import('@supabase/supabase-js').SupabaseClient} Cliente privilegiado sin sesión persistente.
 * @throws {Error} Si faltan `NEXT_PUBLIC_SUPABASE_URL` o `SUPABASE_SERVICE_ROLE_KEY`.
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
 * Valida el encabezado `Authorization: Bearer <token>` y recupera el usuario autenticado de Supabase Auth.
 *
 * @param {Request} request - Petición HTTP entrante.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @returns {Promise<{ user?: Object, error?: string, status?: number }>} Usuario autenticado o error `401`.
 */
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

/**
 * Genera un identificador interno de comprobante fiscal con formato `CFDI-CND-YYYYMMDD-XXXXXX`.
 *
 * @returns {string} Folio fiscal único para `tbl_facturas_clientes`.
 */
function generarFolioFiscal() {
  const f = new Date();
  const ymd = `${f.getFullYear()}${String(f.getMonth() + 1).padStart(2, '0')}${String(f.getDate()).padStart(2, '0')}`;
  const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `CFDI-CND-${ymd}-${rand}`;
}

/**
 * Construye el objeto por defecto de la lista protegida "Mis favoritos" cuando el cliente aún no tiene ítems.
 *
 * @returns {Object} Representación normalizada de la lista de favoritos vacía.
 */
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

/**
 * Adapta las filas relacionales de `tbl_listas_cliente` + `tbl_lista_items` al contrato JSON
 * consumido por el Front-Office, garantizando que la lista `'favoritos'` siempre exista y que los
 * productos se ordenen del más reciente al más antiguo.
 *
 * @param {Array<Object>} [filas=[]] - Registros crudos provenientes de Supabase.
 * @returns {Array<Object>} Arreglo de listas listas para el cliente.
 */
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

/**
 * Obtiene desde PostgreSQL todas las listas y productos guardados del cliente, tolerando entornos
 * donde las tablas de listas aún no se hayan migrado.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @param {string} idCliente - UUID del comprador en `tbl_clientes`.
 * @returns {Promise<Array<Object>>} Listas formateadas del cliente.
 */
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

/**
 * Recupera el `id_lista` de la lista protegida "Mis favoritos" (`es_favoritos = true`) del cliente,
 * creándola de forma idempotente si todavía no existe en `tbl_listas_cliente`.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin - Cliente Service Role.
 * @param {string} idCliente - UUID del comprador.
 * @returns {Promise<string|number>} Identificador primario `id_lista` en BD.
 */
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

/* ============================================================================
 * 2. HANDLER GET — EXPEDIENTE INTEGRAL DEL CLIENTE
 * ========================================================================== */

/**
 * Normaliza las filas crudas de `tbl_mensajes_cliente` (con join ligero a `tbl_productos`)
 * al contrato liviano consumido por `TiendaCandy` y `MiCuentaPanel`.
 *
 * @param {Array<Object>} [filas=[]] - Filas devueltas por Supabase.
 * @returns {Array<Object>} Mensajes listos para el Front-Office.
 */
function mapearMensajesClienteDB(filas = []) {
  return (filas || []).map((m) => ({
    id_mensaje: m.id_mensaje,
    tipo: m.tipo,
    titulo: m.titulo,
    cuerpo: m.cuerpo,
    id_producto: m.id_producto ?? null,
    codigo_barras: m.codigo_barras || null,
    url_accion: m.url_accion || null,
    leido: Boolean(m.leido),
    fecha_creacion: m.fecha_creacion,
    nombre_producto: m.tbl_productos?.nombre_dulce || null,
    imagen_url: m.tbl_productos?.imagen_url || null,
  }));
}

/**
 * Carga en paralelo toda la información del portal Mi Cuenta del cliente autenticado:
 * expediente (`tbl_clientes`, auto-creado si es su primer ingreso), metas Candy Plus
 * (`tbl_config_clientes`), historial de Saldo a Favor (`tbl_movimientos_saldo`), últimos 50 pedidos
 * con su detalle (`tbl_pedidos` + `tbl_detalle_pedidos`), catálogo con stock vigente (`tbl_productos`),
 * facturas emitidas (`tbl_facturas_clientes`) y listas/favoritos (`tbl_listas_cliente`).
 *
 * Modo ligero (`?soloMensajes=1`): consulta únicamente `tbl_mensajes_cliente` con join ligero a
 * `tbl_productos(nombre_dulce, imagen_url)` y responde `{ mensajesDB, noLeidos }` para revalidación
 * silenciosa sin recargar el resto del expediente ni impactar el rendimiento del catálogo.
 * Bloquea con `403` si la cuenta se encuentra suspendida (`activo === false`) en modo completo.
 *
 * @param {Request} request - Petición HTTP autenticada con token `Bearer` (admite `?soloMensajes=1`).
 * @returns {Promise<NextResponse>} JSON con el expediente integral, resumen de mensajes o error HTTP.
 */
export async function GET(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarCliente(request, supabaseAdmin);
    if (auth.error) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const authUser = auth.user;
    const { searchParams } = new URL(request.url);
    const soloMensajes = searchParams.get('soloMensajes') === '1';

    // Por qué: la revalidación automática de avisos en pestañas abiertas usa una única query liviana
    // sobre `tbl_mensajes_cliente`, sin consultar pedidos, catálogo completo, listas ni direcciones.
    if (soloMensajes) {
      const { data: msgsData, error: msgsErr } = await supabaseAdmin
        .from('tbl_mensajes_cliente')
        .select(
          'id_mensaje, tipo, titulo, cuerpo, id_producto, codigo_barras, url_accion, leido, fecha_creacion, tbl_productos(nombre_dulce, imagen_url)'
        )
        .eq('id_cliente', authUser.id)
        .order('fecha_creacion', { ascending: false })
        .limit(30);

      const mensajesDB = msgsErr ? [] : mapearMensajesClienteDB(msgsData);
      const noLeidos = mensajesDB.filter((m) => !m.leido).length;
      return NextResponse.json({ mensajesDB, noLeidos });
    }

    const correoNorm = String(authUser.email || '').trim().toLowerCase();

    const [cliRes, cfgRes, movRes, pedRes, prodsRes, factRes, listas, msgsRes] = await Promise.all([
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
          'id_producto, codigo_barras, nombre_dulce, marca, id_categoria, presentacion, precio_unitario, porcentaje_descuento, stock_web, activo, publicado_web, imagen_url, tbl_categorias(nombre_categoria)'
        )
        .order('id_producto'),
      supabaseAdmin
        .from('tbl_facturas_clientes')
        .select('*')
        .eq('id_cliente', authUser.id)
        .order('fecha_emision', { ascending: false })
        .limit(50),
      obtenerListasClienteDB(supabaseAdmin, authUser.id),
      supabaseAdmin
        .from('tbl_mensajes_cliente')
        .select(
          'id_mensaje, tipo, titulo, cuerpo, id_producto, codigo_barras, url_accion, leido, fecha_creacion, tbl_productos(nombre_dulce, imagen_url)'
        )
        .eq('id_cliente', authUser.id)
        .order('fecha_creacion', { ascending: false })
        .limit(30),
    ]);

    let cliente = cliRes.data;

    if (!cliente && correoNorm) {
      // Por qué: respalda cuentas creadas en Auth antes de tener fila en `tbl_clientes`, buscando primero por correo
      // y auto-aprovisionando un perfil estándar de menudeo si no existía expediente previo.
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
      marca: p.marca && p.marca !== 'Sin marca / Genérico' ? String(p.marca).trim() : '',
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
      mensajesDB: msgsRes?.error ? [] : mapearMensajesClienteDB(msgsRes?.data),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err.message || 'Error al cargar el expediente del cliente.' },
      { status: 500 }
    );
  }
}

/* ============================================================================
 * 3. HANDLER PATCH — EDICIÓN DE PERFIL, DIRECCIÓN Y DATOS FISCALES CFDI 4.0
 * ========================================================================== */

/**
 * Actualiza de forma segmentada el expediente del cliente autenticado según `body.seccion`:
 * - `'perfil'`: nombre completo, teléfono celular de 10 dígitos y permiso de promociones WhatsApp.
 * - `'direccion'`: domicilio de entrega (validando código postal de Puebla `72XXX`) y sucursal preferida.
 * - `'facturacion'`: datos fiscales CFDI 4.0 (RFC de 12/13 caracteres, razón social, régimen, uso CFDI, C.P. de 5 dígitos y correo fiscal).
 * - `'mensajes_leidos'`: marca como leídos en `tbl_mensajes_cliente` los avisos persistidos del cliente autenticado.
 *
 * @param {Request} request - Petición HTTP autenticada con `{ seccion, ...campos }`.
 * @returns {Promise<NextResponse>} JSON con `{ cliente }` o `{ ok: true }` o error `400`/`401`/`500`.
 */
export async function PATCH(request) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    const auth = await autenticarCliente(request, supabaseAdmin);
    if (auth.error) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const body = await request.json();
    const seccion = body.seccion;

    if (seccion === 'mensajes_leidos') {
      const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : [];
      let query = supabaseAdmin
        .from('tbl_mensajes_cliente')
        .update({ leido: true })
        .eq('id_cliente', auth.user.id)
        .eq('leido', false);
      if (ids.length > 0) {
        query = query.in('id_mensaje', ids);
      }
      const { error: msgErr } = await query;
      if (msgErr) {
        return NextResponse.json({ error: msgErr.message }, { status: 500 });
      }
      return NextResponse.json({ ok: true });
    }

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

/* ============================================================================
 * 4. HANDLER PUT — GESTIÓN DE LISTAS PERSONALIZADAS Y FAVORITOS EN SUPABASE
 * ========================================================================== */

/**
 * Sincroniza las listas y favoritos del comprador autenticado en `tbl_listas_cliente` y `tbl_lista_items`
 * según `body.accion`: `'crear_lista'`, `'eliminar_lista'` (protegiendo favoritos), `'alternar_item'`,
 * `'actualizar_cantidad'` (rango 1..99) y `'quitar_item'`.
 *
 * @param {Request} request - Petición HTTP autenticada con `{ accion, ... }`.
 * @returns {Promise<NextResponse>} JSON con el arreglo actualizado `{ listas }` (y `nuevaId` o `agregado` según la acción).
 */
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

    /**
     * Resuelve el `id_lista` en BD validando pertenencia al cliente autenticado, o asegura la
     * existencia de la lista única de favoritos cuando se recibe `'favoritos'` o valor vacío.
     *
     * @param {string|number|null|undefined} idListaParam - Identificador solicitado por el frontend.
     * @returns {Promise<string|number>} `id_lista` verificado en `tbl_listas_cliente`.
     */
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

/* ============================================================================
 * 5. HANDLER POST — AUTOFACTURACIÓN CFDI 4.0 DE PEDIDOS
 * ========================================================================== */

/**
 * Emite el registro de autofactura CFDI 4.0 para un pedido perteneciente al cliente autenticado:
 * - Valida integridad de datos fiscales (RFC, Razón Social, Régimen Fiscal y C.P. de 5 dígitos).
 * - Verifica que el pedido corresponda al cliente, no esté cancelado/rechazado y no tenga ya una
 *   factura vigente (`409 Conflict`).
 * - Desglosa subtotal e IVA (16%) contemplando el total pagado más el saldo a favor aplicado, y
 *   guarda el comprobante en `tbl_facturas_clientes`.
 *
 * @param {Request} request - Petición HTTP autenticada con `folio_pedido` o `id_pedido` y opcionalmente datos fiscales.
 * @returns {Promise<NextResponse>} JSON con `{ factura }` (`201`) o error de validación/negocio.
 */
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