'use strict';

(function () {
  if (globalThis.location && new URLSearchParams(location.search).get('recovery') === '1') return;
  const DB_NAME = 'pikachu-academy-offline';
  const DB_VERSION = 2;
  const STORE = 'records';
  const DATA_URL = '/static/academy-offline-data.json';
  const ELECTIVES = globalThis.PikachuAcademyElectives;
  const AUTHORED = globalThis.PikachuAcademyAuthoredProgress;
  const AUTHORED_ROUTE = '/authored/activity';
  let authoredPack;
  const electiveIds = Array.isArray(ELECTIVES?.entries) ? ELECTIVES.entries.map(entry => entry.id) : [];
  const ASSET_PATHS = [
    '/static/academy-pwa.html',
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
    DATA_URL,
    '/static/academy.js',
    '/static/academy.css',
  ];

  let db;
  let pack;
  let lessonIndex;
  let storageRetired = false;

  function openDatabase() {
    if (!('indexedDB' in globalThis)) {
      return Promise.reject(new Error('This browser does not support local Academy storage.'));
    }
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE);
      };
      let blocked = false;
      request.onsuccess = () => {
        if (blocked) { request.result.close(); return; }
        request.result.onversionchange = () => { storageRetired = true; request.result.close(); };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error || new Error('Could not open local progress storage.'));
      request.onblocked = () => { blocked = true; reject(new Error('Close other Academy tabs or windows, then reopen this page. Your previous learning is preserved.')); };
    });
  }

  function defaultState() {
    return {
      schema_version: 2,
      profile: {
        sync_capacity_paused: false,
        display_name: null,
        learner_id: null,
        learning_timezone: null,
        assessment_first: false,
        primary_track: 'ai',
        preferences: {},
        current_world: 1,
        current_unit: 1,
        current_lesson: 1,
        total_xp: 0,
        streak_days: 0,
        streak_freeze_available: 1,
        last_active_date: null,
        mastery_level: 'ai_explorer',
        diagnostic_complete: 0,
        diagnostic_score: 0,
        onboarding_complete: 0,
        learning_started_on: null,
        read_lessons: {},
        read_electives: {},
        lesson_confidence: {},
        unlocked_achievements: [],
      },
      attempts: {},
      completed_lessons: {},
      mastery_skips: {},
      practice_labs: {},
      elective_progress: {},
      xp_events: {},
      streak_history: {},
      knowledge_graph: createKnowledgeGraph(),
    };
  }

  function createKnowledgeGraph() {
    const concepts = {};
    for (const area of pack.onboarding.areas) {
      concepts[area.id] = {
        title: area.title,
        status: 'unassessed',
        self_confidence: null,
        confidence_gap: null,
        mastery_score: 0,
        misconception: null,
        evidence: [],
        review_due_at: null,
        assessed_at: null,
      };
    }
    return {
      schema_version: 1,
      concepts,
      assessment_history: [],
      first_week_queue: pack.onboarding.areas.map(area => area.id),
    };
  }

  function ensureStateShape(state) {
    state.schema_version = 2;
    state.profile = { ...defaultState().profile, ...(state.profile || {}) };
    if (state.profile.diagnostic_complete && !state.profile.onboarding_complete) {
      state.profile.onboarding_complete = 1;
    }
    state.attempts ||= {};
    state.completed_lessons ||= {};
    state.mastery_skips ||= {};
    state.practice_labs ||= {};
    state.elective_progress ||= {};
    state.xp_events ||= {};
    state.streak_history ||= {};
    const defaults = createKnowledgeGraph();
    const graph = state.knowledge_graph || defaults;
    graph.concepts ||= {};
    for (const [conceptId, fresh] of Object.entries(defaults.concepts)) {
      graph.concepts[conceptId] = { ...fresh, ...(graph.concepts[conceptId] || {}) };
    }
    graph.schema_version = 1;
    graph.assessment_history ||= [];
    graph.first_week_queue ||= defaults.first_week_queue;
    state.knowledge_graph = graph;
    // Preserve an existing learner's earliest dated evidence when introducing the policy.
    state.profile.read_lessons ||= {};
    state.profile.read_electives ||= {};
    state.profile.lesson_confidence ||= {};
    if (!state.profile.learning_started_on) {
      const dates = [
        ...Object.keys(state.streak_history),
        ...Object.values(state.completed_lessons),
        ...Object.values(state.mastery_skips).map(item => item?.checked_at),
        ...Object.values(state.elective_progress).map(item => item?.completed_at),
        ...Object.values(graph.concepts).map(item => item?.assessed_at),
      ].filter(value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value))
        .map(value => value.slice(0,10)).filter(value => value <= localDate()).sort();
      state.profile.learning_started_on = dates[0] || localDate();
    }

    return state;
  }

  const PERSONAL_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
  const PERSONAL_PREFS = new Set(['dailyGoalLessons', 'dailyGoalMinutes', 'appearance', 'motion',
    'travelMode', 'extraLessonLimit', 'zapStyle', 'seenZap']);
  const REVIEW_RATINGS_UNAVAILABLE = Object.freeze({
    error: 'review_ratings_unavailable',
    message: 'Ratings cannot be saved right now. You can finish this review without them.',
  });
  let mutationTail = Promise.resolve();
  let pendingOperation = null;
  let replayClock = null;
  let learningTimezone = null;

  function londonDay(date) {
    const parts = new Intl.DateTimeFormat('en-GB', {timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(date);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return values.year + '-' + values.month + '-' + values.day;
  }
  function clockNow() {
    return new Date(replayClock || pendingOperation?.at || Date.now());
  }
  function inLearningClock(state, at, action) {
    const previousClock = replayClock;
    const previousZone = learningTimezone;
    replayClock = at || null;
    learningTimezone = state.profile?.learning_timezone || null;
    try { return action(); }
    finally { replayClock = previousClock; learningTimezone = previousZone; }
  }
  function personalPreferences(state, body) {
    if (!body || Array.isArray(body) || typeof body !== 'object' ||
        Object.keys(body).some(key => !PERSONAL_PREFS.has(key))) return {error: 'invalid_preferences'};
    const values = {...state.profile.preferences, ...body};
    if ((values.dailyGoalMinutes !== undefined && (!Number.isInteger(values.dailyGoalMinutes) || values.dailyGoalMinutes < 5 || values.dailyGoalMinutes > 120)) ||
        (values.dailyGoalLessons !== undefined && (!Number.isInteger(values.dailyGoalLessons) || values.dailyGoalLessons < 1 || values.dailyGoalLessons > 10)) ||
        (values.appearance !== undefined && !['auto', 'system', 'light', 'dark'].includes(values.appearance)) ||
        (values.motion !== undefined && !['system', 'standard', 'reduced'].includes(values.motion)) ||
        (values.travelMode !== undefined && typeof values.travelMode !== 'boolean') ||
        (values.extraLessonLimit !== undefined && (!Number.isInteger(values.extraLessonLimit) || values.extraLessonLimit < 0 || values.extraLessonLimit > 100)) ||
        (values.zapStyle !== undefined && (typeof values.zapStyle !== 'string' || !/^[a-z-]{1,40}$/.test(values.zapStyle))) ||
        (values.seenZap !== undefined && values.seenZap !== null && (!Array.isArray(values.seenZap) || values.seenZap.length > 10 || values.seenZap.some(item => typeof item !== 'string' || item.length > 80)))) return {error: 'invalid_preferences'};
    state.profile.preferences = values;
    return {saved: true};
  }
  function validateRecordedBody(base, path, body) {
    if (path === AUTHORED_ROUTE) {
      if (!AUTHORED?.acceptsEvent(body)) throw new Error('Reconnect to download the reviewed lesson pack before syncing this journey.');
      return;
    }
    const lesson = body.lesson_id ? findLesson(body.lesson_id) : null;
    if (path === '/review/later' && (typeof body.concept_id !== 'string' || !Object.hasOwn(base.knowledge_graph.concepts, body.concept_id) || ![1, 3, 7].includes(body.days))) throw new Error('Invalid review operation.');
    if (['/lesson/answer', '/lesson/complete', '/lesson/read', '/lesson/confidence'].includes(path) && !lesson) throw new Error('Invalid lesson operation.');
    if (path === '/lesson/answer' && (!lesson.exercises.some(ex => ex.id === body.exercise_id) || typeof body.answer !== 'string' || body.answer.length > 4000)) throw new Error('Invalid exercise operation.');
    if (path === '/lesson/confidence' && !['know', 'learn'].includes(body.choice)) throw new Error('Invalid confidence operation.');
    if (path === '/personal/preferences' && personalPreferences(structuredClone(base), body).error) throw new Error('Invalid preference operation.');
    if (path === '/practice-labs/check' && !['matrix', 'defensive-privacy', 'xr-perspective'].includes(body.lab_id)) throw new Error('Invalid practice operation.');
    if (path === '/diagnostic' && (!Array.isArray(body.question_ids) || !body.question_ids.length || body.question_ids.length > 3 || new Set(body.question_ids).size !== body.question_ids.length || body.question_ids.some(id => !pack.onboarding.checks.some(check => check.id === id)))) throw new Error('Assessment operation is missing its original question set.');
  }

  function validReviewRatings(body, checks) {
    const ratings = body.review_ratings;
    if (body.focus !== 'review' || ratings?.version !== 1 || Object.keys(ratings).length !== 2 ||
        !Array.isArray(ratings.items) || !ratings.items.length || ratings.items.length > checks.length ||
        !Array.isArray(body.answers) || body.answers.length !== checks.length) return false;
    const checksById = new Map(checks.map(check => [check.id, check]));
    const answered = new Map();
    for (const item of body.answers) {
      const {question_id: id, answer} = item || {};
      const check = checksById.get(id);
      if (!check || answered.has(id) || typeof answer !== 'string' ||
          (answer !== '' && !Object.hasOwn(check.options, answer.trim().toUpperCase()))) return false;
      answered.set(id, answer.trim());
    }
    const rated = new Set();
    for (const item of ratings.items) {
      if (!item || Object.keys(item).length !== 2 || !answered.get(item.question_id) ||
          rated.has(item.question_id) || !['again', 'hard', 'good', 'easy'].includes(item.grade)) return false;
      rated.add(item.question_id);
    }
    return true;
  }

  function applyPersonalEvent(state, event, electives) {
    return inLearningClock(state, event.at, () => {
      const body = event.body;
      if (event.path === AUTHORED_ROUTE) {
        return AUTHORED?.acceptsEvent(body) ? {saved: true} : {error: 'authored_pack_required'};
      }
      if (event.path === '/personal/preferences') return personalPreferences(state, body);
      if (event.path === '/lesson/answer') return evaluate(state, String(body.lesson_id || ''), String(body.exercise_id || ''), String(body.answer || ''));
      if (event.path === '/lesson/complete') return completeLesson(state, String(body.lesson_id || ''));
      if (event.path === '/lesson/read') return recordReadLesson(state, String(body.lesson_id || ''));
      if (event.path === '/diagnostic') return runDiagnostic(state, body.answers, body.confidence, body.focus, body.question_ids);
      if (event.path === '/review/later') return scheduleReviewLater(state, body.concept_id, body.days);
      if (event.path === '/practice-labs/check') return practiceLab(state, body.lab_id, body.prediction);
      if (event.path === '/lesson/confidence') {
        if (!findLesson(body.lesson_id) || !['know', 'learn'].includes(body.choice)) return {error: 'invalid_confidence'};
        state.profile.lesson_confidence[body.lesson_id] = {choice: body.choice, at: clockNow().toISOString()};
        return {saved: true};
      }
      const mastery = event.path.match(/^\/lesson\/(w\d+l\d+)\/mastery-check$/);
      if (mastery) return submitMasteryCheck(state, mastery[1], body.answers);
      const elective = ELECTIVES?.route(event.path);
      if (elective) {
        const lesson = electives[elective.id];
        if (!lesson) return {error: 'elective_not_downloaded'};
        if (!elective.read) return submitElective(state, lesson, body.answers);
        if (assessmentPolicy(state).checks_required) return {error: 'first_week_checks_required'};
        if (!state.profile.read_electives[lesson.id]) state.profile.read_electives[lesson.id] = clockNow().toISOString();
        return {recorded: true};
      }
      return {error: 'unsupported_operation'};
    });
  }
  function reconcilePersonalState(state) {
    // Recompute streak chronologically after concurrent offline days, retaining the original freeze rule.
    const streak = {profile: {last_active_date: null, streak_days: 0, streak_freeze_available: 1}, streak_history: {}};
    for (const day of Object.keys(state.streak_history).sort()) touchDay(streak, day);
    for (const key of ['last_active_date', 'streak_days', 'streak_freeze_available']) state.profile[key] = streak.profile[key];
    state.profile.mastery_level = masteryFor(state.profile.total_xp);
    return state;
  }
  function readPersonalRecord(key) {
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(new Error('Could not read the personal learning record.'));
    });
  }
  function authoredProgress({operation, ...scope} = {}) {
    return operation === undefined
      ? request('GET', AUTHORED_ROUTE, scope)
      : request('POST', AUTHORED_ROUTE, {...scope, operation});
  }

  function archivePersonal(store, state, preferences, journal) {
    const id = crypto.randomUUID();
    const created = new Date().toISOString();
    store.put({format: state.profile.learner_id ? 'pikachu-academy-personal-backup' : 'pikachu-academy-progress', version: 1, exported_at: created,
      state: structuredClone(state), preferences: structuredClone(preferences || state.profile.preferences || {}),
      ...(state.profile.learner_id ? {journal: structuredClone(journal), ...(state.profile.sync_capacity_paused ? {sync_block: true} : {})} : {})}, 'personal-archive:' + id);
    return {id, created_at: created, name: state.profile.display_name || 'Previous learner', xp: state.profile.total_xp};
  }
  async function personalJourney(body, remoteJournal = null, electives = {}) {
    const name = String(body?.display_name || '').trim();
    if (!remoteJournal && (!name || name.length > 80 || /[\u0000-\u001f]/.test(name))) return {error: 'invalid_name'};
    if (remoteJournal) validatePersonalJournal(remoteJournal);
    if (body?.archive_previous !== true) return {error: 'archive_confirmation_required'};
    return transaction('readwrite', (state, context) => {
      if (typeof body.canApply === 'function' && !body.canApply()) throw new Error('Sync was locked. Current learning is preserved.');
      const archive = archivePersonal(context.store, state, body.preferences, context.journal);
      const archives = context.archives || [];
      context.store.put([...archives, archive], 'personal-archives');
      const identity = remoteJournal?.learner_id || crypto.randomUUID();
      let journal;
      if (remoteJournal) journal = remoteJournal;
      else {
        const fresh = ensureStateShape(defaultState());
        fresh.profile.display_name = name;
        fresh.profile.learner_id = identity;
        fresh.profile.learning_timezone = 'Europe/London';
        fresh.profile.learning_started_on = londonDay(new Date());
        fresh.profile.assessment_first = true;
        fresh.profile.primary_track = 'ai';
        fresh.profile.preferences = {dailyGoalMinutes: 25, dailyGoalLessons: 3, appearance: 'auto', motion: 'system', travelMode: false, extraLessonLimit: 0, zapStyle: 'classic', seenZap: null};
        journal = PikachuAcademyJournal.create(identity, fresh);
      }
      const replayed = PikachuAcademyJournal.replay(journal, (record, event) => applyPersonalEvent(record, event, electives));
      if (replayed.deferred.length) throw new Error('This journey contains records that need review. Your current progress is preserved.');
      const next = reconcilePersonalState(ensureStateShape(replayed.state));
      for (const key of Object.keys(defaultState())) state[key] = next[key];
      context.store.put(journal, 'personal-journal');
      return {created: true, archive, learner_id: identity, deferred: replayed.deferred};
    });
  }
  function validatePersonalJournal(journal) {
    PikachuAcademyJournal.validate(journal);
    validateProgressBackup({format: 'pikachu-academy-progress', version: 1, exported_at: new Date().toISOString(), state: journal.base});
    const profile = journal.base.profile;
    if (profile.learner_id !== journal.learner_id || typeof profile.display_name !== 'string' ||
        !profile.display_name.trim() || profile.display_name.length > 80 || /[\u0000-\u001f]/.test(profile.display_name) ||
        profile.learning_timezone !== 'Europe/London' || profile.primary_track !== 'ai' ||
        typeof profile.assessment_first !== 'boolean' || personalPreferences(structuredClone(journal.base), profile.preferences).error) {
      throw new Error('Personal journey identity or preferences are invalid.');
    }
    for (const event of journal.events) validateRecordedBody(journal.base, event.path, event.body);
  }
  let personalReferencePacks = {};
  async function personalElectives(journal, includeLocal) {
    const result = {};
    const local = includeLocal ? await readPersonalRecord('personal-journal') : null;
    const needed = new Set([...(local?.events || []), ...journal.events].map(event => ELECTIVES?.route(event.path)?.id).filter(Boolean));
    for (const id of needed) {
      if (!personalReferencePacks[id]) personalReferencePacks[id] = await electivePack(id, true);
      result[id] = personalReferencePacks[id];
      if (!result[id]) {
        throw new Error('The reviewed elective reference is unavailable. Your progress is preserved; reconnect before syncing.');
      }
    }
    return result;
  }
  async function mergePersonal(remote, canApply = () => true, electives = {}) {
    validatePersonalJournal(remote);
    return transaction('readwrite', (state, context) => {
      if (typeof canApply !== 'function' || !canApply()) throw new Error('Sync was locked. Current learning is preserved.');
      if (state.profile.sync_capacity_paused) { const error = new Error('Export your personal backup before resuming cloud sync.'); error.code = 'sync_capacity'; throw error; }
      if (!context.journal) throw new Error('Create or explicitly join a personal journey first.');
      const merged = PikachuAcademyJournal.merge(context.journal, remote);
      const replayed = PikachuAcademyJournal.replay(merged, (record, event) => applyPersonalEvent(record, event, electives));
      if (replayed.deferred.length) throw new Error('Some learning records need review. No local progress was replaced.');
      const next = reconcilePersonalState(ensureStateShape(replayed.state));
      for (const key of Object.keys(defaultState())) state[key] = next[key];
      context.store.put(merged, 'personal-journal');
      return {merged: true, deferred: replayed.deferred, event_count: merged.events.length};
    });
  }
  function request(method, path, body) {
    if (method !== 'POST') return dispatchRequest(method, path, body);
    const normalized = path.replace(/\/+$/, '');
    const journal = normalized === '/personal/restore' && !body?.backup?.sync_block ? body?.backup?.journal :
      ['/personal/merge', '/personal/join'].includes(normalized) ? body?.journal : null;
    if (journal) {
      // Network preparation must never occupy the local learning write queue.
      return ready.then(() => { validatePersonalJournal(journal); return personalElectives(journal, normalized === '/personal/merge'); })
        .then(electives => enqueueMutation(method, path, body, electives));
    }
    return enqueueMutation(method, path, body, {});
  }
  function enqueueMutation(method, path, body, electives) {
    const job = mutationTail.then(async () => {
      pendingOperation = {at: new Date().toISOString(), path: path.replace(/\/+$/, ''), body: body || {}};
      try {
        const result = await dispatchRequest(method, path, body, electives);
        if (!result?.error && globalThis.PikachuAcademyJournal?.validRoute(pendingOperation.path)) {
          globalThis.dispatchEvent?.(new Event('academy-personal-change'));
        }
        return result;
      } finally { pendingOperation = null; }
    });
    mutationTail = job.catch(() => {});
    return job;
  }

  function transaction(mode, action) {
    if (storageRetired) return Promise.reject(new Error('A newer Academy version is ready. Reopen this page before learning.'));
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      let output;
      if (mode === 'readonly') {
        const request = store.get('state');
        request.onsuccess = () => {
          const journalRequest = store.get('personal-journal');
          journalRequest.onsuccess = () => {
            try {
              const state = ensureStateShape(request.result || defaultState());
              output = inLearningClock(state, null, () => action(state, {journal: journalRequest.result || null}));
            } catch (error) { reject(error); }
          };
        };
        request.onerror = () => reject(request.error || new Error('Could not read local progress.'));
      } else {
        const request = store.get('state');
        request.onsuccess = () => {
          const state = ensureStateShape(request.result || defaultState());
          const journalRequest = store.get('personal-journal');
          journalRequest.onsuccess = () => {
            const deviceRequest = store.get('personal-device');
            deviceRequest.onsuccess = () => {
              const archivesRequest = store.get('personal-archives');
              archivesRequest.onsuccess = () => {
                try {
                  const journal = journalRequest.result || null;
                  let recordedBody = pendingOperation?.path === '/diagnostic' ? {...pendingOperation.body, question_ids: selectPracticalChecks(pendingOperation.body.confidence, state, pendingOperation.body.focus).map(check => check.id)} : pendingOperation?.body;
                  const isAuthored = pendingOperation?.path === AUTHORED_ROUTE;
                  if (isAuthored) {
                    const {learner_id, ...sharedBody} = recordedBody;
                    recordedBody = sharedBody;
                  }
                  const device = deviceRequest.result || (journal ? crypto.randomUUID() : null);
                  const context = {store, journal, device, archives: archivesRequest.result || []};
                  output = inLearningClock(state, pendingOperation?.at, () => action(state, context));
                  if ((state.profile.learner_id || isAuthored) && output?.error) return;
                  if (isAuthored && output?.unchanged) return;
                  if (journal && pendingOperation && PikachuAcademyJournal.validRoute(pendingOperation.path)) {
                    if (journal.learner_id !== state.profile.learner_id) throw new Error('Personal identity changed. Local records were preserved.');
                    validateRecordedBody(journal.base, pendingOperation.path, recordedBody);
                    if (!state.profile.sync_capacity_paused) {
                      try {
                        const next = PikachuAcademyJournal.append(journal, pendingOperation.path, recordedBody, device, pendingOperation.at);
                        store.put(next, 'personal-journal');
                        store.put(device, 'personal-device');
                      } catch (error) {
                        if (error.code !== 'sync_capacity') throw error;
                        if (isAuthored) {
                          output = {error: 'authored_capacity', message: 'Export your personal backup before adding new lesson activity.'};
                          return;
                        }
                        if (pendingOperation.path === '/diagnostic' && recordedBody.review_ratings !== undefined) {
                          output = REVIEW_RATINGS_UNAVAILABLE;
                          return;
                        }
                        state.profile.sync_capacity_paused = true;
                      }
                    }
                  }
                  store.put(state, 'state');
                } catch (error) { tx.abort(); reject(error); }
              };
            };
          };
        };
        request.onerror = () => reject(request.error || new Error('Could not update local progress.'));
      }

      tx.oncomplete = () => resolve(output);
      tx.onerror = () => reject(tx.error || new Error('Local progress transaction failed.'));
      tx.onabort = () => reject(tx.error || new Error('Local progress transaction was cancelled.'));
    });
  }

  function localDate() {
    const now = clockNow();
    if (learningTimezone) return londonDay(now);
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function dayBefore(value) {
    const date = new Date(`${value}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() - 1);
    return date.toISOString().slice(0, 10);
  }

  function localDateFrom(date) {
    if (learningTimezone) return londonDay(date);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function masteryFor(xp) {
    const levels = [
      [2000, 'ai_master'],
      [1000, 'ai_pioneer'],
      [600, 'model_architect'],
      [300, 'data_alchemist'],
      [100, 'neural_apprentice'],
      [0, 'ai_explorer'],
    ];
    return levels.find(([threshold]) => xp >= threshold)[1];
  }

  function touchDay(state, date) {
    const profile = state.profile;
    if (profile.last_active_date === date) return;
    if (!profile.last_active_date) {
      profile.streak_days = 1;
    } else if (profile.last_active_date === dayBefore(date)) {
      profile.streak_days += 1;
    } else if (profile.streak_freeze_available) {
      profile.streak_freeze_available = 0;
    } else {
      profile.streak_days = 1;
    }
    profile.last_active_date = date;
    state.streak_history[date] = state.streak_history[date] || { lessons_completed: 0, xp_earned: 0 };
  }

  function awardXp(state, amount, reason) {
    if (amount <= 0 || state.xp_events[reason]) return 0;
    state.xp_events[reason] = true;
    state.profile.total_xp += amount;
    state.profile.mastery_level = masteryFor(state.profile.total_xp);
    const today = localDate();
    touchDay(state, today);
    state.streak_history[today] = state.streak_history[today] || { lessons_completed: 0, xp_earned: 0 };
    state.streak_history[today].xp_earned += amount;
    return amount;
  }

  function unlock(state, achievementId, newAchievements) {
    if (state.profile.unlocked_achievements.some(item => item.achievement_id === achievementId)) return;
    const definition = pack.achievements[achievementId];
    if (!definition) return;
    const achievement = {
      achievement_id: achievementId,
      title: definition.title,
      description: definition.description,
      xp_bonus: definition.xp_bonus,
      unlocked_at: clockNow().toISOString(),
    };
    state.profile.unlocked_achievements.push(achievement);
    awardXp(state, definition.xp_bonus, `achievement:${achievementId}`);
    newAchievements.push(achievement);
  }

  function allLessons() {
    return pack.curriculum.worlds.flatMap(world =>
      world.units.flatMap(unit => unit.lessons.map(lesson => ({
        ...lesson,
        world: world.world,
        unit_num: unit.unit,
        lesson_num: lesson.lesson,
      })))
    );
  }

  // Reviewed dependencies describe instructional order, not a claim of learner mastery.
  const PREREQUISITES = {
    w1l1: [], w1l2: ['w1l1'], w1l3: ['w1l2'], w1l4: ['w1l3'],
    w2l1: ['w1l1'], w2l2: ['w2l1'], w2l3: ['w2l2', 'w1l3'],
    w3l1: ['w2l2'], w4l1: ['w2l1', 'w3l1'], w5l1: ['w1l4'],
  };
  function assessmentPolicy(state) {
    const start = state.profile.learning_started_on || localDate();
    const elapsed = Math.max(0, Math.floor((Date.parse(localDate()) - Date.parse(start)) / 86400000));
    return {started_on:start, day:elapsed+1, checks_required:elapsed < 7};
  }
  function recordReadLesson(state, id) {
    if (!findLesson(id)) return {error:'lesson_not_found'};
    if (assessmentPolicy(state).checks_required) return {error:'first_week_checks_required'};
    if (missingPrerequisites(state,id).length) return {error:'prerequisite_required'};
    if (!lessonResolved(state,id)) state.profile.read_lessons[id] = clockNow().toISOString();
    return {recorded:true, xp_awarded:0};
  }
  function lessonResolved(state, id) {
    return Boolean(state.completed_lessons[id] || state.mastery_skips[id] || state.profile.read_lessons[id]);
  }
  function missingPrerequisites(state, lessonId) {
    const missing = new Set();
    function visit(id) {
      for (const dependency of PREREQUISITES[id] || []) {
        if (!lessonResolved(state, dependency)) {
          visit(dependency);
          missing.add(dependency);
        }
      }
    }
    visit(lessonId);
    return [...missing];
  }
  function learningPath(state) {
    const lessons = allLessons();
    const latest = [...state.knowledge_graph.assessment_history].reverse().find(item =>
      item.recommended_lesson_id && !lessonResolved(state, item.recommended_lesson_id));
    const available = lessons.filter(lesson => !lessonResolved(state, lesson.id));
    const requestedExplanation=Object.entries(state.profile.lesson_confidence)
      .filter(([id,value])=>value.choice==='learn' && !lessonResolved(state,id) && findLesson(id))
      .sort((a,b)=>Date.parse(b[1].at)-Date.parse(a[1].at))[0];
    const choiceIsLatest=requestedExplanation && (!latest || Date.parse(requestedExplanation[1].at)>=Date.parse(latest.completed_at));
    const focus = choiceIsLatest ? findLesson(requestedExplanation[0]) : latest ? findLesson(latest.recommended_lesson_id) : available[0];
    if (!focus) return { next_lesson_id: null, focus_lesson_id: null, reason: 'All bundled lessons have been covered, read or tested out of.' };
    const missing = missingPrerequisites(state, focus.id);
    const next = missing.length ? findLesson(missing[0]) : focus;
    return { next_lesson_id: next?.id || null, next_lesson_title: next?.title || '',
      focus_lesson_id: focus.id, focus_lesson_title: focus.title,
      prerequisites: missing.map(id => ({ id, title: findLesson(id)?.title || id })),
      estimated_minutes: next?.estimated_minutes || null,
      reason: missing.length ? 'Build the missing foundations before the recommended topic.' :
        choiceIsLatest ? 'You requested a clearer explanation of this topic.' : latest ? 'Your recent assessment recommends this topic.' : 'This is the next unfinished bundled lesson.' };
  }

  function getWorldMap(state) {
    const worlds = pack.curriculum.worlds.map(world => {
      const lessons = world.units.flatMap(unit => unit.lessons);
      const completed = lessons.filter(lesson => state.completed_lessons[lesson.id]).length;
      const skipped = lessons.filter(lesson => state.mastery_skips[lesson.id] && !state.completed_lessons[lesson.id]);
      const read = lessons.filter(lesson => state.profile.read_lessons[lesson.id] && !state.completed_lessons[lesson.id] && !state.mastery_skips[lesson.id]);
      const next = lessons.find(lesson => !lessonResolved(state, lesson.id));
      return {
        world: world.world,
        title: world.title,
        emoji: world.emoji,
        color: world.color,
        description: world.description,
        lesson_count: lessons.length,
        completed_lesson_count: completed,
        mastery_skipped_count: skipped.length,
        read_lesson_count: read.length,
        read_lesson_ids: read.map(lesson=>lesson.id),
        learning_history: lessons.filter(lesson=>lessonResolved(state,lesson.id)).map(lesson=>({
          id:lesson.id,title:lesson.title,
          status:state.completed_lessons[lesson.id]?'assessed':state.mastery_skips[lesson.id]?'tested_out':'read',
        })),

        mastery_skipped_lesson_ids: skipped.map(lesson => lesson.id),
        progress_percentage: lessons.length ? Math.round((completed + skipped.length + read.length) / lessons.length * 100) : 0,
        next_lesson_id: next ? next.id : null,
        unlocked: world.world <= state.profile.current_world ||
          Boolean(next && missingPrerequisites(state, next.id).length === 0),
      };
    });
    const today=localDate();
    const todayLessonsCompleted = state.streak_history[today]?.lessons_completed || 0;
    const sameDay = stamp => Number.isFinite(Date.parse(stamp)) && localDateFrom(new Date(stamp)) === today;
    const todayRead=Object.entries(state.profile.read_lessons).filter(([,stamp])=>sameDay(stamp)).map(([id])=>id);
    const todayCovered=new Set([...todayRead,
      ...Object.entries(state.completed_lessons).filter(([,stamp])=>sameDay(stamp)).map(([id])=>id),
      ...Object.entries(state.mastery_skips).filter(([,entry])=>sameDay(entry.checked_at)).map(([id])=>id)]);
    return {
      worlds,
      activity_log: activityLog(state),
      profile: state.profile,
      knowledge_graph: state.knowledge_graph,
      today_lessons_completed: todayLessonsCompleted,
      today_lessons_read: todayRead.length,
      today_lessons_covered: todayCovered.size,
      learning_path: learningPath(state),
      assessment_policy: assessmentPolicy(state),
    };
  }

  // Dated learning events (read, assessed, tested out) for the calendar and pace forecast.
  function activityLog(state) {
    const out = [];
    const add = (id, stamp, kind) => {
      const lesson = findLesson(id);
      if (lesson && Number.isFinite(Date.parse(stamp))) out.push({ date: localDateFrom(new Date(stamp)), id, title: lesson.title, kind });
    };
    Object.entries(state.profile.read_lessons).forEach(([id, stamp]) => add(id, stamp, 'read'));
    Object.entries(state.completed_lessons).forEach(([id, stamp]) => add(id, stamp, 'assessed'));
    Object.entries(state.mastery_skips).forEach(([id, entry]) => add(id, entry.checked_at, 'tested out'));
    return out.sort((x, y) => x.date.localeCompare(y.date));
  }

  function findLesson(lessonId) {
    return lessonIndex.find(lesson => lesson.id === lessonId);
  }

  function getLesson(lessonId, state) {
    const lesson = findLesson(lessonId);
    if (!lesson) return { error: 'lesson_not_found' };
    const data = JSON.parse(JSON.stringify(lesson));
    const attempts = state.attempts[lessonId] || {};
    data.lesson_id = data.id;
    delete data.id;
    data.completed_exercise_ids = Object.entries(attempts)
      .filter(([, attempt]) => attempt.mastered)
      .map(([exerciseId]) => exerciseId)
      .sort();
    data.completed = Boolean(state.completed_lessons[lessonId]);
    data.read = Boolean(state.profile.read_lessons[lessonId]);
    data.confidence = state.profile.lesson_confidence[lessonId]?.choice || null;
    data.assessment_policy = assessmentPolicy(state);
    data.mastery_check_available = Boolean(MASTERY_CHECKS[lessonId]);
    data.mastery_skipped = Boolean(state.mastery_skips[lessonId]);
    return data;
  }

  function checkAnswer(exercise, answer) {
    const expected = String(exercise.correct_answer || '').trim().toUpperCase();
    const given = String(answer).trim().toUpperCase();
    if (['mc', 'arrange', 'drag', 'fill'].includes(exercise.type)) return [given === expected, false];
    if (exercise.type === 'explain') {
      const keywords = (exercise.keywords || []).map(keyword => keyword.toLowerCase());
      const covered = keywords.filter(keyword => String(answer).toLowerCase().includes(keyword)).length;
      if (!keywords.length || covered === keywords.length) return [true, false];
      return [false, covered >= keywords.length * 0.6];
    }
    return [given === expected, false];
  }

  // Use direct lesson evidence, not self-confidence alone, to update the knowledge map.
  function recordLessonEvidence(state, lesson, exercise, correct, priorMastered, misconception) {
    if (priorMastered) return;
    const conceptByLesson = {
      w1l1:'ai_ml', w1l2:'ai_ml', w1l3:'neural_transformers', w1l4:'neural_transformers',
      w2l1:'llm_prompting_context', w2l2:'neural_transformers', w2l3:'neural_transformers',
      w3l1:'apis_databases_rag', w4l1:'agents_automation',
    };
    const id=conceptByLesson[lesson.id], concept=state.knowledge_graph.concepts[id];
    if(!concept) return;
    const timestamp=clockNow(), now=timestamp.toISOString();
    const choice=state.profile.lesson_confidence[lesson.id]?.choice;
    const confidence=choice==='know'?4:choice==='learn'?0:null;
    const complete=lesson.exercises.every(ex=>state.attempts[lesson.id]?.[ex.id]?.mastered);
    const previous=concept.evidence.findLast(e=>e.type==='lesson_exercise' && e.lesson_id===lesson.id && e.exercise_id===exercise.id);
    if(previous?.correct===correct) return;
    concept.evidence.push({type:'lesson_exercise',correct,confidence,answered_at:now,lesson_id:lesson.id,exercise_id:exercise.id});
    concept.evidence=concept.evidence.slice(-20);
    concept.assessed_at=now;
    if(!correct){
      concept.status='needs_refresher';concept.mastery_score=1;
      concept.misconception=misconception||'needs_clarification';
      concept.review_due_at=addDays(timestamp,1);
    }else if(complete){
      concept.status='provisionally_demonstrated';concept.mastery_score=Math.max(concept.mastery_score,3);
      concept.misconception=null;concept.review_due_at=addDays(timestamp,3);
      state.knowledge_graph.first_week_queue=state.knowledge_graph.first_week_queue.filter(area=>area!==id);
    }
  }

  function evaluate(state, lessonId, exerciseId, answer) {
    const lesson = findLesson(lessonId);
    if (!lesson) return { error: 'lesson_not_found' };
    const exercise = (lesson.exercises || []).find(item => item.id === exerciseId);
    if (!exercise) return { error: 'exercise_not_found' };
    const lessonAttempts = state.attempts[lessonId] || (state.attempts[lessonId] = {});
    const record = lessonAttempts[exerciseId] || (lessonAttempts[exerciseId] = { count: 0, mastered: false });
    const attemptNumber = record.count + 1;
    const [correct, partial] = checkAnswer(exercise, answer);
    const xp = correct && !record.mastered
      ? pack.xp.correct_answer
      : partial ? pack.xp.partial_answer : 0;
    const answerKey = String(answer).trim().toUpperCase();
    const misconception = correct ? null :
      (pack.misconception_table[exerciseId]?.[answerKey] || pack.misconception_table[exerciseId]?._default || null);
    const teachingModeAdvice = correct ? null :
      pack.teaching_mode_sequence[Math.min(attemptNumber - 1, pack.teaching_mode_sequence.length - 1)];
    let adaptiveExplanation = null;
    if (misconception && pack.misconception_explanations[misconception]) {
      const explanations = pack.misconception_explanations[misconception];
      adaptiveExplanation = attemptNumber >= 3
        ? explanations.visual || explanations.simple || ''
        : explanations.simple || '';
    }

    const priorMastered=record.mastered;
    record.count = attemptNumber;
    record.last_answer = String(answer).slice(0, 4000);
    record.mastered = record.mastered || correct;
    record.last_correct = correct;
    recordLessonEvidence(state, lesson, exercise, correct, priorMastered, misconception);
    awardXp(state, xp, correct ? `exercise:${lessonId}:${exerciseId}` : `partial:${lessonId}:${exerciseId}:${attemptNumber}`);

    return {
      correct,
      partial,
      attempt_number: attemptNumber,
      xp_awarded: xp,
      correct_answer: exercise.correct_answer || '',
      explanation: exercise.explanation || '',
      misconception,
      teaching_mode_advice: teachingModeAdvice,
      adaptive_explanation: adaptiveExplanation,
      new_achievements: [],
    };
  }

  function roundTiesEven(value) {
    const floor = Math.floor(value);
    const fraction = value - floor;
    if (Math.abs(fraction - 0.5) < 1e-10) return floor % 2 === 0 ? floor : floor + 1;
    return Math.round(value);
  }

  function diagnosticQuestions() {
    return pack.diagnostic_questions.map(question => ({
      id: question.id,
      question: question.question,
      options: question.options,
    }));
  }

  const CONFIDENCE_RATINGS = new Set([-1, 0, 1, 2, 4]);
  const DEFAULT_ASSESSMENT_PRIORITY = ['llm_prompting_context', 'ai_ml', 'agents_automation'];

  function normalizeConfidence(confidence) {
    const normalized = {};
    for (const area of pack.onboarding.areas) {
      const value = confidence?.[area.id];
      if (value === null || value === undefined || value === 'unsure') continue;
      const rating = Number(value);
      if (CONFIDENCE_RATINGS.has(rating)) normalized[area.id] = rating;
    }
    return normalized;
  }

  function selectPracticalChecks(confidence, state = null, focus = null) {
    const ratings = normalizeConfidence(confidence);
    const areaById = new Map(pack.onboarding.areas.map(area => [area.id, area]));
    if (focus === 'review' && state) {
      const now = clockNow().getTime();
      const due = pack.onboarding.areas
        .map(area => ({area, at: Date.parse(state.knowledge_graph.concepts[area.id]?.review_due_at)}))
        .filter(item => item.at <= now)
        .sort((a, b) => a.at - b.at || a.area.priority - b.area.priority);
      const checkByConcept = new Map(pack.onboarding.checks.map(check => [check.concept_id, check]));
      return due.map(({area}) => checkByConcept.get(area.id)).filter(Boolean).slice(0, 3);
    }
    const available = focus === 'unassessed' && state
      ? new Set(pack.onboarding.areas.filter(area =>
          state.knowledge_graph.concepts[area.id]?.status === 'unassessed').map(area => area.id))
      : new Set(areaById.keys());
    const selected = Object.keys(ratings).filter(id => available.has(id)).sort((a, b) =>
      ratings[a] - ratings[b] || areaById.get(a).priority - areaById.get(b).priority
    ).slice(0, 3);
    for (const conceptId of (focus === 'personal-start' ? ['ai_ml', 'cybersecurity', 'xr_3d'] : DEFAULT_ASSESSMENT_PRIORITY)) {
      if (selected.length >= 3) break;
      if (available.has(conceptId) && !selected.includes(conceptId)) selected.push(conceptId);
    }
    for (const conceptId of available) {
      if (selected.length >= 3) break;
      if (!selected.includes(conceptId)) selected.push(conceptId);
    }
    return selected
      .map(conceptId => pack.onboarding.checks.find(check => check.concept_id === conceptId))
      .filter(Boolean);
  }

  function publicDiagnostic(state) {
    return {
      areas: pack.onboarding.areas.map(({ id, title, description }) => ({ id, title, description })),
      confidence_levels: pack.onboarding.confidence_levels,
      confidence: Object.fromEntries(pack.onboarding.areas.map(area => [
        area.id,
        state.knowledge_graph.concepts[area.id]?.self_confidence ?? null,
      ])),
      questions: [],
      total_concepts: pack.onboarding.areas.length,
    };
  }

  // Learner-chosen spaced retrieval: schedule an applied check for a concept. It never changes status, mastery or XP,
  // and never pushes an already-sooner review date later.
  function scheduleReviewLater(state, conceptId, days) {
    const concept = state.knowledge_graph.concepts[conceptId];
    if (typeof conceptId !== 'string' || !Object.hasOwn(state.knowledge_graph.concepts, conceptId) || !concept || ![1, 3, 7].includes(days)) return { error: 'invalid_review_request' };
    const due = addDays(clockNow(), days);
    if (!concept.review_due_at || Date.parse(concept.review_due_at) > Date.parse(due)) concept.review_due_at = due;
    return { saved: true, concept_id: conceptId, review_due_at: concept.review_due_at };
  }

  function addDays(date, count) {
    const result = new Date(date);
    if (learningTimezone) result.setUTCDate(result.getUTCDate() + count);
    else result.setDate(result.getDate() + count);
    return result.toISOString();
  }

  function recommendedLesson(state, details) {
    const byId = new Map(pack.onboarding.areas.map(area => [area.id, area]));
    const needingHelp = details
      .filter(item => !item.correct)
      .sort((a, b) => byId.get(a.concept_id).priority - byId.get(b.concept_id).priority);
    const demonstrated = details
      .filter(item => item.correct && item.confidence >= 3)
      .sort((a, b) => byId.get(b.concept_id).priority - byId.get(a.concept_id).priority);
    const candidates = [
      ...needingHelp.filter(item => byId.get(item.concept_id).lesson_ids.length)
        .flatMap(item => byId.get(item.concept_id).lesson_ids),
      ...demonstrated.filter(item => byId.get(item.concept_id).lesson_ids.length)
        .flatMap(item => byId.get(item.concept_id).lesson_ids.slice().reverse()),
    ];
    return candidates.find(lessonId => !state.completed_lessons[lessonId] && !state.mastery_skips[lessonId]) || null;
  }

  function runDiagnostic(state, answers, confidence, focus, questionIds = null) {
    const selectedChecks = questionIds ? questionIds.map(id => pack.onboarding.checks.find(check => check.id === id)).filter(Boolean) : selectPracticalChecks(confidence, state, focus);
    if (!selectedChecks.length) return { error: 'no_eligible_concepts',
      message: focus === 'review' ? 'No concept is due for review yet.' : 'All concepts have an assessment record.' };
    const answeredIds = new Set((Array.isArray(answers) ? answers : []).map(item => item?.question_id));
    if (selectedChecks.some(check => !answeredIds.has(check.id))) {
      return { error: 'incomplete_assessment', message: 'Complete each of the practical checks before saving.' };
    }
    const checkedIds = new Set(selectedChecks.map(check => check.id));
    const answerMap = new Map((Array.isArray(answers) ? answers : [])
      .filter(item => checkedIds.has(item?.question_id))
      .map(item => [item.question_id, String(item.answer || '').trim().toUpperCase()]));
    const ratings = normalizeConfidence(confidence);
    const now = clockNow();
    const nowIso = now.toISOString();
    for (const [conceptId, rating] of Object.entries(ratings)) {
      state.knowledge_graph.concepts[conceptId].self_confidence = rating;
    }
    const details = selectedChecks.map(check => {
      const answer = answerMap.get(check.id) || '';
      const correct = answer === check.correct.toUpperCase();
      const area = pack.onboarding.areas.find(item => item.id === check.concept_id);
      const selfConfidence = ratings[check.concept_id] ?? null;
      const confidenceGap = selfConfidence === null
        ? 'not_reported'
        : !correct && selfConfidence >= 3
          ? 'overestimated'
          : correct && selfConfidence >= 0 && selfConfidence <= 1
            ? 'underestimated' : 'aligned';
      const misconception = correct ? null : (check.misconceptions?.[answer] || 'needs_clarification');
      const concept = state.knowledge_graph.concepts[check.concept_id];
      const evidence = {
        type: 'applied_scenario',
        correct,
        confidence: selfConfidence,
        answered_at: nowIso,
      };
      concept.title = area.title;
      concept.self_confidence = selfConfidence;
      concept.confidence_gap = confidenceGap;
      concept.status = correct ? 'provisionally_demonstrated' : 'needs_refresher';
      concept.mastery_score = correct ? 3 : 1;
      concept.misconception = misconception;
      concept.assessed_at = nowIso;
      const intervals = [3, 7, 14, 30];
      let interval = correct ? 3 : 1;
      if (correct && focus === 'review') {
        let consecutive = 1;
        for (let i = concept.evidence.length - 1; i >= 0 && concept.evidence[i].correct; i--) consecutive++;
        interval = intervals[Math.min(consecutive - 1, intervals.length - 1)];
      }
      concept.review_due_at = addDays(now, interval);
      concept.evidence.push(evidence);
      concept.evidence = concept.evidence.slice(-20);
      return {
        question_id: check.id,
        concept_id: check.concept_id,
        title: area.title,
        correct,
        confidence: selfConfidence,
        confidence_gap: confidenceGap,
        misconception,
        explanation: check.explanation,
        recommended_lesson_ids: area.lesson_ids,
      };
    });
    const correct = details.filter(item => item.correct).length;
    const score = details.length ? Math.round(correct / details.length * 100) : 0;
    const recommendedLessonId = recommendedLesson(state, details);
    state.profile.diagnostic_complete = 1;
    state.profile.onboarding_complete = 1;
    state.profile.diagnostic_score = score;
    state.knowledge_graph.assessment_history.push({
      completed_at: nowIso,
      correct,
      total: details.length,
      assessed_concepts: details.map(item => item.concept_id),
      recommended_lesson_id: recommendedLessonId,
    });
    state.knowledge_graph.assessment_history =
      state.knowledge_graph.assessment_history.slice(-30);
    state.knowledge_graph.first_week_queue = pack.onboarding.areas
      .filter(area => state.knowledge_graph.concepts[area.id].status === 'unassessed')
      .sort((a, b) => a.priority - b.priority)
      .map(area => area.id);
    const unassessedCount = state.knowledge_graph.first_week_queue.length;
    const recommendedLessonData = recommendedLessonId ? findLesson(recommendedLessonId) : null;

    return {
      score_pct: score,
      correct,
      total: details.length,
      start_world: 1,
      start_unit: 1,
      start_lesson: 1,
      mastery: 'calibrating',
      xp_awarded: 0,
      new_achievements: [],
      details,
      recommended_lesson_id: recommendedLessonId,
      recommended_lesson_title: recommendedLessonData?.title || null,
      unassessed_count: unassessedCount,
      assessed_concepts: details.map(item => item.concept_id),
      knowledge_graph: state.knowledge_graph,
      learning_path: learningPath(state),
      assessment_policy: assessmentPolicy(state),
    };
  }

  // Independent applied questions, deliberately separate from lesson practice and onboarding.
  const MASTERY_CHECKS = {
    w1l1: [
      { id: 'm-ai-1', question: 'Pikachu uses fixed hand-written rules to solve a maze. What does this demonstrate?',
        options: { A: 'It must be deep learning.', B: 'A system can use AI-inspired search without learning from examples.', C: 'Every fixed rule learns from data.' }, answer: 'B' },
      { id: 'm-ai-2', question: 'A multilayer neural network learns to classify recordings using labeled examples. Which relationship is accurate?',
        options: { A: 'Deep learning is one approach within machine learning, which is part of AI.', B: 'Machine learning is a subset of deep learning.', C: 'These concepts are unrelated.' }, answer: 'A' },
      { id: 'm-ai-3', question: 'A developer replaces fixed classification rules with a model improved by training on new labeled examples. What is the new capability?',
        options: { A: 'A guarantee of human-level understanding.', B: 'A guarantee the model never makes mistakes.', C: 'Learning patterns from data rather than only following specified rules.' }, answer: 'C' },
    ],
  };

  function masteryQuestionSet(state, lessonId) {
    const questions = MASTERY_CHECKS[lessonId];
    if (!questions) return { error: 'mastery_unavailable', message: 'No independent mastery check is available.' };
    return {
      already_passed: Boolean(state.mastery_skips[lessonId]),
      questions: questions.map(({ id, question, options }) => ({ id, question, options }))
    };
  }

  function submitMasteryCheck(state, lessonId, answers) {
    const questions = MASTERY_CHECKS[lessonId];
    if (!questions) return { error: 'mastery_unavailable' };
    if (state.completed_lessons[lessonId] || state.mastery_skips[lessonId]) {
      return { passed: true, already_recorded: true, xp_awarded: 0 };
    }
    const valid = Array.isArray(answers) && answers.length === questions.length &&
      questions.every(q => answers.filter(a => a?.question_id === q.id && Object.hasOwn(q.options, a.answer)).length === 1);
    if (!valid) return { error: 'incomplete_mastery', message: 'Answer every practical check.' };
    const correct = questions.filter(q => answers.find(a => a.question_id === q.id).answer === q.answer).length;
    if (correct !== questions.length) return { passed: false, correct, total: questions.length, xp_awarded: 0 };
    const now = clockNow();
    state.mastery_skips[lessonId] = { checked_at: now.toISOString(), correct, total: questions.length };
    const next = findLesson('w1l2');
    if (next && state.profile.current_world === 1 && state.profile.current_unit === 1 && state.profile.current_lesson === 1) {
      state.profile.current_lesson = next.lesson_num;
    }
    const concept = state.knowledge_graph.concepts.ai_ml;
    concept.status = 'provisionally_demonstrated';
    concept.mastery_score = Math.max(concept.mastery_score, 3);
    concept.misconception = null;
    concept.assessed_at = now.toISOString();
    concept.review_due_at = addDays(now, 3);
    concept.evidence.push({ type: 'independent_lesson_check', correct: true, answered_at: now.toISOString(), lesson_id: lessonId });
    concept.evidence = concept.evidence.slice(-20);
    state.knowledge_graph.first_week_queue = state.knowledge_graph.first_week_queue.filter(id => id !== 'ai_ml');
    return { passed: true, correct, total: questions.length, xp_awarded: 0 };
  }

  function completeLesson(state, lessonId) {
    const lesson = findLesson(lessonId);
    if (!lesson) return { error: 'lesson_not_found' };
    if (state.completed_lessons[lessonId]) {
      return { already_completed: true, xp_awarded: 0, new_achievements: [], profile: state.profile };
    }
    const attempts = state.attempts[lessonId] || {};
    const remaining = (lesson.exercises || [])
      .filter(exercise => !attempts[exercise.id]?.mastered)
      .map(exercise => exercise.id)
      .sort();
    if (remaining.length) return { error: 'lesson_incomplete', remaining_exercise_ids: remaining };

    state.completed_lessons[lessonId] = clockNow().toISOString();
    const xp = awardXp(state, pack.xp.lesson_complete, `lesson:${lessonId}`);
    const today = localDate();
    state.streak_history[today].lessons_completed += 1;
    const newAchievements = [];
    if (Object.keys(state.completed_lessons).length === 1) unlock(state, 'first_lesson', newAchievements);

    for (const [threshold, achievementId] of [[3, 'streak_3'], [7, 'streak_7'], [30, 'streak_30']]) {
      if (state.profile.streak_days >= threshold) unlock(state, achievementId, newAchievements);
    }

    const world = pack.curriculum.worlds.find(item => item.world === lesson.world);
    const worldLessons = world?.units.flatMap(unit => unit.lessons) || [];
    if (worldLessons.length && worldLessons[worldLessons.length - 1].id === lessonId) {
      unlock(state, `world_${lesson.world}_complete`, newAchievements);
    }

    const lessons = allLessons();
    const currentIndex = lessons.findIndex(item => item.id === lessonId);
    const next = lessons[currentIndex + 1];
    const currentIndexBeforeAdvance = lessons.findIndex(item =>
      item.world === state.profile.current_world && item.unit_num === state.profile.current_unit &&
      item.lesson_num === state.profile.current_lesson);
    if (next && currentIndex + 1 >= currentIndexBeforeAdvance) {
      state.profile.current_world = next.world;
      state.profile.current_unit = next.unit_num;
      state.profile.current_lesson = next.lesson_num;
    }
    return { xp_awarded: xp, new_achievements: newAchievements, profile: state.profile };
  }

  async function electivePack(id, allowNetwork = false) {
    const entry = ELECTIVES?.get(id);
    if (!entry || !globalThis.caches) return null;
    const cache = await caches.open(ELECTIVES.cacheName);
    const saved = await ELECTIVES.read(id, await cache.match(entry.path));
    if (saved || !allowNetwork) return saved;
    const controller = new AbortController();
    let timeout;
    try {
      return await Promise.race([
        fetch(entry.path + '?academy-sync-reference=1', {cache: 'no-store', signal: controller.signal})
          .then(response => ELECTIVES.read(id, response)),
        new Promise(resolve => { timeout = setTimeout(() => { controller.abort(); resolve(null); }, 3000); })
      ]);
    } catch { return null; }
    finally { clearTimeout(timeout); }
  }
  function publicElective(state, lesson) {
    const {questions, ...content} = lesson;
    return {...content,questions: questions.map(({id,question,options})=>({id,question,options})),
      labPassed:Boolean(state.practice_labs[lesson.lab]), completed:Boolean(state.elective_progress[lesson.id]),
      read:Boolean(state.profile.read_electives[lesson.id]),assessment_policy:assessmentPolicy(state)};
  }
  function submitElective(state,lesson,answers) {
    if (!state.practice_labs[lesson.lab]) return {error:'practice_required',message:'Complete the associated practice lab first.'};
    if (!Array.isArray(answers) || answers.length !== lesson.questions.length ||
        lesson.questions.some(q=>answers.filter(a=>a?.question_id===q.id && Object.hasOwn(q.options,a.answer)).length!==1))
      return {error:'incomplete_elective',message:'Answer every question.'};
    const details=lesson.questions.map(q=>({id:q.id,correct:answers.find(a=>a.question_id===q.id).answer===q.answer,explanation:q.explanation}));
    const passed=details.every(q=>q.correct);
    if(passed && !state.elective_progress[lesson.id]) state.elective_progress[lesson.id]={completed_at:clockNow().toISOString(),version:lesson.version};
    return {passed,details,completed:Boolean(state.elective_progress[lesson.id]),xp_awarded:0};
  }

  function practiceLab(state, labId, body) {
    let correct = false;
    let feedback = '';
    if (labId === 'matrix') {
      const { sx, sy, angle, x, y } = body || {};
      if (![1, 2, 3].includes(sx) || ![1, 2, 3].includes(sy) ||
          ![0, 90].includes(angle) || !Number.isInteger(x) || !Number.isInteger(y)) {
        return { error: 'invalid_prediction' };
      }
      const expected = angle === 90 ? [-sy, 2 * sx] : [2 * sx, sy];
      correct = x === expected[0] && y === expected[1];
      feedback = `Scaling (2, 1) gives (${2 * sx}, ${sy}). ${angle === 90
        ? 'A 90° counterclockwise rotation maps (x, y) to (−y, x).' : 'Zero rotation leaves the scaled vector unchanged.'} Result: (${expected.join(', ')}).`;
    } else if (labId === 'defensive-privacy') {
      if (!Array.isArray(body?.permissions) || body.permissions.some(p => !['course', 'contacts', 'all-files', 'credentials'].includes(p))) {
        return { error: 'invalid_prediction' };
      }
      correct = body.permissions.length === 1 && body.permissions[0] === 'course';
      feedback = 'An offline lesson viewer needs only its own course storage. Contacts, unrelated files and credentials are outside the task. This is a simulated choice; no device permission was requested.';
    } else if (labId === 'xr-perspective') {
      const { distance, answer } = body || {};
      if (![2, 4, 8].includes(distance) || !['same', 'half', 'quarter'].includes(answer)) {
        return { error: 'invalid_prediction' };
      }
      const expected = { 2: 'same', 4: 'half', 8: 'quarter' }[distance];
      correct = answer === expected;
      feedback = `In a simple pinhole camera, apparent width is inversely proportional to distance. Compared with 2 metres, ${distance} metres gives ${expected === 'same' ? 'the same' : 'one ' + expected} apparent width.`;
    } else return { error: 'unknown_lab' };
    if (correct && !state.practice_labs[labId]) state.practice_labs[labId] = { passed_at: clockNow().toISOString() };
    return { correct, feedback, completed: Boolean(state.practice_labs[labId]), xp_awarded: 0 };
  }

  function hash32(text) {
    let hash = 2166136261;
    for (const char of String(text)) {
      hash ^= char.codePointAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function playground(simId, params = {}) {
    if (simId === 'tokenizer') {
      const text = String(params.text || 'Hello, world!').slice(0, 500);
      const raw = text.match(/\w+|[^\w\s]|\s+/g) || [];
      const tokens = raw.filter(token => token.trim()).flatMap(token => {
        if (/^[A-Za-z]+$/.test(token) && token.length > 8) {
          const middle = Math.floor(token.length / 2);
          return [token.slice(0, middle), token.slice(middle)];
        }
        return [token];
      }).map(token => ({ token, id: hash32(token) % 50000 }));
      return {
        text,
        tokens,
        count: tokens.length,
        cost_estimate_usd: Number((tokens.length / 1000 * 0.002).toFixed(6)),
        note: 'Approximate offline tokenizer — real model tokenisation can differ.',
      };
    }
    if (simId === 'semantic') {
      const words = (Array.isArray(params.words) ? params.words : ['king', 'queen', 'man', 'woman', 'cat', 'dog']).slice(0, 6);
      const vector = word => {
        const hash = hash32(String(word).toLowerCase());
        return [Math.sin(hash / 1e6 * 3.14) * 2, Math.cos(hash / 1e5 * 2.71) * 2];
      };
      const points = words.map(word => {
        const [x, y] = vector(word);
        return { word, x, y };
      });
      const pairs = [];
      words.forEach((a, index) => words.slice(index + 1).forEach(b => {
        const va = vector(a), vb = vector(b);
        const dot = va[0] * vb[0] + va[1] * vb[1];
        const magnitude = Math.hypot(...va) * Math.hypot(...vb);
        pairs.push({ a, b, similarity: Number((magnitude ? dot / magnitude : 0).toFixed(3)) });
      }));
      pairs.sort((a, b) => b.similarity - a.similarity);
      return { points, pairs, note: 'Illustrative pseudo-vectors only — not a real embedding model.' };
    }
    if (simId === 'neural_net') {
      const w1 = Number(params.w1 ?? 0.5), w2 = Number(params.w2 ?? 0.5), bias = Number(params.bias ?? 0);
      const sigmoid = value => 1 / (1 + Math.exp(-value));
      const outputs = [0, 0.25, 0.5, 0.75, 1].map(input => ({
        input,
        hidden: Number(sigmoid(input * w1 + bias).toFixed(4)),
        output: Number(sigmoid(sigmoid(input * w1 + bias) * w2).toFixed(4)),
      }));
      return { weights: { w1, w2, bias }, outputs, note: 'Single hidden neuron — activation: sigmoid.' };
    }
    if (simId === 'temperature') {
      const low = [
        '…through consistent practice and repetition.',
        '…to teach others what you have learnt.',
        '…by breaking complex topics into small steps.',
      ];
      const high = [
        '…to let your mind wander into the forest of ideas and get gloriously lost.',
        '…by befriending confusion and dancing with uncertainty.',
        '…to build something that breaks, then ask why.',
      ];
      const temperature = Number(params.temperature ?? 0.7);
      return {
        prompt: String(params.prompt || 'Complete this sentence: The best way to learn is...'),
        temperature,
        responses: temperature < 0.5 ? low : high,
        note: 'Pre-cached illustrative responses — no live model call is made.',
      };
    }
    if (simId === 'attention') {
      const words = String(params.sentence || 'The cat sat on the mat because it was warm.').split(/\s+/).slice(0, 10);
      const matrix = words.map((word, row) => {
        const values = words.map((other, column) => {
          const proximity = 1 / (1 + Math.abs(row - column) * 0.5);
          const variation = (hash32(`${word}${other}`) % 100) / 200;
          return proximity * (0.5 + variation);
        });
        const total = values.reduce((sum, value) => sum + value, 0) || 1;
        return values.map(value => Number((value / total).toFixed(3)));
      });
      return { words, attention_matrix: matrix, note: 'Illustrative offline attention distribution — not from a real transformer.' };
    }
    return { error: `unknown simulation: ${simId}` };
  }

  // Personal, explicitly selected backup. Never merge over an existing learner.
  function validateProgressBackup(input) {
    const fail = () => { throw new Error('Invalid or unsupported Academy progress backup.'); };
    const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const keys = (object, allowed) => record(object) && Object.keys(object).every(k => allowed.includes(k));
    const integer = (value, max=1000000) => Number.isSafeInteger(value) && value >= 0 && value <= max;
    const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}\.\d{3}Z)?$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value.slice(0,10);
    const optionalDate = value => value === null || date(value);
    const string = (value,max=4000) => typeof value === 'string' && value.length <= max;
    const boolean = value => typeof value === 'boolean';
    const lessonIds = allLessons().map(l=>l.id);
    const areaIds = pack.onboarding.areas.map(a=>a.id);
    const map = (value, allowed, check) => keys(value,allowed) && Object.entries(value).every(([k,v])=>check(v,k));
    const bounded = (value,depth=0) => {
      if(depth>12) return false;
      if(value===null || boolean(value) || typeof value==='number') return true;
      if(typeof value==='string') return value.length<=4000;
      if(Array.isArray(value)) return value.length<=1000 && value.every(v=>bounded(v,depth+1));
      return record(value) && Object.keys(value).length<=100000 && Object.entries(value).every(([k,v])=>
        !['__proto__','prototype','constructor'].includes(k) && k.length<=200 && bounded(v,depth+1));
    };
    if(!record(input) || !bounded(input) || JSON.stringify(input).length>1000000 ||
      !keys(input,['format','version','exported_at','state','preferences']) ||
      input.format!=='pikachu-academy-progress' || input.version!==1 || !date(input.exported_at)) fail();
    // The public v2 release used learner schema1. Upgrade a bounded copy for
    // import only; recovery never modifies the original record or file.
    const state=input.state?.schema_version === 1 ? ensureStateShape(structuredClone(input.state)) : input.state;
    const template=defaultState();
    if(!keys(state,Object.keys(template)) || Object.keys(state).length!==Object.keys(template).length ||
      state.schema_version!==2 || !keys(state.profile,Object.keys(template.profile))) fail();
    const p=state.profile;
    if(!integer(p.total_xp) || !integer(p.streak_days,36500) ||
      ![0,1].includes(p.streak_freeze_available) || ![0,1].includes(p.onboarding_complete) ||
      ![0,1].includes(p.diagnostic_complete) || !integer(p.diagnostic_score,100) ||
      !optionalDate(p.last_active_date) || !date(p.learning_started_on) ||
      p.learning_started_on>(p.learning_timezone === 'Europe/London' ? londonDay(new Date()) : localDate()) || p.mastery_level!==masteryFor(p.total_xp) ||
      !allLessons().some(l=>l.world===p.current_world && l.unit_num===p.current_unit && l.lesson_num===p.current_lesson) ||
      !Array.isArray(p.unlocked_achievements) || p.unlocked_achievements.length>Object.keys(pack.achievements).length ||
      !p.unlocked_achievements.every(a=>keys(a,['achievement_id','title','description','xp_bonus','unlocked_at']) &&
        Object.hasOwn(pack.achievements,a.achievement_id) && string(a.title,200) && string(a.description,1000) &&
        a.xp_bonus===pack.achievements[a.achievement_id].xp_bonus && date(a.unlocked_at)) ||
      !map(p.read_lessons,lessonIds,date) ||
      !map(p.read_electives || {},electiveIds,date) ||
      !map(p.lesson_confidence,lessonIds,c=>keys(c,['choice','at']) && ['know','learn'].includes(c.choice) && date(c.at))) fail();
    if(!map(state.attempts,lessonIds,(attempts,id)=>map(attempts,findLesson(id).exercises.map(e=>e.id),a=>
      keys(a,['count','mastered','last_answer','last_correct']) && integer(a.count,10000) && a.count>0 &&
      boolean(a.mastered) && string(a.last_answer) && boolean(a.last_correct))) ||
      !map(state.completed_lessons,lessonIds,(v,id)=>date(v) && findLesson(id).exercises.every(e=>state.attempts[id]?.[e.id]?.mastered)) ||
      !map(state.mastery_skips,Object.keys(MASTERY_CHECKS),(v,id)=>keys(v,['checked_at','correct','total']) &&
        date(v.checked_at) && v.correct===MASTERY_CHECKS[id].length && v.total===v.correct) ||
      !map(state.practice_labs,['matrix','defensive-privacy','xr-perspective'],v=>keys(v,['passed_at']) && date(v.passed_at)) ||
      !map(state.elective_progress,electiveIds,(v,id)=>keys(v,['completed_at','version']) && date(v.completed_at) && v.version===ELECTIVES.get(id).version)) fail();
    const rewardKeys = new Set();
    for(const lesson of allLessons()) {
      rewardKeys.add('lesson:'+lesson.id);
      for(const ex of lesson.exercises) rewardKeys.add('exercise:'+lesson.id+':'+ex.id);
    }
    for(const id of Object.keys(pack.achievements)) rewardKeys.add('achievement:'+id);
    if(!record(state.xp_events) || !Object.entries(state.xp_events).every(([key,value])=>value===true &&
      (rewardKeys.has(key) || /^partial:w\d+l\d+:[a-z0-9-]+:\d+$/.test(key))) ||
      !record(state.streak_history) || !Object.entries(state.streak_history).every(([key,value])=>date(key) &&
      keys(value,['lessons_completed','xp_earned']) && integer(value.lessons_completed,10) && integer(value.xp_earned)) ||
      Object.values(state.streak_history).reduce((sum,d)=>sum+d.xp_earned,0)!==p.total_xp) fail();
    const graph=state.knowledge_graph;
    if(!keys(graph,['schema_version','concepts','assessment_history','first_week_queue']) || graph.schema_version!==1 ||
      !map(graph.concepts,areaIds,(c,id)=>keys(c,Object.keys(template.knowledge_graph.concepts[id])) &&
        c.title===template.knowledge_graph.concepts[id].title &&
        ['unassessed','provisionally_demonstrated','needs_refresher'].includes(c.status) &&
        (c.self_confidence===null || CONFIDENCE_RATINGS.has(c.self_confidence)) &&
        (c.confidence_gap===null || ['not_reported','overestimated','underestimated','aligned'].includes(c.confidence_gap)) &&
        integer(c.mastery_score,3) && (c.misconception===null || string(c.misconception,100)) &&
        optionalDate(c.assessed_at) && optionalDate(c.review_due_at) &&
        Array.isArray(c.evidence) && c.evidence.length<=20 && c.evidence.every(e=>
          keys(e,['type','correct','confidence','answered_at','lesson_id','exercise_id']) &&
          ['applied_scenario','independent_lesson_check','lesson_exercise'].includes(e.type) && boolean(e.correct) && date(e.answered_at) &&
          (e.confidence===undefined || e.confidence===null || CONFIDENCE_RATINGS.has(e.confidence)) &&
          (e.lesson_id===undefined || lessonIds.includes(e.lesson_id)) &&
          (e.type!=='lesson_exercise' || Boolean(findLesson(e.lesson_id)?.exercises.some(ex=>ex.id===e.exercise_id))))) ||
      Object.keys(graph.concepts).length!==areaIds.length ||
      !Array.isArray(graph.first_week_queue) || !graph.first_week_queue.every(id=>areaIds.includes(id)) ||
      !Array.isArray(graph.assessment_history) || graph.assessment_history.length>30 ||
      !graph.assessment_history.every(a=>keys(a,['completed_at','correct','total','assessed_concepts','recommended_lesson_id']) &&
        date(a.completed_at) && integer(a.correct,3) && integer(a.total,3) && a.correct<=a.total &&
        Array.isArray(a.assessed_concepts) && a.assessed_concepts.every(id=>areaIds.includes(id)) &&
        (a.recommended_lesson_id===null || lessonIds.includes(a.recommended_lesson_id)))) fail();
    // Import only the validated learner record, never any curriculum, executable content or browser storage.
    return JSON.parse(JSON.stringify(state));
  }

  function emptyLearner(state) {
    return state.profile.total_xp===0 && !state.profile.onboarding_complete &&
      !['attempts','completed_lessons','mastery_skips','practice_labs','elective_progress','xp_events','streak_history'].some(k=>Object.keys(state[k]).length) &&
      !Object.keys(state.profile.read_lessons).length && !Object.keys(state.profile.read_electives).length && !Object.keys(state.profile.lesson_confidence).length &&
      !state.knowledge_graph.assessment_history.length;
  }

  function importProgress(state, input, apply) {
    let loaded;
    try { loaded=validateProgressBackup(input); } catch { return {error:'invalid_backup',message:'This file is not a supported Academy progress backup.'}; }
    if(!emptyLearner(state)) return {error:'existing_progress',message:'This device already has learning progress. Import is available only on a fresh learner profile.'};
    const summary={xp:loaded.profile.total_xp,completed:Object.keys(loaded.completed_lessons).length,
      read:Object.keys(loaded.profile.read_lessons).length,mastery:Object.keys(loaded.mastery_skips).length};
    if (loaded.profile.learner_id) return {error: 'use_personal_restore', message: 'Restore personal backups through Personal Journey so their sync journal is preserved.'};
    if(apply) for(const key of Object.keys(defaultState())) state[key]=loaded[key];
    return {valid:true,imported:apply,summary};
  }

  async function dispatchRequest(method, path, body, electives = {}) {
    await ready;
    const normalized = path.replace(/\/+$/, '');
    if (normalized === AUTHORED_ROUTE) {
      const {learner_id, pack_id, revision, lesson_id, operation} = body || {};
      if (!AUTHORED?.accepts(lesson_id, pack_id, revision)) return {error: 'authored_progress_unavailable'};
      return transaction(method === 'GET' ? 'readonly' : 'readwrite', (state, {journal}) => {
        if (!learner_id || state.profile.learner_id !== learner_id || journal?.learner_id !== learner_id) {
          return {error: 'learner_changed'};
        }
        if (method === 'GET') return {record: AUTHORED.project(journal, lesson_id)};
        if (state.profile.sync_capacity_paused) return {error: 'authored_capacity'};
        return AUTHORED.receipt(journal, {pack_id, revision, lesson_id, operation});
      });
    }
    if (method === 'GET' && normalized === '/personal/journal') return transaction('readonly', (state, context) => {
      if (state.profile.sync_capacity_paused) { const error = new Error('Export your personal backup before resuming cloud sync.'); error.code = 'sync_capacity'; throw error; }
      return context.journal;
    });
    if (method === 'GET' && normalized === '/personal/archives') return (await readPersonalRecord('personal-archives')) || [];
    const archiveMatch = normalized.match(/^\/personal\/archive\/([a-f0-9-]{36})$/);
    if (method === 'GET' && archiveMatch && PERSONAL_UUID.test(archiveMatch[1])) return readPersonalRecord('personal-archive:' + archiveMatch[1]);
    if (method === 'POST' && normalized === '/personal/restore') {
      const backup = body?.backup;
      if (!backup || backup.format !== 'pikachu-academy-personal-backup' || backup.version !== 1 || !backup.journal) return {error: 'invalid_personal_backup'};
      if (backup.sync_block === true) {
        validatePersonalJournal(backup.journal);
        const recovered = validateProgressBackup({format: 'pikachu-academy-progress', version: 1,
          exported_at: backup.exported_at, state: backup.state});
        if (recovered.profile.learner_id !== backup.journal.learner_id ||
            recovered.profile.learning_timezone !== 'Europe/London' ||
            recovered.profile.display_name !== backup.journal.base.profile.display_name ||
            personalPreferences(structuredClone(recovered), recovered.profile.preferences).error) return {error: 'invalid_personal_backup'};
        if (body.archive_previous !== true) return {error: 'archive_confirmation_required'};
        return transaction('readwrite', (state, context) => {
          const archive = archivePersonal(context.store, state, body.preferences, context.journal);
          context.store.put([...(context.archives || []), archive], 'personal-archives');
          for (const key of Object.keys(defaultState())) state[key] = recovered[key];
          state.profile.sync_capacity_paused = true;
          context.store.put(backup.journal, 'personal-journal');
          return {restored: true, archive, sync_paused: true};
        });
      }
      return personalJourney({archive_previous: body.archive_previous, preferences: body.preferences}, backup.journal, electives);
    }
    if (method === 'POST' && normalized === '/personal/start') return personalJourney(body);
    if (method === 'POST' && normalized === '/personal/join') return personalJourney(body, body?.journal, electives);
    if (method === 'POST' && normalized === '/personal/merge') return mergePersonal(body?.journal, body?.canApply, electives);
    if (method === 'POST' && normalized === '/personal/preferences') return transaction('readwrite', state => personalPreferences(state, body));

    if (method === 'GET' && (!normalized || normalized === '/')) {
      return transaction('readonly', state => getWorldMap(state));
    }
    if (method === 'GET' && normalized === '/flight/catalogue') {
      return transaction('readonly', (state, {journal}) => ({recommended_id: learningPath(state).next_lesson_id,
        lessons: [
          ...allLessons().map(lesson => ({id: lesson.id, title: lesson.title, minutes: lesson.estimated_minutes,
            kind: 'core', completed: lessonResolved(state, lesson.id), review_pending: Object.values(state.knowledge_graph.concepts)
              .some(concept => concept.review_due_at && concept.evidence?.some(item => item.lesson_id === lesson.id))})),
          ...(AUTHORED?.catalogue() || []).map(lesson => ({...lesson, kind: 'authored',
            completed: Boolean(AUTHORED.project(journal, lesson.id).completed_at), review_pending: false})),
          ...(ELECTIVES?.entries || []).map(({id, title, minutes, concept}) => ({id, title, minutes,
            kind: 'elective', completed: Boolean(state.elective_progress[id] || state.profile.read_electives[id]),
            assessed_completed: Boolean(state.elective_progress[id]),
            review_pending: Boolean(state.knowledge_graph.concepts[concept]?.review_due_at)}))
        ]}));
    }
    if (method === 'POST' && normalized === '/progress-import-preview') {
      return transaction('readonly', state => importProgress(state,body?.backup,false));
    }
    if (method === 'POST' && normalized === '/progress-import') {
      return transaction('readwrite', state => state.profile.learner_id ? {error: 'personal_import_requires_archive', message: 'Use personal sync to join an existing journey; your current profile and archives are preserved.'} : importProgress(state,body?.backup,true));
    }
    if (method === 'GET' && normalized === '/progress-export') {
      return transaction('readonly', (state, context) => ({
        format: state.profile.learner_id ? 'pikachu-academy-personal-backup' : 'pikachu-academy-progress',
        version: 1,
        exported_at: clockNow().toISOString(),
        ...(state.profile.learner_id ? {journal: context.journal, ...(state.profile.sync_capacity_paused ? {sync_block: true} : {})} : {}),
        state: Object.fromEntries([
          'schema_version', 'profile', 'attempts', 'completed_lessons', 'mastery_skips',
          'practice_labs', 'elective_progress', 'xp_events', 'streak_history', 'knowledge_graph'
        ].map(key => [key, state[key]])),
      }));
    }
    if (method === 'GET' && normalized === '/electives') {
      return transaction('readonly', state => ({ completed: state.elective_progress, read:state.profile.read_electives }));
    }
    const elective = ELECTIVES?.route(normalized);
    if(method==='POST' && elective?.read){
      const lesson=await electivePack(elective.id);
      if(!lesson)return {error:'elective_not_downloaded'};
      return transaction('readwrite',state=>{
        if(assessmentPolicy(state).checks_required)return {error:'first_week_checks_required'};
        if(!state.profile.read_electives[lesson.id])state.profile.read_electives[lesson.id]=clockNow().toISOString();
        return {recorded:true,xp_awarded:0};
      });
    }
    if (elective && !elective.read) {
      const lesson = await electivePack(elective.id);
      if (!lesson) return {error:'elective_not_downloaded',message:'Download the reviewed lesson pack first.'};
      if (method === 'GET') return transaction('readonly',state=>publicElective(state,lesson));
      if (method === 'POST') return transaction('readwrite',state=>submitElective(state,lesson,body?.answers));
    }
    if (method === 'GET' && normalized === '/practice-labs') {
      return transaction('readonly', state => ({ completed: state.practice_labs }));
    }
    if (method === 'POST' && normalized === '/practice-labs/check') {
      return transaction('readwrite', state => practiceLab(state, body?.lab_id, body?.prediction));
    }
    if (method === 'GET' && normalized === '/diagnostic') {
      return transaction('readonly', state => publicDiagnostic(state));
    }
    if (method === 'POST' && normalized === '/diagnostic/questions') {
      return transaction('readonly', state => ({
        questions: selectPracticalChecks(body?.confidence, state, body?.focus).map(check => ({
          id: check.id,
          concept_id: check.concept_id,
          title: pack.onboarding.areas.find(area => area.id === check.concept_id)?.title || '',
          question: check.question,
          options: check.options,
        })),
      }));
    }
    const masteryMatch = normalized.match(/^\/lesson\/([a-z0-9]+)\/mastery-check$/);
    if (masteryMatch && method === 'GET') return transaction('readonly', state => masteryQuestionSet(state, masteryMatch[1]));
    if (masteryMatch && method === 'POST') return transaction('readwrite', state => submitMasteryCheck(state, masteryMatch[1], body?.answers));
    const lessonMatch = normalized.match(/^\/lesson\/([a-z0-9]+)$/);
    if (method === 'GET' && lessonMatch) {
      return transaction('readonly', state => getLesson(lessonMatch[1], state));
    }
    if (method === 'POST' && normalized === '/review/later') {
      return transaction('readwrite', state => scheduleReviewLater(state, body?.concept_id, body?.days));
    }
    if (method === 'POST' && normalized === '/diagnostic') {
      return transaction('readwrite', (state, {journal}) => {
        if (body?.review_ratings !== undefined) {
          // Only capture explicit ratings for the checks this review will score.
          // Historical ratings remain opaque to the legacy scheduler during replay.
          const checks = selectPracticalChecks(body.confidence, state, body.focus);
          if (!validReviewRatings(body, checks)) return {
            error: 'invalid_review_ratings',
            message: 'Save ratings only for answered questions in this review.',
          };
          if (!journal || state.profile.sync_capacity_paused) return REVIEW_RATINGS_UNAVAILABLE;
          return runDiagnostic(state, body.answers, body.confidence, body.focus, checks.map(check => check.id));
        }
        return runDiagnostic(state, body?.answers, body?.confidence, body?.focus);
      });
    }
    if (method === 'POST' && normalized === '/lesson/answer') {
      return transaction('readwrite', state => evaluate(state, String(body?.lesson_id || ''), String(body?.exercise_id || ''), String(body?.answer || '')));
    }
    if (method === 'POST' && normalized === '/lesson/confidence') {
      return transaction('readwrite', state => {
        const id = String(body?.lesson_id || ''), choice = body?.choice;
        if (!findLesson(id) || !['know','learn'].includes(choice)) return {error:'invalid_confidence'};
        state.profile.lesson_confidence[id] = {choice, at:clockNow().toISOString()};
        return {saved:true};
      });
    }
    if (method === 'POST' && normalized === '/lesson/read') {
      return transaction('readwrite', state => recordReadLesson(state, String(body?.lesson_id || '')));
    }
    if (method === 'POST' && normalized === '/lesson/complete') {
      return transaction('readwrite', state => completeLesson(state, String(body?.lesson_id || '')));
    }
    if (method === 'POST' && normalized === '/lesson/teaching-mode') {
      const lesson = findLesson(String(body?.lesson_id || ''));
      const exercise = lesson?.exercises.find(item => item.id === body?.exercise_id);
      if (!exercise) return { error: lesson ? 'exercise_not_found' : 'lesson_not_found' };
      const content = exercise.teaching_modes?.[body?.mode] || exercise.explanation || 'No alternative explanation available yet.';
      return { mode: String(body.mode || ''), content, exercise_id: exercise.id };
    }
    if (method === 'POST' && normalized === '/playground') {
      return playground(String(body?.sim_id || ''), body?.params || {});
    }
    if (method === 'GET' && normalized === '/profile') {
      return transaction('readonly', state => ({
        profile: state.profile,
        knowledge_graph: state.knowledge_graph,
      }));
    }
    if (method === 'GET' && normalized === '/knowledge') {
      return transaction('readonly', state => state.knowledge_graph);
    }
    return { error: 'not_found', message: 'Offline Academy route not found.' };
  }

  const ready = (async () => {
    if (globalThis.location?.pathname === '/static/academy-pwa.html' && !electiveIds.length) {
      throw new Error('The reviewed lesson catalogue did not load. Reconnect and reload Academy.');
    }
    if (globalThis.location?.pathname === '/static/academy-pwa.html' && !globalThis.PikachuAcademyRecovery) {
      throw new Error('The recovery module did not load. Reopen Academy while connected; existing learning has not been changed.');
    }
    if (globalThis.PikachuAcademyRecovery) await PikachuAcademyRecovery.ready;
    db = await openDatabase();
    let loadedPack = null;
    try {
      const response = await fetch(DATA_URL, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Curriculum fetch returned ${response.status}`);
      loadedPack = await response.json();
    } catch (error) {
      const storedPack = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const request = tx.objectStore(STORE).get('curriculum');
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || error);
      });
      if (!storedPack) throw new Error('The curriculum is not cached yet. Open Academy once while connected to download lessons.');
      loadedPack = storedPack;
    }
    if (!loadedPack || loadedPack.schema_version !== 2 ||
        !Array.isArray(loadedPack.curriculum?.worlds) ||
        !Array.isArray(loadedPack.onboarding?.areas) ||
        !Array.isArray(loadedPack.onboarding?.checks)) {
      throw new Error('The downloaded curriculum package is invalid.');
    }
    pack = loadedPack;
    lessonIndex = allLessons();
    if (AUTHORED) {
      try {
        authoredPack = await AUTHORED.prepare(await fetch(AUTHORED.path, {cache: 'no-store'}));
      } catch (_) { /* The existing curriculum remains available. */ }
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(pack, 'curriculum');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('Could not save the offline curriculum.'));
      tx.onabort = () => reject(tx.error || new Error('Saving the offline curriculum was cancelled.'));
    });
    await transaction('readwrite', state => state);
  })();
  ready.catch(() => {}); // The PWA reports startup failure in its status area.

  globalThis.PikachuAcademyOffline = {
    ready,
    request,
    authoredProgress,
    get authoredPack() { return authoredPack ? structuredClone(authoredPack) : null; },
    authoredCatalogue: () => AUTHORED?.catalogue() || [],
    get lessonCount() {
      return pack ? allLessons().length : 0;
    },
    assetPaths: ASSET_PATHS,
  };
})();
