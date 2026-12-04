'use strict';
(function () {
  if (new URLSearchParams(location.search).get('recovery') === '1') return;
  const KEY = 'pikachu-academy-flight-v1';
  const ELECTIVES = globalThis.PikachuAcademyElectives;
  let config = {target: 20, enabled: false, automatic: true, cleanup: true};
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && Number.isInteger(saved.target) && saved.target >= 1 && saved.target <= 200 &&
        ['enabled', 'automatic', 'cleanup'].every(key => typeof saved[key] === 'boolean')) config = {target: saved.target, enabled: saved.enabled, automatic: saved.automatic, cleanup: saved.cleanup};
  } catch {}
  let work = null, timer, retries = 0;
  let activity = {phase: 'idle', completed: 0, total: 0, message: 'Choose your upcoming offline lessons.'};
  function publish(next) {
    activity = {...activity, ...next};
    document.dispatchEvent(new Event('academy-flight-status'));
  }
  function configure(change) {
    if (!change || Object.keys(change).some(key => !['target', 'enabled', 'automatic', 'cleanup'].includes(key))) throw new Error('Invalid Flight Mode setting.');
    const next = {...config, ...change};
    if (!Number.isInteger(next.target) || next.target < 1 || next.target > 200 ||
        !['enabled', 'automatic', 'cleanup'].every(key => typeof next[key] === 'boolean')) throw new Error('Choose a whole lesson count from 1 to 200.');
    localStorage.setItem(KEY, JSON.stringify(next)); config = next;
    if (!config.enabled || !config.automatic) clearTimeout(timer);
    publish({message: config.enabled ? 'Flight Mode enabled on this device.' : 'Flight Mode paused; existing downloads are retained.'});
    return {...config};
  }
  async function catalogue() {
    const data = await PikachuAcademyOffline.request('GET', '/flight/catalogue');
    if (!Array.isArray(data.lessons)) throw new Error('The reviewed offline lesson catalogue is unavailable.');
    const ids = new Set();
    for (const row of data.lessons) {
      if (!row || ids.has(row.id) || !Number.isFinite(row.minutes) || row.minutes < 1 || row.minutes > 240 ||
          typeof row.title !== 'string' || row.title.length > 300 ||
          !(row.kind === 'core' && /^w\d+l\d+$/.test(row.id) || row.kind === 'elective' && ELECTIVES.get(row.id) ||
            row.kind === 'authored' && PikachuAcademyOffline.authoredCatalogue().some(lesson => lesson.id === row.id))) throw new Error('The offline lesson catalogue is invalid.');
      ids.add(row.id);
    }
    return data;
  }
  async function status() {
    const data = await catalogue();
    const [core, optional, storage] = await Promise.all([PikachuAcademyDownloads.verify(), PikachuAcademyDownloads.electives(), PikachuAcademyDownloads.storageReport()]);
    const upcoming = data.lessons.filter(row => !row.completed);
    const recommended = upcoming.findIndex(row => row.id === data.recommended_id);
    if (recommended > 0) upcoming.unshift(...upcoming.splice(recommended, 1));
    const reviews = data.lessons.filter(row => row.completed && row.review_pending);
    const planned = [...upcoming, ...reviews].slice(0, config.target);
    const cached = row => row.kind === 'elective' ? Boolean(optional[row.id]) :
      core.ready && (row.kind !== 'authored' || core.authoredReady.includes(row.id));
    const readyCount = planned.filter(cached).length;
    return {config: {...config}, activity: {...activity}, planned, publishedCount: data.lessons.length,
      upcomingCount: upcoming.length, readyCount, cachedLessonCount: data.lessons.filter(cached).length,
      minutes: planned.reduce((sum, row) => sum + (row.completed ? Math.max(1, Math.ceil(row.minutes / 3)) : row.minutes), 0), storage,
      catalogueGap: Math.max(0, config.target - data.lessons.length),
      ready: readyCount === planned.length && config.target <= data.lessons.length,
      connection: navigator.onLine === false ? 'offline' : 'online',
      sync: globalThis.PikachuAcademyPersonalSync?.status() || {state: 'unavailable', message: 'Private sync is not configured.'}};
  }
  async function cleanCompleted(data, planned) {
    if (!config.cleanup) return [];
    const keep = new Set(planned.map(row => row.id)), removed = [];
    const cache = await caches.open(ELECTIVES.cacheName);
    for (const row of data.lessons) {
      if (row.kind === 'elective' && row.assessed_completed && !row.review_pending && !keep.has(row.id) &&
          await cache.delete(ELECTIVES.get(row.id).path)) removed.push(row.id);
    }
    return removed;
  }
  async function run() {
    if (navigator.onLine === false) { publish({phase: 'offline', message: 'Existing lessons are retained. Reconnect to finish downloading.'}); throw new Error('Reconnect to download more lessons.'); }
    const initial = await status();
    const extras = initial.planned.filter(row => row.kind === 'elective');
    const total = 1 + extras.length;
    publish({phase: 'downloading', completed: 0, total, message: 'Checking the shared core course bundle…'});
    try {
      await PikachuAcademyDownloads.refill();
      publish({completed: 1, message: 'Core lessons, assessments, simulations, explanations and images are cached.'});
      for (const [index, row] of extras.entries()) {
        publish({message: 'Downloading ' + row.title + '…'});
        await PikachuAcademyDownloads.downloadElective(row.id, ELECTIVES.entries.length);
        publish({completed: index + 2});
      }
      const final = await status();
      if (final.readyCount !== final.planned.length) throw new Error('Some selected lessons are still missing. Existing downloads are retained.');
      const removed = await cleanCompleted(await catalogue(), final.planned);
      retries = 0;
      publish({phase: final.catalogueGap ? 'partial' : 'ready', completed: total, total,
        message: `${final.readyCount} upcoming lessons ready. ${final.catalogueGap ? `Only ${final.publishedCount} reviewed lessons are published; the target of ${config.target} cannot yet be filled.` : 'You can return to Airplane Mode.'}` +
          (removed.length ? ' Completed optional downloads were removed; all learning records were retained.' : '')});
      return await status();
    } catch (error) {
      publish({phase: 'interrupted', message: 'Download interrupted. Existing lessons and progress are retained; reconnect or retry.'});
      throw error;
    }
  }
  function prepare() {
    if (work) return work;
    work = run().finally(() => { work = null; });
    return work;
  }
  function schedule(reason) {
    clearTimeout(timer);
    if (!config.enabled || !config.automatic || navigator.onLine === false || document.visibilityState === 'hidden') return;
    timer = setTimeout(async () => {
      if (!config.enabled || !config.automatic || navigator.onLine === false || document.visibilityState === 'hidden') return;
      // The existing private-sync controller handles online/resume separately;
      // content preparation must not wait for authentication or duplicate API calls.
      try { await prepare(); }
      catch { if (navigator.onLine !== false && ++retries < 3) schedule('retry'); }
    }, reason === 'learning' ? 3000 : 1000);
  }
  globalThis.addEventListener('online', () => { retries = 0; schedule('online'); });
  globalThis.addEventListener('offline', () => publish({phase: work ? 'interrupted' : 'offline', message: 'You are offline. Downloaded learning remains available.'}));
  globalThis.addEventListener('academy-personal-change', () => schedule('learning'));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { retries = 0; schedule('resume'); } });
  document.addEventListener('DOMContentLoaded', () => schedule('resume'), {once: true});
  globalThis.PikachuAcademyFlight = Object.freeze({configure, status, prepare, settings: () => ({...config})});
})();
