'use strict';
// Read at call time. The ADMIN_* overrides exist for local tests and are never set on Vercel.
function cfg() {
  return {
    origin: process.env.ADMIN_SITE_ORIGIN || 'https://kartavyahirani.com',
    ghApi: process.env.ADMIN_GITHUB_API || 'https://api.github.com',
    ghWeb: process.env.ADMIN_GITHUB_WEB || 'https://github.com',
    googleApi: process.env.ADMIN_GOOGLE_API || 'https://sheets.googleapis.com',
    googleToken: process.env.ADMIN_GOOGLE_TOKEN || 'https://oauth2.googleapis.com/token',
    sheetKey: process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '', // the pipeline sheet's robot login (a service account key); optional
    sheetId: process.env.PIPELINE_SHEET_ID || '',
    calendarId: process.env.GOOGLE_CALENDAR_ID || '', // the Google Calendar the Pipeline's dates are kept on; optional
    calendarApi: process.env.ADMIN_CALENDAR_API || 'https://www.googleapis.com/calendar/v3',
    clientId: process.env.GITHUB_APP_CLIENT_ID || '',
    clientSecret: process.env.GITHUB_APP_CLIENT_SECRET || '',
    sessionSecret: process.env.SESSION_SECRET || '',
    allowedId: process.env.ALLOWED_GITHUB_USER_ID || '',
    site: { owner: 'KayzR1', repo: 'website', branch: 'main', dir: 'notes' },
    drafts: { owner: 'KayzR1', repo: 'website-drafts', branch: null, dir: 'drafts' },
    profile: { owner: 'KayzR1', repo: 'KayzR1', branch: null, file: 'README.md' }, // the GitHub profile README: only its Currently line is edited
    // The only workflows the admin page may start: always on main, never with inputs.
    workflowRef: 'main',
    workflows: {
      sync: { owner: 'KayzR1', repo: 'website', file: 'sync-projects.yml' },
      readme: { owner: 'KayzR1', repo: 'KayzR1', file: 'update-readme.yml' },
      memory: { owner: 'KayzR1', repo: 'website-drafts', file: 'memory-capture.yml' },
      find: { owner: 'KayzR1', repo: 'website-drafts', file: 'find.yml' },
    },
    pushKey: process.env.PUSH_PUBLIC_KEY || '', // the public half of the key that signs notifications; the private half is only a secret in the drafts repo
    pushHosts: process.env.ADMIN_PUSH_HOSTS ? process.env.ADMIN_PUSH_HOSTS.split(',') : require('./push-format').DEFAULT_HOSTS,
    sessionMs: 24 * 3600 * 1000,
  };
}
function missing(c) {
  const out = [];
  if (!c.clientId) out.push('GITHUB_APP_CLIENT_ID');
  if (!c.clientSecret) out.push('GITHUB_APP_CLIENT_SECRET');
  if (!c.sessionSecret || Buffer.from(c.sessionSecret, 'base64').length !== 32) out.push('SESSION_SECRET (32 random bytes, base64)');
  if (!/^\d+$/.test(c.allowedId)) out.push('ALLOWED_GITHUB_USER_ID (numeric)');
  return out;
}
module.exports = { cfg, missing };
