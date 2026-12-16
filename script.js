// =========================================================
// CONFIGURACIÓN: viene de config.js (ahí cambias los datos del cliente)
// =========================================================
const CONFIG = window.CONFIG || {};
const NUMERO_WHATSAPP = CONFIG.NUMERO_WHATSAPP || "52XXXXXXXXXX";
const MENSAJE_WHATSAPP = "Hola, quiero agendar una valoración dental.";

// Si hay llaves de Supabase y cargó la librería, usamos la base de datos real.
// Si no, la agenda funciona en MODO DEMO (no guarda nada).
const db =
  CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY && window.supabase
    ? window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY)
    : null;

function enlaceWa(mensaje) {
  return "https://wa.me/" + NUMERO_WHATSAPP + "?text=" + encodeURIComponent(mensaje);
}

// =========================================================
// 1. Todos los botones con la clase "js-whatsapp" abren WhatsApp
// =========================================================
document.querySelectorAll(".js-whatsapp").forEach(function (boton) {
  boton.href = enlaceWa(MENSAJE_WHATSAPP);
  boton.target = "_blank";
  boton.rel = "noopener";
});

// =========================================================
// 1b. Botones de servicio: bajan a la agenda con el tratamiento ya elegido
//     Cada botón trae su servicio en el atributo data-servicio
// =========================================================
const SERVICIO_A_TRATAMIENTO = {
  "odontología general": "valoracion",
  "estética dental": "blanqueamiento",
  "ortodoncia o restauración": "ortodoncia"
};
document.querySelectorAll(".js-servicio").forEach(function (boton) {
  boton.href = "#agenda";
  boton.addEventListener("click", function () {
    const id = SERVICIO_A_TRATAMIENTO[boton.dataset.servicio];
    if (id) elegirTratamiento(id);
  });
});

// =========================================================
// 2. Menú de celular: abrir y cerrar
// =========================================================
const menuBoton = document.getElementById("menuBoton");
const menu = document.getElementById("menu");

menuBoton.addEventListener("click", function () {
  const abierto = menu.classList.toggle("abierto");
  menuBoton.setAttribute("aria-expanded", abierto);
  menuBoton.setAttribute("aria-label", abierto ? "Cerrar menú" : "Abrir menú");
});

// Al tocar una opción del menú, se cierra
menu.querySelectorAll("a").forEach(function (enlace) {
  enlace.addEventListener("click", function () {
    menu.classList.remove("abierto");
    menuBoton.setAttribute("aria-expanded", false);
  });
});

// =========================================================
// 3. Aparecer al hacer scroll
//    IntersectionObserver avisa cuando un elemento entra en pantalla.
// =========================================================
const elementosAnimados = document.querySelectorAll(
  "main h2, .subtitulo, .tarjeta, .agenda__caja, .proceso__paso, .faq details, .doctora > *, .caso, .resena, .lista-precios li, .llamado, #ubicacion > *"
);

if ("IntersectionObserver" in window) {
  const observador = new IntersectionObserver(function (entradas) {
    entradas.forEach(function (entrada) {
      if (entrada.isIntersecting) {
        entrada.target.classList.add("visible");
        observador.unobserve(entrada.target); // solo se anima una vez
      }
    });
  }, { threshold: 0.15 });

  elementosAnimados.forEach(function (elemento, i) {
    elemento.classList.add("revelar");
    // Pequeño retraso escalonado para que no aparezcan todos al mismo tiempo
    elemento.style.transitionDelay = (i % 3) * 0.1 + "s";
    observador.observe(elemento);
  });
}

// =========================================================
// 4. Año automático en el pie de página
// =========================================================
document.getElementById("anio").textContent = new Date().getFullYear();

// =========================================================
// 5. AGENDA DE CITAS
//    Paso a paso: tratamiento -> día -> hora -> datos -> apartar.
//    - Con base de datos: guarda la cita en Supabase y lee qué
//      horarios ya están ocupados.
//    - En modo demo: los ocupados se inventan con una "semilla"
//      (siempre salen igual para el mismo día) y al final abre WhatsApp.
// =========================================================
const TRATAMIENTOS = [
  { id: "valoracion",     nombre: "Valoración",               duracion: "30 min", precio: "$400" },
  { id: "limpieza",       nombre: "Limpieza dental",          duracion: "45 min", precio: "$700" },
  { id: "resina",         nombre: "Resina",                   duracion: "45 min", precio: "$800" },
  { id: "blanqueamiento", nombre: "Blanqueamiento",           duracion: "90 min", precio: "$2,500" },
  { id: "ortodoncia",     nombre: "Valoración de ortodoncia", duracion: "45 min", precio: "$400" },
  { id: "dolor",          nombre: "Tengo dolor (urgencia)",   duracion: "30 min", precio: "$400" }
];

