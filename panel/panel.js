// =========================================================
// PANEL DEL CONSULTORIO
// - Con llaves de Supabase en config.js: datos reales, login real
//   y avisos en tiempo real cuando llega una cita.
// - Sin llaves: MODO DEMO con citas de ejemplo (para enseñarlo).
// =========================================================
const CONFIG = window.CONFIG || {};
// DEMO solo si config.js NO tiene llaves. Si tiene llaves pero la librería no
// cargó (sin señal, bloqueador), es "CAÍDO": NUNCA mostramos pacientes de ejemplo.
const TIENE_LLAVES = !!(CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY);
const CAIDO = TIENE_LLAVES && !window.supabase;
const db = TIENE_LLAVES && window.supabase ? window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY) : null;
const DEMO = !TIENE_LLAVES;

const DIAS = ["domingo","lunes","martes","miércoles","jueves","viernes","sábado"];
const MESES = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
const ESTADOS = {
  pendiente:  "Por confirmar",
  confirmada: "Confirmada",
  cancelada:  "Cancelada",
  atendida:   "Atendida",
  no_asistio: "No asistió"
};

let citas = [];          // todas las citas cargadas
let vista = "hoy";       // pestaña activa
let canal = null;        // conexión en tiempo real

const $ = function (id) { return document.getElementById(id); };

// ---------- Utilidades ----------
function claveFecha(f) {
  return f.getFullYear() + "-" + String(f.getMonth() + 1).padStart(2, "0") + "-" + String(f.getDate()).padStart(2, "0");
}
// "Hoy" siempre es el de México (zona del consultorio), aunque el celular tenga otra hora
function hoyMexico() {
  const p = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
  return new Date(+p.year, +p.month - 1, +p.day);
}
function sumarDias(n) { const d = hoyMexico(); d.setDate(d.getDate() + n); return claveFecha(d); }
function fechaBonita(clave) {
  const p = clave.split("-");
  const f = new Date(+p[0], +p[1] - 1, +p[2]);
  return DIAS[f.getDay()] + " " + f.getDate() + " de " + MESES[f.getMonth()];
}
// IMPORTANTE: los nombres los escribe el público. Se "escapan" para que
// nadie pueda meter código en el panel (ataque XSS).
function seguro(texto) {
  return String(texto).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function toast(texto) {
  const t = $("toast");
  t.textContent = texto;
  t.hidden = false;
  clearTimeout(toast.temporizador);
  toast.temporizador = setTimeout(function () { t.hidden = true; }, 3500);
}
function enlaceWa(telefono, mensaje) {
  return "https://wa.me/52" + encodeURIComponent(String(telefono).replace(/\D/g, "")) + "?text=" + encodeURIComponent(mensaje);
}

document.querySelectorAll(".js-nombre-consultorio").forEach(function (el) {
  el.textContent = CONFIG.NOMBRE_CONSULTORIO || "Consultorio";
});
const hoy = hoyMexico();
$("fechaHoy").textContent = "Hoy, " + DIAS[hoy.getDay()] + " " + hoy.getDate() + " de " + MESES[hoy.getMonth()];

// =========================================================
// 1. SESIÓN
// =========================================================
async function iniciar() {
  if (CAIDO) { $("pantallaCaido").hidden = false; return; }
  if (DEMO) {
    $("loginDemo").hidden = false;
    $("selloDemo").hidden = false;
    mostrar(sessionStorageSeguro("demo") ? "app" : "login");
    return;
  }
  const { data } = await db.auth.getSession();
  mostrar(data.session ? "app" : "login");
}

function sessionStorageSeguro(clave, valor) {
  try {
    if (valor === undefined) return sessionStorage.getItem(clave);
    if (valor === null) sessionStorage.removeItem(clave); else sessionStorage.setItem(clave, valor);
  } catch (e) { return null; }
}

function mostrar(pantalla) {
  $("pantallaLogin").hidden = pantalla !== "login";
  $("pantallaApp").hidden = pantalla !== "app";
  if (pantalla === "app") arrancarPanel();
}

$("formLogin").addEventListener("submit", async function (e) {
  e.preventDefault();
  $("loginError").textContent = "";
  if (DEMO) { sessionStorageSeguro("demo", "1"); mostrar("app"); return; }

  $("btnEntrar").disabled = true;
  const { error } = await db.auth.signInWithPassword({
    email: $("loginCorreo").value.trim(),
    password: $("loginClave").value
  });
  $("btnEntrar").disabled = false;
  if (error) { $("loginError").textContent = "Correo o contraseña incorrectos."; return; }

  // ¿Esta cuenta es personal del consultorio?
  const { data: esPersonal } = await db.rpc("es_personal");
  if (!esPersonal) {
    await db.auth.signOut();
    $("loginError").textContent = "Esta cuenta no tiene acceso al consultorio.";
    return;
  }
  mostrar("app");
});

$("btnSalir").addEventListener("click", async function () {
  if (canal) { db.removeChannel(canal); canal = null; }
  if (DEMO) sessionStorageSeguro("demo", null);
  else {
    // Al cerrar sesión, este celular deja de recibir avisos
    try {
      const reg = await registroDelSW();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) { await db.from("suscripciones_push").delete().eq("endpoint", sub.endpoint); await sub.unsubscribe(); }
    } catch (e) { /* si falla, igual cerramos sesión */ }
    await db.auth.signOut();
  }
  citas = []; espera = []; revisiones = [];
  mostrar("login");
});

// =========================================================
// 2. CARGAR CITAS
// =========================================================
async function arrancarPanel() {
  escucharCitasNuevas();   // primero escuchamos (así no se pierde una cita que llegue mientras cargamos)
  await cargarCitas();
  cargarBloqueos();
  cargarEspera();          // lista de espera (sección 7)
  cargarRevisiones();      // revisiones de 6 meses (sección 8)
  cargarReporteDelMes();
  prepararAvisos();
}

// Cuando el doctor vuelve a abrir la app (el celular "dormido" pierde la conexión),
// recargamos todo para no perder citas que llegaron mientras tanto
document.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "visible" && !$("pantallaApp").hidden) { cargarCitas(); cargarBloqueos(); cargarEspera(); }
});

