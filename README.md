# plataforma-cfdi — Milestone 1

Núcleo transaccional de una plataforma de facturación CFDI para múltiples comercios y portales. Este repositorio implementa el **M1** del plan de construcción: todo lo que determina si el sistema puede operar a escala sin perder trabajos ni duplicar facturas.

**Estado: M1 completo — suite de aceptación 15/15 en verde** (los 15 casos obligatorios de §11.1 del documento de arquitectura).

## Hoja de ruta y estado actual

| Milestone | Contenido | Estado |
|---|---|---|
| **M1** | Núcleo transaccional + portal mock + suite de 15 casos | ✅ Cerrado: 15/15, `kill -9` sin duplicar emisión, reanudación idempotente |
| **M2** | Producto usable centrado en el receptor + primer conector real facturando un ticket controlado | 🔄 Flujo de producto completo (CLIs) + **API HTTP** para el frontend/Twilio + **emisión propia vía PAC** (Finkok, sellado CSD verificado en local) + **Session Vault cifrado** + **catálogo de 105 comercios** (detección por texto OCR) + **métricas de cobertura** + **despliegue Docker**. Conector Soltec v0.9 sin validar real. Suites mock: 23 aprobadas |
| **M3** | Conector Playwright con sesión persistente + Session Vault | Pendiente. Office Depot (ITU+CAPTCHA → formulario) apunta a modalidad asistida con `AWAITING_HUMAN` |
| **M4** | Document Store + validador + entrega real de canal | Parcial: store/validador/entrega reintentable existen desde M1; falta el canal real (mailer/WhatsApp) |
| **M5** | Portal Intelligence (Crawlee + DeepSeek generando borradores) | Parcialmente adelantado: evidencia por corrida (`data/evidencia/…`) + fichas de hallazgos (`docs/hallazgos/…`) ya operan; falta Crawlee y generación asistida |

La herramienta de evidencia (diagnóstico + observador) se adelantó desde M5 porque el alta de un comercio exige evidencia antes del conector (§10.1 del documento de arquitectura).

```
npm install
npm test     # 15/15 casos de aceptación (~10 s)
npm run demo # ciclo completo visible en consola
```

---

## Qué demuestra el M1 (criterio de salida)

Una solicitud recorre `RECEIVED → … → COMPLETED` con evidencia completa, y el sistema demuestra los tres comportamientos que ninguna demo con portal real puede probar:

1. **Supervivencia a `kill -9`** (caso 9): el worker muere a mitad de una emisión; el trabajo es reclamado por heartbeat vencido y se reanuda **consultando** el estado en el portal — nunca re-emitiendo a ciegas. El portal emitió exactamente una vez.
2. **Resultado incierto tras timeout** (caso 6): el timeout del cliente después de enviar la solicitud produce `ISSUE_UNKNOWN` → consulta al proveedor → confirmación del mismo UUID, sin segunda emisión.
3. **Recuperación documental independiente** (casos 7/8): XML caído no invalida el PDF ni provoca re-emisión; se reintenta solo lo pendiente (`PARTIALLY_RECOVERED`).

## Estructura

```
src/
├── nucleo/
│   ├── estados.ts        # Máquina de estados transaccional (§7): 18 estados, transiciones validadas
│   ├── modelo.ts         # Solicitud, Ticket, Receptor, Trabajo, Documento, ConectorDescriptor (§5.2)
│   ├── solicitudes.ts    # Repositorio + persistencia de la máquina de estados + historial de eventos
│   ├── idempotencia.ts   # Nivel 2: una emisión por (comercio, ticket, receptor) — §7.2
│   ├── errores.ts        # Transitorio / IntervenciónHumana / FatalTerminal → el worker decide con la clase
│   └── orquestador.ts    # Admisión (Fases A–C) y ejecución reentrante (Fases D–F, §6)
├── cola/
│   ├── db.ts             # SQLite WAL: solicitudes, trabajos, emisiones, documentos, entregas, eventos
│   ├── colaDurable.ts    # Trabajos en BD + claim/heartbeat + recuperación de huérfanos (§9.1)
│   ├── scheduler.ts      # Cuotas global/conector/cuenta-sesión; exclusividad de sesión (§8.3)
│   └── worker.ts         # Drenaje de cola: reintento / suspensión / falla por clase de error
├── conectores/
│   ├── contrato.ts       # Contrato de ejecución (§5.3): verificar/emitir/consultar/recuperar + errores tipados
│   ├── registro.ts       # Connector Registry declarativo (§5.2)
│   └── adaptadores/
│       ├── mock.ts       # Conector de laboratorio contra el portal simulado
│       └── petro7.ts     # Petro 7 real (M2): credencial por env, sin CAPTCHA, consulta conservadora
├── documentos/
│   ├── documentStore.ts  # XML/PDF con sha256, MIME, tamaño, UUID y fecha
│   └── validadorCfdi.ts  # Estructura, UUID, RFC receptor, total vs solicitud (Fase F1/F2)
├── entrega/entrega.ts    # Reintentos de entrega que NUNCA re-facturan (§7.2 nivel 3)
├── canales/consola.ts    # Canal agnóstico (WhatsApp/Meta llega en M4 sin tocar el núcleo)
└── cli/                  # enviar · worker · estado · demo
test/
├── portal-mock/servidor.ts   # Portal simulado con 7 modos de fallo inyectable
└── aceptacion/casos.spec.ts  # Los 15 casos de §11.1
```