// Horario: lunes a viernes 9 a 19 (última cita 18:00), sábado 9 a 14 (última 13:00), domingo cerrado
const HORAS_SEMANA = ["9:00","10:00","11:00","12:00","13:00","16:00","17:00","18:00"];
const HORAS_SABADO = ["9:00","10:00","11:00","12:00","13:00"];
const DIAS_A_MOSTRAR = 10;

const NOMBRES_DIA = ["Dom","Lun","Mar","Mié","Jue","Vie","Sáb"];
const NOMBRES_DIA_LARGO = ["domingo","lunes","martes","miércoles","jueves","viernes","sábado"];
const NOMBRES_MES = ["ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic"];

// --- Captcha de Cloudflare (Turnstile) ---
// Solo se usa si hay base de datos y Site Key en config.js.
const USA_CAPTCHA = !!(db && CONFIG.TURNSTILE_SITE_KEY);
let tokenCaptcha = null;
let widgetCaptcha = null;

function reiniciarCaptcha() {
  tokenCaptcha = null;
  if (window.turnstile && widgetCaptcha !== null) window.turnstile.reset(widgetCaptcha);
}

if (USA_CAPTCHA) {
  // Cloudflare llama a esta función cuando su script terminó de cargar
  window.captchaListo = function () {
    widgetCaptcha = window.turnstile.render("#captcha", {
      sitekey: CONFIG.TURNSTILE_SITE_KEY,
      language: "es",
      callback: function (token) { tokenCaptcha = token; actualizarResumen(); },
      "expired-callback": function () { tokenCaptcha = null; actualizarResumen(); },
      "error-callback": function () { tokenCaptcha = null; actualizarResumen(); }
    });
  };
  const s = document.createElement("script");
  s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=captchaListo";
  s.async = true;
  document.head.appendChild(s);
} else {
  document.getElementById("captcha").hidden = true;
}

const cita = { tratamiento: null, dia: null, hora: null };
let ocupadosReales = new Set(); // "2026-12-17 10:00" (solo con base de datos)
let guardando = false;

const cajaTratamiento = document.getElementById("opcTratamiento");
const cajaDia = document.getElementById("opcDia");
const cajaHora = document.getElementById("opcHora");
const ayudaHora = document.getElementById("ayudaHora");
const campoNombre = document.getElementById("campoNombre");
const campoTelefono = document.getElementById("campoTelefono");
const campoPrimera = document.getElementById("campoPrimera");
const btnConfirmar = document.getElementById("btnConfirmar");
const notaFalta = document.getElementById("notaFalta");
const citaExito = document.getElementById("citaExito");

// --- Utilidades de fecha (en hora local, no en UTC) ---
function claveFecha(f) { // 2026-12-17
  return f.getFullYear() + "-" + String(f.getMonth() + 1).padStart(2, "0") + "-" + String(f.getDate()).padStart(2, "0");
}
function horaDosDigitos(h) { // "9:00" -> "09:00"
  return h.padStart(5, "0");
}
function textoFecha(f) {
  return NOMBRES_DIA_LARGO[f.getDay()] + " " + f.getDate() + " de " + NOMBRES_MES[f.getMonth()];
}

// --- Paso 1: tratamientos ---
TRATAMIENTOS.forEach(function (t) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "opcion";
  b.dataset.id = t.id;
  b.setAttribute("aria-pressed", "false");
  b.innerHTML = '<span class="opcion__nombre">' + t.nombre + '</span>' +
                '<span class="opcion__dato">' + t.duracion + ' · desde ' + t.precio + '</span>';
  b.addEventListener("click", function () { elegirTratamiento(t.id); });
  cajaTratamiento.appendChild(b);
});

function elegirTratamiento(id) {
  cita.tratamiento = TRATAMIENTOS.find(function (t) { return t.id === id; });
  marcar(cajaTratamiento, id);
  actualizarResumen();
}

// --- Paso 2: días (los próximos días hábiles, sin domingo) ---
function proximosDias() {
  const dias = [];
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  while (dias.length < DIAS_A_MOSTRAR) {
    if (d.getDay() !== 0) dias.push(new Date(d));
    d.setDate(d.getDate() + 1);
  }
  return dias;
}
const DIAS = proximosDias();

DIAS.forEach(function (fecha, i) {
  const clave = claveFecha(fecha);
  const b = document.createElement("button");
  b.type = "button";
  b.className = "dia";
  b.dataset.id = clave;
  b.setAttribute("aria-pressed", "false");
  const etiqueta = i === 0 && fecha.toDateString() === new Date().toDateString() ? "Hoy" : NOMBRES_DIA[fecha.getDay()];
  b.innerHTML = '<span class="dia__nombre">' + etiqueta + '</span>' +
                '<span class="dia__num">' + fecha.getDate() + '</span>' +
                '<span class="dia__mes">' + NOMBRES_MES[fecha.getMonth()] + '</span>';
  b.addEventListener("click", function () {
    cita.dia = fecha;
    cita.hora = null;
    marcar(cajaDia, clave);
    pintarHoras();
    actualizarResumen();
  });
  cajaDia.appendChild(b);
});

