# website

Personal site for kartavyahirani.com. Plain HTML, CSS and JavaScript, no build step. Vercel deploys `main`.

- `index.html`, `projects.html`, `notes.html`: the pages. All text is real HTML so search engines can read it.
- `drones.js`: the canvas on the home page. Each drone senses only its neighbours (with noise), flies to its own goal and avoids the others. No central controller.
- `style.css`: the whole look.
- `assets/share.png`: the link-preview image (1200x630).
- `books.html`, `movies.html`, `thoughts.html`: redirects for old links.
- `sitemap.xml`, `robots.txt`: for search engines.

`script.js`, `assets/fx/`, `assets/moments/` and `assets/og-type-sm.gif` belong to older versions and are unused.
