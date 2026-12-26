// The LinkedIn post text for a project. Used by the hourly sync (in the issue it opens) and by the admin's "Copy LinkedIn text" button.
export function linkedinText(p, origin = 'https://kartavyahirani.com') {
  const links = [`Code: ${p.url}`, p.live && `Try it: ${p.live}`, `On my site: ${origin}/projects.html#${p.slug}`].filter(Boolean).join('\n');
  return `New project: ${p.name}\n\n${p.website}\n\n${links}`;
}
