// =========================================================
// CONFIGURACIÓN: viene de config.js (ahí cambias los datos del cliente)
// =========================================================
const CONFIG = window.CONFIG || {};
const NUMERO_WHATSAPP = CONFIG.NUMERO_WHATSAPP || "52XXXXXXXXXX";
const MENSAJE_WHATSAPP = "Hola, quiero agendar una valoración dental.";

// Tres modos posibles:
//   "demo"  -> config.js sin llaves: datos de ejemplo, nada se guarda.
//   "real"  -> hay llaves y cargó la librería: se usa la base de datos.
//   "caido" -> hay llaves pero NO cargó la librería (internet, bloqueador):
//              NO mostramos horarios inventados; pedimos escribir por WhatsApp.
const MODO = !(CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY) ? "demo"
  : window.supabase ? "real" : "caido";
const db = MODO === "real" ? window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY) : null;

// ---------------------------------------------------------
// HORA DE MÉXICO
// La agenda usa la hora del consultorio (Aguascalientes), aunque el paciente
// abra la página desde otro país: la zona horaria la ponemos nosotros.
// OJO: eso NO arregla un celular con el reloj mal (2 días atrasado, por ejemplo).
// Para eso le preguntamos la hora al SERVIDOR que entrega la página (ver
// sincronizarReloj) y guardamos la diferencia en desfaseReloj.
// ---------------------------------------------------------
const ZONA = "America/Mexico_City";
let desfaseReloj = 0; // milisegundos que hay que sumarle al reloj del celular (0 = confiamos en él)
function ahoraReal() { return new Date(Date.now() + desfaseReloj); }
function ahoraMexico() {
  const partes = {};
  new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(ahoraReal()).forEach(function (p) { partes[p.type] = p.value; });
  return {
    fecha: partes.year + "-" + partes.month + "-" + partes.day,   // "2026-12-17"
    hora: partes.hour + ":" + partes.minute,                       // "09:30"
    y: +partes.year, m: +partes.month, d: +partes.day
  };
}

// Pide la hora al servidor de la página: toda respuesta HTTP trae el encabezado
// "Date" con la hora del servidor. Pedimos solo los encabezados (HEAD), sin caché.
// Si falla (sin internet, página abierta como archivo), seguimos con el reloj del celular.
async function sincronizarReloj() {
  try {
    const antes = Date.now();
    const r = await fetch(location.pathname + "?hora=" + antes, { method: "HEAD", cache: "no-store" });
    const delServidor = Date.parse(r.headers.get("Date"));
    if (isNaN(delServidor)) return;
    const despues = Date.now();
    // "Date" viene sin milisegundos (redondeado hacia abajo), por eso el +500
    const diferencia = delServidor + 500 - (antes + despues) / 2;
    // Unos segundos de diferencia no importan; solo corregimos si el reloj está MAL (más de 1 min)
    desfaseReloj = Math.abs(diferencia) > 60000 ? diferencia : 0;
    if (typeof revisarReloj === "function") revisarReloj();
  } catch (e) { /* nos quedamos con el reloj del celular */ }
}

function enlaceWa(mensaje) {
  return "https://wa.me/" + NUMERO_WHATSAPP + "?text=" + encodeURIComponent(mensaje);
}

// =========================================================
// 1. Todos los botones con la clase "js-whatsapp" abren WhatsApp
// =========================================================
// (En el HTML ya traen un enlace de WhatsApp para que sirvan sin JavaScript;
// aquí lo reescribimos con el número de config.js.)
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
  { id: "limpieza",       nombre: "Limpieza dental",          duracion: "45 min", precio: "desde $700" },
  { id: "resina",         nombre: "Resina",                   duracion: "45 min", precio: "desde $800" },
  { id: "blanqueamiento", nombre: "Blanqueamiento",           duracion: "90 min", precio: "desde $2,500", anticipo: 500 },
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

// --- Anticipo con Mercado Pago ---
// Solo si está prendido en config.js y la cita pasa por el servidor (captcha).
// El monto de aquí es solo para mostrarlo: el que cobra de verdad lo decide el servidor.
const USA_PAGOS = !!(CONFIG.PAGOS_ACTIVOS && db && CONFIG.TURNSTILE_SITE_KEY);
function anticipoDe(t) { return USA_PAGOS && t && t.anticipo ? t.anticipo : 0; }

// --- Captcha de Cloudflare (Turnstile) ---
// Solo se usa si hay base de datos y Site Key en config.js.
const USA_CAPTCHA = !!(db && CONFIG.TURNSTILE_SITE_KEY);
let tokenCaptcha = null;
let widgetCaptcha = null;
let captchaFallo = false; // true si el captcha no pudo cargar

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
      // Si se resolvió, ya no hay falla (antes se quedaba el aviso "No cargó la
      // verificación" aunque la casilla ya estuviera palomeada)
      callback: function (token) { tokenCaptcha = token; captchaFallo = false; actualizarResumen(); },
      "expired-callback": function () { tokenCaptcha = null; actualizarResumen(); },
      "error-callback": function () { tokenCaptcha = null; captchaFallo = true; actualizarResumen(); }
    });
    // Si el paciente abrió la lista de espera antes de que cargara Cloudflare, la dibujamos ahora
    if (!esperaForm.hidden) prepararCaptchaEspera();
  };
  const s = document.createElement("script");
  s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=captchaListo";
  s.async = true;
  s.onerror = function () { captchaFallo = true; actualizarResumen(); actualizarEspera(); }; // bloqueador o sin internet
  document.head.appendChild(s);
} else {
  document.getElementById("captcha").hidden = true;
}

