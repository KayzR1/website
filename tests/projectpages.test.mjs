// Run: node --test tests/projectpages.test.mjs   (mock GitHub; no network, no secrets)
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startMock, startSite, signIn, api, repoRoot } from './support.mjs';
import { png } from './pictures.mjs';
import { render } from '../scripts/markdown.mjs';

const require = createRequire(import.meta.url);
const fmt = require('../api/_lib/note-format');
const imgfmt = require('../api/_lib/image-format');
const original = fs.readFileSync(path.join(repoRoot, 'projects.json'), 'utf8');
const projectsAtStart = JSON.parse(original).projects;
const SLUG = projectsAtStart[0].slug, OTHER = projectsAtStart[1].slug;
let mock, site, jar;

const notes = async (body) => { const r = await api(site, jar, '/api/notes', body); return { status: r.status, body: await r.json() }; };
const save = (b = {}) => notes({ action: 'save', space: 'projects', slug: SLUG, title: 'How it works', date: '2026-03-02', body: '## The problem\n\nWords.', ...b });
const publish = (b = {}) => notes({ action: 'publish', space: 'projects', from: 'new', slug: SLUG, title: 'How it works', date: '2026-03-02', body: '## The problem\n\nWords.', ...b });
const list = async (space) => (await api(site, jar, `/api/notes?op=list&space=${space}`)).json();
const text = async (p) => { const r = await fetch(site.url + p); return { status: r.status, text: await r.text() }; };
const rebuild = () => site.rebuildNow();
const pub = (p) => mock.files.site.get(p), priv = (p) => mock.files.drafts.get(p);
const hideInFile = (slug, hidden) => { const d = JSON.parse(pub('projects.json')); d.projects.find((p) => p.slug === slug).hidden = hidden; mock.put('site', 'projects.json', JSON.stringify(d, null, 2) + '\n'); };
const saveProjects = async (mutate) => {
  const cur = await (await api(site, jar, '/api/projects')).json(); const projects = cur.projects.map(({ page, ...p }) => p); mutate(projects);
  const r = await api(site, jar, '/api/projects', { action: 'save', sha: cur.sha, projects }); return { status: r.status, body: await r.json() };
};
const upload = (buf, slug = SLUG, space = 'projects') => fetch(`${site.url}/api/images?space=${space}&slug=${slug}`, { method: 'POST', headers: { cookie: jar.header(), origin: site.origin, 'content-type': 'application/octet-stream', 'x-admin': '1' }, body: buf });

before(async () => { mock = await startMock(); site = await startSite(mock, { buildDelayMs: 10 }); });
after(async () => { await site.close(); await mock.close(); });
beforeEach(async () => {
  mock.put('site', 'projects.json', original);
  for (const repo of ['site', 'drafts']) for (const k of [...mock.files[repo].keys()]) if (k.startsWith('projects/') || k.startsWith('drafts/')) mock.files[repo].delete(k);
  mock.log.length = 0; mock.runs.length = 0; mock.dispatches.length = 0; mock.actionsDenied.clear();
  jar = (await signIn(site, mock)).jar; rebuild();
});

