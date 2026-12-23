# Higo Driver — etapa 1 (experimental)
 
Objetivo: navegación vial legible y de baja distracción, conservando la identidad Higo. No es una copia de Google Maps ni una integración del Navigation SDK.

## Activación exclusiva en pruebas

El flag de compilación `VITE_DRIVER_NAVIGATION_PREVIEW=true` habilita el prototipo en viajes de pasajeros durante recogida y destino con el motor Google. Por defecto es falso, no exige habilitar APIs adicionales. Mapbox, envíos, pasajeros e inactividad conservan su vista habitual.

```sh
npm ci --legacy-peer-deps --no-audit --no-fund
VITE_DRIVER_NAVIGATION_PREVIEW=true VITE_MAP_ENGINE=google npm run build
```

Usar una cuenta, proyecto y credenciales de mapas autorizados para el entorno QA. No publicar esta rama en producción. Las pruebas de ruta requieren conectividad y configuración de Google Maps con un mapa vectorial compatible con el dispositivo; Google puede degradar a raster. El mapa inicia con la vista satelital híbrida de Higo (fotografía con nombres de calles). El control de capas permite cambiar al mapa vial; su apariencia oscura se selecciona al abrir cada tramo (19:00–05:59 hora local del dispositivo) y no cambia la tarifa nocturna. El modo oscuro no afecta las imágenes satelitales.

## Comprobaciones de aceptación

- Viaje de prueba: aceptar, llegar a origen, esperar, iniciar y completar. Confirmar cobro y estado. No usar SOS real en pruebas.
- Conducción en simulación/acompañante: zoom, seguimiento, giro, vista cenital y recentrado; verificar que la cámara no persiga gestos manuales; repetir de día y noche.
- Ruta por rotonda, desvío y pérdida de señal: comparar la indicación con la ruta y la voz. No dar por válida la guía sin prueba de dispositivo. En la etapa 1, las distancias son aproximaciones de la última respuesta de Directions; no son navegación nativa ni garantizan ajuste al carril.
- Comprobar mapa en teléfono de gama baja, velocidad cero y velocidad GPS ausente u obsoleta. La lectura debe mostrar — cuando no esté disponible.
- Verificar llamadas, chat, panel de detalles, espera, pago y acceso al SOS (sin accionarlo).
- Carro y camioneta orientados al mapa; moto mantiene su marcador lateral existente.
- Revisar métricas de Directions antes y después; los recálculos del prototipo limitan las solicitudes repetidas por movimiento y tiempo.
- Probar pasajero, envíos y configuraciones sin flag. Verificar `npm run check` y Quality Gate.

Rollback: construir sin el flag (o con valor false). No hay migraciones, ni cambios de precios, roles o pagos.

Etapa 2: evaluar Navigation SDK nativo de Android, contrato/consumo, proyecto de facturación, puente Capacitor y pruebas en los recorridos reales de Brión antes de adoptar.

## Demostración visual aislada

`VITE_DRIVER_NAVIGATION_DEMO=true npm run build` produce solo `navigation-qa.html`, una pantalla de QA que usa el HUD real con recorrido y velocidad simulados y una vista aérea ilustrativa (geografía ficticia), con opción de cambiar al mapa esquemático. La imagen no es cartografía real. No monta la aplicación, no inicializa Supabase/Firebase, no utiliza Google Maps, no registra service workers y no llama a soporte, telefonía, chats ni SOS. No debe usarse para conducir. En Vercel activar el flag solo en la rama preview experimental, nunca en producción.