async function cargarCitas() {
  if (DEMO) { if (!citas.length) citas = citasDeEjemplo(); pintar(); return; }

  // De hoy a 60 días
  const { data, error } = await db
    .from("citas")
    .select("*")
    .gte("fecha", sumarDias(0))
    .lte("fecha", sumarDias(60))
    .order("fecha").order("hora");
  if (error) { toast("No se pudieron cargar las citas."); console.error(error); return; }
  citas = data;
  pintar();
}

// Tiempo real: cuando un paciente aparta (o algo cambia), el panel se entera solo
function escucharCitasNuevas() {
  if (DEMO) {
    // Simulamos que llega una cita a los 6 segundos para enseñar el aviso
    if (!escucharCitasNuevas.yaSimulado) {
      escucharCitasNuevas.yaSimulado = true;
      setTimeout(function () {
        llegoCita({ id: 999, fecha: sumarDias(1), hora: "17:00:00", tratamiento: "Blanqueamiento", nombre: "Sofía Ramírez", telefono: "4491112233", primera_vez: true, estado: "pendiente" });
      }, 6000);
    }
    return;
  }
  if (canal) return;
  canal = db.channel("citas-panel")
    .on("postgres_changes", { event: "*", schema: "public", table: "citas" }, function (cambio) {
      if (cambio.eventType === "INSERT") llegoCita(cambio.new);
      else if (cambio.eventType === "UPDATE") {
        const i = citas.findIndex(function (c) { return c.id === cambio.new.id; });
        if (i >= 0) { citas[i] = cambio.new; pintar(); }
      }
    })
    .subscribe(function (estado) {
      if (estado === "SUBSCRIBED") cargarCitas(); // (re)conectado: traemos lo que haya cambiado
    });
}

function llegoCita(nueva) {
  if (citas.some(function (c) { return c.id === nueva.id; })) return; // ya la teníamos
  citas.push(nueva);
  citas.sort(function (a, b) { return (a.fecha + a.hora).localeCompare(b.fecha + b.hora); });
  pintar(nueva.id);
  const texto = nueva.nombre + " · " + nueva.tratamiento + " · " + fechaBonita(nueva.fecha) + ", " + nueva.hora.slice(0, 5);
  toast("Nueva cita: " + texto);
  // mismo "tag" que el aviso del servidor: si llegan los dos, se ve UNA sola notificación
  notificar("Nueva cita", texto, "cita-" + nueva.id);
}

// =========================================================
// 3. DIBUJAR LA LISTA
// =========================================================
function citasDeLaVista() {
  const hoyClave = sumarDias(0), mananaClave = sumarDias(1);
  if (vista === "hoy") return citas.filter(function (c) { return c.fecha === hoyClave; });
  if (vista === "manana") return citas.filter(function (c) { return c.fecha === mananaClave; });
  if (vista === "pendientes") return citas.filter(function (c) { return c.estado === "pendiente"; });
  return citas.filter(function (c) { return c.fecha > mananaClave && c.estado !== "cancelada"; });
}

function pintar(idNueva) {
  const hoyClave = sumarDias(0), mananaClave = sumarDias(1);
  const activas = citas.filter(function (c) { return c.estado !== "cancelada"; });
  $("cifraHoy").textContent = activas.filter(function (c) { return c.fecha === hoyClave; }).length;
  $("cifraManana").textContent = activas.filter(function (c) { return c.fecha === mananaClave; }).length;
  const pendientes = citas.filter(function (c) { return c.estado === "pendiente"; }).length;
  $("cifraPendientes").textContent = pendientes;
  $("burbujaPendientes").textContent = pendientes;
  $("burbujaPendientes").hidden = pendientes === 0;
  pintarBurbujas();

  const lista = $("lista");
  // Las pestañas nuevas dibujan otra cosa (no citas)
  if (vista === "espera") { lista.innerHTML = htmlEspera(); return; }
  if (vista === "revisiones") { lista.innerHTML = htmlRevisiones(); return; }
  const visibles = citasDeLaVista();
  if (!visibles.length) {
    const mensajes = {
      hoy: ["Sin citas hoy", "Cuando un paciente aparte, aparece aquí al instante."],
      manana: ["Sin citas mañana", "Todavía nadie ha apartado para mañana."],
      proximas: ["Sin citas próximas", "Aquí verás las citas de los siguientes días."],
      pendientes: ["Todo confirmado", "No tienes citas por confirmar."]
    }[vista];
    lista.innerHTML = '<div class="vacio"><strong>' + mensajes[0] + '</strong>' + mensajes[1] + '</div>';
    return;
  }

  let html = "", grupoActual = "";
  const conGrupos = vista === "proximas" || vista === "pendientes";
  visibles.forEach(function (c) {
    if (conGrupos && c.fecha !== grupoActual) {
      grupoActual = c.fecha;
      html += '<h2 class="grupo">' + fechaBonita(c.fecha) + '</h2>';
    }
    html += tarjeta(c, c.id === idNueva);
  });
  lista.innerHTML = html;
}

function tarjeta(c, esNueva) {
  const apagada = c.estado === "cancelada" || c.estado === "no_asistio";
  const tel = seguro(c.telefono);
  const telBonito = tel.slice(0, 3) + " " + tel.slice(3, 6) + " " + tel.slice(6);
  return '' +
    '<article class="cita' + (apagada ? " cita--apagada" : "") + (esNueva ? " cita--nueva" : "") + '">' +
      '<div class="cita__hora">' + seguro(c.hora.slice(0, 5)) + '<small>h</small></div>' +
      '<div class="cita__cabeza">' +
        '<span class="cita__nombre">' + seguro(c.nombre) + '</span>' +
        '<span class="chip chip--' + seguro(c.estado) + '">' + ESTADOS[c.estado] + '</span>' +
        (c.primera_vez ? '<span class="chip chip--primera">Primera vez</span>' : '') +
        (c.anticipo > 0
          ? (c.anticipo_pagado
              ? '<span class="chip chip--confirmada">Anticipo pagado $' + Number(c.anticipo) + '</span>'
              : '<span class="chip chip--pendiente">Esperando anticipo $' + Number(c.anticipo) + '</span>')
          : '') +
      '</div>' +
      '<div class="cita__detalle">' +
        '<span>' + seguro(c.tratamiento) + '</span>' +
        '<a href="tel:+52' + tel + '">' + telBonito + '</a>' +
      '</div>' +
      (c.notas ? '<p class="cita__nota">' + seguro(c.notas) + '</p>' : '') +
      '<div class="cita__acciones">' + acciones(c) + '</div>' +
    '</article>';
}

