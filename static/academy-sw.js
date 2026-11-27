'use strict';

const CACHE_NAME = 'academy-offline-v2';
const APP_PATH = '/static/academy-pwa.html';
const ASSETS = [
  APP_PATH,
  '/static/academy-manifest.webmanifest',
  '/static/academy-icon.svg',
  '/static/academy-icon-180.png',
  '/static/academy-icon-192.png',
  '/static/academy-icon-512.png',
  '/static/academy-pwa.css',
  '/static/academy-pwa.js',
  '/static/academy-offline.js',
  '/static/academy-offline-data.json',
  '/static/academy.js',
  '/static/academy.css',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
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

  if (!ASSETS.includes(url.pathname)) {
    if (url.pathname.startsWith('/static/')) return;
    if (request.mode !== 'navigate') return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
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
