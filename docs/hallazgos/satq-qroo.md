# Hallazgos — Portal CFDI del SAT estatal Quintana Roo (satq.qroo.gob.mx/cfdi)

**Demanda:** portales del gobierno de México (respuesta del operador, 02-ene-2027).
**Estado:** SIN MAPA — el acceso desde la nube está bloqueado.

## Reconocimiento (02-ene-2027, desde el sandbox)

El WAF institucional (SEFIPLAN Quintana Roo, "Sistema de Protección de
Infraestructura Tecnológica") responde **"ACCESO BLOQUEADO"** a IPs de
datacenter (identificador de ataque 20000008). No se puede reconstruir el
flujo desde esta red: es un bloqueo deliberado contra tráfico no residencial.

## Cómo mapearlo (desde la red local del operador)

1. Crea `data/portal-test.json`:
   `{ "portalUrl": "https://satq.qroo.gob.mx/cfdi/", "nota": "SAT QRoo — gobierno, demanda real" }`
2. `npm run test:observador` y opera el portal con un folio real de un
   servicio estatal (predial, derechos, tenencia…).
3. La evidencia (llamadas + formulario + capturas) definirá la modalidad
   del conector, igual que con Soltec.

## Notas previas

- Los portales gubernamentales suelen exigir datos del contribuyente y a
  veces CAPTCHA; si aparece CAPTCHA, la política de la plataforma es
  intervención humana asistida (AWAITING_HUMAN), nunca evasión.
- Al ser emisor = gobierno estatal, el RFC emisor esperado queda en el
  descriptor al confirmarlo con el primer CFDI real (validación documental
  por emisorRfc ya soportada).
- La misma receta aplica a otros portales estatales que pidan los usuarios.
