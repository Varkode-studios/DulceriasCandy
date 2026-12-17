'use client';

/**
 * @module src/components/erp/ErpSubidaMasivaFotos
 * @description Panel corporativo de carga masiva de carpetas de fotografías (ej. `FOTOS_PRODUCTOS_P1`
 * con 800+ imágenes) para SIGE Candy.
 *
 * Cómo funciona:
 * 1. Permite elegir o arrastrar una carpeta completa (`webkitdirectory` o `webkitGetAsEntry()` recursivo
 *    con lectura iterativa `readEntries` para carpetas de 500–800+ fotos) o múltiples archivos sueltos.
 * 2. Ignora basura de macOS (`.DS_Store`, `._*`), agrupa automáticamente vistas (`_frente`,
 *    `_lado`, `_atras`, `_1`..`_8` sin recortar gramajes como `_28` o `_500`) y las empareja contra
 *    `tbl_productos` (por SKU, `prefijo_foto` de Excel persistido en cliente o similitud inteligente).
 * 3. Usa paginación de vista previa (20 grupos por página) y revoca `ObjectURL` al cambiar de
 *    página para que 800+ PNGs nunca saturen la memoria RAM del navegador.
 * 4. Comprime cada foto a `.webp` preservando transparencia y sube con concurrencia controlada
 *    (5 cargas simultáneas) a `multimedia-candy/productos/<sku>/<orden>-<vista>-<uid>.webp`.
 *    Por seguridad, `omitirYaConFotos` inicia en `true` y, en caso de reemplazo confirmado, los
 *    archivos previos en Storage se eliminan ÚNICAMENTE tras confirmar éxito en `sincronizarGaleriaProducto`.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import { MODULOS_AUDITORIA, registrarAuditoria } from '@/lib/erp/auditoria';
import { notificarError, notificarExito } from '@/lib/erp/notificaciones';
import {
  agruparYEmparejarFotos,
  eliminarArchivosStorageProducto,
  leerArchivosDeDataTransfer,
  sincronizarGaleriaProducto,
  subirImagenProductoWebp,
} from '@/lib/erp/imagenesProducto';

const GRUPOS_POR_PAGINA = 20;
const CONCURRENCIA_SUBIDA = 5;

/**
 * Formatea una cantidad con su sustantivo en singular o plural natural en español.
 *
 * @param {number} n Cantidad numérica.
 * @param {string} singular Forma singular.
 * @param {string} plural Forma plural.
 * @returns {string} Cadena formateada (ej. `"1 foto"` o `"3 fotos"`).
 */
