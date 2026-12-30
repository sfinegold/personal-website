/* The Home Screen app can stay in memory for days, so it never asks for a new version.
   Each time it opens, compare the live files with the running ones and reload if they differ. */
(() => {
  const FILES = ['index.html', 'account.js', 'calendar.js', 'theme.css', 'updates.js'];
  const LAST_RELOAD = 'workout_update_reload';
  const inlineScripts = root => [...root.querySelectorAll('script:not([src])')].map(script => script.textContent).join('\n');
  let running = null;
  let checking = false;

  async function liveFiles() {
    // no-cache asks the server each time, but downloads only files that changed.
    return Promise.all(FILES.map(async file => {
      const response = await fetch('/workout-timer/' + (file === 'index.html' ? '' : file), { cache: 'no-cache' });
      if (!response.ok) throw new Error('Could not check ' + file);
      return response.text();
    }));
  }

  async function checkForUpdate() {
    if (checking) return;
    checking = true;
    try {
      const live = await liveFiles();
      // The first check has no earlier copy, so it compares the page itself.
      const changed = running
        ? live.some((text, i) => text !== running[i])
        : inlineScripts(new DOMParser().parseFromString(live[0], 'text/html')) !== inlineScripts(document);
      if (!changed) { running = live; return; }
      // Never interrupt a workout or lose an edit. The next opening checks again.
      if (!window.canReloadNow()) return;
      // If a reload did not help, do not reload in a loop.
      if (Date.now() - Number(sessionStorage.getItem(LAST_RELOAD)) < 60000) return;
      sessionStorage.setItem(LAST_RELOAD, Date.now());
      location.reload();
    } catch { /* Offline: keep the running version. */ }
    finally { checking = false; }
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  window.addEventListener('pageshow', event => { if (event.persisted) checkForUpdate(); });
  checkForUpdate();
})();
