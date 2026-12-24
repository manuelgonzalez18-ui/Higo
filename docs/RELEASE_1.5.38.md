# Higo 1.5.38 (70) – vehículo en mapa de pasajero

La recepción de solicitudes y notificaciones de Higo Driver fue confirmada por el usuario en 1.5.37. No se altera el despacho, estado online, notificaciones, ubicación, cálculo de rutas, BCV ni la caché por versión. No hay migración de base de datos.

En 1.5.37 el marcador propio del conductor usaba los tres assets nuevos, pero los marcadores de conductores cercanos y del conductor asignado del mapa Google del pasajero seguían usando los assets históricos. Se comparte la misma selección de imágenes cenitales (carro/moto/camioneta) cuando está activa la navegación nueva, sin activar la cámara de conductor en la pantalla de pasajero. Se compensa el rumbo con el giro del mapa y se mantienen los tamaños de marcadores del pasajero.

Pruebas de aceptación: actualizar tanto Higo App (pasajero) como Higo Driver desde Play por prueba interna, comprobar búsqueda con conductor en línea, marcador durante espera y después de aceptar, rumbo con mapa rotado, y viaje completo. Mantener la sesión; no borrar datos.