// =========================================================
// SERVICE WORKER: lo que permite instalar el panel como app
// y mostrar notificaciones.
// Guarda una copia de la "cáscara" del panel para que abra
// rápido; las citas SIEMPRE se piden frescas a la base de datos.
// =========================================================
const CACHE = "panel-v3";
const ARCHIVOS = ["./", "index.html", "panel.css", "panel.js", "../config.js", "icono.svg", "icono-192.png", "manifest.webmanifest"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ARCHIVOS); }));
  self.skipWaiting();
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (claves) {
    return Promise.all(claves.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }));
  self.clients.claim();
});

// Primero internet; si no hay, la copia guardada (solo archivos propios)
self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(function (r) {
        // solo guardamos respuestas buenas (nunca un error 404/500)
        if (r.ok) { const copia = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copia); }); }
        return r;
      })
      // sin internet: la copia guardada (sin importar el ?v= de la versión)
      .catch(function () {
        return caches.match(e.request, { ignoreSearch: true }).then(function (r) { return r || Response.error(); });
      })
  );
});

// Llegó un aviso desde el servidor (función avisar-cita): lo mostramos,
// aunque la app esté cerrada
self.addEventListener("push", function (e) {
  let datos = { title: "Nueva cita", body: "Abre el panel para verla." };
  try { if (e.data) datos = Object.assign(datos, e.data.json()); } catch (err) {}
  e.waitUntil(self.registration.showNotification(datos.title, {
    body: datos.body,
    icon: "icono-192.png",
    badge: "icono-192.png",
    tag: datos.tag || "cita",
    renotify: true,
    vibrate: [200, 100, 200],
    data: { url: datos.url || "./" }
  }));
});

// Al tocar una notificación, abre (o enfoca) el panel
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(function (ventanas) {
    // si el panel ya está abierto, lo enfocamos y recargamos para ver la cita nueva
    for (const v of ventanas) if ("focus" in v) return v.focus().then(function (w) { return w && w.navigate ? w.navigate(w.url) : w; });
    return self.clients.openWindow((e.notification.data && e.notification.data.url) || "./");
  }));
});