// Botones según el estado de la cita
function acciones(c) {
  const id = c.id;
  const b = function (estado, texto, clase) {
    return '<button class="btn ' + clase + '" data-id="' + id + '" data-estado="' + estado + '">' + texto + '</button>';
  };
  const wa = function (texto, mensaje) {
    return '<a class="btn btn--borde" target="_blank" rel="noopener" href="' + enlaceWa(c.telefono, mensaje) + '">' + texto + '</a>';
  };
  const cuando = fechaBonita(c.fecha) + " a las " + c.hora.slice(0, 5);
  const consultorio = CONFIG.NOMBRE_CONSULTORIO || "el consultorio";
  const donde = CONFIG.DIRECCION ? " (" + CONFIG.DIRECCION + ")" : "";
  const motivo = /urgencia/i.test(c.tratamiento) ? "atención de urgencia" : c.tratamiento;

  if (c.estado === "pendiente") {
    return b("confirmada", "Confirmar", "btn--verde") +
      wa("Avisar por WhatsApp", "Hola " + c.nombre + ", tu cita para " + motivo + " quedó confirmada: " + cuando + " en " + consultorio + donde + ". Llega 10 minutos antes. Si no puedes venir, avísanos por aquí.") +
      b("cancelada", "Cancelar", "btn--peligro");
  }
  if (c.estado === "confirmada") {
    return b("atendida", "Atendida", "btn--primario") +
      wa("Mandar recordatorio", mensajeRecordatorio(c)) +
      b("no_asistio", "No asistió", "btn--borde") +
      b("cancelada", "Cancelar", "btn--peligro");
  }
  return b("pendiente", "Reabrir", "btn--fantasma");
}

function mensajeRecordatorio(c) {
  const motivo = /urgencia/i.test(c.tratamiento) ? "atención de urgencia" : c.tratamiento;
  return "Hola " + c.nombre + ", te recordamos tu cita para " + motivo + " el " + fechaBonita(c.fecha) +
    " a las " + c.hora.slice(0, 5) + " en " + (CONFIG.NOMBRE_CONSULTORIO || "el consultorio") +
    ". ¿Nos confirmas? Responde SÍ, o escríbenos para cambiar el horario.";
}

// Un solo "escuchador" para todos los botones de estado
$("lista").addEventListener("click", async function (e) {
  const boton = e.target.closest("button[data-estado]");
  if (!boton) return;
  const id = Number(boton.dataset.id);
  const estado = boton.dataset.estado;
  boton.disabled = true;

  if (!DEMO) {
    const { error } = await db.from("citas").update({ estado: estado }).eq("id", id);
    if (error) {
      boton.disabled = false;
      toast(error.code === "23505" ? "Ese horario ya lo ocupa otra cita." : "No se pudo guardar el cambio.");
      return;
    }
  }
  const c = citas.find(function (x) { return x.id === id; });
  if (c) c.estado = estado;
  pintar();
  toast("Cita de " + (c ? c.nombre : "") + ": " + ESTADOS[estado].toLowerCase() + ".");
  // Se liberó un lugar: ¿alguien lo está esperando? (sección 7)
  if (estado === "cancelada" && c) mostrarQuienEspera(c);
});

// Pestañas
document.querySelectorAll(".pestana").forEach(function (p) {
  p.addEventListener("click", function () {
    vista = p.dataset.vista;
    document.querySelectorAll(".pestana").forEach(function (x) {
      x.classList.toggle("activa", x === p);
      x.setAttribute("aria-selected", x === p);
    });
    pintar();
  });
});

// =========================================================
// 4. AVISOS (notificaciones) E INSTALAR COMO APP
// =========================================================
let registroSW = null;
// Regresa el service worker si existe, sin quedarse esperando para siempre
async function registroDelSW() {
  if (registroSW) return registroSW;
  if (!("serviceWorker" in navigator)) return null;
  try { return (await navigator.serviceWorker.getRegistration()) || null; } catch (e) { return null; }
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then(function (r) { registroSW = r; }).catch(function () {});
}

async function prepararAvisos() {
  // Notificaciones: mostramos el aviso si faltan permisos o si este celular
  // todavía no está registrado para recibir avisos con la app cerrada
  if ("Notification" in window && Notification.permission !== "denied") {
    const registrado = await celularRegistrado();
    $("avisoNotif").hidden = Notification.permission === "granted" && registrado;
  }

  // Instalar: Android/Chrome da un evento; en iPhone se hace desde "Compartir"
  const yaInstalada = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const esIphone = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (!yaInstalada && esIphone) {
    $("textoInstalar").textContent = "En Safari: toca Compartir y luego “Agregar a inicio”.";
    $("btnInstalar").hidden = true;
    $("avisoInstalar").hidden = false;
  }
}

// ¿Este celular ya está suscrito a los avisos (Web Push)?
async function celularRegistrado() {
  if (DEMO || !CONFIG.VAPID_PUBLIC_KEY || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return Notification.permission === "granted";
  }
  const reg = await registroDelSW();
  return !!(reg && await reg.pushManager.getSubscription());
}

