'use strict';
(function () {
if (new URLSearchParams(location.search).get('recovery') === '1') return;

globalThis.ACADEMY_OFFLINE_MODE = true;
const ACADEMY_CACHE_NAME = 'academy-offline-v35';
const ELECTIVES = globalThis.PikachuAcademyElectives;

function setAcademyStatus(message, state) {
  const status = document.getElementById('academy-offline-status');
  if (!status) return;
  status.textContent = message;
  status.dataset.ready = state === 'ready' ? 'true' : 'false';
  status.dataset.error = state === 'error' ? 'true' : 'false';
}

async function verifyCoreDownloads() {
  const cache = await caches.open(ACADEMY_CACHE_NAME);
  const paths = globalThis.PikachuAcademyOffline.assetPaths;
  const matches = await Promise.all(paths.map(path => cache.match(path)));
  const authored = globalThis.PikachuAcademyAuthoredProgress;
  let authoredReady = [];
  if (authored) {
    const studio = await Promise.all(['/static/academy-authored-progress.js',
      '/static/academy-studio.js', '/static/academy-studio.css'].map(path => cache.match(path)));
    if (studio.every(Boolean)) {
      const cached = await Promise.all(authored.paths.map(async path => {
        try { await authored.prepare(path, await cache.match(path)); return path; }
        catch (_) { return null; }
      }));
      authoredReady = authored.catalogue().filter(lesson => cached.includes(lesson.path)).map(lesson => lesson.id);
    }
  }
  return { present: matches.filter(Boolean).length, total: paths.length,
    lessonCount: globalThis.PikachuAcademyOffline.lessonCount + authoredReady.length,
    ready: matches.every(Boolean), authoredReady };
}
async function sendDownloadRequest(message) {
  const registration = await navigator.serviceWorker.ready;
  const worker = registration.active;
  if (!worker) throw new Error('The Academy offline worker is not ready.');
  const response = await new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error('Offline refill timed out.')); }, 15000);
    channel.port1.onmessage = event => { clearTimeout(timer); channel.port1.close(); resolve(event.data); };
    worker.postMessage(message, [channel.port2]);
  });
  if (!response.ok) throw new Error(response.message || 'Offline refill failed.');
  return response;
}
async function refillCoreDownloads() {
  await sendDownloadRequest({type:'ACADEMY_REFILL_CORE'});
  const result=await verifyCoreDownloads();
  scheduleDownloadStatus();
  return result;
}
async function electiveDownloads() {
  const cache = await caches.open(ELECTIVES.cacheName);
  return Object.fromEntries(await Promise.all(ELECTIVES.entries.map(async ({id, path}) =>
    [id, Boolean(await ELECTIVES.read(id, await cache.match(path)))])));
}
async function downloadElective(id,limit) {
  await sendDownloadRequest({type:'ACADEMY_DOWNLOAD_ELECTIVE',id,limit});
  const result=await electiveDownloads();
  scheduleDownloadStatus();
  return result;
}
// Safe removal: only downloaded elective files whose lesson is completed; learner records live in IndexedDB and are never touched.
async function removeCompletedElectives() {
  const state = await globalThis.PikachuAcademyOffline.request('GET', '/electives');
  const cache = await caches.open(ELECTIVES.cacheName);
  const removed = [];
  for (const {id, path} of ELECTIVES.entries) {
    if (state.completed?.[id] && await cache.delete(path)) removed.push(id);
  }
  scheduleDownloadStatus();
  return { removed };
}
async function storageReport() {
  const out = { usage: null, quota: null, persisted: null };
  try {
    const e = await navigator.storage?.estimate?.();
    out.usage = e?.usage ?? null; out.quota = e?.quota ?? null;
    out.persisted = (await navigator.storage?.persisted?.()) ?? null;
  } catch { /* unsupported */ }
  return out;
}
async function requestPersistence() { return (await navigator.storage?.persist?.()) === true; }
globalThis.PikachuAcademyDownloads = Object.freeze({ verify: verifyCoreDownloads, refill: refillCoreDownloads,
  electives:electiveDownloads, downloadElective, removeCompletedElectives, storageReport, requestPersistence, cacheVersion: ACADEMY_CACHE_NAME });

