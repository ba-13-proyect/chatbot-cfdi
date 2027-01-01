Documento técnico: selección e integración de repositorios para la plataforma de facturación CFDI
1. Objetivo y alcance
Definir qué componentes se utilizarán de cada repositorio, qué responsabilidad tendrán, en qué parte de la plataforma se integrarán, en qué momento del proceso se ejecutarán y por qué se seleccionan. El resultado debe ser una arquitectura operativa para procesar solicitudes de facturación de múltiples comercios y portales, con una meta aproximada de 10,000 solicitudes.

El documento distingue tres cosas:
- Reutilización: funcionalidad que aporta directamente un repositorio.
- Adaptación: funcionalidad que puede aprovecharse, pero necesita integración o cambios.
- Desarrollo propio: responsabilidad que no debe delegarse a esos repositorios.
No voy a presentar los repositorios como si fueran soluciones completas ni atribuirles capacidades que no se hayan comprobado. La documentación y los README sirven para identificar capacidades declaradas; la implementación real debe validarse antes de adoptar un módulo en producción.
2. Decisión arquitectónica central
La plataforma no debe tratar cada solicitud como una navegación independiente ni asumir que todos los comercios comparten un mismo portal.

La unidad de ejecución será el trabajo de facturación asociado a un comercio, una sucursal, un ticket y un mecanismo de facturación identificado.

La arquitectura separará dos procesos:
1. Inteligencia y mantenimiento de portales: descubrir, inspeccionar y monitorear los portales; detectar cambios y producir evidencia para mantener los conectores.
2. Ejecución transaccional de facturación: solicitar o recuperar el CFDI, verificar el resultado y entregar los documentos.
Esta separación es fundamental: explorar un portal admite reintentos de crawling; volver a ejecutar una facturación sin comprobar su estado puede producir duplicados.
3. Función de cada repositorio en la arquitectura
3.1 Microsoft Playwright
Decisión: utilizarlo como motor de automatización de navegador en los conectores que necesiten ejecutar JavaScript, mantener una sesión web o interactuar con formularios y descargas.
Pregunta	Definición
Qué vamos a usar	API de navegador, páginas, contextos aislados, localizadores, interacción con controles, gestión de descargas, almacenamiento de estado de autenticación y trazas de ejecución.
Para qué	Ejecutar operaciones web que no estén disponibles mediante una API HTTP documentada o utilizable de forma autorizada.
Dónde	Dentro del adaptador específico de cada portal que requiera navegador. No en el núcleo del orquestador ni en todos los conectores por defecto.
Cuándo	Después de resolver el comercio y seleccionar un conector basado en navegador; también durante pruebas de regresión y diagnóstico de cambios del portal.
Por qué	Proporciona control explícito sobre Chromium, Firefox y WebKit, aislamiento por contexto, interacción mediante localizadores y diagnóstico mediante trazas.
Qué no le delegamos	Cola durable de facturación, idempotencia, selección del comercio, control global de concurrencia, almacenamiento de secretos, validación fiscal ni entrega de CFDI.
Uso concreto: un conector de un portal que exige iniciar sesión, capturar datos del ticket, enviar el formulario y descargar el XML/PDF utilizará Playwright para ejecutar esas acciones. La lógica de negocio y el estado de la solicitud permanecerán fuera del navegador.

Playwright también permite guardar trazas que registran acciones, DOM y solicitudes de red, útiles para diagnosticar fallos y cambios del portal. 
GitHub


Condición de diseño: cada ejecución debe tener aislamiento de sesión y límites de recursos. No se debe abrir un navegador por cada una de las 10,000 solicitudes sin un plan de capacidad. El número de navegadores, páginas y trabajos simultáneos debe controlarse por proveedor, cuenta y recursos disponibles.
3.2 Apify Crawlee para JavaScript/TypeScript
Decisión: incorporarlo como infraestructura de exploración y mantenimiento de portales, sujeto a comprobar la versión de Node.js del proyecto y a evitar duplicar funciones que ya estén implementadas correctamente.
Pregunta	Definición
Qué vamos a usar	@crawlee/core, @crawlee/playwright, @crawlee/browser-pool y, donde corresponda, el crawler HTTP.
Para qué	Explorar portales, recorrer rutas, inspeccionar formularios, recopilar evidencia técnica y monitorear cambios estructurales.
Dónde	En un servicio o módulo separado de Portal Intelligence, conectado al registro de portales y conectores.
Cuándo	Al incorporar un comercio nuevo, al investigar un portal desconocido, durante verificaciones programadas y cuando un conector reporte cambios o fallos estructurales.
Por qué	Añade una infraestructura de crawling con colas de solicitudes de exploración, almacenamiento, manejo de errores, reintentos, routing y administración de navegadores.
Qué no le delegamos	La generación transaccional de CFDI, la cola principal de facturación, la idempotencia, la recuperación de facturas ya emitidas ni la validación fiscal.
Uso concreto de sus paquetes:
- @crawlee/core: objetos y mecanismos comunes de crawling, solicitudes de exploración, colas y almacenamiento de resultados.
- @crawlee/playwright: navegación e inspección de páginas que requieren JavaScript.
- @crawlee/browser-pool: administración del ciclo de vida de navegadores utilizados por los crawlers.
- Crawler HTTP: inspección de páginas y recursos que puedan analizarse sin navegador.
Crawlee documenta colas persistentes de URLs, almacenamiento de resultados, routing, reintentos y escalado de crawling según recursos disponibles. Su PlaywrightCrawler utiliza Playwright y administra la concurrencia de solicitudes de exploración. 
GitHub+3


Restricción importante: la versión actual consultada requiere Node.js 22.15 o superior y Playwright se instala como dependencia separada. Si el proyecto no cumple ese requisito, no se debe integrar la versión actual sin resolver primero la compatibilidad. 
GitHub+1


