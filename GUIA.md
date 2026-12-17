# Guía: dejar el consultorio funcionando de verdad

Sin llaves en `config.js`, todo funciona en **modo demo**: la agenda abre WhatsApp y el panel muestra citas de ejemplo. Así se lo enseñas a un cliente. Esta guía es para dejarlo **funcionando de verdad**.

> Lo que ya hiciste: Pasos 1 a 5 (proyecto, `esquema.sql`, registro cerrado, cuenta de la doctora, llaves en `config.js`) y publicar en GitHub Pages.

## Qué hace cada archivo

| Archivo | Para qué sirve |
|---|---|
| `index.html`, `styles.css`, `script.js` | La página pública con la agenda |
| `config.js` | **El único archivo que cambias por cliente**: llaves, WhatsApp, nombre, dirección, qué está prendido |
| `aviso-privacidad.html` | Aviso de privacidad (⚠️ todavía vacío: lo redacta o revisa un abogado) |
| `panel/` | La app del doctor. Se entra en `TU-PAGINA/panel/` (ya no hay enlace a la vista del público) |
| `supabase/esquema.sql` | Tablas básicas y seguridad (ya lo corriste) |
| `supabase/02_reglas.sql` | **Todo lo demás en un solo archivo**: antispam, horarios válidos, bloqueos, avisos, anticipo, lista de espera y revisiones. Se puede correr las veces que quieras |
| `supabase/03_cerrar_puerta.sql` | Obliga a que las citas pasen por el captcha (solo después del Paso 10) |
| `supabase/functions/apartar-cita/` | Revisa el captcha, valida y guarda la cita (o la anotación en la lista de espera); crea el cobro del anticipo |
| `supabase/functions/avisar-cita/` | Manda el aviso al celular del doctor |
| `supabase/functions/pago-mp/` | Recibe la confirmación de pago de Mercado Pago |

> Los archivos viejos `02_antispam`, `03_avisos`, `04_captcha` y `05_anticipo` ya no existen: todo quedó en `02_reglas.sql`. Si corriste alguno, no pasa nada; `02_reglas.sql` los pone al día.

---

## Paso 6. Las reglas (antispam, horarios, bloqueos)

En **SQL Editor** corre todo `supabase/02_reglas.sql`. Debe decir *Success*.

Si sale un error con `pg_cron`: ve a **Database → Extensions**, busca **pg_cron**, actívalo y vuelve a correr el archivo.

Desde aquí:
- Solo se pueden apartar las horas del horario (9 a 13 y 16 a 18 entre semana; 9 a 13 el sábado). Si cambias el horario, cámbialo en `02_reglas.sql` (función `horario_valido`) **y** en `script.js` (`HORAS_SEMANA`, `HORAS_SABADO`).
- Una cita activa por número, máximo 12 citas de la web por hora.
- La doctora puede bloquear días u horas desde el panel.
- La fecha de creación (`creada_en`) y el anticipo de una cita del público los pone el servidor, no el navegador.

> **Si ya habías corrido `02_reglas.sql` antes:** córrelo otra vez (diciembre 2026). Agrega la columna `liberada_por_sistema`, que la función `pago-mp` nueva necesita. Córrelo **antes** de volver a publicar `pago-mp`.

### Tu número de WhatsApp va en DOS lugares
En `config.js` (`NUMERO_WHATSAPP`) **y** en `index.html`: busca `52XXXXXXXXXX` y cámbialo en todos los enlaces `https://wa.me/...`. Los del HTML son los que funcionan si el paciente tiene JavaScript apagado.

### Cada vez que cambies CSS o JavaScript
En `index.html` y `panel/index.html` los archivos llevan número de versión: `styles.css?v=20261216g`. **Cuando cambies un .css o .js, cambia ese número** (por ejemplo `20261217a`). Si no, los navegadores siguen usando la copia vieja.

## Paso 6b. Lista de espera y revisiones cada 6 meses (diciembre 2026) — gratis

**Qué hacen:**
- **Lista de espera.** En la agenda, si el día que elige el paciente está lleno (o no está la hora que quiere), le sale *"Avísame si se libera un lugar ese día"*. Deja nombre, WhatsApp, hora preferida (opcional) y marca el mismo permiso del aviso de privacidad. **No aparta nada**: solo lo pone en la fila de ese día.
  En el panel, cuando la doctora **cancela** una cita, se abre la ventana *"Se liberó un lugar"* con quién espera ese día, en orden de llegada. **Avisar por WhatsApp** abre WhatsApp con el mensaje escrito (*"Hola X, se liberó un lugar el … a las … ¿Lo quieres? Responde SÍ…"*) y lo marca como *avisado*. **Quitar** lo saca de la lista. También está la pestaña **Lista de espera**. Si el paciente dice que sí, la doctora le agrega la cita con **＋ Agregar cita**.