## Los 15 casos de aceptación (§11.1)

| # | Caso | Verifica |
|---|------|----------|
| 1 | Ticket válido | Ciclo completo + línea de tiempo exacta + hashes + validador detecta XML alterado |
| 2 | Ticket ya facturado | Idempotencia de negocio: mismo UUID, 1 sola emisión en el portal |
| 3 | Ticket inválido | `FAILED_FINAL` con motivo, sin emisión |
| 4 | Sesión caducada | `AWAITING_HUMAN` + reanudación sin reiniciar la solicitud |
| 5 | Portal no disponible | Trabajo queda `PENDIENTE` (reintento), no `FAILED_FINAL` |
| 6 | Timeout tras emisión | `ISSUE_UNKNOWN` → consulta → confirmación del mismo UUID |
| 7 | XML caído | `PARTIALLY_RECOVERED`; reintento solo del XML |
| 8 | PDF caído | Simétrico al 7 |
| 9 | `kill -9` al worker | Reclamación por heartbeat; 1 sola emisión real |
| 10 | Reinicio con pendientes | Trabajos pendientes sobreviven y se procesan |
| 11 | Evento duplicado | Idempotencia de recepción: misma solicitud, un solo trabajo |
| 12 | Concurrencia por sesión | Misma cuenta serializada (máx. 1), cuentas distintas en paralelo (máx. 2) |
| 13 | Respuesta no reconocida | Resultado incierto → `AWAITING_HUMAN`, sin asumir emisión |
| 14 | Entrega fallida | Se reintenta la entrega; no se re-factura ni se re-recupera |
| 15 | Versionado de conector | La versión queda registrada por ejecución; regresión en verde |

## Decisiones técnicas (y de dónde vienen)

| Decisión | Origen |
|---|---|
| TypeScript + Node ≥ 22.15 | Coherente con Crawlee JS/TS (requisito de versión) y con ambos repos donantes |
| SQLite + WAL para todo (estado, cola, idempotencia, documentos) | Patrón verificado de `db.js` (facturasmxv1); para 10,000 solicitudes acumuladas basta un worker |
| Cola = tabla con claim + heartbeat | Recuperación de huérfanos sin broker externo (Redis/RabbitMQ cuando las métricas lo pidan) |
| Errores tipados por clase | Estructura de `7eleven.js` (facturasmxv1), el conector más robusto del análisis |
| Exclusividad de sesión por cuenta | Colas seriales de `facturaRouter.js` (facturasmxv1), ahora como política del scheduler |
| Contrato verificar/emitir/consultar/recuperar | `connectors/types.ts` (KlientIA) + pasos separados de `petro7.js` (facturasmxv1) |
| Validador UUID/RFC/total | `extraerUuidDeXml` (emailInbound.js, facturasmxv1) ampliado a correspondencia completa |

## Seguridad

- **Ninguna credencial en el código.** Todo por `.env` (ver `.env.example`). El conector Petro 7 queda deshabilitado hasta proveer credencial **autorizada** por `PETRO7_BASIC_AUTH`.
- Las credenciales embebidas en los repos donantes (`petro7.js`, `7eleven.js`, `finkokService.ts`) están **comprometidas por ser públicas**: no se copiaron y, si las cuentas siguen activas, deben rotarse.
- La resolución de CAPTCHA del donante **no se portó**: un desafío humano deriva a intervención autorizada (`AWAITING_HUMAN`), nunca se evita.
- PII del donante (`profiles.ts`) no se copió; el perfil del demo usa RFC genérico.

## Qué NO incluye el M1 (por diseño)

