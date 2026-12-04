'use strict';

(function (root) {
  const packId = 'essential-ai-builders';
  const revision = 1;
  const size = 47928;
  const sha256 = '772cf9212f1ac56efd348ca04288b58aab3f9e478e599f1c5488f56f616c63df';
  const path = '/static/academy-pack-essential-v1.json';
  const route = '/authored/activity';
  let catalogue;
  let lessons;

  async function prepare(response) {
    if (!response?.ok || !response.body) throw new Error('The reviewed lessons are unavailable');
    const bytes = new Uint8Array(size);
    const reader = response.body.getReader();
    let length = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        if (length + value.byteLength > size) {
          reader.cancel().catch(() => {});
          throw new Error('The reviewed lesson pack has changed');
        }
        bytes.set(value, length);
        length += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    if (length !== size) throw new Error('The reviewed lesson pack has changed');
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    if (Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') !== sha256) {
      throw new Error('The reviewed lesson pack has changed');
    }
    const pack = JSON.parse(new TextDecoder().decode(bytes));
    // Keep the scoring key separate from the renderer's mutable view.
    lessons = new Map(structuredClone(pack.lessons).map(lesson => [lesson.lesson_id, lesson.steps]));
    catalogue = pack.lessons.map(lesson => ({id: lesson.lesson_id, title: lesson.title, minutes: lesson.minutes}));
    return pack;
  }

  function accepts(lessonId, requestedPack, requestedRevision) {
    return requestedPack === packId && requestedRevision === revision && Boolean(lessons?.has(lessonId));
  }

  function validated(lessonId, operation) {
    const steps = lessons?.get(lessonId);
    if (!steps || !operation || Object.getPrototypeOf(operation) !== Object.prototype) return null;
    const count = Object.keys(operation).length;
    const {type} = operation;
    if ((type === 'resume' || type === 'skip') && count === 2 && steps.some(step => step.id === operation.step_id)) return operation;
    if (type === 'complete' && count === 1) return operation;
    if (operation.type === 'bookmark' && count === 2 &&
        steps.some(step => step.id === operation.bookmark_id && step.renderer === 'video')) return operation;
    if (type === 'rating' && count === 3 && ['again', 'hard', 'good'].includes(operation.rating) &&
        steps.some(step => step.renderer === 'retrieval' && step.params.cards.some(card => card.card_id === operation.card_id))) return operation;
    if (type === 'teach_back' && count === 3 &&
        steps.some(step => step.renderer === 'teach-back' && step.params.exercise_id === operation.exercise_id &&
          step.params.targets.includes(operation.target))) return operation;
    const check = steps.find(step => step.renderer === 'check' && step.params.exercise_id === operation.exercise_id);
    if (!check) return null;
    if (type === 'review_later' && count === 2 && check.params.kind === 'check') return operation;
    const choice = check.params.options.find(option => option.key === operation.choice);
    if (type !== 'answer' || count !== 3 || !choice) return null;
    return {...operation, correct: choice.correct === true, kind: check.params.kind};
  }

  function acceptsEvent(body) {
    return Object.keys(body || {}).length === 4 && accepts(body.lesson_id, body.pack_id, body.revision) &&
      Boolean(validated(body.lesson_id, body.operation));
  }

  function empty() {
    return {resume: null, completed_at: null, bookmarks: {}, reviews: {}, answers: {}, skipped: {}, ratings: {}, teach: {}};
  }

  function reduce(record, activity, at) {
    const {type, step_id, exercise_id, bookmark_id, card_id, choice, correct, rating, target, kind} = activity;
    switch (type) {
      case 'resume': record.resume = {step_id, at}; break;
      case 'skip': record.skipped[step_id] ||= at; break;
      case 'complete': record.completed_at ||= at; break;
      case 'bookmark': record.bookmarks[bookmark_id] ||= at; break;
      case 'review_later': record.reviews[exercise_id] ||= at; break;
      case 'answer': record.answers[exercise_id] = {choice, correct, kind, at}; break;
      case 'rating': record.ratings[card_id] = {rating, at}; break;
      case 'teach_back': record.teach[exercise_id] = {target, at}; break;
    }
  }

  function project(journal, lessonId) {
    const record = empty();
    for (const event of journal?.events || []) {
      if (event.path !== route || event.body.lesson_id !== lessonId) continue;
      if (!acceptsEvent(event.body)) throw new Error('The recorded lesson activity requires a newer Academy.');
      reduce(record, validated(lessonId, event.body.operation), event.at);
    }
    return record;
  }

  function receipt(journal, body) {
    if (!acceptsEvent(body)) return {error: 'invalid_authored_activity'};
    const activity = validated(body.lesson_id, body.operation);
    const progress = project(journal, body.lesson_id);
    const {type, exercise_id, bookmark_id, step_id} = activity;
    if (type === 'review_later' && progress.answers[exercise_id]?.correct !== false && !progress.reviews[exercise_id]) {
      return {error: 'invalid_authored_activity'};
    }
    const unchanged = type === 'resume' && progress.resume?.step_id === step_id ||
      type === 'skip' && Boolean(progress.skipped[step_id]) ||
      type === 'bookmark' && Boolean(progress.bookmarks[bookmark_id]) ||
      type === 'review_later' && Boolean(progress.reviews[exercise_id]) ||
      type === 'complete' && Boolean(progress.completed_at);
    return {saved: true, unchanged, ...(type === 'answer' ? {correct: activity.correct} : {})};
  }

  root.PikachuAcademyAuthoredProgress = Object.freeze({prepare, accepts, acceptsEvent, project, receipt,
    packId, revision, path, route, catalogue: () => structuredClone(catalogue || [])});
})(globalThis);
