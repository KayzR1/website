// When to save while someone types. Two separate rules:
//  - this browser: a moment after the last keystroke (cheap, private, survives a closed tab)
//  - the drafts repo: never more than once a minute, and only when `eligible()` says the note is a draft
// Timers and the clock are passed in so tests can run it without waiting.
export function createAutosaver({ localMs, serverMs, quietMs, saveLocal, eligible, saveServer, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let localTimer = null, serverTimer = null, lastServer = -Infinity, saving = false, stopped = false;

  const scheduleServer = () => {
    if (stopped || serverTimer !== null || saving) return;
    serverTimer = setTimer(run, Math.max(quietMs, lastServer + serverMs - now()));
  };
  async function run() {
    serverTimer = null;
    if (stopped || !eligible()) return; // nothing to save now; the next edit asks again
    lastServer = now(); saving = true;
    try { await saveServer(); } catch { /* the caller shows the problem; the minute still has to pass before the next try */ }
    saving = false;
    if (!stopped && eligible()) scheduleServer(); // typed more while it was saving
  }
  return {
    touch() {
      if (stopped) return;
      if (localTimer !== null) clearTimer(localTimer);
      localTimer = setTimer(() => { localTimer = null; saveLocal(); }, localMs);
      scheduleServer();
    },
    flushLocal() { if (localTimer !== null) { clearTimer(localTimer); localTimer = null; } if (!stopped) saveLocal(); },
    stop() { stopped = true; if (localTimer !== null) clearTimer(localTimer); if (serverTimer !== null) clearTimer(serverTimer); localTimer = serverTimer = null; },
  };
}
