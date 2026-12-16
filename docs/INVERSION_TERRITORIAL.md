# Control financiero territorial de Higo — modelo en dos fases

## Objetivo

Esta sección complementa **Ingresos por municipio** (PR #194) y no lo sustituye. Permite
documentar las aportaciones, los gastos de lanzamiento y operación, los impuestos
pagados y los pagos **efectivamente realizados** de devolución de capital o
rendimiento al socio. Las dos etapas de la propuesta de asociación son:

1. **Fase de expansión y recuperación.** Se acuerdan inversiones progresivas por
   municipio; cada desembolso se aprueba mediante su propio presupuesto y se
   documenta. El porcentaje de flujo neto distribuible y cualquier rendimiento
   deberán constar en un convenio formal, sin establecer rendimientos garantizados.
2. **Sociedad accionaria eventual.** Tras cumplir las condiciones contractuales
   y la recuperación pactada, podrá negociarse la entrada en HIGO TECHNOLOGIES, C.A.
   mediante los instrumentos corporativos apropiados. La aplicación **no**
   adjudica acciones ni cambia automáticamente de fase.

## Qué registra el módulo

- Un proyecto con un municipio, un nombre, una etiqueta de socio y
  la referencia del contrato suscrito, si ya existe.
- Aportaciones de capital, gastos de lanzamiento y marketing,
  gastos operativos locales, costes centrales asignados, impuestos
  pagados, reintegros de gastos y dos componentes separados de pago al
  socio: **capital devuelto** y **rendimiento pagado**.
- Importe original en USD o VES. Para VES exige tipo de cambio, fecha
  y fuente documentada; el sistema deriva equivalencia contable en
  USD, **no** da por hecho que se recibieron dólares.
- Referencia de comprobante y descripción obligatorias; bloquea
  reutilizar la misma referencia en el mismo proyecto.
- Registro inmutable: una segunda cuenta administrativa debe aprobar
  o rechazar el comprobante. La persona que lo creó no puede
  aprobarlo. Los movimientos aprobados no se pueden editar ni borrar
  desde el cliente. Las correcciones contables requieren
  procedimiento independiente con auditoría.
- Un proyecto puede abrirse sin contrato definitivo para preparar la expansión.
  Para que una devolución de capital o rendimiento sea aprobable, debe
  registrarse luego la referencia del acuerdo firmado (una sola vez, con
  auditoría), conservando la copia original fuera del panel.
- La aprobación de devolución de capital nunca puede superar el
  capital aportado y aprobado. Las aprobaciones de devolución de capital
  y rendimiento exigen referencia contractual previamente registrada.

## Qué **NO** hace todavía

- **No mueve dinero**, ni conecta directamente con las cuentas bancarias.
- No determina liquidez, impuestos adeudados, beneficio neto,
  flujo distribuible, porcentajes de participación, valoración ni acciones.
- No calcula ni paga automáticamente el 60/40, 80/20, 1,2x ni
  ningún otro ejemplo anterior de negociación.
- No comprueba de forma automática la autenticidad del justificante
  proporcionado; quien apruebe debe conciliarlo externamente.
- No clasifica automáticamente los ingresos de membresías como
  utilidad del proyecto. El reporte de ingresos es un sistema aparte.
- No incluye aún un módulo de facturación fiscal ni un libro mayor
  contable completo.

## Gestión del despliegue

Esta migración **depende** de la migración de municipios del PR #194
(`20261215190000_municipal_membership_revenue.sql`).
Instalarla solo después de fusionar ese PR o mediante los
despliegues apilados que garanticen el orden.

Se requiere:
1. Verificar replay de migraciones, build y pruebas de regresión.
2. Probar permisos con cuenta admin, cuenta no admin y dos cuentas admin
   para aprobar un movimiento. Probar pago sin contrato y devolución
   que exceda el capital.
3. Revisar reglas de conversión VES/USD con contabilidad y tasa aplicable.
4. Confirmar que el documento legal del socio fija el método de
   recuperación y los costes permitidos. Solo entonces pasar
   de registro descriptivo a liquidaciones verificadas.
5. Habilitar en producción luego de QA. No migrar históricos,
   no crear movimientos ficticios de prueba en producción.

Ruta prevista: `https://higoapp.com/#/admin/municipal-financing`.

**Sin monto global prefijado:** cada lanzamiento tendrá sus propios
comprobantes y condiciones formales. Se preserva la separación entre
HIGO TECHNOLOGIES, C.A. (Venezuela) y Higo Technologies, Inc.
(Delaware), evitando atribuir participaciones entre ellas sin acuerdos.
