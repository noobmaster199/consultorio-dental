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
// Secreto que necesita (Edge Functions > Secrets):
//   TURNSTILE_SECRET_KEY  -> la "Secret Key" de Cloudflare Turnstile
// =====================================================================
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
  guardar: (cita: Record<string, unknown>) => Promise<{ error: { code?: string; message?: string } | null }>;
};

// Pregunta a Cloudflare si el token del captcha es válido
async function verificarConCloudflare(token: string, ip: string | null) {
  const datos = new FormData();
  datos.append("secret", Deno.env.get("TURNSTILE_SECRET_KEY") ?? "");
  datos.append("response", token);
  if (ip) datos.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: datos });
  const j = await r.json();
  return j.success === true;
}

export async function manejar(req: Request, dep: Dependencias): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return respuesta(405, { error: "METODO" });

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return respuesta(400, { error: "DATOS" }); }

  // 1. Revisar los datos (nunca confiar en lo que manda el navegador)
  const nombre = String(b.nombre ?? "").trim();
  const telefono = String(b.telefono ?? "");
  const tratamiento = String(b.tratamiento ?? "").trim();
  const fecha = String(b.fecha ?? "");
  const hora = String(b.hora ?? "");
  const datosBien =
    nombre.length >= 2 && nombre.length <= 80 &&
    /^[0-9]{10}$/.test(telefono) &&
    tratamiento.length >= 2 && tratamiento.length <= 60 &&
    /^\d{4}-\d{2}-\d{2}$/.test(fecha) &&
    /^\d{2}:\d{2}$/.test(hora) &&
    typeof b.token === "string" && b.token.length > 0;
  if (!datosBien) return respuesta(400, { error: "DATOS" });

  // 2. Captcha
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? null;
  let humano = false;
  try { humano = await dep.verificarCaptcha(b.token as string, ip); } catch { humano = false; }
  if (!humano) return respuesta(403, { error: "CAPTCHA" });

  // 3. Guardar (estado y notas los pone el servidor, no el navegador)
  const { error } = await dep.guardar({
    nombre, telefono, tratamiento, fecha, hora,
    primera_vez: b.primera_vez === true,
  });
  if (error) {
    if (error.code === "23505") return respuesta(409, { error: "OCUPADO" });
    for (const codigo of ["LIMITE_TELEFONO", "DEMASIADAS_CITAS", "CITA_INVALIDA"]) {
      if (error.message?.includes(codigo)) return respuesta(codigo === "DEMASIADAS_CITAS" ? 429 : 409, { error: codigo });
    }
    console.error("Error al guardar:", error);
    return respuesta(500, { error: "SERVIDOR" });
  }
  return respuesta(200, { ok: true });
}

// Solo cuando corre en Supabase (no en las pruebas)
if (import.meta.main) {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  Deno.serve((req) => manejar(req, {
    verificarCaptcha: verificarConCloudflare,
    guardar: async (cita) => await db.from("citas").insert(cita),
  }));
}
