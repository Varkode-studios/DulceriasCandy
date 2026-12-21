'use client';

/**
 * @module src/components/erp/ErpQrScanner
 * @description Modal corporativa de escaneo real de Códigos QR para **SIGE Candy**
 * (`Recepción y Entrega QR` — `CUS_06` / `RN_S13`).
 *
 * Capacidades multi-dispositivo:
 * 1. **Cámara en vivo con selector de dispositivo (`videoinput`):**
 *    - Enumera todas las cámaras conectadas (webcam integrada, webcam USB de mostrador,
 *      cámara trasera/frontal de celular/tablet o cámaras virtuales) vía
 *      `navigator.mediaDevices.enumerateDevices()` y reacciona automáticamente al conectar
 *      o desconectar dispositivos (`devicechange`).
 *    - Recuerda la cámara preferida del operador en `localStorage['sige_qr_camera_id']`.
 *    - Motor híbrido de decodificación: prioriza la API nativa `BarcodeDetector` (cuando está
 *      disponible en Chrome/Edge/Android) y utiliza `jsqr` sobre `<canvas>` como respaldo
 *      universal para todos los navegadores de escritorio y móviles (incluye QR invertidos).
 *    - Controles adicionales: linterna (`torch` cuando el hardware la expone), volteo espejo,
 *      tono audible de confirmación (Web Audio API) y botón para **escanear una imagen/captura**.
 * 2. **Pistola Lectora USB / Bluetooth (HID):**
 *    - Pestaña dedicada con entrada autoenfocada para lectores 2D de mostrador que emulan
 *      teclado + `Enter`, sin necesidad de cámara.
 *
 * Limpieza estricta de hardware:
 * - Detiene todos los `MediaStreamTrack` de video al cambiar de cámara, cambiar de modo,
 *   cerrar el modal o desmontar el componente para liberar siempre el sensor de cámara.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import jsQR from 'jsqr';
import ErpIcon from '@/components/erp/ErpIcon';
import ErpSelect from '@/components/erp/ErpSelect';
import ErpAlerta from '@/components/erp/ErpAlerta';

const STORAGE_KEY_CAMARA = 'sige_qr_camera_id';

/**
 * Emite un tono corto y limpio ("beep") de confirmación usando Web Audio API
 * cuando se decodifica exitosamente un código QR.
 *
 * @returns {void}
 */
function reproducirBeepExito() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1318.5, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.14, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 240);
  } catch {
    // Silencioso si el navegador bloquea audio sin gesto previo
  }
}

/**
 * Decodifica un código QR a partir de un archivo de imagen (captura de WhatsApp o foto)
 * usando `<canvas>` y `jsqr` con intentos en normal e invertido.
 *
 * @param {File} file Archivo de imagen elegido por el operador.
 * @returns {Promise<string|null>} Texto del código QR encontrado o `null` si no se detectó.
 */
