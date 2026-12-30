// Shows the notifications Cortex sends, and takes you to the right place when one is tapped. Nothing is cached and nothing else is intercepted.
const WHERE = /^[a-z]{3,10}(:[a-z]{3,12})?$/; // "posts", "new", "pipeline:hackathons", "capture": a place in Cortex, never an address
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let m = {}; try { m = e.data ? e.data.json() : {}; } catch { m = {}; }
  const title = typeof m.title === 'string' && m.title ? m.title.slice(0, 80) : 'Cortex';
  e.waitUntil(self.registration.showNotification(title, { body: typeof m.body === 'string' ? m.body.slice(0, 200) : '', tag: typeof m.tag === 'string' ? m.tag.slice(0, 80) : undefined, icon: '/admin/icon-192.png', data: { go: typeof m.go === 'string' && WHERE.test(m.go) ? m.go : '' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const go = (e.notification.data && e.notification.data.go) || '';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
    const open = all.find((w) => new URL(w.url).pathname.startsWith('/admin'));
    if (open) { if (go) open.postMessage({ go }); return open.focus(); }
    return self.clients.openWindow(go ? `/admin?go=${encodeURIComponent(go)}` : '/admin');
  }));
});
