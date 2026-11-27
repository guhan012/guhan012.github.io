'use strict';

(function () {
  const DB_NAME = 'pikachu-academy-offline';
  const DB_VERSION = 1;
  const STORE = 'records';
  const DATA_URL = '/static/academy-offline-data.json';
  const ASSET_PATHS = [
    '/static/academy-pwa.html',
    '/static/academy-manifest.webmanifest',
    '/static/academy-icon.svg',
    '/static/academy-icon-180.png',
    '/static/academy-icon-192.png',
    '/static/academy-icon-512.png',
    '/static/academy-pwa.css',
    '/static/academy-pwa.js',
    '/static/academy-offline.js',
    DATA_URL,
    '/static/academy.js',
    '/static/academy.css',
  ];

  let db;
  let pack;
  let lessonIndex;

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
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open local progress storage.'));
      request.onblocked = () => reject(new Error('Academy storage upgrade is blocked by another open tab.'));
    });
  }

  function defaultState() {
    return {
      schema_version: 1,
      profile: {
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
        unlocked_achievements: [],
      },
      attempts: {},
      completed_lessons: {},
      xp_events: {},
      streak_history: {},
    };
  }

  function transaction(mode, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      let output;
      if (mode === 'readonly') {
        const request = store.get('state');
        request.onsuccess = () => {
          try { output = action(request.result || defaultState()); }
          catch (error) { reject(error); }
        };
        request.onerror = () => reject(request.error || new Error('Could not read local progress.'));
      } else {
        const request = store.get('state');
        request.onsuccess = () => {
          try {
            const state = request.result || defaultState();
            output = action(state);
            store.put(state, 'state');
          } catch (error) {
            tx.abort();
            reject(error);
          }
        };
        request.onerror = () => reject(request.error || new Error('Could not update local progress.'));
      }
      tx.oncomplete = () => resolve(output);
      tx.onerror = () => reject(tx.error || new Error('Local progress transaction failed.'));
      tx.onabort = () => reject(tx.error || new Error('Local progress transaction was cancelled.'));
    });
  }

  function localDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function dayBefore(value) {
    const date = new Date(`${value}T12:00:00`);
    date.setDate(date.getDate() - 1);
    return localDateFrom(date);
  }

  function localDateFrom(date) {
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
      unlocked_at: new Date().toISOString(),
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

  function getWorldMap(state) {
    const worlds = pack.curriculum.worlds.map(world => {
      const lessons = world.units.flatMap(unit => unit.lessons);
      const completed = lessons.filter(lesson => state.completed_lessons[lesson.id]).length;
      const next = lessons.find(lesson => !state.completed_lessons[lesson.id]);
      return {
        world: world.world,
        title: world.title,
        emoji: world.emoji,
        color: world.color,
        description: world.description,
        lesson_count: lessons.length,
        completed_lesson_count: completed,
        progress_percentage: lessons.length ? Math.round(completed / lessons.length * 100) : 0,
        next_lesson_id: next ? next.id : null,
        unlocked: world.world <= state.profile.current_world,
      };
    });
    return { worlds, profile: state.profile };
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

    record.count = attemptNumber;
    record.last_answer = String(answer).slice(0, 4000);
    record.mastered = record.mastered || correct;
    record.last_correct = correct;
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

  function runDiagnostic(state, answers) {
    const firstDiagnostic = !state.profile.diagnostic_complete;
    const answerMap = new Map((Array.isArray(answers) ? answers : [])
      .map(item => [item.question_id, String(item.answer || '').trim().toUpperCase()]));
    const details = pack.diagnostic_questions.map(question => ({
      question_id: question.id,
      correct: answerMap.get(question.id) === question.correct.toUpperCase(),
      explanation: question.explanation || '',
    }));
    const correct = details.filter(item => item.correct).length;
    const score = Math.round(correct / pack.diagnostic_questions.length * 100);
    const startWorld = score >= 90 ? 3 : score >= 60 ? 2 : 1;
    state.profile.diagnostic_complete = 1;
    state.profile.diagnostic_score = score;
    state.profile.current_world = Math.max(state.profile.current_world, startWorld);
    state.profile.current_unit = 1;
    state.profile.current_lesson = 1;
    const newAchievements = [];
    const xp = firstDiagnostic
      ? awardXp(state, roundTiesEven(score / 10) * pack.xp.correct_answer, 'diagnostic')
      : 0;
    if (firstDiagnostic && score >= 90) unlock(state, 'diagnostic_ace', newAchievements);
    return {
      score_pct: score,
      correct,
      total: details.length,
      start_world: startWorld,
      start_unit: 1,
      start_lesson: 1,
      mastery: startWorld === 3 ? 'data_alchemist' : startWorld === 2 ? 'neural_apprentice' : 'ai_explorer',
      xp_awarded: xp,
      new_achievements: newAchievements,
      details,
    };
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

    state.completed_lessons[lessonId] = new Date().toISOString();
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
    if (next) {
      state.profile.current_world = next.world;
      state.profile.current_unit = next.unit_num;
      state.profile.current_lesson = next.lesson_num;
    }
    return { xp_awarded: xp, new_achievements: newAchievements, profile: state.profile };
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

  async function request(method, path, body) {
    await ready;
    const normalized = path.replace(/\/+$/, '');
    if (method === 'GET' && (!normalized || normalized === '/')) {
      return transaction('readonly', state => getWorldMap(state));
    }
    if (method === 'GET' && normalized === '/diagnostic') {
      return { questions: diagnosticQuestions() };
    }
    const lessonMatch = normalized.match(/^\/lesson\/([a-z0-9]+)$/);
    if (method === 'GET' && lessonMatch) {
      return transaction('readonly', state => getLesson(lessonMatch[1], state));
    }
    if (method === 'POST' && normalized === '/diagnostic') {
      return transaction('readwrite', state => runDiagnostic(state, body?.answers));
    }
    if (method === 'POST' && normalized === '/lesson/answer') {
      return transaction('readwrite', state => evaluate(state, String(body?.lesson_id || ''), String(body?.exercise_id || ''), String(body?.answer || '')));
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
      return transaction('readonly', state => ({ profile: state.profile }));
    }
    return { error: 'not_found', message: 'Offline Academy route not found.' };
  }

  const ready = (async () => {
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
    if (!loadedPack || loadedPack.schema_version !== 1 || !Array.isArray(loadedPack.curriculum?.worlds)) {
      throw new Error('The downloaded curriculum package is invalid.');
    }
    pack = loadedPack;
    lessonIndex = allLessons();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(pack, 'curriculum');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('Could not save the offline curriculum.'));
      tx.onabort = () => reject(tx.error || new Error('Saving the offline curriculum was cancelled.'));
    });
    await transaction('readwrite', state => state);
  })();

  globalThis.PikachuAcademyOffline = {
    ready,
    request,
    get lessonCount() {
      return pack ? allLessons().length : 0;
    },
    assetPaths: ASSET_PATHS,
  };
})();
