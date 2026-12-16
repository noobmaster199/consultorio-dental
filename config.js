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

  NOMBRE_CONSULTORIO: "Sonríe Clínica Dental"
};
