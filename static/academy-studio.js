'use strict';
/*
 * Pikachu Academy Studio — renderer for authored lesson packs (Claude curriculum lane).
 * Renders only allowlisted component keys. Lesson text is inserted with textContent,
 * never as markup. The renderer does not touch IndexedDB or the network: it emits
 * events for the host (Codex's player) to record through the existing offline interface.
 * The preview keeps its presentation state locally. An Academy host supplies
 * onSave and an existing learner record for confirmed writes.
 */
(function (root) {
  const STORE_PREFIX = 'academy-studio:v1:';

  /* ---------- tiny DOM helper (text only, no innerHTML) ---------- */
  function h(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return node;
  }
  const btn = (label, cls, onclick, extra) => h('button', Object.assign({ type: 'button', class: cls, onclick }, extra || {}), label);

  /* ---------- local resume state (preview only) ---------- */
  function storeKey(pack, lessonId) { return `${STORE_PREFIX}${pack.pack_id}:${pack.revision}:${lessonId}`; }
  function loadState(key) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  function saveState(key, state) {
    try { localStorage.setItem(key, JSON.stringify(state)); } catch (e) { /* private mode: keep in memory */ }
  }

  /* ---------- shared pieces ---------- */
  function kicker(text) { return h('p', { class: 'as-kicker', text }); }
  function liveRegion(cls) { return h('div', { class: cls || 'as-live', 'aria-live': 'polite' }); }
  function codeBlock(text, cls) { return h('pre', { class: 'as-code ' + (cls || '') }, h('code', { text })); }

  /* ---------- components ---------- */
  const components = {};

  components.hook = (p) => {
    const reveal = h('div', { class: 'as-reveal', hidden: true }, h('p', { text: p.reveal }));
    const revealBtn = btn('Think, then reveal', 'as-btn as-btn-quiet', () => {
      reveal.hidden = false; revealBtn.setAttribute('aria-expanded', 'true'); revealBtn.disabled = true;
    }, { 'aria-expanded': 'false' });
    return h('div', { class: 'as-hook' },
      kicker(p.kicker),
      h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
      (p.body || []).map((t) => h('p', { class: 'as-lede', text: t })),
      p.cards ? h('ul', { class: 'as-hook-cards' }, p.cards.map((c) => h('li', { text: c }))) : null,
      p.code ? codeBlock(p.code, 'as-code-inline') : null,
      h('div', { class: 'as-question' }, h('p', { class: 'as-question-text', text: p.question }), revealBtn, reveal));
  };

  components.explain = (p) => h('div', { class: 'as-explain' },
    h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
    h('ol', { class: 'as-points' }, p.points.map((pt, i) => h('li', null,
      h('span', { class: 'as-point-n', 'aria-hidden': 'true', text: String(i + 1) }),
      h('div', null, h('strong', { text: pt.head }), h('p', { text: pt.text }))))),
    h('p', { class: 'as-takeaway' }, h('span', { class: 'as-takeaway-label', text: 'Remember' }), p.takeaway));

  components.analogy = (p) => h('div', { class: 'as-analogy' },
    kicker('Analogy'),
    h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
    h('p', { class: 'as-lede', text: p.body }),
    h('table', { class: 'as-map' },
      h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'In the analogy' }), h('th', { scope: 'col', text: 'In AI' }))),
      h('tbody', null, p.mapping.map(([a, b]) => h('tr', null, h('td', { text: a }), h('td', { text: b }))))),
    h('p', { class: 'as-limit', text: p.limit }));

  components.project = (p) => h('div', { class: 'as-project' },
    h('p', { class: 'as-project-tag' }, h('span', { text: p.project })),
    h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
    h('p', { class: 'as-lede', text: p.body }),
    h('figure', { class: 'as-snapshot' },
      h('figcaption', { text: p.snapshot_label }),
      codeBlock(p.snapshot.join('\n'))),
    h('p', { class: 'as-question-text', text: p.question }));

  /* Multiple-choice check with misconception coach, hints, retry and continue-later. */
  components.check = (p, ctx) => {
    const isPrediction = p.kind === 'prediction';
    const feedback = liveRegion('as-feedback-wrap');
    const hintBox = h('ol', { class: 'as-hints', hidden: true });
    let hintsShown = 0;
    const hintBtn = (p.hints && p.hints.length) ? btn('Need a hint?', 'as-btn as-btn-text', () => {
      hintBox.hidden = false;
      hintBox.append(h('li', { text: p.hints[hintsShown] }));
      hintsShown += 1;
      if (hintsShown >= p.hints.length) hintBtn.disabled = true; else hintBtn.textContent = 'Another hint';
    }) : null;
    const optionButtons = p.options.map((o) => {
      const b = h('button', { type: 'button', class: 'as-option' + (p.code_options ? ' as-option-code' : ''), 'aria-pressed': 'false', 'data-key': o.key },
        h('span', { class: 'as-option-key', 'aria-hidden': 'true', text: o.key }),
        h('span', { class: 'as-option-text', text: o.text }));
      b.addEventListener('click', () => choose(o, b));
      return b;
    });
    const tried = new Set();
    let pending = false;
    async function choose(o, b) {
      if (pending) return;
      let correct = o.correct === true;
      if (ctx.managed) {
        pending = true;
        feedback.textContent = 'Saving your answer…';
        const receipt = await ctx.save({type: 'answer', exercise_id: p.exercise_id, choice: o.key});
        pending = false;
        if (!ctx.active()) return;
        if (typeof receipt?.correct !== 'boolean') {
          feedback.textContent = 'Could not save your answer. Choose it again to retry.';
          return;
        }
        correct = receipt.correct;
      }
      optionButtons.forEach((x) => x.setAttribute('aria-pressed', 'false'));
      b.setAttribute('aria-pressed', 'true');
      feedback.textContent = '';
      ctx.emit('answer', { exercise_id: p.exercise_id, choice: o.key, correct, misconception: correct ? null : o.misconception || null, kind: p.kind });
      if (correct) {
        b.classList.add('is-correct');
        optionButtons.forEach((x) => { x.disabled = true; });
        const title = tried.size ? 'Yes — you worked it out.' : (isPrediction ? 'Your prediction was right.' : 'Correct.');
        feedback.append(h('div', { class: 'as-feedback is-correct' }, h('strong', { text: title }), h('p', { text: p.explanation })));
        ctx.markDone();
        return;
      }
      tried.add(o.key);
      b.classList.add('is-wrong');
      b.disabled = true;
      const label = ctx.pack.misconceptions[o.misconception];
      const reviewStatus = liveRegion('as-review-status');
      const coach = h('section', { class: 'as-coach', 'aria-label': 'What happened and how to fix it' },
        h('strong', { class: 'as-coach-title', text: isPrediction ? 'Not quite — and that’s why we predict first.' : 'Not yet, and that’s useful.' }),
        h('p', { class: 'as-coach-choice' }, 'You chose: ', h('q', { text: o.text })),
        label ? h('p', { class: 'as-coach-diagnosis', text: `It looks like ${label}.` }) : null,
        h('div', { class: 'as-coach-reteach' }, h('span', { class: 'as-coach-label', text: 'Another way to see it' }), h('p', { text: p.reteach })),
        h('div', { class: 'as-coach-actions' },
          btn('Try again', 'as-btn as-btn-primary', () => {
            feedback.textContent = '';
            const next = optionButtons.find((x) => !x.disabled);
            if (next) next.focus();
          }),
          btn('Continue · review this later', 'as-btn as-btn-quiet', async event => {
            const button = event.currentTarget;
            if (ctx.managed) {
              button.disabled = true;
              const receipt = await ctx.save({type: 'review_later', exercise_id: p.exercise_id});
              button.disabled = false;
              if (!ctx.active()) return;
              if (!receipt) {
                reviewStatus.textContent = 'Could not save for review. Try again or use Next to continue.';
                return;
              }
            }
            ctx.emit('review_later', { exercise_id: p.exercise_id });
            ctx.markReviewLater();
            ctx.next();
          })),
        reviewStatus,
        h('p', { class: 'as-coach-note', text: 'A wrong answer helps you see what to practise.' }));
      feedback.append(coach);
    }
    return h('div', { class: 'as-check' },
      kicker(isPrediction ? 'Predict before you check' : 'Check your understanding'),
      h('h2', { class: 'as-step-title as-check-q', tabindex: '-1', text: p.question }),
      h('div', { class: 'as-options', role: 'group', 'aria-label': 'Answer options' }, optionButtons),
      hintBtn, hintBox, feedback);
  };

  /* Deterministic code tracing (labelled: not live execution). */
  components['code-trace'] = (p, ctx) => {
    const lines = p.code.map((text, i) => h('li', { class: 'as-trace-line', 'data-line': String(i + 1) },
      h('span', { class: 'as-ln', 'aria-hidden': 'true', text: String(i + 1) }), h('code', { text: text || ' ' })));
    const listing = h('ol', { class: 'as-trace-code', 'aria-label': 'Python code' }, lines);
    const varsTable = h('dl', { class: 'as-vars' });
    const note = h('p', { class: 'as-trace-note', 'aria-live': 'polite' });
    const counter = h('span', { class: 'as-trace-count' });
    const after = h('p', { class: 'as-trace-after', hidden: true, text: p.after });
    let idx = -1;
    const prev = btn('Back a step', 'as-btn as-btn-quiet', () => show(idx - 1));
    const nextB = btn('Step', 'as-btn as-btn-primary', () => show(idx + 1));
    const stepper = h('div', { class: 'as-trace-stepper', hidden: true },
      h('div', { class: 'as-trace-controls' }, prev, nextB, counter), note, varsTable, after);
    function show(i) {
      idx = Math.max(0, Math.min(p.trace.length - 1, i));
      const st = p.trace[idx];
      lines.forEach((li) => li.classList.toggle('is-active', Number(li.dataset.line) === st.line));
      lines.forEach((li) => li.classList.toggle('is-past', p.trace.slice(0, idx).some((t) => t.line === Number(li.dataset.line))));
      note.textContent = `Line ${st.line}: ${st.note}`;
      varsTable.textContent = '';
      for (const [k, v] of Object.entries(st.vars || {})) varsTable.append(h('div', null, h('dt', { text: k }), h('dd', { text: v })));
      counter.textContent = `Step ${idx + 1} of ${p.trace.length}`;
      prev.disabled = idx === 0;
      nextB.disabled = idx === p.trace.length - 1;
      if (idx === p.trace.length - 1) { after.hidden = false; ctx.markDone(); }
    }
    const verdict = liveRegion('as-trace-verdict');
    const opts = p.options.map((o) => {
      const b = h('button', { type: 'button', class: 'as-option as-option-code', 'aria-pressed': 'false' }, h('span', { class: 'as-option-text', text: o }));
      b.addEventListener('click', () => {
        opts.forEach((x) => { x.disabled = true; x.setAttribute('aria-pressed', 'false'); });
        b.setAttribute('aria-pressed', 'true');
        const right = o === p.answer;
        b.classList.add(right ? 'is-correct' : 'is-wrong');
        if (!right) opts.find((x) => x.textContent === p.answer).classList.add('is-answer');
        verdict.textContent = right ? 'Right. Now step through to see why.' : 'Not this time. Step through to see where it goes.';
        ctx.emit('answer', { exercise_id: `${ctx.lessonId}-trace`, choice: o, correct: right, kind: 'trace-prediction' });
        start();
      });
      return b;
    });
    const justShow = btn('Skip the prediction and step through', 'as-btn as-btn-text', () => { opts.forEach((x) => { x.disabled = true; }); start(); });
    function start() { stepper.hidden = false; justShow.hidden = true; show(0); nextB.focus(); }
    return h('div', { class: 'as-trace' },
      kicker('Read the code'),
      h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
      h('p', { class: 'as-lede', text: p.intro }),
      h('div', { class: 'as-trace-grid' },
        h('div', null, listing, h('p', { class: 'as-trace-input' }, h('code', { text: p.input_label }))),
        h('div', { class: 'as-trace-side' },
          h('p', { class: 'as-question-text', text: p.question }),
          h('div', { class: 'as-options', role: 'group', 'aria-label': 'Predict the result' }, opts),
          justShow, verdict, stepper)),
      h('p', { class: 'as-honesty', text: p.honesty }));
  };

  /* Retrieval practice: answer from memory, reveal, self-rate (rating event only). */
  components.retrieval = (p, ctx) => {
    let rated = 0;
    const cards = p.cards.map((c, i) => {
      const answer = h('div', { class: 'as-recall-answer', hidden: true }, h('p', { text: c.answer }));
      const previous = ctx.record?.ratings?.[c.card_id]?.rating;
      const rating = h('div', { class: 'as-recall-rate', hidden: true, role: 'group', 'aria-label': 'How well did you remember?' });
      const status = h('p', { class: 'as-recall-status', 'aria-live': 'polite' });
      [['again', 'Not yet'], ['hard', 'Partly'], ['good', 'Got it']].forEach(([r, label]) => {
        rating.append(btn(label, 'as-chip', async ev => {
          const button = ev.currentTarget;
          if (ctx.managed) {
            const controls = [...rating.querySelectorAll('button')];
            controls.forEach(control => { control.disabled = true; });
            const receipt = await ctx.save({type: 'rating', card_id: c.card_id, rating: r});
            controls.forEach(control => { control.disabled = false; });
            if (!ctx.active()) return;
            if (!receipt) { status.textContent = 'Could not save your rating. Try again.'; return; }
          }
          rating.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
          button.setAttribute('aria-pressed', 'true');
          if (!rating.dataset.rated) { rated += 1; rating.dataset.rated = '1'; }
          ctx.emit('rating', { card_id: c.card_id, rating: r });
          status.textContent = ctx.managed ? 'Rating saved. Your existing review dates stay in place.' :
            r === 'good' ? 'Noted. It will come back later to keep it fresh.' : 'Noted. It will come back sooner, in a different form.';
          if (rated === p.cards.length) ctx.markDone();
        }, { 'aria-pressed': String(previous === r) }));
      });
      const show = btn('Show answer', 'as-btn as-btn-quiet', () => {
        answer.hidden = false;
        rating.hidden = false;
        show.hidden = true;
      });
      return h('li', { class: 'as-recall-card' },
        h('p', { class: 'as-recall-prompt' }, h('span', { class: 'as-recall-n', text: String(i + 1) }), c.prompt), show, answer, rating, status);
    });
    return h('div', { class: 'as-recall' },
      kicker('Recall'),
      h('h2', { class: 'as-step-title', tabindex: '-1', text: 'Pull it from memory' }),
      h('p', { class: 'as-lede', text: p.intro }),
      h('ol', { class: 'as-recall-list' }, cards));
  };

  components.depth = (p) => h('div', { class: 'as-depth' },
    kicker('Optional · go deeper when you want'),
    h('h2', { class: 'as-step-title', tabindex: '-1', text: 'Go deeper' }),
    p.sections.map((s) => h('details', { class: 'as-depth-section' },
      h('summary', null, h('span', { class: 'as-depth-level', text: s.level }), s.title),
      h('p', { text: s.body }),
      s.sources ? h('ul', { class: 'as-sources' }, s.sources.map((src) => h('li', null,
        h('a', { href: src.url, target: '_blank', rel: 'noopener noreferrer', text: src.title })))) : null)),
    h('p', { class: 'as-note', text: 'You can skip this step. Essential lessons are complete without it.' }));

  components.video = (p, ctx) => {
    const saved = h('span', { class: 'as-saved', 'aria-live': 'polite',
      text: ctx.bookmarked ? 'Saved on this device.' : '' });
    return h('div', { class: 'as-video' },
      kicker('Watch · optional'),
      h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
      h('p', { class: 'as-video-meta' }, h('span', { text: p.educator }), h('span', { text: p.duration })),
      h('dl', { class: 'as-video-facts' },
        h('div', null, h('dt', { text: 'Why this' }), h('dd', { text: p.why })),
        h('div', null, h('dt', { text: 'Take away' }), h('dd', { text: p.takeaway })),
        h('div', null, h('dt', { text: 'Segment' }), h('dd', { text: p.segment }))),
      h('div', { class: 'as-video-actions' },
        h('a', { class: 'as-btn as-btn-primary', href: p.url, target: '_blank', rel: 'noopener noreferrer', text: `Open on YouTube · ${p.duration}` }),
        btn('Watch later', 'as-btn as-btn-quiet', async event => {
          const button = event.currentTarget;
          button.disabled = true;
          saved.textContent = 'Saving…';
          const receipt = await ctx.save({type: 'bookmark', bookmark_id: ctx.stepId});
          button.disabled = Boolean(receipt);
          saved.textContent = receipt ? 'Saved on this device.' : 'Could not save. Try again.';
          if (receipt) ctx.emit('bookmark', {bookmark_id: ctx.stepId});
        }, {disabled: !ctx.managed || ctx.bookmarked}), saved),
      p.reading ? h('p', { class: 'as-reading' }, 'Read instead: ', h('a', { href: p.reading.url, target: '_blank', rel: 'noopener noreferrer', text: p.reading.title })) : null,
      h('p', { class: 'as-note', text: `Needs the internet. ${p.verified}` }));
  };

  /* Practical transfer: write your own; JSON answers are checked with the real parser. */
  components.transfer = (p, ctx) => {
    const area = h('textarea', { class: 'as-editor', rows: p.editor === 'json' ? '9' : '8', spellcheck: p.editor === 'json' ? 'false' : 'true', 'aria-label': 'Your answer', placeholder: p.placeholder });
    const checks = h('ul', { class: 'as-checklist' });
    const isJson = p.editor === 'json';
    const items = p.checklist.map((text, i) => {
      const box = h('input', { type: 'checkbox', id: `${p.exercise_id}-c${i}`, disabled: isJson });
      const li = h('li', null, box, h('label', { for: `${p.exercise_id}-c${i}`, text }));
      checks.append(li);
      return { box, li };
    });
    const parseNote = h('p', { class: 'as-parse-note', 'aria-live': 'polite' });
    function evaluate() {
      if (!isJson) return;
      const raw = area.value.trim();
      let obj = null; let err = '';
      try { obj = raw ? JSON.parse(raw) : null; } catch (e) { err = e.message; }
      const isObj = obj && typeof obj === 'object' && !Array.isArray(obj);
      const res = [
        !!isObj,
        !!(isObj && typeof obj.title === 'string' && obj.title.trim()),
        !!(isObj && ('due' in obj) && ('repeat' in obj)),
        !!(isObj && typeof obj.done === 'boolean')
      ];
      res.forEach((ok, i) => { items[i].box.checked = ok; items[i].li.classList.toggle('is-met', ok); });
      parseNote.textContent = !raw ? '' : (isObj ? 'Valid JSON object.' : (err ? `Not valid JSON yet. The parser says: ${err}` : 'Valid JSON, but it should be an object { … }.'));
      parseNote.className = 'as-parse-note ' + (isObj ? 'is-ok' : (raw ? 'is-bad' : ''));
      if (res.every(Boolean)) ctx.markDone();
      return res;
    }
    let timer = 0;
    area.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(evaluate, 160); });
    if (!isJson) checks.addEventListener('change', () => { if (items.every((x) => x.box.checked)) ctx.markDone(); });
    const solution = h('div', { class: 'as-solution', hidden: true },
      h('p', { class: 'as-coach-label', text: 'One good answer (yours can differ)' }), codeBlock(p.solution));
    const reveal = btn('Show a worked answer', 'as-btn as-btn-text', () => {
      solution.hidden = false; reveal.hidden = true;
      ctx.emit('solution_revealed', { exercise_id: p.exercise_id });
    });
    const checkBtn = btn(isJson ? 'Check my JSON' : 'I’ve checked my answer', 'as-btn as-btn-primary', () => {
      const passed = isJson ? evaluate() : items.map((x) => x.box.checked);
      ctx.emit('transfer_check', { exercise_id: p.exercise_id, passed });
      if (passed.every(Boolean)) ctx.markDone();
    });
    return h('div', { class: 'as-transfer' },
      kicker('Make it yours'),
      h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
      h('p', { class: 'as-lede', text: p.task }),
      area, parseNote,
      h('p', { class: 'as-checklist-title', text: isJson ? 'The checker looks for' : 'Check your own answer' }), checks,
      h('div', { class: 'as-transfer-actions' }, checkBtn, reveal), solution,
      h('p', { class: 'as-honesty', text: p.honesty }));
  };

  /* Teach Pikachu: explain the idea in plain English (text or self-guided speaking; nothing recorded). */
  components['teach-back'] = (p, ctx) => {
    const area = h('textarea', { class: 'as-editor as-teach-editor', rows: '6', spellcheck: 'true', 'aria-label': 'Your explanation', placeholder: p.placeholder });
    const stats = h('p', { class: 'as-teach-stats', 'aria-live': 'polite' });
    const tips = h('ul', { class: 'as-teach-tips' });
    const timerOut = h('span', { class: 'as-teach-timer', 'aria-live': 'off', text: `${p.target_seconds} s` });
    let timer = 0; let left = p.target_seconds;
    const timerBtn = btn('Start a 60-second talk', 'as-btn as-btn-quiet', () => {
      if (timer) { clearInterval(timer); timer = 0; timerBtn.textContent = 'Start a 60-second talk'; return; }
      left = p.target_seconds; timerOut.textContent = `${left} s`; timerBtn.textContent = 'Stop';
      timer = setInterval(() => {
        if (!area.isConnected) { clearInterval(timer); timer = 0; return; }
        left -= 1; timerOut.textContent = `${left} s`;
        if (left <= 0) { clearInterval(timer); timer = 0; timerBtn.textContent = 'Start again'; timerOut.textContent = 'Time. How did it feel?'; }
      }, 1000);
    });
    function analyse() {
      const text = area.value.trim();
      const words = text ? text.split(/\s+/).length : 0;
      const seconds = Math.round(words / 130 * 60);
      stats.textContent = words ? `${words} words · about ${seconds} seconds spoken at a calm pace` : '';
      tips.textContent = '';
      if (!words) return;
      const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
      const longest = sentences.reduce((m, s) => Math.max(m, s.split(/\s+/).length), 0);
      if (longest > 28) tips.append(h('li', { text: `One sentence runs to ${longest} words. Try splitting it: short sentences are easier to say and to follow.` }));
      const lower = text.toLowerCase();
      const jargon = (p.jargon || []).filter((j) => lower.includes(j.toLowerCase()));
      if (jargon.length) tips.append(h('li', { text: `You used ${jargon.map((j) => `“${j}”`).join(', ')}. Did you say what it means in everyday words?` }));
      if (!/for example|e\.g\.|like when|imagine|say you/i.test(text)) tips.append(h('li', { text: 'Add a quick example (“For example…”). Examples make an explanation land.' }));
      if (seconds > p.target_seconds * 1.4) tips.append(h('li', { text: 'That’s longer than a minute. What could you leave out?' }));
      if (!tips.children.length) tips.append(h('li', { text: 'Clear, with an example. Now try saying it out loud without reading.' }));
    }
    let t = 0;
    area.addEventListener('input', () => { clearTimeout(t); t = setTimeout(analyse, 250); });
    const checks = h('ul', { class: 'as-checklist' }, p.checklist.map((c, i) => h('li', null,
      h('input', { type: 'checkbox', id: `${p.exercise_id}-t${i}` }), h('label', { for: `${p.exercise_id}-t${i}`, text: c }))));
    const targetGroup = h('div', { class: 'as-chips', role: 'group', 'aria-label': 'One thing to improve next time' });
    const previous = ctx.record?.teach?.[p.exercise_id]?.target;
    const chosen = h('p', { class: 'as-note', 'aria-live': 'polite', text: previous ? `Next time: ${previous.toLowerCase()}.` : '' });
    p.targets.forEach((target) => targetGroup.append(btn(target, 'as-chip', async ev => {
      const button = ev.currentTarget;
      if (ctx.managed) {
        const controls = [...targetGroup.querySelectorAll('button')];
        controls.forEach(control => { control.disabled = true; });
        const receipt = await ctx.save({type: 'teach_back', exercise_id: p.exercise_id, target});
        controls.forEach(control => { control.disabled = false; });
        if (!ctx.active()) return;
        if (!receipt) { chosen.textContent = 'Could not save your goal. Try again.'; return; }
      }
      targetGroup.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      button.setAttribute('aria-pressed', 'true');
      const met = [...checks.querySelectorAll('input')].map((x) => x.checked);
      ctx.emit('teach_back', { exercise_id: p.exercise_id, words: area.value.trim() ? area.value.trim().split(/\s+/).length : 0, checklist: met, target });
      chosen.textContent = `Next time: ${target.toLowerCase()}. One target at a time is enough.`;
      ctx.markDone();
    }, { 'aria-pressed': String(previous === target) })));
    const example = h('div', { class: 'as-solution', hidden: true },
      h('p', { class: 'as-coach-label', text: 'One way to say it (yours can be better)' }), h('p', { class: 'as-teach-example', text: p.example }));
    const reveal = btn('Hear one way to say it', 'as-btn as-btn-text', () => { example.hidden = false; reveal.hidden = true; });
    return h('div', { class: 'as-teach' },
      kicker('Teach Pikachu · optional · 1 minute'),
      h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
      h('p', { class: 'as-lede', text: p.prompt }),
      h('div', { class: 'as-teach-timerrow' }, timerBtn, timerOut),
      area, stats, tips,
      h('p', { class: 'as-checklist-title', text: 'Did your explanation…' }), checks,
      h('p', { class: 'as-checklist-title', text: 'Choose one thing to improve next time' }), targetGroup, chosen,
      reveal, example,
      h('p', { class: 'as-honesty', text: 'Your explanation stays in this lesson. Academy saves only your chosen practice goal. Your accent is welcome here.' }));
  };

  /* ---------- Router lab ---------- */
  components['router-lab'] = (p, ctx) => {
    const facts = Object.fromEntries(p.facts.map((f) => [f.key, false]));
    let swapped = false;
    let current = null;
    const destById = Object.fromEntries(p.destinations.map((d) => [d.id, d]));

    const reqButtons = p.requests.map((r) => btn(r.text, 'as-chip as-req', () => pick(r), { 'aria-pressed': 'false', 'data-req': r.id }));
    const toggles = p.facts.map((f) => {
      const input = h('input', { type: 'checkbox', role: 'switch', id: `rl-${f.key}`, 'data-fact': f.key });
      input.addEventListener('change', () => { facts[f.key] = input.checked; current = null; syncReq(); evaluate(); });
      return { f, input, row: h('label', { class: 'as-switch', for: `rl-${f.key}` }, input, h('span', { class: 'as-switch-track', 'aria-hidden': 'true' }), h('span', { class: 'as-switch-text' }, h('strong', { text: f.label }), h('small', { text: f.hint }))) };
    });
    const swapInput = h('input', { type: 'checkbox', role: 'switch', id: 'rl-swap' });
    swapInput.addEventListener('change', () => { swapped = swapInput.checked; evaluate(); });
    const ruleList = h('ol', { class: 'as-rules', 'aria-label': 'Router rules, checked from top to bottom' });
    const destGrid = h('div', { class: 'as-dests' });
    const outcome = h('p', { class: 'as-outcome', 'aria-live': 'polite' });
    const warning = h('p', { class: 'as-swap-warning', hidden: true, role: 'note', text: p.swap_lesson });

    const destCards = p.destinations.map((d) => {
      const card = h('div', { class: 'as-dest', 'data-dest': d.id },
        h('strong', { text: d.name }), h('small', { text: d.note }),
        h('ul', { class: 'as-tradeoffs' },
          h('li', null, h('span', { text: 'Speed' }), d.speed),
          h('li', null, h('span', { text: 'Cost' }), d.cost),
          h('li', { class: d.privacy === 'leaves the Mac' ? 'is-leaves' : '' }, h('span', { text: 'Privacy' }), d.privacy)));
      destGrid.append(card);
      return card;
    });

    function orderedRules() {
      const rules = p.rules.slice();
      if (swapped) {
        const i = rules.findIndex((r) => r.when === 'private');
        const j = rules.findIndex((r) => r.when === 'complex');
        [rules[i], rules[j]] = [rules[j], rules[i]];
      }
      return rules;
    }
    function resolve(rule) {
      if (rule.dest === 'local') return facts.complex ? 'local-strong' : 'local-fast';
      if (rule.dest === 'cloud') return 'cloud-strong';
      if (rule.dest === 'fast') return 'local-fast';
      return rule.dest;
    }
    function syncReq() {
      reqButtons.forEach((b) => b.setAttribute('aria-pressed', String(!!current && b.dataset.req === current.id)));
      toggles.forEach(({ f, input }) => { input.checked = facts[f.key]; });
    }
    function pick(r) { current = r; Object.assign(facts, r.facts); syncReq(); evaluate(); ctx.markDone(); }
    function evaluate() {
      ruleList.textContent = '';
      let fired = null;
      orderedRules().forEach((rule, i) => {
        let state;
        if (fired) state = 'unreached';
        else if (rule.when === null || facts[rule.when]) { state = 'match'; fired = rule; }
        else state = 'skip';
        const badge = { match: 'matches → stop here', skip: 'no → next rule', unreached: 'not checked' }[state];
        ruleList.append(h('li', { class: `as-rule is-${state}` },
          h('span', { class: 'as-rule-n', 'aria-hidden': 'true', text: String(i + 1) }),
          h('span', { class: 'as-rule-test', text: rule.test }),
          h('span', { class: 'as-rule-badge', text: badge })));
      });
      const destId = resolve(fired);
      destCards.forEach((c) => c.classList.toggle('is-chosen', c.dataset.dest === destId));
      const d = destById[destId];
      const what = current ? `“${current.text}”` : 'This request';
      outcome.textContent = `${what} → ${d.name}. ${fired.when ? `The rule “${fired.test}” matched first.` : 'No safety or difficulty rule matched, so it takes the default.'}`;
      warning.hidden = !(swapped && facts.private && facts.complex && !facts.action);
    }
    const lab = h('div', { class: 'as-lab as-router' },
      kicker('Interactive'),
      h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
      h('p', { class: 'as-lede', text: p.instructions }),
      h('div', { class: 'as-router-grid' },
        h('div', { class: 'as-router-input' },
          h('p', { class: 'as-mini-title', text: '1 · A request arrives' }),
          h('div', { class: 'as-chips', role: 'group', 'aria-label': 'Example requests' }, reqButtons),
          h('p', { class: 'as-mini-title', text: 'Its facts' }),
          h('div', { class: 'as-switches' }, toggles.map((t) => t.row))),
        h('div', { class: 'as-router-rules' },
          h('p', { class: 'as-mini-title', text: '2 · Rules, top to bottom' }),
          ruleList,
          h('label', { class: 'as-switch as-switch-swap', for: 'rl-swap' }, swapInput, h('span', { class: 'as-switch-track', 'aria-hidden': 'true' }),
            h('span', { class: 'as-switch-text' }, h('strong', { text: 'Experiment: check difficulty before privacy' }), h('small', { text: 'Swaps rules 2 and 3' }))),
          warning)),
      h('p', { class: 'as-mini-title', text: '3 · Where it goes' }),
      outcome, destGrid);
    pick(p.requests[2]);
    return lab;
  };

  /* ---------- JSON lab ---------- */
  function jsonType(v) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    return typeof v === 'object' ? 'object' : (typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string');
  }
  function pyAccess(name, path) { return name + path.map((k) => (typeof k === 'number' ? `[${k}]` : `["${k}"]`)).join(''); }
  function pyValue(v) {
    if (v === null) return 'None';
    if (v === true) return 'True';
    if (v === false) return 'False';
    if (typeof v === 'string') return `'${v}'`;
    if (Array.isArray(v)) return `[${v.map(pyValue).join(', ')}]`;
    if (typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `'${k}': ${pyValue(x)}`).join(', ')}}`;
    return String(v);
  }
  function renderTree(value, onPick, path, depth) {
    path = path || []; depth = depth || 0;
    const t = jsonType(value);
    const pad = '  '.repeat(depth);
    if (t === 'object' || t === 'array') {
      const entries = t === 'object' ? Object.entries(value) : value.map((v, i) => [i, v]);
      const open = t === 'object' ? '{' : '[';
      const close = t === 'object' ? '}' : ']';
      const frag = h('span', null);
      frag.append(h('span', { class: 'as-tok-punc', text: open }));
      if (!entries.length) { frag.append(h('span', { class: 'as-tok-punc', text: close })); return frag; }
      frag.append('\n');
      entries.forEach(([k, v], i) => {
        frag.append(pad + '  ');
        if (t === 'object') frag.append(h('span', { class: 'as-tok-key', text: JSON.stringify(k) }), h('span', { class: 'as-tok-punc', text: ': ' }));
        const vt = jsonType(v);
        if (vt === 'object' || vt === 'array') {
          const wrap = h('span', { class: 'as-tok-group' });
          const label = t === 'object' ? JSON.stringify(k) : `item ${k}`;
          wrap.append(h('button', { type: 'button', class: 'as-tok-open', 'data-type': vt, 'aria-label': `${label}: ${vt}`, onclick: () => onPick(path.concat(k), v) }, vt === 'object' ? '{…}' : '[…]'), ' ');
          wrap.append(renderTree(v, onPick, path.concat(k), depth + 1));
          frag.append(wrap);
        } else {
          frag.append(h('button', { type: 'button', class: `as-tok-val as-type-${vt}`, 'data-type': vt, onclick: () => onPick(path.concat(k), v) }, JSON.stringify(v)));
        }
        if (i < entries.length - 1) frag.append(h('span', { class: 'as-tok-punc', text: ',' }));
        frag.append('\n');
      });
      frag.append(pad, h('span', { class: 'as-tok-punc', text: close }));
      return frag;
    }
    return h('span', { text: JSON.stringify(value) });
  }

  components['json-lab'] = (p, ctx) => {
    const sample = JSON.parse(p.sample);
    const tabs = [['explore', 'Explore'], ['bugs', 'Spot the bug'], ['edit', 'Edit']];
    const panels = {};
    const tabButtons = tabs.map(([id, label]) => {
      const b = h('button', { type: 'button', role: 'tab', id: `jl-tab-${id}`, 'aria-controls': `jl-panel-${id}`, 'aria-selected': 'false', class: 'as-tab', tabindex: '-1' }, label);
      b.addEventListener('click', () => select(id));
      b.addEventListener('keydown', (e) => {
        const i = tabs.findIndex((t) => t[0] === id);
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length][0];
          select(n); tabButtons[tabs.findIndex((t) => t[0] === n)].focus();
        }
      });
      return b;
    });
    function select(id) {
      tabs.forEach(([t], i) => {
        const on = t === id;
        tabButtons[i].setAttribute('aria-selected', String(on));
        tabButtons[i].tabIndex = on ? 0 : -1;
        panels[t].hidden = !on;
      });
    }

    /* Explore */
    const inspector = h('div', { class: 'as-inspector', 'aria-live': 'polite' },
      h('p', { class: 'as-note', text: 'Tap a value in the JSON to inspect it.' }));
    let picked = 0;
    const treeBox = h('pre', { class: 'as-code as-json-tree' });
    treeBox.append(renderTree(sample, (path, v) => {
      treeBox.querySelectorAll('.is-picked').forEach((n) => n.classList.remove('is-picked'));
      const target = document.activeElement;
      if (target && treeBox.contains(target)) target.classList.add('is-picked');
      const t = jsonType(v);
      inspector.textContent = '';
      inspector.append(
        h('dl', { class: 'as-vars' },
          h('div', null, h('dt', { text: 'Type' }), h('dd', null, h('span', { class: `as-type-pill as-type-${t}`, text: t }))),
          h('div', null, h('dt', { text: 'Path' }), h('dd', { text: path.join(' → ') })),
          h('div', null, h('dt', { text: 'In Python' }), h('dd', null, h('code', { text: pyAccess(p.sample_name, path) }))),
          h('div', null, h('dt', { text: 'Python value' }), h('dd', null, h('code', { text: pyValue(v) })))),
        t === 'null' ? h('p', { class: 'as-note', text: 'null means “no value”. Python reads it as None.' }) :
          t === 'boolean' ? h('p', { class: 'as-note', text: 'JSON writes true/false in lowercase. Python reads them as True/False.' }) :
            path.includes('due') ? h('p', { class: 'as-note', text: 'JSON has no date type. This is a string in the ISO 8601 format that programs agree to read as a time.' }) :
              typeof path[path.length - 1] === 'number' ? h('p', { class: 'as-note', text: `Arrays count from 0, so this is position ${path[path.length - 1]}.` }) : null);
      picked += 1;
      if (picked >= 2) ctx.markDone();
    }));
    panels.explore = h('div', { role: 'tabpanel', id: 'jl-panel-explore', 'aria-labelledby': 'jl-tab-explore', class: 'as-json-explore' },
      h('div', { class: 'as-json-grid' }, treeBox, inspector),
      h('ul', { class: 'as-legend', 'aria-label': 'Colour key' }, ['string', 'number', 'boolean', 'null'].map((t) => h('li', null, h('span', { class: `as-type-pill as-type-${t}`, text: t })))));

    /* Spot the bug — validated by the browser's real JSON parser */
    const bugList = h('ol', { class: 'as-bugs' });
    p.bugs.forEach((bug) => {
      const result = h('div', { class: 'as-bug-result', 'aria-live': 'polite' });
      const choose = (guessValid) => {
        let parsedOk = true; let msg = '';
        try { JSON.parse(bug.text); } catch (e) { parsedOk = false; msg = e.message; }
        const right = guessValid === parsedOk;
        result.textContent = '';
        result.append(
          h('p', { class: 'as-bug-verdict ' + (right ? 'is-correct' : 'is-wrong'), text: (right ? 'You called it. ' : 'Not this one. ') + (parsedOk ? 'It parses.' : 'It is broken.') }),
          parsedOk ? null : h('p', { class: 'as-parser-says' }, h('span', { text: 'Real parser says: ' }), h('code', { text: msg })),
          bug.misconception ? h('p', { text: `The trap: ${ctx.pack.misconceptions[bug.misconception]}.` }) : h('p', { text: bug.why }),
          bug.fix ? h('p', { class: 'as-bug-fix' }, h('span', { text: 'Fixed: ' }), h('code', { text: bug.fix })) : null);
        ctx.emit('answer', { exercise_id: `${ctx.lessonId}-bug-${bug.id}`, choice: guessValid ? 'valid' : 'broken', correct: right, misconception: right ? null : (bug.misconception || null), kind: 'lab' });
        item.querySelectorAll('.as-bug-guess button').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.guess === String(guessValid))); });
        item.classList.add('is-answered');
        if (bugList.querySelectorAll('.is-answered').length >= 3) ctx.markDone();
      };
      const item = h('li', { class: 'as-bug' },
        h('p', { class: 'as-bug-label', text: bug.label }),
        codeBlock(bug.text, 'as-code-inline'),
        h('div', { class: 'as-bug-guess', role: 'group', 'aria-label': `Is “${bug.label}” valid JSON?` },
          btn('Valid', 'as-chip', () => choose(true), { 'data-guess': 'true', 'aria-pressed': 'false' }),
          btn('Broken', 'as-chip', () => choose(false), { 'data-guess': 'false', 'aria-pressed': 'false' })),
        result);
      bugList.append(item);
    });
    panels.bugs = h('div', { role: 'tabpanel', id: 'jl-panel-bugs', 'aria-labelledby': 'jl-tab-bugs', hidden: true },
      h('p', { class: 'as-note', text: 'Predict first, then the browser’s built-in JSON parser checks it for real.' }), bugList);

    /* Edit — live validation */
    const editor = h('textarea', { class: 'as-editor', rows: '11', spellcheck: 'false', 'aria-label': 'Edit the reminder JSON' });
    editor.value = p.sample;
    const editStatus = h('p', { class: 'as-parse-note is-ok', 'aria-live': 'polite', text: 'Valid JSON. Try breaking it: delete a quote or add a comma before }.' });
    const editTree = h('pre', { class: 'as-code as-json-tree as-json-readonly' });
    function validate() {
      try {
        const v = JSON.parse(editor.value);
        editStatus.textContent = `Valid JSON · ${jsonType(v)} with ${Array.isArray(v) ? v.length + ' items' : (v && typeof v === 'object' ? Object.keys(v).length + ' keys' : 'one value')}.`;
        editStatus.className = 'as-parse-note is-ok';
        editTree.textContent = ''; editTree.append(renderTree(v, () => {}));
        editTree.querySelectorAll('button').forEach((b) => { b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); });
      } catch (e) {
        editStatus.textContent = `Not valid JSON. The parser says: ${e.message}`;
        editStatus.className = 'as-parse-note is-bad';
      }
    }
    let t0 = 0;
    editor.addEventListener('input', () => { clearTimeout(t0); t0 = setTimeout(validate, 140); });
    validate();
    panels.edit = h('div', { role: 'tabpanel', id: 'jl-panel-edit', 'aria-labelledby': 'jl-tab-edit', hidden: true },
      h('div', { class: 'as-json-grid' }, h('div', null, editor, editStatus), editTree),
      btn('Reset the example', 'as-btn as-btn-text', () => { editor.value = p.sample; validate(); }));

    const root = h('div', { class: 'as-lab as-json-lab' },
      kicker('Interactive'),
      h('h2', { class: 'as-step-title', tabindex: '-1', text: p.title }),
      h('p', { class: 'as-lede', text: p.instructions }),
      h('div', { class: 'as-tabs', role: 'tablist', 'aria-label': 'JSON lab modes' }, tabButtons),
      panels.explore, panels.bugs, panels.edit);
    select('explore');
    return root;
  };

  /* ---------- lesson shell ---------- */
  function mount(container, pack, lessonId, options) {
    options = options || {};
    const lesson = pack.lessons.find((l) => l.lesson_id === lessonId);
    if (!lesson) throw new Error(`Unknown lesson ${lessonId}`);
    for (const s of lesson.steps) if (!Object.hasOwn(components, s.renderer)) throw new Error(`Renderer not allowlisted: ${s.renderer}`);
    const key = storeKey(pack, lessonId);
    const managed = typeof options.onSave === 'function';
    const record = options.record || {};
    const saved = managed ? record?.resume : options.state || loadState(key);
    const bookmarks = {...record?.bookmarks};
    const st = {step: 0, viewed: [],
      done: lesson.steps.filter(step => record.answers?.[step.params.exercise_id]?.correct ||
        record.teach?.[step.params.exercise_id]).map(step => step.id),
      skipped: Object.keys(record.skipped || {}),
      later: lesson.steps.filter(step => record.reviews?.[step.params.exercise_id]).map(step => step.id)};
    const restorable = saved && lesson.steps.some((s) => s.id === saved.step_id);
    const emit = (type, detail) => {
      const ev = Object.assign({ type, pack_id: pack.pack_id, revision: pack.revision, lesson_id: lessonId, at: new Date().toISOString() }, detail);
      if (typeof options.onEvent === 'function') options.onEvent(ev);
      container.dispatchEvent(new CustomEvent('academy-studio', { detail: ev, bubbles: true }));
    };
    const persist = () => {
      if (!managed) saveState(key, { step_id: lesson.steps[st.step].id, viewed: st.viewed, done: st.done, skipped: st.skipped, later: st.later });
    };
    async function save(operation) {
      try {
        const result = await options.onSave?.(operation);
        if (result?.saved !== true) return null;
        if (operation.type === 'bookmark') bookmarks[operation.bookmark_id] = true;
        if (operation.type === 'rating') (record.ratings ||= {})[operation.card_id] = {rating: operation.rating};
        if (operation.type === 'teach_back') (record.teach ||= {})[operation.exercise_id] = {target: operation.target};
        return result;
      } catch (error) { return null; }
    }
    const add = (list, id) => { if (!list.includes(id)) list.push(id); };
    const remove = (list, id) => { const i = list.indexOf(id); if (i >= 0) list.splice(i, 1); };

    container.textContent = '';
    container.classList.add('as-lesson');
    const header = h('header', { class: 'as-head' },
      h('p', { class: 'as-meta' },
        h('span', { class: 'as-depth-badge', text: lesson.depth === 'essential' ? 'Essential' : lesson.depth }),
        h('span', { text: `About ${lesson.minutes} min` }),
        h('span', { class: 'as-project-chip', text: lesson.project })),
      h('h1', { class: 'as-title', text: lesson.title }),
      h('p', { class: 'as-summary', text: lesson.summary }),
      lesson.connects ? h('dl', { class: 'as-connects' },
        h('div', null, h('dt', { text: 'Builds on' }), h('dd', { text: lesson.connects.builds_on })),
        h('div', null, h('dt', { text: 'Leads to' }), h('dd', { text: lesson.connects.leads_to }))) : null);
    const rail = h('ol', { class: 'as-rail', 'aria-label': 'Lesson steps' });
    const railButtons = lesson.steps.map((s, i) => {
      const b = h('button', { type: 'button', class: 'as-rail-step', onclick: () => go(i) },
        h('span', { class: 'as-rail-dot', 'aria-hidden': 'true' }), h('span', { class: 'as-rail-label', text: s.label }));
      rail.append(h('li', null, b));
      return b;
    });
    const stage = h('section', { class: 'as-stage', 'aria-live': 'off' });
    const back = btn('Back', 'as-btn as-btn-quiet', () => go(st.step - 1));
    const skip = btn('Skip for now', 'as-btn as-btn-text', async () => {
      const id = lesson.steps[st.step].id;
      if (!st.done.includes(id)) {
        if (managed) {
          const revision = pageRevision;
          skip.disabled = true;
          const receipt = await save({type: 'skip', step_id: id});
          skip.disabled = false;
          if (revision !== pageRevision) return;
          if (!receipt) { resumeStatus.textContent = 'Could not save this skip. Try again or use Next.'; return; }
        }
        add(st.skipped, id);
        emit('skip', { step_id: id });
      }
      advance();
    });
    const next = btn('Next', 'as-btn as-btn-primary', () => advance());
    const nav = h('nav', { class: 'as-nav', 'aria-label': 'Lesson navigation' }, back, h('span', { class: 'as-nav-spacer' }), skip, next);
    const resume = h('div', { class: 'as-resume', hidden: true });
    const resumeStatus = liveRegion('as-resume-status');
    container.append(header, resume, rail, stage, nav, resumeStatus);
    let resumeAttempt = 0;
    let pageRevision = 0;

    async function savePosition(stepId) {
      const attempt = ++resumeAttempt;
      resumeStatus.replaceChildren();
      const receipt = await save({type: 'resume', step_id: stepId});
      if (!receipt && attempt === resumeAttempt) {
        resumeStatus.append('Could not save your place. ',
          btn('Retry saving your place', 'as-btn as-btn-quiet', () => savePosition(stepId)));
      }
    }

    function advance() {
      const id = lesson.steps[st.step].id;
      add(st.viewed, id);
      if (st.step >= lesson.steps.length - 1) return finish();
      go(st.step + 1);
    }
    function ctxFor(step) {
      const revision = pageRevision;
      return {
        pack, lessonId, emit, save, managed, record, stepId: step.id, bookmarked: Object.hasOwn(bookmarks, step.id),
        active: () => revision === pageRevision && container.contains(stage),
        markDone: () => { add(st.done, step.id); remove(st.skipped, step.id); paintRail(); persist(); },
        markReviewLater: () => { add(st.later, step.id); persist(); },
        next: () => advance()
      };
    }
    function paintRail() {
      railButtons.forEach((b, i) => {
        const id = lesson.steps[i].id;
        b.classList.toggle('is-current', i === st.step);
        b.classList.toggle('is-done', st.done.includes(id) || (st.viewed.includes(id) && !st.skipped.includes(id)));
        b.classList.toggle('is-skipped', st.skipped.includes(id));
        if (i === st.step) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
        const state = st.skipped.includes(id) ? ', skipped' : (st.done.includes(id) ? ', done' : '');
        b.setAttribute('aria-label', `Step ${i + 1} of ${lesson.steps.length}: ${lesson.steps[i].label}${state}`);
      });
    }
    function go(i, opts) {
      if (i < 0 || i >= lesson.steps.length) return;
      pageRevision++;
      st.step = i;
      const step = lesson.steps[i];
      stage.textContent = '';
      stage.dataset.renderer = step.renderer;
      stage.append(components[step.renderer](step.params, ctxFor(step)));
      back.disabled = i === 0;
      next.textContent = i === lesson.steps.length - 1 ? 'Finish lesson' : 'Next';
      skip.hidden = false;
      next.disabled = false;
      paintRail();
      if (!opts?.preview) {
        resume.hidden = true;
        persist();
        if (managed) void savePosition(step.id);
        emit('step_view', { step_id: step.id });
      }
      if (!(opts && opts.noFocus)) {
        const title = stage.querySelector('.as-step-title');
        if (title) title.focus({ preventScroll: true });
        const top = container.getBoundingClientRect().top + window.scrollY - 12;
        if (window.scrollY > top) window.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
    }
    async function finish() {
      if (managed) {
        const revision = pageRevision;
        next.disabled = true;
        const receipt = await save({type: 'complete'});
        if (revision !== pageRevision) return;
        if (!receipt) {
          resumeStatus.textContent = 'Could not save completion. Try Finish lesson again.';
          next.disabled = false;
          return;
        }
      }
      pageRevision++;
      emit('complete', { skipped: st.skipped.slice(), review_later: st.later.slice() });
      stage.textContent = '';
      stage.dataset.renderer = 'summary';
      const skipped = lesson.steps.filter((s) => st.skipped.includes(s.id));
      stage.append(h('div', { class: 'as-summary-card' },
        kicker('Lesson finished'),
        h('h2', { class: 'as-step-title', tabindex: '-1', text: 'Nice work. Here’s where you are.' }),
        h('ul', { class: 'as-summary-list' },
          h('li', { text: `${st.done.length} of ${lesson.steps.length} steps worked through` }),
          managed && st.later.length ? h('li', { text: `${st.later.length} review choice${st.later.length > 1 ? 's' : ''} saved on this device` }) : null),
        skipped.length ? h('div', { class: 'as-skipped' },
          h('p', { class: 'as-mini-title', text: 'Skipped for now — still here when you want them' }),
          h('ul', null, skipped.map((s) => h('li', null, btn(`Return to ${s.label}`, 'as-btn as-btn-text', () => go(lesson.steps.indexOf(s))))))) : null,
        h('div', { class: 'as-transfer-actions' },
          btn('Revisit from the start', 'as-btn as-btn-quiet', () => go(0)))));
      railButtons.forEach((b) => b.classList.remove('is-current'));
      next.disabled = true; skip.hidden = true; back.disabled = false;
      st.step = lesson.steps.length;
      stage.querySelector('.as-step-title').focus({ preventScroll: true });
    }

    if (restorable) {
      if (!managed) Object.assign(st, { viewed: saved.viewed || [], done: saved.done || [], skipped: saved.skipped || [], later: saved.later || [] });
      const idx = lesson.steps.findIndex((s) => s.id === saved.step_id);
      go(0, { noFocus: true, preview: idx > 0 });
      if (idx > 0) {
        resume.hidden = false;
        resume.append(h('p', null, 'Welcome back. You stopped at ', h('strong', { text: lesson.steps[idx].label }), '.'),
          h('div', { class: 'as-resume-actions' },
            btn('Continue there', 'as-btn as-btn-primary', () => { resume.hidden = true; go(idx); }),
            btn('Start from the beginning', 'as-btn as-btn-text', () => { resume.hidden = true; go(0); })));
      }
    } else {
      go(0, { noFocus: true });
    }
    return { go, lesson, state: st };
  }

  root.PikachuAcademyStudio = Object.freeze({ mount, components: Object.freeze(Object.keys(components)) });
})(typeof window !== 'undefined' ? window : globalThis);
