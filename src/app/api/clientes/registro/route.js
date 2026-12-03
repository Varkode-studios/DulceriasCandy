// Ruta: src/app/api/clientes/registro/route.js
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { enviarCorreoBienvenidaCliente } from '@/lib/email/correoBienvenidaCliente';

export const runtime = 'nodejs';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceKey) {
    throw new Error('Faltan credenciales de Supabase en .env.local (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).');
  }

  return createClient(url, serviceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

function obtenerOrigen(request) {
  if (process.env.NEXT_PUBLIC_SITE_URL?.trim()) {
    return process.env.NEXT_PUBLIC_SITE_URL.trim();
  }
  const originHeader = request.headers.get('origin');
  if (originHeader) return originHeader;
  try {
    return new URL(request.url).origin;
  } catch {
    return 'https://dulceriascandy.com';
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const nombre = String(body.nombre || body.nombre_completo || '').trim();
    const correo = String(body.correo || body.email || '').trim().toLowerCase();
    const tel = String(body.tel || body.telefono || '').replace(/\D/g, '');
    const clave = String(body.clave || body.password || '');
    const promos = Boolean(body.promos ?? body.acepta_promos_wa ?? false);

    if (nombre.length < 2) {
      return NextResponse.json({ error: 'Escribe tu nombre completo.' }, { status: 400 });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) {
      return NextResponse.json({ error: 'Ingresa un correo electrónico válido.' }, { status: 400 });
    }
    if (!/^\d{10}$/.test(tel)) {
      return NextResponse.json({ error: 'Escribe los 10 dígitos de tu celular.' }, { status: 400 });
    }
    if (clave.length < 8) {
      return NextResponse.json({ error: 'La contraseña debe tener al menos 8 caracteres.' }, { status: 400 });
    }

    const supabaseAdmin = getSupabaseAdmin();

    // Verificar si el correo ya pertenece a un colaborador del ERP
    const { data: esPersonalErp } = await supabaseAdmin
      .from('tbl_perfiles_usuarios')
      .select('id_usuario')
      .eq('email', correo)
      .maybeSingle();

    if (esPersonalErp) {
      return NextResponse.json(
        { error: 'Este correo pertenece a una cuenta interna de SIGE Candy. Usa otro correo para tu cuenta de cliente.' },
        { status: 409 }
      );
    }

    // 1. Crear usuario en Supabase Auth con acceso inmediato (email_confirm: true)
    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email: correo,
      password: clave,
      email_confirm: true,
      user_metadata: {
        nombre_completo: nombre,
        telefono: tel,
        acepta_promos_wa: promos,
        tipo_cuenta: 'cliente',
      },
    });

    if (authError || !authData?.user) {
      const msg = String(authError?.message || '').toLowerCase();
      if (msg.includes('already') || msg.includes('exists') || msg.includes('registered')) {
        return NextResponse.json(
          { error: 'Ese correo ya tiene una cuenta registrada. Inicia sesión para continuar.' },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: authError?.message || 'No pudimos crear tu cuenta en este momento.' },
        { status: 400 }
      );
    }

    const idCliente = authData.user.id;

    // 2. Guardar expediente del cliente en tbl_clientes (siempre inicia como Menudeo)
    const { data: clienteCreado, error: clienteError } = await supabaseAdmin
      .from('tbl_clientes')
      .upsert(
        {
          id_cliente: idCliente,
          nombre_completo: nombre,
          correo,
          telefono: tel,
          acepta_promos_wa: promos,
          tipo_cliente: 'menudeo',
          es_miembro_plus: false,
          plus_manual: false,
          saldo_a_favor: 0,
          activo: true,
        },
        { onConflict: 'id_cliente' }
      )
      .select(
        'id_cliente, nombre_completo, correo, telefono, acepta_promos_wa, tipo_cliente, es_miembro_plus, saldo_a_favor'
      )
      .single();

    if (clienteError) {
      // Rollback en Auth para no dejar cuentas huérfanas
      await supabaseAdmin.auth.admin.deleteUser(idCliente);
      return NextResponse.json(
        { error: `No se pudo guardar tu perfil de cliente: ${clienteError.message}` },
        { status: 500 }
      );
    }

    // 3. Enviar correo informativo de bienvenida desde administracion@dulceriascandy.com
    let correoEnviado = false;
    try {
      const resCorreo = await enviarCorreoBienvenidaCliente({
        nombre,
        correo,
        urlSitio: obtenerOrigen(request),
      });
      correoEnviado = Boolean(resCorreo?.enviado);
    } catch (errCorreo) {
      console.error('[API Registro Cliente] Error al enviar correo de bienvenida:', errCorreo);
    }

    return NextResponse.json(
      {
        cliente: clienteCreado,
        correo_enviado: correoEnviado,
        mensaje: correoEnviado
          ? 'Cuenta creada con éxito. Te enviamos un correo de bienvenida.'
          : 'Cuenta creada con éxito.',
      },
      { status: 201 }
    );
  } catch (err) {
    console.error('[API Registro Cliente] Error inesperado:', err);
    return NextResponse.json(
      { error: err.message || 'Error interno al registrar el cliente.' },
      { status: 500 }
    );
  }
}