- Conectores reales operativos (Petro 7 está escrito pero deshabilitado: **M2**).
- Conector Playwright con sesión persistente + Session Vault con cifrado (**M3**).
- Adaptador WhatsApp (Baileys/Meta Cloud API) — el canal es un contrato; hoy existe el canal consola (**M4**).
- Portal Intelligence con Crawlee + LLM (DeepSeek) generando borradores de conector (**M5**).
- Backoff exponencial real en reintentos (hoy: un intento por drenaje; la política de espera se define con métricas).
- Resolución multi-sucursal del registro de comercios (hoy: comercio → conector).

## Flujo manual (demo de dos terminales)

```bash
# Terminal 1: portal simulado
npm run mock -- --port 4010

# Terminal 2: enviar una solicitud y procesarla
npm run enviar -- --folio T-777 --total 199.5 --mock http://127.0.0.1:4010
npm run worker -- --mock http://127.0.0.1:4010

# Ver la evidencia completa
npm run estado -- --id <id-impreso-por-enviar>
```

## Diagnóstico interactivo real de Office Depot

Herramienta de laboratorio (Portal Intelligence): carga `data/office-depot-test.json`,
abre el portal real desde la URL del QR, llena los campos visibles del formulario
fiscal y registra etapas, errores de interfaz/JS/consola, llamadas de red y códigos
HTTP. **No automatiza el CAPTCHA ni el envío final**: el último clic queda bajo el
control de quien ejecuta la prueba, que puede emitir un CFDI real.

Cada corrida deja evidencia durable en `data/evidencia/office-depot/<marca-de-tiempo>/`
(§10.3): `diagnostico.jsonl` (registro cronológico saneado), capturas por etapa
(`01-portal`, `02-formulario`, `03-datos-capturados`, `04-final`) y `resumen.json`
(conteo de errores y llamadas API). `data/` está excluida de Git: contiene datos
personales y del ticket. Los logs ocultan RFC, correo, folio, tokens y parámetros
de URL.

```powershell
# Windows (PowerShell), desde la raíz del proyecto
npm run test:office-depot
```

- El JSON de datos es editable (ticket/receptor); valida que subtotal + IVA = total.
- Solo acepta HTTPS en `facturacion.officedepot.com.mx` (lista blanca).
- Navegador: usa Edge instalado si existe; si no, Chromium (`npx playwright install chromium`).
- `npm test` sigue siendo la suite simulada de 15/15; este comando es el flujo real
  con el humano al control. Una corrida exitosa **no** equivale a un conector: define
  la evidencia para decidir la modalidad (HTTP / navegador / correo) del conector real.
- Hallazgos confirmados del portal (endpoint `validateItu`, bloqueo FES002 de ITU por
  ~30 min, flujo ITU+CAPTCHA→formulario): ver `docs/hallazgos/office-depot.md`.
- El registro filtra telemetría de terceros (GA/DoubleClick/Clarity/stape) y captura
  el cuerpo saneado de los POST del portal.

## Observador genérico de portales (laboratorio)

Primera corrida contra un portal **desconocido** (p. ej. Soltec/Farmacias Similares): el humano opera el
portal real con su ticket —folio/ITU, CAPTCHA, formulario y, si decide emitir, el
clic final— mientras la herramienta registra toda la evidencia: llamadas API del
propio portal (con cuerpo POST saneado), consola, errores de interfaz, capturas
periódicas y resumen. **Sin llenado de campos**: con la evidencia se decide la
modalidad del conector antes de escribir el adaptador.

```powershell
# 1) Crea data/portal-test.json con la URL del QR del ticket
#    (ejemplo: test/diagnostico/portal-test.ejemplo.json)
#    { "portalUrl": "https://…", "nota": "Farmacias Similares, ticket 14-nov-2026" }
npm run test:observador
# 2) Opera el portal; al terminar, Enter. Evidencia en
#    data/evidencia/observador/<host>/<marca>/
```

La evidencia es difible entre corridas: si el portal cambia, una nueva observación
se compara con la anterior (Portal Intelligence, §10.2).


## Flujo de producto — el receptor al centro

El dominio del producto es el RECEPTOR: su perfil fiscal y sus facturas de
muchos comercios. La máquina de estados y la cola son el motor, no el
producto; los conectores son candidatos intercambiables (HTTP, navegador,
correo) detrás del mismo flujo. Recorrido usable de punta a punta:

