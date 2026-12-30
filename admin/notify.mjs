// The Notifications screen's switch: lets this phone or computer receive Cortex's notifications. The sending is done by the hourly job.
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const idOf = async (endpoint) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)))].slice(0, 6).map((x) => x.toString(16).padStart(2, '0')).join('');

// the page itself is outside the worker's scope, so navigator.serviceWorker.ready would never come: wait for this registration instead
const active = async (reg) => { const sw = reg.active || reg.waiting || reg.installing; if (sw.state !== 'activated') await new Promise((ok) => sw.addEventListener('statechange', () => sw.state === 'activated' && ok())); };

export function createNotify({ h, request, act, notice, clearNotices }) {
  function section() {
    const box = h('section', { class: 'home-section', id: 'notify-box' });
    const line = (...kids) => box.replaceChildren(...kids.filter(Boolean));
    const draw = async () => {
      let d; try { d = (await request('/api/projects?push=1')).push; } catch (e) { return line(h('p', { class: 'meta' }, e.message)); }
      if (!d.key) return line(h('p', { class: 'meta' }, 'Not set up: PUSH_PUBLIC_KEY is missing in Vercel.'));
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return line(h('p', { class: 'meta' }, 'Add Cortex to your Home Screen, open it from there, and this switch appears.'));
      let sub = null; try { const reg = await navigator.serviceWorker.getRegistration('/admin/'); sub = reg ? await reg.pushManager.getSubscription() : null; } catch { sub = null; }
      const on = !!sub && d.devices.includes(await idOf(sub.endpoint));
      if (!on) return line(h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', id: 'notify-on', onclick: () => act(turnOn) }, 'Turn on notifications')), Notification.permission === 'denied' ? h('p', { class: 'meta' }, 'Notifications are blocked for Cortex in your settings.') : null);
      return line(h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', id: 'notify-off', onclick: () => act(() => turnOff(sub)) }, 'Turn off')), h('p', { class: 'meta' }, `On for ${d.devices.length} ${d.devices.length === 1 ? 'device' : 'devices'}.`));
    };
    const turnOn = async () => {
      clearNotices();
      const d = (await request('/api/projects?push=1')).push;
      const perm = await Notification.requestPermission(); // has to come from a tap
      if (perm !== 'granted') { notice('warn', 'Notifications were not allowed.'); return draw(); }
      const reg = await navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }); await active(reg);
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(d.key) });
      await request('/api/projects', { action: 'push', op: 'subscribe', subscription: sub.toJSON() }); notice('ok', 'Notifications are on.'); await draw();
    };
    const turnOff = async (sub) => { clearNotices(); const endpoint = sub.endpoint; await request('/api/projects', { action: 'push', op: 'unsubscribe', endpoint }); await sub.unsubscribe(); notice('ok', 'Notifications are off.'); await draw(); };
    draw(); return box; // fills in when the answer arrives
  }
  // "On" or "Off" for the Menu row; blank when this browser cannot get notifications at all
  async function state() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return '';
    const d = (await request('/api/projects?push=1')).push; if (!d.key) return '';
    const reg = await navigator.serviceWorker.getRegistration('/admin/'), sub = reg ? await reg.pushManager.getSubscription() : null;
    return sub && d.devices.includes(await idOf(sub.endpoint)) ? 'On' : 'Off';
  }
  return { section, state };
}
