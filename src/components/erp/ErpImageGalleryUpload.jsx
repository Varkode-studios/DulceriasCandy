'use client';

/**
 * @module src/components/erp/ErpImageGalleryUpload
 * @description Componente reutilizable de galería multi-fotografía para productos en SIGE Candy.
 * Permite seleccionar o arrastrar 1, 2, 3 o más imágenes simultáneamente, detecta el orden
 * natural por sufijo (`_frente`, `_lado`, `_atras`), permite designar la foto de portada,
 * reordenar vistas, etiquetar cada ángulo y eliminar imágenes de forma segura.
 *
 * Sistema de diseño: exclusivo SIGE Candy (`globals.css`, `<ErpIcon>`, `<ErpSelect>`, cero Tailwind).
 */

import { useRef, useState } from 'react';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import {
  ETIQUETAS_VISTA,
  analizarNombreFotoProducto,
  esArchivoImagenValido,
} from '@/lib/erp/imagenesProducto';

const OPCIONES_VISTA = ETIQUETAS_VISTA.map(v => ({
  value: v.value,
  label: v.label,
}));

/**
 * Galería administrable multi-imagen para alta y edición de productos.
 *
 * @param {object} props
 * @param {Array<{ id_local?: string, id_imagen?: number, url: string, storage_path?: string|null, etiqueta_vista?: string, orden?: number, es_principal?: boolean }>} [props.imagenes=[]] Lista ordenada actual de fotos (la posición 0 es siempre la portada).
 * @param {(nuevasImagenes: Array<object>) => void} props.onChange Callback cuando cambia el orden, portada o etiqueta de vista.
 * @param {(archivos: File[]) => Promise<void>|void} props.onAgregarArchivos Callback invocado al soltar o elegir uno o varios archivos válidos.
 * @param {(imagen: object, indice: number) => Promise<void>|void} [props.onEliminarImagen] Callback opcional al eliminar una foto (si se omite, la quita con `onChange`).
 * @param {boolean} [props.subiendo=false] Indica si hay una compresión/subida en curso.
 * @param {number} [props.maxFotos=8] Máximo de imágenes permitidas por producto.
 * @param {string} [props.titulo='Galería de Fotografías del Producto'] Título superior del bloque.
 * @returns {JSX.Element}
 */
