'use strict';

importScripts('/static/academy-electives.js?v=35', '/static/academy-authored-progress.js?v=35');
const CACHE_NAME = 'academy-offline-v35';
const APP_PATH = '/static/academy-pwa.html';
const ELECTIVES = self.PikachuAcademyElectives;
const AUTHORED = self.PikachuAcademyAuthoredProgress;
let electiveQueue = Promise.resolve();
const ASSETS = [
  APP_PATH,
  '/static/academy-manifest.webmanifest',
  '/static/academy-icon.svg',
  '/static/academy-icon-180.png',
  '/static/academy-icon-192.png',
  '/static/academy-icon-512.png',
  '/static/academy-pwa.css',
  '/static/academy-pwa.js',
  '/static/academy-flight.js',
  '/static/academy-recovery.js',
  '/static/academy-electives.js',
    '/static/academy-journal.js',
    '/static/academy-sync-transport.js',
    '/static/academy-personal-sync.js',
  '/static/academy-offline.js',
  '/static/academy-authored-progress.js',
  '/static/academy-studio.js',
  '/static/academy-studio.css',
  ...AUTHORED.paths,
  '/static/academy-offline-data.json',
  '/static/academy.js',
  '/static/academy.css',
];

async function studioPack(cache, path, refresh = false) {
  const saved = !refresh && await cache.match(path);
  if (saved) {
    try { await AUTHORED.prepare(path, saved.clone()); return saved; } catch (_) {}
  }
  const response = await fetch(path, {cache: 'reload', redirect: 'error'});
  await AUTHORED.prepare(path, response.clone());
  await cache.put(path, response.clone());
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(AUTHORED.paths.map(path => studioPack(cache, path, true)));
    await cache.addAll(ASSETS.filter(path => !AUTHORED.paths.includes(path)).map(path => new Request(path, {cache: 'reload'})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith('academy-offline-') && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return;

  const elective = ELECTIVES.resolve(url.pathname);
  if (elective) {
    event.respondWith((async () => {
      const cache = await caches.open(ELECTIVES.cacheName);
      const saved = await cache.match(elective.path);
      if (saved && await ELECTIVES.read(elective.id, saved.clone())) return saved;
      // Sync may validate past elective records without silently increasing travel
      // downloads. This exact allowlisted reference is used in memory only.
      if (url.search === '?academy-sync-reference=1') {
        try { return await fetch(request); } catch {}
      }
      return new Response('Download this elective before opening it.', {status:404});
    })());
    return;
  }

  if (!ASSETS.includes(url.pathname)) {
    if (url.pathname.startsWith('/static/')) return;
    if (request.mode !== 'navigate') return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    if (AUTHORED.paths.includes(url.pathname)) {
      try { return await studioPack(cache, url.pathname); }
      catch (_) { return new Response('Reviewed lessons are unavailable.', {status: 503}); }
    }
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok && ASSETS.includes(url.pathname)) {
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      if (request.mode === 'navigate') {
        const app = await cache.match(APP_PATH);
        if (app) return app;
      }
      return new Response('Academy content is not available offline yet.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  })());
});

// An explicit same-origin Academy client can refill missing allowlisted core assets.
self.addEventListener('message', event => {
  if (!['ACADEMY_CACHE_VERSION','ACADEMY_REFILL_CORE','ACADEMY_DOWNLOAD_ELECTIVE'].includes(event.data?.type) || !event.ports?.[0]) return;
  const clientUrl = event.source?.url ? new URL(event.source.url) : null;
  if (!clientUrl || clientUrl.origin !== self.location.origin || clientUrl.pathname !== APP_PATH) return;
  const reply = event.ports[0];
  if (event.data.type === 'ACADEMY_CACHE_VERSION') { reply.postMessage({cache: CACHE_NAME}); return; }
  if (event.data.type === 'ACADEMY_DOWNLOAD_ELECTIVE') {
    const {id,limit} = event.data;
    const elective = ELECTIVES.get(id);
    if (!elective || !Number.isInteger(limit) || limit < 0 || limit > ELECTIVES.entries.length) {
      reply.postMessage({ok:false,message:'Invalid elective download request.'});
      return;
    }
    const operation = electiveQueue.then(async () => {
      try {
        const cache = await caches.open(ELECTIVES.cacheName);
        if (!await ELECTIVES.read(id, await cache.match(elective.path))) {
          const cached = await Promise.all(ELECTIVES.entries.map(async entry =>
            ELECTIVES.read(entry.id, await cache.match(entry.path))));
          if (cached.filter(Boolean).length >= limit) {
            reply.postMessage({ok:false,message:'Increase your optional lesson limit before downloading another pack.'});return;
          }
          const response = await fetch(new Request(elective.path, {cache: 'reload', redirect: 'error'}));
          if (!await ELECTIVES.read(id, response.clone())) {
            reply.postMessage({ok:false,message:'The download did not match the reviewed lesson. Try again when online.'});return;
          }
          await cache.put(elective.path, response);
        }
        reply.postMessage({ok:true});
      } catch(error) { reply.postMessage({ok:false,message:'Could not download the elective. Connect to the internet and try again.'}); }
    });
    electiveQueue = operation.catch(() => {});
    event.waitUntil(operation);
    return;
  }
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all(AUTHORED.paths.map(path => studioPack(cache, path)));
      const missing = [];
      for (const asset of ASSETS) if (!await cache.match(asset)) missing.push(asset);
      if (missing.length) await cache.addAll(missing.map(path => new Request(path, {cache:'reload'})));
      reply.postMessage({ok:true, restored:missing.length});
    } catch (error) {
      reply.postMessage({ok:false, message:'Could not restore all missing course assets. Try again when online.'});
    }
  })());
});
