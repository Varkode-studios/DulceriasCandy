'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { registrarCierreSesion } from '@/lib/erp/auditoria';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpToastHost from '@/components/erp/ErpToastHost';

const MODULOS_OPERACION = [
  { href: '/dashboard', nombre: 'Panel Ejecutivo', icono: 'dashboard', roles: ['admin', 'almacen_2norte', 'cajero_sucursal', 'asesor_crm'] },
  { href: '/catalogo-admin', nombre: 'Catálogo y Precios', icono: 'tag', roles: ['admin'] },
  { href: '/almacen-peps', nombre: 'Almacén 2 Norte', icono: 'box', roles: ['admin', 'almacen_2norte'] },
  { href: '/surtido-picking', nombre: 'Surtido y Corte 4:30', icono: 'clipboard', roles: ['admin', 'almacen_2norte'] },
  { href: '/entrega-qr', nombre: 'Recepción y Entrega QR', icono: 'qrcode', roles: ['admin', 'cajero_sucursal'] },
  { href: '/crm-cotizaciones', nombre: 'CRM y Garantías 24h', icono: 'users', roles: ['admin', 'asesor_crm'] }
];

const MODULOS_ADMIN = [
  { href: '/metricas', nombre: 'Métricas', icono: 'dashboard', roles: ['admin'] },
  { href: '/auditoria', nombre: 'Bitácora y Accesos', icono: 'lock', roles: ['admin'] },
  { href: '/usuarios-admin', nombre: 'Usuarios y Accesos', icono: 'shield', roles: ['admin'] }
];

const TODOS_MODULOS_FIJOS = [...MODULOS_OPERACION, ...MODULOS_ADMIN];

const ETIQUETA_ROL = {
  admin: 'Dirección / Administrador',
  almacen_2norte: 'Jefe de Almacén 2 Norte',
  cajero_sucursal: 'Operador Punto de Venta',
  asesor_crm: 'Ejecutivo Comercial CRM'
};

const ICONOS_DISPONIBLES = [
  { id: 'truck', label: 'Logística / Proveedores' },
  { id: 'building', label: 'Sucursales / Corporativo' },
  { id: 'folder', label: 'Archivo / Documentación' },
  { id: 'shield', label: 'Auditoría / Calidad' },
  { id: 'box', label: 'Inventario / Insumos' },
  { id: 'users', label: 'Personal / Recursos Humanos' }
];

