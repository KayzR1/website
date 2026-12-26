# website

Personal site for kartavyahirani.com. Plain HTML, CSS and JavaScript, no build step. Vercel deploys `main`.

- `index.html`, `projects.html`, `notes.html`: the pages. All text is real HTML so search engines can read it.
- `drones.js`: a sensor network riding the wind (nodes link when in range, now and then one pings its range, your cursor is a node, and a click sends a message hopping across the links). Drones ride a swirling wind; every 24 s a swarm of tiny drones gathers to spell a faint Latin line in the background, "Alea iacta est" (the die is cast).
- `style.css`: the whole look.
- No favicon, touch icon or link-preview tags on purpose: shared links show as plain links.
- `books.html`, `movies.html`, `thoughts.html`: redirects for old links.
- `sitemap.xml`, `robots.txt`: for search engines.

## Private notes editor (`/admin`)

Not linked from the site. Sign in with a GitHub App, write notes in Markdown, publish.

- `api/`: three small Vercel functions (`admin`, `auth/[action]`, `notes`), no dependencies. `api/_lib/note-format.js` holds the title, date and slug rules, shared with `scripts/build.mjs`.
- `admin/`: the editor (`app.js`, `app.css`). Published notes are written to `notes/<slug>.md`; drafts go to the private `KayzR1/website-drafts` repo. The `Build pages` workflow makes the pages.
- `vercel.json`: security headers for `/admin` and `/api`, and the `/admin` rewrite. Nothing else.
- Vercel environment variables (Production only): `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `SESSION_SECRET` (`openssl rand -base64 32`), `ALLOWED_GITHUB_USER_ID`.
- Tests: `node --test tests/admin.test.mjs` (mock GitHub, no network, no secrets).