async function decodificarQrDesdeArchivo(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
      el.src = url;
    });

    const maxLado = 1100;
    const escala = Math.min(1, maxLado / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const ancho = Math.max(1, Math.round((img.naturalWidth || 1) * escala));
    const alto = Math.max(1, Math.round((img.naturalHeight || 1) * escala));

    const canvas = document.createElement('canvas');
    canvas.width = ancho;
    canvas.height = alto;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(img, 0, 0, ancho, alto);
    const imageData = ctx.getImageData(0, 0, ancho, alto);
    const resultado = jsQR(imageData.data, ancho, alto, {
      inversionAttempts: 'attemptBoth',
    });

    return resultado?.data ? String(resultado.data).trim() : null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Modal interactiva de escaneo QR con cámara seleccionable, lectura de imagen y modo pistola USB.
 *
 * @param {object} props Propiedades del escáner.
 * @param {boolean} props.abierto Controla la visibilidad del escáner.
 * @param {() => void} props.onCerrar Callback ejecutado al cerrar la modal.
 * @param {(codigo: string, origen: 'camara'|'imagen'|'pistola') => void} props.onDetectado Callback con el código QR leído.
 * @param {string} [props.titulo='Escáner QR de Mostrador'] Título principal del encabezado.
 * @param {string} [props.subtitulo] Subtítulo descriptivo.
 * @returns {import('react').ReactPortal|null} Portal del visor QR cuando `abierto` es `true`.
 */
export default function ErpQrScanner({
  abierto,
  onCerrar,
  onDetectado,
  titulo = 'Escáner QR de Mostrador',
  subtitulo = 'Selecciona la cámara conectada, apunta al QR del cliente o dispara con pistola lectora USB.',
}) {
  const [modo, setModo] = useState('camara'); // 'camara' | 'pistola'
  const [camaras, setCamaras] = useState([]);
  const [camaraSeleccionada, setCamaraSeleccionada] = useState('');
  const [estadoCamara, setEstadoCamara] = useState('inactivo'); // 'inactivo' | 'iniciando' | 'activo' | 'error'
  const [errorScanner, setErrorScanner] = useState('');
  const [sonidoActivo, setSonidoActivo] = useState(true);
  const [espejo, setEspejo] = useState(false);
  const [linternaDisponible, setLinternaDisponible] = useState(false);
  const [linternaActiva, setLinternaActiva] = useState(false);
  const [codigoLeidoFlash, setCodigoLeidoFlash] = useState('');
  const [valorPistola, setValorPistola] = useState('');
  const [leyendoImagen, setLeyendoImagen] = useState(false);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const intervaloRef = useRef(null);
  const bloqueadoRef = useRef(false);
  const detectorNativoRef = useRef(null);
  const inputArchivoRef = useRef(null);
  const inputPistolaRef = useRef(null);
  const sonidoRef = useRef(true);
  const onDetectadoRef = useRef(onDetectado);
  const onCerrarRef = useRef(onCerrar);

  useEffect(() => {
    sonidoRef.current = sonidoActivo;
  }, [sonidoActivo]);

  useEffect(() => {
    onDetectadoRef.current = onDetectado;
    onCerrarRef.current = onCerrar;
  }, [onDetectado, onCerrar]);

  /**
   * Detiene el bucle de lectura y apaga todas las pistas de video activas sin mutar estado React.
   *
   * @returns {void}
   */
  const detenerCamara = useCallback(() => {
    if (intervaloRef.current) {
      clearInterval(intervaloRef.current);
      intervaloRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {}
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {}
    }
  }, []);

  /**
   * Completa la detección de un código QR con retroalimentación visual/sonora
   * y entrega el valor al componente padre.
   *
   * @param {string} valorCrudo Cadena decodificada.
   * @param {'camara'|'imagen'|'pistola'} origen Fuente del escaneo.
   * @returns {void}
   */
  const manejarCodigoEncontrado = useCallback(
    (valorCrudo, origen) => {
      const limpio = String(valorCrudo || '').trim();
      if (!limpio || bloqueadoRef.current) return;
      bloqueadoRef.current = true;

      if (sonidoRef.current) {
        reproducirBeepExito();
      }
      setCodigoLeidoFlash(limpio);
      detenerCamara();

      setTimeout(() => {
        onDetectadoRef.current?.(limpio, origen);
        onCerrarRef.current?.();
      }, 260);
    },
    [detenerCamara]
  );

  /**
   * Enumera todos los dispositivos de video (`videoinput`) detectados por el navegador.
   *
   * @returns {Promise<MediaDeviceInfo[]>} Lista actualizada de cámaras disponibles.
   */
  const enumerarCamaras = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    try {
      const dispositivos = await navigator.mediaDevices.enumerateDevices();
      const soloVideo = dispositivos.filter((d) => d.kind === 'videoinput');
      setCamaras(soloVideo);
      return soloVideo;
    } catch {
      return [];
    }
  }, []);

  /**
   * Inicia la transmisión en vivo para el `deviceId` solicitado (o la cámara trasera por defecto)
   * y arranca el ciclo de decodificación QR híbrido (`BarcodeDetector` + `jsQR`).
   *
   * @param {string} [deviceIdPreferido=''] Identificador específico de cámara.
   * @returns {Promise<void>}
   */
  const iniciarCamara = useCallback(
    async (deviceIdPreferido = '') => {
      detenerCamara();
      bloqueadoRef.current = false;
      setLinternaDisponible(false);
      setLinternaActiva(false);
      setCodigoLeidoFlash('');
      setErrorScanner('');
      setEstadoCamara('iniciando');

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setEstadoCamara('error');
        setErrorScanner(
          'Tu navegador no expone acceso a cámara en este contexto. Usa HTTPS o localhost, o escanea mediante imagen o pistola lectora USB.'
        );
        return;
      }

      const opcionesIntento = [];
      if (deviceIdPreferido) {
        opcionesIntento.push({
          video: {
            deviceId: { exact: deviceIdPreferido },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      }
      opcionesIntento.push({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      opcionesIntento.push({ video: true, audio: false });

      let stream = null;
      let ultimoError = null;

      for (const constraints of opcionesIntento) {
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
          break;
        } catch (err) {
          ultimoError = err;
          if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
            break;
          }
        }
      }

      if (!stream) {
        setEstadoCamara('error');
        const nombreErr = ultimoError?.name || '';
        if (nombreErr === 'NotAllowedError' || nombreErr === 'PermissionDeniedError') {
          setErrorScanner(
            'Permiso de cámara denegado. Habilita el acceso a la cámara en el candado de la barra de direcciones del navegador y presiona "Reintentar".'
          );
        } else if (nombreErr === 'NotFoundError' || nombreErr === 'DevicesNotFoundError') {
          setErrorScanner(
            'No se detectó ninguna cámara conectada en este equipo. Puedes conectar una webcam USB, subir una captura del QR o usar una pistola lectora USB.'
          );
        } else if (nombreErr === 'NotReadableError' || nombreErr === 'TrackStartError') {
          setErrorScanner(
            'La cámara seleccionada está siendo utilizada por otra aplicación (Zoom, Teams, OBS, etc.). Ciérrala o elige otro dispositivo en el selector.'
          );
        } else {
          setErrorScanner(
            ultimoError?.message ||
              'No fue posible encender la cámara. Verifica los permisos o selecciona otro dispositivo.'
          );
        }
        await enumerarCamaras();
        return;
      }

      streamRef.current = stream;

      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.() || {};
      const idActivo = settings.deviceId || deviceIdPreferido || '';

      // Verificar soporte de linterna (torch) en cámaras móviles/tablets
      try {
        const caps = track?.getCapabilities?.();
        setLinternaDisponible(Boolean(caps?.torch));
      } catch {
        setLinternaDisponible(false);
      }

      // Listar cámaras ya con etiquetas visibles tras otorgar permiso
      const listaActual = await enumerarCamaras();
      const idFinal = idActivo || listaActual[0]?.deviceId || '';
      if (idFinal) {
        setCamaraSeleccionada(idFinal);
        try {
          localStorage.setItem(STORAGE_KEY_CAMARA, idFinal);
        } catch {}
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        try {
          await videoRef.current.play();
        } catch {}
      }

      setEstadoCamara('activo');

      // Inicializar BarcodeDetector nativo una sola vez si existe en el navegador
      if (
        !detectorNativoRef.current &&
        typeof window !== 'undefined' &&
        'BarcodeDetector' in window
      ) {
        try {
          detectorNativoRef.current = new window.BarcodeDetector({
            formats: ['qr_code'],
          });
        } catch {
          detectorNativoRef.current = null;
        }
      }

      // Ciclo de decodificación (~9 fps) para bajo consumo de CPU y respuesta instantánea
      let procesandoFrame = false;
      intervaloRef.current = setInterval(async () => {
        if (procesandoFrame || bloqueadoRef.current) return;
        const video = videoRef.current;
        if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;

        procesandoFrame = true;
        try {
          // 1) Intento acelerado por hardware (BarcodeDetector)
          if (detectorNativoRef.current) {
            try {
              const codigos = await detectorNativoRef.current.detect(video);
              if (Array.isArray(codigos) && codigos[0]?.rawValue) {
                manejarCodigoEncontrado(codigos[0].rawValue, 'camara');
                return;
              }
            } catch {
              // Si BarcodeDetector falla en un frame, continuamos con jsQR
            }
          }

          // 2) Decodificación universal sobre canvas con jsQR
          const canvas = canvasRef.current;
          if (!canvas) return;
          const maxAncho = 640;
          const escala = Math.min(1, maxAncho / video.videoWidth);
          const w = Math.max(1, Math.round(video.videoWidth * escala));
          const h = Math.max(1, Math.round(video.videoHeight * escala));

          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) return;

          ctx.drawImage(video, 0, 0, w, h);
          const frame = ctx.getImageData(0, 0, w, h);
          const qr = jsQR(frame.data, w, h, { inversionAttempts: 'attemptBoth' });
          if (qr?.data) {
            manejarCodigoEncontrado(qr.data, 'camara');
          }
        } finally {
          procesandoFrame = false;
        }
      }, 110);
    },
    [detenerCamara, enumerarCamaras, manejarCodigoEncontrado]
  );

  // Ciclo de vida al abrir/cerrar y al alternar entre modo cámara y pistola USB
  useEffect(() => {
    if (!abierto) {
      detenerCamara();
      return undefined;
    }

    document.body.style.overflow = 'hidden';
    const alEscape = (e) => {
      if (e.key === 'Escape') {
        detenerCamara();
        onCerrarRef.current?.();
      }
    };
    document.addEventListener('keydown', alEscape);

    const alCambioDispositivos = () => {
      enumerarCamaras();
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', alCambioDispositivos);

    let timerArranque = null;
    if (modo === 'camara') {
      let guardada = '';
      try {
        guardada = localStorage.getItem(STORAGE_KEY_CAMARA) || '';
      } catch {}
      timerArranque = setTimeout(() => {
        iniciarCamara(guardada);
      }, 40);
    } else {
      detenerCamara();
      timerArranque = setTimeout(() => {
        setValorPistola('');
        inputPistolaRef.current?.focus();
      }, 40);
    }

    return () => {
      if (timerArranque) clearTimeout(timerArranque);
      document.body.style.overflow = '';
      document.removeEventListener('keydown', alEscape);
      navigator.mediaDevices?.removeEventListener?.('devicechange', alCambioDispositivos);
      detenerCamara();
    };
  }, [abierto, modo, iniciarCamara, detenerCamara, enumerarCamaras]);

  /**
   * Cambia la cámara activa al elegir otro dispositivo en el selector.
   *
   * @param {string} nuevoDeviceId Identificador de dispositivo elegido.
   * @returns {void}
   */
  function cambiarDispositivoCamara(nuevoDeviceId) {
    setCamaraSeleccionada(nuevoDeviceId);
    try {
      localStorage.setItem(STORAGE_KEY_CAMARA, nuevoDeviceId);
    } catch {}
    iniciarCamara(nuevoDeviceId);
  }

  /**
   * Alterna la linterna/flash de la cámara activa cuando el hardware lo permite.
   *
   * @returns {Promise<void>}
   */
  async function alternarLinterna() {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track || !linternaDisponible) return;
    const siguiente = !linternaActiva;
    try {
      await track.applyConstraints({ advanced: [{ torch: siguiente }] });
      setLinternaActiva(siguiente);
    } catch {
      setLinternaDisponible(false);
    }
  }

  /**
   * Procesa una imagen subida manualmente para extraer un Código QR.
   *
   * @param {React.ChangeEvent<HTMLInputElement>} e Evento de selección de archivo.
   * @returns {Promise<void>}
   */
  async function manejarSubidaImagenQr(e) {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;

    setLeyendoImagen(true);
    setErrorScanner('');
    try {
      const codigo = await decodificarQrDesdeArchivo(archivo);
      if (!codigo) {
        setErrorScanner(
          'No se detectó ningún código QR legible en la imagen seleccionada. Asegúrate de que el cuadro del QR esté completo y nítido.'
        );
        return;
      }
      manejarCodigoEncontrado(codigo, 'imagen');
    } catch (err) {
      setErrorScanner(err.message || 'No se pudo procesar la imagen.');
    } finally {
      setLeyendoImagen(false);
    }
  }

  /**
   * Captura el código enviado por una pistola lectora USB/Bluetooth al presionar Enter.
   *
   * @param {React.FormEvent<HTMLFormElement>} e Evento submit.
   * @returns {void}
   */
  function confirmarLecturaPistola(e) {
    e.preventDefault();
    const limpio = valorPistola.trim();
    if (!limpio) return;
    manejarCodigoEncontrado(limpio, 'pistola');
  }

  const opcionesCamaras = useMemo(() => {
    if (camaras.length === 0) {
      return [{ value: '', label: 'Buscando cámaras conectadas...' }];
    }
    return camaras.map((cam, idx) => {
      const etiqueta = (cam.label || '').trim();
      const esTrasera = /back|rear|traser|environment/i.test(etiqueta);
      const esFrontal = /front|user|frontal|integrated|webcam/i.test(etiqueta);
      return {
        value: cam.deviceId,
        label: etiqueta || `Cámara ${idx + 1}`,
        badge: esTrasera ? 'Trasera' : esFrontal ? 'Frontal' : undefined,
      };
    });
  }, [camaras]);

  if (!abierto || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="erp-qr-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="erp-qr-scanner-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          detenerCamara();
          onCerrar?.();
        }
      }}
    >
      <div className="erp-qr-modal">
        {/* Encabezado */}
        <header className="erp-qr-modal__head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <span className="erp-qr-modal__badge-ico" aria-hidden="true">
              <ErpIcon name="scan" size={20} />
            </span>
            <div style={{ minWidth: 0 }}>
              <h3 id="erp-qr-scanner-title" className="erp-qr-modal__title">
                {titulo}
              </h3>
              <p className="erp-qr-modal__sub">{subtitulo}</p>
            </div>
          </div>

          <button
            type="button"
            className="cerrar"
            onClick={() => {
              detenerCamara();
              onCerrar?.();
            }}
            aria-label="Cerrar escáner QR"
          >
            ✕
          </button>
        </header>

        {/* Selector de modo: Cámara en vivo vs Pistola lectora USB */}
        <div className="erp-qr-modal__toolbar">
          <div className="erp-segmented erp-qr-mode-tabs">
            <button
              type="button"
              className={modo === 'camara' ? 'activo' : ''}
              onClick={() => {
                setErrorScanner('');
                setModo('camara');
              }}
            >
              <ErpIcon name="camera" size={14} />
              <span>Cámara en vivo</span>
            </button>
            <button
              type="button"
              className={modo === 'pistola' ? 'activo' : ''}
              onClick={() => {
                setErrorScanner('');
                setModo('pistola');
              }}
            >
              <ErpIcon name="qrcode" size={14} />
              <span>Pistola lectora USB / BT</span>
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              onClick={() => setSonidoActivo((v) => !v)}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
              title={sonidoActivo ? 'Silenciar tono al leer QR' : 'Activar tono al leer QR'}
            >
              <ErpIcon name={sonidoActivo ? 'volume' : 'volume-x'} size={14} />
              <span>{sonidoActivo ? 'Sonido' : 'Silencio'}</span>
            </button>

            <button
              type="button"
              disabled={leyendoImagen}
              onClick={() => inputArchivoRef.current?.click()}
              className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
              title="Leer código QR desde una captura de pantalla o fotografía"
            >
              <ErpIcon name="image" size={14} />
              <span>{leyendoImagen ? 'Leyendo...' : 'Desde imagen'}</span>
            </button>
            <input
              ref={inputArchivoRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={manejarSubidaImagenQr}
            />
          </div>
        </div>

        {/* Cuerpo principal */}
        <div className="erp-qr-modal__body">
          {errorScanner && (
            <ErpAlerta variante="error" compacto titulo="Atención del escáner">
              {errorScanner}
            </ErpAlerta>
          )}

          {modo === 'camara' ? (
            <>
              {/* Selector de dispositivo de cámara */}
              <div className="erp-qr-device-row">
                <div style={{ flex: 1, minWidth: 220 }}>
                  <label className="erp-label" style={{ marginBottom: 5 }}>
                    Dispositivo de cámara ({camaras.length}{' '}
                    {camaras.length === 1 ? 'detectado' : 'detectados'})
                  </label>
                  <ErpSelect
                    compact
                    value={camaraSeleccionada}
                    onChange={cambiarDispositivoCamara}
                    options={opcionesCamaras}
                    placeholder="Seleccionar cámara..."
                    searchable={false}
                    disabled={camaras.length === 0}
                  />
                </div>

                <div className="erp-qr-device-actions">
                  <button
                    type="button"
                    onClick={() => iniciarCamara(camaraSeleccionada)}
                    className="erp-btn erp-btn--secundario erp-btn--sm erp-btn--pill"
                    title="Reconectar o refrescar cámaras disponibles"
                  >
                    <ErpIcon
                      name="refresh"
                      size={14}
                      className={estadoCamara === 'iniciando' ? 'erp-spin' : ''}
                    />
                    <span>Reconectar</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setEspejo((v) => !v)}
                    className={`erp-btn erp-btn--sm erp-btn--pill ${
                      espejo ? 'erp-btn--uva' : 'erp-btn--secundario'
                    }`}
                    title="Voltear vista horizontalmente (útil en cámaras frontales)"
                  >
                    <span>Espejo</span>
                  </button>

                  {linternaDisponible && (
                    <button
                      type="button"
                      onClick={alternarLinterna}
                      className={`erp-btn erp-btn--sm erp-btn--pill ${
                        linternaActiva ? 'erp-btn--primario' : 'erp-btn--secundario'
                      }`}
                      title="Encender o apagar linterna del dispositivo"
                    >
                      <ErpIcon name="zap" size={14} />
                      <span>{linternaActiva ? 'Luz ON' : 'Luz'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Visor de video en vivo con retícula corporativa */}
              <div className={`erp-qr-stage ${codigoLeidoFlash ? 'erp-qr-stage--ok' : ''}`}>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className={`erp-qr-video ${espejo ? 'erp-qr-video--mirror' : ''}`}
                />
                <canvas ref={canvasRef} style={{ display: 'none' }} />

                {/* Retícula de enfoque sobre el video */}
                <div className="erp-qr-overlay" aria-hidden="true">
                  <div className="erp-qr-reticle">
                    <span className="erp-qr-corner erp-qr-corner--tl" />
                    <span className="erp-qr-corner erp-qr-corner--tr" />
                    <span className="erp-qr-corner erp-qr-corner--bl" />
                    <span className="erp-qr-corner erp-qr-corner--br" />
                    {estadoCamara === 'activo' && !codigoLeidoFlash && (
                      <span className="erp-qr-laser" />
                    )}
                  </div>
                </div>

                {/* Indicador de estado en esquina superior */}
                <div className="erp-qr-stage__pill">
                  <span
                    className={`erp-qr-dot ${
                      codigoLeidoFlash
                        ? 'erp-qr-dot--ok'
                        : estadoCamara === 'activo'
                          ? 'erp-qr-dot--live'
                          : 'erp-qr-dot--idle'
                    }`}
                  />
                  <span>
                    {codigoLeidoFlash
                      ? `Detectado: ${codigoLeidoFlash}`
                      : estadoCamara === 'iniciando'
                        ? 'Encendiendo cámara...'
                        : estadoCamara === 'activo'
                          ? 'Escaneando en vivo'
                          : 'Cámara detenida'}
                  </span>
                </div>

                {/* Overlay cuando está iniciando o falló */}
                {estadoCamara !== 'activo' && !codigoLeidoFlash && (
                  <div className="erp-qr-stage__empty">
                    <ErpIcon name="camera" size={32} />
                    <strong>
                      {estadoCamara === 'iniciando'
                        ? 'Solicitando acceso a la cámara...'
                        : 'Cámara no disponible'}
                    </strong>
                    <span>
                      {estadoCamara === 'iniciando'
                        ? 'Acepta el permiso en tu navegador para comenzar a leer códigos QR.'
                        : 'Elige otro dispositivo arriba, sube una captura QR o cambia a Pistola lectora USB.'}
                    </span>
                    {estadoCamara === 'error' && (
                      <button
                        type="button"
                        onClick={() => iniciarCamara(camaraSeleccionada)}
                        className="erp-btn erp-btn--primario erp-btn--sm erp-btn--pill"
                        style={{ marginTop: 4 }}
                      >
                        <ErpIcon name="refresh" size={14} />
                        <span>Reintentar acceso</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            /* Modo Pistola Lectora Física USB / Bluetooth (HID) */
            <form onSubmit={confirmarLecturaPistola} className="erp-qr-usb-panel">
              <div className="erp-qr-usb-panel__ico" aria-hidden="true">
                <ErpIcon name="scan" size={28} />
              </div>
              <h4 className="erp-qr-usb-panel__title">Listo para pistola lectora 2D (USB / Bluetooth)</h4>
              <p className="erp-qr-usb-panel__desc">
                Conecta cualquier lector físico de códigos QR por USB o Bluetooth. Al disparar sobre
                el celular del cliente, el lector escribirá automáticamente el código y enviará{' '}
                <b>Enter</b> para abrir el expediente de entrega.
              </p>

              <div className="erp-qr-usb-panel__input-row">
                <input
                  ref={inputPistolaRef}
                  type="text"
                  className="erp-input erp-qr-usb-panel__input"
                  placeholder="Esperando disparo del lector (ej. QR-CND-261217-9431)..."
                  value={valorPistola}
                  onChange={(e) => setValorPistola(e.target.value)}
                  autoComplete="off"
                />
                <button
                  type="submit"
                  disabled={!valorPistola.trim()}
                  className="erp-btn erp-btn--primario erp-btn--pill erp-btn-user-primary"
                >
                  <ErpIcon name="check" size={15} />
                  <span>Validar</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