// La llave pública viene en "base64 para URL"; el navegador la quiere en bytes
function llaveEnBytes(base64) {
  const relleno = "=".repeat((4 - (base64.length % 4)) % 4);
  const texto = atob((base64 + relleno).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(texto, function (c) { return c.charCodeAt(0); });
}

function nombreDispositivo() {
  const ua = navigator.userAgent;
  const so = /android/i.test(ua) ? "Android" : /iphone|ipad/i.test(ua) ? "iPhone" : /windows/i.test(ua) ? "Windows" : /mac/i.test(ua) ? "Mac" : "Otro";
  const nav = /edg/i.test(ua) ? "Edge" : /chrome|crios/i.test(ua) ? "Chrome" : /firefox/i.test(ua) ? "Firefox" : /safari/i.test(ua) ? "Safari" : "Navegador";
  return so + " · " + nav;
}

$("btnNotif").addEventListener("click", async function () {
  const permiso = await Notification.requestPermission();
  if (permiso !== "granted") {
    $("avisoNotif").hidden = true;
    toast("Puedes activarlos después en los ajustes del navegador.");
    return;
  }

  // Avisos con la app cerrada: registramos este celular en la base de datos
  if (!DEMO && CONFIG.VAPID_PUBLIC_KEY && "PushManager" in window) {
    $("btnNotif").disabled = true;
    try {
      const reg = await registroDelSW();
      if (!reg) throw new Error("Sin service worker");
      const sub = (await reg.pushManager.getSubscription()) ||
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: llaveEnBytes(CONFIG.VAPID_PUBLIC_KEY) }));
      const datos = sub.toJSON();
      const { error } = await db.from("suscripciones_push").upsert({
        endpoint: datos.endpoint, p256dh: datos.keys.p256dh, auth: datos.keys.auth, dispositivo: nombreDispositivo()
      }, { onConflict: "endpoint" });
      if (error) throw error;
    } catch (e) {
      console.error(e);
      $("btnNotif").disabled = false;
      toast("No se pudieron activar los avisos. Intenta de nuevo.");
      return;
    }
  } else if (!DEMO && /iphone|ipad/i.test(navigator.userAgent) && !("PushManager" in window)) {
    toast("En iPhone, primero agrega el panel a inicio y ábrelo desde ahí.");
  }

  $("avisoNotif").hidden = true;
  notificar("Avisos activados", "Te avisaremos cuando llegue una cita nueva, aunque tengas la app cerrada.");
});

function notificar(titulo, texto, tag) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const opciones = { body: texto, icon: "icono-192.png", badge: "icono-192.png", tag: tag || ("aviso-" + Date.now()) };
  try {
    if (registroSW) registroSW.showNotification(titulo, opciones).catch(function () {});
    else new Notification(titulo, opciones);
  } catch (e) { /* si el navegador no deja, basta con el mensaje en pantalla */ }
}

let eventoInstalar = null;
window.addEventListener("beforeinstallprompt", function (e) {
  e.preventDefault();
  eventoInstalar = e;
  $("avisoInstalar").hidden = false;
});
$("btnInstalar").addEventListener("click", async function () {
  if (!eventoInstalar) return;
  eventoInstalar.prompt();
  await eventoInstalar.userChoice;
  eventoInstalar = null;
  $("avisoInstalar").hidden = true;
});

// =========================================================
// 5. DATOS DE EJEMPLO (solo modo demo)
// =========================================================
function citasDeEjemplo() {
  const h = sumarDias(0), m = sumarDias(1), p1 = sumarDias(2), p2 = sumarDias(4);
  let id = 1;
  const c = function (fecha, hora, tratamiento, nombre, telefono, estado, primera) {
    return { id: id++, fecha: fecha, hora: hora + ":00", tratamiento: tratamiento, nombre: nombre, telefono: telefono, estado: estado, primera_vez: primera };
  };
  return [
    c(h, "09:00", "Limpieza dental", "María González", "4491234567", "atendida", false),
    c(h, "11:00", "Valoración", "Jorge Ruiz", "4497654321", "confirmada", true),
    c(h, "13:00", "Resina", "Ana López", "4495558899", "confirmada", false),
    c(h, "17:00", "Tengo dolor (urgencia)", "Luis Herrera", "4493332211", "pendiente", true),
    Object.assign(c(m, "10:00", "Blanqueamiento", "Fernanda Díaz", "4496667788", "pendiente", false), { anticipo: 500, anticipo_pagado: true }),
    c(m, "12:00", "Valoración de ortodoncia", "Carlos Medina", "4494443322", "confirmada", true),
    c(p1, "09:00", "Limpieza dental", "Patricia Soto", "4492221100", "pendiente", true),
    c(p2, "16:00", "Resina", "Roberto Núñez", "4498889900", "confirmada", false)
  ];
}

// =========================================================
// 6. HERRAMIENTAS DEL CONSULTORIO
//    Lo que más pidieron el dentista y el estratega en la revisión.
// =========================================================
let bloqueos = [];            // días u horas bloqueados (de hoy en adelante)
let bloqueosDemo = [];        // en modo demo se guardan solo en memoria

// Abre y cierra las ventanas (<dialog>)
function abrir(id) { const v = $(id); if (v.showModal) v.showModal(); else v.setAttribute("open", ""); }
function cerrar(id) { const v = $(id); if (v.close) v.close(); else v.removeAttribute("open"); }
document.querySelectorAll("[data-cerrar]").forEach(function (b) {
  b.addEventListener("click", function () { cerrar(b.closest("dialog").id); });
});

// ---------- 6a. Agregar cita a mano (las que llegan por teléfono o en persona) ----------
$("btnNuevaCita").addEventListener("click", function () {
  $("formCita").reset();
  $("ncFecha").value = sumarDias(0);
  $("ncFecha").min = sumarDias(0);   // no se pueden agregar citas en el pasado
  $("ncError").textContent = "";
  abrir("ventanaCita");
});

$("formCita").addEventListener("submit", async function (e) {
  e.preventDefault();
  const nueva = {
    nombre: $("ncNombre").value.trim(),
    telefono: $("ncTelefono").value.replace(/\D/g, ""),
    tratamiento: $("ncTratamiento").value.trim(),
    fecha: $("ncFecha").value,
    hora: $("ncHora").value,
    estado: "confirmada",       // si la captura el consultorio, ya está confirmada
    primera_vez: false
  };
  if (nueva.telefono.length !== 10) { $("ncError").textContent = "El teléfono debe tener 10 dígitos."; return; }
  if (nueva.fecha < sumarDias(0)) { $("ncError").textContent = "La fecha ya pasó."; return; }

  if (DEMO) {
    nueva.id = Date.now(); nueva.hora += ":00"; nueva.origen = "consultorio";
    llegoCita(nueva);
  } else {
    const { data, error } = await db.from("citas").insert(nueva).select("*").single();
    if (error) {
      $("ncError").textContent = error.code === "23505" ? "Ya hay una cita a esa hora." : "No se pudo guardar. Revisa los datos.";
      return;
    }
    if (!citas.some(function (c) { return c.id === data.id; })) { citas.push(data); }
    citas.sort(function (a, b) { return (a.fecha + a.hora).localeCompare(b.fecha + b.hora); });
    pintar(data.id);
  }
  cerrar("ventanaCita");
  toast("Cita guardada: " + nueva.nombre + ", " + fechaBonita(nueva.fecha) + " " + nueva.hora.slice(0, 5));
});