const cita = { tratamiento: null, dia: null, hora: null };
let sinHorarios = false; // true si la base de datos no respondió
let horariosListos = !db; // con base de datos: false hasta que llegue la PRIMERA respuesta de horarios
let ocupadosReales = new Set(); // "2026-12-17 10:00" (solo con base de datos)
let guardando = false;
let pedidoHorarios = 0; // número del último pedido de horarios (para ignorar respuestas viejas)
const ESPERA_GUARDAR_MS = 7000; // si guardar tarda más, avisamos y damos salida por WhatsApp
const MAX_NOMBRE = 80;          // igual que la base de datos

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
const campoAcepto = document.getElementById("campoAcepto");
const btnSalidaWhatsApp = document.getElementById("btnSalidaWhatsApp");
const formAgenda = document.getElementById("formAgenda");
const anuncio = document.getElementById("anuncio"); // texto que leen los lectores de pantalla
// Lista de espera (paso 3)
const esperaCaja = document.getElementById("esperaCaja");
const btnEspera = document.getElementById("btnEspera");
const esperaForm = document.getElementById("esperaForm");
const esperaIntro = document.getElementById("esperaIntro");
const esperaHora = document.getElementById("esperaHora");
const esperaNombre = document.getElementById("esperaNombre");
const esperaTelefono = document.getElementById("esperaTelefono");
const esperaAcepto = document.getElementById("esperaAcepto");
const captchaEspera = document.getElementById("captchaEspera");
const btnAnotarEspera = document.getElementById("btnAnotarEspera");
const esperaNota = document.getElementById("esperaNota");
const esperaWhatsApp = document.getElementById("esperaWhatsApp");
const esperaExito = document.getElementById("esperaExito");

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
// ¿Ese día y hora ya pasaron? Se compara contra la hora de México, no la del celular
function yaPaso(fecha, hora) {
  const ahora = ahoraMexico();
  const clave = claveFecha(fecha);
  return clave < ahora.fecha || (clave === ahora.fecha && horaDosDigitos(hora) <= ahora.hora);
}

// Mientras se guarda la cita (o ya se guardó), el formulario no se puede cambiar.
// Antes se podía cambiar el día a media espera y el mensaje de WhatsApp salía con
// otro día y "Hora: null". No usamos "disabled" en todo para no perder el foco.
function formularioBloqueado() { return guardando || !citaExito.hidden; }
function pintarBloqueo() {
  const b = formularioBloqueado();
  formAgenda.classList.toggle("agenda__pasos--bloqueado", b);
  formAgenda.setAttribute("aria-busy", guardando ? "true" : "false");
  campoNombre.readOnly = b; campoTelefono.readOnly = b;
  campoPrimera.disabled = b; campoAcepto.disabled = b;
}

// --- Paso 1: tratamientos ---
TRATAMIENTOS.forEach(function (t) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "opcion";
  b.dataset.id = t.id;
  b.setAttribute("aria-pressed", "false");
  b.innerHTML = '<span class="opcion__nombre">' + t.nombre + '</span>' +
                '<span class="opcion__dato">' + t.duracion + ' · ' + t.precio + '</span>';
  b.addEventListener("click", function () { elegirTratamiento(t.id); });
  cajaTratamiento.appendChild(b);
});

function elegirTratamiento(id) {
  if (formularioBloqueado()) return;
  cita.tratamiento = TRATAMIENTOS.find(function (t) { return t.id === id; });
  marcar(cajaTratamiento, id);
  actualizarResumen();
}

// --- Paso 2: días (los próximos días hábiles, sin domingo) ---
function proximosDias() {
  const dias = [];
  const hoy = ahoraMexico();
  const d = new Date(hoy.y, hoy.m - 1, hoy.d); // el "hoy" del consultorio
  while (dias.length < DIAS_A_MOSTRAR) {
    if (d.getDay() !== 0) dias.push(new Date(d));
    d.setDate(d.getDate() + 1);
  }
  return dias;
}
let DIAS = [];
let hoyPintado = null; // el "hoy" con el que se dibujaron los días

// Dibuja los botones de días. Se vuelve a llamar si cambia el día (página abierta
// toda la noche) o si el servidor nos dice que el reloj del celular está mal.
function pintarDias() {
  hoyPintado = ahoraMexico().fecha;
  DIAS = proximosDias();
  cajaDia.innerHTML = "";
  DIAS.forEach(function (fecha) {
    const clave = claveFecha(fecha);
    const b = document.createElement("button");
    b.type = "button";
    b.className = "dia";
    b.dataset.id = clave;
    b.setAttribute("aria-pressed", "false");
    const etiqueta = clave === hoyPintado ? "Hoy" : NOMBRES_DIA[fecha.getDay()];
    b.innerHTML = '<span class="dia__nombre">' + etiqueta + '</span>' +
                  '<span class="dia__num">' + fecha.getDate() + '</span>' +
                  '<span class="dia__mes">' + NOMBRES_MES[fecha.getMonth()] + '</span>';
    b.addEventListener("click", function () {
      if (formularioBloqueado()) return;
      cita.dia = fecha;
      cita.hora = null;
      marcar(cajaDia, clave);
      pintarHoras();
      actualizarResumen();
    });
    cajaDia.appendChild(b);
  });
  // Si el día elegido sigue en la lista, se conserva (con su nuevo botón); si ya pasó, se quita
  if (cita.dia) {
    const igual = DIAS.find(function (f) { return claveFecha(f) === claveFecha(cita.dia); });
    if (igual) { cita.dia = igual; marcar(cajaDia, claveFecha(igual)); }
    else { cita.dia = null; cita.hora = null; cajaHora.innerHTML = ""; ayudaHora.textContent = "Primero elige un día."; }
  }
}
pintarDias();

// Se revisa cada 30 segundos (y al volver a la pestaña):
//  - si ya cambió el día, se redibujan los días ("Hoy" se mueve) y se piden los horarios nuevos
//  - si la hora elegida ya pasó con la página abierta, se quita
function revisarReloj() {
  if (formularioBloqueado()) return; // no movemos nada mientras se guarda o ya se guardó
  if (ahoraMexico().fecha !== hoyPintado) {
    pintarDias();
    horariosListos = !db; // el rango de días cambió: hasta que lleguen, nada se muestra libre
    pintarHoras();
    cargarOcupados();
  } else if (cita.dia && claveFecha(cita.dia) === hoyPintado) {
    pintarHoras(); // las de hoy se van tachando conforme pasan
  }
  actualizarResumen();
}
setInterval(revisarReloj, 30000);
document.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "visible") { revisarReloj(); if (db) sincronizarReloj(); }
});

