'use client';

/**
 * @module src/components/erp/ErpSubidaMasivaFotos
 * @description Panel corporativo de carga masiva de carpetas de fotografías (ej. `FOTOS_PRODUCTOS_P1`
 * con 800+ imágenes) para SIGE Candy.
 *
 * Cómo funciona:
 * 1. Permite elegir una carpeta completa (`webkitdirectory`) o múltiples archivos de imagen.
 * 2. Ignora basura de macOS (`.DS_Store`, `._*`), agrupa automáticamente vistas (`_frente`,
 *    `_lado`, `_atras`) y las empareja contra `tbl_productos` (por SKU, `prefijo_foto` de Excel
 *    o similitud inteligente de nombre + presentación).
 * 3. Usa paginación de vista previa (20 grupos por página) y revoca `ObjectURL` al cambiar de
 *    página para que 800 PNGs nunca saturen la memoria RAM del navegador.
 * 4. Comprime cada foto a `.webp` preservando transparencia y sube con concurrencia controlada
 *    (5 cargas simultáneas) a `multimedia-candy/productos/<sku>/<orden>-<vista>.webp`,
 *    sincronizando `tbl_producto_imagenes` y `tbl_productos.imagen_url`, con pausa segura y
 *    opción de omitir productos ya fotografiados para reanudar lotes interrumpidos.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import { MODULOS_AUDITORIA, registrarAuditoria } from '@/lib/erp/auditoria';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import {
  agruparYEmparejarFotos,
  sincronizarGaleriaProducto,
  subirImagenProductoWebp,
} from '@/lib/erp/imagenesProducto';

const GRUPOS_POR_PAGINA = 20;
const CONCURRENCIA_SUBIDA = 5;

/**
 * Miniatura perezosa segura en memoria: genera `URL.createObjectURL` únicamente mientras
 * la tarjeta está montada en la página visible y lo libera al desmontar.
 *
 * @param {{ file: File, alt: string }} props
 * @returns {JSX.Element}
 */
