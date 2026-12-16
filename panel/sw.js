// =========================================================
// SERVICE WORKER: lo que permite instalar el panel como app
// y mostrar notificaciones.
// Guarda una copia de la "cáscara" del panel para que abra
// rápido; las citas SIEMPRE se piden frescas a la base de datos.
// =========================================================
const CACHE = "panel-v1";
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
      .then(function (r) { const copia = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copia); }); return r; })
      .catch(function () { return caches.match(e.request); })
  );
});

// Al tocar una notificación, abre (o enfoca) el panel
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(function (ventanas) {
    for (const v of ventanas) if ("focus" in v) return v.focus();
    return self.clients.openWindow("./");
  }));
});
