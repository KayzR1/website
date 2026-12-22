# website

Personal site for kartavyahirani.com. Plain HTML, CSS and JavaScript, no build step. Vercel deploys `main`.

- `index.html`, `projects.html`, `notes.html`: the pages. All text is real HTML so search engines can read it.
- `drones.js`: the canvas on the home page. Drones ride a swirling wind; every 24 s a swarm of tiny drones gathers to spell a faint Latin line in the background, "Alea iacta est" (the die is cast).
- `style.css`: the whole look.
- `assets/share.png`, `favicon.svg`, `apple-touch-icon.png`, `icon-512.png`: the link-preview image and the logo (a drone arrowhead). The `?v=2` on those URLs busts caches; bump it when you change them.
- `books.html`, `movies.html`, `thoughts.html`: redirects for old links.
- `sitemap.xml`, `robots.txt`: for search engines.

`script.js`, `assets/fx/`, `assets/moments/` and `assets/og-type-sm.gif` belong to older versions and are unused.