- **Revisiones.** Pestaña **Revisiones** del panel: pacientes cuya última cita *atendida* fue hace 6 meses o más y que no tienen cita próxima. **Invitar a su revisión** abre WhatsApp con el mensaje escrito; ese paciente (o el que marques con **Ya se le avisó**) no vuelve a salir en 30 días. Para que funcione, la doctora debe marcar las citas como **Atendida**.
- Nada de esto usa la API de WhatsApp: son enlaces `wa.me` (un toque, gratis).

**Cómo prenderlo:**
1. En **SQL Editor** vuelve a correr **todo** `supabase/02_reglas.sql`. Crea las tablas `lista_espera` y `revisiones_avisadas` y la función `pacientes_para_revision`. No borra nada.
2. **Si ya tienes el captcha (Paso 10):** vuelve a hacer **Deploy** de `apartar-cita` con el `index.ts` nuevo (trae el modo "lista de espera"). Sin esto, anotarse en la lista da error. *No* hace falta volver a correr `03_cerrar_puerta.sql`: volver a correr `02_reglas.sql` nunca abre la puerta sin captcha.
3. Sube la página y el panel nuevos (los números de versión ya están en `20261216g`).

**Seguridad (lo mismo que las citas):** el público solo puede **anotarse**, nunca leer la lista. Con captcha pasa por `apartar-cita` (captcha + límite por IP); sin captcha, directo a la tabla con un disparador que revisa todo. Un número solo puede estar una vez por día y en máximo 3 días; fecha de hoy a 60 días, sin domingos ni días bloqueados; el estado y la hora de llegada los pone el servidor. Las anotaciones de días que pasaron hace más de 30 días se borran solas (el mismo pg_cron de los anticipos).

## Paso 7. Probar de punta a punta
1. Abre la página en tu celular y aparta una cita.
2. En otro dispositivo abre `TU-PAGINA/panel/` y entra con la cuenta de la doctora. Debe aparecer.
3. En el panel prueba **＋ Agregar cita**, **Bloquear día u hora** y **Recordatorios de mañana**.
4. Intenta apartar la misma hora dos veces: la segunda dice *"Alguien acaba de apartar esa hora"*.
5. Aparta una cita; en ese mismo día toca *"¿No está la hora que quieres? Avísame si se libera"* y anótate con OTRO número. En el panel cancela la cita: debe salir la ventana *"Se liberó un lugar"* con esa persona.

## Paso 8. Instalar el panel como app
- **Android (Chrome):** abre el panel; aparece **Instalar** (o menú ⋮ → *Instalar app*).
- **iPhone (Safari):** Compartir → **Agregar a inicio** y ábrelo desde el ícono (iOS 16.4 o más nuevo). En iPhone los avisos solo funcionan así, y aun así fallan a veces: no los vendas como lo principal.

---

## Paso 9. Avisos con la app cerrada (Web Push) — gratis

**9.1 Secretos.** En **Edge Functions → Secrets** agrega (nombre exacto):

| Nombre | Valor |
|---|---|
| `VAPID_PUBLIC_KEY` | la misma que está en `config.js` |
| `VAPID_PRIVATE_KEY` | la llave privada que te pasé en el chat (**nunca** en GitHub ni en la página) |
| `VAPID_CORREO` | `mailto:tucorreo@gmail.com` |
| `AVISO_SECRETO` | una contraseña que inventes (larga, sin espacios). Solo la usan la función y el webhook |

**9.2 La función.** **Edge Functions → Deploy a new function → Via Editor**. Nombre: `avisar-cita`. Pega `supabase/functions/avisar-cita/index.ts` → **Deploy**. En **Details** apaga **Verify JWT** y guarda. (La protege `AVISO_SECRETO`.)

**9.3 El "timbre".** **Integrations → Database Webhooks** (o *Database → Webhooks*) → **Enable** si lo pide → **Create a new hook**:
- Name: `aviso_cita` · Table: `citas` · Events: solo **Insert**
- Type: **Supabase Edge Functions** → `avisar-cita` → **POST**
- En **HTTP Headers** agrega: `x-aviso` = tu `AVISO_SECRETO` (el mismo valor). **Sin esto la función no avisa.**
- **Create webhook**.

**9.4 En el celular del doctor.** Abre el panel (en internet, no en Live Server), instálalo y toca **Activar avisos**. Cierra la app, bloquea el celular y aparta una cita desde otro teléfono: debe sonar. Si no: **Edge Functions → avisar-cita → Logs**.

---

## Paso 10. Captcha de Cloudflare (Turnstile) — gratis

