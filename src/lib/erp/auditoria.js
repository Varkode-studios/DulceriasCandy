/**
 * @module src/lib/erp/auditoria
 * @description Librería de trazabilidad y auditoría operativa para **SIGE Candy**.
 * Registra accesos, cierres de sesión, intentos fallidos y cambios administrativos de los
 * distintos módulos internos en la tabla `tbl_bitacora_auditoria` de Supabase.
 *
 * Diseño y resiliencia:
 * - Toma la identidad del operador desde el parámetro `usuario` o, en su defecto, desde
 *   `localStorage.getItem('candy_erp_sesion')` en el navegador.
 * - Todos los registros capturan errores sin lanzar excepciones para que una falla temporal
 *   en la bitácora jamás bloquee la operación crítica de almacén, catálogo o inicio de sesión.
 */

/** Catálogo normalizado de nombres de módulos registrados en `tbl_bitacora_auditoria`. */
export const MODULOS_AUDITORIA = {
  ACCESOS: 'Accesos y Seguridad',
  CATALOGO: 'Catálogo y Precios',
  ALMACEN: 'Almacén 2 Norte',
  SURTIDO: 'Surtido y Corte 4:30',
  ENTREGAS: 'Recepción y Entrega QR',
  CRM: 'CRM y Garantías 24h',
  USUARIOS: 'Usuarios y Roles'
};

/**
 * Construye un resumen legible de navegador y sistema operativo (ej. `"Chrome en Windows"`)
 * a partir de `navigator.userAgent` para enriquecer las bitácoras de seguridad.
 *
 * @returns {string} Resumen del dispositivo cliente o `'Servidor'` en entorno SSR/Node.
 */
export function obtenerResumenDispositivo() {
  if (typeof navigator === 'undefined') return 'Servidor';
  const ua = navigator.userAgent || '';

  let navegador = 'Navegador';
  if (ua.includes('Edg/')) navegador = 'Edge';
  else if (ua.includes('Chrome/')) navegador = 'Chrome';
  else if (ua.includes('Firefox/')) navegador = 'Firefox';
  else if (ua.includes('Safari/')) navegador = 'Safari';

  let sistema = 'Equipo';
  if (ua.includes('Windows')) sistema = 'Windows';
  else if (ua.includes('Mac OS')) sistema = 'macOS';
  else if (ua.includes('Android')) sistema = 'Android';
  else if (ua.includes('iPhone') || ua.includes('iPad')) sistema = 'iOS';
  else if (ua.includes('Linux')) sistema = 'Linux';

  return `${navegador} en ${sistema}`;
}

/**
 * Lee la sesión activa de SIGE Candy almacenada en `localStorage` (`candy_erp_sesion`).
 *
 * @returns {Object|null} Objeto de sesión del colaborador o `null` si no existe o falla el parseo.
 */
function leerSesionLocal() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem('candy_erp_sesion');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Inserta un evento genérico de auditoría en `tbl_bitacora_auditoria`.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase - Cliente Supabase activo.
 * @param {Object} datos - Metadatos del movimiento a registrar.
 * @param {string} [datos.modulo=MODULOS_AUDITORIA.ACCESOS] - Nombre del módulo funcional en SIGE Candy.
 * @param {string} datos.tipo_accion - Código de acción en mayúsculas (ej. `'INICIO_SESION'`, `'EDICION_PRECIO'`).
 * @param {string|number} [datos.id_referencia=''] - Identificador del registro afectado.
 * @param {string} [datos.nombre_referencia=''] - Etiqueta legible de la entidad afectada.
 * @param {string} [datos.descripcion_cambio=''] - Explicación humana del cambio realizado.
 * @param {string|null} [datos.valor_anterior=null] - Estado previo (texto o JSON serializado).
 * @param {string|null} [datos.valor_nuevo=null] - Estado resultante (texto o JSON serializado).
 * @param {Object|null} [datos.usuario=null] - Operador responsable; si se omite se intenta leer de `candy_erp_sesion`.
 * @returns {Promise<{ ok: boolean, error?: any }>} Indicador de éxito sin propagar excepciones.
 */
