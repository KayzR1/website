// Generates projects.html, notes.html, notes/*.html, sitemap.xml and feed.xml from
// projects.json and notes/*.md. No dependencies. Run: node scripts/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { esc, inline, renderBody, plain, firstText } from './markdown.mjs';
import { projectItem, projectsDescription } from './projects-html.mjs';
import { feedXml } from './feed.mjs';
import { homeCopy } from './home-html.mjs';

const require = createRequire(import.meta.url);
const fmt = require('../api/_lib/note-format.js'); // same rules the admin enforces
const projects = require('../api/_lib/projects-format.js');
const home = require('../api/_lib/home-format.js');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'scripts/config.json'), 'utf8'));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), s); };

const NAV = (cur) => `<nav aria-label="Main"><a href="/">Home</a><a href="/projects.html"${cur === 'projects' ? ' aria-current="page"' : ''}>Projects</a><a href="/notes.html"${cur === 'notes' ? ' aria-current="page"' : ''}>Notes</a><a href="https://www.linkedin.com/in/kartavya-hirani">LinkedIn</a></nav>`;
const FOOTER = `<footer>
    <a href="https://github.com/KayzR1">github</a><span>|</span><a href="mailto:kartu.hirani@gmail.com">email</a><span>|</span><a href="tel:+19848376828">(984) 837 6828</a>
  </footer>`;

// on every public page, and nowhere in /admin: the feed link, and Vercel Web Analytics (a script Vercel serves from this
// site once Analytics is switched on for the project; until then it is a harmless 404)
const HEAD_LINKS = `  <link rel="alternate" type="application/rss+xml" title="Kartavya Hirani: Notes" href="/feed.xml">
  <script defer src="/_vercel/insights/script.js"></script>`;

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
${HEAD_LINKS}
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

// ---------- pages written in /admin: notes/<slug>.md and projects/<slug>.md ----------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function parsePage(dir, file) {
  const slug = file.replace(/\.md$/, '');
  if (!fmt.SLUG_RE.test(slug) || slug.length > fmt.MAX_SLUG) throw new Error('file name must be a lowercase slug');
  const { title, date, body } = fmt.parse(fs.readFileSync(path.join(root, dir, file), 'utf8'));
  const [y, mo, d] = date.split('-');
  const shown = d ? `${MONTHS[+mo - 1]} ${+d}, ${y}` : `${MONTHS[+mo - 1]} ${y}`;
  const first = plain(firstText(body));
  const preview = first.length > 160 ? first.slice(0, 160).replace(/\s+\S*$/, '') + '…' : first;
  return { slug, title, date, shown, body, preview };
}
// one bad page is skipped with a warning; it never stops the others from building
const pagesIn = (dir) => (fs.existsSync(path.join(root, dir)) ? fs.readdirSync(path.join(root, dir)) : []).filter((f) => f.endsWith('.md')).flatMap((f) => {
  try { return [parsePage(dir, f)]; } catch (e) { console.log(`::warning file=${dir}/${f}::Skipped ${dir}/${f}: ${e.message}`); return []; }
});
const removeStale = (dir, keep) => { for (const f of fs.existsSync(path.join(root, dir)) ? fs.readdirSync(path.join(root, dir)) : []) if (f.endsWith('.html') && !keep.some((n) => `${n.slug}.html` === f)) fs.unlinkSync(path.join(root, dir, f)); };

// ---------- projects ----------
const data = JSON.parse(read('projects.json'));
const shown = projects.visible(data); // hidden projects stay in projects.json but not on the site

// A project page shows only while its project is shown: hiding or deleting the project takes the page down at the next build.
const projectPages = pagesIn('projects').filter((n) => {
  if (shown.some((p) => p.slug === n.slug)) return true;
  console.log(`::warning file=projects/${n.slug}.md::Skipped projects/${n.slug}.md: no shown project has this address`); return false;
}).sort((a, b) => a.slug.localeCompare(b.slug));
removeStale('projects', projectPages);
for (const n of projectPages) {
  const p = shown.find((x) => x.slug === n.slug);
  write(`projects/${n.slug}.html`, page({
    title: `${n.title} · Kartavya Hirani`,
    description: n.preview || projectsDescription([p]),
    path: `/projects/${n.slug}.html`, cur: 'projects',
    main: `    <article class="note-page">
      <time datetime="${n.date}" class="meta">${n.shown}</time>
      <h1 class="note-title">${inline(n.title)}</h1>
${renderBody(n.body)}
      <p class="more"><a href="/projects.html">All projects</a> · <a href="${esc(p.url)}">${esc(p.name)} on GitHub</a>${p.live ? ` · <a href="${esc(p.live)}">Try it live</a>` : ''}</p>
    </article>`,
  }));
}

const items = shown.map((p) => projectItem(p, { page: projectPages.some((n) => n.slug === p.slug) })).join('\n');
write('projects.html', page({
  title: 'Projects · Kartavya Hirani',
  description: projectsDescription(shown),
  path: '/projects.html', cur: 'projects',
  main: `    <h1>Projects</h1>
    <ul class="list">
${items}
    </ul>
    <p class="more">More on <a href="https://github.com/KayzR1?tab=repositories">GitHub</a>.</p>`,
}));

// ---------- notes ----------
const notes = pagesIn('notes').sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
removeStale('notes', notes);

for (const n of notes) {
  write(`notes/${n.slug}.html`, page({
    title: `${n.title} · Kartavya Hirani`,
    description: n.preview,
    path: `/notes/${n.slug}.html`, cur: 'notes',
    main: `    <article class="note-page">
      <time datetime="${n.date}" class="meta">${n.shown}</time>
      <h1 class="note-title">${inline(n.title)}</h1>
${renderBody(n.body)}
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

// ---------- home page text ----------
// the paragraphs between the markers in index.html come from home.json; everything else in the file is left as it is
const HOME_BLOCK = /(<!-- home:start -->\n)[\s\S]*?(\n\s*<!-- home:end -->)/;
{
  const html = read('index.html');
  if (!HOME_BLOCK.test(html)) throw new Error('index.html is missing the home:start and home:end markers');
  const next = html.replace(HOME_BLOCK, (_, a, b) => `${a}${homeCopy(home.parseHome(read('home.json')).paragraphs)}${b}`);
  if (next !== html) write('index.html', next);
}

// ---------- sitemap ----------
const urls = ['/', '/projects.html', ...projectPages.map((n) => `/projects/${n.slug}.html`), '/notes.html', ...notes.map((n) => `/notes/${n.slug}.html`)];
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `<url><loc>${cfg.origin}${u}</loc></url>`).join('\n')}
</urlset>
`);
// ---------- feed ----------
write('feed.xml', feedXml({ origin: cfg.origin, title: 'Kartavya Hirani: Notes', description: 'Half-finished ideas from Kartavya Hirani.', notes }));
console.log(`built ${shown.length} projects, ${notes.length} notes, ${projectPages.length} project pages`);