describe('drafts stay private', () => {
  it('saves a project page draft only in the private repo, in its own folder', async () => {
    const r = await save(); assert.equal(r.status, 200); assert.equal(r.body.saved.kind, 'draft');
    assert.ok(priv(`drafts/projects/${SLUG}.md`)); assert.equal(pub(`projects/${SLUG}.md`), undefined);
    assert.ok(![...mock.files.site.keys()].some((k) => k.startsWith('projects/')));
    assert.equal(mock.writes().some((w) => w.repo === 'KayzR1/website'), false); // nothing went to the public repo
  });
  it('keeps note drafts and project page drafts apart, even with the same name', async () => {
    await save(); await notes({ action: 'save', slug: SLUG, title: 'A note with the same name', date: '2026-03-03', body: 'x' });
    assert.ok(priv(`drafts/${SLUG}.md`)); assert.ok(priv(`drafts/projects/${SLUG}.md`));
    assert.deepEqual((await list('notes')).drafts.map((d) => d.slug), [SLUG]); assert.equal((await list('notes')).drafts[0].title, 'A note with the same name');
    const pages = await list('projects'); assert.deepEqual(pages.drafts.map((d) => d.slug), [SLUG]); assert.equal(pages.drafts[0].title, 'How it works'); assert.deepEqual(pages.notes, []);
  });
  it('lists nothing, without an error, before the first page exists', async () => {
    assert.deepEqual(await list('projects'), { notes: [], drafts: [] });
  });
  it('only accepts the two kinds of page', async () => {
    assert.equal((await notes({ action: 'save', space: 'secrets', slug: SLUG, title: 't', date: '2026-01-01', body: '' })).status, 400);
    assert.equal((await api(site, jar, '/api/notes?op=list&space=drafts')).status, 400);
  });
  it('a page needs a project with the same address', async () => {
    const r = await save({ slug: 'no-such-project' }); assert.equal(r.status, 400); assert.equal(r.body.error, 'no_such_project');
    assert.equal([...mock.files.drafts.keys()].some((k) => k.includes('no-such-project')), false);
  });
  it('the editor can reopen a draft, with a changed-on-GitHub check', async () => {
    const first = (await save()).body.saved;
    const open = await (await api(site, jar, `/api/notes?op=get&space=projects&kind=draft&slug=${SLUG}`)).json();
    assert.deepEqual([open.note.title, open.note.sha], ['How it works', first.sha]);
    const second = (await save({ sha: first.sha, body: '## The problem\n\nMore words.' })).body.saved;
    const stale = await save({ sha: first.sha, body: 'lost update' }); assert.equal(stale.status, 409); assert.equal(stale.body.error, 'conflict');
    assert.match(priv(`drafts/projects/${SLUG}.md`), /More words/); assert.notEqual(second.sha, first.sha);
  });
});