export default function ErpImageGalleryUpload({
  imagenes = [],
  onChange,
  onAgregarArchivos,
  onEliminarImagen,
  subiendo = false,
  maxFotos = 8,
  titulo = 'Galería de Fotografías (1 o más imágenes)',
}) {
  const inputRef = useRef(null);
  const [arrastrando, setArrastrando] = useState(false);

  /**
   * Filtra archivos válidos, ordena por vista sugerida (`frente` -> `lado` -> `atras`)
   * y delega al padre la subida o previsualización respetando `maxFotos`.
   *
   * @param {FileList|File[]} listaCruda Archivos soltados o elegidos.
   * @returns {void}
   */
  function procesarSeleccion(listaCruda) {
    const validos = Array.from(listaCruda || []).filter(esArchivoImagenValido);
    if (validos.length === 0) return;

    const cupo = Math.max(0, maxFotos - imagenes.length);
    if (cupo <= 0) return;

    const ordenados = [...validos]
      .sort((a, b) => {
        const ia = analizarNombreFotoProducto(a.name);
        const ib = analizarNombreFotoProducto(b.name);
        if (ia.ordenSugerido !== ib.ordenSugerido) return ia.ordenSugerido - ib.ordenSugerido;
        return a.name.localeCompare(b.name);
      })
      .slice(0, cupo);

    if (onAgregarArchivos) {
      onAgregarArchivos(ordenados);
    }
  }

  /**
   * Normaliza `orden` (1..N) y `es_principal` (true únicamente en índice 0).
   *
   * @param {Array<object>} lista Arreglo reordenado.
   * @returns {Array<object>}
   */
  function normalizarOrden(lista) {
    return lista.map((img, idx) => ({
      ...img,
      orden: idx + 1,
      es_principal: idx === 0,
    }));
  }

  function marcarComoPortada(idx) {
    if (idx <= 0 || idx >= imagenes.length) return;
    const copia = [...imagenes];
    const [elegida] = copia.splice(idx, 1);
    copia.unshift({ ...elegida, etiqueta_vista: elegida.etiqueta_vista || 'frente' });
    onChange?.(normalizarOrden(copia));
  }

  function moverPosicion(idx, delta) {
    const destino = idx + delta;
    if (destino < 0 || destino >= imagenes.length) return;
    const copia = [...imagenes];
    const [item] = copia.splice(idx, 1);
    copia.splice(destino, 0, item);
    onChange?.(normalizarOrden(copia));
  }

  function cambiarEtiquetaVista(idx, nuevaVista) {
    const copia = imagenes.map((img, i) =>
      i === idx ? { ...img, etiqueta_vista: nuevaVista } : img
    );
    onChange?.(normalizarOrden(copia));
  }

  function quitarImagen(idx) {
    const objetivo = imagenes[idx];
    if (!objetivo) return;
    if (onEliminarImagen) {
      onEliminarImagen(objetivo, idx);
      return;
    }
    const copia = imagenes.filter((_, i) => i !== idx);
    onChange?.(normalizarOrden(copia));
  }

  const cupoDisponible = Math.max(0, maxFotos - imagenes.length);

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <label className="erp-label" style={{ margin: 0 }}>
          {titulo}
        </label>
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            padding: '2px 9px',
            borderRadius: 999,
            background: imagenes.length > 0 ? '#E8F7EF' : '#FEF3C7',
            color: imagenes.length > 0 ? '#007A3B' : '#92400E',
          }}
        >
          {imagenes.length} / {maxFotos} {imagenes.length === 1 ? 'foto' : 'fotos'}
        </span>
      </div>

      {/* Zona Drag & Drop Multi-Archivo */}
      {cupoDisponible > 0 && (
        <div
          onClick={() => !subiendo && inputRef.current?.click()}
          onDragOver={e => {
            e.preventDefault();
            setArrastrando(true);
          }}
          onDragLeave={() => setArrastrando(false)}
          onDrop={e => {
            e.preventDefault();
            setArrastrando(false);
            if (!subiendo) procesarSeleccion(e.dataTransfer.files);
          }}
          style={{
            border: `2px dashed ${arrastrando ? 'var(--marca)' : 'var(--linea-2)'}`,
            background: arrastrando ? '#FFF5FA' : '#FAF8FC',
            borderRadius: 12,
            padding: '16px 14px',
            textAlign: 'center',
            cursor: subiendo ? 'wait' : 'pointer',
            transition: 'all 0.16s ease',
          }}
        >
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: 'none' }}
            onChange={e => {
              procesarSeleccion(e.target.files);
              e.target.value = '';
            }}
          />

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                background: '#FCE7F3',
                color: 'var(--marca)',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <ErpIcon name="plus" size={17} />
            </div>
            <div style={{ textAlign: 'left' }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--texto)' }}>
                {subiendo
                  ? 'Comprimiendo a WebP y subiendo fotos...'
                  : 'Arrastra 1, 3 o más fotos aquí o haz clic para seleccionar'}
              </div>
              <small style={{ fontSize: 11.5, color: 'var(--texto-2)' }}>
                Se comprimen automáticamente a .webp con fondo transparente · Detecta _frente, _lado y _atras
              </small>
            </div>
          </div>
        </div>
      )}

      {/* Cuadrícula de miniaturas ordenables */}
      {imagenes.length > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(152px, 1fr))',
            gap: 10,
          }}
        >
          {imagenes.map((img, idx) => {
            const esPortada = idx === 0;
            const clave = img.id_imagen || img.id_local || `${img.url}-${idx}`;
            return (
              <div
                key={clave}
                style={{
                  border: esPortada ? '1.5px solid var(--marca)' : '1px solid var(--linea)',
                  borderRadius: 12,
                  background: '#FFFFFF',
                  padding: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                  position: 'relative',
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    height: 94,
                    borderRadius: 8,
                    background: '#F8F5FB',
                    display: 'grid',
                    placeItems: 'center',
                    padding: 6,
                    overflow: 'hidden',
                  }}
                >
                  <img
                    src={
                      !img.url
                        ? '/img/ICONO.png'
                        : /^(https?:\/\/|data:|blob:|\/)/i.test(img.url)
                          ? img.url
                          : `/${img.url}`
                    }
                    alt={img.alt_text || `Vista ${idx + 1}`}
                    style={{ maxHeight: 82, maxWidth: '100%', objectFit: 'contain' }}
                    onError={e => {
                      e.currentTarget.src = '/img/ICONO.png';
                    }}
                  />

                  <span
                    style={{
                      position: 'absolute',
                      top: 5,
                      left: 5,
                      fontSize: 10,
                      fontWeight: 800,
                      padding: '2px 7px',
                      borderRadius: 999,
                      background: esPortada ? 'var(--marca)' : 'rgba(59, 13, 84, 0.78)',
                      color: '#FFFFFF',
                    }}
                  >
                    {esPortada ? '★ Portada' : `#${idx + 1}`}
                  </span>

                  <button
                    type="button"
                    disabled={subiendo}
                    onClick={() => quitarImagen(idx)}
                    title="Eliminar esta imagen"
                    style={{
                      position: 'absolute',
                      top: 5,
                      right: 5,
                      width: 22,
                      height: 22,
                      borderRadius: '50%',
                      border: 'none',
                      background: 'rgba(200, 50, 10, 0.9)',
                      color: '#FFFFFF',
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: 'pointer',
                      display: 'grid',
                      placeItems: 'center',
                      padding: 0,
                    }}
                  >
                    ✕
                  </button>
                </div>

                <ErpSelect
                  compact
                  searchable={false}
                  value={img.etiqueta_vista || (esPortada ? 'frente' : 'detalle')}
                  onChange={val => cambiarEtiquetaVista(idx, val)}
                  options={OPCIONES_VISTA}
                />

                <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                  <button
                    type="button"
                    disabled={idx === 0 || subiendo}
                    onClick={() => moverPosicion(idx, -1)}
                    className="erp-btn erp-btn--secundario"
                    style={{ padding: '4px 7px', fontSize: 11, opacity: idx === 0 ? 0.4 : 1 }}
                    title="Mover a la izquierda"
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    disabled={idx === imagenes.length - 1 || subiendo}
                    onClick={() => moverPosicion(idx, 1)}
                    className="erp-btn erp-btn--secundario"
                    style={{
                      padding: '4px 7px',
                      fontSize: 11,
                      opacity: idx === imagenes.length - 1 ? 0.4 : 1,
                    }}
                    title="Mover a la derecha"
                  >
                    →
                  </button>
                  {!esPortada && (
                    <button
                      type="button"
                      disabled={subiendo}
                      onClick={() => marcarComoPortada(idx)}
                      className="erp-btn erp-btn--secundario"
                      style={{
                        flex: 1,
                        padding: '4px 6px',
                        fontSize: 10.5,
                        color: 'var(--marca)',
                        borderColor: '#F3B3D8',
                        justifyContent: 'center',
                      }}
                      title="Usar esta fotografía como portada en catálogo"
                    >
                      Portada
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
