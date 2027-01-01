# Auditoría del análisis de archivos reutilizables CFDI

**Fecha:** 31-dic-2026  
**Objeto:** evaluar la precisión, trazabilidad, vigencia y utilidad de
`analisis-archivos-reutilizables-cfdi.md`, contrastándolo con los documentos,
código y evidencia disponibles en este workspace.

## Dictamen ejecutivo

El análisis es un **inventario técnico útil para orientar una revisión**, pero
**no es una auditoría reproducible de los repositorios donantes ni una
certificación de componentes reutilizables**. Sus límites al final del propio
documento reconocen que varias piezas se revisaron solo por estructura y que
ningún conector fue ejecutado contra su portal.

La principal debilidad es de alcance y vigencia: combina hechos atribuidos a
repositorios externos, recomendaciones de arquitectura y estado de la plataforma
propia sin identificar para cada afirmación la fuente, versión, commit, prueba o
fecha a la que aplica. El resultado actual no permite decidir con suficiente
confianza “copiar”, “reutilizar en producción” o “está resuelto”.

**Conclusión:** conservarlo como análisis histórico de candidatos, corregir las
afirmaciones que mezclan estado del donante con estado de esta plataforma y no
copiar código externo basándose solo en sus marcas ✅/🔧.

## Alcance y estándar de evidencia

Se leyó completo el análisis objetivo. Se contrastaron sus afirmaciones
arquitectónicas con `documento-tecnico.md`, el README, la estructura y el código
actuales del workspace, además de las fichas locales de Office Depot y Soltec.

Los repositorios `sernagamez-ui/facturasmxv1` y
`mochoadelrio/whatsapp-facturador-cfdi` **no están presentes en este workspace**.
Por tanto, esta auditoría no puede confirmar de forma independiente que sus
archivos tengan hoy el contenido descrito, que las credenciales sigan activas,
que sus pruebas pasen ni que sus licencias permitan la reutilización propuesta.
Las afirmaciones sobre esos repositorios se evalúan como **atribuciones del
documento**, no como hechos re-verificados.

## Hallazgos priorizados

### A1 — Crítico: las marcas de reutilización exceden la evidencia

El análisis define ✅ como código “apto para copiarse casi tal cual”, pero:

- No aporta SHA de commit, enlace permanente a archivo/linea, versión de
  dependencia, licencia, prueba ejecutada ni resultado reproducible.
- Declara en sus límites que `ticketReader.js`, `bot.ts`, `adminServer.ts`,
  conectores concretos y los 31 conectores TypeScript no fueron leídos línea por
  línea.
- También declara que ningún conector fue ejecutado contra un portal real.
- En varias filas recomienda “reutilizar” módulos que el mismo documento marca
  con credenciales, PII, controles de CAPTCHA o PIN por defecto.

**Evaluación:** la inspección descrita puede justificar “candidato a revisar” o
“patrón observado”, no “apto para copiar”. “La función parece existir” tampoco
demuestra comportamiento correcto, mantenimiento vigente o seguridad.

**Corrección recomendada:** cambiar las marcas por estados de evidencia:
`OBSERVADO_EN_CÓDIGO`, `REVISIÓN_PARCIAL`, `PRUEBA_LOCAL_PASÓ`,
`PRUEBA_PORTAL_PASÓ`, `LICENCIA_REVISADA` y `APROBADO_PARA_ADAPTAR`. No otorgar
el último estado sin satisfacer los anteriores pertinentes.

### A2 — Alto: el estado de la plataforma propia quedó mezclado con el estado de
los donantes

Las secciones 3 y 5 describen cola durable, máquina de estados, scheduler,
idempotencia, Document Store y validador como faltantes. Eso puede ser correcto
respecto de los dos repositorios donantes inspeccionados; **ya no describe el
estado del proyecto CFDI-BOT**:

- El README actual declara M1 cerrado con 15 casos de aceptación.
- El workspace contiene `src/cola/colaDurable.ts`, `scheduler.ts`,
  `src/nucleo/estados.ts`, `orquestador.ts`, `idempotencia.ts`,
  `src/documentos/documentStore.ts` y `validadorCfdi.ts`.
- La suite existente ejerce esos componentes contra un portal mock. En una
  corrida anterior registrada durante este trabajo pasó 15/15; ese resultado es
  evidencia de la suite mock, no de un portal comercial.

**Evaluación:** no es una contradicción si “falta” significa “no existe en los
donantes”; sí induce a error si se interpreta como “falta construir en el
proyecto”. La tabla no hace esa separación con suficiente claridad.

**Corrección recomendada:** dividir la matriz en dos columnas explícitas:
`Disponibilidad en repos donantes` y `Estado verificado en CFDI-BOT`, con fecha,
archivo y prueba por componente. Para el validador, describir con precisión el
alcance implementado: el código local hace verificaciones mínimas de estructura,
UUID, RFC y total; no equivale por sí mismo a validar el XML contra todos los
XSD/reglas oficiales del SAT.

### A3 — Alto: las alertas de secretos no son un inventario verificable de
incidentes

