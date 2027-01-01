# Archivos reutilizables por componente — plataformas de facturación CFDI

**Objeto:** identificar, archivo por archivo, de qué código se puede disponer en los dos repositorios de facturación (`sernagamez-ui/facturasmxv1` y `mochoadelrio/whatsapp-facturador-cfdi`), para qué componente de la arquitectura propuesta sirve cada uno, qué ya existe, qué debe adaptarse y qué falta por completo.

**Fecha de inspección:** 31/12/2026. Todos los archivos listados fueron abiertos y leídos en esta revisión (los marcados como "vistazo de estructura" se inspeccionaron por funciones exportadas y encabezados, no línea por línea).

**Convención de clasificación:**

| Marca | Significado |
|---|---|
| ✅ Reutilizar | Código apto para copiarse casi tal cual, con ajustes menores de rutas/importaciones. |
| 🔧 Adaptar | Contiene la solución correcta pero requiere rediseño (durabilidad, desacoplamiento, contratos). |
| 📐 Patrón | No se copia código; se toma el diseño demostrado como referencia para implementar el componente propio. |
| ⛔ No usar | Riesgo de seguridad, alcance incorrecto o sustituido por otra pieza. |

---

## 0. Hallazgos que modifican el documento de arquitectura original

La revisión archivo por archivo corrige o amplía cinco conclusiones del documento previo:

1. **`facturasmxv1` sí tiene persistencia durable.** El documento original afirmaba que no existía persistencia transaccional. Existe `src/db.js`: SQLite con WAL (`better-sqlite3`), tablas `users`, `states`, `facturas`, `estaciones`, migración automática JSON→SQLite y manejo de zona horaria de Ciudad de México. Lo que **no** existe es persistencia de la **cola de trabajos** (sigue siendo memoria pura). El componente "Cola durable" sigue faltando, pero la base de datos y el patrón de acceso ya están resueltos.
2. **El mejor conector de ambos repositorios es `src/portales/7eleven.js`**, no `petro7.js`. Implementa idempotencia con almacén inyectable, retry con backoff exponencial, circuit breaker, errores tipados, `AbortController`, timeouts por etapa, logger estructurado y métricas. Es el punto de partida natural para el **contrato de ejecución del conector** de la arquitectura (§5.3 del documento). El documento original no lo mencionaba.
3. **La exclusividad de sesión ya está implementada** en `src/facturaRouter.js` como colas seriales por portal (`encolar` para OXXO Gas, `encolarSoriana` para Soriana): un trabajo por sesión a la vez. Es exactamente el concepto `C_sesión` del modelo de concurrencia (§8.3).
4. **`whatsapp-facturador-cfdi` (KlientIA) tiene dos clientes PAC reales completos**: `finkokService.ts` (construcción de XML CFDI 4.0, sellado con CSD mediante `crypto`, timbrado SOAP, PDF con QR) y `kontaiaClient.ts` (API REST: emitir-timbrar, descargar XML/PDF por UUID). Esto abre una modalidad que el documento original no contemplaba en detalle: **emisión propia vía PAC**, distinta de la recuperación en portales de comercios.
5. **Hay cuatro conjuntos de secretos y datos personales embebidos en el código** (detalle en §4). Ningún archivo con credenciales debe copiarse tal cual, y las credenciales visibles deben considerarse comprometidas y rotarse si las cuentas siguen activas.

Además: `agents/portalSearch.js` (facturasmxv1) ya hace descubrimiento de portales por búsqueda web (SerpAPI), y `connectorDiscovery.ts` (KlientIA) contiene un **catálogo de decenas de comercios mexicanos con RFC emisor, URL de portal, patrones de detección y campos requeridos** — la semilla de datos más valiosa para el Connector Registry.

---

## 1. Inventario archivo por archivo — `sernagamez-ui/facturasmxv1` ("Cotas", Node.js/JS, canal Telegram)

### 1.1 Núcleo y coordinación