Separación obligatoria: la cola de Crawlee contiene tareas de exploración, no órdenes de facturación. Un crawler puede repetir una visita para recopilar evidencia; una orden de facturación no puede repetirse sin consultar antes el estado de la operación.
3.3 Crawlee para Python
Decisión: no incorporarlo en la primera versión de la arquitectura si se adopta Crawlee JS/TS. Mantenerlo como alternativa, no como segundo framework de crawling simultáneo.
Pregunta	Definición
Qué usaríamos	PlaywrightCrawler, BeautifulSoupCrawler, SessionPool, colas y almacenamiento de Crawlee para Python.
Para qué	Las mismas tareas de exploración, inspección y mantenimiento de portales que cubriría Crawlee JS/TS.
Dónde	En un servicio independiente de inteligencia de portales escrito en Python, si existe una razón concreta para mantener esa parte en Python.
Cuándo	Si la plataforma adopta Python para análisis de portales, procesamiento especializado o integración con herramientas que no convenga trasladar a Node.js.
Por qué	Ofrece crawling HTTP y con navegador, persistencia de tareas, sesiones y almacenamiento.
Por qué no ahora	Mantener dos implementaciones de Crawlee añade otro runtime, dependencias, despliegues y contratos entre servicios, sin aportar una ventaja funcional demostrada frente a Crawlee JS/TS en esta arquitectura.
Crawlee Python también ofrece PlaywrightCrawler y BeautifulSoupCrawler, con colas persistentes, sesiones y almacenamiento. No es una extensión de Crawlee JS/TS: es otra implementación para otro runtime. 
GitHub+1


Distinción importante: su SessionPool administra sesiones del crawler. No debe confundirse con un almacén de credenciales de comercios ni con la sesión transaccional que un conector necesita para facturar. 
GitHub


Decisión: no desplegar Crawlee Python y Crawlee JS/TS en paralelo para hacer el mismo trabajo. Si se elige Node.js/TypeScript como plataforma principal, Crawlee JS/TS es la opción coherente.
3.4 Browser Use
Decisión: no utilizarlo como motor principal de facturación. Considerarlo exclusivamente como herramienta auxiliar de exploración asistida, bajo supervisión y sin autoridad para emitir facturas.
Pregunta	Definición
Qué usaríamos	El agente de navegador capaz de interpretar instrucciones y ejecutar acciones mediante un navegador.
Para qué	Investigar portales desconocidos, identificar controles, entender flujos de navegación y ayudar a un técnico a descubrir cómo funciona un sitio.
Dónde	En un entorno de laboratorio o diagnóstico aislado del entorno de producción.
Cuándo	Cuando se incorpora un comercio nuevo o cuando un portal cambia y el conector existente deja de funcionar.
Por qué	Permite que un agente interprete el estado de una página y decida acciones de navegación, en lugar de depender exclusivamente de una secuencia de selectores programados.
Qué no le delegamos	La facturación automática, decisiones fiscales, emisión de CFDI, reintentos transaccionales ni ejecución autónoma sobre cuentas reales de clientes.
Browser Use está orientado a agentes que controlan el navegador a partir de tareas y razonamiento del modelo; su implementación actual documenta un agente, un entorno de ejecución persistente y control del navegador. 
GitHub


Por qué no lo pondría a facturar: una operación de facturación debe ser reproducible y verificable. Un agente que decide dinámicamente qué botón pulsar introduce variabilidad en un proceso que puede tener efectos irreversibles. Un conector explícito debe conocer los pasos, validar las respuestas y detenerse ante resultados inesperados.

Uso auxiliar propuesto:
1. Un técnico registra un portal nuevo.
2. Browser Use ayuda a explorar las pantallas y formularios.
3. Se guardan capturas, rutas, campos, solicitudes de red y resultados observados.
4. Un desarrollador construye un conector explícito en HTTP o Playwright.
5. El conector se prueba con tickets controlados.
6. Solo después de validar su comportamiento se habilita en producción.
No se debe usar para superar CAPTCHA, MFA ni controles de acceso. Cuando el portal exige una verificación humana, el flujo debe detenerse y solicitar intervención autorizada.
3.5 mochoadelrio/whatsapp-facturador-cfdi
Decisión: utilizarlo como referencia de integración funcional y como fuente potencial de patrones o módulos reutilizables; no adoptarlo como núcleo de la plataforma.

Repositorio: whatsapp-facturador-cfdi

El README describe una aplicación Node.js/TypeScript con Baileys, Playwright, extracción estructurada de información, perfil fiscal y entrega de XML/PDF por WhatsApp. El package.json confirma dependencias de Playwright, Baileys, TypeScript, Express y Nodemailer. 
GitHub

Pregunta	Definición
Qué aprovecharíamos	La organización TypeScript, la separación entre entrada de WhatsApp, servicios y conectores, el uso de Playwright y la estructura de datos para tickets y perfiles fiscales, después de revisar cada módulo.
Para qué	Acelerar la implementación de adaptadores de entrada y estudiar cómo resolver la interacción entre conversación, datos fiscales y ejecución de portales.
Dónde	En la capa de entrada y en los adaptadores que puedan extraerse de forma independiente; no en el núcleo transaccional sin adaptación.
Cuándo	Durante la construcción de la interfaz de recepción, la integración de canales y la evaluación de conectores.
Por qué	Es el repositorio más cercano, por lenguaje y propósito declarado, a una aplicación que recibe solicitudes y obtiene CFDI mediante automatización web.
Qué no copiaríamos sin revisión	La aplicación completa, la dependencia de Baileys como canal único, la lógica de selección de portales basada en inferencias, ni cualquier flujo que no tenga persistencia y control transaccional suficientes.
Observación sobre el alcance real: el README afirma que el agente identifica campos de formularios con IA y automatiza portales. Eso no demuestra que pueda operar correctamente con miles de comercios ni que exista un conector mantenible para cada uno. Tampoco demuestra que el sistema gestione correctamente duplicados, interrupciones o recuperación de facturas parcialmente descargadas.

Reutilización recomendada:
- Revisar src/types.ts para identificar modelos de datos aprovechables.
- Revisar src/connectors/ para evaluar si existe una estructura de conectores desacoplada.
- Revisar src/services/ y src/storage/ para identificar persistencia y separación de responsabilidades.
- Revisar src/whatsapp/ para evaluar la integración del canal, sin convertir WhatsApp en requisito del motor de facturación.
- Revisar la implementación de Playwright para extraer patrones concretos, no para asumir que los flujos son reutilizables.
La estructura del repositorio incluye esas áreas, pero no he validado aquí todos sus archivos ni su comportamiento bajo carga. Por tanto, la reutilización de cada módulo queda condicionada a una revisión de implementación y pruebas.
3.6 sernagamez-ui/facturasmxv1
Decisión: utilizarlo como referencia de conectores específicos y de algunos mecanismos operativos; no adoptarlo como arquitectura central.