La sección de hallazgos dice “cuatro conjuntos” de secretos/datos personales,
pero la sección de alertas enumera varios archivos con credenciales o datos,
además de CAPTCHA y evidencias potencialmente sensibles. El conteo no cuadra.
Tampoco se aportan commits afectados, prueba de exposición, responsable de la
cuenta, fecha de revocación ni estado de rotación.

**Evaluación:** tratar credenciales detectadas en repositorios públicos como
expuestas es la precaución adecuada. Afirmar que una credencial sigue siendo
válida o que una cuenta fue comprometida requiere comprobarlo con el propietario
sin volver a publicar el secreto. Este reporte no reproduce valores sensibles.

**Acción recomendada si se confirma exposición:** no copiar; avisar al titular,
revocar/rotar desde el proveedor, revisar historial Git y artefactos publicados,
y registrar evidencia de cierre sin guardar el valor secreto. La rotación no
elimina el secreto de la historia del repositorio.

### A4 — Alto: no existe revisión de licencia ni procedencia

El documento recomienda copiar código JavaScript/TypeScript de dos repositorios
sin registrar licencia, avisos de copyright, archivos de atribución ni
compatibilidad de dependencias. Que un repositorio sea accesible o público no
demuestra autorización para incorporar su código.

**Acción recomendada:** antes de copiar cualquier archivo, fijar URL y commit,
revisar licencia del repositorio y de dependencias, conservar avisos requeridos
y documentar los cambios. Si la licencia no lo permite o no está clara,
implementar el comportamiento de forma independiente usando contratos y hechos
observables, no copiar el código.

### A5 — Alto: la clasificación fiscal está presentada con riesgo demasiado bajo

`fiscalRules.js` se califica como “alto valor, bajo riesgo” y como motor fiscal
reutilizable. Reglas de deducibilidad, régimen y uso CFDI tienen impacto fiscal;
su pureza o ausencia de dependencias no reduce ese riesgo.

**Acción recomendada:** tratarlo como reglas candidatas, no autoridad fiscal.
Verificar cada regla contra fuente SAT/LISR vigente, agregar fecha/versionado,
pruebas por régimen y aprobación de un responsable fiscal antes de usarla para
recomendar o emitir. Separar validación de datos del consejo fiscal.

### A6 — Alto: emisión PAC se incorpora sin una decisión explícita de producto

La sección PAC describe emisión propia mediante Finkok/KontaIA como oportunidad
y marca componentes como reutilizables, pero no define quién es el emisor
fiscal, titularidad del CSD, custodia/uso de llaves, ambiente demo vs.
producción, cancelaciones, obligaciones operativas ni límites de autorización.
Esa modalidad no es solo otro transporte para recuperar una factura de un
comercio: cambia quién emite el CFDI y bajo qué cuenta fiscal.

**Acción recomendada:** mantener PAC fuera del alcance de conectores de
autofacturación hasta que el dueño del producto apruebe explícitamente el modelo
de emisión. Auditar el manejo de CSD y certificar pruebas separadas demo/prod;
no considerar “construye XML y llama SOAP/API” prueba de timbrado válido.

### A7 — Medio: las categorías de correo mezclan operaciones distintas

El análisis agrupa el envío de una solicitud de factura por correo con la
recepción posterior del XML/PDF como una sola “modalidad de conector”. Son
operaciones distintas: solicitud saliente, ingestión entrante, asociación con
ticket/usuario y entrega al receptor. Adjuntar la Constancia de Situación Fiscal
también transmite datos sensibles a un tercero.

Además, atribuye “idempotencia nivel 3 (entrega)” a la deduplicación del correo
entrante por UUID. En el diseño del propio proyecto, nivel 3 significa reintento
de **entrega**; deduplicar una factura entrante por UUID es control de ingestión.

**Acción recomendada:** separar contratos y amenazas: `solicitar_por_correo`,
`recibir_y_deduplicar_CFDI` y `entregar_documentos`. Especificar consentimiento,
destinatario, retención y protección de la constancia; no mandar PII por correo
sin política aprobada.

### A8 — Medio: la semilla del Connector Registry no basta para operar

RFC emisor, URL, patrones y campos requeridos son datos útiles, pero no son “los
campos exactos” que hacen operativo el registro. También hacen falta fuente y
fecha de verificación, alcance marca/sucursal, método autorizado, política de
sesión, límites, comportamiento de CAPTCHA, recuperación de documentos, versión
de contrato y resultados de pruebas. Un RFC o una URL catalogados no prueban
que el portal pertenezca a ese comercio o continúe vigente.

**Acción recomendada:** cargar el catálogo como `CANDIDATO_NO_VERIFICADO` con
fuente/procedencia. Habilitarlo solo después de comprobar el portal y superar
pruebas controladas.

### A9 — Medio: smoke tests no equivalen a los 15 criterios de aceptación

La fila que propone reutilizar `scripts/smoke-*.js` como base de aceptación no
demuestra que esos scripts cubran cada criterio de §11.1, fallen de forma
determinista o eviten emitir tickets reales. Un smoke test de portal y una suite
de resiliencia transaccional tienen propósitos distintos.

