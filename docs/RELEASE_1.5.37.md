# Higo 1.5.37 (69) – actualización Android

El AAB 1.5.36 (68) contiene los tres marcadores nuevos y el mismo código de navegación que el APK QA 73cbe65; se compararon sus archivos byte a byte. Un reporte desde Play muestra el marcador antiguo y control verde. La causa exacta aún requiere confirmar la versión instalada y probar una actualización en el dispositivo. El nombre fijo del entry JS y de ciertos assets permite reutilización indeseada de recursos.

- Android: entrada y assets generados con hash de contenido.
- Al abrir una nueva versión de Android, limpiar una sola vez la caché de recursos de WebView antes de cargar el puente Capacitor. No tocar cookies, almacenamiento web, sesiones ni datos de la app.
- Mantener todos los cambios de navegación y conversión BCV de 1.5.36; verificar en el AAB activo el flag, los tres vehículos y los equivalentes BCV.
- Sin cambios a producción web ni a base de datos.

## Validación en teléfono
1. Confirmar la versión instalada en Ajustes de Android (no solo ficha de Play).
2. Actualizar desde Play mediante prueba interna, sin desinstalar ni borrar datos; verificar que la sesión siga activa.
3. Conductor en línea sin viaje: marcador original nuevo orientado al rumbo, seguimiento de cámara y botón azul.
4. Viaje al origen y al destino: navegación satelital, posición visible, orientación, recálculo y aviso de llegada.
5. Validar importes USD y equivalentes BCV donde corresponda. No promover a producción hasta validar en un recorrido real.
