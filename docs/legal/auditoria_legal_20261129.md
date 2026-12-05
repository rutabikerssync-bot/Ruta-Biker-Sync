# Auditoría legal — Ruta Biker Sync (Android, web pública, backend y Google Play)

**Fecha:** 2026-11-29  
**Alcance:** app Android, landing/MVP de “Rodadas Abiertas”, backend Fastify/PostgreSQL y cumplimiento de Google Play.  
**Metodología:** solo lectura. Se revisaron archivos del repositorio, páginas públicas en producción y textos oficiales de Google Play, LOPNNA, RGPD y COPPA. **No se modificó código, no se hizo commit ni push.**  
**Estado del repositorio observado:** `HEAD = d9c6bee`; existen archivos no rastreados previos en `docs/analysis/**`, `docs/audit/**` y `docs/evidence/**`, ajenos a esta auditoría.  
**Limitación material:** no hay acceso a Play Console, por lo que **no se puede afirmar** qué audiencia, clasificación IARC ni Data Safety están realmente enviadas. Todo lo que depende de Console se marca **pendiente de revisión legal** o “no verificado en Console”.

> **Conclusión ejecutiva:** no se puede declarar cumplimiento. El proyecto **no tiene implementada una prohibición de menores**, la política pública **admite** la participación de menores con supervisión, y los borradores de Play Console apuntan a una audiencia **13+ / `Teen`**, con chat, PTT, ubicación precisa y contenido generado por usuarios. La decisión de audiencia (18+ vs. mixta) debe tomarse antes de publicar y debe reflejarse de forma coherente en app, web, backend y Console.

---

## 1. Tabla de hallazgos

