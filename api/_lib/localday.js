'use strict';
// Calendar days in your timezone (scripts/config.json "timezone"), so a commit at 8 pm your time is that day and not tomorrow.
const fmt = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayIn = (tz, date = new Date()) => fmt(tz).format(date); // YYYY-MM-DD
const ofIso = (iso, tz) => dayIn(tz, new Date(iso));
module.exports = { dayIn, ofIso };