// Installation is an optional capability of the current browser, not a promise of native sync.
let academyInstallPrompt = null;
const academyStandalone = () => Boolean(globalThis.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true);
function notifyInstallChange() { document.dispatchEvent(new Event('academy-install-change')); }
globalThis.addEventListener('beforeinstallprompt', event => {
  if (typeof event.prompt !== 'function') return;
  event.preventDefault();
  academyInstallPrompt=event;
  notifyInstallChange();
});

globalThis.addEventListener('appinstalled', () => {
  academyInstallPrompt=null;
  notifyInstallChange();
});
globalThis.PikachuAcademyInstall = Object.freeze({
  status:()=>({available:Boolean(academyInstallPrompt),standalone:academyStandalone()}),
  request:async()=>{
    if(!academyInstallPrompt) return {outcome:'unavailable'};
    const prompt=academyInstallPrompt;academyInstallPrompt=null;notifyInstallChange();
    try { await prompt.prompt(); const choice=await prompt.userChoice; return {outcome:choice?.outcome||'unknown'}; }
    catch { return {outcome:'unavailable'}; }
  },
});

// A newly activated worker must not force a reload while a learner is answering.
let academyBootReady=false;
let activeAcademyController=navigator.serviceWorker?.controller||null;
let academyUpdateReady=false;
let downloadStatusTimer, downloadStatusRevision=0;
async function refreshDownloadStatus() {
  const revision=++downloadStatusRevision;
  const [core, optional]=await Promise.all([verifyCoreDownloads(), electiveDownloads()]);
  if(revision!==downloadStatusRevision || !academyBootReady || academyUpdateReady) return;
  if(!core.ready) {
    setAcademyStatus('Some offline files are missing. Reconnect to prepare your lessons.', 'error');
    return;
  }
  const count=core.lessonCount+Object.values(optional).filter(Boolean).length;
  setAcademyStatus(`${count} lessons downloaded · progress stays on this device`, 'ready');
}
function scheduleDownloadStatus() {
  if(!academyBootReady || academyUpdateReady) return;
  clearTimeout(downloadStatusTimer);
  downloadStatusTimer=setTimeout(()=>refreshDownloadStatus().catch(()=>{
    if(!academyUpdateReady) setAcademyStatus('Offline downloads could not be verified. Reconnect and try again.', 'error');
  }),100);
}
document.addEventListener('academy-flight-status',scheduleDownloadStatus);
navigator.serviceWorker?.addEventListener('controllerchange',()=>{
  const next=navigator.serviceWorker.controller;
  if(academyBootReady && activeAcademyController && next && next!==activeAcademyController){
    academyUpdateReady=true;
    clearTimeout(downloadStatusTimer);
    setAcademyStatus('Update ready · reload when you finish this lesson', 'ready');
  }
  activeAcademyController=next;
});

document.addEventListener('DOMContentLoaded', async () => {
  try {
    if (!globalThis.PikachuAcademyOffline || !globalThis.PikachuAcademyV2 || !globalThis.PikachuAcademyFlight) {
      throw new Error('The offline learning modules did not load.');
    }
    await globalThis.PikachuAcademyOffline.ready;
    if (!ELECTIVES?.entries?.length) throw new Error('The reviewed lesson catalogue did not load. Reconnect and reload Academy.');
    let cached = false;
    if ('serviceWorker' in navigator) {
      if (globalThis.PikachuAcademyRecovery) await PikachuAcademyRecovery.ready;
      else {
        await navigator.serviceWorker.register('/static/academy-sw.js', { scope: '/static/' });
        await navigator.serviceWorker.ready;
      }
      let result = await verifyCoreDownloads();
      if (!result.ready && navigator.onLine !== false) {
        result = await refillCoreDownloads();
      }
      cached = result.ready;
    }
    if (!cached) throw new Error('Offline files are not fully cached. Reopen this page while online to finish preparing.');
    await globalThis.PikachuAcademyV2.activate(document.getElementById('academy-root'));
    activeAcademyController=navigator.serviceWorker?.controller||null;academyBootReady=true;
    await refreshDownloadStatus();
  } catch (error) {
    setAcademyStatus(error.message || 'Offline setup failed.', 'error');
  }
});
})();
