'use strict';
(function () {
  if (globalThis.location && new URLSearchParams(location.search).get('recovery') === '1') return;
  const VAULT_KEY = 'pikachu-academy-sync-connection-v1';
  const RECEIPT_KEY = 'pikachu-academy-sync-receipt-v1';
  function savedReceipt() {
    try {
      if (!localStorage.getItem(VAULT_KEY)) return {};
      const receipt = JSON.parse(localStorage.getItem(RECEIPT_KEY));
      if (receipt?.version !== 1 || !/^[a-f0-9-]{36}$/i.test(receipt.learnerId) ||
          !Number.isFinite(Date.parse(receipt.at)) || Date.parse(receipt.at) > Date.now()) return {};
      return {lastSyncedAt: receipt.at, lastSyncedLearnerId: receipt.learnerId};
    } catch { return {}; }
  }
  let session = null;
  let pendingJourney = null;
  let inFlight = null;
  let timer = null;
  let failures = 0;
  let generation = 0;
  const stillActive = active => session === active && active.generation === generation;
  let view = {state: 'locked', message: 'Connect or unlock private sync to check for changes. Learning remains saved on this device.', lastSyncedAt: null, ...savedReceipt()};
  function recordSuccess(learnerId) {
    view.lastSyncedAt = new Date().toISOString();
    view.lastSyncedLearnerId = learnerId;
    // A historical receipt is not an unlocked session or a claim of current convergence.
    try {
      if (localStorage.getItem(VAULT_KEY)) localStorage.setItem(RECEIPT_KEY,
        JSON.stringify({version: 1, at: view.lastSyncedAt, learnerId}));
    } catch { /* Sync succeeded even when local receipt storage is unavailable. */ }
  }
  const request = (method, path, body) => PikachuAcademyOffline.request(method, path, body);

  function update(state, message) {
    view = {...view, state, message};
    document.dispatchEvent(new Event('academy-sync-status'));
  }
  function status() {
    return {...view, remembered: Boolean(localStorage.getItem(VAULT_KEY)), unlocked: Boolean(session), needsJoin: Boolean(pendingJourney)};
  }
  function schedule(delay = 1800) {
    clearTimeout(timer);
    if (!session || pendingJourney || failures >= 3) return;
    timer = setTimeout(() => { sync().catch(() => {}); }, delay);
  }
  async function runSync() {
    if (!session) { update('locked', 'Unlock private sync on this device.'); return; }
    if (navigator.onLine === false) { update('offline', 'Learning is saved here. Sync resumes when connected.'); return; }
    const active = session;
    let expectedJourney;
    const checkJourney = journal => {
      const identity = journal && journal.learner_id + ':' + PikachuAcademyJournal.canonical(journal.base);
      if (expectedJourney === undefined) expectedJourney = identity;
      else if (identity !== expectedJourney) throw new Error('The learner changed during sync. Reconnect to the intended journey.');
    };
    update('syncing', 'Synchronising encrypted learning records…');
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        let local = await request('GET', '/personal/journal');
        if (!stillActive(active)) return;
        checkJourney(local);
        const remote = await active.github.load();
        if (!stillActive(active)) return;
        if (remote.envelope) {
          const decoded = await PikachuAcademySyncTransport.unseal(remote.envelope, active.passphrase);
          if (!stillActive(active)) return;
          PikachuAcademyJournal.validate(decoded);
          if (!local || decoded.learner_id !== local.learner_id) {
            pendingJourney = decoded;
            update('join', 'A different journey is stored in your private account. Archive this device before joining it.');
            return;
          }
          await request('POST', '/personal/merge', {journal: decoded, canApply: () => stillActive(active)});
          if (!stillActive(active)) return;
          local = await request('GET', '/personal/journal');
          if (!stillActive(active)) return;
          checkJourney(local);
          if (PikachuAcademyJournal.canonical(local) === PikachuAcademyJournal.canonical(decoded)) {
            recordSuccess(local.learner_id);
            failures = 0;
            update('ready', 'Your learning is up to date on this device.');
            document.dispatchEvent(new Event('academy-sync-merged'));
            schedule(60000);
            return;
          }
        }
        if (!local) { update('profile', 'Create your personal journey before its first sync.'); return; }
        const uploaded = PikachuAcademyJournal.canonical(local);
        const envelope = await PikachuAcademySyncTransport.seal(local, active.passphrase);
        if (!stillActive(active)) return;
        try {
          await active.github.save(envelope, remote.revision);
          if (!stillActive(active)) return;
        } catch (error) {
          if (error.code === 'conflict' && attempt < 2) continue;
          throw error;
        }
        recordSuccess(local.learner_id);
        failures = 0;
        update('ready', 'Your encrypted learning is saved to your private account.');
        document.dispatchEvent(new Event('academy-sync-merged'));
        const latest = await request('GET', '/personal/journal');
        schedule(PikachuAcademyJournal.canonical(latest) !== uploaded ? 1800 : 60000);
        return;
      }
    } catch (error) {
      if (!stillActive(active)) return;
      failures++;
      if (error.code === 'sync_capacity') {
        update('capacity', 'Cloud sync reached its safe size limit. Learning remains saved here. Export a personal backup before recovery.');
      } else if (error.code === 'rate_limit') {
        update('limited', 'The sync service asked us to wait. Your progress is saved on this device.');
        schedule(Math.max(60000, Math.min(3600000, (error.retryAfter || 300) * 1000)));
      } else if (['authentication', 'decrypt_failed', 'unverified_repository'].includes(error.code)) {
        update('error', 'Check your private repository access and sync passphrase. Local learning is preserved.');
      } else {
        update('offline', error.message === 'This is a different learner journey. Archive and join it explicitly.'
          ? error.message : 'Sync could not finish. Your progress is saved here; reconnect or try again.');
        schedule(Math.min(600000, failures * 60000));
      }
      throw error;
    }
  }
  function sync() {
    if (inFlight) return inFlight;
    inFlight = runSync().finally(() => { inFlight = null; });
    return inFlight;
  }
  async function connect(config, passphrase, remember = true) {
    if (inFlight) throw new Error('Wait for the current sync before changing connections.');
    const ownGeneration = ++generation;
    session?.controller.abort();
    session = null;
    clearTimeout(timer);
    const controller = new AbortController();
    const github = PikachuAcademySyncTransport.createGithub({...config, signal: controller.signal});
    // Check passphrase quality and encrypt locally before retaining a token anywhere.
    const vault = await PikachuAcademySyncTransport.seal(config, passphrase);
    if (ownGeneration !== generation) return;
    session = {github, passphrase, controller, generation: ownGeneration};
    pendingJourney = null;
    failures = 0;
    if (remember) localStorage.setItem(VAULT_KEY, JSON.stringify(vault));
    else localStorage.removeItem(VAULT_KEY);
    await sync();
  }
  async function unlock(passphrase) {
    const text = localStorage.getItem(VAULT_KEY);
    if (!text) throw new Error('Set up private sync on this device first.');
    const beforeUnlock = generation;
    const config = await PikachuAcademySyncTransport.unseal(JSON.parse(text), passphrase);
    if (beforeUnlock !== generation) return;
    await connect(config, passphrase, true);
  }
  async function join(preferences) {
    if (!pendingJourney || !session) throw new Error('Connect to the existing journey first.');
    const active = session;
    const result = await request('POST', '/personal/join', {
      journal: pendingJourney, archive_previous: true, preferences, canApply: () => stillActive(active)
    });
    if (!stillActive(active)) return;
    if (result?.error) throw new Error('The existing journey could not be joined.');
    pendingJourney = null;
    await sync();
    return result;
  }
  function lock(forget = false) {
    clearTimeout(timer);
    generation++;
    session?.controller.abort();
    session = null;
    pendingJourney = null;
    if (forget) {
      localStorage.removeItem(VAULT_KEY);
      localStorage.removeItem(RECEIPT_KEY);
      view.lastSyncedAt = null;
      view.lastSyncedLearnerId = null;
    }
    update('locked', 'Private sync is locked. Offline learning remains available.');
  }
  globalThis.addEventListener('academy-personal-change', () => schedule());
  globalThis.addEventListener('online', () => { failures = 0; schedule(250); });
  globalThis.addEventListener('offline', () => { if (session) update('offline', 'Learning is saved here. Sync resumes when connected.'); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { failures = 0; schedule(250); }
  });
  globalThis.PikachuAcademyPersonalSync = Object.freeze({status, connect, unlock, sync, join, lock});
})();
