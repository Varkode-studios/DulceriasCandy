'use client';

/**
 * @module src/components/erp/ErpImageGalleryUpload
 * @description Componente reutilizable de galería multi-fotografía para productos en SIGE Candy.
 * Permite seleccionar o arrastrar 1, 2, 3 o más imágenes simultáneamente, detecta el orden
 * natural por sufijo (`_frente`, `_lado`, `_atras`), permite designar la foto de portada,
 * reordenar vistas, etiquetar cada ángulo y eliminar imágenes de forma segura.
 *
 * Sistema de diseño: exclusivo SIGE Candy (`--erp-*` en `globals.css`, `<ErpIcon>`, `<ErpSelect>`, cero Tailwind).
 */

import { useRef, useState } from 'react';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpAlerta from '@/components/erp/ErpAlerta';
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
 * @param {boolean} [props.soloLectura=false] Cuando es `true`, muestra las fotos existentes sin controles de carga, reordenamiento ni eliminación.
 * @param {string} [props.mensajeSoloLectura] Aviso discreto mostrado en modo solo lectura.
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
  soloLectura = false,
  mensajeSoloLectura = 'La carga y edición de fotografías corresponde a Marketing y Publicidad o Dirección.',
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
          className={`erp-badge ${imagenes.length > 0 ? 'erp-badge--exito' : 'erp-badge--alerta'}`}
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {imagenes.length} / {maxFotos} {imagenes.length === 1 ? 'foto' : 'fotos'}
        </span>
      </div>

      {/* Input oculto multi-archivo reutilizado tanto en estado vacío como en tarjeta "+ Agregar foto" */}
      {!soloLectura && (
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
      )}

      {soloLectura && (
        <ErpAlerta variante="morado" icono="escudo" compacto>
          {mensajeSoloLectura}
        </ErpAlerta>
      )}

      {/* Estado vacío en modo solo lectura */}
      {soloLectura && imagenes.length === 0 && (
        <div
          style={{
            border: '1px dashed var(--erp-border)',
            background: 'var(--erp-surface-subtle)',
            borderRadius: 'var(--erp-radius-card)',
            padding: '14px 16px',
            fontSize: 12.5,
            color: 'var(--erp-text-muted)',
          }}
        >
          Este producto aún no cuenta con fotografías cargadas.
        </div>
      )}

      {/* Estado vacío: zona compacta Drag & Drop */}
      {!soloLectura && imagenes.length === 0 && cupoDisponible > 0 && (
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
            border: `1.5px dashed ${arrastrando ? 'var(--erp-magenta)' : 'var(--erp-border-strong)'}`,
            background: arrastrando ? 'var(--erp-magenta-soft)' : 'var(--erp-surface-subtle)',
            borderRadius: 'var(--erp-radius-card)',
            padding: '15px 16px',
            cursor: subiendo ? 'wait' : 'pointer',
            transition: 'border-color 180ms var(--erp-ease), background-color 180ms var(--erp-ease)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                background: 'var(--erp-icon-bg)',
                color: 'var(--erp-uva)',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <ErpIcon name="plus" size={17} />
            </div>
            <div style={{ textAlign: 'left', flex: 1, minWidth: 200 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--erp-text)' }}>
                {subiendo
                  ? 'Comprimiendo a WebP y subiendo fotos...'
                  : 'Arrastra una o varias fotos aquí o haz clic para seleccionar'}
              </div>
              <small style={{ fontSize: 11.5, color: 'var(--erp-text-2)' }}>
                Compresión automática a .webp con transparencia · Detecta _frente, _lado, _atras y _1.._8
              </small>
            </div>
          </div>
        </div>
      )}

      {/* Cuadrícula adaptable de miniaturas + tarjeta integrada "+ Agregar foto" */}
      {imagenes.length > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(144px, 1fr))',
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
                  border: esPortada ? '1.5px solid var(--erp-magenta)' : '1px solid var(--erp-border)',
                  borderRadius: 12,
                  background: 'var(--erp-surface)',
                  padding: 7,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  position: 'relative',
                  boxShadow: 'var(--erp-shadow-card)',
                  transition: 'border-color 180ms var(--erp-ease), box-shadow 180ms var(--erp-ease)',
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    width: '100%',
                    height: 98,
                    borderRadius: 8,
                    background: '#FFFFFF',
                    border: '1px solid var(--erp-divider)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 8,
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
                    style={{
                      width: '100%',
                      height: '100%',
                      maxHeight: '100%',
                      maxWidth: '100%',
                      objectFit: 'contain',
                      objectPosition: 'center',
                      display: 'block',
                    }}
                    onError={e => {
                      e.currentTarget.src = '/img/ICONO.png';
                    }}
                  />

                  <span
                    style={{
                      position: 'absolute',
                      top: 6,
                      left: 6,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 10,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: esPortada ? 'var(--erp-magenta)' : 'rgba(36, 11, 48, 0.78)',
                      color: '#FFFFFF',
                    }}
                  >
                    {esPortada ? (
                      <>
                        <ErpIcon name="star" size={10} />
                        <span>Portada</span>
                      </>
                    ) : (
                      `#${idx + 1}`
                    )}
                  </span>

                  {!soloLectura && (
                    <button
                      type="button"
                      disabled={subiendo}
                      onClick={() => quitarImagen(idx)}
                      title="Eliminar esta imagen"
                      aria-label="Eliminar esta imagen"
                      style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        width: 24,
                        height: 24,
                        borderRadius: '50%',
                        border: '1px solid rgba(255, 255, 255, 0.25)',
                        background: 'rgba(185, 28, 28, 0.92)',
                        color: '#FFFFFF',
                        cursor: 'pointer',
                        display: 'grid',
                        placeItems: 'center',
                        padding: 0,
                        transition: 'transform 140ms var(--erp-ease), background-color 140ms var(--erp-ease)',
                      }}
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  )}
                </div>

                {soloLectura ? (
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--erp-text-2)',
                      textAlign: 'center',
                      padding: '4px 6px',
                      borderRadius: 8,
                      background: 'var(--erp-surface-subtle)',
                    }}
                  >
                    {OPCIONES_VISTA.find(o => o.value === (img.etiqueta_vista || (esPortada ? 'frente' : 'detalle')))?.label || 'Vista'}
                  </div>
                ) : (
                  <>
                    <ErpSelect
                      compact
                      searchable={false}
                      value={img.etiqueta_vista || (esPortada ? 'frente' : 'detalle')}
                      onChange={val => cambiarEtiquetaVista(idx, val)}
                      options={OPCIONES_VISTA}
                    />

                    <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                      <button
                        type="button"
                        disabled={idx === 0 || subiendo}
                        onClick={() => moverPosicion(idx, -1)}
                        className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                        style={{ padding: '0 8px', height: 28, opacity: idx === 0 ? 0.38 : 1 }}
                        title="Mover a la izquierda"
                        aria-label="Mover a la izquierda"
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <polyline points="15 18 9 12 15 6" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        disabled={idx === imagenes.length - 1 || subiendo}
                        onClick={() => moverPosicion(idx, 1)}
                        className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                        style={{ padding: '0 8px', height: 28, opacity: idx === imagenes.length - 1 ? 0.38 : 1 }}
                        title="Mover a la derecha"
                        aria-label="Mover a la derecha"
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <polyline points="9 18 15 12 9 6" />
                        </svg>
                      </button>
                      {!esPortada && (
                        <button
                          type="button"
                          disabled={subiendo}
                          onClick={() => marcarComoPortada(idx)}
                          className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                          style={{
                            flex: 1,
                            height: 28,
                            padding: '0 8px',
                            fontSize: 11,
                            color: 'var(--erp-magenta)',
                            borderColor: 'var(--erp-magenta-border)',
                            justifyContent: 'center',
                          }}
                          title="Usar esta fotografía como portada en catálogo"
                        >
                          Portada
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}

          {!soloLectura && cupoDisponible > 0 && (
            <button
              type="button"
              disabled={subiendo}
              onClick={() => inputRef.current?.click()}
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
                border: `1.5px dashed ${arrastrando ? 'var(--erp-magenta)' : 'var(--erp-border-strong)'}`,
                background: arrastrando ? 'var(--erp-magenta-soft)' : 'var(--erp-surface-subtle)',
                borderRadius: 12,
                padding: 12,
                minHeight: 168,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 7,
                cursor: subiendo ? 'wait' : 'pointer',
                color: 'var(--erp-uva)',
                transition: 'border-color 180ms var(--erp-ease), background-color 180ms var(--erp-ease)',
              }}
            >
              <span
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  background: 'var(--erp-icon-bg)',
                  color: 'var(--erp-uva)',
                  display: 'grid',
                  placeItems: 'center',
                }}
              >
                <ErpIcon name="plus" size={16} />
              </span>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--erp-text)' }}>
                {subiendo ? 'Subiendo...' : 'Agregar foto'}
              </span>
              <small style={{ fontSize: 11, color: 'var(--erp-text-muted)', textAlign: 'center', lineHeight: 1.35 }}>
                Arrastra o elige ({cupoDisponible} {cupoDisponible === 1 ? 'espacio' : 'espacios'})
              </small>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
