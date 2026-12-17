// =========================================================
// PÁGINA DEL QR: llena los datos con la configuración compartida (../config.js)
// =========================================================

// Si config.js no cargó, usamos un objeto vacío para que nada truene
const CONFIG = window.CONFIG || {};

// ---------- 1. Datos (con valores por defecto si faltan en config.js) ----------
const NOMBRE = CONFIG.NOMBRE_CONSULTORIO || "Sonríe Clínica Dental";
const NUMERO_WHATSAPP = CONFIG.NUMERO_WHATSAPP || "52XXXXXXXXXX";
// Teléfono para el botón "Llamar": con +52 y sin espacios
const TELEFONO = CONFIG.TELEFONO || "+524490000000";

// Enlace para dejar reseña en Google.
// Lo ideal es el enlace directo que da Google Business Profile
// ("Pedir reseñas" → copiar enlace), o este formato con el Place ID del consultorio:
//   https://search.google.com/local/writereview?placeid=TU_PLACE_ID
// Mientras no exista, abrimos una búsqueda del consultorio en Google Maps (sirve para la demo).
const RESENA_URL = CONFIG.GOOGLE_RESENA_URL ||
  "https://www.google.com/maps/search/?api=1&query=" +
  encodeURIComponent(NOMBRE + " Aguascalientes");

// ---------- 2. Ponemos el nombre del consultorio en la página y en la pestaña ----------
document.querySelectorAll(".js-nombre").forEach(function (elemento) {
  elemento.textContent = NOMBRE;
});
document.title = NOMBRE + " · Bienvenido";

// ---------- 3. Botón de reseña ----------
document.querySelectorAll(".js-resena").forEach(function (boton) {
  boton.href = RESENA_URL;
});

// ---------- 4. Botón de WhatsApp (con un mensaje ya escrito) ----------
const MENSAJE_WHATSAPP = "Hola, tengo una duda sobre mi cita en " + NOMBRE + ".";
document.querySelectorAll(".js-whatsapp").forEach(function (boton) {
  boton.href = "https://wa.me/" + NUMERO_WHATSAPP + "?text=" + encodeURIComponent(MENSAJE_WHATSAPP);
});

// ---------- 5. Botón de llamar ----------
document.querySelectorAll(".js-llamar").forEach(function (boton) {
  boton.href = "tel:" + TELEFONO;
});

// ---------- 6. Dirección en el pie (si está vacía, se oculta el renglón) ----------
document.querySelectorAll(".js-direccion").forEach(function (elemento) {
  if (CONFIG.DIRECCION) {
    elemento.textContent = CONFIG.DIRECCION;
  } else {
    elemento.hidden = true;
  }
});