function MiniaturaArchivoLocal({ file, alt }) {
  const [src, setSrc] = useState('');

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSrc(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  if (!src) {
    return (
      <div style={{ width: '100%', height: '100%', background: '#F3EEF8', borderRadius: 6 }} />
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
    />
  );
}

/**
 * Panel de subida masiva de carpeta de imágenes para el catálogo de SIGE Candy.
 *
 * @param {object} props
 * @param {object} props.supabase Cliente de Supabase navegador.
 * @param {Array<object>} [props.productos=[]] Lista completa de productos (`tbl_productos`).
 * @param {Record<number, Array<object>>} [props.imagenesPorProducto={}] Mapa `id_producto -> fotos actuales`.
 * @param {object} [props.usuarioActual] Perfil activo del operador para auditoría.
 * @param {Map<string, string>|null} [props.mapaPrefijosExcel=null] Mapa opcional `prefijo -> sku` desde Excel.
 * @param {() => void} [props.onCompletado] Callback al finalizar una subida masiva para recargar catálogo.
 * @param {() => void} [props.onCerrar] Callback para cerrar el panel.
 * @returns {JSX.Element}
 */
export default function ErpSubidaMasivaFotos({
  supabase,
  productos = [],
  imagenesPorProducto = {},
  usuarioActual,
  mapaPrefijosExcel = null,
  onCompletado,
  onCerrar,
}) {
  const carpetaInputRef = useRef(null);
  const archivosInputRef = useRef(null);
  const detenerRef = useRef(false);

  const [grupos, setGrupos] = useState([]);
  const [resumenLectura, setResumenLectura] = useState({ totalValidas: 0, ignorados: 0 });
  const [filtroEstado, setFiltroEstado] = useState('todos'); // 'todos' | 'emparejado' | 'revisar' | 'sin_producto'
  const [busqueda, setBusqueda] = useState('');
  const [omitirYaConFotos, setOmitirYaConFotos] = useState(false);
  const [pagina, setPagina] = useState(1);
  const [arrastrando, setArrastrando] = useState(false);

  const [subiendo, setSubiendo] = useState(false);
  const [progreso, setProgreso] = useState({
    fotosProcesadas: 0,
    fotosTotales: 0,
    productosCompletados: 0,
    productosTotales: 0,
    ahorroAcumulado: 0,
    errores: [],
    pausado: false,
  });
  const [reporteFinal, setReporteFinal] = useState(null);

  const mapaProductos = useMemo(() => {
    const m = new Map();
    for (const p of productos) {
      m.set(String(p.id_producto), p);
    }
    return m;
  }, [productos]);

  const opcionesProductoSelect = useMemo(() => {
    return [
      { value: '', label: '— Sin asignar producto —' },
      ...productos.map(p => ({
        value: String(p.id_producto),
        label: `${p.nombre_dulce}${p.presentacion ? ` (${p.presentacion})` : ''}`,
        badge: p.codigo_barras,
      })),
    ];
  }, [productos]);

  /**
   * Analiza y agrupa la carpeta o lote de fotografías seleccionadas por el operador.
   *
   * @param {FileList|File[]} files Archivos entrantes.
   * @returns {void}
   */
  function analizarArchivos(files) {
    const res = agruparYEmparejarFotos(files, productos, mapaPrefijosExcel);
    if (res.totalFotosValidas === 0) {
      notificarError(
        'Sin imágenes válidas',
        'No se encontraron archivos PNG, JPG o WEBP válidos en la selección.'
      );
      return;
    }

    const enriquecidos = res.grupos.map(g => ({
      ...g,
      incluir: g.estado === 'emparejado',
      subidoOk: false,
      errorSubida: '',
    }));

    setGrupos(enriquecidos);
    setResumenLectura({
      totalValidas: res.totalFotosValidas,
      ignorados: res.ignorados,
    });
    setReporteFinal(null);
    setFiltroEstado('todos');
    setBusqueda('');
    setPagina(1);
  }

  function asignarProductoAGrupo(claveGrupo, idProd) {
    setGrupos(prev =>
      prev.map(g => {
        if (g.clave !== claveGrupo) return g;
        const asignado = Boolean(idProd);
        return {
          ...g,
          idProductoAsignado: idProd,
          estado: asignado ? 'emparejado' : 'sin_producto',
          incluir: asignado,
          motivoMatch: asignado ? 'Asignado manualmente' : 'Sin asignar',
        };
      })
    );
  }

  function alternarIncluirGrupo(claveGrupo) {
    setGrupos(prev =>
      prev.map(g => (g.clave === claveGrupo ? { ...g, incluir: !g.incluir } : g))
    );
  }

  function confirmarTodasSugerencias() {
    setGrupos(prev =>
      prev.map(g =>
        g.estado === 'revisar' && g.idProductoAsignado
          ? {
              ...g,
              estado: 'emparejado',
              incluir: true,
              motivoMatch: 'Sugerencia confirmada',
            }
          : g
      )
    );
  }

  const contadores = useMemo(() => {
    let emparejados = 0;
    let revisar = 0;
    let sinProducto = 0;
    let listosParaSubir = 0;
    let fotosParaSubir = 0;

    for (const g of grupos) {
      if (g.estado === 'emparejado') emparejados++;
      else if (g.estado === 'revisar') revisar++;
      else sinProducto++;

      const yaTieneFotos =
        g.idProductoAsignado &&
        Array.isArray(imagenesPorProducto[Number(g.idProductoAsignado)]) &&
        imagenesPorProducto[Number(g.idProductoAsignado)].length > 0;

      if (g.incluir && g.idProductoAsignado && !g.subidoOk && (!omitirYaConFotos || !yaTieneFotos)) {
        listosParaSubir++;
        fotosParaSubir += g.archivos.length;
      }
    }

    return { emparejados, revisar, sinProducto, listosParaSubir, fotosParaSubir };
  }, [grupos, imagenesPorProducto, omitirYaConFotos]);

  const gruposFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return grupos.filter(g => {
      if (filtroEstado !== 'todos' && g.estado !== filtroEstado) return false;
      if (!q) return true;
      const prod = mapaProductos.get(g.idProductoAsignado);
      return (
        g.prefijoVisible.toLowerCase().includes(q) ||
        g.clave.includes(q) ||
        prod?.nombre_dulce?.toLowerCase().includes(q) ||
        prod?.codigo_barras?.toLowerCase().includes(q)
      );
    });
  }, [grupos, filtroEstado, busqueda, mapaProductos]);

  const totalPaginas = Math.max(1, Math.ceil(gruposFiltrados.length / GRUPOS_POR_PAGINA));
  const paginaSegura = Math.min(pagina, totalPaginas);
  const gruposPagina = gruposFiltrados.slice(
    (paginaSegura - 1) * GRUPOS_POR_PAGINA,
    paginaSegura * GRUPOS_POR_PAGINA
  );

  /**
   * Ejecuta la compresión a `.webp`, subida paralela controlada (5 fotos simultáneas)
   * y sincronización de `tbl_producto_imagenes` + `tbl_productos.imagen_url`.
   *
   * @returns {Promise<void>}
   */
  async function iniciarSubidaMasiva() {
    const cola = grupos.filter(g => {
      if (!g.incluir || !g.idProductoAsignado || g.subidoOk) return false;
      if (omitirYaConFotos) {
        const existentes = imagenesPorProducto[Number(g.idProductoAsignado)] || [];
        if (existentes.length > 0) return false;
      }
      return true;
    });

    if (cola.length === 0) {
      notificarError(
        'Nada por subir',
        'No hay grupos emparejados seleccionados (o todos los productos ya tienen fotos cargadas).'
      );
      return;
    }

    const totalFotos = cola.reduce((acc, g) => acc + g.archivos.length, 0);
    detenerRef.current = false;
    setSubiendo(true);
    setReporteFinal(null);
    setProgreso({
      fotosProcesadas: 0,
      fotosTotales: totalFotos,
      productosCompletados: 0,
      productosTotales: cola.length,
      ahorroAcumulado: 0,
      errores: [],
      pausado: false,
    });

    let fotosProcesadas = 0;
    let productosCompletados = 0;
    let ahorroSuma = 0;
    const errores = [];

    for (const grupo of cola) {
      if (detenerRef.current) break;

      const prod = mapaProductos.get(grupo.idProductoAsignado);
      if (!prod) continue;

      try {
        // Subir las fotos del producto en bloques de concurrencia controlada
        const resultadosSubida = new Array(grupo.archivos.length);
        let cursor = 0;

        const worker = async () => {
          while (cursor < grupo.archivos.length && !detenerRef.current) {
            const idx = cursor++;
            const item = grupo.archivos[idx];
            const sub = await subirImagenProductoWebp(supabase, item.file, {
              codigoBarras: prod.codigo_barras || String(prod.id_producto),
              orden: idx + 1,
              etiquetaVista: item.etiqueta_vista,
              bustCache: true,
            });
            resultadosSubida[idx] = {
              url: sub.url,
              storage_path: sub.storage_path,
              etiqueta_vista: item.etiqueta_vista,
              alt_text: prod.nombre_dulce,
            };
            fotosProcesadas += 1;
            ahorroSuma += sub.ahorroPct || 0;
            setProgreso(prev => ({
              ...prev,
              fotosProcesadas,
              ahorroAcumulado: ahorroSuma,
            }));
          }
        };

        const nWorkers = Math.min(CONCURRENCIA_SUBIDA, grupo.archivos.length);
        await Promise.all(Array.from({ length: nWorkers }, () => worker()));

        if (detenerRef.current) break;

        const fotosListas = resultadosSubida.filter(Boolean);
        await sincronizarGaleriaProducto(supabase, prod.id_producto, fotosListas, {
          nombreDulce: prod.nombre_dulce,
          usuarioNombre: usuarioActual?.nombre || 'Administrador',
        });

        productosCompletados += 1;
        setGrupos(prev =>
          prev.map(g => (g.clave === grupo.clave ? { ...g, subidoOk: true, errorSubida: '' } : g))
        );
        setProgreso(prev => ({
          ...prev,
          productosCompletados,
        }));
      } catch (err) {
        const msg = `${prod.nombre_dulce}: ${err.message}`;
        errores.push(msg);
        setGrupos(prev =>
          prev.map(g =>
            g.clave === grupo.clave ? { ...g, errorSubida: err.message } : g
          )
        );
        setProgreso(prev => ({
          ...prev,
          errores: [...prev.errores, msg],
        }));
      }
    }

    const fueDetenido = detenerRef.current;
    setSubiendo(false);
    setProgreso(prev => ({ ...prev, pausado: fueDetenido }));

    const ahorroProm = fotosProcesadas > 0 ? Math.round(ahorroSuma / fotosProcesadas) : 0;

    if (productosCompletados > 0) {
      await registrarAuditoria(supabase, {
        modulo: MODULOS_AUDITORIA.CATALOGO,
        tipo_accion: 'SUBIDA_MASIVA_FOTOS',
        id_referencia: 'lote_fotos',
        nombre_referencia: `${productosCompletados} producto(s) con galería`,
        descripcion_cambio: `Subida masiva WebP: ${fotosProcesadas} fotografía(s) en ${productosCompletados} producto(s) (ahorro promedio ${ahorroProm}%)`,
        valor_anterior: 'Sin galería / previa',
        valor_nuevo: `${fotosProcesadas} fotos WebP en multimedia-candy`,
        usuario: usuarioActual,
      });
      notificarExito(
        fueDetenido ? 'Subida pausada' : 'Subida masiva completada',
        `Se cargaron ${fotosProcesadas} fotos (.webp) en ${productosCompletados} producto(s).`
      );
      onCompletado?.();
    } else if (errores.length > 0) {
      notificarError('Error en subida masiva', errores[0]);
    }

    setReporteFinal({
      fotosProcesadas,
      productosCompletados,
      ahorroProm,
      errores,
      fueDetenido,
    });
  }

  const porcentajeProgreso =
    progreso.fotosTotales > 0
      ? Math.min(100, Math.round((progreso.fotosProcesadas / progreso.fotosTotales) * 100))
      : 0;

  return (
    <div
      className="erp-card"
      style={{
        margin: '0 0 18px',
        border: '1.5px solid #E5D6F2',
        background: '#FFFFFF',
      }}
    >
      <div className="erp-card__header" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="erp-card__title">
          <ErpIcon name="folder" size={18} style={{ color: 'var(--marca)' }} />
          <span>Subida Masiva de Carpeta de Fotos (WebP Automático)</span>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {grupos.length > 0 && !subiendo && (
            <button
              type="button"
              onClick={() => {
                setGrupos([]);
                setReporteFinal(null);
              }}
              className="erp-btn erp-btn--secundario"
              style={{ padding: '6px 11px', fontSize: 12 }}
            >
              Cambiar carpeta
            </button>
          )}
          {onCerrar && (
            <button type="button" onClick={onCerrar} className="cerrar" title="Cerrar panel">
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Inputs ocultos: carpeta completa (`webkitdirectory`) y archivos múltiples */}
      <input
        ref={carpetaInputRef}
        type="file"
        multiple
        webkitdirectory=""
        directory=""
        style={{ display: 'none' }}
        onChange={e => {
          if (e.target.files?.length) analizarArchivos(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={archivosInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={e => {
          if (e.target.files?.length) analizarArchivos(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Estado inicial: Selector de carpeta */}
      {grupos.length === 0 ? (
        <div
          onDragOver={e => {
            e.preventDefault();
            setArrastrando(true);
          }}
          onDragLeave={() => setArrastrando(false)}
          onDrop={e => {
            e.preventDefault();
            setArrastrando(false);
            if (e.dataTransfer.files?.length) analizarArchivos(e.dataTransfer.files);
          }}
          style={{
            border: `2px dashed ${arrastrando ? 'var(--marca)' : 'var(--linea-2)'}`,
            background: arrastrando ? '#FFF5FA' : '#FAF8FC',
            borderRadius: 14,
            padding: '28px 20px',
            textAlign: 'center',
            transition: 'all 0.16s ease',
          }}
        >
          <div
            style={{
              width: 50,
              height: 50,
              borderRadius: 14,
              background: '#FCE7F3',
              color: 'var(--marca)',
              display: 'grid',
              placeItems: 'center',
              margin: '0 auto 12px',
            }}
          >
            <ErpIcon name="folder" size={24} />
          </div>

          <h3 style={{ margin: '0 0 6px', fontSize: 15.5, fontWeight: 700, color: 'var(--texto)' }}>
            Selecciona tu carpeta completa (ej. FOTOS_PRODUCTOS_P1 con 800+ fotos)
          </h3>
          <p style={{ margin: '0 auto 18px', maxWidth: 560, fontSize: 12.5, color: 'var(--texto-2)', lineHeight: 1.5 }}>
            Agrupa automáticamente <b>_frente</b> (Portada), <b>_lado</b> y <b>_atras</b>, ignora archivos ocultos de macOS, empareja contra tus productos en catálogo/borradores y comprime todo a <b>.webp</b> antes de subir.
          </p>

          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => carpetaInputRef.current?.click()}
              className="erp-btn erp-btn--primario"
            >
              <ErpIcon name="folder" size={16} />
              <span>Seleccionar carpeta completa</span>
            </button>

            <button
              type="button"
              onClick={() => archivosInputRef.current?.click()}
              className="erp-btn erp-btn--secundario"
            >
              <ErpIcon name="plus" size={16} />
              <span>Elegir archivos sueltos</span>
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {/* Resumen ejecutivo del lote detectado */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#FAF7FC', border: '1px solid var(--linea)' }}>
              <small style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--tenue)', textTransform: 'uppercase' }}>
                Fotos Detectadas
              </small>
              <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--texto)' }}>
                {resumenLectura.totalValidas}
              </div>
              <small style={{ fontSize: 11, color: 'var(--texto-2)' }}>
                {grupos.length} producto(s) · {resumenLectura.ignorados} ocultos ignorados
              </small>
            </div>

            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#ECFDF5', border: '1px solid #A7F3D0' }}>
              <small style={{ fontSize: 10.5, fontWeight: 700, color: '#065F46', textTransform: 'uppercase' }}>
                Emparejados Listos
              </small>
              <div style={{ fontSize: 20, fontWeight: 800, color: '#047857' }}>
                {contadores.emparejados}
              </div>
              <small style={{ fontSize: 11, color: '#065F46' }}>
                {contadores.fotosParaSubir} fotos seleccionadas
              </small>
            </div>

            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#FFFBEB', border: '1px solid #FDE68A' }}>
              <small style={{ fontSize: 10.5, fontWeight: 700, color: '#92400E', textTransform: 'uppercase' }}>
                Por Confirmar
              </small>
              <div style={{ fontSize: 20, fontWeight: 800, color: '#B45309' }}>
                {contadores.revisar}
              </div>
              <small style={{ fontSize: 11, color: '#92400E' }}>
                Sugerencia automática a revisar
              </small>
            </div>

            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F8FAFC', border: '1px solid var(--linea)' }}>
              <small style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--tenue)', textTransform: 'uppercase' }}>
                Sin Producto Aún
              </small>
              <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--texto-2)' }}>
                {contadores.sinProducto}
              </div>
              <small style={{ fontSize: 11, color: 'var(--tenue)' }}>
                Puedes asignarlos manualmente
              </small>
            </div>
          </div>

          {/* Barra de progreso en vivo */}
          {(subiendo || reporteFinal) && (
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 10,
                background: reporteFinal && !reporteFinal.fueDetenido ? '#ECFDF5' : '#FCF9FE',
                border: `1px solid ${reporteFinal && !reporteFinal.fueDetenido ? '#A7F3D0' : 'var(--linea)'}`,
                display: 'grid',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, fontWeight: 700 }}>
                <span style={{ color: 'var(--texto)' }}>
                  {subiendo
                    ? `Comprimiendo a WebP y subiendo: ${progreso.fotosProcesadas} / ${progreso.fotosTotales} fotos (${progreso.productosCompletados} / ${progreso.productosTotales} productos)`
                    : reporteFinal?.fueDetenido
                    ? `Subida pausada: ${reporteFinal.fotosProcesadas} fotos cargadas en ${reporteFinal.productosCompletados} producto(s).`
                    : `Completado: ${reporteFinal?.fotosProcesadas} fotos WebP en ${reporteFinal?.productosCompletados} producto(s) · Ahorro promedio ${reporteFinal?.ahorroProm}%`}
                </span>
                <span style={{ color: 'var(--marca)' }}>{porcentajeProgreso}%</span>
              </div>

              <div style={{ height: 8, borderRadius: 999, background: '#E9DFF2', overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${porcentajeProgreso}%`,
                    background: 'linear-gradient(90deg, var(--uva) 0%, var(--marca) 100%)',
                    transition: 'width 0.2s ease',
                  }}
                />
              </div>

              {progreso.errores.length > 0 && (
                <div style={{ fontSize: 11.5, color: '#C8320A', fontWeight: 600 }}>
                  {progreso.errores.length} error(es): {progreso.errores[0]}
                </div>
              )}
            </div>
          )}

          {/* Filtros, acciones y botón de arranque */}
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <input
                type="text"
                className="erp-input"
                style={{ width: 215, margin: 0 }}
                placeholder="Buscar archivo o producto..."
                value={busqueda}
                onChange={e => {
                  setBusqueda(e.target.value);
                  setPagina(1);
                }}
              />
              <ErpSelect
                searchable={false}
                value={filtroEstado}
                onChange={val => {
                  setFiltroEstado(val);
                  setPagina(1);
                }}
                style={{ width: 205 }}
                options={[
                  { value: 'todos', label: 'Todos los grupos', badge: grupos.length },
                  { value: 'emparejado', label: 'Emparejados listos', badge: contadores.emparejados },
                  { value: 'revisar', label: 'Por confirmar', badge: contadores.revisar },
                  { value: 'sin_producto', label: 'Sin producto aún', badge: contadores.sinProducto },
                ]}
              />

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--texto-2)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={omitirYaConFotos}
                  onChange={e => setOmitirYaConFotos(e.target.checked)}
                />
                <span>Omitir productos que ya tienen fotos</span>
              </label>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {contadores.revisar > 0 && !subiendo && (
                <button
                  type="button"
                  onClick={confirmarTodasSugerencias}
                  className="erp-btn erp-btn--secundario"
                  style={{ fontSize: 12 }}
                >
                  <ErpIcon name="check" size={14} />
                  <span>Confirmar {contadores.revisar} sugerencia(s)</span>
                </button>
              )}

              {subiendo ? (
                <button
                  type="button"
                  onClick={() => {
                    detenerRef.current = true;
                  }}
                  className="erp-btn erp-btn--secundario"
                  style={{ color: '#C8320A', borderColor: '#F7C5B8' }}
                >
                  Pausar subida
                </button>
              ) : (
                <button
                  type="button"
                  disabled={contadores.listosParaSubir === 0}
                  onClick={iniciarSubidaMasiva}
                  className="erp-btn erp-btn--primario"
                >
                  <ErpIcon name="check" size={15} />
                  <span>
                    Subir {contadores.fotosParaSubir} foto(s) ({contadores.listosParaSubir} prod.)
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Listado paginado de grupos de fotos */}
          <div style={{ display: 'grid', gap: 8 }}>
            {gruposPagina.map(g => {
              const yaConFotos =
                g.idProductoAsignado &&
                Array.isArray(imagenesPorProducto[Number(g.idProductoAsignado)]) &&
                imagenesPorProducto[Number(g.idProductoAsignado)].length > 0;

              return (
                <div
                  key={g.clave}
                  style={{
                    border: `1px solid ${
                      g.subidoOk
                        ? '#A7F3D0'
                        : g.estado === 'emparejado'
                        ? '#DFD3EA'
                        : g.estado === 'revisar'
                        ? '#FDE68A'
                        : 'var(--linea)'
                    }`,
                    background: g.subidoOk ? '#F0FDF4' : '#FFFFFF',
                    borderRadius: 11,
                    padding: '10px 12px',
                    display: 'grid',
                    gridTemplateColumns: 'auto minmax(180px, 1fr) minmax(240px, 1.3fr)',
                    gap: 12,
                    alignItems: 'center',
                  }}
                >
                  <input
                    type="checkbox"
                    disabled={subiendo || !g.idProductoAsignado || g.subidoOk}
                    checked={Boolean(g.incluir && g.idProductoAsignado)}
                    onChange={() => alternarIncluirGrupo(g.clave)}
                    aria-label={`Incluir ${g.prefijoVisible}`}
                  />

                  {/* Miniaturas del grupo */}
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                      <b style={{ fontSize: 12.5, color: 'var(--texto)' }}>{g.prefijoVisible}</b>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          padding: '1px 7px',
                          borderRadius: 999,
                          background: g.subidoOk
                            ? '#D1FAE5'
                            : g.estado === 'emparejado'
                            ? '#E8F7EF'
                            : g.estado === 'revisar'
                            ? '#FEF3C7'
                            : '#F1F5F9',
                          color: g.subidoOk
                            ? '#065F46'
                            : g.estado === 'emparejado'
                            ? '#007A3B'
                            : g.estado === 'revisar'
                            ? '#92400E'
                            : '#475569',
                        }}
                      >
                        {g.subidoOk
                          ? 'Subido ✓'
                          : `${g.archivos.length} ${g.archivos.length === 1 ? 'foto' : 'fotos'}`}
                      </span>
                    </div>

                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {g.archivos.slice(0, 5).map((a, idx) => (
                        <div
                          key={`${g.clave}-${a.nombreArchivo}`}
                          title={a.nombreArchivo}
                          style={{
                            width: 48,
                            height: 48,
                            borderRadius: 7,
                            border: idx === 0 ? '1.5px solid var(--marca)' : '1px solid var(--linea)',
                            background: '#FAF7FC',
                            padding: 3,
                            position: 'relative',
                            display: 'grid',
                            placeItems: 'center',
                          }}
                        >
                          <MiniaturaArchivoLocal file={a.file} alt={a.nombreArchivo} />
                          <span
                            style={{
                              position: 'absolute',
                              bottom: 1,
                              right: 1,
                              fontSize: 8.5,
                              fontWeight: 800,
                              padding: '0 3px',
                              borderRadius: 4,
                              background: 'rgba(59, 13, 84, 0.85)',
                              color: '#fff',
                              textTransform: 'uppercase',
                            }}
                          >
                            {a.etiqueta_vista.slice(0, 3)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Selector de producto destino */}
                  <div>
                    <ErpSelect
                      compact
                      searchable
                      searchPlaceholder="Buscar dulce o código de barras..."
                      disabled={subiendo || g.subidoOk}
                      value={g.idProductoAsignado}
                      onChange={val => asignarProductoAGrupo(g.clave, val)}
                      options={opcionesProductoSelect}
                    />
                    <div style={{ fontSize: 11, color: g.errorSubida ? '#C8320A' : 'var(--tenue)', marginTop: 4 }}>
                      {g.errorSubida || g.motivoMatch}
                      {yaConFotos && omitirYaConFotos ? ' · Se omitirá (ya tiene fotos)' : ''}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Paginación */}
          {totalPaginas > 1 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--texto-2)' }}>
              <span>
                Página {paginaSegura} de {totalPaginas} ({gruposFiltrados.length} grupos)
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  disabled={paginaSegura <= 1}
                  onClick={() => setPagina(p => Math.max(1, p - 1))}
                  className="erp-btn erp-btn--secundario"
                  style={{ padding: '5px 10px', fontSize: 12 }}
                >
                  ← Anterior
                </button>
                <button
                  type="button"
                  disabled={paginaSegura >= totalPaginas}
                  onClick={() => setPagina(p => Math.min(totalPaginas, p + 1))}
                  className="erp-btn erp-btn--secundario"
                  style={{ padding: '5px 10px', fontSize: 12 }}
                >
                  Siguiente →
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