// --- Paso 3: horas del día elegido ---
function ocupado(fecha, hora) {
  if (db) return ocupadosReales.has(claveFecha(fecha) + " " + horaDosDigitos(hora));
  // Modo demo: número "al azar" pero fijo para cada día y hora
  const texto = fecha.toDateString() + hora;
  let n = 0;
  for (let i = 0; i < texto.length; i++) n = (n * 31 + texto.charCodeAt(i)) % 1000;
  return n % 3 === 0; // más o menos 1 de cada 3 está ocupado
}

function pintarHoras() {
  if (!cita.dia) return;
  cajaHora.innerHTML = "";
  const horas = cita.dia.getDay() === 6 ? HORAS_SABADO : HORAS_SEMANA;
  const ahora = new Date();
  let libres = 0;
  horas.forEach(function (h) {
    const partes = h.split(":");
    const momento = new Date(cita.dia);
    momento.setHours(+partes[0], +partes[1]);
    const yaPaso = momento <= ahora;
    const noDisponible = yaPaso || ocupado(cita.dia, h);
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hora";
    b.dataset.id = h;
    b.textContent = h;
    b.disabled = noDisponible;
    b.setAttribute("aria-pressed", "false");
    if (noDisponible) b.title = yaPaso ? "Ya pasó" : "Ocupado";
    else libres++;
    b.addEventListener("click", function () {
      cita.hora = h;
      marcar(cajaHora, h);
      actualizarResumen();
    });
    cajaHora.appendChild(b);
  });
  // Si la hora elegida se ocupó mientras tanto, se quita
  if (cita.hora && ocupado(cita.dia, cita.hora)) cita.hora = null;
  if (cita.hora) marcar(cajaHora, cita.hora);
  ayudaHora.textContent = libres
    ? libres + " horarios libres el " + NOMBRES_DIA_LARGO[cita.dia.getDay()] + ". Los tachados ya están ocupados."
    : "Ya no hay lugar este día. Prueba con otro.";
}

// Pide a la base de datos qué horarios ya están apartados (sin nombres ni teléfonos)
async function cargarOcupados() {
  if (!db) return;
  const { data, error } = await db.rpc("horarios_ocupados", {
    desde: claveFecha(DIAS[0]),
    hasta: claveFecha(DIAS[DIAS.length - 1])
  });
  if (error) { console.error("No se pudieron leer los horarios:", error.message); return; }
  ocupadosReales = new Set(data.map(function (fila) { return fila.fecha + " " + fila.hora.slice(0, 5); }));
  pintarHoras();
  actualizarResumen();
}

// --- Utilidad: marcar el botón elegido dentro de un grupo ---
function marcar(caja, id) {
  caja.querySelectorAll("button").forEach(function (b) {
    const elegido = b.dataset.id === id;
    b.classList.toggle("elegido", elegido);
    b.setAttribute("aria-pressed", elegido);
  });
}

// --- Resumen y botón de apartar ---
// Acepta "449-123-4567", "449 123 4567" o "+52 449 123 4567" y deja solo los 10 dígitos
function telefonoLimpio() {
  let n = campoTelefono.value.replace(/\D/g, "");
  if (n.length > 10 && n.startsWith("52")) n = n.slice(2);
  return n;
}

function actualizarResumen() {
  const t = cita.tratamiento;
  document.getElementById("resTratamiento").textContent = t ? t.nombre : "—";
  document.getElementById("resDuracion").textContent = t ? t.duracion : "—";
  document.getElementById("resPrecio").textContent = t ? t.precio : "—";
  document.getElementById("resDia").textContent = cita.dia ? textoFecha(cita.dia) : "—";
  document.getElementById("resHora").textContent = cita.hora ? cita.hora + " h" : "—";

  const falta = [];
  if (!t) falta.push("tratamiento");
  if (!cita.dia) falta.push("día");
  if (!cita.hora) falta.push("hora");
  if (campoNombre.value.trim().length < 2) falta.push("nombre");
  if (telefonoLimpio().length !== 10) falta.push("WhatsApp de 10 dígitos");
  if (USA_CAPTCHA && !tokenCaptcha) falta.push("verificación");

  btnConfirmar.disabled = falta.length > 0 || guardando;
  notaFalta.textContent = falta.length
    ? "Te falta: " + falta.join(", ") + "."
    : db ? "Listo. Tu horario se aparta al instante." : "Listo. Se abrirá WhatsApp con tu cita ya escrita.";
}

campoNombre.addEventListener("input", actualizarResumen);
campoTelefono.addEventListener("input", actualizarResumen);