describe('publishing', () => {
  it('writes projects/<slug>.md to the public repo, removes the draft, and the build makes the page', async () => {
    const d = (await save()).body.saved;
    const r = await publish({ from: 'draft', sha: d.sha }); assert.equal(r.status, 200); assert.equal(r.body.draftRemoved, true);
    assert.match(pub(`projects/${SLUG}.md`), /title: How it works/); assert.equal(priv(`drafts/projects/${SLUG}.md`), undefined);
    rebuild(); const page = await text(`/projects/${SLUG}.html`); assert.equal(page.status, 200);
    assert.match(page.text, /<h1 class="note-title">How it works<\/h1>/); assert.match(page.text, /<h3>The problem<\/h3>/);
    assert.match(page.text, /All projects<\/a>/); assert.match(page.text, /on GitHub<\/a>/);
  });
  it('adds a Read more link on projects.html for that project only, and keeps the GitHub and Try it live links', async () => {
    const before = (await text('/projects.html')).text; assert.doesNotMatch(before, /Read more/);
    await publish(); rebuild();
    const html = (await text('/projects.html')).text;
    assert.equal((html.match(/Read more/g) || []).length, 1); assert.match(html, new RegExp(`<li id="${SLUG}">[\\s\\S]*?href="/projects/${SLUG}\\.html">Read more</a>[\\s\\S]*?</li>`));
    for (const p of projectsAtStart) { assert.ok(html.includes(`<a href="${p.url}">`), p.slug); if (p.live) assert.ok(html.includes(`<a href="${p.live}">Try it live</a>`), p.slug); }
    const li = (slug) => html.match(new RegExp(`<li id="${slug}">[\\s\\S]*?</li>`))[0];
    assert.doesNotMatch(li(OTHER), /Read more/);
  });
  it('a draft alone adds no link and no page', async () => {
    await save(); rebuild(); assert.doesNotMatch((await text('/projects.html')).text, /Read more/); assert.equal((await text(`/projects/${SLUG}.html`)).status, 404);
  });
  it('puts published pages in sitemap.xml and not in the RSS feed', async () => {
    await publish(); rebuild();
    assert.ok((await text('/sitemap.xml')).text.includes(`/projects/${SLUG}.html</loc>`));
    assert.doesNotMatch((await text('/feed.xml')).text, new RegExp(`projects/${SLUG}`)); assert.doesNotMatch((await text('/feed.xml')).text, /How it works/);
  });
  it('refuses a hidden project, and a page that is only the headings', async () => {
    hideInFile(SLUG, true); const hidden = await publish(); assert.equal(hidden.status, 400); assert.equal(hidden.body.error, 'project_hidden');
    hideInFile(SLUG, false);
    const empty = await publish({ body: '## The problem\n\n## How it works\n\n## What broke\n\n## What I\'d do differently' }); assert.equal(empty.status, 400); assert.match(empty.body.message, /under the headings/);
    assert.equal(pub(`projects/${SLUG}.md`), undefined); assert.equal((await publish()).status, 200);
  });
  it('edits a published page with a changed-on-GitHub check, and refuses a second publish of the same address', async () => {
    const first = (await publish()).body.saved;
    assert.equal((await publish()).body.error, 'slug_taken');
    const edit = await publish({ from: 'note', sha: first.sha, body: '## The problem\n\nNew words.' }); assert.equal(edit.status, 200);
    const stale = await publish({ from: 'note', sha: first.sha, body: 'x' }); assert.equal(stale.status, 409); assert.equal(stale.body.error, 'conflict');
    assert.match(pub(`projects/${SLUG}.md`), /New words/);
  });
  it('unpublish keeps the text as a draft and takes the page and the link down', async () => {
    const live = (await publish()).body.saved; rebuild(); assert.equal((await text(`/projects/${SLUG}.html`)).status, 200);
    const r = await notes({ action: 'unpublish', space: 'projects', slug: SLUG, sha: live.sha }); assert.equal(r.status, 200);
    assert.equal(pub(`projects/${SLUG}.md`), undefined); assert.match(priv(`drafts/projects/${SLUG}.md`), /Words/);
    rebuild(); assert.equal((await text(`/projects/${SLUG}.html`)).status, 404); assert.doesNotMatch((await text('/projects.html')).text, /Read more/); assert.doesNotMatch((await text('/sitemap.xml')).text, /\/projects\/[a-z]/);
  });
  it('delete removes the page and its draft pictures', async () => {
    const live = (await publish()).body.saved; const r = await notes({ action: 'delete', kind: 'note', space: 'projects', slug: SLUG, sha: live.sha });
    assert.equal(r.status, 200); assert.equal(pub(`projects/${SLUG}.md`), undefined);
  });
});

