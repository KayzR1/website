// A tiny Markdown subset for notes: paragraphs, ## headings, bullet and numbered lists,
// > quotes, fenced code blocks, **bold**, *italic*, `code`, [links](url) and note images.
// Raw HTML is always escaped. Only http(s), mailto and relative links become links.
// An image is ![alt](/notes/img/<note>/<16 hex>.jpg|png), or /projects/img/<project>/… on a project page: nothing else becomes an <img>.
export const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => esc(s).replace(/"/g, '&quot;');

// the only image addresses that render: the admin puts a note's images at /notes/img/<note>/<name> and a project page's at /projects/img/<project>/<name>
const NOTE = String.raw`[a-z0-9]+(?:-[a-z0-9]+)*`, NAME = String.raw`[a-f0-9]{16}\.(?:jpg|png)`;
const IMG = String.raw`!\[([^\]]*)\]\(\/(notes|projects)\/img\/(${NOTE})\/(${NAME})\)`;
export const IMAGE_SRC = new RegExp(String.raw`^\/(notes|projects)\/img\/(${NOTE})\/(${NAME})$`); // 1 = notes or projects, 2 = page, 3 = file

// null when the link is not safe to render as a link
export function safeHref(url) {
  const u = String(url).trim();
  if (!u || /[\u0000-\u0020\u007f\\]/.test(u)) return null;
  const m = /^([a-z][a-z0-9+.\-]*):/i.exec(u);
  if (m) return ['http', 'https', 'mailto'].includes(m[1].toLowerCase()) ? u : null;
  return u; // relative: /path, #id, notes/x
}

export function inline(src) {
  const stash = [];
  const keep = (html) => `\u0000${stash.push(html) - 1}\u0000`;
  let s = src.replace(/\u0000/g, '').replace(/`([^`]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`));
  s = s.replace(new RegExp(IMG, 'g'), (_, alt, space, note, name) => keep(`<img src="/${space}/img/${note}/${name}" alt="${escAttr(alt.replace(/\u0000\d+\u0000/g, ''))}" loading="lazy">`));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => {
    const ok = safeHref(href);
    return keep(ok ? `<a href="${escAttr(ok)}">${inline(text)}</a>` : inline(text));
  });
  s = esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[+i]);
}

// split into fenced code and plain text segments
function segments(md) {
  const out = []; let buf = []; let code = null;
  const flush = () => { if (buf.length) { out.push({ code: false, text: buf.join('\n') }); buf = []; } };
  for (const line of md.replace(/\r\n/g, '\n').split('\n')) {
    if (code) {
      if (/^ {0,3}```\s*$/.test(line)) { out.push({ code: true, lang: code.lang, text: code.lines.join('\n') }); code = null; } else code.lines.push(line);
      continue;
    }
    const m = /^ {0,3}```\s*([A-Za-z0-9_+#.-]*)[^`]*$/.exec(line);
    if (m) { flush(); code = { lang: m[1], lines: [] }; continue; }
    buf.push(line);
  }
  if (code) out.push({ code: true, lang: code.lang, text: code.lines.join('\n') });
  flush();
  return out;
}

function textBlock(b) {
  if (/^#{2,4} /.test(b)) { const n = b.match(/^#+/)[0].length; return { type: 'h', text: b, html: `<h${n + 1}>${inline(b.replace(/^#+ /, ''))}</h${n + 1}>` }; }
  if (/^([-*] .*(\n|$))+$/.test(b)) return { type: 'ul', text: b, html: `<ul>${b.split('\n').map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>` };
  if (/^(\d{1,9}[.)] .*(\n|$))+$/.test(b)) {
    const start = parseInt(b, 10);
    return { type: 'ol', text: b, html: `<ol${start === 1 ? '' : ` start="${start}"`}>${b.split('\n').map((l) => `<li>${inline(l.replace(/^\d{1,9}[.)] /, ''))}</li>`).join('')}</ol>` };
  }
  if (/^> /.test(b)) return { type: 'quote', text: b, html: `<blockquote>${inline(b.replace(/^> ?/gm, '').replace(/\n/g, ' '))}</blockquote>` };
  return { type: 'p', text: b, html: `<p>${inline(b.replace(/\n/g, ' '))}</p>` };
}

export function blocks(md) {
  const out = [];
  for (const s of segments(md)) {
    if (s.code) { out.push({ type: 'code', text: s.text, html: `<pre><code${s.lang ? ` class="language-${s.lang}"` : ''}>${esc(s.text)}</code></pre>` }); continue; }
    const t = s.text.trim();
    if (t) for (const b of t.split(/\n{2,}/)) out.push(textBlock(b));
  }
  return out;
}
export function render(md) {
  const b = blocks(md).map((x) => x.html);
  return b.length ? b : ['<p></p>'];
}
// exactly what a published note page holds between the title and the "All notes" link
export const renderBody = (md) => render(md).map((b) => '      ' + b).join('\n');

// plain text of the first paragraph, for the one-line preview
export function plain(md) {
  return md.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`_]/g, '').replace(/\s+/g, ' ').trim();
}
export function firstText(md) {
  const b = blocks(md);
  return (b.find((x) => x.type === 'p' && plain(x.text)) || b[0] || { text: '' }).text;
}