```powershell
# 1) Registrar al receptor (UNA vez; datos de su Constancia de Situación Fiscal)
npm run receptor -- --rfc <RFC> --razon "<NOMBRE O RAZÓN SOCIAL>" --cp <CP> --regimen <RÉGIMEN> --uso <USO_CFDI> --email <CORREO>
npm run receptor -- --lista

# 2) Ingresar el ticket recibido (el operador solo captura el ticket)
npm run facturar -- --rfc <RFC> --comercio <comercio> --folio <FOLIO> --estacion <ESTACIÓN> --total <IMPORTE> --procesar
#    (sin --procesar: dejar `npm run worker` corriendo en otra terminal)

# 3) Ver estados y pendientes del receptor (su bandeja)
npm run bandeja -- --rfc <RFC>

# 4) Entregar/consultar XML y PDF organizados por receptor
npm run documentos -- --rfc <RFC> --salida facturacion/

# 5) Avisos al ADMINISTRADOR: qué exige decisión humana
npm run admin              # intervenciones humanas, fallos terminales, reintentos agotados
npm run admin -- --atender <id>
```

Notas del recorrido:
- El aviso al RECEPTOR es la entrega misma (canal consola hoy; WhatsApp/correo en M4).
- El aviso al ADMINISTRADOR es durable y explícito: atender un aviso no re-emite;
  la reanudación segura (consultar antes de emitir) la define la máquina de estados.
- El perfil actualiza sin mutar lo ya emitido: cada solicitud guarda copia de los
  datos con los que se facturó (inmutabilidad transaccional).
- Los documentos se validan de verdad al recuperarse: estructura CFDI 4.0
  (Emisor, Receptor, Conceptos, Timbre), UUID, RFC del receptor, total contra el
  ticket y —si el descriptor del conector lo declara— RFC del emisor esperado.

## Estado honesto de validación (mock ≠ real)

| Pieza | Qué corre | Estado |
|---|---|---|
| M1 · 15 casos (§11.1) | Portal simulado local | 15/15 aprobadas (simuladas) |
| Soltec · maquinaria común | Portal simulado con la forma de Soltec (`npm run test:soltec-mock`) | 3/3 aprobadas (simuladas) |
| Flujo de receptor | Portal simulado local (`npm run test:flujo-mock`) | 2/2 aprobadas (simuladas) |
| Conector Soltec v0.9 | **facturasoltec.com real** | ⚠️ implementado, SIN validar de extremo a extremo |
| UUID/descargas reales | — | ⚠️ pendientes de confirmar (correo del receptor o corrida) |

Ninguna de las suites anteriores toca portales reales: todas usan servidores
locales con la cabecera `x-portal-simulado: 1`. La corrida REAL es un proceso
aparte, opt-in, que no forma parte de `npm test`:

```powershell
$env:SOLTEC_HABILITADO = "1"
npm run real:soltec -- --rfc <RFC_REGISTRADO> --folio <CODIGO_DE_BARRAS> --estacion 71126 --total <IMPORTE>
#    pide confirmación interactiva (o --si) y deja evidencia identificable en
#    data/evidencia/soltec-conector/<marca>/ + id de solicitud para npm run estado
```

La primera corrida real es de **captura**: los selectores del conector provienen
de los cuerpos POST observados y la bitácora delimita cualquier diferencia.
Con `SOLTEC_BROWSER_PATH` se apunta a un ejecutable concreto del navegador.

## Conector Soltec — candidato de M2 (no el alcance del producto)

`src/conectores/adaptadores/soltec.ts` (modalidad navegador, v0.9): contrato
completo contra el flujo observado (docs/hallazgos/soltec-similares.md).
Reglas: opt-in con `SOLTEC_HABILITADO=1`; sin resolución de CAPTCHA (un
desafío deriva a `AWAITING_HUMAN`); evidencia por corrida y por paso en
`data/evidencia/soltec-conector/` (fuera de Git: contiene datos personales).
Cada paso del contrato abre su propio flujo, así `consultarEmision` nunca
re-emite (reanudabilidad nativa por `idDatosTicket`).

La suite `test:soltec-mock` verifica esa maquinaria contra el simulado
(`test/portal-mock/soltec.ts`): emisión completa → `COMPLETED` con XML/PDF
validados; doble solicitud → una emisión; ticket inválido → `FAILED_FINAL`.
Requiere navegador local (canal msedge o `npx playwright install chromium`);
en CI sin navegador: `SOLTEC_SKIP=1`.

## Backend comercial — módulos construidos (M2+)

### API HTTP (`npm run api`)
El backend que consume el frontend/Twilio (semana 1). Autenticación por
`X-API-Key` (obligatoria: sin `API_CLAVE` el servidor rechaza arrancar).

