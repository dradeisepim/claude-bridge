// Service worker minimo: permite instalar como aplicativo. Nao guarda nada em cache (sempre busca no computador).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