Repositorio: facturasmxv1

Este repositorio es particularmente útil porque contiene implementaciones diferenciadas para comercios, en lugar de depender exclusivamente de una automatización universal. Sin embargo, presenta contradicciones y limitaciones que impiden considerarlo una base lista para producción.
Componentes que sí aportan referencias técnicas
Archivo	Qué hace según el código revisado	Uso propuesto
src/portales/petro7.js	Utiliza Axios y HTTP para verificar tickets, solicitar facturación y recuperar XML/PDF.	Referencia para construir conectores HTTP específicos cuando el portal expone operaciones utilizables.
src/portales/oxxogas.js	Utiliza Playwright para abrir el portal, cargar una sesión guardada, comprobar autenticación y ejecutar operaciones HTTP desde el contexto del navegador.	Referencia para conectores que requieren sesión web y que pueden combinar navegación con llamadas HTTP autenticadas.
src/facturaRouter.js	Selecciona el adaptador correspondiente según el comercio y valida datos requeridos.	Referencia para un registro de conectores y un enrutador por comercio/plataforma.
src/facturaQueue.js	Separa trabajos en dos pools en memoria: Playwright y HTTP, con límites estáticos distintos.	Referencia conceptual para separar clases de ejecución y controlar concurrencia. No reutilizar como cola de producción.
server.js	Integra entrada de mensajes, estados de conversación, cola, procesamiento y envío de resultados.	Referencia para estudiar la coordinación entre canal y ejecución. No adoptar como servidor central sin desacoplar responsabilidades.
Evaluación técnica de los componentes
A. Petro 7: HTTP

El conector separa operaciones para verificar el ticket, solicitar el CFDI y descargar XML y PDF. Es un ejemplo importante de por qué no todos los comercios requieren un navegador completo.

Uso propuesto:
- Ejecutar el conector cuando el registro de comercio indique que la facturación se realiza mediante HTTP.
- Mantener las solicitudes HTTP dentro del adaptador de Petro 7.
- Conservar el UUID como identificador de la factura generada.
- Separar la generación del CFDI de la recuperación de los documentos.
- Si falla la descarga del XML o PDF después de generar el CFDI, recuperar el documento faltante sin volver a solicitar la emisión.
B. OXXO Gas: Playwright más HTTP autenticado

El conector carga un archivo storageState, abre un contexto de navegador y comprueba si la sesión sigue activa. Después ejecuta operaciones HTTP desde el contexto autenticado para registrar datos, añadir el ticket, generar la factura y descargar documentos.

Uso propuesto:
- Tomar como patrón la separación entre sesión de navegador y operaciones HTTP autenticadas.
- Mantener una sesión por cuenta y portal, no una sesión global compartida entre usuarios.
- Verificar autenticación antes de ejecutar la operación.
- Detectar expiración y solicitar renovación o intervención cuando sea necesario.
- Aislar los archivos de sesión y protegerlos como credenciales.
C. Cola de facturación

El código revisado tiene dos pools en memoria: Playwright con máximo de dos trabajos y HTTP con máximo de cinco. Esto es una separación útil, pero no es una cola durable.

Sus límites son concretos:
- Los trabajos pendientes viven en memoria y pueden perderse al reiniciar el proceso.
- Los límites son locales a una instancia; al desplegar varias instancias, cada una puede ejecutar su propio máximo.
- La clasificación de un comercio en HTTP o Playwright está codificada en una lista.
- No hay en ese archivo límites por proveedor, sucursal, cuenta o sesión.
- No hay persistencia de estados transaccionales ni mecanismo de recuperación de trabajos interrumpidos.
Uso propuesto: conservar la idea de pools diferenciados, pero implementar la cola durable y el scheduler en la arquitectura propia. La concurrencia debe regularse por conector y por cuenta, además del límite global.

D. Router de comercios

El router contiene ramas específicas por comercio, valida campos y delega al adaptador correspondiente. Es una referencia práctica para el diseño del registro de conectores.

Sin embargo, la plataforma no debería depender de una cadena extensa de condiciones que se tenga que modificar cada vez que se incorpore un comercio. La resolución debe estar desacoplada del código del canal y de los trabajadores de ejecución.

E. Contradicción del canal

El README describe WhatsApp Cloud API, pero el server.js consultado importa Telegraf y crea un bot de Telegram. Esa discrepancia debe resolverse antes de reutilizar el repositorio como implementación de WhatsApp. El README no es evidencia suficiente del canal que ejecuta el código.

F. Controles que no se deben adoptar tal cual

El README documenta una dependencia de un servicio externo para resolver CAPTCHA en Petro 7. No recomiendo integrar mecanismos de evasión de desafíos de acceso. Si un portal exige un control humano, el conector debe detenerse y derivar el caso a intervención autorizada.

También se debe revisar el manejo de secretos y credenciales antes de reutilizar archivos. En el código de Petro 7 revisado anteriormente apareció una credencial embebida; si sigue presente y es real, debe revocarse y rotarse. No debe copiarse a la nueva plataforma.