| Área | Hallazgo | Riesgo | Referencia legal | Acción |
|---|---|---|---|---|
| Prohibición de menores | No existe checkbox “Soy mayor de edad”, pantalla de verificación de edad ni campo `birth_date`/`age` en `users`. `WelcomeAuthScreen.kt:100-112,337-345`; `ProfileSetupScreen.kt:91-95`; `app.ts:185-193,784-789`; `0001_init.sql:10-24`. | **Alto** | Google Play Families, *Target Audience and Content* y *Social Apps & Features* (answer/17122218); LOPNNA arts. 78 y 79; GDPR art. 8 | P0: definir audiencia 18+ e implementar gate + rechazo backend; P1: campo de edad y auditoría |
| Prohibición de menores | Los Términos embebidos en la app no prohíben menores; el único “Prohibición” es de membresías cruzadas. `LegalTermsDialog.kt:282-309`; `terms.html:30-57`. | **Alto** | Play UGC, answer/9876937 (“requires users accept terms… defines objectionable content”); Families answer/17122218 | P0: incluir cláusula expresa de mayoría de edad y consecuencias |
| Prohibición de menores | La política web **permite** menores con supervisión de un adulto: “la participación en clubes y rodadas con menores requiere la supervisión de un adulto responsable”. `privacy.html:59-62`. | **Alto** | GDPR art. 8; COPPA (FTC, *Six-Step Compliance Plan*); LOPNNA art. 79(b) | P0: corregir redacción o, si se permite 13+, crear mecanismo parental verificable |
| Prohibición de menores | El formulario público de unión a rodada solo exige nombre, moto, canal de contacto y aceptación de políticas; no edad ni consentimiento parental. `publicRidesPage.ts:248-261`; `app.ts:300-307`. | **Alto** | GDPR art. 8; COPPA; LOPNNA arts. 75, 78, 79 | P0/P1: incorporar declaración de mayoría de edad y validación backend |
| Google Play Familias | Borradores no enviados declaran “Adultos y mayores de 13 años con supervisión” y proponen `Teen` (12+); no hay evidencia de envío en Console. `iarc.md:3,20,24`; `iarc_answers.md:3,21,25,33`; `readiness_final.md:23`. | **Alto** | Families answer/17122218, *Play Console answers* y *Misrepresentation* | P0: alinear Console con la audiencia real decidida; no enviar 13+ si la app será 18+ |
| Google Play Familias | Existen social features (chat/PTT, clubes, RSVP) y UGC. Sí hay un reporte técnico/soporte funcional (`SupportScreen.kt:252-267` → `app.ts:1437-1488`), pero **el botón “Enviar Reporte” de abuso no envía nada**: `LiveMapScreen.kt:2415-2425` solo escribe `actionFeedback`; el flujo real (`Phase1ViewModel.kt:1698-1716`) no tiene llamadas desde la UI. Tampoco hay bloqueo de usuarios ni filtro de chat/PTT. `strings.xml:194-200`. | **Alto** | Play UGC answer/9876937 y guía answer/12923286 (“report **and block** both users and content”) | P0: cablear el reporte de abuso a la API, añadir bloqueo y plazo de respuesta |
| Google Play Familias | No hay *neutral age screen* ni “adult action” (PIN, fecha de nacimiento, verificación) antes de funciones sociales. `WelcomeAuthScreen.kt:100-112`; `ProfileScreen.kt:1260-1266`. | **Alto** | Families answer/17122218, *Social Apps & Features* / *Adult action*; UGC answer/9876937 | P0: gate 18+ o, si hay menores, control parental verificable |
| Google Play Familias | ¿La app es un “social app” cuyo foco principal es chatear con desconocidos? **Pendiente de revisión legal**: el foco parece ser coordinación de rodadas, pero el join público y el chat/PTT crean interacción con terceros. `publicRidesPage.ts:248-261`; `RULES.md:16-19,123-130`. | **Medio** | Families answer/17122218 (“social apps where the main focus… must not target children”) | P0: dictamen legal; si es social, prohibir audiencia infantil |
| Venezuela / LOPNNA | Chat libre, PTT y nombres/avatares son UGC sin filtro de contenido ni control tutor; la única mención a menores es permisiva. `strings.xml:194-200`; `privacy.html:59-62`. | **Alto** | LOPNNA arts. 75, 79(b)-(c), 91; Families *Legal compliance* | P0/P1: moderación, canal de denuncia y política 18+; revisar art. 78 con abogado local |
| Venezuela / LOPNNA | Ubicación precisa en rodada, SOS y ficha médica se comparten con participantes; no hay verificación de edad ni consentimiento parental. `data_safety_form.md:13-19`; `RULES.md:141-146`; `strings.xml:191-193`. | **Medio-Alto** | LOPNNA art. 79(b); GDPR art. 8; Play User Data answer/10144311 | P0: excluir menores o reforzar consentimiento; P1: revisar minimización |
| Privacidad / Data Safety | Data Safety está preparada pero **no enviada**; declara ubicación precisa, salud, voz, FCM, claves y compras. `data_safety_form.md:3,11-23`; `readiness_final.md:23`. | **Alto** | Play Data safety answer/10787469; User Data answer/10144311 | P0: enviar formulario exacto y coherente con `privacy.html` |
| Privacidad / Data Safety | La política en la app es texto embebido, sin URL web; Play exige política accesible **en la app** y enlace en Console. `LegalTermsDialog.kt:313-345`; `ProfileScreen.kt:1260-1266`; no se encontró URL en `android/**`. | **Medio** | Play User Data, *Privacy Policy* (“link or text within the app”) | P1: mantener texto y añadir/enlazar la versión web y su fecha |
| Web | Las 3 páginas legales existen y devuelven 200 en producción; footer, sitemap y contacto presentes; sin cookies ni analytics detectados. `index.html:583-586`; `sitemap.xml:14,19,24`; `privacy.html:27,54-56`; `app.ts:628-647`. | **Bajo** | GDPR arts. 13 y 17; Play account deletion answer/13327111 | P2: verificar periódicamente enlaces y vigencia de la política |
| Web / borrado | La web ofrece canal por correo, sin formulario automático; la app expone `DELETE /v1/users/me`. `account-deletion.html:32,37,52-53`; `ClubApiClient.kt:685-686`; `app.ts:4560-4596`. | **Medio** | Play account deletion answer/13327111 (correo permitido; también requiere ruta in-app) | P1: verificar en Console el campo de URL y la ruta in-app visible |

