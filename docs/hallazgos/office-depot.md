# Hallazgos — Portal de facturación Office Depot México

**Corridas:** 30–31 dic 2026, `npm run test:office-depot` (diagnóstico interactivo, sin emisión de CFDI).
**Evidencia completa:** `data/evidencia/office-depot/<marca-de-tiempo>/` en la máquina del operador (diagnostico.jsonl, capturas, resumen.json). No se versiona (contiene datos personales).

## Qué sabemos del portal (confirmado en corridas)

| Elemento | Evidencia |
|---|---|
| Tecnología | SPA Angular (`main-CEM6SIKL.js`), Angular Material; config pública en `GET /assets/config/officeProdActual.json` (HTTP 200) |
| Validación de ticket | `POST /facturacion-emision/invorch/invoicingOrch/validateItu` |
| Identificador del ticket | **ITU** (mismo concepto que el folio largo de 7-Eleven) |
| Errores de negocio | **HTTP 200 con el error en el cuerpo/UI**: éxito y rechazo (`FES002`) ambos llegaron con 200 → el resultado se decide por el cuerpo |
| Código FES002 | "ITU NO DISPONIBLE, ESTE ITU ESTA SIENDO UTILIZADO, INTENTE EN MEDIA HORA" → un ITU en uso bloquea nuevas sesiones ~30 min; **el bloqueo expira** (el mismo ITU validó bien 73 min después) |
| Flujo (confirmado) | Pantalla de ITU → `validateItu` **sin CAPTCHA** (`captchaToken: null`) → formulario fiscal (RFC, razón social, CP, régimen, uso CFDI, correo) |
| CAPTCHA | No requerido en la validación del ticket; si existe, estaría en la emisión — por confirmar en la corrida completa |
| Campos del formulario (Angular) | `formcontrolname`: `rfc`, `businessName`, `zipCode`, `fiscalRegime` (dropdown), `cfdiUse` (dropdown), `email` |
| Telemetría | GA / DoubleClick / Clarity / stape.io / epyc.app — filtrada por dominio en el clasificador (21 llamadas omitidas en la 2.ª corrida, 4 del portal registradas) |

## Esquema confirmado de `validateItu` (2.ª corrida, 31-dic-2026)

```json
POST /facturacion-emision/invorch/invoicingOrch/validateItu
{
  "amount": 93,
  "auxBillingId": 0,
  "billingId": 0,
  "company": "OD",
  "itu": "…(enmascarado en logs)",
  "listItus": [],
  "series": [],
  "totalItus": 0,
  "typeOrder": "1",
  "xstore": "",
  "captchaToken": null
}
```

- `amount` = total del ticket; `company` = "OD"; `itu` = código del ticket.
- `captchaToken: null` en validación aceptada → la validación no requiere CAPTCHA.

## Implicaciones para el conector

1. **Exclusividad por ticket en el propio portal**: FES002 confirma que el portal bloquea un ITU en uso durante ~30 min. El conector debe clasificar FES002 como **transitorio-con-espera** (no reintento inmediato; respetar el bloqueo). Es la versión real del caso 9 de la suite: una sesión muerta deja el ITU tomado y la reanudación debe esperar al vencimiento.
2. **HTTP 200 ≠ éxito**: validar el resultado leyendo el cuerpo (código `FES0xx`), no el status.
3. **La validación no lleva CAPTCHA**: la modalidad podría ser más automatizable de lo previsto. Falta ver la emisión: si tampoco exige CAPTCHA, el conector puede ser casi íntegro de navegador (o incluso HTTP); si lo exige, queda el paso humano asistido (`AWAITING_HUMAN`). Decidir SOLO con la evidencia de la corrida completa.
4. **El bloqueo de 30 min también limita las corridas de diagnóstico**: cada sesión toma el ITU — no repetir corridas seguidas con el mismo ticket.

## Llenado del formulario — estado

| Campo | Resultado 2.ª corrida | Nota |
|---|---|---|
| RFC | ✅ capturado | El portal puede validar el RFC contra el SAT |
| Razón social | ⚠️ faltó en el JSON del operador | Persona física → nombre completo; con RFC validado, el portal podría autocompletarlo |
| Código postal | ✅ capturado | |
| Régimen fiscal | ❌ opción "605" no encontrada | El texto de las opciones no empieza con el código, o el catálogo se filtra por RFC. El llenador ahora empareja por código en cualquier posición y, si falla, **lista las opciones visibles + captura** |
| Uso CFDI | ❌ opción "G03" no encontrada | Ídem; la próxima corrida mostrará el catálogo real |
| Correo | ✅ capturado | |

**Importante:** el régimen del JSON debe coincidir con el registrado en la **Constancia de Situación Fiscal** del RFC (si la constancia dice 612, pedir 605 puede no existir en el catálogo del portal).

## Pendiente para la corrida completa (con emisión real, clic humano)

- Endpoint de **emisión** + cuerpo + respuesta con **UUID** — la evidencia que falta del ciclo.
- Catálogos de régimen/uso CFDI (el llenador corregido los listará si vuelven a fallar).
- Censo de campos de la pantalla inicial (el diagnóstico ahora lo registra: revela el selector del campo ITU para automatizar su llenado).
- Entrega: ¿el CFDI llega por correo además de la descarga? (activaría la modalidad `emailInbound`).
- CAPTCHA en emisión: presente o no.

## Estado del ticket usado

Ticket del 19-dic-2026 ($93.00, 2 artículos): validado correctamente en la 2.ª corrida (formulario desplegado). Se puede facturar hasta el 31-ene-2027. Cada corrida de diagnóstico toma el ITU ~30 min.