Conclusión sobre este repositorio: es la referencia más útil de las dos aplicaciones de facturación para estudiar conectores HTTP, sesiones de navegador y enrutamiento por comercio. Su cola y su servidor no deben ser la base de producción.
4. Matriz de decisión: qué entra y qué queda fuera
Esta es la decisión de integración para la arquitectura propuesta, no una afirmación de que los repositorios ya estén integrados o probados.
Repositorio	Decisión	Responsabilidad asignada	No se utilizará para
Microsoft Playwright	Adoptar	Automatización determinista de portales que requieren navegador.	Cola transaccional, idempotencia, resolución de comercios o lógica fiscal.
Apify Crawlee JS/TS	Adoptar de forma condicionada	Exploración, inspección y monitoreo de portales.	Ejecutar facturaciones como trabajos transaccionales.
Apify Crawlee Python	No incorporar inicialmente	Alternativa si se justifica un servicio de inteligencia en Python.	Duplicar las tareas de Crawlee JS/TS.
Browser Use	Uso auxiliar	Exploración asistida y diagnóstico técnico bajo supervisión.	Emisión automática de CFDI en producción.
whatsapp-facturador-cfdi	Referencia y extracción selectiva	Patrones de integración, modelos y estructura de conectores, tras auditoría.	Núcleo de ejecución de 10,000 solicitudes.
facturasmxv1	Referencia y extracción selectiva	Conectores específicos HTTP/Playwright, enrutamiento y patrones de sesión.	Cola y servidor actuales como arquitectura de producción.
4.1 Qué debe desarrollarse dentro de la plataforma
Los repositorios anteriores no resuelven por sí solos las responsabilidades críticas siguientes. Son componentes propios que deben diseñarse como parte del sistema.
Componente propio	Responsabilidad técnica	Motivo
Solicitud de facturación	Registrar una solicitud única y conservar su información original.	No perder la petición ni depender de que el usuario vuelva a enviarla.
Registro de comercios	Relacionar marca, sucursal, proveedor de facturación y conector.	Una marca puede tener diferentes plataformas según sucursal o región.
Connector Registry	Describir conectores, versiones, capacidades, credenciales referenciadas y límites.	Evitar que el router tenga que conocer todos los detalles de cada portal.
Orquestador	Coordinar estados, trabajos, recuperación y resultado.	Separar la lógica transaccional de los adaptadores.
Cola durable	Guardar trabajos pendientes y permitir reanudarlos tras fallos.	Una cola en memoria no garantiza continuidad.
Scheduler	Regular la concurrencia global y por proveedor, cuenta, comercio y sesión.	Evitar saturación y conflictos de sesión.
Idempotencia	Impedir que una misma solicitud produzca varias emisiones no deseadas.	Los reintentos de red no deben convertirse en nuevas facturas.
Session Vault	Guardar credenciales y estados de autenticación protegidos.	Las sesiones son datos sensibles y tienen ciclos de vida propios.
Document Store	Conservar XML, PDF, metadatos, UUID y evidencia de recuperación.	Permitir recuperar documentos sin volver a emitir el CFDI.
Validador CFDI	Validar estructura y correspondencia de los documentos recibidos.	Una respuesta HTTP exitosa no prueba que se obtuvo una factura correcta.
Observabilidad	Registrar estados, tiempos, errores, saturación y resultados por conector.	Identificar fallos operativos antes de que se acumulen solicitudes.
Intervención humana	Gestionar casos que requieren autenticación, revisión o decisión humana.	No todos los portales pueden automatizarse de principio a fin.
5. Arquitectura técnica propuesta
Plano de componentes
Canales de entrada

WhatsApp · Web · API · Correo

Recepción y persistencia

Solicitud · Ticket original · Identidad del usuario · Perfil fiscal

Resolución de comercio y conector

Comercio → Sucursal → Proveedor → Modalidad → Conector

Orquestador transaccional + cola durable

Idempotencia · Estados · Scheduler · Reintentos controlados

HTTP/API

Axios / cliente HTTP


Navegador

Playwright


Otros canales

Correo / proveedor externo



Recuperación y validación CFDI

UUID · XML · PDF · RFC · Total · Integridad documental

Entrega y cierre

Archivos · Registro de entrega · Estado final

Plano independiente: Portal Intelligence

Crawlee JS/TS · exploración · monitoreo · evidencias · cambios de portal

Portal Intelligence alimenta el registro y mantenimiento de conectores; no ejecuta ni reintenta operaciones de facturación.

5.1 Separación de responsabilidades y comunicación
El sistema debe tener dos planos:

Plano transaccional
- Recibe una solicitud ya registrada.
- Resuelve el conector.
- Encola y ejecuta la operación.
- Conserva los resultados parciales.
- Recupera documentos.
- Valida y entrega.
- Cierra la solicitud.
Plano de inteligencia de portales
- Descubre cómo está organizado un portal.
- Inspecciona rutas, formularios y respuestas.
- Detecta cambios en estructura y disponibilidad.
- Conserva evidencias.
- Genera alertas para mantenimiento de conectores.
- Propone información técnica para actualizar el registro de conectores.
No hay una llamada directa de Crawlee a la cola de facturación. La comunicación entre ambos planos debe producir información de mantenimiento, no órdenes de emisión.
5.2 Registro de conectores
El registro no debe limitarse a guardar comercio → función. Debe identificar la modalidad técnica y sus restricciones.

Cada conector debe declarar, como mínimo:
Campo	Función
connector_id	Identificador estable del adaptador.
provider_id	Proveedor o plataforma de facturación.
merchant_id	Comercio al que se aplica.
branch_scope	Sucursales o ámbitos en los que está habilitado.
method	HTTP, API, Playwright, correo u otro método.
version	Versión del conector desplegada.
required_fields	Datos del ticket que necesita para operar.
auth_profile	Referencia al perfil de autenticación, nunca la contraseña en texto plano.
session_policy	Sesión requerida, duración, renovación y exclusividad.
concurrency_limit	Máximo de ejecuciones simultáneas permitido.
rate_limit	Restricciones de frecuencia conocidas.
document_retrieval	Mecanismo para obtener XML y PDF.
health_status	Estado operativo y última verificación.
enabled	Si el conector está autorizado para recibir trabajos.
Ejemplo conceptual: dos sucursales de una misma cadena pueden tener merchant_id común, pero resolver a proveedores distintos. Por eso la selección debe incluir el alcance de sucursal y no depender únicamente del nombre de la marca.
5.3 Contrato de ejecución del conector
Todos los adaptadores deben cumplir un contrato común aunque internamente utilicen mecanismos diferentes.

El contrato debe permitir:
1. Recibir un identificador de trabajo, ticket, datos fiscales y referencia segura a credenciales.
2. Comprobar los requisitos previos.
3. Consultar si la operación ya fue realizada.
4. Ejecutar la generación cuando corresponda.
5. Devolver un estado inequívoco.
6. Reportar el UUID cuando se conozca.
7. Entregar referencias a los documentos recuperados.
8. Reportar errores clasificados, no solo mensajes de texto.
9. Permitir reanudar la recuperación documental sin repetir la emisión.
El adaptador no debe controlar el ciclo de vida completo de la solicitud ni decidir por sí mismo si el usuario recibió correctamente los documentos.
6. Flujo técnico completo de una solicitud
El siguiente flujo describe la ejecución esperada desde que llega una solicitud hasta que se entrega el CFDI. La extracción OCR y la integración de chat se consideran servicios de entrada ya contemplados; aquí se especifica cómo se conectan con la operación transaccional.
Fase A. Recepción y creación de la solicitud
A1. Recibir el evento

