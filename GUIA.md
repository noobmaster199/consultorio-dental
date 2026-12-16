# Guía: conectar la base de datos y publicar

Sin llaves, todo funciona en **modo demo**: la agenda abre WhatsApp y el panel muestra citas de ejemplo. Así puedes enseñárselo a un cliente. Esta guía es para dejarlo **funcionando de verdad**.

## Qué hace cada archivo

| Archivo | Para qué sirve |
|---|---|
| `index.html`, `styles.css`, `script.js` | La página pública del consultorio con la agenda |
| `config.js` | **El único archivo que cambias por cliente**: llaves de Supabase, WhatsApp, nombre |
| `supabase/esquema.sql` | Crea la base de datos y sus reglas de seguridad |
| `supabase/02_antispam.sql` | Límite de una cita por número y freno por hora |
| `supabase/03_avisos.sql` | Guarda los celulares que reciben avisos |
| `supabase/functions/avisar-cita/` | Función del servidor que manda los avisos |
| `supabase/04_captcha.sql` | Obliga a que las citas pasen por el captcha |
| `supabase/functions/apartar-cita/` | Función que revisa el captcha y guarda la cita |
| `panel/` | La app del doctor (se instala en el celular) |
| `aviso-privacidad.html` | Aviso de privacidad (ya estaba en tu proyecto) |

---

## Paso 1. Crear el proyecto en Supabase (gratis)

1. Entra a **supabase.com** y crea una cuenta.
2. Dale **New project**. Ponle un nombre (ej. `consultorio-demo`), una contraseña fuerte para la base de datos y la región más cercana (**East US** o la que te salga en América).
3. Espera 1–2 minutos a que se cree.

## Paso 2. Crear las tablas

1. En el menú de la izquierda entra a **SQL Editor**.
2. Abre `supabase/esquema.sql`, copia **todo** y pégalo.
3. Dale **Run**. Debe decir *Success*.

> Léelo con calma: está comentado línea por línea. Es SQL normal, como el de la prepa, más las reglas de seguridad (RLS).

## Paso 3. Cerrar el registro público (muy importante)

Si no lo cierras, cualquiera podría crearse una cuenta. Igual no vería nada, porque las reglas solo dejan entrar al personal, pero se cierra por seguridad.

1. Ve a **Authentication → Sign In / Providers** (en algunas versiones: *Authentication → Settings*).
2. Apaga **Allow new users to sign up**.

## Paso 4. Crear la cuenta del doctor

1. Ve a **Authentication → Users → Add user → Create new user**.
2. Pon el correo del doctor y una contraseña. Marca **Auto Confirm User**.
3. Copia el **UID** del usuario (columna *UID*).
4. En **SQL Editor** corre esto (cambia el UID y el nombre):

```sql
insert into public.personal (user_id, nombre)
values ('PEGA-AQUI-EL-UID', 'Dra. Laura Méndez');
```

Sin este paso, el doctor puede iniciar sesión pero el panel le dice *"Esta cuenta no tiene acceso"*. Así debe ser.

## Paso 5. Poner las llaves en `config.js`

1. En Supabase ve a **Project Settings → API**.
2. Copia **Project URL** y la llave **anon public**.
3. Pégalas en `config.js`. Pon también el WhatsApp del consultorio (52 + 10 dígitos).

> ⚠️ La llave **anon** sí puede ir en la página: está hecha para eso, y la seguridad la ponen las reglas del Paso 2.
> La llave **service_role** **NUNCA** va en la página ni en GitHub. Con esa se salta toda la seguridad.

## Paso 6. Publicar en GitHub Pages

1. Crea un repositorio en GitHub (ej. `consultorio-demo`) y sube **todos** los archivos, respetando las carpetas.
2. Ve a **Settings → Pages → Branch: main → / (root) → Save**.
3. En 1–2 minutos queda en `https://TU-USUARIO.github.io/consultorio-demo/`.
4. El panel queda en `.../consultorio-demo/panel/`. En la página también hay un enlace "Acceso consultorio" en el pie.

## Paso 7. Probar de punta a punta

1. Abre la página en tu celular y aparta una cita.
2. En otro dispositivo abre el panel y entra con la cuenta del doctor. La cita debe aparecer.
3. Con el panel abierto, aparta otra cita desde la página: debe llegar **al instante** con aviso.
4. Intenta apartar la misma hora dos veces: la segunda debe decir *"Alguien acaba de apartar esa hora"*.

## Paso 8. Instalar el panel como app

- **Android (Chrome):** abre el panel; aparece el botón **Instalar**. También funciona desde el menú ⋮ → *Instalar app*.
- **iPhone (Safari):** botón Compartir → **Agregar a inicio**. En iPhone las notificaciones solo funcionan si está agregada a inicio (iOS 16.4 o más nuevo).

