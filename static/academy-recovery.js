'use strict';
(function () {
  const recovery = new URLSearchParams(location.search).get('recovery') === '1';
  const CACHE = 'academy-offline-v27';
  const APP = '/static/academy-pwa.html';
  const FILE = '/static/academy-recovery.js';
  const DB = 'pikachu-academy-offline';
  const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

  async function stageRecovery() {
    if (!('serviceWorker' in navigator) || !globalThis.caches) throw new Error('Offline recovery needs a supported secure browser. Your existing learning has not been changed.');
    let stopped = false;
    let timer;
    const timeout = new Promise((resolve, reject) => { timer = setTimeout(() => {
      stopped = true;
      reject(new Error('Recovery files are not fully downloaded. Reconnect and reopen Academy before upgrading your learning records.'));
    }, 15000); });
    const staged = (async () => {
      await navigator.serviceWorker.register('/static/academy-sw.js', {scope: '/static/'});
      await navigator.serviceWorker.ready;
      while (!stopped) {
        if (await caches.has(CACHE)) {
          const cache = await caches.open(CACHE);
          const html = await cache.match(APP);
          if (html && (await html.text()).includes('/static/academy-recovery.js?v=27') && await cache.match(FILE)) {
            const worker = navigator.serviceWorker.controller;
            if (worker && await new Promise(resolve => {
              const channel = new MessageChannel();
              const end = setTimeout(() => { channel.port1.close(); resolve(false); }, 500);
              channel.port1.onmessage = event => { clearTimeout(end); channel.port1.close(); resolve(event.data?.cache === CACHE); };
              worker.postMessage({type: 'ACADEMY_CACHE_VERSION'}, [channel.port2]);
            })) return;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    })();
    try { await Promise.race([staged, timeout]); }
    finally { stopped = true; clearTimeout(timer); }
  }

  function readLearning() {
    return new Promise((resolve, reject) => {
      let database;
      let finished = false;
      const fail = error => { if (finished) return; finished = true; clearTimeout(timer); database?.close(); reject(error); };
      const timer = setTimeout(() => fail(new Error('Close other Academy tabs, then try recovery again.')), 5000);
      // Omitting the version opens the existing schema. An empty profile must
      // never create a database or run a migration just to inspect it.
      const request = indexedDB.open(DB);
      request.onupgradeneeded = () => { request.transaction.abort(); };
      request.onerror = () => fail(new Error('No existing learning database was found on this browser profile.'));
      request.onsuccess = () => {
        database = request.result;
        if (finished) { database.close(); return; }
        database.onversionchange = () => database.close();
        if (!database.objectStoreNames.contains('records')) { fail(new Error('This is not a recognised Academy learning store.')); return; }
        const records = {};
        const tx = database.transaction('records', 'readonly');
        const cursor = tx.objectStore('records').openCursor();
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (!entry) return;
          const key = entry.key;
          if (['state', 'personal-journal', 'personal-archives'].includes(key) ||
              (typeof key === 'string' && key.startsWith('personal-archive:') && UUID.test(key.slice(17)))) records[key] = entry.value;
          entry.continue();
        };
        tx.oncomplete = () => {
          if (finished) return;
          finished = true; clearTimeout(timer); database.close(); resolve(records);
        };
        tx.onerror = () => fail(new Error('The existing learning records could not be read. Nothing was changed.'));
        tx.onabort = tx.onerror;
      };
    });
  }
  function currentBackup(records) {
    const state = records.state;
    if (!state?.profile) throw new Error('No current learner record exists on this profile.');
    const personal = Boolean(state.profile.learner_id);
    if (personal && !records['personal-journal']) throw new Error('The personal journal is missing. Keep this browser profile and request a recovery review.');
    return {format: personal ? 'pikachu-academy-personal-backup' : 'pikachu-academy-progress',
      version: 1, exported_at: new Date().toISOString(), state,
      ...(personal ? {journal: records['personal-journal'], ...(state.profile.sync_capacity_paused ? {sync_block: true} : {})} : {})};
  }
  function download(backup, label) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pikachu-academy-progress-' + label + '-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function element(tag, text) { const node = document.createElement(tag); node.textContent = text; return node; }
  function render() {
    const root = document.getElementById('academy-root');
    root.replaceChildren();
    root.style.cssText = 'display:block;max-width:760px;margin:auto;padding:24px;overflow:auto;height:auto;';
    const badge = document.getElementById('academy-progress-badge');
    if (badge) badge.hidden = true;
    const status = document.getElementById('academy-offline-status');
    status.textContent = 'Read-only recovery · no sync or learning changes';
    root.append(element('h1', 'Recover your learning safely'),
      element('p', 'This view reads existing learning on this browser or app only. It does not migrate, reset, sync or change your records. Save a private backup before repairing the app.'));
    const inspect = element('button', 'Inspect existing learning');
    inspect.className = 'ach-btn ach-btn-primary';
    const message = element('p', 'Your learning stays on this device until you explicitly save a backup.');
    message.setAttribute('role', 'status');
    const results = document.createElement('section');
    results.setAttribute('aria-label', 'Recovery backups');
    inspect.addEventListener('click', async () => {
      inspect.disabled = true; results.replaceChildren();
      try {
        const records = await readLearning();
        let currentError = '';
        try {
          const backup = currentBackup(records);
          const current = element('button', 'Save current learning backup');
          current.className = 'ach-btn ach-btn-secondary';
          current.addEventListener('click', () => download(backup, 'recovery'));
          results.append(element('h2', (backup.state.profile.display_name || 'Current learner') + ' · ' + backup.state.profile.total_xp + ' XP'), current);
        } catch (error) { currentError = error.message + ' '; }
        for (const item of Array.isArray(records['personal-archives']) ? records['personal-archives'] : []) {
          if (!UUID.test(item?.id)) continue;
          const archived = records['personal-archive:' + item.id];
          if (!archived?.state?.profile) continue;
          const button = element('button', 'Save archived ' + (item.name || 'learner') + ' · ' + item.xp + ' XP');
          button.className = 'ach-btn ach-btn-secondary';
          button.style.marginTop = '12px';
          button.addEventListener('click', () => download(archived, 'archive-' + item.id));
          results.append(button);
        }
        message.textContent = currentError + 'Records inspected without changes. Keep downloaded files private. Restore personal backups in Settings → Personal journey; recovery itself never writes learning data.';
      } catch (error) { message.textContent = error.message; }
      finally { inspect.disabled = false; }
    });
    const back = element('a', 'Return to Academy'); back.href = APP;
    root.append(inspect, message, results, back);
  }
  if (recovery) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render, {once: true});
    else render();
  } else {
    const ready = stageRecovery();
    ready.catch(() => {}); // The learning engine reports this failure before any migration.
    globalThis.PikachuAcademyRecovery = Object.freeze({ready, cacheVersion: CACHE});
  }
})();
