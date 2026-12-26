// feed.xml: an RSS 2.0 feed of the published notes, newest first. Pure text in, text out, so the build stays
// reproducible: the dates come from the notes, never from the clock.
import { esc, renderBody, plain, firstText } from './markdown.mjs';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// a note date is YYYY-MM or YYYY-MM-DD; month-only notes count as the 1st, and every date is noon UTC so no time zone moves it
export function rfc822(date) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d || 1, 12));
  const p = (n) => String(n).padStart(2, '0');
  return `${DAYS[t.getUTCDay()]}, ${p(t.getUTCDate())} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()} 12:00:00 GMT`;
}
// the rendered body has every < > & escaped, so it can never contain the ]]> that would end the CDATA early
const cdata = (s) => `<![CDATA[${s}]]>`;
// the page's own links and pictures start with "/", which means nothing inside a feed reader
const absolute = (html, origin) => html.replace(/(\s(?:href|src)=")\/(?!\/)/g, `$1${origin}/`);

export function feedXml({ origin, title, description, notes }) {
  const items = notes.map((n) => {
    const link = `${origin}/notes/${n.slug}.html`;
    return `    <item>
      <title>${esc(plain(n.title))}</title>
      <link>${link}</link>
      <guid isPermaLink="true">${link}</guid>
      <pubDate>${rfc822(n.date)}</pubDate>
      <description>${esc(plain(firstText(n.body)))}</description>
      <content:encoded>${cdata(absolute(renderBody(n.body), origin))}</content:encoded>
    </item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${esc(title)}</title>
    <link>${origin}/notes.html</link>
    <description>${esc(description)}</description>
    <language>en-us</language>
${notes.length ? `    <lastBuildDate>${rfc822(notes[0].date)}</lastBuildDate>\n` : ''}    <atom:link href="${origin}/feed.xml" rel="self" type="application/rss+xml"/>
${items.join('\n')}
  </channel>
</rss>
`;
}