---

## Paso 9. Avisos con la app cerrada (Web Push) — gratis

Así al doctor le suena el celular cuando un paciente aparta, aunque tenga la app cerrada y el celular bloqueado.

**9.1 Tabla de celulares.** En SQL Editor corre `supabase/03_avisos.sql`. Debe decir *Success*.

**9.2 Secretos.** Ve a **Edge Functions → Secrets** y agrega estos tres (nombre exacto):

| Nombre | Valor |
|---|---|
| `VAPID_PUBLIC_KEY` | la misma que ya está en `config.js` |
| `VAPID_PRIVATE_KEY` | la llave privada que te pasé en el chat (**nunca** en GitHub ni en la página) |
| `VAPID_CORREO` | `mailto:tucorreo@gmail.com` (con el `mailto:` al inicio) |

**9.3 La función.** Ve a **Edge Functions → Deploy a new function → Via Editor**.
- Nombre: `avisar-cita` (exacto).
- Borra lo que trae y pega todo `supabase/functions/avisar-cita/index.ts`.
- Dale **Deploy**.
- Ya creada, entra a la función, ve a **Details** y apaga **Verify JWT with legacy secret** (o "Enforce JWT verification"). Dale guardar.
  > ¿Por qué? Quien la llama es la propia base de datos. La función no se fía del mensaje: vuelve a buscar la cita en la base y solo avisa si existe y es de hace menos de 5 minutos.

**9.4 El "timbre".** Ve a **Integrations → Database Webhooks** (en algunas versiones: *Database → Webhooks*). Si te lo pide, dale **Enable**. Luego **Create a new hook**:
- Name: `aviso_cita`
- Table: `citas`
- Events: solo **Insert**
- Type: **Supabase Edge Functions** → función `avisar-cita` → Method **POST**
- Dale **Create webhook**.

**9.5 En el celular del doctor.**
1. Abre el panel (en GitHub Pages, no en Live Server) e inicia sesión.
2. **Android:** toca **Instalar**. **iPhone:** Compartir → **Agregar a inicio** y ábrelo desde el ícono (en iPhone los avisos solo funcionan así, iOS 16.4 o más nuevo).
3. Toca **Activar avisos** y acepta el permiso.
4. Cierra la app, bloquea el celular y aparta una cita desde otro teléfono. Debe sonar.

Si no llega: en Supabase ve a **Edge Functions → avisar-cita → Logs**. Ahí sale el error.

---

## Paso 10. Captcha de Cloudflare (Turnstile) — gratis

Para que un bot no pueda llenar la agenda. La cita ya no se guarda directo: pasa por la función `apartar-cita`, que primero le pregunta a Cloudflare si es una persona real.

> ⚠️ El orden importa. Si corres `04_captcha.sql` antes de crear la función, la página deja de guardar citas.

**10.1 Secreto.** En **Edge Functions → Secrets** agrega:
- Nombre: `TURNSTILE_SECRET_KEY`
- Valor: la **Secret Key** de tu widget en Cloudflare (Turnstile → tu widget → Settings). **Nunca** en la página ni en GitHub.

**10.2 La función.** **Edge Functions → Deploy a new function → Via Editor**:
- Nombre: `apartar-cita` (exacto).
- Pega todo `supabase/functions/apartar-cita/index.ts` y dale **Deploy**.
- En **Details**, apaga **Verify JWT** (esta función la llama el público a propósito; la protección es el captcha) y guarda.

**10.3 Cerrar la puerta directa.** En SQL Editor corre `supabase/04_captcha.sql`. Debe decir *Success*.

**10.4 Probar.** Abre la página con Live Server, aparta una cita: debe salir la casilla de Cloudflare y luego "¡Tu cita quedó apartada!".

**10.5 Al subir a GitHub Pages.** En Cloudflare → Turnstile → tu widget → **Hostname management**, agrega `TU-USUARIO.github.io`. Si no, el captcha no aparece en la página publicada.

---

## Lo que todavía NO hace (siguiente fase)

Para que nadie se lleve una sorpresa:

1. **Recordatorios automáticos.** Hoy el doctor manda el recordatorio con un toque (botón *Recordatorio*, ya va escrito). Para que salga solo, un día antes, se necesita la API de WhatsApp Business (tiene costo por mensaje) o recordatorios por correo/SMS.
2. **Aviso de privacidad.** Se guardan nombres y teléfonos, así que por ley (LFPDPPP) el aviso de privacidad tiene que decir qué datos se guardan y para qué. Revísalo antes de un cliente real.