El canal de entrada recibe la solicitud y asigna un identificador de evento. Debe conservar la referencia del mensaje original para evitar procesar dos veces el mismo evento.

A2. Persistir antes de confirmar

La solicitud y el archivo original deben quedar almacenados de forma durable antes de confirmar la recepción al proveedor del canal. Si se confirma la recepción y el proceso cae antes de guardar la solicitud, el sistema puede perder el trabajo.

A3. Crear la entidad de facturación

Se crea un registro con:
- Identificador de solicitud.
- Identificador del evento de origen.
- Usuario o cliente.
- Comercio identificado, si se conoce.
- Referencia al ticket original.
- Datos extraídos del ticket.
- Datos fiscales del receptor.
- Fecha de recepción.
- Estado inicial.
- Historial de eventos.
Resultado: existe una solicitud recuperable incluso si el trabajador se detiene inmediatamente después.
Fase B. Resolución del comercio
B1. Identificar comercio y sucursal

La plataforma debe resolver la identidad comercial con la evidencia disponible del ticket. No debe elegir un conector solamente porque el texto del comercio coincide parcialmente con una marca.

B2. Resolver proveedor y modalidad

Consultar el registro de comercios para obtener:
- Proveedor de facturación.
- Portal o endpoint aplicable.
- Modalidad de ejecución.
- Perfil de autenticación.
- Versión del conector.
- Campos requeridos.
- Límites operativos.
B3. Validar disponibilidad

Comprobar que el conector está habilitado y que sus dependencias están disponibles. Si el portal está caído o el conector está deshabilitado, el trabajo queda pendiente o se deriva a revisión; no debe pasar a ejecución ciega.

Resultado: la solicitud tiene un conector concreto y una política de ejecución conocida.
Fase C. Encolado y planificación
C1. Crear trabajo transaccional

El orquestador crea un trabajo asociado a la solicitud. El identificador del trabajo debe ser estable y relacionarse con la clave de idempotencia.

C2. Aplicar control de duplicados

Antes de ejecutar, consultar si ya existe una operación para la misma combinación de comercio, ticket y receptor. La clave exacta debe considerar cómo identifica el ticket cada proveedor; no debe suponerse que el folio aislado es globalmente único.

C3. Aplicar cuotas

El scheduler verifica:
- Límite global de trabajadores.
- Límite de ejecuciones por proveedor.
- Límite por comercio o sucursal.
- Límite por cuenta de facturación.
- Exclusividad de sesión, si el portal la requiere.
- Disponibilidad de memoria, CPU y navegadores.
C4. Despachar al trabajador

El scheduler envía el trabajo al pool apropiado: HTTP, Playwright u otro adaptador. La cola conserva el estado del trabajo y permite recuperarlo si el trabajador cae.
Fase D. Ejecución del conector
D1. Preparar la operación

El adaptador obtiene los datos de ticket y receptor, carga el perfil de autenticación autorizado y comprueba que los campos obligatorios estén presentes.

D2. Comprobar estado previo en el portal

Siempre que el portal lo permita, consultar si el ticket ya fue facturado o si existe una factura anterior asociada.

D3. Ejecutar según la modalidad
- HTTP/API: construir la solicitud con los parámetros esperados, gestionar autenticación, códigos de respuesta y tiempos de espera.
- Playwright: cargar el contexto correcto, validar la sesión, navegar y operar mediante localizadores explícitos.
- Correo: procesar la respuesta del proveedor y relacionarla con el trabajo original.
- Otro mecanismo: implementar un adaptador específico que cumpla el mismo contrato.
D4. Registrar resultado de emisión

Si el proveedor confirma la emisión, persistir inmediatamente el UUID y la referencia a la operación externa. No esperar a que terminen las descargas para registrar que el CFDI ya existe.

D5. Tratar el resultado incierto

Si ocurre un timeout después de enviar la solicitud de emisión, no asumir que la factura no se generó. El estado debe quedar como resultado incierto y se debe consultar al proveedor antes de intentar otra emisión.
Fase E. Recuperación documental
La recuperación de documentos debe ser independiente de la emisión.

E1. Recuperar XML

Obtener el XML por UUID o por el mecanismo que proporcione el portal. Conservar el archivo original y sus metadatos.

E2. Recuperar PDF

Obtener el PDF de forma independiente. Un fallo de descarga del PDF no debe invalidar automáticamente un XML correcto ni provocar una segunda emisión.

E3. Persistir cada documento

Registrar por separado:
- Estado de recuperación.
- Fecha de descarga.
- Tamaño.
- Tipo MIME.
- Hash del archivo.
- Ubicación de almacenamiento.
- UUID asociado.
E4. Reintentar solamente lo pendiente

Si el XML existe y el PDF falla, reintentar la recuperación del PDF. No volver a ejecutar el paso de generación del CFDI.
Fase F. Validación y entrega
F1. Validar XML

Comprobar que el XML se puede analizar, que corresponde a un CFDI, que contiene UUID y que sus datos fiscales y comerciales corresponden a la solicitud.

F2. Validar correspondencia

Contrastar los datos relevantes del XML con los datos de la operación: RFC del emisor, RFC del receptor, total y UUID. La validación debe considerar tolerancias y particularidades documentadas de cada proveedor, sin aceptar coincidencias arbitrarias.

F3. Validar PDF

Comprobar que el archivo existe, es un PDF legible y corresponde a la factura recuperada. Si el portal ofrece un identificador compartido, relacionarlo con el UUID.

F4. Entregar

Enviar los documentos disponibles al canal de origen y guardar el resultado de cada envío. La entrega debe ser reintentable sin volver a facturar.

F5. Cerrar

Marcar la solicitud como completada únicamente cuando se cumplan las condiciones de cierre definidas. Si falta un documento obligatorio, mantener el estado parcial y continuar la recuperación.
7. Máquina de estados transaccional
No conviene modelar toda la operación con un único campo status que solo indique éxito o error. La plataforma debe distinguir la fase de emisión de la fase documental.