| Archivo | Contenido verificado | Clasificación | Uso en la arquitectura |
|---|---|---|---|
| `src/db.js` | SQLite WAL: usuarios, estados de conversación, facturas emitidas (con UUID y metadatos), estaciones; migración JSON→SQLite; mes fiscal en zona MX; búsqueda de factura por UUID (admite prefijo de 8 hex). | ✅ Reutilizar | Base del **modelo de persistencia** (§4.1 "Solicitud de facturación" + Document Store parcial). Adaptar el esquema hacia la entidad de solicitud transaccional. |
| `src/dataDir.js` | Resolución del directorio de datos (env `DATA_DIR`, volumen de Railway, fallback local). | ✅ Reutilizar | Utilería de despliegue; directo. |
| `src/facturaQueue.js` | Dos pools en memoria (Playwright máx. 2, HTTP máx. 5), clasificación de portal por lista fija. | 📐 Patrón | Solo como referencia del concepto de pools por modalidad. **No** como cola de producción (análisis del documento original vigente). |
| `src/facturaRouter.js` | Router por comercio (33 KB): valida campos, delega al adaptador, **colas seriales de sesión por portal** (`encolar`, `encolarSoriana`), generación de variantes de folio 7-Eleven, armado de mensajes de éxito/error. | 🔧 Adaptar | La cadena de `if` por comercio **no** se copia; se toma: (a) exclusividad de sesión por portal, (b) resolución multi-marca (`ALSEA_BRANDS`, `ORIGON_CDC_BRANDS`), (c) la corrección de OCR por variantes de folio. Base para **Orquestador** + resolución. |
| `server.js` | Servidor principal: Telegraf (Telegram, **no** WhatsApp — confirma la discrepancia del README), Express, health check, cron, integración de cola + email entrante + fileServer. | 📐 Patrón | Referencia de coordinación canal→ejecución. No adoptar como servidor central. |
| `src/ticketHandler.js` | Orquestación por mensaje: descarga imagen del canal → lectura del ticket → `procesarFactura` → entrega (Telegram + correo vía mailer) → guardado en DB. | 🔧 Adaptar | Esquema del flujo Fases A→F (§6). Sustituir la ejecución directa por la cola durable. |

### 1.2 Conectores (`src/portales/`)

| Archivo | Contenido verificado | Clasificación | Uso en la arquitectura |
|---|---|---|---|
| `7eleven.js` | Conector HTTP endurecido: **idempotencia con almacén inyectable** (TTL 24 h), retry con backoff, circuit breaker para el lector Vision, errores tipados, `AbortController`, timeouts por etapa, logger estructurado, métricas, config por env vars. | ✅ Reutilizar (con cambios) | **Plantilla del contrato de conector (§5.3)**. Reemplazar la resolución de CAPTCHA con Anthropic Vision (ver §4, alerta 7) por derivación a intervención humana. Contiene un Basic Auth por defecto embebido (alerta 2). |
| `petro7.js` | Conector HTTP puro en tres pasos separados: verificar ticket (status 0/2/3/4), generar CFDI, **descargar PDF y XML de forma independiente**; mapeo de errores 403/407 de proxy; corrección automática de estación leída mal por OCR (5↔6). | 🔧 Adaptar | Patrón de conector HTTP con **recuperación documental independiente de la emisión** (Fase E). La credencial Basic Auth del portal está embebida (alerta 1): extraer a gestor de secretos. |
| `oxxogas.js` | Playwright + `storageState`: verifica sesión vía `POST /checkuser` desde el contexto, registra/obtiene RFC, agrega ticket, genera CFDI y descarga XML/PDF mediante `fetch` autenticado en `page.evaluate`; proxy opcional. | 🔧 Adaptar | Patrón **sesión persistente + HTTP autenticado desde el navegador** (§3.6-B del documento). Un navegador nuevo por ejecución: en la plataforma debe entrar al pool con exclusividad por cuenta. |
| `heb.js` | Playwright con **interceptación de respuestas de red** (`waitForHebTimbradoResponse`): espera la respuesta JSON de timbrado en lugar de confiar en la UI; capturas de depuración. | 📐 Patrón | Técnica superior para portales de navegador: anclar la confirmación de emisión a la respuesta HTTP del proveedor, no al DOM. Útil para `ISSUE_CONFIRMED` con evidencia. |
| `alsea.js` | Adaptador multi-marca (un operador, varias marcas). | 📐 Patrón | Patrón **proveedor vs. marca**: una marca ≠ un proveedor; soporta el registro de comercios con `branch_scope`. |
| `origonCdc.js` | Otro agrupador multi-marca (ORIGON CDC). | 📐 Patrón | Ídem. |
| `oxxoTienda.js`, `mcdonalds.js`, `homedepot.js`, `officedepot.js`, `soriana.js`, `walmart.js` | Conectores específicos (vistazo de estructura; mismos patrones HTTP/Playwright/sesión). | 🔧 Adaptar | Catálogo inicial de adaptadores reales. `soriana.js` y `walmart.js` usan sesión guardada (`save-session.js`); revisar uno a uno al incorporar. |
| `generic.js` | Portal genérico parametrizado (brand, url, rfc, ticket, total, date). | ⛔ No usar | Prototipo de "conector universal"; la arquitectura exige conector explícito por portal. |

