'use strict';
(function (root) {
  const electives = root.PikachuAcademyElectives || (typeof module === 'object' && module.exports
    ? require('./academy-electives.js') : null);
  const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
  const ROUTES = new Set(['/lesson/answer', '/lesson/complete', '/lesson/read', '/lesson/confidence',
    '/diagnostic', '/review/later', '/practice-labs/check', '/personal/preferences', '/authored/activity']);

  function fail(message, code) { const error = new Error(message); if (code) error.code = code; throw error; }
  function canonical(value, depth = 0) {
    if (depth > 18) fail('Learning record is too deeply nested.');
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(item => canonical(item, depth + 1)).join(',') + ']';
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
      fail('Learning record contains an unsupported value.');
    }
    const keys = Object.keys(value).sort();
    if (keys.some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) fail('Unsafe record key.');
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonical(value[key], depth + 1)).join(',') + '}';
  }
  function clone(value) { return JSON.parse(canonical(value)); }
  function validRoute(path) {
    return ROUTES.has(path) || /^\/lesson\/w\d+l\d+\/mastery-check$/.test(path) || Boolean(electives?.route(path));
  }
  function validateEvent(event) {
    if (!event || !UUID.test(event.id) || !UUID.test(event.device_id) ||
        !Number.isSafeInteger(event.clock) || event.clock < 1 || event.clock > 100000000 ||
        typeof event.at !== 'string' || !Number.isFinite(Date.parse(event.at)) ||
        new Date(event.at).toISOString() !== event.at || !validRoute(event.path) ||
        !event.body || Array.isArray(event.body) || typeof event.body !== 'object' ||
        canonical(event.body).length > 16000 ||
        Object.keys(event).some(key => !['id', 'device_id', 'clock', 'at', 'path', 'body'].includes(key))) {
      fail('Invalid learning operation.');
    }
    return event;
  }
  function validate(journal) {
    if (!journal || journal.format !== 'pikachu-academy-journal' || journal.version !== 1 ||
        !UUID.test(journal.learner_id) || !journal.base || typeof journal.base !== 'object' ||
        !Array.isArray(journal.events)) {
      fail('Invalid or unsupported learning journal.');
    }
    if (journal.events.length > 10000 || new TextEncoder().encode(canonical(journal)).length > 500 * 1024) fail('Learning journal reached its safe sync size.', 'sync_capacity');
    const ids = new Set();
    const clocks = new Set();
    for (const event of journal.events) {
      validateEvent(event);
      const clock = event.device_id + ':' + event.clock;
      if (ids.has(event.id) || clocks.has(clock)) fail('Repeated operation identity in learning journal.');
      ids.add(event.id);
      clocks.add(clock);
    }
    return journal;
  }
  function create(learnerId, base) {
    return validate({format: 'pikachu-academy-journal', version: 1, learner_id: learnerId, base: clone(base), events: []});
  }
  function order(a, b) {
    return a.clock - b.clock || a.device_id.localeCompare(b.device_id, 'en') || a.id.localeCompare(b.id, 'en');
  }
  function append(journal, path, body, deviceId, at = new Date().toISOString()) {
    validate(journal);
    const event = validateEvent({id: crypto.randomUUID(), device_id: deviceId,
      clock: journal.events.reduce((value, item) => Math.max(value, item.clock), 0) + 1,
      at, path, body: clone(body || {})});
    const next = validate({ ...journal, events: [...journal.events, event].sort(order) });
    if (new TextEncoder().encode(canonical(next)).length > 500 * 1024) fail('Learning journal reached its safe sync size.', 'sync_capacity');
    return next;
  }
  function merge(left, right) {
    validate(left);
    validate(right);
    if (left.learner_id !== right.learner_id || canonical(left.base) !== canonical(right.base)) {
      fail('This is a different learner journey. Archive and join it explicitly.');
    }
    const events = new Map();
    for (const event of [...left.events, ...right.events]) {
      if (events.has(event.id) && canonical(events.get(event.id)) !== canonical(event)) {
        fail('Two different operations share an identity. Local records were preserved.');
      }
      events.set(event.id, event);
    }
    return validate({...left, events: [...events.values()].sort(order)});
  }
  function replay(journal, apply) {
    validate(journal);
    let state = clone(journal.base);
    const deferred = [];
    for (const event of [...journal.events].sort(order)) {
      const candidate = clone(state);
      const result = apply(candidate, event);
      if (result?.error) deferred.push({id: event.id, reason: String(result.error).slice(0, 100)});
      else state = candidate;
    }
    return {state, deferred};
  }
  const api = Object.freeze({create, append, merge, replay, validate, canonical, clone, validRoute, order});
  root.PikachuAcademyJournal = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