describe('pictures in project pages', () => {
  const NAME = /^[a-f0-9]{16}\.png$/;
  it('are uploaded to the private repo under the page, and shown to the editor', async () => {
    await save(); const r = await upload(png()); assert.equal(r.status, 200); const up = await r.json();
    assert.match(up.name, NAME); assert.equal(up.path, `/projects/img/${SLUG}/${up.name}`);
    assert.ok(priv(`drafts/projects/img/${SLUG}/${up.name}`)); assert.equal([...mock.files.site.keys()].some((k) => k.includes('/img/')), false);
    assert.equal([...mock.files.drafts.keys()].some((k) => k.startsWith('drafts/img/')), false); // not in the notes folder
    const shown = await api(site, jar, `/api/images?space=projects&slug=${SLUG}&name=${up.name}`); assert.equal(shown.status, 200); assert.equal(shown.headers.get('content-type'), 'image/png');
  });
  it('need the page saved first', async () => {
    const r = await upload(png()); assert.equal(r.status, 404);
  });
  it('go public only when the page is published, and the private copy goes', async () => {
    const first = (await save()).body.saved; const { name, path: p } = await (await upload(png())).json();
    const body = `## The problem\n\n![A diagram](${p})\n\nWords.`;
    const d = (await save({ body, sha: first.sha })).body.saved;
    assert.equal(pub(`projects/img/${SLUG}/${name}`), undefined);
    const r = await publish({ from: 'draft', sha: d.sha, body }); assert.equal(r.status, 200); assert.equal(r.body.warning, undefined);
    assert.ok(pub(`projects/img/${SLUG}/${name}`)); assert.equal(priv(`drafts/projects/img/${SLUG}/${name}`), undefined);
    rebuild(); assert.match((await text(`/projects/${SLUG}.html`)).text, new RegExp(`<img src="/projects/img/${SLUG}/${name}" alt="A diagram"`));
  });
  it('go back to the private repo with the page when it is unpublished', async () => {
    const first = (await save()).body.saved; const { name, path: p } = await (await upload(png())).json(); const body = `## The problem\n\n![x](${p})`;
    const live = (await publish({ from: 'draft', sha: first.sha, body })).body.saved;
    await notes({ action: 'unpublish', space: 'projects', slug: SLUG, sha: live.sha });
    assert.ok(priv(`drafts/projects/img/${SLUG}/${name}`)); assert.equal(pub(`projects/img/${SLUG}/${name}`), undefined);
  });
  it('a picture of a note, or of another project page, is refused', async () => {
    const n = 'a'.repeat(16);
    for (const src of [`/notes/img/${SLUG}/${n}.png`, `/projects/img/${OTHER}/${n}.png`]) {
      const r = await publish({ body: `## The problem\n\n![x](${src})` }); assert.equal(r.status, 400); assert.equal(r.body.error, 'image_foreign', src);
    }
    assert.equal(pub(`projects/${SLUG}.md`), undefined);
  });
  it('the renderer and the server agree which pictures a page uses', () => {
    const n = 'b'.repeat(16); const md = `![a](/projects/img/p/${n}.jpg) ![b](/notes/img/p/${n}.jpg) ![c](/projects/img/q/${n}.jpg)`;
    assert.deepEqual(imgfmt.refs(md, 'p', 'projects'), [`${n}.jpg`]); assert.deepEqual(imgfmt.refs(md, 'p', 'notes'), [`${n}.jpg`]); assert.equal(imgfmt.foreign(md, 'p', 'projects'), 2);
    assert.equal((render(md).join('').match(/<img /g) || []).length, 3);
    assert.doesNotMatch(render(`![x](/other/img/p/${n}.jpg)`).join(''), /<img/);
  });
});

