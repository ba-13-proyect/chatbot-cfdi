# plataforma-cfdi — Milestone 1

Núcleo transaccional de una plataforma de facturación CFDI para múltiples comercios y portales. Este repositorio implementa el **M1** del plan de construcción: todo lo que determina si el sistema puede operar a escala sin perder trabajos ni duplicar facturas.

**Estado: M1 completo — suite de aceptación 15/15 en verde** (los 15 casos obligatorios de §11.1 del documento de arquitectura).

## Hoja de ruta y estado actual

| Milestone | Contenido | Estado |
|---|---|---|
| **M1** | Núcleo transaccional + portal mock + suite de 15 casos | ✅ Cerrado: 15/15, `kill -9` sin duplicar emisión, reanudación idempotente |
| **M2** | Primer conector real facturando un ticket controlado (regresión M1 en verde) | 🔄 **Conector Soltec v0.9 implementado** (`src/conectores/adaptadores/soltec.ts`, modalidad navegador, opt-in con `SOLTEC_HABILITADO=1`) + suite E2E contra portal simulado con la forma de Soltec (`npm run test:soltec`, ver `docs/hallazgos/soltec-similares.md`). Pendiente: corrida controlada con ticket real (corrida de captura) |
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


## Conector Soltec (M2) — primer conector real

`src/conectores/adaptadores/soltec.ts` implementa el contrato completo
(verificar/emitir/consultar/recuperar XML y PDF) contra el flujo observado de
facturasoltec.com (docs/hallazgos/soltec-similares.md): formularios de página
completa POST→303, sin API JSON. Modalidad **navegador** (las respuestas son
HTML y la sesión vive en cookies); cada paso del contrato abre su propio
flujo, así que una reanudación tras ISSUE_UNKNOWN consulta
(`ticket_en_datos_ticket/{id}`) en lugar de re-emitir.

Reglas de seguridad:
- **Opt-in explícito**: el conector solo se registra con `SOLTEC_HABILITADO=1`
  (o `soltecUrl` explícita en pruebas). Nunca por accidente contra el portal real.
- **Sin resolución de CAPTCHA**: un desafío detectado deriva a
  `ErrorIntervencionHumana` → la solicitud queda `AWAITING_HUMAN`.
- **Evidencia por corrida y por paso** en `data/evidencia/soltec-conector/`
  (bitácora JSONL + capturas; fuera de Git porque contiene datos personales).

### Pruebas sin tocar el portal real

`npm run test:soltec` corre la suite E2E contra el **portal simulado con la
forma de Soltec** (`test/portal-mock/soltec.ts`): emisión completa por
navegador → `COMPLETED` con XML/PDF validados, idempotencia de negocio (dos
solicitudes del mismo ticket → una emisión) y ticket inexistente →
`FAILED_FINAL`. Requiere navegador local (`npx playwright install chromium`
o el canal msedge); en CI sin navegador: `SOLTEC_SKIP=1`.

### Corrida controlada con ticket real (pendiente de M2)

Con un ticket nuevo de Farmacias Similares (folio = código de barras,
estación = ClaveSimi de la tienda impresa en el ticket):

```powershell
$env:SOLTEC_HABILITADO = "1"
npm run enviar -- --comercio farmacias-similares --folio <CODIGO_DE_BARRAS> --estacion 71126 --total <TOTAL> --rfc <RFC> --razon "<RAZON O NOMBRE>" --cp <CP> --regimen <REGIMEN> --uso <USO> --email <CORREO>
npm run worker
npm run estado -- --id <ID>
```

La primera corrida real es **corrida de captura**: los selectores provienen de
los cuerpos POST observados y la bitácora delimita cualquier diferencia para
ajustar sin adivinar. Con `SOLTEC_BROWSER_PATH` se puede apuntar a un
ejecutable concreto del navegador.