| Endpoint | Uso |
|---|---|
| `GET /healthz` | latido (sin auth) |
| `POST /api/receptores` | alta/actualización del perfil del receptor |
| `GET /api/receptores` | perfiles registrados |
| `POST /api/tickets?esperar=1` | ingreso de ticket; detecta el comercio por `textoOCR` contra el catálogo; SIN conector queda como demanda `AWAITING_HUMAN` (`SIN_CONECTOR`); `esperar=1` resuelve en línea |
| `GET /api/solicitudes?rfc=` | bandeja del receptor |
| `GET /api/solicitudes/:id` | detalle + línea de tiempo |
| `GET /api/solicitudes/:id/documentos/XML\|PDF` | descarga de documentos |
| `GET /api/admin/avisos` · `POST /api/admin/avisos/:id/atender` | avisos del administrador |
| `GET /api/metricas` | cobertura real del producto |
| `GET /api/catalogo?texto=` | búsqueda de comercio por texto (enlaza con el OCR) |

### Conectores por demanda real (respuesta del operador)
- **Gasolineras — oxxoGas** (`src/conectores/adaptadores/oxxogas.ts`):
  página pública `/imprimir` (RFC+folio+total, sin credenciales), emisor
  esperado SGM950714DC2 del catálogo. Suite mock contra el simulado
  (`test:oxxogas-mock`); corrida real = captura con ticket de gasolina.
  Opt-in: `OXXOGAS_HABILITADO=1`. Petro 7 ya está adaptado (pende de
  credencial autorizada); G500/Mobil/Valero/BP/TotalEnergies/Repsol son
  candidatos del catálogo (9 gasolineras listadas).
- **Gobierno — SAT Quintana Roo** (`docs/hallazgos/satq-qroo.md`): su WAF
  bloquea IPs de datacenter; se mapea desde la red local del operador con
  el observador (`data/portal-test.json`). Misma receta para otros
  portales estatales que pidan los usuarios.
- **Desglose por línea del ticket** (`conceptos` en `TicketRef` y en
  `POST /api/tickets`): la emisión propia timbra el desglose real del OCR;
  si no cuadra con el total → intervención humana, nunca timbrar dudoso.

### Emisión propia vía PAC (`src/pac/`)
**PAC reconfigurable por entorno** (decisión comercial diferible):
`PAC_PROVEEDOR=FINKOK` (SOAP + sellado CSD local, verificado) o
`KONTAIA` (REST, `KONTAIA_API_URL`).
Modalidad API del documento de arquitectura, probada por el donante con
Finkok/Kontaia. **Sellado CSD verificado en local** (certificado demo SAT
`EKU9003173C9` en `certs-demo/`, distribución pública): cadena original
Anexo 20, sello RSA-SHA256, XML 4.0. El timbrado real exige cuenta Finkok
por entorno (`PAC_HABILITADO=1` + `FINKOK_*` + `EMISOR_*`). El conector
`pac-propio` (comercio `emision-propia`) corre por toda la máquina de
estados: idempotencia, documentos, validación (incluye emisor esperado),
entrega y métricas. Limitación honesta: concepto único derivado del total;
el desglose por línea llega con la ingesta del OCR.

### Session Vault (`src/vault/`)
Sesiones de portales cifradas AES-256-GCM, aisladas por (cuenta, conector),
con expiración, invalidación por cuenta y rotación de clave. Corrige las
carencias de `save-session.js` del donante (plano, global, sin expiración).

### Catálogo de comercios (`src/conectores/catalogo.ts`)
105 comercios importados VERBATIM del catálogo del donante KlientIA (RFC
emisor + URL de portal + patrones + campos requeridos). Ninguno se habilita
por estar listado: son candidatos. `detectarComercio(textoOCR)` alimenta la
ruta `/api/tickets` sin `comercio`, y el catálogo aparece en `/api/metricas`
(cobertura = conectores validados, no tamaño de catálogo).

### Métricas de cobertura (`npm run metricas` · `GET /api/metricas`)
La medida real de avance: % de solicitudes que fluyen solas de extremo a
extremo (sin pasar por AWAITING_HUMAN, consultando el historial), %
asistidas, fallidas, latencia mediana/p95, pendientes humanos y porcentaje
por comercio — cobertura del producto, no cantidad de pruebas.

### Despliegue
`Dockerfile` + `docker-compose.yml` (api + worker con volumen `datos/`) y
`scripts-deploy/respaldo.sh` (respaldo consistente SQLite con retención
7 diarios + 4 semanales). `data/` jamás va en la imagen ni en Git.
