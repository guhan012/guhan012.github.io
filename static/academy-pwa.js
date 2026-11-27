'use strict';

globalThis.ACADEMY_OFFLINE_MODE = true;
const ACADEMY_CACHE_NAME = 'academy-offline-v2';

function setAcademyStatus(message, state) {
  const status = document.getElementById('academy-offline-status');
  if (!status) return;
  status.textContent = message;
  status.dataset.ready = state === 'ready' ? 'true' : 'false';
  status.dataset.error = state === 'error' ? 'true' : 'false';
}

document.addEventListener('DOMContentLoaded', async () => {
  try {
    if (!globalThis.PikachuAcademyOffline || !globalThis.PikachuAcademyV2) {
      throw new Error('The offline learning modules did not load.');
    }
    await globalThis.PikachuAcademyOffline.ready;
    let cached = false;
    if ('serviceWorker' in navigator) {
      await navigator.serviceWorker.register('/static/academy-sw.js', { scope: '/static/' });
      await navigator.serviceWorker.ready;
      const cache = await caches.open(ACADEMY_CACHE_NAME);
      cached = await Promise.all(globalThis.PikachuAcademyOffline.assetPaths.map(path => cache.match(path)))
        .then(entries => entries.every(Boolean));
    }
    if (!cached) throw new Error('Offline files are not fully cached. Reopen this page while online to finish preparing.');
    setAcademyStatus(`${globalThis.PikachuAcademyOffline.lessonCount} lessons downloaded · progress stays on this device`, 'ready');
    globalThis.PikachuAcademyV2.activate(document.getElementById('academy-root'));
  } catch (error) {
    setAcademyStatus(error.message || 'Offline setup failed.', 'error');
  }
});