**Leyenda de riesgo:** Alto = puede impedir publicación o generar responsabilidad legal; Medio = requiere corrección antes de escalar; Bajo = buen estado con seguimiento.

---

## 2. Prohibición de menores: evidencia y clasificación

### 2.1 Lo que NO existe

- **Checkbox “Soy mayor de edad”: NO ENCONTRADO** tras buscar en `android/app/src/main/java/**`, `android/app/src/main/res/**`, `backend/src/**` y `backend/public/**` (0 coincidencias para `soy mayor de edad`, `mayor de edad`, `age gate`, `date of birth`, `underage`, `18 años`).
- **Pantalla de verificación de edad: NO ENCONTRADA.** El acceso acepta:
  - Google Account Picker: `WelcomeAuthScreen.kt:100-112`;
  - correo manual validado solo por formato: `WelcomeAuthScreen.kt:337-345`;
  - cuentas de prueba en un toque: `WelcomeAuthScreen.kt:366-386`.
- **Perfil obligatorio sin edad:** `ProfileSetupScreen.kt:91-95` valida alias, moto, contacto de emergencia y teléfono; ningún campo de edad.
- **Backend sin edad:** `LoginBodySchema` en `app.ts:185-193` y `INSERT INTO users` en `app.ts:784-789`; la tabla `users` en `0001_init.sql:10-24` no tiene `birth_date`, `age`, `is_adult` ni equivalente. Ninguna migración posterior añade esas columnas.
- **Consentimientos sin tipo de edad:** `app.ts:335-340` y `0001_init.sql:217-227` solo admiten `membership`, `location`, `emergency_package`, `notifications`, `terms`.
- **Términos de la app sin prohibición:** `LegalTermsDialog.kt:282-309` trata registro, membresías, invitaciones y responsabilidad vial; la única “Prohibición” es de membresías cruzadas. El diálogo es informativo: `ProfileScreen.kt:1260-1266` lo abre con `showAcceptButton = false`; el botón de aceptación en `LegalTermsDialog.kt:211-225` no se ejercita en `android/app/src/main/java`.

### 2.2 Lo que SÍ existe, pero es permisivo

`backend/public/privacy.html:59-62`:

> “La app no está diseñada para recopilar datos de menores de 13 años; la participación en clubes y rodadas con menores requiere la supervisión de un adulto responsable y el cumplimiento de las reglas del club.”

Esto es **explícito** en la web, pero **no prohíbe** a menores: autoriza su participación con supervisión. Además, solo cubre “menores de 13 años” y deja sin régimen a 13–17 años.

`backend/src/lib/publicRidesPage.ts:248-261` permite a cualquier persona unirse a una rodada pública con nombre, moto, canal de contacto y un checkbox de políticas; **no hay edad ni consentimiento de tutor**. El backend exige `acceptTerms: true` en `app.ts:300-307`, sin control de edad.

### 2.3 Clasificación solicitada

| Afirmación | Clasificación | Evidencia |
|---|---|---|
| Prohibición explícita de menores en la app | **NO** | `LegalTermsDialog.kt:282-309`; `strings.xml` (3 idiomas, sin coincidencias) |
| Verificación de mayoría de edad | **NO / verificable por ausencia** | `WelcomeAuthScreen.kt:100-112,337-345`; `ProfileSetupScreen.kt:91-95`; `app.ts:185-193`; `0001_init.sql:10-24` |
| Mención explícita en la web | **SÍ, permisiva** | `privacy.html:59-62` |
| Intención comercial declarada | **Implícita / borrador no enviado** | `iarc.md:3,20`; `iarc_answers.md:21,33` |
| Consentimiento de términos | **Sí, pero implícito en el cliente** | backend obliga en `app.ts:765-770,797-801`; el cliente envía `true` fijo en `ClubApiClient.kt:188,225-233` |