Propuesta de estados:
Estado	Significado	Acción permitida
RECEIVED	Solicitud recibida y persistida.	Resolver comercio.
IDENTIFYING_MERCHANT	Se está determinando comercio y sucursal.	Completar identificación o solicitar revisión.
RESOLVING_CONNECTOR	Se consulta el registro de conectores.	Seleccionar adaptador o derivar a revisión.
READY	Solicitud validada y lista para ejecución.	Encolar.
QUEUED	Trabajo durable pendiente.	Esperar al scheduler.
RUNNING	Un trabajador tiene la ejecución asignada.	Ejecutar el conector.
CHECKING_EXISTING_INVOICE	Se verifica si ya existe CFDI.	Continuar, recuperar o cerrar como ya facturado.
ISSUING	Se está solicitando la emisión.	Esperar respuesta del proveedor.
ISSUE_CONFIRMED	Emisión confirmada y UUID registrado.	Recuperar documentos.
ISSUE_UNKNOWN	La solicitud pudo haber sido emitida, pero no se obtuvo confirmación.	Consultar al proveedor; no emitir de nuevo a ciegas.
RETRIEVING_XML	Recuperación de XML en curso.	Reintentar solo XML si falla.
RETRIEVING_PDF	Recuperación de PDF en curso.	Reintentar solo PDF si falla.
VALIDATING	Se están comprobando los documentos.	Aprobar o marcar discrepancia.
PARTIALLY_RECOVERED	Existe uno de los documentos, pero falta otro.	Continuar recuperación documental.
AWAITING_HUMAN	Se necesita una acción humana autorizada.	Esperar resolución.
DELIVERING	Documentos validados en proceso de entrega.	Reintentar entrega si falla.
COMPLETED	Operación y entrega finalizadas.	No volver a facturar.
FAILED_FINAL	Error no recuperable o rechazo definitivo.	Cerrar con motivo y evidencia.
7.1 Transiciones que requieren protección especial
Caso 1: timeout durante emisión
ISSUING → timeout

ISSUE_UNKNOWN

Consultar proveedor por ticket, folio o referencia de operación
Encontrada
ISSUE_CONFIRMED

Guardar UUID y recuperar documentos.


No concluyente
AWAITING_HUMAN / revisión

No repetir emisión automáticamente.




Caso 2: emisión correcta y PDF fallido
ISSUE_CONFIRMED
XML
Recuperado

PDF
Falló

PARTIALLY_RECOVERED

Reintentar descarga del PDF. No volver a ejecutar ISSUING.

Caso 3: documentos correctos y entrega fallida

Se conservan XML, PDF y UUID. El sistema reintenta el envío al usuario, no la facturación ni la recuperación documental.
7.2 Idempotencia: dónde debe aplicarse
La idempotencia no debe depender solamente del identificador del mensaje de WhatsApp o del trabajo de la cola.

Debe existir en tres niveles:
1. Recepción: un mismo evento del canal no crea varias solicitudes.
2. Operación de negocio: una solicitud no genera más de una emisión confirmada para el mismo ticket y receptor.
3. Entrega: un fallo de envío no crea una nueva factura ni duplica el registro de emisión.
La plataforma debe guardar una relación persistente entre:
- Solicitud interna.
- Identificador del evento de origen.
- Identidad del comercio y sucursal.
- Identificador del ticket según el proveedor.
- Receptor fiscal.
- Referencia externa de emisión.
- UUID del CFDI.
Cuando un portal no proporciona una consulta fiable ni una clave de idempotencia, la plataforma no puede garantizar por sí sola que un timeout sea seguro para repetir la operación. Ese conector necesita una política conservadora y, en algunos casos, intervención humana.
8. Capacidad y escalamiento para 10,000 solicitudes
10,000 solicitudes no significa 10,000 navegadores simultáneos. Es necesario distinguir volumen acumulado, solicitudes por hora, pico de llegada y concurrencia efectiva. Sin esos datos no es técnicamente válido dimensionar servidores ni prometer tiempos de respuesta.
8.1 Separación de cargas
Tipo de trabajo	Recursos dominantes	Tratamiento
Solicitudes HTTP/API	Red, conexiones y límites del proveedor	Workers HTTP con cuotas y tiempos de espera.
Automatización Playwright	RAM, CPU, procesos de navegador y red	Workers de navegador aislados y con concurrencia limitada.
Exploración Crawlee	CPU, RAM, red y almacenamiento de evidencias	Workers de inteligencia separados de la facturación.
Recuperación de documentos	Red, almacenamiento y procesamiento de archivos	Workers documentales independientes o etapas separadas.
Entrega	Red y límites del canal	Workers de entrega con reintentos propios.
8.2 Por qué no basta con los pools del repositorio facturasmxv1
Los máximos de dos procesos Playwright y cinco HTTP del ejemplo son valores locales de esa implementación. No representan una capacidad probada para la plataforma propuesta.

Si se ejecutan cuatro instancias de ese proceso, por ejemplo, cada una podría aplicar sus propios límites. El límite agregado ya no sería dos navegadores y cinco solicitudes HTTP.

La plataforma necesita un scheduler que aplique cuotas compartidas entre trabajadores y que conozca las restricciones de cada proveedor.
8.3 Modelo de concurrencia
El límite efectivo para un trabajo debe ser el menor de los límites aplicables:
\[
C_{\text{efectiva}} =
\min(
C_{\text{global}},
C_{\text{proveedor}},
C_{\text{comercio}},
C_{\text{cuenta}},
C_{\text{sesión}},
C_{\text{recursos}}
)
\]

