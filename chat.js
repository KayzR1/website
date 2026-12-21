// Every word the site says lives here; the source of truth for wording is script.md.
const card = (label, href, img, alt) => ({ label, href, img, alt });

export const nodes = {
  start: { say: ["hey, i'm kartavya 👋", "i study at UNC and build software on the side", "what do you want to see?"],
    next: ['work', 'contact'] },
  work: { label: 'what have you built', say: ['a few recent ones, plus where it all started'],
    next: ['skylane', 'frank', 'ember', 'heelsville', 'swiftvision', 'early'] },
  frank: { label: 'frank', say: ['frank is your Canvas, by text', "you ask what's due or what you need on the final, it answers in a few lines. it also texts you before deadlines",
    card('Visit Frank ↗', 'https://justtextfrank.com', 'assets/frank.jpg', "Frank's website beside a phone showing a morning brief by text")],
    next: ['frankWhy', 'skylane', 'work'] },
  frankWhy: { label: 'why did you make it', say: ['honestly, opening Canvas was so annoying. truly one of the most painful things', 'just to check a grade i had to go through the whole Onyen login', 'so i thought: how much better would it be if Canvas just texted me?'],
    next: ['ember', 'work'] },
  ember: { label: 'ember', say: ['ember is a fire simulator for a base on the Moon', 'five of us built it for NASA Space Apps 2026, using combustion data from the ISS', 'my part: the Red and Blue agents that hunt for the hardest fire to detect, and the 3D habitat',
    card('Open Ember ↗', 'https://ember-murex-gamma.vercel.app/', 'assets/ember.jpg', "Ember's mission setup panel next to a 3D Moon with a habitat")],
    next: ['emberHard', 'frank', 'work'] },
  emberHard: { label: 'what was hard', say: ['getting the physics right'], next: ['frank', 'work'] },
  skylane: { label: 'skylane', say: ['skylane is a drone traffic simulator over the Research Triangle', 'there is no air traffic controller. every drone senses the others through noisy radar and lossy Remote ID, builds its own picture of the traffic and decides for itself when to get out of the way',
    card('Skylane on GitHub ↗', 'https://github.com/KayzR1/skylane')],
    next: ['heelsville', 'swiftvision', 'work'] },
  heelsville: { label: 'heelsville', say: ['heelsville is UNC campus as a 3D world you can play in your browser', "walk it or fly it as the ram. it's built from OpenStreetMap, real building heights and USGS terrain, and there are quests, like ringing the Bell Tower",
    card('Heelsville on GitHub ↗', 'https://github.com/KayzR1/heelsville')],
    next: ['skylane', 'swiftvision', 'work'] },
  swiftvision: { label: 'swiftvision', say: ['swiftVision lets you control your Mac with hand gestures through the webcam', 'point to move the cursor, pinch to click, swipe to switch desktops. it runs offline in the menu bar, and i rewrote it natively in Swift after a Python prototype',
    card('swiftVision on GitHub ↗', 'https://github.com/KayzR1/swiftVision')],
    next: ['skylane', 'heelsville', 'work'] },
  early: { label: 'the early stuff', say: ['browser games', 'a T-Rex runner, Angry Birds, a car race, a virtual pet', 'seventy-odd small repos since 2020, most of them a weekend each',
    card('All repos ↗', 'https://github.com/KayzR1?tab=repositories')],
    next: ['work', 'contact'] },
  contact: { label: 'how do i reach you', say: ["building something? please reach out, i'd love to hear about it",
    card('kartu.hirani@gmail.com', 'mailto:kartu.hirani@gmail.com'), card('(984) 837 6828', 'tel:+19848376828'), card('GitHub ↗', 'https://github.com/KayzR1'), card('LinkedIn ↗', 'https://www.linkedin.com/in/kartavya-hirani')],
    next: ['work'] },
  unknown: { say: ["ha, i don't have an answer for that one. try one of these"], next: ['work', 'contact'] },
};

// Order matters: the more specific question comes before the project name.
const words = [
  ['frankWhy', /\bwhy\b.*\b(frank|it)\b|^why\??$/],
  ['emberHard', /\bhard(est)?\b|\bdifficult\b/],
  ['skylane', /\b(skylane|drones?|air traffic)\b/],
  ['heelsville', /\b(heelsville|campus|ram)\b/],
  ['swiftvision', /\b(swift-?vision|gestures?|webcam|hand)\b/],
  ['frank', /\b(frank|canvas)\b/],
  ['ember', /\b(ember|moon|fire|nasa)\b/],
  ['early', /\b(early|games?|repos?|started)\b/],
  ['contact', /\b(reach|contact|e-?mail|github|hire)\b/],
  ['work', /\b(built|build|projects?|work|back)\b/],
  ['start', /^(hi|hey|hello|yo)\b/],
];

export const match = (text) => words.find(([, re]) => re.test(text.trim().toLowerCase()))?.[0] ?? 'unknown';

if (typeof document !== 'undefined') {
  const [log, chips, form, input] = ['log', 'chips', 'form', 'text'].map((id) => document.getElementById(id));
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = (ms) => new Promise((r) => setTimeout(r, still ? 0 : ms));
  let busy = false;

  const add = (el) => {
    log.append(el);
    log.scrollTop = log.scrollHeight;
    return el;
  };
  const make = (tag, props) => Object.assign(document.createElement(tag), props);

  const bubble = (item) => {
    if (typeof item === 'string') return make('p', { className: 'msg', textContent: item });
    const a = make('a', { className: 'card', href: item.href });
    if (!/^(mailto|tel):/.test(item.href)) Object.assign(a, { target: '_blank', rel: 'noopener' });
    if (item.img) a.append(make('img', { src: item.img, alt: item.alt, width: 1440, height: 1080, onload: () => { log.scrollTop = log.scrollHeight; } }));
    a.append(make('span', { textContent: item.label }));
    return a;
  };

  async function reply(id) {
    busy = true;
    const hadFocus = chips.contains(document.activeElement);
    chips.replaceChildren();
    for (const item of nodes[id].say) {
      const typing = add(make('div', { className: 'typing', innerHTML: '<i></i><i></i><i></i>', ariaHidden: 'true' }));
      await wait(typeof item === 'string' ? Math.min(350 + item.length * 12, 1100) : 500);
      typing.remove();
      add(bubble(item));
    }
    chips.replaceChildren(...nodes[id].next.map((next) => make('button', {
      type: 'button', textContent: nodes[next].label, onclick: () => ask(nodes[next].label, next),
    })));
    log.scrollTop = log.scrollHeight;
    if (hadFocus) chips.firstElementChild.focus({ preventScroll: true });
    busy = false;
  }

  function ask(text, id) {
    add(make('p', { className: 'msg me', textContent: text }));
    reply(id);
  }

  form.onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = '';
    ask(text, match(text));
  };

  reply('start');
}