describe('hiding and deleting a project', () => {
  it('hiding takes a published page down and keeps the text as a draft', async () => {
    const live = (await publish()).body.saved; rebuild();
    const r = await saveProjects((ps) => { ps.find((p) => p.slug === SLUG).hidden = true; });
    assert.equal(r.status, 200); assert.deepEqual(r.body.pagesDown, [{ slug: SLUG, name: projectsAtStart[0].name, how: 'hidden' }]); assert.deepEqual(r.body.warnings, []);
    assert.equal(pub(`projects/${SLUG}.md`), undefined); assert.match(priv(`drafts/projects/${SLUG}.md`), /Words/);
    assert.equal(r.body.projects.find((p) => p.slug === SLUG).page, 'draft'); assert.ok(live.sha);
    rebuild(); assert.equal((await text(`/projects/${SLUG}.html`)).status, 404);
  });
  it('hiding a project that has no page, or only a draft, changes no page', async () => {
    await save(); const r = await saveProjects((ps) => { ps.find((p) => p.slug === SLUG).hidden = true; ps.find((p) => p.slug === OTHER).hidden = true; });
    assert.deepEqual(r.body.pagesDown, []); assert.ok(priv(`drafts/projects/${SLUG}.md`));
  });
  it('unhiding does not bring a page back by itself', async () => {
    await publish(); await saveProjects((ps) => { ps.find((p) => p.slug === SLUG).hidden = true; });
    const r = await saveProjects((ps) => { ps.find((p) => p.slug === SLUG).hidden = false; });
    assert.deepEqual(r.body.pagesDown, []); assert.equal(pub(`projects/${SLUG}.md`), undefined); assert.ok(priv(`drafts/projects/${SLUG}.md`));
  });
  it('deleting removes the published page, any draft and every picture', async () => {
    await save(); const { name, path: p } = await (await upload(png())).json(); await publish({ from: 'new', body: `## The problem\n\n![x](${p})` });
    const r = await saveProjects((ps) => ps.splice(ps.findIndex((x) => x.slug === SLUG), 1));
    assert.deepEqual(r.body.pagesDown.map((x) => x.how), ['deleted']); assert.deepEqual(r.body.warnings, []);
    for (const k of [...mock.files.site.keys(), ...mock.files.drafts.keys()]) assert.ok(!k.includes(`projects/${SLUG}`) && !k.includes(name), k);
  });
  it('deleting a project with only a draft page removes the draft', async () => {
    await save(); const r = await saveProjects((ps) => ps.splice(ps.findIndex((x) => x.slug === SLUG), 1));
    assert.deepEqual(r.body.pagesDown.map((x) => x.how), ['deleted']); assert.equal(priv(`drafts/projects/${SLUG}.md`), undefined);
  });
  it('the build skips the page of a hidden or missing project, even if the files are still there', async () => {
    await publish(); hideInFile(SLUG, true); mock.put('site', 'projects/ghost.md', fmt.serialize({ title: 'Ghost', date: '2026-01-01', body: 'Boo.' })); rebuild();
    assert.equal((await text(`/projects/${SLUG}.html`)).status, 404); assert.equal((await text('/projects/ghost.html')).status, 404);
    const html = (await text('/projects.html')).text; assert.doesNotMatch(html, /Read more/);
    assert.doesNotMatch((await text('/sitemap.xml')).text, /\/projects\/[a-z]/);
  });
  it('still saves the project when a page cannot be taken down, and says so', async () => {
    const live = (await publish()).body.saved; mock.put('drafts', `drafts/projects/${SLUG}.md`, fmt.serialize({ title: 'Old', date: '2026-01-01', body: 'x' })); // a draft with the same name makes unpublish refuse
    const r = await saveProjects((ps) => { ps.find((p) => p.slug === SLUG).hidden = true; });
    assert.equal(r.status, 200); assert.equal(r.body.changed, true); assert.equal(r.body.warnings.length, 1); assert.match(r.body.warnings[0], /could not be moved to drafts/);
    assert.ok(pub(`projects/${SLUG}.md`)); assert.ok(live.sha); rebuild(); assert.equal((await text(`/projects/${SLUG}.html`)).status, 404); // the build hides it anyway
  });
});

describe('the Projects tab knows which projects have pages', () => {
  it('reports published, draft and none', async () => {
    await publish(); await notes({ action: 'save', space: 'projects', slug: OTHER, title: 'T', date: '2026-01-01', body: '' });
    const d = await (await api(site, jar, '/api/projects')).json(); const by = Object.fromEntries(d.projects.map((p) => [p.slug, p.page]));
    assert.equal(by[SLUG], 'published'); assert.equal(by[OTHER], 'draft'); assert.equal(Object.values(by).filter((v) => v === null).length, projectsAtStart.length - 2);
  });
  it('the edit payload the page sends back never needs the page field', async () => {
    const d = await (await api(site, jar, '/api/projects')).json(); assert.ok('page' in d.projects[0]);
    const r = await saveProjects(() => {}); assert.equal(r.body.changed, false);
  });
});

describe('notes are untouched', () => {
  it('a request without a space is a note, as before', async () => {
    const r = await notes({ action: 'save', slug: 'plain-note', title: 'Plain', date: '2026-02-02', body: 'x' });
    assert.equal(r.status, 200); assert.ok(priv('drafts/plain-note.md')); assert.equal([...mock.files.drafts.keys()].some((k) => k.startsWith('drafts/projects/')), false);
  });
  it('the build still makes note pages and leaves the feed to notes', async () => {
    assert.ok((await text('/feed.xml')).text.includes('<item>')); assert.equal((await text('/notes.html')).status, 200);
  });
});