Donde:
- \(C_{\text{global}}\): capacidad disponible de la plataforma.
- \(C_{\text{proveedor}}\): límite del portal o proveedor.
- \(C_{\text{comercio}}\): límite del comercio.
- \(C_{\text{cuenta}}\): operaciones permitidas por cuenta.
- \(C_{\text{sesión}}\): exclusividad o concurrencia admitida por sesión.
- \(C_{\text{recursos}}\): capacidad real del worker.
El valor debe poder configurarse por conector. No se debe asumir que todos los portales permiten la misma concurrencia.
8.4 Métricas necesarias para dimensionar
Antes de seleccionar número de servidores, memoria y cantidad de navegadores, se deben medir:
- Solicitudes promedio por hora.
- Pico de solicitudes por minuto.
- Porcentaje de comercios que utilizan HTTP frente a navegador.
- Duración media y percentiles de cada conector.
- Tasa de reintentos por proveedor.
- Memoria consumida por navegador y por página.
- Duración de autenticación y renovación de sesión.
- Tamaño promedio de XML y PDF.
- Tiempos de espera y límites de los portales.
- Porcentaje de solicitudes que requieren intervención humana.
La capacidad se debe calcular con pruebas de carga por modalidad y por conector, no a partir de la cifra total de solicitudes.
9. Persistencia, sesiones y seguridad
9.1 Persistencia de operaciones
La cola y el estado transaccional deben sobrevivir a:
- Reinicio de un worker.
- Reinicio del proceso principal.
- Despliegue de una nueva versión.
- Caída temporal de un portal.
- Pérdida de conexión durante una emisión.
- Interrupción de la recuperación de documentos.
La cola debe almacenar referencias a solicitudes y operaciones, no depender de funciones anónimas que solo existen en memoria.

Consecuencia para los repositorios: ni los pools en memoria de facturasmxv1 ni la cola de crawling de Crawlee deben confundirse con el registro transaccional propio.
9.2 Almacenamiento de archivos
Los documentos y evidencias deben tener almacenamiento separado de la memoria temporal de los workers.

Estructura conceptual:
- Original del ticket.
- Datos extraídos.
- Solicitud y estado.
- XML recuperado.
- PDF recuperado.
- Evidencia de ejecución.
- Historial de entrega.
El almacenamiento temporal local puede servir para ejecutar un conector, pero no debe ser la única ubicación de los documentos que se necesitan conservar.
9.3 Sesiones y credenciales
Separar tres conceptos:
1. Credenciales: usuario, contraseña, tokens y claves de acceso.
2. Sesión de portal: cookies, tokens y estado autenticado de una cuenta.
3. Sesión de crawling: estado de una sesión de exploración administrada por Crawlee.
No son intercambiables.

