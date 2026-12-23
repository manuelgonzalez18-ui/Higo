# Higo Driver — etapa 1 (experimental)
 
Objetivo: navegación vial legible y de baja distracción, conservando la identidad Higo. No es una copia de Google Maps ni una integración del Navigation SDK.

## Activación exclusiva en pruebas

El flag de compilación `VITE_DRIVER_NAVIGATION_PREVIEW=true` habilita el nuevo aspecto del mapa del conductor con el motor Google, también cuando está en línea esperando solicitudes y al finalizar un viaje. La guía de ruta solo se activa durante recogida y destino de viajes de pasajeros. Por defecto es falso, no exige habilitar APIs adicionales. Mapbox, envíos y las pantallas del pasajero conservan su vista habitual.

```sh
npm ci --legacy-peer-deps --no-audit --no-fund
VITE_DRIVER_NAVIGATION_PREVIEW=true VITE_MAP_ENGINE=google npm run build
```

Usar una cuenta, proyecto y credenciales de mapas autorizados para el entorno QA. No publicar esta rama en producción. Las pruebas de ruta requieren conectividad y configuración de Google Maps con un mapa vectorial compatible con el dispositivo; Google puede degradar a raster. El mapa inicia con la vista satelital híbrida de Higo (fotografía con nombres de calles). El control de capas permite cambiar al mapa vial; su apariencia oscura se selecciona al abrir cada tramo (19:00–05:59 hora local del dispositivo) y no cambia la tarifa nocturna. El modo oscuro no afecta las imágenes satelitales.

## APK de QA para dispositivo (no Play Store)

El workflow `Higo Driver Navigation QA APK` se ejecuta únicamente en la rama `agent/driver-navigation-preview`, con las mismas funciones operativas de la release 1.5.35, el motor Google y la navegación experimental activa. Genera exclusivamente un APK firmado con nombre de versión `1.5.35-nav-qa`, mismo package y versionCode 67; no genera un AAB ni publica un release. Usar un Android de pruebas sin la app principal. Si Android rechaza la firma, no desinstalar la aplicación habitual: usar otro dispositivo. El APK usa el backend existente, por lo que se deben usar cuentas de prueba autorizadas, sin viajes de terceros ni alertas reales, y nunca realizar cobros reales durante la validación.

El HUD oculta instrucciones de ruta si el GPS no es reciente o su precisión conocida supera 80 m. Si Directions falla, se retira la ruta anterior y se reintenta con nuevas lecturas de GPS, con límite temporal; el conductor no queda con indicaciones de un tramo anterior. La posición del vehículo usa GPS sin forzar ajuste a una vía cercana. Los avisos de voz del piloto se deduplican por maniobra y ubicación y se suspenden cuando no hay GPS válido, no hay una ruta reciente o se espera al pasajero. No es ajuste de carril ni una garantía de navegación offline.

## Comprobaciones de aceptación


- Antes de aceptar un viaje, ponerse en línea: comprobar vista satelital, vehículo nuevo según el perfil, botón de recentrado azul, zoom y ausencia de instrucciones, ruta y voz. Viaje de prueba: aceptar, llegar a origen, esperar, iniciar y completar; comprobar que vuelve al mismo diseño nuevo sin una ruta residual. Confirmar cobro y estado. No usar SOS real en pruebas.
- Conducción en simulación/acompañante: zoom, seguimiento, giro, vista cenital y recentrado. El seguimiento vuelve automáticamente tras seis segundos sin gestos manuales (o al tocar recentrar / volver al primer plano). La cámara ajusta el zoom según la maniobra y usa la proyección de Google para mantener el marcador GPS entre la tarjeta superior e inferior, incluso con instrucciones largas o tarjeta ampliada. Verificar que no quede oculto, probar zoom y arrastre, espera, recogida y destino; repetir de día y noche.
- Probar llegada muy próxima al origen/destino y error de Directions: el mapa no debe leer una ETA ausente, mostrar una estimación inventada ni cerrar el panel. Debe permanecer visible el vehículo con aviso de cercanía o de reintento mientras no haya ETA válida.
- Ruta por rotonda, desvío y pérdida de señal: comparar la indicación con la ruta y la voz. No dar por válida la guía sin prueba de dispositivo. En la etapa 1, las distancias son aproximaciones de la última respuesta de Directions; no son navegación nativa ni garantizan ajuste al carril.
- Comprobar mapa en teléfono de gama baja, velocidad cero y velocidad GPS ausente u obsoleta. La lectura debe mostrar — cuando no esté disponible.
- Verificar llamadas, chat, panel de detalles, espera, pago y acceso al SOS (sin accionarlo).
- El modo de navegación experimental utiliza un nuevo conjunto original de carro, moto con conductor y camioneta vistos desde arriba. Los tres frentes apuntan al norte a 0°. El marcador se alinea al rumbo GPS mediante la proyección real en pantalla de un punto virtual hacia adelante; si la proyección no está disponible se usa la diferencia entre rumbo GPS y rumbo real del mapa. No se desplaza el vehículo hacia la ruta ni se altera su ubicación. Comprobar rotación al cruzar el norte, girar a ambos lados, cambiar capa, brújula y recentrar. Los marcadores existentes (incluida la moto lateral) se conservan fuera del modo experimental.
- Revisar métricas de Directions antes y después; los recálculos del prototipo limitan las solicitudes repetidas por movimiento y tiempo.
- Probar pasajero, envíos y configuraciones sin flag. Verificar `npm run check` y Quality Gate.