// --- Paso 3: horas del día elegido ---
function ocupado(fecha, hora) {
  if (MODO !== "demo") return ocupadosReales.has(claveFecha(fecha) + " " + horaDosDigitos(hora));
  // Modo demo: número "al azar" pero fijo para cada día y hora
  const texto = fecha.toDateString() + hora;
  let n = 0;
  for (let i = 0; i < texto.length; i++) n = (n * 31 + texto.charCodeAt(i)) % 1000;
  return n % 3 === 0; // más o menos 1 de cada 3 está ocupado
}

function pintarHoras() {
  if (!cita.dia) { pintarEspera(); return; }
  if (MODO === "caido" || sinHorarios) { // sin datos reales no se muestran horarios "libres"
    cajaHora.innerHTML = "";
    ayudaHora.textContent = "Los horarios no están disponibles en este momento.";
    pintarEspera(); // (la esconde: sin horarios reales no sabemos si el día está lleno)
    return;
  }
  cajaHora.innerHTML = "";
  const horas = cita.dia.getDay() === 6 ? HORAS_SABADO : HORAS_SEMANA;
  // Todavía no llega la respuesta de la base de datos: dibujamos las horas pero
  // TODAS apagadas. Antes se veían libres y se podía elegir una que ya estaba ocupada.
  const cargando = !horariosListos;
  let libres = 0;
  horas.forEach(function (h) {
    const paso = yaPaso(cita.dia, h);
    const noDisponible = cargando || paso || ocupado(cita.dia, h);
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hora";
    b.dataset.id = h;
    b.textContent = h;
    b.disabled = noDisponible;
    b.setAttribute("aria-pressed", "false");
    if (noDisponible) b.title = cargando ? "Cargando…" : paso ? "Ya pasó" : "Ocupado";
    else libres++;
    b.addEventListener("click", function () {
      if (formularioBloqueado()) return;
      cita.hora = h;
      marcar(cajaHora, h);
      actualizarResumen();
    });
    cajaHora.appendChild(b);
  });
  // Si la hora elegida se ocupó o ya pasó mientras tanto, se quita
  if (cita.hora && !cargando && (ocupado(cita.dia, cita.hora) || yaPaso(cita.dia, cita.hora))) cita.hora = null;
  if (cita.hora) marcar(cajaHora, cita.hora);
  ayudaHora.textContent = cargando ? "Cargando horarios…"
    : libres ? libres + " horarios libres el " + NOMBRES_DIA_LARGO[cita.dia.getDay()] + ". Los tachados ya están ocupados."
    // Si quedan horas que todavía no pasan (solo que están ocupadas), ofrecemos la lista de espera
    : horas.some(function (h) { return !yaPaso(cita.dia, h); })
      ? "Ya no hay lugar este día. Prueba con otro o anótate en la lista de espera."
      : "Ya no hay lugar este día. Prueba con otro.";
  pintarEspera();
}

// Si la base de datos no responde (caída o en pausa), no dejamos apartar
function agendaNoDisponible() {
  sinHorarios = true;
  document.getElementById("agendaCaida").hidden = false;
  cajaHora.innerHTML = "";
  ayudaHora.textContent = "Los horarios no están disponibles en este momento.";
  pintarEspera();
  actualizarResumen();
}

