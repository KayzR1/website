// The markup for projects.html. Shared by the build and by the admin, which uses it to check that a saved change is live.
import { esc } from './markdown.mjs';

// { page: true }: a project page is published at /projects/<slug>.html, so the entry gets a Read more link after the others
export const projectItem = (p, { page } = {}) => `      <li id="${esc(p.slug)}">
        <h2><a href="${esc(p.url)}">${esc(p.name)}</a></h2>
        <p>${esc(p.website)}${p.live ? ` <a href="${esc(p.live)}">Try it live</a>.` : ''}${page ? ` <a href="/projects/${esc(p.slug)}.html">Read more</a>` : ''}</p>
      </li>`;

export function projectsDescription(projects) {
  const names = projects.map((p) => p.name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return list ? `${list}: the autonomous systems Kartavya Hirani has built.` : 'The autonomous systems Kartavya Hirani has built.';
}
