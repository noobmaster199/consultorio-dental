// =====================================================================
// FUNCIÓN "apartar-cita" (Supabase Edge Function)
//
// La página ya NO guarda la cita directo en la tabla. Se la manda aquí.
// Esta función:
//   1. Revisa que los datos vengan bien.
//   2. Pregunta a Cloudflare si el captcha es de una persona real.
//   3. Solo entonces guarda la cita.
// Las reglas antispam (1 cita por número, freno por hora) las sigue
// aplicando la base de datos.
//
// También guarda la LISTA DE ESPERA ("avísame si se libera un lugar"):
// si la página manda tipo: "espera", se revisa igual (nombre, teléfono,
// fecha, captcha, límite por IP) y se guarda en la tabla lista_espera.
// Pasa por aquí por la misma razón que las citas: sin captcha, un bot
// podría llenar la lista con miles de nombres falsos.
//
// Secretos que necesita (Edge Functions > Secrets):
//   TURNSTILE_SECRET_KEY  -> la "Secret Key" de Cloudflare Turnstile
//   MP_ACCESS_TOKEN       -> (opcional) "Access Token" de PRUEBA de Mercado Pago.
//   SITIO_URL             -> (opcional, va junto con MP_ACCESS_TOKEN) la dirección de TU
//                            página, ej. https://tuusuario.github.io/consultorio-dental/
//                            Mercado Pago regresa al paciente SOLO ahí (nunca a otra página).
//   Los cobros se prenden solo si existen LOS DOS: MP_ACCESS_TOKEN y SITIO_URL.
//   Si falta uno, los tratamientos con anticipo se apartan sin cobro (como antes de pagos).
// =====================================================================

// Tratamientos que se pueden apartar en línea y su anticipo en pesos (0 = sin anticipo).
// ⚠️ Deben llamarse IGUAL que en script.js (TRATAMIENTOS). Lo decide el SERVIDOR:
// aunque alguien cambie la página, no puede inventar tratamientos ni pagar menos.
export const TRATAMIENTOS: Record<string, number> = {
  "Valoración": 0,
  "Limpieza dental": 0,
  "Resina": 0,
  "Blanqueamiento": 500,
  "Valoración de ortodoncia": 0,
  "Tengo dolor (urgencia)": 0,
};
// Citas guardadas por la misma conexión en una hora. No es muy bajo porque en
// celular (Telcel, AT&T) mucha gente comparte la misma IP.
const MAX_CITAS_POR_IP_HORA = 5;
// Cuánto esperamos a Mercado Pago y a Cloudflare antes de rendirnos. La página se rinde
// a los 7 s, así que la suma de todo (captcha + guardar + cobro) debe caber ahí.
const ESPERA_MP_MS = 2500;
const ESPERA_CAPTCHA_MS = 3000;
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

// Permite que la página (en otro dominio) llame a esta función
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function respuesta(status: number, cuerpo: Record<string, unknown>) {
  return new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

type Dependencias = {
  verificarCaptcha: (token: string, ip: string | null) => Promise<boolean>;
  // Cuántas citas GUARDADAS lleva esa IP en la última hora, y anotar una nueva
  contarIntento?: (ip: string) => Promise<number>;
  anotarIntento?: (ip: string) => Promise<void>;
  guardar: (cita: Record<string, unknown>) => Promise<{ id?: number; error: { code?: string; message?: string } | null }>;
  // Guarda una anotación en la lista de espera (tabla lista_espera)
  guardarEspera?: (fila: Record<string, unknown>) => Promise<{ error: { code?: string; message?: string } | null }>;
  // Crea el cobro en Mercado Pago y regresa el link para pagar (null si no hay pagos activos)
  crearCobro?: (cita: { id: number; tratamiento: string; anticipo: number; regreso: string }) => Promise<string | null>;
};

// Espera una promesa, pero no más de "ms" milisegundos. Si se pasa, lanza un error.
// Sirve para que la función nunca se quede "colgada" esperando a otro servicio.
function conLimite<T>(promesa: Promise<T>, ms: number): Promise<T> {
  let reloj: ReturnType<typeof setTimeout> | undefined;   // (número o "Timeout", según la versión de Deno)
  const limite = new Promise<never>((_, rechazar) => { reloj = setTimeout(() => rechazar(new Error("TIEMPO")), ms); });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(reloj));
}