**Corrección recomendada:** conservar los 15 criterios como suite de sistema
contra mock y usar pruebas de portal real solo para los comportamientos
observables y autorizados de cada conector. No declarar 15/15 real por tener
una factura real exitosa.

### A10 — Medio: controles operativos sugeridos como soluciones universales

- Cambiar un token aleatorio por HMAC en `fileServer.js` no es automáticamente
  más seguro. Depende de entropía, expiración, revocación, autorización,
  exposición en logs y validación de rutas.
- Un umbral fijo de antigüedad de sesión (por ejemplo, 72 h) debe basarse en la
  política y expiración observada del portal, no asumirse universal.
- Pools por modalidad y proxy por portal pueden ser patrones, pero requieren
  límites del comercio, controles antiabuso, disponibilidad y autorización; no
  aumentan la capacidad por sí solos.

**Acción recomendada:** escribir requisitos de seguridad y operación primero;
comparar diseño actual y propuesto contra ellos en vez de prescribir mecanismo
sin modelo de amenaza.

### A11 — Medio: estado de evidencia real de Soltec requiere conciliación

La ficha local de Soltec llama a la corrida “emisión real de CFDI” y describe
una pantalla final, pero también deja pendientes UUID, descarga de XML/PDF y
confirmar entrega por correo. La ficha de Office Depot afirma expresamente que
su diagnóstico fue sin emisión. El resultado del observador de Soltec sí
registra redirecciones hasta la pantalla final, pero una respuesta HTTP 200/303
por sí sola no prueba timbrado ni documentos válidos.

**Evaluación:** es evidencia valiosa de navegación y del flujo del portal; para
declarar el ciclo fiscal/documental cerrado debe conservarse el UUID y verificar
el XML/PDF o evidencia equivalente del portal/emisor. Mantener separado
`FORMULARIO_ACEPTADO`, `EMISION_CONFIRMADA`, `UUID_OBTENIDO` y
`DOCUMENTOS_VALIDOS`.

### A12 — Bajo/medio: inconsistencia cronológica en la ficha Soltec

La ficha `docs/hallazgos/soltec-farmaciasdesimilares.md` incluye una “Corrección
de registro (01-ene-2027)”, aunque el resto de la ficha y esta auditoría están
fechados 31-dic-2026. A la fecha de esta auditoría esa corrección es futura.

**Acción recomendada:** confirmar la fecha efectiva del cambio y corregir el
registro de corrida, fecha del archivo o fecha de auditoría. Sin ello, no se
puede reconstruir con certeza qué versión del hallazgo estaba vigente en cada
corrida.

## Qué sí queda respaldado por la evidencia local

1. El documento analizado reconoce limitaciones de inspección y no ejecución
   real; esa transparencia es correcta, pero restringe el nivel de confianza.
2. Esta plataforma sí separa su flujo M1 de las aplicaciones donantes y tiene
   archivos propios para estados, cola, scheduler, idempotencia, documentos,
   validador mínimo y pruebas de aceptación.
3. La suite 15/15 previamente ejecutada ejerció el comportamiento contra el
   portal mock. No verifica la operación de los conectores donantes ni un portal
   de comercio.
4. El observador real ha producido evidencia de rutas, POST y redirecciones útil
   para diseñar conectores; el registro de tráfico debe sanear PII, tokens,
   cookies, URLs firmadas y cuerpos antes de guardar o compartir evidencia.

## Plan de corrección del documento analizado

1. Añadir a cada afirmación externa: URL del repositorio, SHA de commit, ruta,
   rango de líneas y fecha de revisión.
2. Reescribir la introducción para decir que es un **inventario de candidatos**,
   no una certificación. Aclarar “revisado línea por línea” frente a “revisión
   estructural”.
3. Separar disponibilidad en donantes, estado actual de CFDI-BOT y evidencia de
   pruebas. Fechar la matriz y enlazar los tests concretos.
4. Cambiar ✅ por estados de verificación; dejar `PENDIENTE` donde no haya
   revisión completa, licencia verificada y prueba.
5. Corregir el conteo de hallazgos de secretos sin volver a escribir los
   secretos; documentar estado de contención y rotación fuera del repositorio
   público.
6. Separar emisión PAC de autofacturación; separar correo saliente de ingestión
   y entrega.
7. Anexar una matriz de 15 criterios con columnas `criterio`, `prueba mock`,
   `portal real aplicable`, `evidencia`, `resultado` y `pendiente`. Un criterio
   no aplicable al portal real debe quedar como `N/A`, no como aprobado.
8. Reconciliar fechas y evidencia de Soltec antes de declarar emisión y
   recuperación documental completas.

## Decisión de auditoría

**No aprobar el documento como base única para copiar código o habilitar
conectores.** Sí conservarlo como mapa preliminar de dónde investigar. Las
conclusiones sobre implementación en los repositorios donantes permanecen
`NO_VERIFICADAS_EN_ESTA_AUDITORÍA`; para cerrarlas se necesitan los commits
exactos y revisión del código fuente/licencias. Los hallazgos de vigencia,
clasificación y evidencia local sí pueden corregirse con la información que ya
está en este workspace.
