# Higo 1.5.39 (71) — recuperación de navegación y métodos de pago

Compilación Android para Play Console basada en Higo 1.5.38 (70) y el commit validado `7f14964777e77f4b34474a9c1289485443eb3215`. Incluye el trabajo de PR #204. Sin cambios de esquema ni publicación automática.

## Cambios
- Pasajero: «¿Cómo vas a pagar al conductor?» y Binance en lugar de Zelle. Selección del método antes de pagar, sin integración Binance ni confirmación automática. Se mantiene Pago Móvil y Efectivo, conversión BCV en la pantalla del pasajero y flujo de QR bancario existente.
- Conductor: si una consulta de direcciones falla, conserva la última ruta real y las estimaciones aproximadas únicamente mientras se mantiene un GPS reciente, preciso y dentro del margen de seguridad; evita instrucciones antiguas y aplica reintentos progresivos. No inventa rutas cuando no hay una respuesta válida.
- Mantiene las mejoras de navegación, marcadores de pasajero y conductor, notificaciones y caché de versiones anteriores.

## Validación
Quality Gate y Ride Experience Regression del commit de origen pasaron. El workflow verifica pruebas, build web, firma, paquete com.higoapp.ve, versionCode 71, versionName 1.5.39, SDK 36, assets de navegación y cadenas de los cambios en el bundle.

Pendiente prueba de campo de Android: selección de método de pago, QR, conversión BCV y recuperación del recorrido con señal intermitente antes de publicar en producción. No se despliega web ni Play desde este workflow.