// Crea una "preferencia de pago" (Checkout Pro) en Mercado Pago
async function crearCobroMercadoPago(c: { id: number; tratamiento: string; anticipo: number; regreso: string }) {
  const token = Deno.env.get("MP_ACCESS_TOKEN");
  if (!token) return null;
  const r = await fetch("https://api.mercadopago.com/checkout/preferences", {
    method: "POST",
    // Si Mercado Pago no contesta a tiempo, se corta la conexión (antes esperaba para siempre)
    signal: AbortSignal.timeout(ESPERA_MP_MS),
    headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{ title: `Anticipo: ${c.tratamiento}`, quantity: 1, unit_price: c.anticipo, currency_id: "MXN" }],
      external_reference: String(c.id),                       // así sabemos de qué cita es el pago
      back_urls: {
        success: `${c.regreso}?pago=ok#agenda`,
        failure: `${c.regreso}?pago=error#agenda`,
        pending: `${c.regreso}?pago=pendiente#agenda`,
      },
      auto_return: "approved",
      // Sin OXXO ni pago en efectivo: tardan horas y el horario se libera a los 30 min
      payment_methods: { excluded_payment_types: [{ id: "ticket" }, { id: "atm" }] },
      notification_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/pago-mp`,
      expires: true,                                          // el link vence en 30 min, igual que el apartado
      expiration_date_to: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    }),
  });
  if (!r.ok) throw new Error(`Mercado Pago respondió ${r.status}`);
  const j = await r.json();
  return j.init_point as string;
}

// ¿A qué página regresa Mercado Pago al paciente después de pagar?
// Antes aceptábamos CUALQUIER página https que mandara el navegador. Eso es un
// "open redirect": un estafador podía crear un cobro real del consultorio que, al
// pagar, mandaba al paciente a SU sitio falso. Ahora:
//   - Si el navegador no manda "regreso" (null), usamos SITIO_URL (la decide el servidor).
//   - Si manda uno, solo se acepta si es de la MISMA página que SITIO_URL,
//     o localhost/127.0.0.1 (para tus pruebas en tu computadora).
//   - Cualquier otro (dominio ajeno, javascript:, etc.) se rechaza.
// Regresa { url } si hay a dónde regresar, { url: null } si no hay, o { malo: true }.
function paginaDeRegreso(pedido: unknown, sitio: string | undefined): { url: string | null; malo?: boolean } {
  let base: URL | null = null;
  try { if (sitio) base = new URL(sitio); } catch { base = null; }
  if (pedido === null || pedido === undefined || pedido === "") {
    return { url: base ? base.origin + base.pathname : null };
  }
  try {
    const u = new URL(String(pedido));
    const esLocal = (u.hostname === "localhost" || u.hostname === "127.0.0.1") && (u.protocol === "http:" || u.protocol === "https:");
    const esDelSitio = base !== null && u.protocol === "https:" && u.origin === base.origin;
    if (esLocal || esDelSitio) return { url: u.origin + u.pathname };
  } catch { /* no es URL */ }
  return { url: null, malo: true };
}

// Saca la IP de quien llama. Supabase está detrás de Cloudflare, que pone la IP real
// en "cf-connecting-ip" (y borra la que intente mandar el cliente). Si no está, usamos
// x-forwarded-for, pero el ÚLTIMO valor: cada servidor de en medio AGREGA la IP que ve
// al final, y el cliente solo puede inventar los primeros. (Antes tomábamos el primero,
// y bastaba con mandar "x-forwarded-for: 1.2.3.4" distinto cada vez para saltarse el límite.)
// Si no hay ninguna, todos esos comparten una misma "IP" ("sin-ip"): así siguen teniendo límite.
export function ipDe(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const saltos = (req.headers.get("x-forwarded-for") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return saltos.length ? saltos[saltos.length - 1] : "sin-ip";
}

// Limpia y revisa el nombre. Regresa null si no sirve.
//  - Saltos de línea, tabuladores y otros caracteres de control: se rechaza. Con un salto de
//    línea alguien podía "inventar" renglones en el WhatsApp y en el aviso de la doctora.
//  - Caracteres invisibles (espacios de ancho cero, marcas de dirección que voltean el texto):
//    se quitan. El "unidor" de emojis (U+200D) se deja para que 👨‍👩‍👧 no se rompa.
//  - Debe quedar con al menos 2 letras visibles y máximo 80 caracteres (igual que la base de datos).
export function limpiarNombre(valor: unknown): string | null {
  const crudo = String(valor ?? "");
  if (crudo.length > 400) return null;                       // ni lo procesamos
  if (/[\p{Cc}\u2028\u2029]/u.test(crudo)) return null;      // controles y saltos de línea
  const nombre = crudo
    .normalize("NFC")
    .replace(/[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u00AD]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const visibles = nombre.replace(/[\s\p{Cf}]/gu, "");
  if ([...visibles].length < 2) return null;
  if ([...nombre].length > 80) return null;                  // [...x] cuenta como la base de datos (emoji = 1)
  return nombre;
}

// ¿La fecha existe en el calendario? "2027-02-30" pasa el formato pero no existe:
// JavaScript la "corrige" a 2 de marzo, así que comparamos de regreso.
function fechaReal(f: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return false;
  const d = new Date(f + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === f;
}

// Pregunta a Cloudflare si el token del captcha es válido
async function verificarConCloudflare(token: string, ip: string | null) {
  const datos = new FormData();
  datos.append("secret", Deno.env.get("TURNSTILE_SECRET_KEY") ?? "");
  datos.append("response", token);
  if (ip) datos.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", body: datos, signal: AbortSignal.timeout(ESPERA_CAPTCHA_MS),
  });
  const j = await r.json();
  return j.success === true;
}

export async function manejar(req: Request, dep: Dependencias): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return respuesta(405, { error: "METODO" });

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return respuesta(400, { error: "DATOS" }); }
  // "null", "42" o "[]" también son JSON válido, pero no son un objeto con datos.
  // Sin esta revisión, b.nombre con b = null lanzaba un error y la función tronaba.
  if (!b || typeof b !== "object" || Array.isArray(b)) return respuesta(400, { error: "DATOS" });

  // ¿Es una anotación en la lista de espera? Tiene su propio camino (más abajo)
  if (b.tipo === "espera") return anotarEnEspera(req, b, dep);
  // Cualquier otro "tipo" raro no se adivina: se rechaza
  if (b.tipo !== undefined && b.tipo !== "cita") return respuesta(400, { error: "DATOS" });

  // 1. Revisar los datos (nunca confiar en lo que manda el navegador)
  const nombre = limpiarNombre(b.nombre);
  const telefono = String(b.telefono ?? "");
  // El tratamiento tiene que ser uno de la lista (sin importar mayúsculas)
  const tratamiento = Object.keys(TRATAMIENTOS)
    .find((t) => t.toLowerCase() === String(b.tratamiento ?? "").trim().toLowerCase()) ?? "";
  const fecha = String(b.fecha ?? "");
  const hora = String(b.hora ?? "");
  const datosBien =
    nombre !== null &&
    /^[0-9]{10}$/.test(telefono) &&
    tratamiento !== "" &&
    /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(fecha) && fechaReal(fecha) &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(hora) &&
    typeof b.token === "string" && b.token.length > 0;
  if (!datosBien) return respuesta(400, { error: "DATOS" });

  // 2. Límite por IP (frena a quien intente llenar la agenda desde una sola conexión)
  const ip = ipDe(req);
  if (dep.contarIntento) {
    try {
      if (await dep.contarIntento(ip) >= MAX_CITAS_POR_IP_HORA) return respuesta(429, { error: "DEMASIADAS_CITAS" });
    } catch { /* si falla el conteo, seguimos: el resto de las reglas sigue activo */ }
  }

  // 3. Captcha
  let humano = false;
  try {
    // "sin-ip" no es una IP de verdad: a Cloudflare no se la mandamos
    humano = await conLimite(dep.verificarCaptcha(b.token as string, ip === "sin-ip" ? null : ip), ESPERA_CAPTCHA_MS);
  } catch { humano = false; }
  if (!humano) return respuesta(403, { error: "CAPTCHA" });

  // 4. ¿Este tratamiento pide anticipo? (solo si Mercado Pago está configurado)
  //    El servidor decide el monto; el navegador no puede pagar menos ni saltarse el cobro.
  const anticipo = dep.crearCobro ? TRATAMIENTOS[tratamiento] : 0;
  const regreso = paginaDeRegreso(b.regreso, Deno.env.get("SITIO_URL"));
  // Si la página mandó un regreso a otro sitio, es un intento de engaño: no guardamos nada
  if (anticipo > 0 && regreso.malo) return respuesta(400, { error: "DATOS" });
  // Sin página de regreso no se puede cobrar, y NUNCA guardamos sin cobro un tratamiento que lo pide.
  // (En Supabase esto no pasa: los cobros solo se prenden si SITIO_URL existe.)
  if (anticipo > 0 && !regreso.url) return respuesta(400, { error: "DATOS" });

  // 5. Guardar (estado, notas y pago los pone el servidor, no el navegador)
  const { id, error } = await dep.guardar({
    nombre, telefono, tratamiento, fecha, hora,
    primera_vez: b.primera_vez === true,
    anticipo,
  });
  if (error) {
    if (error.code === "23505") return respuesta(409, { error: "OCUPADO" });
    for (const codigo of ["LIMITE_TELEFONO", "DEMASIADAS_CITAS", "CITA_INVALIDA", "OCUPADO"]) {
      if (error.message?.includes(codigo)) return respuesta(codigo === "DEMASIADAS_CITAS" ? 429 : 409, { error: codigo });
    }
    console.error("Error al guardar:", error);
    return respuesta(500, { error: "SERVIDOR" });
  }
  // Solo contamos las citas que SÍ se guardaron (los errores no castigan)
  if (dep.anotarIntento) { try { await dep.anotarIntento(ip); } catch { /* no es grave */ } }

  // 6. Si pide anticipo, creamos el cobro y mandamos el link de pago
  if (anticipo > 0 && id) {
    try {
      // Con límite de tiempo: si Mercado Pago no contesta, respondemos PAGO en vez de colgarnos
      const pagoUrl = await conLimite(dep.crearCobro!({ id, tratamiento, anticipo, regreso: regreso.url! }), ESPERA_MP_MS);
      if (pagoUrl) return respuesta(200, { ok: true, anticipo, pago_url: pagoUrl });
    } catch (e) {
      // Si Mercado Pago falla, la cita queda apartada 30 min y luego se libera sola
      console.error("No se pudo crear el cobro:", (e as Error).message);
      return respuesta(502, { error: "PAGO" });
    }
  }
  return respuesta(200, { ok: true });
}

// ---------------------------------------------------------------------
// LISTA DE ESPERA: mismas revisiones que una cita, pero sin tratamiento ni cobro.
// La hora preferida es opcional ("" o null = cualquier hora ese día).
// Las reglas finas (de hoy a 60 días, sin domingos, 1 por teléfono y día,
// máximo 3 días por número, freno por hora) las aplica la base de datos
// con el disparador proteger_lista_espera.
// ---------------------------------------------------------------------
async function anotarEnEspera(req: Request, b: Record<string, unknown>, dep: Dependencias): Promise<Response> {
  const nombre = limpiarNombre(b.nombre);
  const telefono = String(b.telefono ?? "");
  const fecha = String(b.fecha ?? "");
  const sinHora = b.hora === undefined || b.hora === null || b.hora === "";
  const hora = sinHora ? null : String(b.hora);
  const datosBien =
    nombre !== null &&
    /^[0-9]{10}$/.test(telefono) &&
    /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(fecha) && fechaReal(fecha) &&
    (hora === null || /^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) &&
    typeof b.token === "string" && b.token.length > 0;
  if (!datosBien) return respuesta(400, { error: "DATOS" });

  // Límite por IP: comparte el contador con las citas (5 por hora por conexión)
  const ip = ipDe(req);
  if (dep.contarIntento) {
    try {
      if (await dep.contarIntento(ip) >= MAX_CITAS_POR_IP_HORA) return respuesta(429, { error: "DEMASIADAS_CITAS" });
    } catch { /* si falla el conteo, seguimos: el captcha y la base siguen frenando */ }
  }

  let humano = false;
  try {
    humano = await conLimite(dep.verificarCaptcha(b.token as string, ip === "sin-ip" ? null : ip), ESPERA_CAPTCHA_MS);
  } catch { humano = false; }
  if (!humano) return respuesta(403, { error: "CAPTCHA" });

  if (!dep.guardarEspera) return respuesta(500, { error: "SERVIDOR" });
  // Solo estos 4 campos. estado, creada_en y avisada_en los pone la base de datos:
  // aunque el navegador mande "estado: avisado" o "creada_en: 2000", aquí no pasan.
  const { error } = await dep.guardarEspera({ nombre, telefono, fecha, hora });
  if (error) {
    // 23505 = ya estaba anotado (dos toques al mismo tiempo): para el paciente es un "¡Listo!"
    if (error.code === "23505") return respuesta(200, { ok: true });
    for (const codigo of ["LIMITE_ESPERA", "DEMASIADAS_CITAS", "ESPERA_INVALIDA"]) {
      if (error.message?.includes(codigo)) return respuesta(codigo === "DEMASIADAS_CITAS" ? 429 : 409, { error: codigo });
    }
    console.error("Error al guardar en lista de espera:", error);
    return respuesta(500, { error: "SERVIDOR" });
  }
  if (dep.anotarIntento) { try { await dep.anotarIntento(ip); } catch { /* no es grave */ } }
  return respuesta(200, { ok: true });
}

// Solo cuando corre en Supabase (no en las pruebas)
if (import.meta.main) {
  if (Deno.env.get("MP_ACCESS_TOKEN") && !Deno.env.get("SITIO_URL")) {
    console.error("Falta el secreto SITIO_URL: los anticipos NO se cobran hasta que lo pongas (Paso 11 de la guía).");
  }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  Deno.serve((req) => manejar(req, {
    verificarCaptcha: verificarConCloudflare,
    anotarIntento: async (ip) => { await db.from("intentos").insert({ ip }); },
    contarIntento: async (ip) => {
      const haceUnaHora = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const { count } = await db.from("intentos").select("id", { count: "exact", head: true }).eq("ip", ip).gte("en", haceUnaHora);
      return count ?? 0;
    },
    guardar: async (cita) => {
      const { data, error } = await db.from("citas").insert(cita).select("id").single();
      return { id: data?.id, error };
    },
    // Sin ".select()": la lista de espera no se lee de regreso (no hace falta)
    guardarEspera: async (fila) => {
      const { error } = await db.from("lista_espera").insert(fila);
      return { error };
    },
    // Los cobros se prenden solo con LOS DOS secretos. Sin SITIO_URL no sabríamos a dónde
    // regresar al paciente, y antes eso dejaba a NADIE apartar blanqueamiento (error 400).
    crearCobro: Deno.env.get("MP_ACCESS_TOKEN") && Deno.env.get("SITIO_URL") ? crearCobroMercadoPago : undefined,
  }));
}
