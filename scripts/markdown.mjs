// A tiny Markdown subset for notes: paragraphs, ## headings, lists, > quotes,
// **bold**, *italic*, `code`, [links](url). Everything else is escaped text.
export const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => esc(s).replace(/"/g, '&quot;');

export function inline(src) {
  const stash = [];
  const keep = (html) => `\u0000${stash.push(html) - 1}\u0000`;
  let s = src.replace(/`([^`]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => keep(`<a href="${escAttr(href)}">${inline(text)}</a>`));
  s = esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[+i]);
}

export function render(md) {
  const blocks = md.replace(/\r\n/g, '\n').trim().split(/\n{2,}/);
  return blocks.map((b) => {
    if (/^#{2,4} /.test(b)) { const n = b.match(/^#+/)[0].length; return `<h${n + 1}>${inline(b.replace(/^#+ /, ''))}</h${n + 1}>`; }
    if (/^([-*] .*(\n|$))+$/.test(b)) return `<ul>${b.split('\n').map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`;
    if (/^> /.test(b)) return `<blockquote>${inline(b.replace(/^> ?/gm, '').replace(/\n/g, ' '))}</blockquote>`;
    return `<p>${inline(b.replace(/\n/g, ' '))}</p>`;
  });
}

// plain text of the first paragraph, for the one-line preview
export function plain(md) {
  return md.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`_]/g, '').replace(/\s+/g, ' ').trim();
}
