# Higo Android 1.5.36 (68) – candidato de Play Console

- Base: versión publicada 1.5.35 (67), commit da82cb3128ffabd53fd9fa667db5dc48938afa16.
- Navegación QA validada por CI: commit 73cbe658246a3b29e5c77e2122ff76b78d1b6e1d, PR #200.
- Identidad: com.higoapp.ve; API objetivo 36; minSDK 24; keystore original de GitHub Secrets.
- Flag de navegación del conductor activo únicamente en esta compilación Android, mapa Google, demo aislada desactivada. Shop permanece desactivado como en 1.5.35.
- Se conservan los ajustes de ubicación y precios de 1.5.35 y los flujos de pasajeros, envíos, membresías y notificaciones.
- Se conserva la conversión USD a bolívares según BCV del PR #198: componente compartido RideBcvAmount en el pago del pasajero y cobro QR del conductor; precisión completa, resultado a dos decimales y no usar tasa obsoleta. Se valida con tests/ride-bcv.test.mjs y el bundle compilado.
- Cambios: mapa satelital, marcadores de vehículo originales, cámara y seguimiento automático, HUD, recuperación GPS, solicitudes de ruta acotadas y aviso visual/voz de llegada. La finalización del viaje permanece manual.
- El workflow de release produce AAB y APK firmados: no publica en Play Console, no modifica Supabase y no despliega Hostinger.
- Antes de publicar: validar en un dispositivo real el recálculo en movimiento, la llegada a origen/destino, la transición de las etapas del viaje, el cierre manual, la tarifa y las notificaciones. El propietario gestiona Play Console.
- Rollback de navegación: reconstruir con versión superior de Play y flag desactivado; no reutilizar versionCode 68.