export default function ErpLayout({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [usuario, setUsuario] = useState(null);
  const [modulosDinamicos, setModulosDinamicos] = useState([]);
  const [horaPuebla, setHoraPuebla] = useState('');
  const [antesDeCorte, setAntesDeCorte] = useState(true);
  const [modalAbierto, setModalAbierto] = useState(false);
  const [cerrandoModal, setCerrandoModal] = useState(false);
  const [cerrandoSesion, setCerrandoSesion] = useState(false);

  const [nuevoModulo, setNuevoModulo] = useState({
    nombre_modulo: '',
    area_departamento: 'Operaciones',
    icono: 'truck',
    descripcion: '',
    campos_texto: 'Empresa, Responsable, Teléfono, Estatus'
  });

  useEffect(() => {
    const actualizarReloj = () => {
      const ahora = new Date();
      const formato = new Intl.DateTimeFormat('es-MX', {
        timeZone: 'America/Mexico_City',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).format(ahora);
      setHoraPuebla(formato);
      setAntesDeCorte(formato <= '16:30:00');
    };
    actualizarReloj();
    const timer = setInterval(actualizarReloj, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (pathname === '/login') {
      setCerrandoSesion(false);
      return;
    }

    const sesionGuardada = localStorage.getItem('candy_erp_sesion');
    if (!sesionGuardada) {
      router.push('/login');
      return;
    }
    try {
      setUsuario(JSON.parse(sesionGuardada));
    } catch {
      router.push('/login');
    }

    cargarModulosDinamicos();

    const canal = supabase
      .channel('menu-modulos-erp')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_modulos_erp' }, () => {
        cargarModulosDinamicos();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(canal);
    };
  }, [pathname, router, supabase]);

  function cerrarModalModulo() {
    if (cerrandoModal) return;
    setCerrandoModal(true);
    setTimeout(() => {
      setModalAbierto(false);
      setCerrandoModal(false);
    }, 200);
  }

  useEffect(() => {
    if (!modalAbierto) return;
    const alEscape = e => {
      if (e.key === 'Escape') cerrarModalModulo();
    };
    document.addEventListener('keydown', alEscape);
    return () => document.removeEventListener('keydown', alEscape);
  }, [modalAbierto, cerrandoModal]);

  async function cargarModulosDinamicos() {
    const { data } = await supabase
      .from('tbl_modulos_erp')
      .select('*')
      .eq('activo', true)
      .order('id_modulo');
    if (data) setModulosDinamicos(data);
  }

  async function crearModuloDinamico(e) {
    e.preventDefault();
    const slug = nuevoModulo.nombre_modulo
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');

    const listaCampos = nuevoModulo.campos_texto
      .split(',')
      .map(c => c.trim())
      .filter(Boolean);

    const nombreCreado = nuevoModulo.nombre_modulo.trim();

    const { error } = await supabase.from('tbl_modulos_erp').insert([{
      nombre_modulo: nombreCreado,
      slug,
      area_departamento: nuevoModulo.area_departamento,
      icono: nuevoModulo.icono || 'folder',
      descripcion: nuevoModulo.descripcion,
      roles_permitidos: ['admin', 'almacen_2norte', 'cajero_sucursal', 'asesor_crm'],
      campos_json: listaCampos.length > 0 ? listaCampos : ['Concepto', 'Detalle']
    }]);

    if (!error) {
      cerrarModalModulo();
      setNuevoModulo({
        nombre_modulo: '',
        area_departamento: 'Operaciones',
        icono: 'truck',
        descripcion: '',
        campos_texto: 'Empresa, Responsable, Teléfono, Estatus'
      });
      await cargarModulosDinamicos();
      notificarExito('Área creada', `El módulo "${nombreCreado}" ya está disponible en el menú.`);
      router.push(`/modulo/${slug}`);
    } else {
      notificarError('Error al crear módulo', error.message);
    }
  }

  async function cerrarSesion() {
    if (cerrandoSesion) return;
    setCerrandoSesion(true);

    try {
      if (usuario) {
        await registrarCierreSesion(supabase, usuario);
      }
    } catch (_) {}

    localStorage.removeItem('candy_erp_sesion');
    await supabase.auth.signOut();
    setUsuario(null);
    router.push('/login');
  }

  if (pathname === '/login') {
    return <>{children}</>;
  }

  if (!usuario) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--fondo)', fontSize: 13.5, color: 'var(--texto-2)' }}>
        Cargando entorno corporativo SIGE Candy...
      </div>
    );
  }

  const modulosOperacionPermitidos = MODULOS_OPERACION.filter(m => m.roles.includes(usuario.rol));
  const modulosAdminPermitidos = MODULOS_ADMIN.filter(m => m.roles.includes(usuario.rol));
  const moduloFijoActual = TODOS_MODULOS_FIJOS.find(m => m.href === pathname);
  const moduloDinamicoActual = modulosDinamicos.find(m => `/modulo/${m.slug}` === pathname);
  const tituloActual = moduloFijoActual?.nombre || moduloDinamicoActual?.nombre_modulo || 'Módulo Operativo';

  return (
    <div className="erp-shell">
      <style>{`
        .erp-layout-overlay {
          position: fixed;
          inset: 0;
          background: rgba(24, 10, 34, 0.55);
          backdrop-filter: blur(4px);
          z-index: 110;
          display: grid;
          place-items: center;
          padding: 16px;
          animation: erpLayFadeIn 0.2s ease forwards;
        }
        .erp-layout-overlay.saliendo {
          animation: erpLayFadeOut 0.2s ease forwards;
        }
        .erp-layout-modal {
          width: min(520px, 100%);
          margin: 0;
          animation: erpLayModalIn 0.22s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .erp-layout-modal.saliendo {
          animation: erpLayModalOut 0.2s cubic-bezier(0.4, 0, 1, 1) forwards;
        }
        @keyframes erpLayFadeIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes erpLayFadeOut { from { opacity: 1; } to { opacity: 0; } }
        @keyframes erpLayModalIn {
          from { opacity: 0; transform: translateY(12px) scale(0.97); }
          to   { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes erpLayModalOut {
          from { opacity: 1; transform: translateY(0) scale(1); }
          to   { opacity: 0; transform: translateY(12px) scale(0.97); }
        }
      `}</style>

      <aside className="erp-sidebar">
        <div className="erp-sidebar__brand">
          <img src="/img/LOGO CANDY.png" alt="Dulcerías Candy" onError={e => { e.currentTarget.src = '/img/ICONO.png'; }} />
          <div>
            <span className="erp-sidebar__tag">SIGE Candy</span>
            <p style={{ fontSize: 11.5, marginTop: 3, color: 'rgba(255,255,255,0.7)', fontWeight: 500 }}>
              Sucursal 2 Norte
            </p>
          </div>
        </div>

        <p className="erp-nav__grupo">Operación Principal</p>
        <nav>
          {modulosOperacionPermitidos.map(m => {
            const activo = pathname === m.href;
            return (
              <Link
                key={m.href}
                href={m.href}
                className={`erp-nav__link ${activo ? 'erp-nav__link--activo' : ''}`}
              >
                <ErpIcon name={m.icono} size={17} />
                <span style={{ flex: 1 }}>{m.nombre}</span>
              </Link>
            );
          })}
        </nav>

        {modulosAdminPermitidos.length > 0 && (
          <>
            <p className="erp-nav__grupo">Administración</p>
            <nav>
              {modulosAdminPermitidos.map(m => {
                const activo = pathname === m.href;
                return (
                  <Link
                    key={m.href}
                    href={m.href}
                    className={`erp-nav__link ${activo ? 'erp-nav__link--activo' : ''}`}
                  >
                    <ErpIcon name={m.icono} size={17} />
                    <span style={{ flex: 1 }}>{m.nombre}</span>
                  </Link>
                );
              })}
            </nav>
          </>
        )}

        <p className="erp-nav__grupo">Áreas Personalizadas</p>
        <nav style={{ flex: 1 }}>
          {modulosDinamicos.map(mod => {
            const ruta = `/modulo/${mod.slug}`;
            const activo = pathname === ruta;
            const nombreIcono = ['truck', 'building', 'folder', 'shield', 'box', 'users'].includes(mod.icono)
              ? mod.icono
              : 'folder';
            return (
              <Link
                key={mod.id_modulo}
                href={ruta}
                className={`erp-nav__link ${activo ? 'erp-nav__link--activo' : ''}`}
              >
                <ErpIcon name={nombreIcono} size={17} />
                <div style={{ flex: 1, lineHeight: 1.25 }}>
                  <div style={{ fontSize: 13 }}>{mod.nombre_modulo}</div>
                  <small style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.5)' }}>{mod.area_departamento}</small>
                </div>
              </Link>
            );
          })}

          {usuario.rol === 'admin' && (
            <button
              onClick={() => {
                setCerrandoModal(false);
                setModalAbierto(true);
              }}
              className="erp-nav__link"
              style={{
                marginTop: 10,
                border: '1px dashed rgba(254, 221, 0, 0.35)',
                color: 'var(--amarillo)',
                fontWeight: 600
              }}
            >
              <ErpIcon name="plus" size={16} />
              <span>Nueva Área / Módulo</span>
            </button>
          )}
        </nav>

        <div style={{ borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 12, marginTop: 12 }}>
          <a href="/" target="_blank" rel="noopener noreferrer" className="erp-nav__link" style={{ color: 'rgba(255,255,255,0.8)' }}>
            <ErpIcon name="store" size={16} />
            <span style={{ flex: 1 }}>Tienda en Línea</span>
            <ErpIcon name="external" size={13} style={{ opacity: 0.6 }} />
          </a>
          <button
            onClick={cerrarSesion}
            disabled={cerrandoSesion}
            className="erp-nav__link"
            style={{ color: '#FF9494', opacity: cerrandoSesion ? 0.6 : 1 }}
          >
            <ErpIcon name="logout" size={16} />
            <span>{cerrandoSesion ? 'Cerrando sesión...' : 'Cerrar Sesión'}</span>
          </button>
        </div>
      </aside>

      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <header className="erp-topbar" style={{ zIndex: 60 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <span style={{ color: 'var(--tenue)', fontWeight: 500 }}>SIGE Candy</span>
            <span style={{ color: 'var(--linea-2)' }}>/</span>
            <span style={{ fontWeight: 700, color: 'var(--texto)' }}>
              {tituloActual}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <span className={`erp-badge ${antesDeCorte ? 'erp-badge--verde' : 'erp-badge--amarillo'}`}>
              <span className="erp-badge__dot" />
              <ErpIcon name="clock" size={13} />
              <span>
                Puebla {horaPuebla} · {antesDeCorte ? 'Surtido Inmediato (< 16:30)' : 'Turno Siguiente (> 16:30)'}
              </span>
            </span>

            <div style={{ height: 24, width: 1, background: 'var(--linea)' }} />

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ textAlign: 'right', lineHeight: 1.2 }}>
                <b style={{ fontSize: 13, display: 'block', color: 'var(--texto)' }}>{usuario.nombre}</b>
                <small style={{ fontSize: 11, color: 'var(--texto-2)', fontWeight: 600 }}>
                  {ETIQUETA_ROL[usuario.rol] || usuario.rol}
                </small>
              </div>
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 8,
                  background: 'var(--uva)',
                  color: 'var(--amarillo)',
                  display: 'grid',
                  placeItems: 'center',
                  fontWeight: 700,
                  fontSize: 13
                }}
              >
                {usuario.nombre?.charAt(0).toUpperCase()}
              </div>
            </div>
          </div>
        </header>

        <main key={pathname} className="erp-main erp-page-transition">{children}</main>
      </div>

      {modalAbierto && (
        <div
          className={`erp-layout-overlay ${cerrandoModal ? 'saliendo' : ''}`}
          onClick={cerrarModalModulo}
        >
          <form
            onSubmit={crearModuloDinamico}
            onClick={e => e.stopPropagation()}
            className={`erp-card erp-layout-modal ${cerrandoModal ? 'saliendo' : ''}`}
          >
            <div className="erp-card__header">
              <div className="erp-card__title">
                <ErpIcon name="plus" size={18} style={{ color: 'var(--marca)' }} />
                <span>Registrar Nueva Área o Módulo en SIGE Candy</span>
              </div>
              <button type="button" onClick={cerrarModalModulo} className="cerrar">✕</button>
            </div>

            <div style={{ display: 'grid', gap: 14 }}>
              <div>
                <label className="erp-label">Nombre del Módulo *</label>
                <input
                  required
                  className="erp-input"
                  placeholder="Nombre del departamento o módulo"
                  value={nuevoModulo.nombre_modulo}
                  onChange={e => setNuevoModulo({ ...nuevoModulo, nombre_modulo: e.target.value })}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label className="erp-label">Departamento / Área *</label>
                  <input
                    required
                    className="erp-input"
                    placeholder="Área operativa responsable"
                    value={nuevoModulo.area_departamento}
                    onChange={e => setNuevoModulo({ ...nuevoModulo, area_departamento: e.target.value })}
                  />
                </div>
                <div>
                  <label className="erp-label">Ícono Corporativo</label>
                  <select
                    className="erp-select"
                    value={nuevoModulo.icono}
                    onChange={e => setNuevoModulo({ ...nuevoModulo, icono: e.target.value })}
                  >
                    {ICONOS_DISPONIBLES.map(ic => (
                      <option key={ic.id} value={ic.id}>{ic.label}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="erp-label">Objetivo operativo del módulo</label>
                <input
                  className="erp-input"
                  placeholder="Descripción breve de las funciones del área"
                  value={nuevoModulo.descripcion}
                  onChange={e => setNuevoModulo({ ...nuevoModulo, descripcion: e.target.value })}
                />
              </div>

              <div>
                <label className="erp-label">Campos de captura (separados por coma) *</label>
                <input
                  required
                  className="erp-input"
                  value={nuevoModulo.campos_texto}
                  onChange={e => setNuevoModulo({ ...nuevoModulo, campos_texto: e.target.value })}
                />
                <small style={{ fontSize: 11.5, color: 'var(--tenue)', display: 'block', marginTop: 4 }}>
                  Se generará la estructura de tabla y formulario automáticamente en la base de datos.
                </small>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 22, paddingTop: 14, borderTop: '1px solid var(--linea)' }}>
              <button type="button" onClick={cerrarModalModulo} className="erp-btn erp-btn--secundario">
                Cancelar
              </button>
              <button type="submit" className="erp-btn erp-btn--primario">
                <ErpIcon name="check" size={16} />
                <span>Crear Módulo</span>
              </button>
            </div>
          </form>
        </div>
      )}

      <ErpToastHost />
    </div>
  );
}