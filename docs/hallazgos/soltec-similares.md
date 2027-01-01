# Hallazgos — Soltec (proveedor de facturación de Farmacias Similares)

**Corridas:** 31-dic-2026, `npm run test:observador` (1: aterrizaje; 2: flujo completo con **emisión real de CFDI** por llenado y clics humanos).
**Evidencia:** `data/evidencia/observador/facturasoltec.com/<marca>/` (local, no versionada).
**Ticket:** Farmacias Similares, 14-nov-2026, total $78.75 — facturado el último día hábil (31-dic).

> **Corrección de registro (01-ene-2027):** una versión anterior de este
> documento (y del ejemplo del observador) decía "Comex": fue un error de
> redacción del operador. El ticket observado siempre fue de **Farmacias
> Similares**. La evidencia lo confirmaba desde el primer endpoint: el campo
> `ClaveSimi` de `validaFacturaEnLinea` (Simi = Similares). El comercio
> **Comex** no tiene portal localizado hasta ahora y su ticket del 14-nov-2026
> quedó fuera de la ventana de facturación (venció el 31-dic-2026).

## Descubrimiento clave: comercio ≠ proveedor

El QR del ticket de **Farmacias Similares** resuelve a **facturasoltec.com**:
el comercio es Similares, la **plataforma de facturación es de Soltec**. Valida
el diseño del registro de conectores (§5.2): conectores por **proveedor**,
varios comercios mapeados a la misma plataforma (patrón Alsea/ORIGON del
donante facturasmxv1). Similares es una cadena nacional: un conector Soltec
potencialmente sirve a toda su red de tiendas y a cualquier otro comercio de
la plataforma.

## Flujo completo confirmado (con CFDI emitido)

Portal de **formularios de página completa** (POST → redirecciones 303/307,
sin SPA ni XHR en el flujo principal). **Sin CAPTCHA observado** en todo el
ciclo. El registro de navegaciones del observador lo capturó íntegro.

| # | Endpoint | Esquema del cuerpo | Rol |
|---|---|---|---|
| 1 | `POST /inicio/validaFacturaEnLinea` | `ClaveSimi, codigoBarras` | Validación inicial de tienda/ticket |
| 2 | `POST /inicio/validaDatosTicketPruebas` | `sucursal, codigoBarras, idEmpresa` | Validación del ticket |
| 3 | `POST /inicio/getRegimenFiscal` | `rfc, longitudRfc` | Régimen por RFC del receptor |
| 4 | `POST /inicio/getUsosCfdi` | `claveRegimenFiscal, longitudRfc` | Usos CFDI según régimen |
| 5 | `POST /inicio/guardaDatosTicket` | `ticketEnCentral, sucursal, codigoBarras, total, rfc, idEmpresa, razonSocial, cp, idRegimenFiscal, claveCfdi, formaPago, correo` | Guarda del formulario fiscal → HTTP 303 |
| 6 | `GET /inicio/genera_factura_en_linea_dynamodb/{idDatosTicket}` | — | Paso de generación |
| 7 | `GET /inicio/edita_factura/{idDatosTicket}/{folio}` | — | Pantalla de edición |
| 8 | `POST /inicio/actualizaDatosTicket` | `idDatosTicket` + payload fiscal | Confirmación tras edición → 303 |
| 9 | `GET /inicio/ticket_en_datos_ticket/{idDatosTicket}/{folio}` | — | Pantalla final (CFDI emitido) |

Claves de negocio observadas: `ClaveSimi/sucursal=71126` (tienda Similares),
`idEmpresa=25` (empresa del ticket observado; el catálogo idEmpresa↔comercio
se confirma al incorporar otro comercio de la plataforma), `idDatosTicket`
(p. ej. 5155274) enlaza los pasos 6–9. Los modales de consola
(`modalRazonSoci`, `constSituFiscFisca`) sugieren validación contra
Constancia de Situación Fiscal.

## Implicaciones para el conector