> **Pendiente de revisión legal:** si se decide admitir 13–17 años, dónde está el límite aplicable en cada país (GDPR art. 8 permite 13–16 según Estado miembro; LOPNNA no fija aquí una edad digital equivalente) y si “supervisión de un adulto” sin verificación satisface las exigencias de Play Families. La recomendación de seguridad vial y coherencia con el producto es **18+**.

---

## 3. Google Play Familias

### 3.1 Audiencia declarada en el repositorio

- `docs/play_store/iarc.md:3` — **BORRADOR… NO enviado.**
- `docs/play_store/iarc.md:20` — “Adultos y mayores de 13 años con supervisión de adulto responsable en clubes con menores”.
- `docs/play_store/iarc.md:24` — propuesta de clasificación `Teen` (12+).
- `docs/play_store/iarc_answers.md:21,25,33` — misma audiencia y clasificación propuesta; instrucción de marcar “adultos y mayores de 13 con supervisión” en *Target audience*.
- `docs/play_store/readiness_final.md:23` — cuenta/Data Safety/IARC/ficha/prueba cerrada: **PENDIENTE, no se abrió la cuenta ni se envió formulario**.

Google Play advierte que, **independientemente de lo declarado**, el uso de imágenes y terminología que parezca dirigida a niños puede afectar la evaluación, y que la declaración incorrecta puede causar eliminación o suspensión (Families, answer/17122218, *Target Audience and Content* / *Misrepresentation*). En el repo existe lenguaje familiar en `RULES.md:155` (“Club familiar”), aunque está en documentación interna, no en la ficha pública; conviene revisar capturas y textos de la ficha antes de enviar.

### 3.2 Funciones sociales y UGC

- Chat/PTT y interacción social: `docs/play_store/iarc_answers.md:16-17`; `RULES.md:16-19,123-130`; `strings.xml:191-200`.
- Publicación pública y solicitudes de unión: `publicRidesPage.ts:248-261`; `app.ts:300-307`.
- Moderación documentada: `RULES.md:123-130` (reporte, silencio local, sanciones, escalado a soporte); `strings.xml:194-200` expone “Reportar Rider”, “Silenciar Localmente” y “Des-silenciar”.

La política de UGC de Google Play exige: (a) términos aceptados antes de crear UGC, (b) definición de contenido objetable, (c) sistema **in-app de reporte y bloqueo** de usuarios y contenido, y acción oportuna; para interacción 1:1, bloqueo de usuarios; para UGC público, reporte de usuarios y contenido **y** bloqueo (answer/9876937; guía answer/12923286). **No se encontró en los recursos de la app una cadena ni función de “bloquear usuario” diferenciada del silencio local** (`strings.xml:194-200`); la evidencia de backend/UI detallada se presenta en el §3.3.

Si la app incluyera menores en la audiencia, Families exigiría recordatorio de seguridad en línea, acción de un adulto antes de intercambiar información personal y gestión parental de funciones sociales (answer/17122218, *Social Apps & Features*). **No hay evidencia de ninguno de estos mecanismos** (`WelcomeAuthScreen.kt:100-112`; `ProfileScreen.kt:1260-1266`; `RULES.md:141-146`).

### 3.3 Evidencia de moderación en código