// Pide a la base de datos qué horarios ya están apartados (sin nombres ni teléfonos)
async function cargarOcupados() {
  if (!db) return;
  const mio = ++pedidoHorarios;
  const { data, error } = await db.rpc("horarios_ocupados", {
    desde: claveFecha(DIAS[0]),
    hasta: claveFecha(DIAS[DIAS.length - 1])
  });
  if (mio !== pedidoHorarios) return; // ya se pidió otra vez: esta respuesta es vieja
  if (error) {
    console.error("No se pudieron leer los horarios:", error.message);
    agendaNoDisponible(); // mejor decirlo que mostrar todo libre
    return;
  }
  document.getElementById("agendaCaida").hidden = true;
  sinHorarios = false;
  ocupadosReales = new Set(data.map(function (fila) { return fila.fecha + " " + fila.hora.slice(0, 5); }));
  horariosListos = true;
  if (!formularioBloqueado()) pintarHoras(); // si ya se apartó, no redibujamos (el resumen se queda)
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
// Acepta "449-123-4567", "449 123 4567", "+52 449 123 4567" y el formato
// viejo de celular "+52 1 449 123 4567", y deja solo los 10 dígitos.
// Sirve para el WhatsApp de la cita y para el de la lista de espera (campo opcional).
function telefonoLimpio(campo) {
  let n = (campo || campoTelefono).value.replace(/\D/g, "");
  if (n.length === 13 && n.startsWith("521")) n = n.slice(3);      // +52 1 ...
  else if (n.length === 12 && n.startsWith("52")) n = n.slice(2);  // +52 ...
  return n;
}
// Cuenta letras como la base de datos: un emoji = 1 (en JavaScript "length" contaría 2)
function largoNombre() { return Array.from(campoNombre.value.trim()).length; }

function actualizarResumen() {
  // Si la hora elegida ya pasó con la página abierta, se quita
  if (cita.dia && cita.hora && !formularioBloqueado() && yaPaso(cita.dia, cita.hora)) {
    cita.hora = null;
    pintarHoras();
  }
  pintarBloqueo();
  const t = cita.tratamiento;
  document.getElementById("resTratamiento").textContent = t ? t.nombre : "—";
  document.getElementById("resDuracion").textContent = t ? t.duracion : "—";
  document.getElementById("resPrecio").textContent = t ? t.precio : "—";
  const anticipo = anticipoDe(t);
  document.getElementById("filaAnticipo").hidden = !anticipo;
  document.getElementById("resAnticipo").textContent = anticipo ? "$" + anticipo : "";
  if (!guardando) btnConfirmar.textContent = anticipo ? "Pagar anticipo y apartar" : "Apartar mi cita";
  document.getElementById("resDia").textContent = cita.dia ? textoFecha(cita.dia) : "—";
  document.getElementById("resHora").textContent = cita.hora ? cita.hora + " h" : "—";

  const falta = [];
  if (!t) falta.push("tratamiento");
  if (!cita.dia) falta.push("día");
  if (!cita.hora) falta.push("hora");
  if (largoNombre() < 2) falta.push("nombre");
  if (largoNombre() > MAX_NOMBRE) falta.push("un nombre más corto (máximo " + MAX_NOMBRE + " letras)");
  if (telefonoLimpio().length !== 10) falta.push("WhatsApp de 10 dígitos");
  if (USA_CAPTCHA && !tokenCaptcha) falta.push("verificación");
  if (!campoAcepto.checked) falta.push("aceptar el aviso de privacidad");

  btnConfirmar.disabled = falta.length > 0 || guardando || MODO === "caido" || sinHorarios || !horariosListos;
  if (guardando) return; // mientras se guarda, el aviso lo controla el botón de apartar
  notaFalta.textContent = falta.length
    ? "Te falta: " + falta.join(", ") + "."
    : anticipoDe(t) ? "Te llevamos a Mercado Pago. Tu horario queda apartado 30 minutos mientras pagas."
    : db ? "Listo. Tu horario se aparta al instante." : "Listo. Se abrirá WhatsApp con tu cita ya escrita.";
  if (USA_CAPTCHA && captchaFallo) {
    notaFalta.textContent = "No cargó la verificación de seguridad. Recarga la página o escríbenos por WhatsApp.";
  }
  if (MODO === "caido" || sinHorarios) {
    notaFalta.textContent = "La agenda en línea no está disponible en este momento. Escríbenos por WhatsApp y te damos lugar.";
  }
}

campoNombre.addEventListener("input", actualizarResumen);
campoAcepto.addEventListener("change", actualizarResumen);
campoTelefono.addEventListener("input", actualizarResumen);

// Arma el mensaje de WhatsApp. Recibe una COPIA de la cita (la que se mandó a
// guardar), no la del formulario, para que nunca diga otro día u otra hora.
function copiaDeCita() {
  return {
    tratamiento: cita.tratamiento, dia: cita.dia, hora: cita.hora,
    nombre: campoNombre.value.trim(), primera: campoPrimera.value
  };
}
function mensajeCita(c) {
  return "Hola, soy " + c.nombre + ". Quiero agendar una cita:\n" +
    "• Tratamiento: " + c.tratamiento.nombre + "\n" +
    "• Día: " + textoFecha(c.dia) + "\n" +
    "• Hora: " + c.hora + " h\n" +
    "• " + c.primera + "\n" +
    "¿Me confirman, por favor?";
}

// Espera una promesa, pero no más de "ms". Si se pasa, regresa { tardo: true }.
function conLimite(promesa, ms) {
  return Promise.race([promesa, new Promise(function (listo) { setTimeout(function () { listo({ tardo: true }); }, ms); })]);
}

btnConfirmar.addEventListener("click", async function () {
  if (guardando || btnConfirmar.disabled) return;
  // MODO DEMO: solo abre WhatsApp
  if (MODO === "demo") {
    window.open(enlaceWa(mensajeCita(copiaDeCita())), "_blank", "noopener");
    notaFalta.textContent = "Te abrimos WhatsApp con tu cita escrita. Envía el mensaje para que te apartemos el horario.";
    anuncio.textContent = notaFalta.textContent;
    return;
  }
  if (MODO === "caido") return;

  // Trampa para bots: el campo "sitio web" está escondido. Una persona
  // nunca lo llena; un bot que llena todo, sí. Si viene lleno, fingimos
  // que se guardó, pero no mandamos nada.
  if (document.getElementById("campoSitio").value) {
    btnConfirmar.hidden = true; notaFalta.hidden = true; citaExito.hidden = false;
    return;
  }

  // Copiamos la cita ANTES de esperar al servidor: lo que se guarda, lo que dice
  // el WhatsApp y el resumen salen de esta copia.
  const copia = copiaDeCita();
  const datos = {
    fecha: claveFecha(copia.dia),
    hora: horaDosDigitos(copia.hora),
    tratamiento: copia.tratamiento.nombre,
    nombre: copia.nombre,
    telefono: telefonoLimpio(),
    primera_vez: campoPrimera.selectedIndex === 0
  };

  // CON BASE DE DATOS: guarda la cita
  guardando = true;
  btnSalidaWhatsApp.hidden = true;
  notaFalta.classList.remove("resumen__nota--error");
  btnConfirmar.textContent = anticipoDe(copia.tratamiento) ? "Abriendo Mercado Pago…" : "Apartando…";
  notaFalta.textContent = "Guardando tu cita…";
  actualizarResumen();

  // Con captcha: la cita pasa por la función "apartar-cita", que revisa
  // el captcha en el servidor. Sin captcha: directo a la tabla.
  // Las dos con límite de tiempo: si el internet está muy lento, no dejamos al
  // paciente viendo "Apartando…" para siempre.
  let codigoError = null;
  if (USA_CAPTCHA) {
    const r = await conLimite(db.functions.invoke("apartar-cita", {
      body: Object.assign({ token: tokenCaptcha, regreso: USA_PAGOS ? location.origin + location.pathname : null }, datos)
    }), ESPERA_GUARDAR_MS);
    if (r.tardo) codigoError = "TARDO";
    else if (!r.error && r.data && r.data.pago_url) {
      // Pide anticipo: mandamos al paciente a pagar a Mercado Pago
      notaFalta.textContent = "Te estamos llevando a Mercado Pago…";
      location.href = r.data.pago_url;
      return;
    } else if (r.error) {
      codigoError = "SERVIDOR";
      try { codigoError = (await r.error.context.json()).error || codigoError; } catch (e) {}
    }
    reiniciarCaptcha(); // cada token sirve una sola vez
  } else {
    const r = await conLimite(db.from("citas").insert(datos), ESPERA_GUARDAR_MS);
    if (r.tardo) codigoError = "TARDO";
    else if (r.error) {
      const m = r.error.message || "";
      codigoError = (r.error.code === "23505" || m.includes("OCUPADO")) ? "OCUPADO" :
        m.includes("CITA_INVALIDA") ? "CITA_INVALIDA" :
        m.includes("LIMITE_TELEFONO") ? "LIMITE_TELEFONO" :
        m.includes("DEMASIADAS_CITAS") ? "DEMASIADAS_CITAS" :
        r.error.code === "23514" ? "DATOS" : "SERVIDOR";  // 23514 = un dato no cumple una regla (ej. nombre largo)
    }
  }

  guardando = false;
  actualizarResumen();

  if (codigoError) {
    if (codigoError !== "TARDO") await cargarOcupados(); // primero refrescamos los horarios y luego mostramos el aviso
    const MENSAJES = {
      OCUPADO: "Alguien acaba de apartar esa hora. Elige otra, por favor.",
      LIMITE_TELEFONO: "Ese WhatsApp ya tiene una cita apartada. Para cambiarla, escríbenos por WhatsApp.",
      DEMASIADAS_CITAS: "La agenda en línea está muy ocupada en este momento. Escríbenos por WhatsApp y te damos lugar.",
      CAPTCHA: "No pudimos verificar que eres una persona. Vuelve a marcar la verificación e intenta de nuevo.",
      PAGO: "No pudimos abrir Mercado Pago. Tu horario queda apartado 30 minutos: escríbenos por WhatsApp y te ayudamos.",
      CITA_INVALIDA: "Ese horario ya no está disponible. Elige otro, por favor.",
      DATOS: "Revisa tus datos: el nombre debe tener de 2 a " + MAX_NOMBRE + " letras (sin saltos de línea) y el WhatsApp 10 dígitos.",
      // No sabemos si llegó o no: mejor confirmar por WhatsApp que apartar dos veces
      TARDO: "Tu conexión está muy lenta y no supimos si tu cita se guardó. Escríbenos por WhatsApp para confirmarla antes de intentar otra vez."
    };
    notaFalta.textContent = Object.prototype.hasOwnProperty.call(MENSAJES, codigoError)
      ? MENSAJES[codigoError] : "No se pudo guardar tu cita. Intenta de nuevo o escríbenos por WhatsApp.";
    notaFalta.classList.add("resumen__nota--error");
    // Salida por WhatsApp con la cita ya escrita
    btnSalidaWhatsApp.href = enlaceWa(mensajeCita(copia));
    btnSalidaWhatsApp.hidden = false;
    anuncio.textContent = notaFalta.textContent; // lo lee el lector de pantalla una sola vez
    return;
  }

  // Éxito: mostramos la confirmación (con la COPIA, no con lo que diga el formulario)
  document.getElementById("btnAvisarWhatsApp").href = enlaceWa(mensajeCita(copia));
  cita.tratamiento = copia.tratamiento; cita.dia = copia.dia; cita.hora = copia.hora;
  btnConfirmar.hidden = true;
  notaFalta.hidden = true;
  citaExito.hidden = false;
  actualizarResumen(); // el formulario queda bloqueado hasta "Agendar otra cita"
  // Marcamos esa hora como ocupada SIN volver a dibujar, para que el
  // resumen siga mostrando la cita que acaba de apartar
  ocupadosReales.add(datos.fecha + " " + datos.hora);
});

document.getElementById("btnOtraCita").addEventListener("click", function () {
  citaExito.hidden = true; // primero se desbloquea el formulario
  cargarOcupados();
  cita.tratamiento = null; cita.dia = null; cita.hora = null;
  [cajaTratamiento, cajaDia].forEach(function (c) { marcar(c, null); });
  cajaHora.innerHTML = "";
  ayudaHora.textContent = "Primero elige un día.";
  pintarEspera(); // sin día elegido, la lista de espera se esconde
  btnConfirmar.hidden = false;
  notaFalta.hidden = false;
  btnSalidaWhatsApp.hidden = true;
  notaFalta.classList.remove("resumen__nota--error");
  revisarReloj(); // por si cambió el día mientras veía la confirmación
  actualizarResumen();
});

[campoNombre, campoTelefono].forEach(function (c) {
  c.addEventListener("input", function () { notaFalta.classList.remove("resumen__nota--error"); });
});

// =========================================================
// 5b. LISTA DE ESPERA ("avísame si se libera un lugar ese día")
//     Aparece en el paso 3 cuando el día elegido tiene horas ocupadas.
//     NO aparta nada: solo deja nombre y WhatsApp en la fila de ese día.
//     Si alguien cancela, la doctora ve en su panel quién espera y le escribe.
//     - Demo: abre WhatsApp con la petición escrita.
//     - Con captcha: pasa por la función apartar-cita (tipo "espera").
//     - Sin captcha: directo a la tabla lista_espera (la base revisa todo).
// =========================================================
let guardandoEspera = false;
let tokenEspera = null;      // el captcha de la lista es otro: cada token sirve una sola vez
let widgetEspera = null;
let diaEspera = null;        // el día para el que está armado el formulario
let errorEspera = false;     // true mientras se ve un aviso de error

function horasDelDia(f) { return f.getDay() === 6 ? HORAS_SABADO : HORAS_SEMANA; }

// Decide si se ve la lista de espera y la prepara para el día elegido
function pintarEspera() {
  const dia = cita.dia;
  // Sin día, sin datos reales o todavía cargando: no sabemos si está lleno
  if (!dia || MODO === "caido" || sinHorarios || !horariosListos) { esperaCaja.hidden = true; return; }
  const futuras = horasDelDia(dia).filter(function (h) { return !yaPaso(dia, h); });
  const ocupadas = futuras.filter(function (h) { return ocupado(dia, h); });
  // Todo libre, o el día ya se acabó: no hay nada que esperar
  if (!ocupadas.length) { esperaCaja.hidden = true; return; }

  const clave = claveFecha(dia);
  if (clave !== diaEspera) {
    // Cambió el día: el formulario empieza de nuevo (lo que ya escribió se conserva)
    diaEspera = clave;
    cerrarEspera();
    esperaExito.hidden = true;
    btnEspera.hidden = false;
    esperaWhatsApp.hidden = true;
    errorEspera = false;
  }
  const lleno = ocupadas.length === futuras.length;
  esperaCaja.classList.toggle("espera--lleno", lleno);
  btnEspera.textContent = lleno
    ? "Este día está lleno. Avísame si se libera un lugar"
    : "¿No está la hora que quieres? Avísame si se libera";

  // Horas que se pueden liberar = las ocupadas. Si ya había elegido una y sigue, se conserva.
  const elegida = esperaHora.value;
  esperaHora.innerHTML = '<option value="">Cualquier hora</option>' + ocupadas.map(function (h) {
    return '<option value="' + horaDosDigitos(h) + '">' + h + ' h</option>';
  }).join("");
  if (ocupadas.some(function (h) { return horaDosDigitos(h) === elegida; })) esperaHora.value = elegida;

  // Solo textos nuestros (el día), nada que escriba el paciente: por eso sí podemos usar innerHTML
  esperaIntro.innerHTML = "Te anotamos en la lista de espera del <strong>" + textoFecha(dia) + "</strong>. " +
    "Si alguien cancela, te escribimos por WhatsApp en orden de llegada. Todavía no es una cita apartada.";
  esperaCaja.hidden = false;
  actualizarEspera();
}

function abrirEspera() {
  esperaForm.hidden = false;
  btnEspera.setAttribute("aria-expanded", "true");
  // Si ya escribió su nombre y WhatsApp en el paso 4, se los ahorramos (el permiso NO se copia:
  // tiene que marcarlo él aquí, para esto)
  if (!esperaNombre.value && campoNombre.value) esperaNombre.value = campoNombre.value;
  if (!esperaTelefono.value && campoTelefono.value) esperaTelefono.value = campoTelefono.value;
  prepararCaptchaEspera();
  actualizarEspera();
  esperaHora.focus();
}
function cerrarEspera() {
  esperaForm.hidden = true;
  btnEspera.setAttribute("aria-expanded", "false");
}
btnEspera.addEventListener("click", function () {
  if (esperaForm.hidden) abrirEspera(); else cerrarEspera();
});

// Dibuja el captcha de la lista (solo la primera vez que se abre)
function prepararCaptchaEspera() {
  if (!USA_CAPTCHA) return;
  captchaEspera.hidden = false;
  if (widgetEspera !== null || !window.turnstile) return; // si Cloudflare no ha cargado, captchaListo la dibuja después
  widgetEspera = window.turnstile.render("#captchaEspera", {
    sitekey: CONFIG.TURNSTILE_SITE_KEY,
    language: "es",
    callback: function (token) { tokenEspera = token; actualizarEspera(); },
    "expired-callback": function () { tokenEspera = null; actualizarEspera(); },
    "error-callback": function () { tokenEspera = null; actualizarEspera(); }
  });
}
function reiniciarCaptchaEspera() {
  tokenEspera = null;
  if (window.turnstile && widgetEspera !== null) window.turnstile.reset(widgetEspera);
}

// Prende o apaga el botón y dice qué falta (igual que el resumen de la cita)
function actualizarEspera() {
  const largo = Array.from(esperaNombre.value.trim()).length;
  const falta = [];
  if (largo < 2) falta.push("nombre");
  if (largo > MAX_NOMBRE) falta.push("un nombre más corto (máximo " + MAX_NOMBRE + " letras)");
  if (telefonoLimpio(esperaTelefono).length !== 10) falta.push("WhatsApp de 10 dígitos");
  if (USA_CAPTCHA && !tokenEspera) falta.push("verificación");
  if (!esperaAcepto.checked) falta.push("aceptar el aviso de privacidad");
  btnAnotarEspera.disabled = falta.length > 0 || guardandoEspera || MODO === "caido" || sinHorarios;
  if (guardandoEspera || errorEspera) return; // mientras guarda o hay un error, el aviso no se pisa
  esperaNota.classList.remove("espera__nota--error");
  esperaNota.textContent = falta.length ? "Te falta: " + falta.join(", ") + "."
    : MODO === "demo" ? "Listo. Se abrirá WhatsApp con tu petición escrita." : "Listo. Toca el botón para anotarte.";
  if (USA_CAPTCHA && captchaFallo && !tokenEspera) {
    esperaNota.textContent = "No cargó la verificación de seguridad. Recarga la página o escríbenos por WhatsApp.";
  }
}
[esperaNombre, esperaTelefono].forEach(function (c) {
  c.addEventListener("input", function () { errorEspera = false; actualizarEspera(); });
});
esperaAcepto.addEventListener("change", function () { errorEspera = false; actualizarEspera(); });

function textoHoraEspera(hora) { return hora ? " a las " + hora.replace(/^0/, "") + " h" : ""; }
function mensajeEspera(nombre, dia, hora) {
  return "Hola, soy " + nombre + ". ¿Me avisan si se libera un lugar el " + textoFecha(dia) +
    textoHoraEspera(hora) + "? Me gustaría estar en la lista de espera.";
}

function mostrarExitoEspera(dia, hora, telefono) {
  cerrarEspera();
  btnEspera.hidden = true;
  esperaWhatsApp.hidden = true;
  document.getElementById("esperaExitoTexto").textContent =
    "Si se libera un lugar el " + textoFecha(dia) + textoHoraEspera(hora) + ", te escribimos al WhatsApp " +
    telefono.slice(0, 3) + " " + telefono.slice(3, 6) + " " + telefono.slice(6) +
    ". Ojo: todavía no es una cita. Si ves una hora libre, apártala arriba.";
  esperaExito.hidden = false;
  anuncio.textContent = "Ya estás en la lista de espera del " + textoFecha(dia) + ".";
}

btnAnotarEspera.addEventListener("click", async function () {
  if (guardandoEspera || btnAnotarEspera.disabled || !cita.dia) return;
  // Volvemos a revisar todo (alguien pudo quitarle el "disabled" al botón a mano)
  actualizarEspera();
  if (btnAnotarEspera.disabled) return;
  // Copia de lo que se manda: si cambia el día a media espera, el aviso no se equivoca
  const dia = cita.dia;
  const hora = esperaHora.value || null;
  const datos = {
    fecha: claveFecha(dia),
    hora: hora,
    nombre: esperaNombre.value.trim(),
    telefono: telefonoLimpio(esperaTelefono)
  };

  // MODO DEMO: no hay base de datos; la petición se manda por WhatsApp
  if (MODO === "demo") {
    window.open(enlaceWa(mensajeEspera(datos.nombre, dia, hora)), "_blank", "noopener");
    esperaNota.textContent = "Te abrimos WhatsApp con tu petición escrita. Envía el mensaje y te avisamos si se libera un lugar.";
    anuncio.textContent = esperaNota.textContent;
    return;
  }
  if (MODO === "caido") return;
  // Trampa para bots (el mismo campo escondido del paso 4): fingimos que sí se guardó
  if (document.getElementById("campoSitio").value) { mostrarExitoEspera(dia, hora, datos.telefono); return; }

  guardandoEspera = true;
  errorEspera = false;
  esperaWhatsApp.hidden = true;
  esperaNota.classList.remove("espera__nota--error");
  esperaNota.textContent = "Anotándote…";
  btnAnotarEspera.textContent = "Anotando…";
  actualizarEspera();

  let codigo = null;
  if (USA_CAPTCHA) {
    const r = await conLimite(db.functions.invoke("apartar-cita", {
      body: Object.assign({ tipo: "espera", token: tokenEspera }, datos)
    }), ESPERA_GUARDAR_MS);
    if (r.tardo) codigo = "TARDO";
    else if (r.error) {
      codigo = "SERVIDOR";
      try { codigo = (await r.error.context.json()).error || codigo; } catch (e) {}
    }
    reiniciarCaptchaEspera(); // cada token sirve una sola vez
  } else {
    // Sin ".select()": el público no puede leer la lista, ni siquiera lo que acaba de guardar
    const r = await conLimite(db.from("lista_espera").insert(datos), ESPERA_GUARDAR_MS);
    if (r.tardo) codigo = "TARDO";
    else if (r.error) {
      const m = r.error.message || "";
      codigo = r.error.code === "23505" ? null :              // ya estaba anotado: para él es un "¡Listo!"
        m.includes("ESPERA_INVALIDA") ? "ESPERA_INVALIDA" :
        m.includes("LIMITE_ESPERA") ? "LIMITE_ESPERA" :
        m.includes("DEMASIADAS_CITAS") ? "DEMASIADAS_CITAS" :
        r.error.code === "23514" ? "DATOS" : "SERVIDOR";
    }
  }

  guardandoEspera = false;
  btnAnotarEspera.textContent = "Anotarme en la lista de espera";
  if (!codigo) { mostrarExitoEspera(dia, hora, datos.telefono); return; }

  const MENSAJES = {
    ESPERA_INVALIDA: "Ese día ya no tiene lista de espera (ya pasó o está cerrado). Elige otro día.",
    LIMITE_ESPERA: "Ese WhatsApp ya está en la lista de espera de 3 días. Si quieres cambiarlos, escríbenos por WhatsApp.",
    DEMASIADAS_CITAS: "La agenda en línea está muy ocupada en este momento. Escríbenos por WhatsApp.",
    CAPTCHA: "No pudimos verificar que eres una persona. Vuelve a marcar la verificación e intenta de nuevo.",
    DATOS: "Revisa tus datos: el nombre debe tener de 2 a " + MAX_NOMBRE + " letras (sin saltos de línea) y el WhatsApp 10 dígitos.",
    TARDO: "Tu conexión está muy lenta y no supimos si quedaste anotado. Escríbenos por WhatsApp para confirmarlo."
  };
  errorEspera = true;
  esperaNota.textContent = Object.prototype.hasOwnProperty.call(MENSAJES, codigo)
    ? MENSAJES[codigo] : "No pudimos anotarte. Intenta de nuevo o escríbenos por WhatsApp.";
  esperaNota.classList.add("espera__nota--error");
  esperaWhatsApp.href = enlaceWa(mensajeEspera(datos.nombre, dia, hora));
  esperaWhatsApp.hidden = false;
  anuncio.textContent = esperaNota.textContent;
  actualizarEspera();
});

actualizarResumen();
cargarOcupados();
if (db) sincronizarReloj(); // con base de datos, el servidor rechaza días pasados: usamos su hora

// Si el paciente vuelve con "Atrás" desde Mercado Pago, el navegador puede
// mostrar la página como estaba (botón en "Abriendo…"). La destrabamos.
window.addEventListener("pageshow", function (e) {
  if (!e.persisted) return;
  guardando = false;
  reiniciarCaptcha();
  cargarOcupados();
  actualizarResumen();
});

// El botón flotante de WhatsApp se esconde mientras se ve la agenda
// (para que no tape horarios ni el botón de apartar)
if ("IntersectionObserver" in window) {
  const flotante = document.querySelector(".whatsapp-flotante");
  new IntersectionObserver(function (e) {
    flotante.classList.toggle("whatsapp-flotante--oculto", e[0].isIntersecting);
  }, { threshold: 0.05 }).observe(document.querySelector(".agenda__caja"));
}

// Si la agenda no está disponible, lo decimos claro (sin horarios inventados)
if (MODO === "caido") {
  document.getElementById("agendaCaida").hidden = false;
  actualizarResumen();
}

// Regreso de Mercado Pago: la URL trae ?pago=ok, ?pago=error o ?pago=pendiente
// Cuidado: CUALQUIERA puede escribir esa URL y mandarla. Por eso:
//  - solo se muestra si los pagos están prendidos (USA_PAGOS)
//  - el texto es prudente ("si tu pago se completó…"): la página NO sabe si pagó;
//    eso solo lo sabe el servidor (pago-mp) y la doctora lo ve en su panel
//  - se usa hasOwnProperty: con un objeto normal, ?pago=constructor o
//    ?pago=__proto__ "existen" (vienen de fábrica) y salía una caja vacía
(function avisoDePago() {
  const estado = new URLSearchParams(location.search).get("pago");
  if (!estado || !USA_PAGOS) return;
  const TEXTOS = {
    ok: ["Regresaste de Mercado Pago", "Si tu pago se completó, tu horario queda apartado y la doctora te lo confirma por WhatsApp. ¿Dudas? Escríbenos."],
    pendiente: ["Tu pago está en proceso", "En cuanto Mercado Pago lo confirme, tu cita queda apartada."],
    error: ["El pago no se completó", "No se te cobró nada. Tu horario se libera en 30 minutos; puedes intentarlo de nuevo."]
  };
  if (!Object.prototype.hasOwnProperty.call(TEXTOS, estado)) return;
  const textos = TEXTOS[estado];
  const caja = document.getElementById("avisoPago");
  caja.querySelector("strong").textContent = textos[0];
  caja.querySelector("p").textContent = textos[1];
  caja.classList.add("aviso-pago--" + estado);
  caja.hidden = false;
  history.replaceState(null, "", location.pathname + "#agenda"); // limpia la URL
  document.getElementById("agenda").scrollIntoView();
})();

// =========================================================
// 6. COMPARADOR ANTES / DESPUÉS
//    El control deslizable cambia la variable CSS --pos.
// =========================================================
document.querySelectorAll(".comparador").forEach(function (comp) {
  const control = comp.querySelector(".comparador__control");
  control.addEventListener("input", function () {
    comp.style.setProperty("--pos", control.value + "%");
  });
  // La máscara se calcula solo cuando el comparador está por aparecer en pantalla
  if ("IntersectionObserver" in window) {
    const obs = new IntersectionObserver(function (e) {
      if (e[0].isIntersecting) { obs.disconnect(); crearAntesSimulado(comp); }
    }, { rootMargin: "300px" });
    obs.observe(comp);
  } else crearAntesSimulado(comp);
});

// ---------------------------------------------------------
// 6b. SIMULACIÓN DEL "ANTES" SOLO EN LOS DIENTES (máscara)
//     Copia la foto en un <canvas> y revisa pixel por pixel.
//     Solo amarillea los que parecen diente:
//       - están dentro de la zona de la boca (data-boca)
//       - son claros (mucha luz)
//       - son casi blancos (poco color)
//     La piel y los labios tienen más color, así que no se tocan.
//     Con un cliente real esto se borra: van dos fotos reales.
// ---------------------------------------------------------
function suave(a, b, x) { // 0 antes de a, 1 después de b, curva suave en medio
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function crearAntesSimulado(comp) {
  const destino = comp.querySelector(".comparador__foto--antes");
  const boca = (comp.dataset.boca || "0.5 0.5 0.3 0.2").split(" ").map(Number); // centro x, centro y, radio x, radio y (de 0 a 1)
  const original = new Image();
  original.crossOrigin = "anonymous"; // necesario para poder leer los pixeles de una foto de otro sitio
  original.onload = function () {
    try {
      const ancho = original.naturalWidth, alto = original.naturalHeight;
      const lienzo = document.createElement("canvas");
      lienzo.width = ancho; lienzo.height = alto;
      const ctx = lienzo.getContext("2d");
      ctx.drawImage(original, 0, 0);
      const datos = ctx.getImageData(0, 0, ancho, alto);
      const px = datos.data;

      // Solo recorremos el rectángulo que encierra la boca (no toda la foto)
      const x0 = Math.max(0, Math.floor((boca[0] - boca[2]) * ancho)), x1 = Math.min(ancho, Math.ceil((boca[0] + boca[2]) * ancho));
      const y0 = Math.max(0, Math.floor((boca[1] - boca[3]) * alto)),  y1 = Math.min(alto, Math.ceil((boca[1] + boca[3]) * alto));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          // ¿Qué tan dentro de la boca está? (1 = centro, 0 = fuera)
          const dx = (x / ancho - boca[0]) / boca[2];
          const dy = (y / alto - boca[1]) / boca[3];
          const zona = 1 - suave(0.75, 1, Math.sqrt(dx * dx + dy * dy));
          if (zona <= 0) continue;

          const i = (y * ancho + x) * 4;
          const r = px[i], g = px[i + 1], b = px[i + 2];
          const max = Math.max(r, g, b), min = Math.min(r, g, b);
          const luz = max / 255;                         // qué tan claro
          const color = max === 0 ? 0 : (max - min) / max; // qué tan "pintado" (saturación)
          const esDiente = suave(0.55, 0.78, luz) * (1 - suave(0.22, 0.38, color)) * zona;
          if (esDiente <= 0.01) continue;

          // Diente "antes": más amarillo y un poco más opaco
          const f = 0.85 * esDiente;
          px[i]     = r + (r * 0.98 - r) * f;   // el rojo casi igual
          px[i + 1] = g + (g * 0.89 - g) * f;   // un poco menos verde
          px[i + 2] = b + (b * 0.62 - b) * f;   // mucho menos azul = tono crema/amarillo
        }
      }
      ctx.putImageData(datos, 0, 0);
      destino.src = lienzo.toDataURL("image/jpeg", 0.9);
      comp.classList.add("comparador--mascara"); // quita el filtro de toda la foto
    } catch (e) {
      // Si el navegador no deja leer la foto, se queda el filtro simple
      console.warn("No se pudo crear la máscara de dientes:", e);
    }
  };
  original.src = destino.getAttribute("src");
}
