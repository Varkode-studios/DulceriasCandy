// Ruta: src/lib/erp/notificaciones.js

export const EVENTO_TOAST_ERP = 'sige-candy:toast';

export function notificarErp({
  tipo = 'exito', // 'exito' | 'info' | 'alerta' | 'error'
  titulo = '',
  mensaje = '',
  duracion = 4200
}) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(EVENTO_TOAST_ERP, {
      detail: {
        id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        tipo,
        titulo,
        mensaje,
        duracion
      }
    })
  );
}

export const notificarExito = (titulo, mensaje = '') =>
  notificarErp({ tipo: 'exito', titulo, mensaje });

export const notificarInfo = (titulo, mensaje = '') =>
  notificarErp({ tipo: 'info', titulo, mensaje });

export const notificarAlerta = (titulo, mensaje = '') =>
  notificarErp({ tipo: 'alerta', titulo, mensaje, duracion: 5000 });

export const notificarError = (titulo, mensaje = '') =>
  notificarErp({ tipo: 'error', titulo, mensaje, duracion: 5500 });