| Mecanismo | Archivo:línea | Qué cubre | Qué NO cubre |
|---|---|---|---|
| Entrada de UI al diálogo de reporte | `LiveMapScreen.kt:2324-2341` | Botón “Reportar” que abre el diálogo | No envía el reporte por sí mismo |
| Confirmación del diálogo | `LiveMapScreen.kt:2415-2425` | Motivos y mensaje “🛡️ Reporte enviado a la Mesa Directiva…” | **Solo asigna `actionFeedback`; no llama a ningún repositorio/API** |
| Flujo real de reporte (sin llamadas desde UI) | `Phase1ViewModel.kt:1698-1716`; `ClubRepository.kt:222-244`; `ClubApiClient.kt:689-703` | Existe `fileReport → fileModerationReport → createModerationReport` y `POST /v1/groups/:id/reports` | `fileReport(` aparece solo en su declaración (`Phase1ViewModel.kt:1698`): **NO ENCONTRADO call site en `android/app/src/main/java`**; además `ClubRepository.kt:243` ignora el `Result` de la API, por lo que un fallo sería silencioso |
| Reporte técnico/soporte (sí funciona, pero no es de abuso) | `SupportScreen.kt:71,252-267`; `ProfileScreen.kt:274-279,1197`; `app.ts:1437-1455,1474-1488,1490-1505`; `0014_profile_enrichment.sql:26-38` | Envío real a `POST /v1/support/report` con asunto, mensaje y screenshot; consulta en `GET /v1/support/reports` y bandeja admin | No cubre reporte de abuso, usuario ni contenido; no sustituye el requisito de Play UGC |
| Moderación de contenido/chat/PTT | **NO ENCONTRADO** (grep `profanity|censor|filter|moderate` en `core/mesh/text/**`, `feature/mesh/**`, `core/transport/**` y backend) | — | Sin filtro de palabras ni revisión de mensajes; Play UGC exige acción sobre contenido objetable |
| Backend de reportes | `app.ts:3585,3617,3640,3671,3703`; `0001_init.sql:231-242`; `app.ts:397-407` | Crear, listar y resolver reportes; estados y resolución (`warning`, `muted`, `ride_removed`, `group_removed`, `platform_suspended`) | No define plazo de atención; no sustituye bloqueo del usuario |
| Moderación de plataforma | `app.ts:6136-6174`; `backend/src/lib/admin.ts:664-682` | Bandeja admin y suspensión de usuario (`UPDATE users SET status = 'suspended'`) | Solo alcanza al administrador; no es una función de bloqueo para el usuario |
| Silencio local | `LiveMapScreen.kt:2273-2318`; `strings.xml:195-196`; `RULES.md:126` | `toggleMuteSender` por `shortId`, “Silenciar”/“Activar” | No equivale a bloqueo de usuario ni oculta el contenido reportado |
| Etiquetas de moderación | `strings.xml:194-200` | “Reportar Rider”, motivos “Insultos o abuso”, “Acoso”, “Conducta peligrosa”, “Otro” | **NO ENCONTRADA** etiqueta/código de “Bloquear usuario” en `android/app/src/main/java` ni en `res/values*/strings.xml` |
| Reglas de convivencia y sanciones | `RULES.md:123-130` | Reporte a líderes, `moderation_reports`, sanciones, escalado a soporte | No tipifica “contenido objetable” en términos aceptables por Play ni plazo de respuesta |
| Resolución de líderes | `RULES.md:132-139` | Mayoría y auditoría de decisiones sensibles | No sustituye moderación de contenido ni control parental |
| Consentimientos granulares | `RULES.md:141-146`; `app.ts:3750-3813` | Ubicación, paquete de emergencia, notificaciones, borrado | No incluye edad ni aprobación de tutor |

> **Hallazgo P0:** la app muestra al usuario que el reporte fue enviado (`LiveMapScreen.kt:2420`) cuando en realidad no se envía. Google Play exige un sistema **in-app funcional** de reporte y bloqueo (answer/9876937; guía answer/12923286), por lo que este comportamiento debe corregirse antes de publicar.

> **Pendiente de revisión legal:** calificación de la app como “social app” en el sentido estricto de Families. El propósito principal observable es coordinar rodadas de motociclismo, pero existen chat/PTT entre miembros y un formulario público de contacto con el capitán. Mientras no se dictamine lo contrario, la postura prudente es **no incluir niños ni adolescentes** y mantener la ficha/audiencia en 18+.

---

## 4. Venezuela / LOPNNA

### 4.1 Marco aplicable citado

