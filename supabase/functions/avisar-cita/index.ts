// =====================================================================
// FUNCIÓN "avisar-cita" (Supabase Edge Function, corre en el servidor)
//
// Cuándo corre: cada vez que se guarda una cita nueva. Se la llama un
// "Database Webhook" (ver GUIA.md).
// Qué hace: manda una notificación a cada celular del personal que
// activó los avisos, aunque tenga la app cerrada.
//
// Secretos que necesita (Edge Functions > Secrets en Supabase):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_CORREO
//   AVISO_SECRETO -> una contraseña inventada. El Database Webhook la manda
//                    en el encabezado "x-aviso"; sin ella la función no hace nada.
// SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY ya los pone Supabase solo.
// =====================================================================
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

webpush.setVapidDetails(
  Deno.env.get("VAPID_CORREO") ?? "mailto:avisos@example.com",
  Deno.env.get("VAPID_PUBLIC_KEY")!,
  Deno.env.get("VAPID_PRIVATE_KEY")!,
);

// Con la llave service_role: esta función sí puede leer todo.
// Esa llave vive SOLO en el servidor, nunca en la página.
const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

export function textoAviso(c: { nombre: string; tratamiento: string; fecha: string; hora: string }) {
  const [a, m, d] = c.fecha.split("-").map(Number);
  const f = new Date(a, m - 1, d);
  const cuando = `${DIAS[f.getDay()]} ${d} ${MESES[m - 1]}, ${c.hora.slice(0, 5)} h`;
  return { title: "Nueva cita", body: `${c.nombre} · ${c.tratamiento}\n${cuando}` };
}

Deno.serve(async (req) => {
  // Solo la base de datos (el webhook) conoce el secreto
  const secreto = Deno.env.get("AVISO_SECRETO");
  if (!secreto || req.headers.get("x-aviso") !== secreto) return new Response("no autorizado", { status: 401 });

  let cuerpo;
  try { cuerpo = await req.json(); } catch { return new Response("JSON inválido", { status: 400 }); }

  if (cuerpo?.type !== "INSERT" || cuerpo?.table !== "citas" || !cuerpo?.record?.id) {
    return new Response("ignorado", { status: 200 });
  }

  // Seguridad: no le creemos al mensaje. Marcamos la cita como "avisada" en un
  // solo paso: si ya estaba avisada o es vieja, no se manda nada. Así cada cita
  // suena UNA sola vez aunque alguien repita la llamada.
  const cincoMin = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const { data: cita } = await db
    .from("citas")
    .update({ avisada: true })
    .eq("id", cuerpo.record.id)
    .eq("avisada", false)
    .gte("creada_en", cincoMin)
    .select("id, nombre, tratamiento, fecha, hora, origen")
    .maybeSingle();

  if (!cita) return new Response("nada que avisar", { status: 200 });
  // Si la capturó el propio consultorio, no tiene caso avisarle a la doctora
  if (cita.origen === "consultorio") return new Response("la capturó el consultorio", { status: 200 });

  const aviso = JSON.stringify({ ...textoAviso(cita), url: "./", tag: `cita-${cita.id}` });

  // Solo celulares de quien SIGUE siendo personal del consultorio
  const { data: personal } = await db.from("personal").select("user_id");
  const activos = new Set((personal ?? []).map((p) => p.user_id));
  const { data: todos } = await db.from("suscripciones_push").select("id, user_id, endpoint, p256dh, auth");
  const celulares = (todos ?? []).filter((s) => activos.has(s.user_id));

  let enviados = 0;
  await Promise.all(celulares.map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        aviso,
        { TTL: 60 * 60 * 24, urgency: "high" },
      );
      enviados++;
    } catch (e) {
      // 404/410 = ese celular ya no existe (desinstaló o borró datos): lo quitamos
      const codigo = (e as { statusCode?: number }).statusCode;
      if (codigo === 404 || codigo === 410) await db.from("suscripciones_push").delete().eq("id", s.id);
      else console.error("Error al avisar:", codigo, (e as Error).message);
    }
  }));

  return new Response(JSON.stringify({ enviados }), { headers: { "Content-Type": "application/json" } });
});
