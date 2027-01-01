# Modificaciones realizadas

Fecha: 2026-12-30

## Cambios en el proyecto

- Se creó inicialmente la estructura `src/` y `test/`, con archivos `.gitkeep`
  en sus carpetas hoja, para conservar las carpetas vacías.
- Se agregó el comando `test:office-depot` y Playwright como dependencia de
  desarrollo en `package.json`; `package-lock.json` se actualizó con npm.
- Se agregó `test/diagnostico/office-depot.ts` para abrir el portal real,
  cargar los datos locales de prueba, llenar los campos visibles disponibles y
  registrar etapas, errores de interfaz, errores JavaScript y respuestas de red.
  El CAPTCHA y el clic final de facturación permanecen bajo control humano.
- Se creó `data/office-depot-test.json` con los datos compartidos para esta
  prueba. La carpeta `data/` está excluida de Git; el archivo contiene datos
  personales y del ticket y no debe versionarse.
- Se actualizó el README con el uso del diagnóstico de Office Depot y la
  diferencia entre ese flujo real y `npm test`.

Estos cambios se iniciaron tras autorizar la implementación de una prueba real
de Office Depot. El diagnóstico debía mostrar dónde se detiene el flujo y qué
respuestas entrega el portal. La primera versión solo observaba la página; luego
se amplió para cargar el JSON y reportar el avance por etapa y campo.

## Corrección de SQLite

`npm test` inicialmente falló antes de ejecutar la lógica de los casos porque
faltaba `better_sqlite3.node`. Se reconstruyó `better-sqlite3` con npm y se
verificó el binding con una consulta SQLite en memoria (`SELECT 1`).

## Verificaciones y pendientes

- `npm run check`: pasó después de agregar el diagnóstico.
- El binding nativo de SQLite: reconstruido y verificado.
- Después de reconstruir SQLite, se ejecutó:
  `node --import tsx --test --test-force-exit --test-reporter=spec test/aceptacion/casos.spec.ts`
  Resultado: **15 aprobados, 0 fallidos**, contra el portal mock.
- `test/aceptacion/casos.spec.ts` no se modificó.
- El resultado 15/15 no representa una prueba contra Office Depot ni contra el
  ticket real. El diagnóstico real aún no se ha ejecutado.
- No se solicitó ni se emitió una factura real.

## Evaluación de los 15 casos existentes

Todos los casos siguientes pasaron con fallos controlados en el portal mock:

| # | Criterio | Resultado mock |
|---:|---|---|
| 1 | Ticket válido, CFDI y XML/PDF | APROBADO |
| 2 | Ticket duplicado, sin segunda emisión | APROBADO |
| 3 | Ticket inválido, cierre terminal | APROBADO |
| 4 | Sesión expirada y reanudación | APROBADO |
| 5 | Portal no disponible y reintento | APROBADO |
| 6 | Timeout incierto sin reemisión duplicada | APROBADO |
| 7 | XML no disponible y recuperación parcial | APROBADO |
| 8 | PDF no disponible y recuperación parcial | APROBADO |
| 9 | Muerte del worker y recuperación | APROBADO |
| 10 | Reinicio con trabajos pendientes | APROBADO |
| 11 | Evento duplicado e idempotencia | APROBADO |
| 12 | Exclusividad y concurrencia de sesiones | APROBADO |
| 13 | Respuesta inesperada del portal | APROBADO |
| 14 | Error de entrega sin refacturar | APROBADO |
| 15 | Registro de versión del conector | APROBADO |

**Evaluación con el ticket real:** PENDIENTE para los 15 criterios. Una sola
factura real no permite inyectar de forma segura caídas, timeouts ni fallos de
entrega; esos criterios se mantienen respaldados por los casos mock. La prueba
real debe registrar evidencia separada y no se debe presentar como 15/15 real.

## Auditoría del análisis de reutilización

Se agregó `auditoria-analisis-reutilizables-cfdi.md` tras leer el análisis completo
y contrastarlo con la arquitectura, README, código y fichas de hallazgos de este
workspace. La auditoría distingue lo verificable localmente de lo que no se
pudo confirmar porque los repositorios donantes no están disponibles aquí.
Registra, entre otros puntos, la mezcla de estado histórico y actual, la falta
de procedencia/commits/licencias, los riesgos de clasificación de reutilización,
el conteo inconsistente de alertas y la evidencia pendiente de UUID/XML/PDF para
cerrar documentalmente el flujo Soltec.

No se modificó el código funcional ni se ejecutaron pruebas para elaborar esa
auditoría.