Las credenciales deben almacenarse en un gestor de secretos o mecanismo equivalente; las sesiones persistentes deben cifrarse y limitarse por cuenta y proveedor. Los archivos storageState de Playwright contienen información sensible y no deben tratarse como archivos de configuración públicos.
9.4 Intervención humana
Debe existir una ruta explícita para:
- CAPTCHA o desafío de acceso.
- MFA.
- Sesión caducada que requiere autenticación.
- Ticket con datos insuficientes.
- Rechazo ambiguo del portal.
- Resultado de emisión incierto.
- Discrepancia entre XML y ticket.
La intervención debe quedar registrada y reanudar el trabajo desde el estado correcto. No debe reiniciar la operación completa si ya existe una emisión confirmada.
10. Portal Intelligence: ciclo de vida del mantenimiento de portales
Crawlee JS/TS y Browser Use tienen aquí una función concreta y limitada.
10.1 Alta de un nuevo comercio
1. Registrar comercio, sucursal y evidencia disponible del portal.
2. Crear una ficha de portal en estado DISCOVERY_PENDING.
3. Crawlee inspecciona rutas públicas y flujos permitidos.
4. Si se necesita JavaScript, utilizar PlaywrightCrawler.
5. Guardar capturas, estructura, formularios, recursos y respuestas relevantes.
6. Un técnico revisa la evidencia y determina la modalidad.
7. Si el portal es complejo, Browser Use puede ayudar a explorar la navegación.
8. Se desarrolla un conector HTTP o Playwright explícito.
9. Se ejecutan pruebas controladas.
10. Se registra la versión y se habilita el conector.
10.2 Monitoreo de portales existentes
1. Crawlee visita las rutas de verificación autorizadas.
2. Compara la estructura y respuestas con la última evidencia válida.
3. Detecta cambios de URL, formularios, campos, redirecciones o disponibilidad.
4. Genera una alerta vinculada al conector afectado.
5. El conector se marca como sospechoso o degradado si la evidencia indica un cambio que puede romper la operación.
6. El equipo revisa y actualiza el adaptador.
7. Se ejecutan pruebas de regresión antes de restablecer su estado operativo.
No se debe permitir que Crawlee modifique automáticamente un conector de producción basándose únicamente en diferencias de HTML. Una variación visual no demuestra que cambió el contrato funcional del portal.
10.3 Qué información debe producir Portal Intelligence
Evidencia	Uso posterior
URL y rutas observadas	Identificar puntos de entrada del portal.
Formularios y campos	Mantener el mapeo de datos del conector.
Solicitudes y respuestas de red	Detectar operaciones HTTP disponibles y cambios de contrato.
Redirecciones	Detectar cambios de autenticación o navegación.
Capturas y DOM	Diagnóstico de cambios visuales y estructurales.
Fecha de inspección	Determinar antigüedad de la evidencia.
Versión del portal observada	Relacionar fallos con cambios externos.
Resultado de verificación	Estado de disponibilidad del portal.
La evidencia debe estar asociada a un comercio, proveedor, conector y fecha. De lo contrario, se convierte en un conjunto de capturas sin utilidad operativa.
11. Orden de implementación recomendado
No conviene integrar todos los repositorios al mismo tiempo. El orden debe reducir el riesgo transaccional antes de aumentar la cantidad de automatizaciones.
Etapa	Trabajo	Resultado exigido
1	Definir modelo de solicitud, ticket, comercio, proveedor, conector y receptor.	Entidades persistentes y relaciones verificables.
2	Implementar estados, historial de eventos e idempotencia.	Una solicitud no se pierde ni genera emisiones duplicadas por reintentos.
3	Implementar cola durable y scheduler.	Trabajos recuperables, límites compartidos y concurrencia configurable.
4	Definir el contrato de conectores y Connector Registry.	Incorporar un comercio sin modificar el núcleo transaccional.
5	Integrar un conector HTTP existente como primer caso controlado.	Validar el flujo transaccional sin depender de navegadores.
6	Integrar un conector Playwright con sesión persistente.	Validar aislamiento, autenticación, descargas y recuperación.
7	Implementar Document Store y validador CFDI.	Recuperar y validar XML/PDF de forma independiente.
8	Integrar entrega y reintentos de entrega.	Un fallo de mensajería no repite la facturación.
9	Incorporar Crawlee JS/TS.	Inspección y monitoreo independiente de portales.
10	Incorporar Browser Use como herramienta de diagnóstico, si aporta valor.	Evidencias para construir o reparar conectores.
11	Pruebas de carga, fallos y recuperación.	Capacidad medida y comportamiento transaccional comprobado.
12	Ampliar catálogo de comercios y conectores.	Incorporación progresiva con pruebas y control de versiones.
11.1 Pruebas de aceptación obligatorias
Antes de habilitar un conector en producción debe superar, como mínimo, estas pruebas:
1. Ticket válido que genera CFDI y recupera XML/PDF.
2. Ticket ya facturado.
3. Ticket inválido.
4. Sesión caducada.
5. Portal no disponible.
6. Timeout después de solicitar la emisión.
7. Emisión confirmada con XML no disponible temporalmente.
8. Emisión confirmada con PDF no disponible temporalmente.
9. Caída del worker durante la ejecución.
10. Reinicio del servicio con trabajos pendientes.
11. Recepción duplicada del mismo evento.
12. Dos solicitudes simultáneas que comparten cuenta o sesión.
13. Rechazo del portal con respuesta no reconocida.
14. Entrega fallida con documentos ya recuperados.
15. Cambio de versión del conector y regresión sobre casos conocidos.
Criterio de aprobación: no basta con que el caso normal funcione. Debe demostrarse que los fallos no provocan pérdida de trabajos, facturas duplicadas ni entregas incorrectas.
12. Riesgos técnicos y decisiones pendientes
Riesgo	Consecuencia	Control requerido
Portal cambia su estructura	El conector deja de funcionar.	Monitoreo, versiones y pruebas de regresión.
Sesión compartida entre trabajos	Colisiones, errores de usuario o autenticación.	Aislamiento y cuotas por cuenta.
Reintento de emisión tras timeout	CFDI duplicado.	Estado ISSUE_UNKNOWN y consulta previa.
Cola en memoria	Pérdida de trabajos.	Cola durable y recuperación.
Límite local por instancia	Saturación del proveedor.	Scheduler con cuotas compartidas.
Automatización basada en IA en producción	Acciones impredecibles.	Conectores deterministas y validaciones explícitas.
Credenciales o cookies expuestas	Acceso no autorizado a cuentas.	Gestor de secretos, cifrado y rotación.
PDF o XML incorrecto	Entrega de documentación equivocada.	Validación de UUID y datos fiscales.
Dependencia de un canal	Interrupción de entrada o entrega.	Separar canal y motor de facturación.
Conector sin mecanismo de consulta	Resultado de emisión incierto.	Política conservadora e intervención humana.
Decisiones que aún no se pueden cerrar
Hay información necesaria que no está demostrada por los repositorios revisados:
- La tecnología y versión de Node.js que ejecutará el proyecto definitivo.
- El volumen máximo por minuto y la distribución real de las 10,000 solicitudes.
- Los límites de concurrencia de cada proveedor de facturación.
- La cantidad de cuentas y sesiones que requiere cada comercio.
- La política de retención de tickets, XML, PDF y evidencias.
- El mecanismo de almacenamiento y cola durable que se seleccionará.
- El mecanismo de consulta de emisión disponible en cada portal.
- La proporción real de conectores HTTP frente a Playwright.
No voy a inventar esas decisiones. Son datos de diseño que deben resolverse mediante inspección del proyecto y pruebas de los proveedores.
13. Conclusión técnica
La arquitectura que recomiendo no consiste en instalar seis repositorios y conectarlos entre sí. Consiste en aprovechar cada uno para una responsabilidad delimitada:
- Playwright ejecuta las operaciones web deterministas.
- Crawlee JS/TS explora y monitorea los portales para mantener actualizados los conectores.
- Browser Use ayuda a investigar flujos desconocidos, sin autoridad transaccional.
- Crawlee Python queda fuera de la primera implementación para no duplicar infraestructura.
- whatsapp-facturador-cfdi aporta patrones y módulos candidatos que deben auditarse antes de reutilizar.
- facturasmxv1 aporta ejemplos concretos de conectores HTTP y Playwright, además de patrones de enrutamiento que deben rediseñarse para una ejecución durable.
La parte que realmente determina si el sistema puede operar a escala no es el navegador ni el crawler. Es la combinación de persistencia transaccional, idempotencia, resolución de conectores, scheduler distribuido, recuperación documental y control de estados.

Sin esas piezas, una plataforma puede funcionar correctamente en demostraciones y aun así fallar cuando recibe solicitudes simultáneas, pierde una sesión o se interrumpe después de que el portal ya emitió el CFDI.
14. Alcance de la revisión y referencias
Para mantener la trazabilidad, separo los archivos y fuentes que se consultaron de las partes que todavía requieren auditoría.

Código consultado de facturasmxv1:
- server.js
- src/facturaQueue.js
- src/facturaRouter.js
- src/portales/petro7.js
- src/portales/oxxogas.js
- README.md
Código consultado de whatsapp-facturador-cfdi:
- README.md
- package.json
- src/index.ts
- Listado de src/, incluidas las carpetas connectors, services, storage y whatsapp.
Fuentes técnicas de los frameworks:
- Microsoft Playwright — automatización, contextos, descargas y trazas. 
  GitHub
- Apify Crawlee JS/TS — crawling HTTP y navegador, colas y almacenamiento. 
  GitHub+2
- Apify Crawlee Python — implementación alternativa en Python. 
  GitHub+1
- Browser Use — agente de automatización de navegador. 
  GitHub
Límite de esta entrega: es un documento de arquitectura y selección técnica basado en las fuentes y archivos indicados. No es una auditoría completa de los seis repositorios, una prueba de carga ni una certificación de que los conectores funcionan actualmente en producción.

El siguiente trabajo que tiene sentido es contrastar esta arquitectura con el código del proyecto que se va a construir: identificar qué módulos ya existen, cuáles cumplen estas responsabilidades, cuáles deben sustituirse y cuáles faltan. No tendría sentido empezar a programar una segunda cola, un segundo router o un segundo administrador de sesiones sin comprobar primero el código existente.