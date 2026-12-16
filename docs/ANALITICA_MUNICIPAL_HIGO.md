# Analítica municipal de Higo: trazabilidad comercial y operativa

**Alcance confirmado por el fundador:** este panel es para indicadores de Higo por
municipio, no para registrar gastos, aportaciones o dividendos de la alianza
estratégica. Se descartó el PR #195 de libro de inversiones, sin fusionarlo.

## Módulo

Nueva sección **Analítica municipal** en `/#/admin/municipal-revenue`,
asociada al permiso `view_analytics`. Exige ambas migraciones, en orden:
`20261215190000_municipal_membership_revenue.sql` y
`20261215194000_municipal_operational_analytics.sql`.

Se reporta por municipio (y por separado `Sin asignar`):

| Dimensión | Indicadores | Tipo |
| --- | --- | --- |
| Membresías | pagos USD Banesco validados, administrativos por conciliar, cortesías, anomalías | Período de pago; snapshot |
| Conductores | perfiles registrados, en línea, con membresía vigente | Estado actual, no histórico |
| Captación | solicitudes de registro, solicitudes convertidas/rechazadas | Solicitud creada en período |
| Usuarios | usuarios distintos que solicitaron viajes | Actividad real en período, no residentes |
| Viajes | solicitudes, aceptados, completados, cancelados | Creación en período, estado actual |
| Envíos | solicitudes, completados, cancelados | Creación en período, estado actual |
| Higo Shop | tiendas, pedidos y pedidos completados | Tiendas actuales, pedidos creados en período |

**Una persona puede solicitar servicios en más de un municipio.** Los
usuarios distintos por municipio no deben sumarse como un total nacional
único. La tasa de cancelación también depende del momento de corte.

## Integridad de la atribución

- La administración asigna un municipio operativo a cada conductor
  antes de sus futuras membresías; las membresías existentes no se
  etiquetan retroactivamente.
- Un viaje o envío nuevo se atribuye según su **origen** solo si
  coincide con **exactamente una** zona geográfica certificada como
  contenida dentro de un municipio. El círculo de cobertura actual
  de Higuerote (50 km) no se verifica automáticamente y puede abarcar
  municipios vecinos. No equivale a una frontera administrativa.
- La verificación de zonas requiere permiso `manage_zones`, nota
  de procedencia geográfica, MFA cuando aplica y auditoría. Si se
  modifican el centro, el radio o el municipio de una zona,
  la certificación se invalida automáticamente.
- Una solicitud de conductor con ciudad libre y una tienda existente
  permanecen sin municipio hasta que un administrador verifica
  individualmente la localidad. Las nuevas tiendas se pueden
  clasificar por una zona certificada.
- Los pedidos Shop nuevos se atribuyen según el municipio de la
  **tienda**, no la dirección del comprador. Los anteriores
  permanecen sin atribuir.
- La atribución de servicios/pedidos queda congelada al crearlos;
  las mudanzas y nuevas delimitaciones no modifican el historial.
- Los registros pasados no se reinterpretan silenciosamente.
  Se mantienen explícitamente como `Sin asignar`.
- Ninguna métrica de precio de viajes, ventas de tiendas ni pagos
  de pasajeros se confunde con el ingreso propio de Higo.
- Algunos datos históricos de membresías tienen errores de moneda:
  se reportan como anomalías y requieren conciliación independiente.

## Configuración pendiente tras el despliegue

1. Activar Higo Staging o un entorno QA equivalente para pruebas
   con roles administradores/no administradores.
2. Probar las migraciones, zonas solapadas, zona sin certificar,
   datos sin GPS y solicitudes con municipio desconocido.
3. Verificar límites municipales con fuentes confiables antes
   de activar cualquier radio de operación como zona territorial.
4. Asignar municipio a los conductores; verificar solicitudes
   y tiendas existentes sin inferencias masivas.
5. Validar la exactitud de totales en 7/30/90/365 días y CSV.

No incluye gasto de marketing, inversión de socios, distribución de
beneficios ni balances fiscales.
