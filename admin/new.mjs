// The New screen: what the opportunity finder found that you have not decided about, with Add and Dismiss (and Undo after each).
// Everything shown is set as text; the only links are the listings (a new tab, no opener) and Devpost, which Cortex never fetches.
const short = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const range = (a, b) => (a === b ? short(a) : a.slice(0, 7) === b.slice(0, 7) ? `${short(a)}–${Number(b.slice(8))}` : `${short(a)} – ${short(b)}`);

// The second line of an item: the role and where, or where a hackathon is.
export const subOf = (it) => (it.kind === 'hackathon' ? it.place : [it.role, it.place].filter(Boolean).join(', '));
// The right-hand side of the first line, and the small line under the reason (deadline and class year; an unread deadline says so).
export function factsOf(it) {
  const deadline = it.kind !== 'internship' ? '' : it.deadline === 'rolling' ? 'Rolling' : it.deadline && it.deadline !== 'check' ? `Apply by ${short(it.deadline)}` : 'Deadline unknown';
  return { when: it.kind === 'hackathon' ? range(it.starts, it.ends) : it.posted ? `Posted ${short(it.posted)}` : '', meta: [deadline, it.standing].filter(Boolean).join(' · ') };
}

// Listings Gemini never ranked go newest first, in the places they hold; everything else stays where it is.
export function ordered(items) {
  const raw = items.filter((i) => i.unranked).sort((a, b) => (a.posted < b.posted ? 1 : a.posted > b.posted ? -1 : 0));
  return items.map((i) => (i.unranked ? raw.shift() : i));
}

export function createNew({ h, main, request, notice, clearNotices, fail, mark, go, findNow }) {
  let st = null; // the open screen: { n, left: how many are still new, countEl }
  let n = 0;

  async function load(keepNotices) {
    const mine = ++n; main.replaceChildren(h('p', { class: 'meta' }, 'Loading…'));
    let d; try { d = (await request('/api/projects?opps=1')).opps; } catch (e) { if (mine === n) main.replaceChildren(back(), h('p', { class: 'lead' }, e.message), h('button', { class: 'btn', type: 'button', onclick: show }, 'Try again')); return null; }
    if (mine !== n) return null;
    if (!keepNotices) clearNotices();
    draw(d); return d;
  }
  const back = () => h('div', { class: 'n-back' }, h('button', { type: 'button', class: 'linklike', id: 'new-back', onclick: () => go('today') }, '‹ Today'));

  function draw(d) {
    const countEl = h('span', { class: 'n-count' }, d.count ? String(d.count) : ''), working = new Set();
    st = { left: d.count, countEl }; window.dispatchEvent(new CustomEvent('cortex:new-count', { detail: d.count }));
    const setLeft = (k) => { st.left = k; countEl.textContent = k ? String(k) : ''; window.dispatchEvent(new CustomEvent('cortex:new-count', { detail: k })); };
    const search = (id, cls, label) => h('button', { type: 'button', class: cls, id, onclick: (ev) => findNow(ev.currentTarget, label, async () => {
      const before = new Set(d.items.map((i) => i.id)), raw = d.items.some((i) => i.unranked), r = await load(true); if (!r || (r.run && r.run.problem)) return '';
      const k = r.items.filter((i) => !before.has(i.id)).length; return k ? `${k} new.` : raw && !r.items.some((i) => i.unranked) ? 'Ranked.' : 'Nothing new.';
    }) }, label);
    const find = search('find-now', 'btn', 'Find now'), trouble = d.run && d.run.problem ? `Search failed. ${d.run.problem}` : d.items.some((i) => i.unranked) ? 'Ranking failed' : '';
    const list = h('ul', { class: 'n-list' });
    const paint = (li, it, state) => {
      li.className = `n-item${state === 'new' ? '' : ' n-after'}`;
      if (state !== 'new') { // the choice was made: one line, and a way back
        const undo = h('button', { type: 'button', class: 'linklike n-undo', onclick: () => run(it, 'undo', 'new', li) }, 'Undo');
        return li.replaceChildren(h('p', { class: 'n-done' }, h('span', { class: 'n-done-name' }, it.name), ` ${state === 'added' ? 'added.' : 'dismissed.'} `, undo));
      }
      const f = factsOf(it), sub = subOf(it);
      li.replaceChildren(...[
        h('div', { class: 'n-head' }, h('a', { class: 'n-name', href: it.link, target: '_blank', rel: 'noopener' }, it.name), f.when ? h('span', { class: 'n-when' }, f.when) : null),
        sub ? h('p', { class: 'n-sub' }, sub) : null, h('p', { class: 'n-why' }, it.reason), f.meta ? h('p', { class: 'n-meta' }, f.meta) : null,
        h('div', { class: 'n-actions' }, h('button', { type: 'button', class: 'btn primary n-add', onclick: () => run(it, 'add', 'added', li) }, 'Add'), h('button', { type: 'button', class: 'btn n-dismiss', onclick: () => run(it, 'dismiss', 'dismissed', li) }, 'Dismiss'))].filter(Boolean));
    };
    async function run(it, op, to, li) {
      if (working.has(it.id)) return; working.add(it.id); li.classList.add('n-busy'); clearNotices();
      try { const r = await request('/api/projects', { action: 'opps', op, id: it.id }); setLeft(r.count); paint(li, it, to); if (to === 'new') li.querySelector('.n-add').focus(); else li.querySelector('.n-undo').focus(); }
      catch (e) { li.classList.remove('n-busy'); fail(e); if (e.code === 'not_found' || e.code === 'conflict') load(true); }
      finally { working.delete(it.id); li.classList.remove('n-busy'); }
    }
    for (const it of ordered(d.items)) { const li = h('li', { 'data-id': it.id }); paint(li, it, 'new'); list.append(li); }
    main.replaceChildren(h('div', { class: 'new-screen' }, back(),
      h('div', { class: 'screen-head' }, h('h1', {}, 'New ', countEl), find),
      trouble ? h('div', { class: 'n-problem', role: 'status' }, h('p', {}, trouble), search('find-again', 'linklike', 'Try again')) : null,
      d.items.length ? list : h('p', { class: 'meta n-none' }, 'Nothing new.'),
      h('p', { class: 'n-foot' }, h('a', { href: 'https://devpost.com/hackathons', target: '_blank', rel: 'noopener' }, 'Devpost'))));
  }

  async function show() { mark('new'); st = null; await load(false); }
  return { show, close() { st = null; n++; }, isOpen: () => !!st };
}