function mensajeCita() {
  return "Hola, soy " + campoNombre.value.trim() + ". Quiero agendar una cita:\n" +
    "• Tratamiento: " + cita.tratamiento.nombre + "\n" +
    "• Día: " + textoFecha(cita.dia) + "\n" +
    "• Hora: " + cita.hora + " h\n" +
    "• " + campoPrimera.value + "\n" +
    "¿Me confirman, por favor?";
}

btnConfirmar.addEventListener("click", async function () {
  // MODO DEMO: solo abre WhatsApp
  if (!db) {
    window.open(enlaceWa(mensajeCita()), "_blank", "noopener");
    return;
  }

  // Trampa para bots: el campo "sitio web" está escondido. Una persona
  // nunca lo llena; un bot que llena todo, sí. Si viene lleno, fingimos
  // que se guardó, pero no mandamos nada.
  if (document.getElementById("campoSitio").value) {
    btnConfirmar.hidden = true; notaFalta.hidden = true; citaExito.hidden = false;
    return;
  }

  // CON BASE DE DATOS: guarda la cita
  guardando = true;
  btnConfirmar.textContent = "Apartando…";
  actualizarResumen();

  const datos = {
    fecha: claveFecha(cita.dia),
    hora: horaDosDigitos(cita.hora),
    tratamiento: cita.tratamiento.nombre,
    nombre: campoNombre.value.trim(),
    telefono: telefonoLimpio(),
    primera_vez: campoPrimera.selectedIndex === 0
  };

  // Con captcha: la cita pasa por la función "apartar-cita", que revisa
  // el captcha en el servidor. Sin captcha: directo a la tabla.
  let codigoError = null;
  if (USA_CAPTCHA) {
    const { error } = await db.functions.invoke("apartar-cita", { body: Object.assign({ token: tokenCaptcha }, datos) });
    if (error) {
      codigoError = "SERVIDOR";
      try { codigoError = (await error.context.json()).error || codigoError; } catch (e) {}
    }
    reiniciarCaptcha(); // cada token sirve una sola vez
  } else {
    const { error } = await db.from("citas").insert(datos);
    if (error) {
      const m = error.message || "";
      codigoError = error.code === "23505" ? "OCUPADO" :
        m.includes("LIMITE_TELEFONO") ? "LIMITE_TELEFONO" :
        m.includes("DEMASIADAS_CITAS") ? "DEMASIADAS_CITAS" : "SERVIDOR";
    }
  }

  guardando = false;
  btnConfirmar.textContent = "Apartar mi cita";

  if (codigoError) {
    await cargarOcupados(); // primero refrescamos los horarios y luego mostramos el aviso
    const MENSAJES = {
      OCUPADO: "Alguien acaba de apartar esa hora. Elige otra, por favor.",
      LIMITE_TELEFONO: "Ese WhatsApp ya tiene una cita apartada. Para cambiarla, escríbenos por WhatsApp.",
      DEMASIADAS_CITAS: "La agenda en línea está muy ocupada en este momento. Escríbenos por WhatsApp y te damos lugar.",
      CAPTCHA: "No pudimos verificar que eres una persona. Vuelve a marcar la verificación e intenta de nuevo."
    };
    notaFalta.textContent = MENSAJES[codigoError] || "No se pudo guardar tu cita. Intenta de nuevo o escríbenos por WhatsApp.";
    notaFalta.classList.add("resumen__nota--error");
    return;
  }

  // Éxito: mostramos la confirmación
  document.getElementById("btnAvisarWhatsApp").href = enlaceWa(mensajeCita());
  btnConfirmar.hidden = true;
  notaFalta.hidden = true;
  citaExito.hidden = false;
  await cargarOcupados();
});

document.getElementById("btnOtraCita").addEventListener("click", function () {
  cita.tratamiento = null; cita.dia = null; cita.hora = null;
  [cajaTratamiento, cajaDia].forEach(function (c) { marcar(c, null); });
  cajaHora.innerHTML = "";
  ayudaHora.textContent = "Primero elige un día.";
  citaExito.hidden = true;
  btnConfirmar.hidden = false;
  notaFalta.hidden = false;
  notaFalta.classList.remove("resumen__nota--error");
  actualizarResumen();
});

[campoNombre, campoTelefono].forEach(function (c) {
  c.addEventListener("input", function () { notaFalta.classList.remove("resumen__nota--error"); });
});

actualizarResumen();
cargarOcupados();

// =========================================================
// 6. COMPARADOR ANTES / DESPUÉS
//    El control deslizable cambia la variable CSS --pos.
// =========================================================
document.querySelectorAll(".comparador").forEach(function (comp) {
  const control = comp.querySelector(".comparador__control");
  control.addEventListener("input", function () {
    comp.style.setProperty("--pos", control.value + "%");
  });
});