// ---------- 6b. Bloquear día u hora ----------
$("btnBloquear").addEventListener("click", function () {
  $("formBloqueo").reset();
  delete $("formBloqueo").dataset.confirmado;
  $("blFecha").value = sumarDias(1);
  $("blFecha").min = sumarDias(0);
  $("blError").textContent = "";
  abrir("ventanaBloqueo");
});

$("formBloqueo").addEventListener("submit", async function (e) {
  e.preventDefault();
  const b = { fecha: $("blFecha").value, hora: $("blHora").value || null, motivo: $("blMotivo").value.trim() || null };
  if (b.fecha < sumarDias(0)) { $("blError").textContent = "La fecha ya pasó."; return; }
  // ¿Ya hay pacientes en ese día u hora? Avisamos antes de bloquear
  const afectadas = citas.filter(function (c) {
    return c.fecha === b.fecha && (c.estado === "pendiente" || c.estado === "confirmada") && (!b.hora || c.hora.slice(0, 5) === b.hora);
  });
  // La confirmación guarda QUÉ día y hora se confirmaron. Antes solo guardaba "ya
  // avisé": si la doctora veía el aviso del día A y luego cambiaba al día B (con
  // otros pacientes), el segundo toque bloqueaba B sin avisarle de nadie.
  const loQueSeBloquea = b.fecha + " " + (b.hora || "todo");
  if (afectadas.length && $("formBloqueo").dataset.confirmado !== loQueSeBloquea) {
    $("blError").textContent = "Ojo: ya hay " + afectadas.length + " cita(s) ese " + (b.hora ? "horario" : "día") +
      " (" + afectadas.map(function (c) { return c.nombre; }).join(", ") + "). El bloqueo no las cancela: avísales. Toca Bloquear otra vez para confirmar.";
    $("formBloqueo").dataset.confirmado = loQueSeBloquea;
    return;
  }
  delete $("formBloqueo").dataset.confirmado;
  if (DEMO) {
    b.id = Date.now(); bloqueosDemo.push(b);
  } else {
    const { error } = await db.from("bloqueos").insert(b);
    if (error) { $("blError").textContent = error.code === "23505" ? "Ese horario ya estaba bloqueado." : "No se pudo bloquear."; return; }
  }
  cerrar("ventanaBloqueo");
  toast("Bloqueado: " + fechaBonita(b.fecha) + (b.hora ? " " + b.hora : " (todo el día)"));
  cargarBloqueos();
});

async function cargarBloqueos() {
  if (DEMO) bloqueos = bloqueosDemo.slice();
  else {
    const { data, error } = await db.from("bloqueos").select("*").gte("fecha", sumarDias(0)).order("fecha").order("hora");
    if (error) return;
    bloqueos = data;
  }
  $("seccionBloqueos").hidden = bloqueos.length === 0;
  $("listaBloqueos").innerHTML = bloqueos.map(function (b) {
    return '<li><span><strong>' + fechaBonita(b.fecha) + '</strong> · ' + (b.hora ? seguro(b.hora.slice(0, 5)) : "todo el día") +
      (b.motivo ? ' · ' + seguro(b.motivo) : '') + '</span>' +
      '<button class="btn btn--fantasma" data-desbloquear="' + Number(b.id) + '">Quitar</button></li>';
  }).join("");
}

$("listaBloqueos").addEventListener("click", async function (e) {
  const boton = e.target.closest("[data-desbloquear]");
  if (!boton) return;
  const id = Number(boton.dataset.desbloquear);
  if (DEMO) bloqueosDemo = bloqueosDemo.filter(function (b) { return b.id !== id; });
  else {
    const { error } = await db.from("bloqueos").delete().eq("id", id);
    if (error) { toast("No se pudo quitar el bloqueo."); return; }
  }
  toast("Horario desbloqueado.");
  cargarBloqueos();
});

// ---------- 6c. Recordatorios de mañana, uno tras otro ----------
// Los navegadores no dejan abrir muchos WhatsApp a la vez, así que se
// abren de uno en uno: cada toque abre el siguiente con el mensaje escrito.
// La cola guarda solo los NÚMEROS de cita (id) y en cada toque se vuelve a revisar
// la cita: si mientras tanto se canceló o se movió de día, se salta. Antes se
// guardaba una "foto" vieja y se mandaba recordatorio a citas ya canceladas.
let colaRecordatorios = []; // ids de las citas que faltan
let totalCola = 0;          // cuántas había al empezar (para el "2 de 5")
let diaDeLaCola = null;     // para qué "mañana" se armó la cola
function tocaRecordatorio(c, manana) {
  return !!c && c.fecha === manana && (c.estado === "confirmada" || c.estado === "pendiente");
}
$("btnRecordatorios").addEventListener("click", function () {
  const manana = sumarDias(1);
  // Si cambió el día (el panel se quedó abierto desde ayer), la cola vieja no sirve
  if (diaDeLaCola !== manana) colaRecordatorios = [];
  const ibaAMedias = colaRecordatorios.length > 0;
  // Quitamos de la cola las citas que ya no tocan (canceladas o movidas de día)
  colaRecordatorios = colaRecordatorios.filter(function (id) {
    return tocaRecordatorio(citas.find(function (x) { return x.id === id; }), manana);
  });
  if (ibaAMedias && !colaRecordatorios.length) {
    $("btnRecordatorios").textContent = "Recordatorios de mañana";
    toast("Listo: las citas que faltaban ya no están activas para mañana.");
    return;
  }
  if (!colaRecordatorios.length) {
    colaRecordatorios = citas.filter(function (c) { return tocaRecordatorio(c, manana); })
      .map(function (c) { return c.id; });
    diaDeLaCola = manana;
    totalCola = colaRecordatorios.length;
    if (!totalCola) { toast("No hay citas mañana."); return; }
  }
  const id = colaRecordatorios.shift();
  const c = citas.find(function (x) { return x.id === id; });
  window.open(enlaceWa(c.telefono, mensajeRecordatorio(c)), "_blank", "noopener");
  const faltan = colaRecordatorios.length;
  $("btnRecordatorios").textContent = faltan
    ? "Siguiente recordatorio (" + (totalCola - faltan + 1) + " de " + totalCola + ")"
    : "Recordatorios de mañana";
  toast(faltan ? "Envía el mensaje y toca otra vez para el siguiente." : "¡Listo! Ya mandaste todos los de mañana.");
});