- **LOPNNA art. 75** — los soportes dirigidos a niños, niñas y adolescentes no pueden contener información que promueva violencia, armas, tabaco, alcohol, estupefacientes o psicotrópicos. Fuente: `https://www.ley.com.ve/lopnna/lopnna-articulo-75-informaciones-e-imagenes-prohibidas-en-medios-dirigidos-a-ninos-ninas-y-adolescentes`.
- **LOPNNA art. 78** — quienes vendan, permuten o alquilen videos, juegos o cualesquiera multimedia deben cumplir regulaciones sobre la **edad requerida** para uso, acceso, alquiler y compra. Fuente: `https://www.ley.com.ve/lopnna/lopnna-articulo-78-prevencion-contra-juegos-computarizados-y-electronicos-nocivos`.
- **LOPNNA art. 79** — prohíbe, entre otros: (b) vender o facilitar de cualquier forma a niños, niñas y adolescentes información y datos en redes que sean pornográficos, hagan apología de la violencia o delito, promuevan sustancias o atenten contra su integridad o salud mental o moral; (c) difundir mensajes que inciten al odio, discriminación o irrespeto a la dignidad. Fuente: `https://www.ley.com.ve/lopnna/lopnna-articulo-79-prohibiciones-para-la-proteccion-de-los-derechos-de-informacion-y-a-un-entorno-sano`.
- **LOPNNA art. 91** — derecho/deber de denunciar amenazas o violaciones de derechos de niños, niñas y adolescentes ante autoridades competentes (texto resumido en el índice oficial de ley.com.ve).

### 4.2 Riesgos concretos del proyecto

1. **Chat libre, PTT y UGC sin filtro ni control parental.** `strings.xml:194-200`, `RULES.md:123-130`. **NO ENCONTRADO** filtro de palabras, moderación de mensajes ni bloqueo preventivo (búsqueda de `profanity|censor|filter|moderate` en `core/mesh/text/**`, `feature/mesh/**`, `core/transport/**` y backend). El único reporte que sí llega al backend es el técnico/soporte (`SupportScreen.kt:252-267`), no el de abuso. Frente al art. 79(b)-(c), el riesgo no es solo el contenido propio (que es limpio, según `iarc.md:11-17`), sino el contenido de terceros en canales abiertos.
2. **Contacto con desconocidos.** El formulario público publica un canal de contacto para el capitán y acepta datos sin verificación de edad (`publicRidesPage.ts:248-261`); el art. 79(b) se refiere expresamente a “información y datos en redes”.
3. **Ubicación y SOS.** `data_safety_form.md:13-19` declara ubicación aproximada y precisa durante la rodada, ficha médica y clips PTT; `RULES.md:141-146` regula consentimientos por grupo, sin distinción por edad. Un menor con acceso a estas funciones incrementa el riesgo sobre su integridad (art. 79(b)).
4. **Sin canal de denuncia específico para menores.** Existe reporte de rider a líderes (`RULES.md:124-128`), pero no se encontró un flujo de escalamiento a autoridades ni a un responsable legal designado, como sugiere el art. 91. `privacy.html:27` da un correo de soporte general.

> **Pendiente de revisión legal:** (i) si el art. 78 resulta aplicable a la distribución de una app móvil en Venezuela y qué regulación de edad sería la exigible; (ii) si la “supervisión de un adulto responsable” de `privacy.html:59-62` puede considerarse suficiente frente a los arts. 75 y 79 para una app con UGC y geolocalización; (iii) responsabilidad del operador por UGC de terceros. Debe dictaminarlo abogado venezolano.

---

## 5. Privacidad, Data Safety y web

### 5.1 Páginas web verificadas

**Verificación HTTP en vivo (2026-11-29, solo lectura):**

| URL | Resultado |
|---|---|
| `https://ruta-biker-sync.onrender.com/` | 200 |
| `https://ruta-biker-sync.onrender.com/rodadas` | 200 |
| `https://ruta-biker-sync.onrender.com/privacy.html` | 200 |
| `https://ruta-biker-sync.onrender.com/terms.html` | 200 |
| `https://ruta-biker-sync.onrender.com/account-deletion.html` | 200 |