### 1.3 Lectura de tickets y fiscal

| Archivo | Contenido verificado | Clasificación | Uso en la arquitectura |
|---|---|---|---|
| `src/ticketReader.js` | 57 KB. Extracción con Claude Vision + **prompts especializados por comercio** (petro7, oxxogas, alsea, HEB, 7-Eleven, McDonald's, Office Depot, Home Depot, Soriana, Walmart, general), lectura de **códigos QR y barras** (`jsqr`, `zxing-wasm`, `jimp`), parsers de QR por comercio (`parsearQROxxoGas`, `parsearQRPetro7`), detección de comercio. | ✅ Reutilizar (selectivo) | El servicio de entrada OCR ya está contemplado en la arquitectura; de aquí se toman los **parsers de QR por comercio** (deterministas, alto valor) y los prompts como base. La extracción por IA es un servicio de entrada, no del plano transaccional. |
| `src/fiscalRules.js` | Motor fiscal: categorías de gasto, uso CFDI por régimen, deducibilidad (Art. 27/28 LISR, Art. 5 LIVA), regímenes PF/PM, mensajes fiscales. | ✅ Reutilizar | **Validador CFDI / enriquecimiento fiscal** (§4.1). Alto valor, bajo riesgo, puro y sin dependencias. |
| `src/deducibilidad.js` | Versión focalizada a gasolina de la deducibilidad. | ⛔ No usar | Subsumido por `fiscalRules.js`. |
| `src/usoCfdiFlow.js` | Selección de uso CFDI con botones inline + estado persistente en DB. | 🔧 Adaptar | Patrón de interacción con estado durable; útil para el canal cuando el uso CFDI es ambiguo. |
| `src/conversation.js` | Onboarding: validación RFC (regex PF/PM), regímenes, CP; máquina de estados de conversación sobre `db.setState`. | 📐 Patrón | Patrón de estados de conversación persistentes para la capa de canal. |
| `src/notaNegocioFlow.js` | Notas de negocio asociadas a CFDI ya emitido. | ⛔ No usar | No es responsabilidad del núcleo. |

### 1.4 Entrega, sesiones, red y operación

| Archivo | Contenido verificado | Clasificación | Uso en la arquitectura |
|---|---|---|---|
| `src/webhooks/emailInbound.js` | Webhook de correos entrantes (Cloudflare Email Routing → Worker): parse MIME (`mailparser`), extrae XML/PDF, **deduplicación por UUID**, detección de comercio por remitente/asunto, cálculo de deducibilidad, guardado. | ✅ Reutilizar | **Modalidad de conector "correo"** (Fase D3) con idempotencia nivel 3 (entrega). El XML de llegada por correo es un CFDI ya emitido: nunca reemitir. |
| `src/mailer.js` | Envío de facturas por correo (Resend) con adjuntos XML/PDF y plantilla. | ✅ Reutilizar | Workers de entrega (Fase F4) para la vía correo. |
| `src/fileServer.js` | URLs públicas temporales por token con expiración (10 min). | 🔧 Adaptar | Entrega de documentos por enlace. Sustituir el token aleatorio por token firmado (HMAC) y validar ruta. |
| `save-session.js` | Utilería interactiva: abre navegador **visible**, el técnico inicia sesión (y pasa cualquier CAPTCHA humano), luego guarda `storageState` por portal. Soporta proxy y canal Chrome del sistema. | ✅ Reutilizar | Es la implementación real de **intervención humana autorizada** (§9.4): el CAPTCHA lo resuelve una persona, no el bot. |
| `upload-session.js` | Captura sesión localmente y la sube al servidor de producción por API. | ✅ Reutilizar | Complemento operativo del anterior. |
| `src/adminRoutes.js` | Health check (estado de sesiones, antigüedad, cola) + API para subir/consultar sesión OXXO Gas/Soriana con `x-admin-key`. | ✅ Reutilizar | Base operativa del **Session Vault**: monitoreo de antigüedad de sesión y alerta de renovación (>72 h). Falta cifrado en reposo. |
| `src/proxyAgent.js` | Proxies HTTP rotating/sticky, `proxy-chain` para Playwright, configuración por portal (OXXO Gas, Soriana, OXXO Tienda), SOCKS. | ✅ Reutilizar | **Red por conector**: cada portal puede requerir salida IP distinta; encaja en `concurrency_limit`/restricciones del registro de conectores. |
| `src/playwrightHeadless.js` | Utilería headless/headful según entorno. | ✅ Reutilizar | Trivial. |
| `agents/portalSearch.js` | Descubre el portal de facturación de una marca vía SerpAPI. | 🔧 Adaptar | Fase de **descubrimiento** de Portal Intelligence (§10.1). Es búsqueda web, no crawling; complementa a Crawlee. |
| `scripts/smoke-*.js` (`smoke-oxxo-portal`, `smoke-mcdonalds`, `smoke-heb`, `smoke-soriana`) | Pruebas de humo por portal. | ✅ Reutilizar | Base de las **pruebas de aceptación obligatorias** (§11.1): cada conector con su prueba ejecutable. |
| `test_*.js` (raíz) | Pruebas manuales por portal (7eleven, carlsjr, homedepot, officedepot, walmart, oxxo, proxy). | 📐 Patrón | Material de regresión inicial. |
| `.env.example` | 3 KB de variables documentadas (tokens, proxies, sesiones, SMTP/Resend). | ✅ Reutilizar | Punto de partida del contrato de configuración. |

---

## 2. Inventario archivo por archivo — `mochoadelrio/whatsapp-facturador-cfdi` ("KlientIA", Node.js/TS, WhatsApp)

### 2.1 Modelos y contrato

| Archivo | Contenido verificado | Clasificación | Uso en la arquitectura |
|---|---|---|---|
| `src/types.ts` | `DatosTicket` (establecimiento, RFC emisor, sucursal, folio, código de facturación, montos, forma de pago SAT, conceptos), `DatosFiscales` (RFC, régimen, uso CFDI, CSD, planes/bolsas, subcuentas), `ResultadoFacturacion`, `DatosComprobantePago`. | ✅ Reutilizar (selectivo) | Base del **modelo de solicitud** (§4.1). Separar lo que es del negocio SaaS propio (precios, bolsas, planes) de lo fiscal (`DatosTicket`, campos SAT). |
| `src/connectors/types.ts` | Contrato de conector por lotes: `TicketBatchItem`, `ConnectorBatchInput`, `StampedInvoiceResult` (éxito, emisor, serie, folio, **UUID**, buffers XML/PDF, ticket IDs). | ✅ Reutilizar | Punto de partida del **contrato de ejecución** (§5.3): ya exige UUID y documentos como salida. Falta: estados tipados de error y "consultar antes de emitir". |

### 2.2 Conectores y enrutamiento

| Archivo | Contenido verificado | Clasificación | Uso en la arquitectura |
|---|---|---|---|
| `src/connectors/` (31 archivos) | Un conector por comercio (RCO, Ideal, Las Varas, Jala, Walmart, OXXO, OXXO Gas, Farmacias GDL, Costco, G500, AutoZone, HEB, Chedraui, Soriana, Pepsico, Propimex, Bara, Gas Noel, Flecha Amarilla, Castores, etc.). Patrones: captura de descargas por evento `page.on("download")`, ejecución en contexto, lotes (Ideal, RCO). | 🔧 Adaptar | **Catálogo de adaptadores TS** más amplio que el de facturasmxv1. Cada uno lanza su propio navegador sin pool: deben ajustarse al contrato y al scheduler. Auditoría pendiente archivo por archivo. |
| `src/connectors/oxxoGasConnector.ts` | Usa la página pública `/imprimir` del portal (RFC + folio + total) sin sesión; descarga PDF/XML por radio buttons. | 🔧 Adaptar | Enfoque distinto al de facturasmxv1 para el **mismo portal** (sesión vs. página pública): evidencia de que un portal puede tener más de una modalidad viable — argumento para `method` y versiones en el Connector Registry. |
| `src/connectors/emailInvoiceConnector.ts` | **Modalidad correo**: solicita la factura por email formal con ticket y Constancia de Situación Fiscal adjuntos (SMTP o Apple Mail local). | ✅ Reutilizar | Implementa la modalidad "correo" de salida (§6 D3). La entrada la cubre `emailInbound.js` de facturasmxv1: juntos cierran el ciclo completo por correo. |
| `src/services/batchRouter.ts` | Router por proveedor con **union tipada de 30+ proveedores**, fallback a conector dinámico y registro de demanda de conectores nuevos. | 🔧 Adaptar | El tipado por proveedor es el mejor esbozo de **resolución de conectores** de ambos repos. La selección dinámica por IA debe sustituirse por el registro declarativo. |
| `src/services/connectorDiscovery.ts` | 53 KB. **Catálogo de candidatos por comercio mexicano**: nombre, zona, categoría, **RFC emisor, URL de portal, patrones de detección, campos requeridos**, estado, modo (`PORTAL_RPA`/`PORTAL_DIRECTO`/`API_OFICIAL`), origen. | ✅ Reutilizar | **Semilla de datos del Connector Registry** (§5.2). Los metadatos (RFC+URL+patrones+campos) son exactamente los campos del registro; hay que verificar cada entrada contra el portal real. |
| `src/services/invoicingAgent.ts` | Agente que abre el portal con Playwright, extrae controles, **mapea el formulario con Gemini** y lo llena. | ⛔ No usar (transaccional) / 📐 Patrón (exploración) | El documento ya decidió que la IA no factura. Es, en cambio, un **prototipo válido de exploración asistida**: hace exactamente lo que se propone para Browser Use en Portal Intelligence (§10.1). |

### 2.3 Emisión PAC (nueva modalidad detectada)

| Archivo | Contenido verificado | Clasificación | Uso en la arquitectura |
|---|---|---|---|
| `src/services/finkokService.ts` | Cliente PAC Finkok completo: construcción de XML CFDI 4.0, **sellado con CSD** (`crypto`), timbrado **SOAP** (demo/prod), PDF con código QR, configuración de emisor, limpiado de razón social. | ✅ Reutilizar (con auditoría) | Implementación real de **emisión propia vía PAC**. Si la plataforma timbra como emisor (modalidad que el documento original no desarrolla), este archivo es el punto de partida. **Contiene credenciales fallback embebidas (alerta 3): rotar antes de tocar.** |
| `src/services/kontaiaClient.ts` | Cliente PAC REST (KontaIA): perfil de emisor, catálogos de productos/clientes, `emitir-y-timbrar`, **descarga de XML y PDF por UUID**. Errores tipados (`TIMBRADO_EXITOSO`, `ERROR_FALTA_CSD`, …). | ✅ Reutilizar | Mejor patrón de **cliente PAC REST** con recuperación documental por UUID (Fase E). Limpio, sin secretos embebidos. |
| `src/services/cfdiGenerator.ts` | Genera XML/PDF CFDI 4.0 **simulados** (UUID aleatorio, sellos `SIMULACION_DEMO`). | ⛔ No usar | **No produce facturas válidas.** Útil solo como referencia de layout de representación impresa y para fixtures de prueba del validador. |

### 2.4 Servicios de soporte

| Archivo | Contenido verificado | Clasificación | Uso en la arquitectura |
|---|---|---|---|
| `src/services/batchQueue.ts` | Cola de lotes en memoria con debounce de 8 s por usuario. | ⛔ No usar / 📐 Patrón | Concepto de acumulación por usuario interesante; no durable. La cola durable se construye propia. |
| `src/services/geminiExtractor.ts` | Extracción de tickets con Gemini + **parser de PDF de Constancia Fiscal que descomprime FlateDecode con `zlib` nativo** (<10 ms, sin dependencias). | ✅ Reutilizar (selectivo) | El parser de PDF de constancia es directamente reutilizable para el perfil fiscal del receptor. La extracción con IA pertenece a la capa de entrada. |
| `src/services/banxicoValidator.ts` | Validación de pagos SPEI contra Banxico con antifraude de clave de rastreo repetida (CEP). **Contiene CLABE de cobro embebida.** | ⛔ No usar | Es del modelo de cobro del SaaS original, no del núcleo de facturación. El patrón antifraude (clave única persistida) es reaprovechable si se cobra por ticket. |
| `src/storage/profiles.ts` | Perfiles fiscales en JSON plano. **Contiene datos personales reales embebidos** (RFC, nombre, teléfono). | 🔧 Adaptar | Modelo de perfil fiscal correcto; implementación y datos NO copiar (alerta 4). Migrar a la BD propia. |
| `src/storage/connectorRequests.ts` | Registro persistente de demanda: comercios no soportados con conteo, RFC, URL y estado (`PENDIENTE`/`EN_DESARROLLO`/`INSTALADO`). | ✅ Reutilizar | **Backlog de conectores**: alimenta el alta priorizada de comercios (§10.1) desde demanda real. |
| `src/storage/ticketAudit.ts` | Auditoría de tickets con hora CDMX, estado (`EXITO`/`ERROR`/`PENDIENTE`), motivo, UUID, rutas de XML/PDF y respaldo de imagen. | ✅ Reutilizar | Patrón de **evidencia por operación** (§9.2): cada solicitud con su archivo original y resultado. |
| `src/whatsapp/bot.ts` | 167 KB. Monolito Baileys: incluye **deduplicación persistente de mensajes** (`marcarMensajeProcesado`, persiste últimos 500 IDs), gestión de sesión pn/lid, motor on/off. | 🔧 Adaptar (selectivo) | Extraer **solo** el dedup de eventos (idempotencia nivel 1, §7.2) y la normalización de identidades pn/lid. El resto no se copia. |
| `src/whatsapp/metaCloudApi.ts` | Cliente Meta WhatsApp Cloud API: verificación de webhook, envío de texto/documentos por Graph API. | ✅ Reutilizar | **Adaptador del canal WhatsApp oficial** (la arquitectura exige canal desacoplado del motor). |
| `src/server/adminServer.ts` | Panel admin (75 KB): clientes, planes, motor, sesiones, envío directo. PIN por defecto embebido. | 📐 Patrón | Referencia funcional del panel; reconstruir con autenticación real (alerta 5). |
| `src/index.ts`, `src/cli-test.ts`, `src/test-api.ts` | Arranque dual (Baileys/Meta) y pruebas manuales. | 📐 Patrón | Referencia de composición de servicios. |

---

## 3. Mapeo arquitectura → archivos (qué existe, qué adaptar, qué falta)

Contraste directo contra los componentes propios de §4.1 del documento de arquitectura:

| Componente propio (§4.1) | Estado | Archivos que lo cubren hoy | Brecha principal |
|---|---|---|---|
| Solicitud de facturación | 🔧 Parcial | `db.js` (states/facturas), `types.ts`, `ticketAudit.ts`, dedup de `bot.ts` | Falta la entidad de solicitud transaccional única con historial de eventos y estados de la §7. |
| Registro de comercios | 🔧 Parcial | `connectorDiscovery.ts` (catálogo con RFC/URL/patrones), `fiscalRules.js` (`COMERCIO_CATEGORIA`), `ticketReader.js` (`ALSEA_BRANDS`, `ORIGON_CDC_BRANDS`) | Falta desacoplar marca→sucursal→proveedor con alcance territorial (`branch_scope`). |
| Connector Registry | 🔧 Parcial | `connectorDiscovery.ts` (metadatos), `connectors/types.ts` + `7eleven.js` (config declarativa por env), `adminRoutes.js` (health de sesión) | Faltan: versiones, `session_policy`, `rate_limit`, `document_retrieval`, `health_status`, habilitación centralizada. |
| Orquestador | 🔧 Parcial | `facturaRouter.procesarFactura` + `ticketHandler.js` + `batchRouter.ts` | Ejecución acoplada al mensaje entrante; falta máquina de estados transaccional (§7). |
| **Cola durable** | ❌ **Falta** | — (ambas colas son memoria: `facturaQueue.js`, `batchQueue.ts`) | **Construir completo.** `db.js` demuestra que la capa de persistencia ya existe en el proyecto. |
| Scheduler | 🔧 Parcial | `facturaQueue.js` (pools por modalidad), colas seriales de `facturaRouter.js` (exclusividad de sesión) | Límites locales por instancia; faltan cuotas compartidas por proveedor/cuenta/comercio (§8.3). |
| Idempotencia | 🔧 Dispersa | `7eleven.js` (almacén inyectable), `bot.ts` (evento), `emailInbound.js` (UUID) | Existen **las tres capas** pero aisladas y sin clave de negocio unificada (§7.2). Unificar la clave comercio+ticket+receptor. |
| Session Vault | 🔧 Parcial | `save-session.js` + `upload-session.js` + `adminRoutes.js` + `oxxogas.js` (uso de storageState) | Faltan cifrado en reposo, rotación, expiración activa y aislamiento por cuenta (no un archivo global). |
| Document Store | 🔧 Parcial | `db.js` (facturas con UUID), `fileServer.js` (enlaces temporales), `ticketAudit.ts` (evidencia), `emailInbound.js` (hasXml/hasPdf) | Faltan hash, tipo MIME, tamaño, fecha por documento y estados `RETRIEVING_*`/`PARTIALLY_RECOVERED`. |
| Validador CFDI | 🔧 Parcial | `fiscalRules.js` (correspondencia fiscal), `emailInbound.extraerUuidDeXml`, `kontaiaClient.ts` (estructura de resultado tipado) | Falta validación estructural completa del XML (esquema CFDI 4.0) y contraste XML↔solicitud (RFC, total, UUID). |
| Observabilidad | 🔧 Parcial | `7eleven.js` (métricas por etapa), `adminRoutes.js` `/health`, `db.getStorageInfo()` | Por instancia; falta agregación por conector/proveedor y trazabilidad de solicitud completa. |
| Intervención humana | 🔧 Parcial | `save-session.js` (CAPTCHA resuelto por persona), `adminRoutes.js` (subir sesión) | Falta cola de casos, registro de intervención y reanudación desde el estado correcto (§9.4). |

**Modalidades de conector disponibles hoy** (§5, D3):

- **HTTP/API**: `petro7.js`, `7eleven.js`, `alsea.js`, `origonCdc.js`, `oxxoTienda.js` y los 31 conectores TS que no requieren sesión.
- **Navegador (Playwright)**: `oxxogas.js` (sesión persistente), `heb.js` (interceptación de red), `soriana.js`, `walmart.js`, `homedepot.js`, `mcdonalds.js` + los TS que usan Chromium.
- **Correo**: `emailInvoiceConnector.ts` (solicitud) + `webhooks/emailInbound.js` (recepción con dedup).
- **PAC directo** (nueva): `finkokService.ts` (SOAP + CSD), `kontaiaClient.ts` (REST).

---

## 4. Alertas de seguridad — resolver antes de copiar cualquier línea

1. **`petro7.js` (línea 28)** — Basic Auth del portal Petro 7 embebido en el código, con la credencial decodificada en un comentario (`kextwebapi:…`). No copiar; mover a gestor de secretos. Si la plataforma propia va a operar ese portal, la credencial debe obtenerse por acuerdo con el comercio.
2. **`7eleven.js` (CFG.AUTH)** — Basic Auth por defecto embebido de la misma familia de portales. Mismo tratamiento.
3. **`finkokService.ts` (líneas 60-62)** — Usuario y **contraseña Finkok reales como fallback** de env vars. Credencial comprometida por estar en un repo público: debe rotarse en Finkok aunque no se reutilice el código.
4. **`profiles.ts`** — RFC real, nombre y teléfono de una persona física como perfil por defecto (PII en repo público). No copiar datos; sanitizar si se reutiliza el modelo.
5. **`adminServer.ts`** — PIN de administración por defecto embebido (`klientia2026`).
6. **`banxicoValidator.ts`** — CLABE de cuenta de cobro embebida en el código.
7. **Resolución de CAPTCHA con IA en `7eleven.js`** — El conector usa Claude Vision para intentar resolver CAPTCHAs. La arquitectura decidió correctamente no evadear desafíos de acceso: en la plataforma propia, ese código se sustituye por **detención del trabajo y derivación a intervención humana** (`AWAITING_HUMAN`), como ya hace `save-session.js`.
8. **Evidencias en la raíz de KlientIA** — `rco_scripts.txt`, `buscar_response.html` y decenas de capturas PNG (respuestas de portales reales) versionadas en el repo. Revisar si contienen datos de terceros antes de reutilizar el repositorio como base.

---

## 5. Qué construir desde cero (sin código aprovechable)

Ningún archivo de los dos repos cubre estas responsabilidades, que siguen siendo desarrollo propio:

1. **Cola durable de facturación** con reanudación tras fallo y reinicio (§9.1). Las dos colas existentes son memoria pura; `db.js` es la capa sobre la que construirla.
2. **Scheduler con cuotas compartidas** entre instancias (global/proveedor/cuenta/sesión/recursos, §8.3).
3. **Máquina de estados transaccional** completa (§7): ningún repositorio distingue emisión de recuperación documental; `ISSUE_UNKNOWN` no existe en ninguno.
4. **Validador CFDI estructural** (esquema XML + correspondencia XML↔solicitud).
5. **Portal Intelligence** con Crawlee (§10): `portalSearch.js` y `invoicingAgent.ts` son prototipos del descubrimiento y la exploración asistida, pero el monitoreo de cambios, evidencias versionadas y alertas no existen.
6. **Cifrado y rotación de sesiones** en el Session Vault.

---

## 6. Orden de extracción recomendado

Alineado con las etapas de implementación de §11 del documento de arquitectura:

1. **Modelo de datos** (Etapa 1): partir de `types.ts` (limpio de campos SaaS) + esquema de `db.js` normalizado a la entidad de solicitud.
2. **Estados e idempotencia** (Etapa 2): unificar el dedup de `bot.ts` + el almacén inyectable de `7eleven.js` bajo una clave de negocio única.
3. **Contrato de conectores** (Etapa 4): `connectors/types.ts` + la estructura de `7eleven.js` (errores tipados, timeouts, métricas) + el requisito de `kontaiaClient.ts` de reportar UUID.
4. **Primer conector HTTP controlado** (Etapa 5): `petro7.js` reescrito sin credenciales embebidas — su separación verificar/generar/descargar es el patrón correcto.
5. **Primer conector Playwright** (Etapa 6): `oxxogas.js` + sesión gestionada por `save-session.js`/`adminRoutes.js`, ya con exclusividad por cuenta.
6. **Document Store y validador** (Etapa 7): `ticketAudit.ts` como referencia de evidencia; validación con `fiscalRules.js`.
7. **Entrega** (Etapa 8): `mailer.js` + `fileServer.js` (token HMAC) + `metaCloudApi.ts` para WhatsApp.
8. **Correo como modalidad** (transversal): `emailInvoiceConnector.ts` + `emailInbound.js`.
9. **Portal Intelligence** (Etapa 9-10): `portalSearch.js` (descubrimiento) + `invoicingAgent.ts` reescrito como herramienta de laboratorio; catálogo de `connectorDiscovery.ts` como datos semilla del registro.

---

## 7. Límites de esta revisión

- Los archivos listados como "vistazo de estructura" (`walmart.js`, `soriana.js`, `homedepot.js`, `mcdonalds.js`, `officedepot.js`, `oxxoTienda.js`, `bot.ts`, `adminServer.ts`, `ticketReader.js` completo, los 31 conectores TS individuales) se inspeccionaron por encabezados, exports e imports, no línea por línea. Su reutilización concreta exige la auditoría módulo por módulo que el documento original ya exigía.
- No se ejecutó ningún conector contra portal real: nada de lo aquí listado certifica funcionamiento actual de los portales.
- Los conectores pueden estar rotos por cambios de portal posteriores a la última actualización de cada repo; el estado operativo real se establece con las pruebas de §11.1.