export async function registrarAuditoria(
  supabase,
  {
    modulo = MODULOS_AUDITORIA.ACCESOS,
    tipo_accion,
    id_referencia = '',
    nombre_referencia = '',
    descripcion_cambio = '',
    valor_anterior = null,
    valor_nuevo = null,
    usuario = null
  }
) {
  if (!supabase || !tipo_accion) return { ok: false };

  const sesion = usuario || leerSesionLocal() || {};

  try {
    const { error } = await supabase.from('tbl_bitacora_auditoria').insert([
      {
        modulo,
        tipo_accion,
        id_referencia: String(id_referencia || ''),
        nombre_referencia: nombre_referencia || 'Evento del sistema',
        descripcion_cambio,
        valor_anterior,
        valor_nuevo,
        usuario_id: sesion.id_usuario || null,
        usuario_nombre: sesion.nombre || sesion.nombre_completo || 'Usuario del sistema',
        usuario_correo: sesion.correo || sesion.email || null,
        usuario_rol: sesion.rol || 'sin_rol'
      }
    ]);

    if (error) {
      console.warn('[SIGE Auditoría]:', error.message);
      return { ok: false, error };
    }
    return { ok: true };
  } catch (err) {
    console.warn('[SIGE Auditoría]:', err.message);
    return { ok: false, error: err };
  }
}

/**
 * Registra en `tbl_bitacora_auditoria` un inicio de sesión exitoso en SIGE Candy junto con el dispositivo detectado.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase - Cliente Supabase activo.
 * @param {Object} usuario - Datos del colaborador autenticado (`id_usuario`, `nombre`, `correo`, `rol`).
 * @returns {Promise<{ ok: boolean, error?: any }>} Resultado del registro en bitácora.
 */
export async function registrarInicioSesion(supabase, usuario) {
  const dispositivo = obtenerResumenDispositivo();
  return registrarAuditoria(supabase, {
    modulo: MODULOS_AUDITORIA.ACCESOS,
    tipo_accion: 'INICIO_SESION',
    id_referencia: usuario?.rol || 'sesion',
    nombre_referencia: usuario?.nombre || usuario?.correo || 'Colaborador',
    descripcion_cambio: `Inició sesión en SIGE Candy desde ${dispositivo}`,
    valor_anterior: 'Desconectado',
    valor_nuevo: `Sesión activa (${usuario?.rol || 'admin'})`,
    usuario
  });
}

/**
 * Registra el cierre voluntario de sesión de un colaborador en SIGE Candy.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase - Cliente Supabase activo.
 * @param {Object} usuario - Datos del colaborador que cierra sesión.
 * @returns {Promise<{ ok: boolean, error?: any }>} Resultado del registro en bitácora.
 */
export async function registrarCierreSesion(supabase, usuario) {
  const dispositivo = obtenerResumenDispositivo();
  return registrarAuditoria(supabase, {
    modulo: MODULOS_AUDITORIA.ACCESOS,
    tipo_accion: 'CIERRE_SESION',
    id_referencia: usuario?.rol || 'sesion',
    nombre_referencia: usuario?.nombre || usuario?.correo || 'Colaborador',
    descripcion_cambio: `Cerró sesión voluntariamente desde ${dispositivo}`,
    valor_anterior: 'Sesión activa',
    valor_nuevo: 'Sesión cerrada',
    usuario
  });
}

/**
 * Registra un intento de acceso rechazado en el login corporativo de SIGE Candy
 * (credenciales inválidas, cuenta dada de baja o cliente intentando entrar al Back-Office, regla `RN_S01`).
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase - Cliente Supabase activo.
 * @param {Object} datos - Contexto del rechazo.
 * @param {string} [datos.correo] - Correo utilizado en el intento.
 * @param {string} [datos.motivo] - Razón legible del bloqueo.
 * @returns {Promise<{ ok: boolean, error?: any }>} Resultado del registro en bitácora.
 */
export async function registrarIntentoFallido(supabase, { correo, motivo }) {
  const dispositivo = obtenerResumenDispositivo();
  return registrarAuditoria(supabase, {
    modulo: MODULOS_AUDITORIA.ACCESOS,
    tipo_accion: 'INTENTO_FALLIDO',
    id_referencia: correo || 'desconocido',
    nombre_referencia: correo || 'Correo no especificado',
    descripcion_cambio: `Intento de acceso rechazado desde ${dispositivo}: ${motivo || 'Credenciales inválidas'}`,
    valor_anterior: 'Sin acceso',
    valor_nuevo: 'Bloqueado',
    usuario: {
      id_usuario: null,
      nombre: correo || 'Acceso no autorizado',
      correo: correo || null,
      rol: 'externo'
    }
  });
}