function pluralizar(n, singular, plural) {
  return `${n} ${n === 1 ? singular : plural}`;
}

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
      style={{
        width: '100%',
        height: '100%',
        maxWidth: '100%',
        maxHeight: '100%',
        objectFit: 'contain',
        objectPosition: 'center',
        display: 'block',
      }}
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
 * @param {Map<string, string>|null} [props.mapaPrefijosExcel=null] Mapa opcional `prefijo -> sku` persistido desde Excel.
 * @param {() => void} [props.onLimpiarPrefijosExcel] Callback opcional para borrar el mapa de prefijos guardado en cliente.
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
  onLimpiarPrefijosExcel,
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
  // Por qué: inicia en `true` (modo seguro) para no reemplazar galerías existentes por accidente.
  const [omitirYaConFotos, setOmitirYaConFotos] = useState(true);
  const [mostrarGuiaFotos, setMostrarGuiaFotos] = useState(false);
  const [leyendoCarpeta, setLeyendoCarpeta] = useState(false);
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
    let reemplazables = 0;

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
        if (yaTieneFotos) reemplazables++;
      }
    }

    return { emparejados, revisar, sinProducto, listosParaSubir, fotosParaSubir, reemplazables };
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

      // Captura rutas previas antes de subir para limpiar huérfanos SOLO tras confirmar éxito en BD.
      const rutasPreviasStorage = (imagenesPorProducto[Number(prod.id_producto)] || [])
        .map(img => img?.storage_path)
        .filter(Boolean);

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
              sufijoUnico: true,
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

        // Candado de seguridad: solo tras confirmar éxito en `sincronizarGaleriaProducto`
        // limpiamos en Storage los archivos previos que ya no forman parte de la galería.
        if (rutasPreviasStorage.length > 0) {
          const rutasNuevasSet = new Set(fotosListas.map(f => f.storage_path).filter(Boolean));
          const rutasObsoletas = rutasPreviasStorage.filter(r => !rutasNuevasSet.has(r));
          if (rutasObsoletas.length > 0) {
            await eliminarArchivosStorageProducto(supabase, rutasObsoletas);
          }
        }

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
        nombre_referencia: `${pluralizar(productosCompletados, 'producto', 'productos')} con galería`,
        descripcion_cambio: `Subida masiva WebP: ${pluralizar(fotosProcesadas, 'fotografía', 'fotografías')} en ${pluralizar(productosCompletados, 'producto', 'productos')} (ahorro promedio ${ahorroProm}%)`,
        valor_anterior: 'Sin galería / previa',
        valor_nuevo: `${pluralizar(fotosProcesadas, 'foto', 'fotos')} WebP en multimedia-candy`,
        usuario: usuarioActual,
      });
      notificarExito(
        fueDetenido ? 'Subida pausada' : 'Subida masiva completada',
        `Se cargaron ${pluralizar(fotosProcesadas, 'foto', 'fotos')} (.webp) en ${pluralizar(productosCompletados, 'producto', 'productos')}.`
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

  const totalPrefijosGuardados = mapaPrefijosExcel?.size || 0;

  return (
    <div
      className="erp-card"
      style={{
        margin: '0 0 18px',
        border: '1px solid var(--erp-border-strong)',
        background: 'var(--erp-surface)',
      }}
    >
      <div className="erp-card__header" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="erp-card__title">
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 9,
              background: 'var(--erp-icon-bg)',
              color: 'var(--erp-uva)',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
            }}
          >
            <ErpIcon name="folder" size={16} />
          </span>
          <div>
            <div>Subida Masiva de Carpeta de Fotos</div>
            <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--erp-text-2)', marginTop: 1 }}>
              Compresión automática a WebP con transparencia · Soporta carpetas de 500–800+ fotos
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setMostrarGuiaFotos(prev => !prev)}
            aria-expanded={mostrarGuiaFotos}
            className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
          >
            <ErpIcon name="clipboard" size={13} />
            <span>{mostrarGuiaFotos ? 'Ocultar guía' : 'Guía de nomenclatura'}</span>
          </button>

          {grupos.length > 0 && !subiendo && (
            <button
              type="button"
              onClick={() => {
                setGrupos([]);
                setReporteFinal(null);
              }}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
            >
              Cambiar carpeta
            </button>
          )}
          {onCerrar && (
            <button
              type="button"
              onClick={onCerrar}
              className="erp-modal__close"
              title="Cerrar panel"
              aria-label="Cerrar panel de subida masiva"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Indicador discreto de prefijos de Excel persistidos en localStorage */}
      {totalPrefijosGuardados > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '8px 12px',
            marginBottom: 12,
            borderRadius: 10,
            background: 'var(--erp-success-bg)',
            border: '1px solid var(--erp-success-border)',
            fontSize: 12,
            color: 'var(--erp-success-text)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <ErpIcon name="check" size={14} />
            <span>
              {pluralizar(totalPrefijosGuardados, 'prefijo de Excel guardado', 'prefijos de Excel guardados')} en este navegador (emparejamiento exacto activo por <code>Prefijo_Foto</code>).
            </span>
          </span>
          {onLimpiarPrefijosExcel && !subiendo && (
            <button
              type="button"
              onClick={onLimpiarPrefijosExcel}
              className="erp-btn erp-btn--ghost erp-btn--sm erp-btn--pill"
              style={{ color: 'var(--erp-success-text)', height: 26, fontSize: 11.5 }}
            >
              Limpiar prefijos
            </button>
          )}
        </div>
      )}

      {/* Guía rápida colapsable de nomenclatura y orden recomendado */}
      <div
        aria-hidden={!mostrarGuiaFotos}
        style={{
          display: 'grid',
          gridTemplateRows: mostrarGuiaFotos ? '1fr' : '0fr',
          opacity: mostrarGuiaFotos ? 1 : 0,
          marginBottom: mostrarGuiaFotos ? 14 : 0,
          transition: 'grid-template-rows 260ms var(--erp-ease), opacity 200ms ease, margin-bottom 260ms var(--erp-ease)',
        }}
      >
        <div style={{ overflow: 'hidden' }}>
          <div
            style={{
              padding: '13px 15px',
              borderRadius: 12,
              background: 'var(--erp-surface-subtle)',
              border: '1px solid var(--erp-border)',
              display: 'grid',
              gap: 10,
              fontSize: 12,
              color: 'var(--erp-text-2)',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <b style={{ color: 'var(--erp-text)' }}>Orden recomendado:</b>
              <span className="erp-badge erp-badge--uva">1. Importar Excel (con Prefijo_Foto opcional)</span>
              <span className="erp-badge erp-badge--uva">2. Nombrar fotos por SKU o Prefijo + sufijo</span>
              <span className="erp-badge erp-badge--exito">3. Revisar emparejamiento y subir</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: 8 }}>
              <div style={{ padding: '8px 10px', borderRadius: 9, background: 'var(--erp-surface)', border: '1px solid var(--erp-border)' }}>
                <b style={{ color: 'var(--erp-uva)', display: 'block', marginBottom: 2 }}>Portada (orden 1)</b>
                <code>_frente</code>, <code>_portada</code>, <code>_1</code> o sin sufijo
              </div>
              <div style={{ padding: '8px 10px', borderRadius: 9, background: 'var(--erp-surface)', border: '1px solid var(--erp-border)' }}>
                <b style={{ color: 'var(--erp-uva)', display: 'block', marginBottom: 2 }}>Vista lateral (orden 2)</b>
                <code>_lado</code>, <code>_lateral</code>, <code>_perfil</code>, <code>_2</code>
              </div>
              <div style={{ padding: '8px 10px', borderRadius: 9, background: 'var(--erp-surface)', border: '1px solid var(--erp-border)' }}>
                <b style={{ color: 'var(--erp-uva)', display: 'block', marginBottom: 2 }}>Reverso (orden 3)</b>
                <code>_atras</code>, <code>_reverso</code>, <code>_tabla</code>, <code>_3</code>
              </div>
              <div style={{ padding: '8px 10px', borderRadius: 9, background: 'var(--erp-surface)', border: '1px solid var(--erp-border)' }}>
                <b style={{ color: 'var(--erp-uva)', display: 'block', marginBottom: 2 }}>Detalle (orden 4–8)</b>
                <code>_detalle</code> o <code>_4</code>..<code>_8</code> (gramajes como <code>_28</code> o <code>_500</code> no se recortan)
              </div>
            </div>
          </div>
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

      {/* Estado inicial: Selector o Drag & Drop de carpeta completa */}
      {grupos.length === 0 ? (
        <div
          onDragOver={e => {
            e.preventDefault();
            setArrastrando(true);
          }}
          onDragLeave={() => setArrastrando(false)}
          onDrop={async e => {
            e.preventDefault();
            setArrastrando(false);
            setLeyendoCarpeta(true);
            try {
              const archivosExtraidos = await leerArchivosDeDataTransfer(e.dataTransfer);
              if (archivosExtraidos.length > 0) {
                analizarArchivos(archivosExtraidos);
              }
            } finally {
              setLeyendoCarpeta(false);
            }
          }}
          style={{
            border: `1.5px dashed ${arrastrando ? 'var(--erp-magenta)' : 'var(--erp-border-strong)'}`,
            background: arrastrando ? 'var(--erp-magenta-soft)' : 'var(--erp-surface-subtle)',
            borderRadius: 'var(--erp-radius-card)',
            padding: '28px 20px',
            textAlign: 'center',
            transition: 'border-color 180ms var(--erp-ease), background-color 180ms var(--erp-ease)',
          }}
        >
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 13,
              background: 'var(--erp-icon-bg)',
              color: 'var(--erp-uva)',
              display: 'grid',
              placeItems: 'center',
              margin: '0 auto 12px',
            }}
          >
            <ErpIcon name="folder" size={22} />
          </div>

          <h3 style={{ margin: '0 0 6px', fontSize: 15, fontWeight: 700, color: 'var(--erp-text)' }}>
            {leyendoCarpeta
              ? 'Leyendo carpeta y subcarpetas...'
              : 'Arrastra o selecciona tu carpeta completa de fotografías'}
          </h3>
          <p style={{ margin: '0 auto 18px', maxWidth: 560, fontSize: 12.5, color: 'var(--erp-text-2)', lineHeight: 1.5 }}>
            Agrupa automáticamente <b>_frente</b> (Portada), <b>_lado</b>, <b>_atras</b> y <b>_1.._8</b>, conserva gramajes como <code>_28</code> o <code>_500</code>, ignora archivos ocultos y comprime todo a <b>.webp</b> antes de subir.
          </p>

          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={leyendoCarpeta}
              onClick={() => carpetaInputRef.current?.click()}
              className="erp-btn erp-btn--primario erp-btn--pill"
            >
              <ErpIcon name="folder" size={15} />
              <span>Seleccionar carpeta completa</span>
            </button>

            <button
              type="button"
              disabled={leyendoCarpeta}
              onClick={() => archivosInputRef.current?.click()}
              className="erp-btn erp-btn--secundario erp-btn--pill"
            >
              <ErpIcon name="plus" size={15} />
              <span>Elegir archivos sueltos</span>
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {/* Resumen ejecutivo del lote detectado */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
            <div style={{ padding: '11px 13px', borderRadius: 12, background: 'var(--erp-surface-subtle)', border: '1px solid var(--erp-border)' }}>
              <small style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--erp-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Fotos Detectadas
              </small>
              <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--erp-text)', fontVariantNumeric: 'tabular-nums' }}>
                {resumenLectura.totalValidas}
              </div>
              <small style={{ fontSize: 11.5, color: 'var(--erp-text-2)' }}>
                {pluralizar(grupos.length, 'producto', 'productos')} · {resumenLectura.ignorados} ocultos ignorados
              </small>
            </div>

            <div style={{ padding: '11px 13px', borderRadius: 12, background: 'var(--erp-success-bg)', border: '1px solid var(--erp-success-border)' }}>
              <small style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--erp-success-text)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Emparejados Listos
              </small>
              <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--erp-success-text)', fontVariantNumeric: 'tabular-nums' }}>
                {contadores.emparejados}
              </div>
              <small style={{ fontSize: 11.5, color: 'var(--erp-success-text)' }}>
                {pluralizar(contadores.fotosParaSubir, 'foto seleccionada', 'fotos seleccionadas')}
              </small>
            </div>

            <div style={{ padding: '11px 13px', borderRadius: 12, background: 'var(--erp-amber-bg)', border: '1px solid var(--erp-amber-border)' }}>
              <small style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--erp-amber-text)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Por Confirmar
              </small>
              <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--erp-amber-text)', fontVariantNumeric: 'tabular-nums' }}>
                {contadores.revisar}
              </div>
              <small style={{ fontSize: 11.5, color: 'var(--erp-amber-text)' }}>
                Sugerencia automática a revisar
              </small>
            </div>

            <div style={{ padding: '11px 13px', borderRadius: 12, background: 'var(--erp-surface-subtle)', border: '1px solid var(--erp-border)' }}>
              <small style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--erp-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Sin Producto Aún
              </small>
              <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--erp-text-2)', fontVariantNumeric: 'tabular-nums' }}>
                {contadores.sinProducto}
              </div>
              <small style={{ fontSize: 11.5, color: 'var(--erp-text-muted)' }}>
                Puedes asignarlos manualmente
              </small>
            </div>
          </div>

          {/* Barra de progreso en vivo */}
          {(subiendo || reporteFinal) && (
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 12,
                background: reporteFinal && !reporteFinal.fueDetenido ? 'var(--erp-success-bg)' : 'var(--erp-surface-subtle)',
                border: `1px solid ${reporteFinal && !reporteFinal.fueDetenido ? 'var(--erp-success-border)' : 'var(--erp-border)'}`,
                display: 'grid',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, fontWeight: 700 }}>
                <span style={{ color: 'var(--erp-text)' }}>
                  {subiendo
                    ? `Comprimiendo a WebP y subiendo: ${progreso.fotosProcesadas} / ${progreso.fotosTotales} fotos (${progreso.productosCompletados} / ${progreso.productosTotales} productos)`
                    : reporteFinal?.fueDetenido
                    ? `Subida pausada: ${pluralizar(reporteFinal.fotosProcesadas, 'foto cargada', 'fotos cargadas')} en ${pluralizar(reporteFinal.productosCompletados, 'producto', 'productos')}.`
                    : `Completado: ${pluralizar(reporteFinal?.fotosProcesadas || 0, 'foto WebP', 'fotos WebP')} en ${pluralizar(reporteFinal?.productosCompletados || 0, 'producto', 'productos')} · Ahorro promedio ${reporteFinal?.ahorroProm}%`}
                </span>
                <span style={{ color: 'var(--erp-magenta)', fontVariantNumeric: 'tabular-nums' }}>{porcentajeProgreso}%</span>
              </div>

              <div style={{ height: 7, borderRadius: 999, background: 'var(--erp-border)', overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${porcentajeProgreso}%`,
                    background: 'linear-gradient(90deg, var(--erp-uva) 0%, var(--erp-magenta) 100%)',
                    transition: 'width 220ms var(--erp-ease)',
                  }}
                />
              </div>

              {progreso.errores.length > 0 && (
                <div style={{ fontSize: 11.5, color: 'var(--erp-danger-text)', fontWeight: 600 }}>
                  {pluralizar(progreso.errores.length, 'error', 'errores')}: {progreso.errores[0]}
                </div>
              )}
            </div>
          )}

          {/* Advertencia ámbar visible cuando el usuario desactiva el modo seguro y hay productos con fotos previas */}
          {!omitirYaConFotos && contadores.reemplazables > 0 && !subiendo && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                padding: '9px 13px',
                borderRadius: 10,
                background: 'var(--erp-amber-bg)',
                border: '1px solid var(--erp-amber-border)',
                color: 'var(--erp-amber-text)',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              <ErpIcon name="alert" size={15} />
              <span>
                Modo reemplazo activo: {pluralizar(contadores.reemplazables, 'producto seleccionado ya tiene', 'productos seleccionados ya tienen')} galería previa y se sustituirá de forma segura (los archivos antiguos en Storage se limpiarán solo tras confirmar éxito en base de datos).
              </span>
            </div>
          )}

          {/* Filtros, acciones y botón de arranque */}
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <input
                type="text"
                className="erp-input"
                style={{ width: 220, margin: 0, height: 'var(--erp-control-h-sm)' }}
                placeholder="Buscar archivo o producto..."
                value={busqueda}
                onChange={e => {
                  setBusqueda(e.target.value);
                  setPagina(1);
                }}
              />
              <ErpSelect
                compact
                searchable={false}
                value={filtroEstado}
                onChange={val => {
                  setFiltroEstado(val);
                  setPagina(1);
                }}
                style={{ width: 210 }}
                options={[
                  { value: 'todos', label: 'Todos los grupos', badge: grupos.length },
                  { value: 'emparejado', label: 'Emparejados listos', badge: contadores.emparejados },
                  { value: 'revisar', label: 'Por confirmar', badge: contadores.revisar },
                  { value: 'sin_producto', label: 'Sin producto aún', badge: contadores.sinProducto },
                ]}
              />

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--erp-text-2)', cursor: 'pointer', fontWeight: 500 }}>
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
                  className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                >
                  <ErpIcon name="check" size={14} />
                  <span>Confirmar {pluralizar(contadores.revisar, 'sugerencia', 'sugerencias')}</span>
                </button>
              )}

              {subiendo ? (
                <button
                  type="button"
                  onClick={() => {
                    detenerRef.current = true;
                  }}
                  className="erp-btn erp-btn--peligro erp-btn--sm erp-btn--pill"
                >
                  Pausar subida
                </button>
              ) : (
                <button
                  type="button"
                  disabled={contadores.listosParaSubir === 0}
                  onClick={iniciarSubidaMasiva}
                  className="erp-btn erp-btn--primario erp-btn--pill"
                >
                  <ErpIcon name="check" size={15} />
                  <span>
                    Subir {pluralizar(contadores.fotosParaSubir, 'foto', 'fotos')} ({pluralizar(contadores.listosParaSubir, 'producto', 'productos')})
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
                        ? 'var(--erp-success-border)'
                        : g.estado === 'emparejado'
                        ? 'var(--erp-border-strong)'
                        : g.estado === 'revisar'
                        ? 'var(--erp-amber-border)'
                        : 'var(--erp-border)'
                    }`,
                    background: g.subidoOk ? 'var(--erp-success-bg)' : 'var(--erp-surface)',
                    borderRadius: 12,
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
                      <b style={{ fontSize: 12.5, color: 'var(--erp-text)' }}>{g.prefijoVisible}</b>
                      <span
                        className={`erp-badge ${
                          g.subidoOk || g.estado === 'emparejado'
                            ? 'erp-badge--exito'
                            : g.estado === 'revisar'
                            ? 'erp-badge--alerta'
                            : 'erp-badge--neutro'
                        }`}
                      >
                        {g.subidoOk
                          ? 'Subido'
                          : pluralizar(g.archivos.length, 'foto', 'fotos')}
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
                            borderRadius: 8,
                            border: idx === 0 ? '1.5px solid var(--erp-magenta)' : '1px solid var(--erp-border)',
                            background: '#FFFFFF',
                            padding: 4,
                            position: 'relative',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            overflow: 'hidden',
                          }}
                        >
                          <MiniaturaArchivoLocal file={a.file} alt={a.nombreArchivo} />
                          <span
                            style={{
                              position: 'absolute',
                              bottom: 1,
                              right: 1,
                              fontSize: 8.5,
                              fontWeight: 700,
                              padding: '0 4px',
                              borderRadius: 4,
                              background: 'rgba(36, 11, 48, 0.85)',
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
                    <div style={{ fontSize: 11.5, color: g.errorSubida ? 'var(--erp-danger-text)' : 'var(--erp-text-muted)', marginTop: 4 }}>
                      {g.errorSubida || g.motivoMatch}
                      {yaConFotos && omitirYaConFotos ? ' · Se omitirá (ya tiene fotos)' : ''}
                      {yaConFotos && !omitirYaConFotos ? ' · Reemplazará galería actual' : ''}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Paginación */}
          {totalPaginas > 1 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--erp-text-2)' }}>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                Página {paginaSegura} de {totalPaginas} ({pluralizar(gruposFiltrados.length, 'grupo', 'grupos')})
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  disabled={paginaSegura <= 1}
                  onClick={() => setPagina(p => Math.max(1, p - 1))}
                  className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="15 18 9 12 15 6" />
                  </svg>
                  <span>Anterior</span>
                </button>
                <button
                  type="button"
                  disabled={paginaSegura >= totalPaginas}
                  onClick={() => setPagina(p => Math.min(totalPaginas, p + 1))}
                  className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                >
                  <span>Siguiente</span>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
