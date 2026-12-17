// =========================================================
// CONFIGURACIÓN DEL CONSULTORIO (la usan la página y el panel)
// =========================================================
// 1. Datos de Supabase: en tu proyecto, ve a Project Settings > API.
//    - SUPABASE_URL: "Project URL"
//    - SUPABASE_ANON_KEY: la llave "publishable" (antes se llamaba "anon public")
//    La llave anon SÍ puede ir en la página: está hecha para eso.
//    La seguridad la ponen las reglas (RLS) de esquema.sql.
//    NUNCA pongas aquí la llave "service_role".
//
// Si las dejas vacías, todo funciona en MODO DEMO (datos de ejemplo,
// nada se guarda). Sirve para enseñarle la maqueta a un cliente.
window.CONFIG = {
  SUPABASE_URL: "https://ykvyfyszwhayxbhauaph.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_LpgbFj4LvQt3mMTYENQe3g_N7qaML_I",

  // 2. WhatsApp del consultorio: código de país (52) + 10 dígitos.
  NUMERO_WHATSAPP: "52XXXXXXXXXX",

  NOMBRE_CONSULTORIO: "Sonríe Clínica Dental",
  // Teléfono para el botón "Llamar" de la página del QR
  TELEFONO: "+524490000000",
  // Enlace directo para dejar reseña en Google (en Google Business Profile:
  // "Pedir reseñas" te da este link). Vacío = abre la búsqueda del consultorio en Maps.
  GOOGLE_RESENA_URL: "",

  // Dirección que va en el mensaje de confirmación por WhatsApp y en la página del QR (puede ir vacía)
  DIRECCION: "Av. de la Sonrisa 123, Col. Ejemplo, Aguascalientes",

  // 3. Llave PÚBLICA de avisos (Web Push). Esta sí puede ir en la página.
  //    Su pareja, la llave PRIVADA, va SOLO en Supabase > Edge Functions > Secrets.
  // 4. Captcha de Cloudflare Turnstile: la "Site Key" (pública).
  //    La "Secret Key" va SOLO en Supabase > Edge Functions > Secrets.
  //    Si la dejas vacía, la página no usa captcha.
  TURNSTILE_SITE_KEY: "",   // <- cuando termines el Paso 10, pega aquí: 0x4AAAAAAGyXCXnAXv0D0U7s

  // 5. Anticipo con Mercado Pago. Ponlo en true SOLO cuando termines el
  //    Paso 11 de la guía (necesita también el captcha del Paso 10).
  PAGOS_ACTIVOS: false,

  VAPID_PUBLIC_KEY: "BGdKhkL1VdaBdSliye5YC8ocm1AFqs20iaYHfGXJZTR3XIU7A5gYyYRdPaS2RS7Qcc6cpxPxEc4VmK-ktnWQpko"
};
