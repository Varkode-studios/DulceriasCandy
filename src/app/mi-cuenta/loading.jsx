/**
 * @module src/app/mi-cuenta/loading
 * @description Estado de carga automático de Next.js App Router (Suspense) para la ruta `/mi-cuenta`.
 *
 * Presenta un indicador accesible (`role="status"`, `aria-live="polite"`) mientras se carga
 * el portal de cuenta del comprador o se prepara el flujo de recuperación de contraseña.
 */

/**
 * Renderiza el spinner corporativo de espera mientras carga `/mi-cuenta`.
 *
 * @returns {JSX.Element} Contenedor de carga accesible con spinner corporativo.
 */
export default function MiCuentaLoading() {
  return (
    <div className="cplus-loading" role="status" aria-live="polite">
      <div className="candy-spinner" aria-hidden="true" />
      <p>Cargando tu cuenta...</p>
    </div>
  );
}