// ---------- 6d. Reporte del mes ----------
async function cargarReporteDelMes() {
  const hoy = hoyMexico();
  const inicio = claveFecha(new Date(hoy.getFullYear(), hoy.getMonth(), 1));
  const fin = claveFecha(new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0));
  $("tituloReporte").textContent = "Este mes (" + MESES[hoy.getMonth()] + ")";
  let delMes;
  if (DEMO) {
    // números de ejemplo para enseñar cómo se ve
    delMes = [];
    for (let i = 0; i < 23; i++) delMes.push({ origen: "web", estado: i < 15 ? "atendida" : i < 17 ? "no_asistio" : i < 19 ? "cancelada" : "confirmada" });
  } else {
    const { data, error } = await db.from("citas").select("origen, estado").gte("fecha", inicio).lte("fecha", fin);
    if (error) return;
    delMes = data;
  }
  const cuenta = function (f) { return delMes.filter(f).length; };
  $("repWeb").textContent = cuenta(function (c) { return c.origen === "web"; });
  $("repAtendidas").textContent = cuenta(function (c) { return c.estado === "atendida"; });
  $("repFaltas").textContent = cuenta(function (c) { return c.estado === "no_asistio"; });
  $("repCanceladas").textContent = cuenta(function (c) { return c.estado === "cancelada"; });
}

// =========================================================
// 7. LISTA DE ESPERA
//    Los pacientes se anotan desde la página cuando un día está lleno.
//    Aquí la doctora ve quién espera (en orden de llegada) y, cuando se
//    libera un lugar, le avisa con un toque: se abre WhatsApp con el mensaje
//    escrito (wa.me, gratis) y la anotación queda como "avisado".
// =========================================================
// ⚠️ Mismo horario que script.js (HORAS_SEMANA/HORAS_SABADO) y horario_valido en 02_reglas.sql
const HORAS_SEMANA = ["09:00", "10:00", "11:00", "12:00", "13:00", "16:00", "17:00", "18:00"];
const HORAS_SABADO = ["09:00", "10:00", "11:00", "12:00", "13:00"];
let espera = [];              // anotaciones activas (esperando o avisado), de hoy en adelante
let esperaDemo = null;        // en modo demo viven solo en memoria
let esperaError = false;      // true si no se pudo leer (por ejemplo, falta correr 02_reglas.sql)

function horaMexico() {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
}
function diaDeLaSemana(clave) { const p = clave.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]).getDay(); }
function telBonito(tel) { const t = String(tel); return t.slice(0, 3) + " " + t.slice(3, 6) + " " + t.slice(6); }
function porLlegada(a, b) { return String(a.creada_en).localeCompare(String(b.creada_en)); }

async function cargarEspera() {
  if (DEMO) {
    if (!esperaDemo) esperaDemo = esperaDeEjemplo();
    espera = esperaDemo.filter(function (e) { return e.estado !== "cerrada"; });
  } else {
    const { data, error } = await db.from("lista_espera").select("*").gte("fecha", sumarDias(0)).order("creada_en");
    esperaError = !!error;
    if (error) { console.error("No se pudo leer la lista de espera:", error.message); espera = []; }
    // Las cerradas no se muestran (se filtran aquí para que la consulta sea sencilla)
    else espera = (data || []).filter(function (e) { return e.estado !== "cerrada"; });
  }
  espera.sort(porLlegada);
  pintarBurbujas();
  if (vista === "espera") pintar();
}

function pintarBurbujas() {
  const nEspera = espera.filter(function (e) { return e.estado === "esperando"; }).length;
  $("burbujaEspera").textContent = nEspera;
  $("burbujaEspera").hidden = nEspera === 0;
  $("burbujaRevisiones").textContent = revisiones.length;
  $("burbujaRevisiones").hidden = revisiones.length === 0;
}

// ¿Qué horas de ese día están libres AHORA? (sin cita activa, sin bloqueo y que no hayan pasado)
function horasLibres(fecha) {
  const horas = diaDeLaSemana(fecha) === 6 ? HORAS_SABADO : diaDeLaSemana(fecha) === 0 ? [] : HORAS_SEMANA;
  const hoyClave = sumarDias(0), ahora = horaMexico();
  return horas.filter(function (h) {
    if (fecha < hoyClave || (fecha === hoyClave && h <= ahora)) return false;
    const conCita = citas.some(function (c) { return c.fecha === fecha && c.estado !== "cancelada" && String(c.hora).slice(0, 5) === h; });
    const bloqueada = bloqueos.some(function (b) { return b.fecha === fecha && (!b.hora || String(b.hora).slice(0, 5) === h); });
    return !conCita && !bloqueada;
  });
}

function mensajeLugarLibre(e, fecha, hora) {
  return "Hola " + e.nombre + ", se liberó un lugar el " + fechaBonita(fecha) + " a las " + hora + " en " +
    (CONFIG.NOMBRE_CONSULTORIO || "el consultorio") + ". ¿Lo quieres? Responde SÍ y te lo apartamos.";
}

