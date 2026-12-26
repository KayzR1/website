// Generates projects.html, notes.html, notes/*.html and sitemap.xml from
// projects.json and notes/*.md. No dependencies. Run: node scripts/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, inline, render, plain } from './markdown.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8'));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), s); };

const NAV = (cur) => `<nav aria-label="Main"><a href="/">Home</a><a href="/projects.html"${cur === 'projects' ? ' aria-current="page"' : ''}>Projects</a><a href="/notes.html"${cur === 'notes' ? ' aria-current="page"' : ''}>Notes</a><a href="https://www.linkedin.com/in/kartavya-hirani">LinkedIn</a></nav>`;
const FOOTER = `<footer>
    <a href="https://github.com/KayzR1">github</a><span>|</span><a href="mailto:kartu.hirani@gmail.com">email</a><span>|</span><a href="tel:+19848376828">(984) 837 6828</a>
  </footer>`;

function page({ title, description, path: p, cur, main }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description).replace(/"/g, '&quot;')}">
  <meta name="theme-color" content="#f4f1ea">
  <link rel="canonical" href="${cfg.origin}${p}">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@500&amp;display=swap">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header>
    <a class="name" href="/">Kartavya Hirani</a>
    ${NAV(cur)}
  </header>
  <main class="page">
${main}
  </main>
  ${FOOTER}
</body>
</html>
`;
}

// ---------- projects ----------
const data = JSON.parse(read('projects.json'));
const items = data.projects.map((p) => `      <li id="${esc(p.slug)}">
        <h2><a href="${esc(p.url)}">${esc(p.name)}</a></h2>
        <p>${esc(p.website)}${p.live ? ` <a href="${esc(p.live)}">Try it live</a>.` : ''}</p>
      </li>`).join('\n');
write('projects.html', page({
  title: 'Projects · Kartavya Hirani',
  description: 'Skylane, skylaneDAA, Frank, Ember, Heelsville and swiftVision: the autonomous systems Kartavya Hirani has built.',
  path: '/projects.html', cur: 'projects',
  main: `    <h1>Projects</h1>
    <ul class="list">
${items}
    </ul>
    <p class="more">More on <a href="https://github.com/KayzR1?tab=repositories">GitHub</a>.</p>`,
}));

// ---------- notes ----------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function parseNote(file) {
  const raw = fs.readFileSync(path.join(root, 'notes', file), 'utf8').replace(/\r\n/g, '\n');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n+([\s\S]*)$/);
  if (!m) throw new Error(`${file}: missing front matter (--- title/date ---)`);
  const meta = Object.fromEntries(m[1].split('\n').map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
  if (!meta.title || !/^\d{4}-\d{2}(-\d{2})?$/.test(meta.date || '')) throw new Error(`${file}: needs title and date (YYYY-MM or YYYY-MM-DD)`);
  const [y, mo, d] = meta.date.split('-');
  const shown = d ? `${MONTHS[+mo - 1]} ${+d}, ${y}` : `${MONTHS[+mo - 1]} ${y}`;
  const body = m[2].trim();
  const first = plain(body.split(/\n{2,}/)[0]);
  const preview = first.length > 160 ? first.slice(0, 160).replace(/\s+\S*$/, '') + '…' : first;
  return { slug: file.replace(/\.md$/, ''), title: meta.title, date: meta.date, shown, body, preview };
}
const notes = fs.readdirSync(path.join(root, 'notes')).filter((f) => f.endsWith('.md')).map(parseNote)
  .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));

// remove stale generated note pages
const outDir = path.join(root, 'notes');
for (const f of fs.readdirSync(outDir)) if (f.endsWith('.html') && !notes.some((n) => `${n.slug}.html` === f)) fs.unlinkSync(path.join(outDir, f));

for (const n of notes) {
  write(`notes/${n.slug}.html`, page({
    title: `${n.title} · Kartavya Hirani`,
    description: n.preview,
    path: `/notes/${n.slug}.html`, cur: 'notes',
    main: `    <article class="note-page">
      <time datetime="${n.date}" class="meta">${n.shown}</time>
      <h1 class="note-title">${inline(n.title)}</h1>
${render(n.body).map((b) => '      ' + b).join('\n')}
      <p class="more"><a href="/notes.html">All notes</a></p>
    </article>`,
  }));
}

write('notes.html', page({
  title: 'Notes · Kartavya Hirani',
  description: 'Half-finished ideas from Kartavya Hirani.',
  path: '/notes.html', cur: 'notes',
  main: `    <h1>Notes</h1>
${notes.map((n) => `    <article class="note" id="${esc(n.slug)}">
      <time datetime="${n.date}" class="meta">${n.shown}</time>
      <div><h2><a href="/notes/${esc(n.slug)}.html">${inline(n.title)}</a></h2>
        <p class="preview">${esc(n.preview)}</p></div>
    </article>`).join('\n')}`,
}));

// ---------- sitemap ----------
const urls = ['/', '/projects.html', '/notes.html', ...notes.map((n) => `/notes/${n.slug}.html`)];
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `<url><loc>${cfg.origin}${u}</loc></url>`).join('\n')}
</urlset>
`);
console.log(`built ${data.projects.length} projects, ${notes.length} notes`);
