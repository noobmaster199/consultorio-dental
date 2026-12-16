// =========================================================
// PANEL DEL CONSULTORIO
// - Con llaves de Supabase en config.js: datos reales, login real
//   y avisos en tiempo real cuando llega una cita.
// - Sin llaves: MODO DEMO con citas de ejemplo (para enseñarlo).
// =========================================================
const CONFIG = window.CONFIG || {};
const db =
  CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY && window.supabase
    ? window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY)
    : null;
const DEMO = !db;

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
function sumarDias(n) { const d = new Date(); d.setDate(d.getDate() + n); return claveFecha(d); }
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
  return "https://wa.me/52" + telefono + "?text=" + encodeURIComponent(mensaje);
}

document.querySelectorAll(".js-nombre-consultorio").forEach(function (el) {
  el.textContent = CONFIG.NOMBRE_CONSULTORIO || "Consultorio";
});
const hoy = new Date();
$("fechaHoy").textContent = "Hoy, " + DIAS[hoy.getDay()] + " " + hoy.getDate() + " de " + MESES[hoy.getMonth()];

// =========================================================
// 1. SESIÓN
// =========================================================
async function iniciar() {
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
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) { await db.from("suscripciones_push").delete().eq("endpoint", sub.endpoint); await sub.unsubscribe(); }
    } catch (e) { /* si falla, igual cerramos sesión */ }
    await db.auth.signOut();
  }
  citas = [];
  mostrar("login");
});

// =========================================================
// 2. CARGAR CITAS
// =========================================================
async function arrancarPanel() {
  await cargarCitas();
  escucharCitasNuevas();
  prepararAvisos();
}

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
    .subscribe();
}

function llegoCita(nueva) {
  citas.push(nueva);
  citas.sort(function (a, b) { return (a.fecha + a.hora).localeCompare(b.fecha + b.hora); });
  pintar(nueva.id);
  const texto = nueva.nombre + " · " + nueva.tratamiento + " · " + fechaBonita(nueva.fecha) + ", " + nueva.hora.slice(0, 5);
  toast("Nueva cita: " + texto);
  notificar("Nueva cita", texto);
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

  const lista = $("lista");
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
      '</div>' +
      '<div class="cita__detalle">' +
        '<span>' + seguro(c.tratamiento) + '</span>' +
        '<a href="tel:+52' + tel + '">' + telBonito + '</a>' +
      '</div>' +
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

  if (c.estado === "pendiente") {
    return b("confirmada", "Confirmar", "btn--verde") +
      wa("Avisar por WhatsApp", "Hola " + c.nombre + ", te confirmamos tu cita de " + c.tratamiento + " el " + cuando + " en " + consultorio + ". ¡Te esperamos!") +
      b("cancelada", "Cancelar", "btn--peligro");
  }
  if (c.estado === "confirmada") {
    return b("atendida", "Atendida", "btn--primario") +
      wa("Recordatorio", "Hola " + c.nombre + ", te recordamos tu cita de " + c.tratamiento + " el " + cuando + " en " + consultorio + ". Si no puedes asistir, avísanos por aquí.") +
      b("no_asistio", "No asistió", "btn--borde") +
      b("cancelada", "Cancelar", "btn--peligro");
  }
  return b("pendiente", "Reabrir", "btn--fantasma");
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
  const reg = await navigator.serviceWorker.ready;
  return !!(await reg.pushManager.getSubscription());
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
      const reg = await navigator.serviceWorker.ready;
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

function notificar(titulo, texto) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const opciones = { body: texto, icon: "icono-192.png", badge: "icono-192.png", tag: "cita-" + Date.now() };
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
    c(m, "10:00", "Blanqueamiento", "Fernanda Díaz", "4496667788", "pendiente", false),
    c(m, "12:00", "Valoración de ortodoncia", "Carlos Medina", "4494443322", "confirmada", true),
    c(p1, "09:00", "Limpieza dental", "Patricia Soto", "4492221100", "pendiente", true),
    c(p2, "16:00", "Resina", "Roberto Núñez", "4498889900", "confirmada", false)
  ];
}

iniciar();