// Una persona de la lista. "hora" = la hora libre que se le ofrece (null = ya no hay lugar ese día)
function filaEspera(e, lugar, hora) {
  const preferencia = e.hora ? "prefiere " + seguro(String(e.hora).slice(0, 5)) : "cualquier hora";
  const avisar = hora
    ? '<a class="btn btn--verde" target="_blank" rel="noopener" data-avisar-espera="' + Number(e.id) + '" href="' +
        enlaceWa(e.telefono, mensajeLugarLibre(e, e.fecha, hora)) + '">' + (e.estado === "avisado" ? "Avisar otra vez" : "Avisar por WhatsApp") +
        ' (' + seguro(hora) + ')</a>'
    : '<span class="espera-item__sin">Sin lugar libre ese día</span>';
  return '<li class="espera-item' + (e.estado === "avisado" ? " espera-item--avisado" : "") + '">' +
    '<span class="espera-item__lugar">' + lugar + '</span>' +
    '<div class="espera-item__datos">' +
      '<span class="cita__nombre">' + seguro(e.nombre) + '</span>' +
      (e.estado === "avisado" ? '<span class="chip chip--confirmada">Avisado</span>' : '<span class="chip chip--pendiente">Esperando</span>') +
      '<span class="espera-item__detalle">' + preferencia + ' · <a href="tel:+52' + seguro(e.telefono) + '">' + seguro(telBonito(e.telefono)) + '</a></span>' +
    '</div>' +
    '<div class="espera-item__acciones">' + avisar +
      '<button class="btn btn--fantasma" data-cerrar-espera="' + Number(e.id) + '">Quitar</button>' +
    '</div>' +
  '</li>';
}

// Pestaña "Lista de espera": agrupada por día, en orden de llegada
function htmlEspera() {
  if (esperaError) return '<div class="vacio"><strong>No se pudo leer la lista de espera</strong>Revisa tu internet. Si es la primera vez, corre el archivo 02_reglas.sql nuevo en Supabase.</div>';
  if (!espera.length) return '<div class="vacio"><strong>Nadie en lista de espera</strong>Cuando un día se llena, los pacientes pueden pedir que les avises si se libera un lugar.</div>';
  const dias = [];
  espera.forEach(function (e) { if (dias.indexOf(e.fecha) < 0) dias.push(e.fecha); });
  dias.sort();
  return dias.map(function (fecha) {
    const delDia = espera.filter(function (e) { return e.fecha === fecha; });
    const libres = horasLibres(fecha);
    return '<h2 class="grupo">' + fechaBonita(fecha) + ' · ' + delDia.length + (delDia.length === 1 ? " persona" : " personas") + '</h2>' +
      '<ol class="espera-lista">' + delDia.map(function (e, i) {
        // Se le ofrece su hora preferida si está libre; si no, la primera libre del día
        const pref = e.hora ? String(e.hora).slice(0, 5) : null;
        const hora = pref && libres.indexOf(pref) >= 0 ? pref : (libres[0] || null);
        return filaEspera(e, i + 1, hora);
      }).join("") + '</ol>';
  }).join("");
}

// Al cancelar una cita: si alguien espera ese día, se abre la ventana con la lista
function mostrarQuienEspera(c) {
  const hora = String(c.hora).slice(0, 5);
  const hoyClave = sumarDias(0);
  if (c.fecha < hoyClave || (c.fecha === hoyClave && hora <= horaMexico())) return; // ese lugar ya pasó
  const delDia = espera.filter(function (e) { return e.fecha === c.fecha; }).sort(porLlegada);
  if (!delDia.some(function (e) { return e.estado === "esperando"; })) return;
  $("veTexto").textContent = "Se liberó el " + fechaBonita(c.fecha) + " a las " + hora + ". " +
    (delDia.length === 1 ? "1 persona espera" : delDia.length + " personas esperan") + " ese día, en orden de llegada:";
  $("veLista").innerHTML = delDia.map(function (e, i) { return filaEspera(e, i + 1, hora); }).join("");
  $("ventanaEspera").dataset.fecha = c.fecha;
  $("ventanaEspera").dataset.hora = hora;
  abrir("ventanaEspera");
}

async function cambiarEspera(id, estado) {
  const e = espera.find(function (x) { return x.id === id; });
  const cambios = estado === "avisado" ? { estado: estado, avisada_en: new Date().toISOString() } : { estado: estado };
  if (!DEMO) {
    const { error } = await db.from("lista_espera").update(cambios).eq("id", id);
    if (error) { toast("No se pudo guardar el cambio en la lista de espera."); return false; }
  } else {
    const d = esperaDemo.find(function (x) { return x.id === id; });
    if (d) Object.assign(d, cambios);
  }
  if (e) Object.assign(e, cambios);
  if (estado === "cerrada") espera = espera.filter(function (x) { return x.id !== id; });
  return e || true;
}

// Un solo "escuchador" para la pestaña y para la ventana. "Avisar" es un enlace:
// el navegador abre WhatsApp solo (no lo detenemos) y aquí marcamos "avisado".
async function clicEnEspera(ev) {
  const avisar = ev.target.closest("[data-avisar-espera]");
  const quitar = ev.target.closest("[data-cerrar-espera]");
  if (!avisar && !quitar) return;
  const id = Number((avisar || quitar).dataset[avisar ? "avisarEspera" : "cerrarEspera"]);
  if (quitar) quitar.disabled = true;
  const e = await cambiarEspera(id, avisar ? "avisado" : "cerrada");
  if (!e) { if (quitar) quitar.disabled = false; return; }
  toast(avisar ? "Marcado como avisado. Si responde SÍ, agrégale la cita con “＋ Agregar cita”." : "Quitado de la lista de espera.");
  pintar();
  // Si la ventana está abierta, se vuelve a dibujar con el cambio
  const v = $("ventanaEspera");
  if (v.open) {
    const delDia = espera.filter(function (x) { return x.fecha === v.dataset.fecha; }).sort(porLlegada);
    $("veLista").innerHTML = delDia.map(function (x, i) { return filaEspera(x, i + 1, v.dataset.hora); }).join("") ||
      '<li class="espera-item__sin">Ya no queda nadie esperando ese día.</li>';
  }
}
$("lista").addEventListener("click", clicEnEspera);
$("veLista").addEventListener("click", clicEnEspera);