> ⚠️ El orden importa: primero la función (10.2), luego cerrar la puerta (10.3).

**10.1 Secreto.** `TURNSTILE_SECRET_KEY` = la **Secret Key** de tu widget en Cloudflare.

**10.2 La función.** Nombre: `apartar-cita`. Pega `supabase/functions/apartar-cita/index.ts` → **Deploy** → en **Details** apaga **Verify JWT** (la llama el público a propósito; la protegen el captcha y el límite por IP).

**10.3 Cerrar la puerta directa.** En SQL Editor corre `supabase/03_cerrar_puerta.sql`.

**10.4 Prenderlo en la página.** En `config.js` pega tu Site Key en `TURNSTILE_SITE_KEY` y cambia el número de versión de `config.js` en `index.html`.

**10.5 Dominio.** En Cloudflare → Turnstile → tu widget → **Hostname management**, agrega `noobmaster199.github.io`.

---

## Paso 11. Anticipo con Mercado Pago (modo prueba, sin dinero real)

Solo el **Blanqueamiento** pide anticipo ($500). Para cambiarlo, edita `TRATAMIENTOS` en `apartar-cita/index.ts` y `anticipo` en `script.js`.

1. Entra a **mercadopago.com.mx/developers** → **Tus integraciones → Crear aplicación** (tipo: pagos en línea, Checkout Pro).
2. En **Credenciales de prueba** copia el **Access Token** (empieza con `TEST-` o `APP_USR-` de prueba).
3. En Supabase **Secrets** agrega **los dos**:
   - `MP_ACCESS_TOKEN` = ese token. (**Nunca** en la página ni en GitHub.)
   - `SITIO_URL` = la dirección exacta de tu página, con `https://` y la `/` final. Ej.: `https://noobmaster199.github.io/consultorio-dental/`

   **¿Por qué `SITIO_URL`?** Después de pagar, Mercado Pago regresa al paciente a una página. Antes esa página la decía el navegador, y un estafador podía crear un cobro real del consultorio que, al pagar, mandaba al paciente a SU sitio falso. Ahora el servidor solo regresa a `SITIO_URL` (o a `localhost` para tus pruebas). Si el navegador pide otro sitio, la cita no se guarda.

   **Sin `SITIO_URL`, los cobros siguen apagados**: el blanqueamiento se aparta sin anticipo (como antes del Paso 11) y en **Edge Functions → apartar-cita → Logs** sale el aviso *"Falta el secreto SITIO_URL"*. Con los dos secretos puestos, el blanqueamiento **siempre** pide anticipo, aunque `config.js` todavía diga `PAGOS_ACTIVOS: false` (el paciente igual llega a Mercado Pago; la página solo deja de anunciarlo antes). Por eso conviene hacer los pasos 3 y 6 el mismo día.
4. Crea la función `pago-mp` con `supabase/functions/pago-mp/index.ts` → **Deploy** → apaga **Verify JWT** (Mercado Pago no manda JWT; la función vuelve a preguntarle a Mercado Pago por cada pago, así que un aviso falso no sirve de nada).
5. Vuelve a hacer **Deploy** de `apartar-cita` (para que tome los secretos nuevos).
6. En `config.js` pon `PAGOS_ACTIVOS: true` (necesita el captcha del Paso 10) y cambia el número de versión.
7. Prueba con las **tarjetas de prueba** de Mercado Pago (vienen en su documentación). Si no pagas en 30 minutos, el horario se libera solo.

Al pasar a producción: el **Access Token debe ser de la cuenta del dentista**, para que el dinero le llegue a él y no pase por ti. Mercado Pago cobra comisión por pago.

---

## Antes de venderle a un dentista real (no es código, pero es obligatorio)

1. **Aviso de privacidad** redactado o revisado por un abogado (ley de datos personales vigente desde marzo de 2025). La página ya tiene la casilla de consentimiento; falta el texto.
2. **Aviso de publicidad ante COFEPRIS** del consultorio. Confírmalo con un abogado o con la secretaría de salud del estado.
3. **Datos reales**: nombre, universidad y cédulas verificables, dirección, teléfono, fotos del consultorio y de la doctora.
4. **Quitar todo lo de ejemplo**: reseñas, "4.9 · 128 reseñas", antes/después simulado. Publicarlo sin ser real es publicidad engañosa. Antes/después solo con fotos reales y consentimiento escrito del paciente.
5. **Hosting**: GitHub Pages no permite uso comercial. Para clientes usa **Cloudflare Pages** (también gratis).
6. **Contrato** contigo: quién es dueño del dominio y de los datos, qué pasa si dejan de pagar, y que el dentista es el responsable de los datos de sus pacientes.