Las tres páginas legales devuelven `Content-Type: text/html`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff` y **no `Set-Cookie`**. `robots.txt:3-5` desaconseja `/admin`, `/admin/` y `/v1/`; `sitemap.xml:14,19,24` incluye las tres páginas.

| Documento | Archivo:línea | Contenido |
|---|---|---|
| Privacidad | `privacy.html:27` | Fecha 2026-11-27, package y contacto `soporte@rutabikersync.com` |
| Privacidad | `privacy.html:54-56` | Derechos RGPD/LGPD/CCPA, exportación, borrado/anonimización |
| Privacidad | `privacy.html:59-62` | Seguridad y menores (redacción permisiva, ver §2.2) |
| Términos | `terms.html:26` | Fecha y contacto |
| Términos | `terms.html:37` | Rodadas web organizadas por clubes; Ruta Biker Sync es plataforma tecnológica |
| Términos | `terms.html:57` | Exportación y eliminación desde perfil o correo |
| Eliminación | `account-deletion.html:27,32,37,43-47,52-53` | Ruta en app, confirmación en dos pasos, canal por correo, efectos y plazo |
| Footer web | `index.html:573,583-586,595` | Enlaces a `/rodadas`, privacidad, términos, RGPD y eliminación |

### 5.2 Datos y consentimientos

- El backend expone `GET /v1/users/me` (`app.ts:1019`), exportación (`app.ts:4497,4548-4557`), borrado con revocación de consentimientos/tokens y anonimización (`app.ts:4560-4596`) y consentimientos granulares (`app.ts:3750-3813`; `app.ts:335-340`).
- El cliente invoca esos endpoints en `ClubApiClient.kt:642-643,658,661-663,685-686`.
- `data_safety_form.md:11-23` declara ubicación aproximada y precisa, perfil, correo, claves públicas, ficha médica, voz PTT, fotos/documentos, token FCM y suscripción; sin anuncios. Está **preparado pero no enviado** (`data_safety_form.md:3`, `readiness_final.md:23`).
- Google Play exige que el formulario sea completo y exacto, incluidos SDK de terceros, y coherente con la política de privacidad (answer/10787469; answer/10144311, *Data safety section*). **Debe enviarse antes de publicar.**
- La política dentro de la app es texto embebido (`LegalTermsDialog.kt:313-345`) y el botón de Ajustes abre ese diálogo (`ProfileScreen.kt:1171,1260-1266`). La política de Play admite “link or text within the app” (answer/10144311, *Privacy Policy*), pero **también exige el enlace en el campo designado de Play Console**, no verificado aquí.
- No se encontró banner de cookies, `gtag`, `googletagmanager` ni `ads` en `backend/public/**`. Las coincidencias de `firebase` son enlaces de Firebase App Distribution (`index.html:381,392-393,496,512,520,534-535`). Riesgo bajo mientras no se añada analítica; si se añade, requerirá base legal y aviso (GDPR y normativa de cookies, **pendiente de revisión legal**).

### 5.3 Account deletion

Play exige ruta in-app y recurso web (answer/13327111; answer/10144311, *Account Deletion Requirement*). La app expone la acción en Ajustes (`strings.xml:190`; `ClubApiClient.kt:685-686`) y la web ofrece correo de solicitud (`account-deletion.html:32,37`). La política permite expresamente “a customer service email or a form” siempre que el enlace sea funcional y visible. **Pendiente de revisión legal:** comprobar que la ruta in-app esté visible en la build publicada y que la URL del formulario esté cargada en Console (el borrador `data_safety_form.md:53` ya lo advierte).

---

## 6. Recomendaciones priorizadas

### P0 — antes de cualquier publicación o ampliación de audiencia

1. **Decidir la audiencia con criterio legal.** Dado el uso de motocicletas, chat/PTT, ubicación y datos de salud, la opción coherente es **18+**. Si se decide incluir menores, debe haber dictamen de abogado venezolano y cumplimiento completo de Families (pantalla neutra, acción de adulto, controles parentales, sin ubicación precisa para niños, SDK aprobados).
2. **Prohibición explícita de menores** en Términos y Política (app y web) y cláusula de consecuencias; corregir `privacy.html:59-62`, que hoy dice lo contrario. Actualizar `LegalTermsDialog.kt:282-309` y `terms.html:30-57`.
3. **Gate de edad verificable**: declaración de mayoría de edad en registro y en el join público (`publicRidesPage.ts:248-261`), campo en `users` y rechazo backend en `app.ts:185-193,784-789`; registrar consentimiento/versionado. No basta con el `true` fijo de `ClubApiClient.kt:188`.
4. **Play Console**: enviar *Target audience* acorde, IARC coherente (no `Teen` 12+ si es 18+) y Data Safety completa (`data_safety_form.md:11-23`), con enlace de privacidad y URL de eliminación. Corregir `iarc.md:20` e `iarc_answers.md:21,33` antes de copiarlos.
5. **UGC**: cablear “Enviar Reporte” al flujo existente (`LiveMapScreen.kt:2415-2425` → `Phase1ViewModel.kt:1698-1716` → `ClubApiClient.kt:689-703`), dejar de mostrar éxito falso, añadir bloqueo de usuarios diferenciado de “silenciar localmente” (`strings.xml:194-200`), tipificar contenido objetable y definir plazo de atención (`RULES.md:124-128`). El reporte técnico de `SupportScreen.kt:252-267` **no basta** para Play UGC.
6. **Límites de datos para menores**: si se mantiene la participación con supervisión, impedir ubicación precisa, PTT y ficha médica para cuentas menores, y exigir consentimiento verificado del tutor (GDPR art. 8; LOPNNA arts. 75, 78, 79).

### P1 — antes de escalar la distribución

7. Unificar la política embebida en la app con la web e incluir versión/fecha y enlace público (`LegalTermsDialog.kt:313-345`; `privacy.html:27`).
8. Implementar auditoría de decisiones de edad y de reportes, con canal de escalamiento a soporte y, en Venezuela, previsión de denuncia según LOPNNA art. 91.
9. Verificar en la build publicada que “Eliminar Cuenta y Datos” y “Exportar mis Datos” estén visibles, y cargar la URL web en Console (`data_safety_form.md:53`; `account-deletion.html:37`).
10. Revisar terminología de la ficha y capturas por posible señalización de audiencia infantil (Families, *Target Audience and Content*), valorando el “club familiar” de `RULES.md:155`.

### P2 — seguimiento

11. Revisar trimestralmente las políticas de Play y la vigencia de `privacy.html`, `terms.html` y `account-deletion.html`, guardando evidencia en `docs/evidence/**` (sin incluirla en commits de código).
12. Si se incorpora analítica, cookies o SDK publicitario, hacer evaluación de impacto y actualizar Data Safety y el aviso antes de activarlos (hoy **NO ENCONTRADO** en `backend/public/**`).
13. Obtener dictamen formal sobre los puntos marcados **pendiente de revisión legal** en §2.3, §3.3 y §4.2.

---

## 7. Fuentes legales consultadas (acceso 2026-11-29)

- Google Play Families Policies — `https://support.google.com/googleplay/android-developer/answer/17122218?hl=en`
- User-generated Content — `https://support.google.com/googleplay/android-developer/answer/9876937?hl=en`
- Understanding moderation requirements and incidental sexual content in UGC apps — `https://support.google.com/googleplay/android-developer/answer/12923286?hl=en`
- User Data — `https://support.google.com/googleplay/android-developer/answer/10144311?hl=en`
- Provide information for Google Play’s Data safety section — `https://support.google.com/googleplay/android-developer/answer/10787469?hl=en`
- Understanding Google Play’s app account deletion requirements — `https://support.google.com/googleplay/android-developer/answer/13327111?hl=en`
- LOPNNA arts. 75, 78 y 79 — `https://www.ley.com.ve/lopnna/` (artículos enlazados en §4.1)
- GDPR art. 8 — `https://gdpr-info.eu/art-8-gdpr/`
- FTC, COPPA: *Children’s Online Privacy Protection Rule: A Six-Step Compliance Plan for Your Business* — `https://www.ftc.gov/business-guidance/resources/childrens-online-privacy-protection-rule-six-step-compliance-plan-your-business`

> Este documento es una auditoría técnica de cumplimiento, **no un dictamen legal**. Los puntos marcados como “pendiente de revisión legal” requieren intervención de abogado competente antes de publicar o modificar la audiencia.