### Secuencia de campo (acompañante, sin operar el teléfono al conducir)

1. Puerto Encantado/Higuerote: verificar rotonda, posición del marcador, distancia de maniobra y aviso de voz.
2. Un tramo urbano con giro y desvío controlado: comprobar recálculo, recuperación de cámara y que no se repita continuamente la misma voz.
3. Tramo hacia Curiepe: comprobar avance, pérdida de señal y recuperación; probar interrupción de GPS o datos solo desde un vehículo detenido en lugar seguro. Comprobar que la app no complete automáticamente el viaje.
4. Verificar llegada, inicio y cierre del viaje de prueba, vuelta a la espera en línea con el nuevo vehículo y sin instrucciones ni ruta residual, chat controlado y ausencia de cambios en tarifa. No pulsar SOS real.
5. Registrar modelo de teléfono, versión, hora, duración aproximada, errores y resultado; sin copiar ubicaciones ni datos de pasajeros reales. Detener la prueba ante indicaciones desfasadas, pantalla bloqueada, cambios inesperados de estado o errores de Maps.

Rollback: construir sin el flag (o con valor false). No hay migraciones, ni cambios de precios, roles o pagos.

Etapa 2: evaluar Navigation SDK nativo de Android, contrato/consumo, proyecto de facturación, puente Capacitor y pruebas en los recorridos reales de Brión antes de adoptar.

## Demostración visual aislada

`VITE_DRIVER_NAVIGATION_DEMO=true npm run build` produce solo `navigation-qa.html`, una pantalla de QA que usa el HUD real con recorrido y velocidad simulados y una vista aérea ilustrativa (geografía ficticia), con opción de cambiar al mapa esquemático. La imagen no es cartografía real. No monta la aplicación, no inicializa Supabase/Firebase, no utiliza Google Maps, no registra service workers y no llama a soporte, telefonía, chats ni SOS. No debe usarse para conducir. En Vercel activar el flag solo en la rama preview experimental, nunca en producción.

La demo permite revisar cada marcador sin reinstalar un selector en la interfaz: `navigation-qa.html?vehicle=carro`, `navigation-qa.html?vehicle=moto` o `navigation-qa.html?vehicle=camioneta`. La aplicación real selecciona el marcador según el vehículo del perfil.

## Recuperación de ruta y aviso de llegada (QA)

- En viaje se conserva la respuesta válida mientras se solicita la siguiente. Una nueva posición GPS no cancela la solicitud pendiente; vence en 12 s, se descartan respuestas tardías y se reintenta sin depender de que el vehículo se mueva. Si la biblioteca de rutas no está lista, el watchdog también muestra el estado de reintento. No se afirma que hay una ruta válida si la solicitud falla.
- Si el GPS nativo deja de entregar posiciones en primer plano, se intenta obtener una muestra real con el permiso ya concedido; la recuperación está limitada en frecuencia y se rechazan muestras antiguas. Sin un fix válido se sigue indicando que falta GPS.
- La llegada se muestra en la tarjeta y se anuncia por voz (si está activada), una vez por etapa del viaje: recogida o destino. Se exige una posición reciente, precisión conocida de hasta 25 m y baja velocidad cerca del destino (25 m, o hasta 40 m con ruta corta reciente corroborante; sin velocidad conocida, 15 m y precisión de 15 m). No marca llegada, inicia ni completa viajes automáticamente, no calcula tarifas y no cambia el estado del cobro.
- Prueba de campo como acompañante: avanzar con actualizaciones GPS frecuentes, comprobar que el HUD no queda calculando, simular pérdida/restitución de señal detenido, acercarse lentamente a recogida y destino, escuchar el anuncio una sola vez por etapa y verificar que completar sigue siendo manual.