1. **Sin CAPTCHA + flujo de formularios** → candidato fuerte a conector HTTP
   con sesión de cookies. Pendiente: confirmar si el CAPTCHA aparece por
   riesgo/escala.
2. **Reanudabilidad nativa**: `idDatosTicket` persiste entre pasos. Un conector
   que falle entre `actualizaDatosTicket` y la confirmación puede **consultar**
   `ticket_en_datos_ticket/{id}` antes de reintentar — el patrón ISSUE_UNKNOWN
   de la arquitectura, disponible por diseño del portal. Se observó incluso un
   reintento natural (ERR_ABORTED + POST repetido) que completó sin duplicar.
3. **303/200 ≠ éxito documental**: las respuestas son HTML; la confirmación del
   CFDI (UUID) está en la pantalla final y/o el correo — no en el status.
4. `getUsosCfdi` depende del régimen (605 → S01): el uso CFDI debe venir del
   régimen registrado en la Constancia, igual que en Office Depot.

## Conector v0.9 (M2, implementado 02-ene-2027)

`src/conectores/adaptadores/soltec.ts` — modalidad **navegador** (no HTTP):
las respuestas son HTML y la sesión vive en cookies; el navegador las maneja
sin reimplementarlas. Contrato completo: verificar/emitir/consultar/recuperar
XML y PDF. Cada paso del contrato abre su propio flujo desde la validación —
`consultarEmision` nunca re-emite. Opt-in con `SOLTEC_HABILITADO=1`.

Los selectores provienen de los cuerpos POST observados (en un formulario de
página completa, los nombres de input viajan 1:1 en el POST):
`ClaveSimi`, `codigoBarras`, `rfc`, `razonSocial`, `cp`, `correo`,
`idRegimenFiscal`, `claveCfdi`, `formaPago`. Selección de catálogos con
espera (el portal puebla régimen/usos por RFC) y respaldo por texto de
opción. **La primera corrida real es de captura**: bitácora JSONL + capturas
por paso en `data/evidencia/soltec-conector/`.

Suite E2E contra el portal simulado con la forma de Soltec
(`test/portal-mock/soltec.ts` + `test/aceptacion/soltec-conector.spec.ts`,
`npm run test:soltec`): emisión completa → `COMPLETED` con XML/PDF validados,
idempotencia de negocio (dos solicitudes → una emisión) y ticket inválido →
`FAILED_FINAL`. El simulado reproduce también la reanudabilidad
(revalidar un ticket facturado lleva directo a la pantalla final) y la
idempotencia de `actualizaDatosTicket` (confirmación repetida no duplica).

## Pendiente

- **Corrida controlada con ticket real** (ticket nuevo de Similares): validar
  los selectores contra el portal real — es la corrida de captura de la v0.9.
- **Endpoints de descarga de XML/PDF** y el **UUID** del CFDI emitido:
  revisar el correo (Soltec suele enviar el CFDI); si la descarga está en la
  pantalla final, la corrida controlada lo capturará (el conector registra
  enlaces `xml`/`pdf` y UUID del contenido).
- ¿El CFDI llega por correo? (activaría la modalidad `emailInbound`)
- ¿CAPTCHA por riesgo/escala o bloqueos tipo FES002 (como Office Depot)?
- Sesión: ¿cookies necesarias entre pasos? (el conector v0.9 usa un flujo
  completo por paso, así que no depende de sesiones de larga vida)
- **Comex**: portal de facturación no localizado — registrar como demanda de
  conector (patrón `connectorRequests` del donante KlientIA). Su ticket del
  14-nov-2026 ya no es facturable (venció el 31-dic-2026).

## Sanitización (corregido tras esta corrida)

El cuerpo de `guardaDatosTicket` llevaba `razonSocial` en claro y el correo
URL-codificado escapaba al regex: los valores de claves sensibles ahora se
enmascaran por nombre de campo en ambas herramientas de diagnóstico. El ruido
`ERROR_MONITOR_UI` ("Execution context was destroyed", artefacto de
navegación) se filtra y ya no se reporta.
