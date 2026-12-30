'use strict';
const { send } = require('./http');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const head = (title) => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#f4f1ea">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="Cortex">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <link rel="manifest" href="/admin/manifest.webmanifest">
  <link rel="apple-touch-icon" href="/admin/apple-touch-icon.png">
  <title>${esc(title)}</title>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@500;600&amp;display=swap">
  <link rel="stylesheet" href="/style.css">
  <link rel="stylesheet" href="/admin/app.css">
</head>`;

function messagePage(res, status, title, text, link) {
  send(res, status, 'text/html; charset=utf-8', `${head(title)}
<body>
  <header><span class="name">Cortex</span></header>
  <main class="page admin"><h1>${esc(title)}</h1><p class="lead">${esc(text)}</p>${link ? `<p><a class="btn primary" href="${esc(link.href)}">${esc(link.label)}</a></p>` : ''}</main>
</body>
</html>
`);
}
const signInPage = (res) => messagePage(res, 200, 'Sign in', 'Private page. Sign in with GitHub to write notes.', { href: '/api/auth/login', label: 'Sign in with GitHub' });

function shell(res) {
  send(res, 200, 'text/html; charset=utf-8', `${head('Cortex')}
<body class="cortex">
  <div class="app" id="shell">
    <nav class="side" id="side" aria-label="Cortex"></nav>
    <div class="stage">
      <div id="backbar" class="backbar" hidden></div>
      <div id="status" class="status" aria-live="polite"></div>
      <main class="page admin" id="app"><p class="meta">Loading…</p></main>
    </div>
  </div>
  <nav class="tabbar" id="tabbar" aria-label="Main"></nav>
  <noscript><p class="page">This page needs JavaScript.</p></noscript>
  <dialog id="dialog"><form method="dialog"><p id="dialog-text"></p><div class="row"><button value="cancel" class="btn">Cancel</button><button value="ok" id="dialog-ok" class="btn primary">OK</button></div></form></dialog>
  <dialog id="alt-dialog"><form method="dialog"><p id="alt-intro"></p><label for="alt-text">Describe the picture for people who cannot see it</label><input type="text" id="alt-text" maxlength="200" autocomplete="off"><p class="meta">Leave this empty only if the picture is just decoration.</p><div class="row"><button value="cancel" class="btn">Skip this picture</button><button value="ok" id="alt-ok" class="btn primary">Add picture</button></div></form></dialog>
  <script type="module" src="/admin/app.js"></script>
</body>
</html>
`);
}
module.exports = { messagePage, signInPage, shell };