function esperaDeEjemplo() {
  const m = sumarDias(1);
  // un día de la próxima semana que no sea domingo (domingo está cerrado)
  const p = diaDeLaSemana(sumarDias(4)) === 0 ? sumarDias(5) : sumarDias(4);
  const hace = function (horas) { return new Date(Date.now() - horas * 3600000).toISOString(); };
  return [
    { id: 1, fecha: m, hora: null, nombre: "Rosa Elena Vargas", telefono: "4495550001", estado: "esperando", creada_en: hace(30) },
    { id: 2, fecha: m, hora: "12:00:00", nombre: "Miguel Ángel Torres", telefono: "4495550002", estado: "esperando", creada_en: hace(20) },
    { id: 3, fecha: m, hora: "10:00:00", nombre: "Karla Jiménez", telefono: "4495550003", estado: "esperando", creada_en: hace(3) },
    { id: 4, fecha: p, hora: "16:00:00", nombre: "Lucía Fernández", telefono: "4495550004", estado: "avisado", creada_en: hace(50), avisada_en: hace(2) }
  ];
}

// =========================================================
// 8. REVISIONES CADA 6 MESES
//    Pacientes cuya última cita ATENDIDA fue hace 6 meses o más y que no
//    tienen cita próxima. La lista la calcula la base de datos
//    (pacientes_para_revision), porque aquí solo cargamos 60 días de citas.
//    Al invitarlos (o marcar "ya se le avisó") no vuelven a salir en 30 días.
// =========================================================
let revisiones = [];
let revisionesDemo = null;
let revisionesError = false;

async function cargarRevisiones() {
  if (DEMO) {
    if (!revisionesDemo) revisionesDemo = revisionesDeEjemplo();
    revisiones = revisionesDemo.slice();
  } else {
    const { data, error } = await db.rpc("pacientes_para_revision");
    revisionesError = !!error;
    if (error) console.error("No se pudo calcular las revisiones:", error.message);
    revisiones = error ? [] : (data || []);
  }
  pintarBurbujas();
  if (vista === "revisiones") pintar();
}

function fechaConAnio(clave) {
  const p = clave.split("-");
  return +p[2] + " de " + MESES[+p[1] - 1] + " de " + p[0];
}
function mesesDesde(clave) {
  const p = clave.split("-"), h = hoyMexico();
  let m = (h.getFullYear() - +p[0]) * 12 + (h.getMonth() - (+p[1] - 1));
  if (h.getDate() < +p[2]) m--;   // todavía no se cumple el mes completo
  return Math.max(m, 0);
}
function mensajeRevision(r) {
  const meses = mesesDesde(r.fecha);
  return "Hola " + r.nombre + ", ya pasaron " + (meses >= 6 ? meses : 6) + " meses de tu última visita en " +
    (CONFIG.NOMBRE_CONSULTORIO || "el consultorio") + ". ¿Te apartamos tu limpieza/revisión?";
}

function htmlRevisiones() {
  if (revisionesError) return '<div class="vacio"><strong>No se pudieron calcular las revisiones</strong>Revisa tu internet. Si es la primera vez, corre el archivo 02_reglas.sql nuevo en Supabase.</div>';
  if (!revisiones.length) return '<div class="vacio"><strong>Nadie pendiente de revisión</strong>Aquí salen los pacientes que tuvieron su última visita hace 6 meses o más.</div>';
  return '<p class="ayuda-lista">Última visita hace 6 meses o más y sin cita próxima. Al invitar a alguien, no vuelve a salir en 30 días.</p>' +
    '<ol class="espera-lista">' + revisiones.map(function (r) {
      const tel = seguro(r.telefono);
      return '<li class="espera-item">' +
        '<span class="espera-item__lugar">' + mesesDesde(r.fecha) + '<small>meses</small></span>' +
        '<div class="espera-item__datos">' +
          '<span class="cita__nombre">' + seguro(r.nombre) + '</span>' +
          '<span class="espera-item__detalle">' + seguro(r.tratamiento) + ' · ' + seguro(fechaConAnio(r.fecha)) +
            ' · <a href="tel:+52' + tel + '">' + seguro(telBonito(r.telefono)) + '</a></span>' +
        '</div>' +
        '<div class="espera-item__acciones">' +
          '<a class="btn btn--verde" target="_blank" rel="noopener" data-invitar="' + tel + '" href="' + enlaceWa(r.telefono, mensajeRevision(r)) + '">Invitar a su revisión</a>' +
          '<button class="btn btn--fantasma" data-ya-avisado="' + tel + '">Ya se le avisó</button>' +
        '</div>' +
      '</li>';
    }).join("") + '</ol>';
}

$("lista").addEventListener("click", async function (ev) {
  const boton = ev.target.closest("[data-invitar], [data-ya-avisado]");
  if (!boton) return;
  const telefono = boton.dataset.invitar || boton.dataset.yaAvisado;
  if (boton.tagName === "BUTTON") boton.disabled = true;
  if (!DEMO) {
    // La fecha del aviso la pone la base de datos (no el reloj de este celular)
    const { error } = await db.from("revisiones_avisadas").upsert({ telefono: telefono }, { onConflict: "telefono" });
    if (error) { boton.disabled = false; toast("No se pudo guardar. Intenta de nuevo."); return; }
  } else {
    revisionesDemo = revisionesDemo.filter(function (r) { return r.telefono !== telefono; });
  }
  const r = revisiones.find(function (x) { return x.telefono === telefono; });
  revisiones = revisiones.filter(function (x) { return x.telefono !== telefono; });
  pintar();
  toast((r ? r.nombre : "Paciente") + ": no vuelve a salir en 30 días.");
});

function revisionesDeEjemplo() {
  return [
    { telefono: "4491230001", nombre: "Guadalupe Romero", tratamiento: "Limpieza dental", fecha: sumarDias(-340) },
    { telefono: "4491230002", nombre: "Ernesto Salinas", tratamiento: "Resina", fecha: sumarDias(-240) },
    { telefono: "4491230003", nombre: "Mariana Castillo", tratamiento: "Valoración", fecha: sumarDias(-190) }
  ];
}

iniciar();
