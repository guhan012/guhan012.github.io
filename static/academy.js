/**
 * academy.js — Pikachu Academy V2 frontend IIFE module.
 *
 * Registers as globalThis.PikachuAcademyV2.
 * Activated via data-workspace="academy-v2" in modules dialog.
 *
 * Features:
 *   - World map (5 worlds)
 *   - Adaptive diagnostic (12 questions)
 *   - Lesson engine (MC, arrange, fill, explain, simulation exercises)
 *   - Adaptive misconception detection + teaching mode switcher
 *   - XP system + achievement toasts
 *   - Profile / streak view
 *   - Resource library
 *   - 5 interactive playground simulations
 *   - Persistent state via API (preview_server.py academy-v2 routes)
 *   - Companion character
 */
(function () {
  'use strict';

  // =========================================================================
  // Constants
  // =========================================================================
  const API_BASE = '/api/jarvis/academy-v2';
  const WORLD_COLORS = ['#10b981', '#8b5cf6', '#0ea5e9', '#f59e0b', '#ef4444'];
  const TEACHING_MODES = [
    { key: 'simpler',   label: 'Explain more simply' },
    { key: 'visual',    label: 'Show me visually'    },
    { key: 'example',   label: 'Give an example'     },
    { key: 'hint',      label: 'Give a hint'         },
  ];

  const COMPANION_MESSAGES = [
    "You're making great progress! 🌟",
    "Every correct answer builds your mental model.",
    "Stuck? Try the 'Explain more simply' button.",
    "Learning is non-linear — confusion is part of it.",
    "You just earned XP. That's real progress!",
    "Take a moment to think before choosing.",
    "The best way to learn is to get things wrong and understand why.",
  ];

  const RESOURCE_LIBRARY = [
    { title: 'Microsoft Generative AI for Beginners', url: 'https://github.com/microsoft/generative-ai-for-beginners', type: 'Free Course (21 lessons)', tags: ['beginner', 'genai'] },
    { title: "Karpathy — Neural Networks: Zero to Hero", url: 'https://www.youtube.com/playlist?list=PLAqhIrjkxbuWI23v9cThsA9GvCAUhRvKZ', type: 'Video Series', tags: ['intermediate', 'neural-nets'] },
    { title: 'Karpathy — Let\'s Build GPT from Scratch', url: 'https://www.youtube.com/watch?v=kCc8FmEb1nY', type: 'Video (2h)', tags: ['intermediate', 'transformers'] },
    { title: 'HuggingFace LLM Course', url: 'https://huggingface.co/learn/llm-course', type: 'Free Course', tags: ['intermediate', 'llms'] },
    { title: 'HuggingFace Agents Course', url: 'https://huggingface.co/learn/agents-course', type: 'Free Course', tags: ['advanced', 'agents'] },
    { title: 'Made With ML (Goku Mohandas)', url: 'https://madewithml.com', type: 'Free Course', tags: ['intermediate', 'production'] },
    { title: 'Awesome LLM Apps', url: 'https://github.com/Shubhamsaboo/awesome-llm-apps', type: 'GitHub (examples)', tags: ['advanced', 'rag', 'agents'] },
    { title: 'Attention Is All You Need (Transformer paper)', url: 'https://arxiv.org/abs/1706.03762', type: 'Research Paper', tags: ['advanced', 'transformers'] },
  ];

  // =========================================================================
  // State
  // =========================================================================
  let _state = {
    screen: 'map',       // 'map' | 'diagnostic' | 'lesson' | 'profile' | 'library'
    profile: null,
    worldMap: null,
    diagnostic: { step: 0, answers: [], questions: [] },
    lesson: { data: null, exerciseIndex: 0, attempts: {}, completed: false },
    companion: { visible: false },
  };

  // =========================================================================
  // DOM Helpers
  // =========================================================================
  function el(id) { return document.getElementById(id); }
  function qs(sel, root) { return (root || document).querySelector(sel); }
  function qsa(sel, root) { return [...(root || document).querySelectorAll(sel)]; }
  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) Object.entries(attrs).forEach(([k, v]) => {
      if (k === 'className') node.className = v;
      else if (k === 'style') Object.assign(node.style, v);
      else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, v);
    });
    children.flat(99).forEach(c => {
      if (c == null) return;
      node.append(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }
  function svg(tag, attrs, ...children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) Object.entries(attrs).forEach(([k, v]) => {
      if (k === 'className') node.setAttribute('class', v);
      else node.setAttribute(k, v);
    });
    children.flat(99).forEach(c => {
      if (c == null) return;
      node.append(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  // =========================================================================
  // API & Session Security
  // =========================================================================
  let _csrf = '';
  async function ensureCsrf() {
    if (_csrf) return _csrf;
    try {
      const r = await fetch('/api/jarvis/bootstrap', { credentials: 'same-origin', cache: 'no-store' });
      const d = await r.json();
      _csrf = d.csrf || '';
    } catch {}
    return _csrf;
  }

  async function api(method, path, body) {
    if (globalThis.ACADEMY_OFFLINE_MODE && globalThis.PikachuAcademyOffline) {
      await globalThis.PikachuAcademyOffline.ready;
      return globalThis.PikachuAcademyOffline.request(method, path, body);
    }
    const csrf = await ensureCsrf();
    const headers = { 'Content-Type': 'application/json' };
    if (csrf) headers['X-Pikachu-Token'] = csrf;
    const opts = { method, credentials: 'same-origin', headers };
    if (body) opts.body = JSON.stringify(body);
    try {
      const r = await fetch(API_BASE + path, opts);
      return await r.json();
    } catch (e) {
      return { error: 'network_error', message: String(e) };
    }
  }

  async function loadProfile() {
    const data = await api('GET', '');
    _state.profile = data.profile || {};
    _state.worldMap = data.worlds || [];
    return data;
  }

  // =========================================================================
  // Toast Notifications
  // =========================================================================
  function showToast(icon, message, xp) {
    const existing = qs('.ach-toast');
    if (existing) existing.remove();
    const toast = h('div', { className: 'ach-toast' },
      h('span', { className: 'ach-toast-icon' }, icon),
      h('div', {},
        h('div', {}, message),
        xp ? h('div', { className: 'ach-toast-xp' }, `+${xp} XP`) : null,
      )
    );
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 4000);
  }

  // =========================================================================
  // Companion
  // =========================================================================
  function renderCompanion() {
    const existing = qs('.ach-companion');
    if (existing) existing.remove();
    const bubble = h('div', { className: 'ach-companion-bubble',
      style: { display: 'none' } }, randomCompanionMessage());
    const comp = h('div', {
      className: 'ach-companion',
      onClick: () => {
        const vis = bubble.style.display === 'none';
        bubble.style.display = vis ? 'block' : 'none';
        bubble.textContent = randomCompanionMessage();
      }
    }, '⚡');
    document.body.appendChild(bubble);
    document.body.appendChild(comp);
  }

  function randomCompanionMessage() {
    return COMPANION_MESSAGES[Math.floor(Math.random() * COMPANION_MESSAGES.length)];
  }

  // =========================================================================
  // Header
  // =========================================================================
  function renderHeader() {
    const p = _state.profile || {};
    const xp = p.total_xp || 0;
    const streak = p.streak_days || 0;
    const offlineBadge = el('academy-progress-badge');
    if (offlineBadge) {
      offlineBadge.textContent = `${xp} XP · 🔥 ${streak}`;
      offlineBadge.setAttribute('aria-label', `${xp} experience points, ${streak} day streak`);
    }
    const headerEl = qs('.academy-header-stats');
    if (!headerEl) return;
    headerEl.innerHTML = '';
    headerEl.appendChild(
      h('div', { className: 'academy-xp-bar' },
        '⚡ ', h('span', { className: 'xp-val' }, `${xp} XP`)
      )
    );
    headerEl.appendChild(
      h('div', { className: 'academy-streak' }, `🔥 ${streak}`)
    );
  }

  // =========================================================================
  // Screen Management
  // =========================================================================
  function showScreen(name) {
    _state.screen = name;
    qsa('.ach-screen').forEach(s => s.classList.remove('active'));
    const target = qs(`.ach-screen[data-screen="${name}"]`);
    if (target) target.classList.add('active');
    qsa('.academy-nav-btn').forEach(b => b.classList.toggle('active', b.dataset.screen === name));
  }

  // =========================================================================
  // World Map Screen
  // =========================================================================
  function renderWorldMap() {
    const container = qs('.ach-world-map');
    if (!container) return;
    container.innerHTML = '';
    const worlds = _state.worldMap || [];
    worlds.forEach((w, i) => {
      const color = WORLD_COLORS[i] || '#dfb751';
      const lessonCount = w.lesson_count || 0;
      const completedLessonCount = Math.min(w.completed_lesson_count || 0, lessonCount);
      const progress = lessonCount ? Math.round((completedLessonCount / lessonCount) * 100) : 0;
      const complete = lessonCount > 0 && completedLessonCount === lessonCount;
      const card = h('button', {
        type: 'button',
        className: `ach-world-card${w.unlocked ? '' : ' locked'}${complete ? ' complete' : ''}`,
        style: { '--world-color': color },
        'aria-label': `${w.title}: ${completedLessonCount} of ${lessonCount} lessons complete${w.unlocked ? '' : ', locked'}`,
        ...(w.unlocked ? {} : { disabled: '' }),
        onClick: w.unlocked ? () => onWorldSelect(w) : null,
      },
        h('div', { className: 'ach-world-emoji' }, w.emoji || '🌐'),
        h('div', { className: 'ach-world-name', style: { color } }, w.title),
        h('div', { className: 'ach-world-desc' }, w.description || ''),
        h('div', { className: 'ach-world-progress-label' },
          `${completedLessonCount} of ${lessonCount} lessons`,
          complete ? h('span', { className: 'ach-world-complete-badge' }, '✓ Complete') : null
        ),
        h('div', {
          className: 'ach-world-progress',
          role: 'progressbar',
          'aria-label': `${w.title} lesson progress`,
          'aria-valuemin': '0',
          'aria-valuemax': String(lessonCount),
          'aria-valuenow': String(completedLessonCount),
        },
          h('div', {
            className: 'ach-world-progress-fill',
            style: { width: `${progress}%` },
          })
        ),
        !w.unlocked ? h('div', { className: 'ach-world-locked-badge' }, '🔒 Locked') : null,
      );
      container.appendChild(card);
    });
  }

  async function onWorldSelect(world) {
    const lessonId = world.next_lesson_id || `w${world.world}l1`;
    await loadLesson(lessonId);
    showScreen('lesson');
  }

  // =========================================================================
  // Diagnostic Screen
  // =========================================================================
  async function startDiagnostic() {
    const data = await api('GET', '/diagnostic');
    _state.diagnostic = {
      step: 0,
      answers: [],
      questions: data.questions || [],
    };
    renderDiagnosticStep();
    showScreen('diagnostic');
  }

  function renderDiagnosticStep() {
    const container = qs('.ach-diagnostic-body');
    if (!container) return;
    container.innerHTML = '';
    const { step, questions } = _state.diagnostic;
    const q = questions[step];

    if (!q) { submitDiagnostic(); return; }

    const pct = (step / questions.length) * 100;
    container.appendChild(
      h('div', { className: 'ach-progress-bar' },
        h('div', { className: 'ach-progress-fill', style: { width: `${pct}%` } })
      )
    );
    container.appendChild(
      h('div', { className: 'ach-diagnostic-question' },
        h('div', { className: 'q-num' }, `Question ${step + 1} of ${questions.length}`),
        h('div', { className: 'q-text' }, q.question),
        h('div', { className: 'ach-options' },
          ...Object.entries(q.options || {}).map(([key, text]) =>
            h('button', {
              className: 'ach-option',
              onClick: () => onDiagnosticAnswer(key),
            },
              h('span', { className: 'ach-option-key' }, key),
              h('span', {}, text)
            )
          )
        )
      )
    );
  }

  function onDiagnosticAnswer(key) {
    const { step, questions } = _state.diagnostic;
    const q = questions[step];
    _state.diagnostic.answers.push({ question_id: q.id, answer: key });
    _state.diagnostic.step = step + 1;
    if (_state.diagnostic.step >= questions.length) {
      submitDiagnostic();
    } else {
      renderDiagnosticStep();
    }
  }

  async function submitDiagnostic() {
    const container = qs('.ach-diagnostic-body');
    if (container) {
      container.innerHTML = '<div style="text-align:center;padding:32px;color:#8b9ab0">Analysing your answers…</div>';
    }
    const result = await api('POST', '/diagnostic', { answers: _state.diagnostic.answers });

    if (container && result) {
      container.innerHTML = '';
      container.appendChild(
        h('div', { className: 'ach-diagnostic-intro' },
          h('h2', {}, '🎯 Assessment Complete'),
          h('p', {}, `You scored ${result.score_pct}% (${result.correct}/${result.total} correct).`),
          h('p', {}, `Your personalised journey starts at World ${result.start_world} — ${result.mastery}.`),
          result.xp_awarded ? h('p', {}, `+${result.xp_awarded} XP earned!`) : null,
          h('button', { className: 'ach-btn ach-btn-primary',
            onClick: async () => {
              await loadProfile();
              renderWorldMap();
              showScreen('map');
            }
          }, '🗺️ Start My Journey'),
        )
      );
      if (result.xp_awarded) showToast('🎯', 'Diagnostic complete!', result.xp_awarded);
      result.new_achievements?.forEach(a => showToast('🏆', a.title, a.xp_bonus));
      await loadProfile();
      renderHeader();
    }
  }

  // =========================================================================
  // Lesson Screen
  // =========================================================================
  async function loadLesson(lessonId) {
    const data = await api('GET', `/lesson/${lessonId}`);
    if (data.error) { showToast('⚠️', 'Could not load lesson.', 0); return; }
    const attempts = Object.fromEntries(
      (data.completed_exercise_ids || []).map(id => [id, true])
    );
    const exercises = data.exercises || [];
    const firstUncompleted = exercises.findIndex(ex => !attempts[ex.id]);
    _state.lesson = {
      data,
      exerciseIndex: firstUncompleted < 0 ? exercises.length : firstUncompleted,
      attempts,
      completed: Boolean(data.completed),
    };
    renderLesson();
  }

  function renderLesson() {
    const container = qs('.ach-lesson-body');
    if (!container) return;
    container.innerHTML = '';
    const { data } = _state.lesson;
    if (!data) return;

    const { title, difficulty, estimated_minutes, content, exercises = [] } = data;
    const completedCount = exercises.filter(ex => _state.lesson.attempts[ex.id]).length;
    const progressPct = exercises.length
      ? Math.round((completedCount / exercises.length) * 100)
      : 0;

    // Header
    container.appendChild(
      h('div', { className: 'ach-lesson-header' },
        h('button', { className: 'back-btn',
          onClick: () => showScreen('map') }, '←'),
        h('div', {},
          h('div', { className: 'ach-lesson-title' }, title),
          h('div', { className: 'ach-lesson-meta' }, `${difficulty} · ~${estimated_minutes} min`)
        )
      )
    );

    // Content
    if (content) {
      const contentCard = h('div', { className: 'ach-lesson-content' });
      if (content.intro) {
        contentCard.appendChild(h('p', { style: { marginTop: '0', fontSize: '15px', color: '#c8d5e3' } }, content.intro));
      }
      (content.sections || []).forEach(sec => {
        contentCard.appendChild(h('h3', {}, sec.heading));
        // Parse bold markers
        const p = h('p', {});
        p.innerHTML = sec.text
          .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
          .replace(/\n/g, '<br>');
        contentCard.appendChild(p);
      });
      if (content.key_takeaways?.length) {
        const kt = h('div', { className: 'ach-key-takeaways' },
          h('h4', {}, '⚡ Key Takeaways'),
          h('ul', {}, ...content.key_takeaways.map(t => h('li', {}, t)))
        );
        contentCard.appendChild(kt);
      }
      container.appendChild(contentCard);
    }

    if (exercises.length) {
      const progress = h('div', { className: 'ach-lesson-progress' },
        h('div', {
          className: 'ach-lesson-progress-bar',
          role: 'progressbar',
          'aria-label': 'Lesson practice progress',
          'aria-valuemin': '0',
          'aria-valuemax': String(exercises.length),
          'aria-valuenow': String(completedCount),
        },
          h('div', {
            className: 'ach-lesson-progress-fill',
            style: { width: `${progressPct}%` },
          })
        ),
        h('span', {}, `${completedCount} of ${exercises.length} checks mastered`)
      );
      container.appendChild(progress);
    }

    if (_state.lesson.completed) {
      container.appendChild(
        h('div', { className: 'ach-lesson-complete' },
          h('strong', {}, 'Lesson complete — your progress is saved.'),
          h('p', {}, 'Your practice and completion rewards are already recorded.'),
          h('button', {
            className: 'ach-btn ach-btn-secondary',
            onClick: () => showScreen('map'),
          }, 'Back to Learning Worlds')
        )
      );
      return;
    }

    const currentExercise = exercises[_state.lesson.exerciseIndex];
    if (currentExercise) {
      container.appendChild(renderExercise(currentExercise, _state.lesson.exerciseIndex));
    } else if (exercises.length && completedCount === exercises.length) {
      container.appendChild(
        h('div', { className: 'ach-lesson-ready' },
          h('strong', {}, 'You got it. Every check is mastered.'),
          h('p', {}, 'Complete the lesson to save your progress and collect its reward.')
        )
      );
      container.appendChild(
        h('button', {
          className: 'ach-btn ach-btn-primary',
          id: 'ach-complete-btn',
          style: { marginTop: '8px' },
          onClick: () => onCompleteLesson(),
        }, '✅ Complete Lesson')
      );
    } else {
      container.appendChild(
        h('p', { className: 'ach-lesson-ready' },
          'Practice checks are not available for this lesson yet.'
        )
      );
    }
  }

  function renderExercise(ex, idx) {
    const card = h('div', { className: 'ach-exercise', id: `ex-${ex.id}` });
    card.appendChild(h('div', { className: 'ach-exercise-q' }, `Q${idx + 1}. ${ex.question}`));

    if (ex.type === 'mc') card.appendChild(renderMC(ex));
    else if (ex.type === 'arrange') card.appendChild(renderArrange(ex));
    else if (ex.type === 'drag') card.appendChild(renderCategorize(ex));
    else if (ex.type === 'fill') card.appendChild(renderFill(ex));
    else if (ex.type === 'explain') card.appendChild(renderExplain(ex));
    else if (ex.type === 'tokenizer') card.appendChild(renderSim(ex, 'tokenizer'));
    else if (ex.type === 'semantic') card.appendChild(renderSim(ex, 'semantic'));
    else if (ex.type === 'neural_net') card.appendChild(renderSim(ex, 'neural_net'));
    else if (ex.type === 'attention') card.appendChild(renderSim(ex, 'attention'));
    else {
      card.appendChild(h('p', { style: { color: '#8b9ab0' } }, '[Interactive simulation — open in Playground]'));
    }

    // Teaching mode buttons (always shown)
    card.appendChild(renderTeachingModes(ex));
    // Feedback placeholder
    card.appendChild(h('div', { id: `fb-${ex.id}`, className: 'ach-feedback-container' }));

    return card;
  }

  function renderCategorize(ex) {
    const items = ex.items || [];
    const categories = [...new Set(items.map(item => item.correct_category).filter(Boolean))];
    const selections = [];
    const rows = items.map(item => {
      const label = h('label', { className: 'ach-category-row' },
        h('span', {}, item.label)
      );
      const select = h('select', { 'aria-label': `Category for ${item.label}` },
        h('option', { value: '' }, 'Choose a category…'),
        ...categories.map(category => h('option', { value: category }, category))
      );
      label.appendChild(select);
      selections.push({ item, select });
      return label;
    });
    const submitBtn = h('button', {
      className: 'ach-btn ach-btn-secondary',
      style: { marginTop: '10px' },
      onClick: () => {
        const answer = categories.map(category => {
          const ids = selections
            .filter(({ item, select }) => item.correct_category === category && select.value === category)
            .map(({ item }) => item.id);
          return ids.length ? `${category}:${ids.join(',')}` : null;
        }).filter(Boolean).join('|');
        return submitAnswer(ex, answer);
      },
    }, 'Check Categories');
    return h('div', { className: 'ach-category-list' }, ...rows, submitBtn);
  }

  // ---- MC ----
  function renderMC(ex) {
    const wrap = h('div', { className: 'ach-options' });
    Object.entries(ex.options || {}).forEach(([key, text]) => {
      const btn = h('button', {
        className: 'ach-option',
        id: `opt-${ex.id}-${key}`,
        onClick: () => submitAnswer(ex, key),
      },
        h('span', { className: 'ach-option-key' }, key),
        h('span', {}, text)
      );
      wrap.appendChild(btn);
    });
    return wrap;
  }

  // ---- Arrange ----
  function renderArrange(ex) {
    const items = [...(ex.items || [])].sort(() => Math.random() - 0.5);
    const wrap = h('div', { className: 'ach-arrange-items', id: `arrange-${ex.id}` });
    items.forEach(item => {
      const div = h('div', {
        className: 'ach-arrange-item',
        draggable: true,
        'data-id': item.id,
      },
        h('span', { className: 'drag-handle' }, '⠿'),
        h('span', {}, item.label)
      );
      div.addEventListener('dragstart', onDragStart);
      div.addEventListener('dragover', onDragOver);
      div.addEventListener('drop', onDrop);
      wrap.appendChild(div);
    });

    const submitBtn = h('button', {
      className: 'ach-btn ach-btn-secondary',
      style: { marginTop: '10px' },
      onClick: () => {
        const ids = qsa('.ach-arrange-item', wrap).map(d => d.dataset.id).join(',');
        return submitAnswer(ex, ids);
      }
    }, 'Submit Order');
    return h('div', {}, wrap, submitBtn);
  }

  let _dragSrc = null;
  function onDragStart(e) { _dragSrc = e.currentTarget; e.currentTarget.classList.add('dragging'); }
  function onDragOver(e) { e.preventDefault(); }
  function onDrop(e) {
    e.preventDefault();
    if (!_dragSrc || _dragSrc === e.currentTarget) return;
    const list = e.currentTarget.parentNode;
    const allItems = qsa('.ach-arrange-item', list);
    const srcIdx = allItems.indexOf(_dragSrc);
    const tgtIdx = allItems.indexOf(e.currentTarget);
    if (srcIdx < tgtIdx) list.insertBefore(_dragSrc, e.currentTarget.nextSibling);
    else list.insertBefore(_dragSrc, e.currentTarget);
    _dragSrc.classList.remove('dragging');
    _dragSrc = null;
  }

  // ---- Fill ----
  function renderFill(ex) {
    const blanks = ex.blanks || [];
    const inputs = blanks.map((placeholder, i) =>
      h('input', {
        type: 'text', className: 'ach-fill-input',
        placeholder: `Blank ${i + 1}…`,
        id: `fill-${ex.id}-${i}`,
      })
    );
    const submitBtn = h('button', {
      className: 'ach-btn ach-btn-secondary',
      style: { marginTop: '8px' },
      onClick: () => {
        const values = inputs.map(inp => inp.value.trim().toUpperCase()).join(',');
        return submitAnswer(ex, values);
      }
    }, 'Submit');
    return h('div', {}, ...inputs, submitBtn);
  }

  // ---- Explain ----
  function renderExplain(ex) {
    const ta = h('textarea', { className: 'ach-explain-textarea', placeholder: 'Write your explanation here…' });
    const submitBtn = h('button', {
      className: 'ach-btn ach-btn-secondary',
      style: { marginTop: '8px' },
      onClick: () => submitAnswer(ex, ta.value),
    }, 'Submit Explanation');
    return h('div', {}, ta, submitBtn);
  }

  // ---- Simulations ----
  function renderSim(ex, simType) {
    const container = h('div', { className: 'ach-sim-container' });
    container.appendChild(h('div', { className: 'ach-sim-label' }, `🔬 ${simType.replace('_', ' ').toUpperCase()} SIMULATION`));

    if (simType === 'tokenizer') renderTokenizerSim(container, ex);
    else if (simType === 'neural_net') {
      const doneBtn = h('button', {
        className: 'ach-btn ach-btn-secondary ach-nn-complete',
        style: { marginTop: '10px', fontSize: '12px' },
        onClick: () => submitAnswer(ex, 'OBSERVED'),
      }, '✓ I tested the zero-weight connection');
      doneBtn.disabled = true;
      renderNeuralNetSim(container, ex, () => { doneBtn.disabled = false; });
      container.appendChild(doneBtn);
      return container;
    }
    else if (simType === 'semantic') renderSemanticSim(container, ex);
    else if (simType === 'attention') renderAttentionSim(container, ex);

    // "Mark as observed" button
    const doneBtn = h('button', {
      className: 'ach-btn ach-btn-secondary',
      style: { marginTop: '10px', fontSize: '12px' },
      onClick: () => submitAnswer(ex, 'OBSERVED'),
    }, '✓ I\'ve explored this — mark complete');
    container.appendChild(doneBtn);
    return container;
  }

  function renderTokenizerSim(container, ex) {
    const inp = h('input', {
      type: 'text', className: 'ach-fill-input',
      placeholder: 'Type any text to tokenize…',
      value: 'Hello, world! This is Pikachu Academy.',
    });
    const output = h('div', { className: 'ach-tokenizer-output', style: { marginTop: '10px', minHeight: '30px' } });
    const info = h('div', { style: { fontSize: '12px', color: '#8b9ab0', marginTop: '8px' } });

    async function runTokenizer() {
      const r = await api('POST', '/playground', { sim_id: 'tokenizer', params: { text: inp.value } });
      output.innerHTML = '';
      info.textContent = '';
      if (r.tokens) {
        r.tokens.forEach(t => output.appendChild(h('span', { className: 'ach-token' }, t.token)));
        info.textContent = `${r.count} tokens · estimated $${r.cost_estimate_usd} per call · ${r.note}`;
      }
    }

    inp.addEventListener('input', debounce(runTokenizer, 400));
    container.appendChild(inp);
    container.appendChild(output);
    container.appendChild(info);
    runTokenizer();
  }

  function renderNeuralNetSim(container, ex, onExperimentComplete) {
    const params = ex.sim_params || { w1: 0.8, w2: 0.6, bias: 0.1 };
    let w1 = params.w1, w2 = params.w2, bias = params.bias;
    let inputLevel = 0.5;
    let setW1ToZeroAtInput = null;
    let experimentComplete = false;
    const tableContainer = h('div', { className: 'ach-nn-output' });
    const flowDiagram = h('div', { className: 'ach-nn-visual' });
    const outputPlot = h('div', { className: 'ach-nn-plot' });
    const readout = h('div', {
      className: 'ach-nn-readout',
      role: 'status',
      'aria-live': 'polite',
    });
    const insight = h('p', { className: 'ach-nn-insight' });
    const status = h('p', { className: 'ach-nn-experiment-status', role: 'status', 'aria-live': 'polite' },
      'Experiment: set w1 to 0, then change the input signal.'
    );
    let tableRequest = 0;

    function sigmoid(value) {
      return 1 / (1 + Math.exp(-value));
    }

    function forward(input) {
      const hidden = sigmoid(input * w1 + bias);
      return { hidden, output: sigmoid(hidden * w2) };
    }

    function inputMovedEnough() {
      return setW1ToZeroAtInput !== null &&
        Math.abs(inputLevel - setW1ToZeroAtInput) >= 0.05 - 1e-9;
    }

    function renderVisualization() {
      const current = forward(inputLevel);
      const points = Array.from({ length: 21 }, (_, index) => {
        const x = index / 20;
        const y = forward(x).output;
        return { x: 24 + x * 312, y: 86 - y * 72 };
      });
      const curve = points.map((point, index) =>
        `${index ? 'L' : 'M'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`
      ).join(' ');
      const marker = points[Math.round(inputLevel * 20)];
      const firstLink = w1 === 0 ? '#566174' : (w1 < 0 ? '#fb7185' : '#f5c451');
      const secondLink = w2 < 0 ? '#fb7185' : '#a78bfa';
      const flow = svg('svg', {
        className: 'ach-nn-flow',
        viewBox: '0 0 360 132',
        role: 'img',
        'aria-label': `Signal flow: input ${inputLevel.toFixed(2)}, hidden activation ${current.hidden.toFixed(2)}, output ${current.output.toFixed(2)}.`,
      },
        svg('line', {
          x1: '70', y1: '62', x2: '166', y2: '62',
          stroke: firstLink, 'stroke-width': String(2 + Math.abs(w1) * 1.5),
          'stroke-dasharray': w1 === 0 ? '4 5' : 'none',
        }),
        svg('line', {
          x1: '194', y1: '62', x2: '290', y2: '62',
          stroke: secondLink, 'stroke-width': String(2 + Math.abs(w2) * 1.5),
        }),
        svg('circle', { cx: '54', cy: '62', r: '25', className: 'ach-nn-node ach-nn-input-node' }),
        svg('circle', {
          cx: '180', cy: '62', r: String(18 + current.hidden * 10),
          className: 'ach-nn-node ach-nn-hidden-node',
          'data-activation': current.hidden.toFixed(3),
        }),
        svg('circle', {
          cx: '306', cy: '62', r: String(18 + current.output * 10),
          className: 'ach-nn-node ach-nn-output-node',
          'data-activation': current.output.toFixed(3),
        }),
        svg('text', { x: '54', y: '67', className: 'ach-nn-node-value' }, inputLevel.toFixed(2)),
        svg('text', { x: '180', y: '67', className: 'ach-nn-node-value' }, current.hidden.toFixed(2)),
        svg('text', { x: '306', y: '67', className: 'ach-nn-node-value' }, current.output.toFixed(2)),
        svg('text', { x: '54', y: '112', className: 'ach-nn-node-label' }, 'INPUT x'),
        svg('text', { x: '180', y: '112', className: 'ach-nn-node-label' }, 'HIDDEN a'),
        svg('text', { x: '306', y: '112', className: 'ach-nn-node-label' }, 'OUTPUT y'),
        svg('text', { x: '118', y: '38', className: 'ach-nn-weight-label' }, `w1 ${w1.toFixed(2)}`),
        svg('text', { x: '242', y: '38', className: 'ach-nn-weight-label' }, `w2 ${w2.toFixed(2)}`)
      );
      const plot = svg('svg', {
        className: 'ach-nn-curve',
        viewBox: '0 0 360 104',
        role: 'img',
        'aria-label': 'Graph of output activation for input signals from zero to one.',
      },
        svg('line', { x1: '24', y1: '86', x2: '336', y2: '86', className: 'ach-nn-axis' }),
        svg('line', { x1: '24', y1: '12', x2: '24', y2: '86', className: 'ach-nn-axis' }),
        svg('path', { d: curve, className: 'ach-nn-curve-line' }),
        svg('circle', {
          cx: marker.x.toFixed(1),
          cy: marker.y.toFixed(1),
          r: '5',
          className: 'ach-nn-curve-marker',
        }),
        svg('text', { x: '24', y: '101', className: 'ach-nn-axis-label' }, 'input 0'),
        svg('text', { x: '304', y: '101', className: 'ach-nn-axis-label' }, 'input 1'),
        svg('text', { x: '30', y: '19', className: 'ach-nn-axis-label' }, 'output')
      );

      flowDiagram.replaceChildren(flow);
      outputPlot.replaceChildren(plot);
      readout.textContent =
        `At x=${inputLevel.toFixed(2)}: hidden = σ(x × w1 + bias) = ${current.hidden.toFixed(3)}; ` +
        `output = σ(hidden × w2) = ${current.output.toFixed(3)}.`;
      if (w1 === 0) {
        insight.textContent = 'w1 is zero: changing x cannot change the hidden activation, so the input signal is blocked at this connection.';
      } else if (w1 < 0) {
        insight.textContent = 'A negative w1 reverses the input signal before the hidden neuron applies its sigmoid activation.';
      } else {
        insight.textContent = 'Move the input and weight sliders. The curve shows how this network maps each input to an output.';
      }

      if (w1 === 0 && inputMovedEnough() && !experimentComplete) {
        experimentComplete = true;
        status.textContent = 'Experiment complete: the hidden value stayed fixed when the input changed. You can mark this check complete.';
        onExperimentComplete();
      }
    }

    async function updateTable() {
      const request = ++tableRequest;
      const r = await api('POST', '/playground', {
        sim_id: 'neural_net',
        params: { w1, w2, bias },
      });
      if (request !== tableRequest) return;
      tableContainer.innerHTML = '';
      if (r.outputs) {
        const table = h('table', { 'aria-label': 'Network outputs for sample inputs' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Input'), h('th', {}, 'Hidden'), h('th', {}, 'Output'))),
          h('tbody', {}, ...r.outputs.map(o => h('tr', {},
            h('td', {}, Number(o.input).toFixed(2)),
            h('td', {}, Number(o.hidden).toFixed(3)),
            h('td', {}, Number(o.output).toFixed(3)),
          )))
        );
        tableContainer.appendChild(table);
        return;
      }
      tableContainer.textContent = r.message || 'The table is temporarily unavailable; the live visual model still works locally.';
    }
    const queueTableUpdate = debounce(updateTable, 200);

    function slider(label, key, val, min, max, step, className) {
      const display = h('span', { className: 'ach-slider-val' }, String(val));
      const inp = h('input', {
        type: 'range', className: `ach-slider ${className || ''}`,
        min: String(min), max: String(max), step: String(step),
        value: String(val),
        'aria-label': label,
      });
      inp.addEventListener('input', () => {
        const v = parseFloat(inp.value);
        if (key === 'input') {
          inputLevel = v;
          if (w1 === 0 && inputMovedEnough() && !experimentComplete) {
            experimentComplete = true;
            status.textContent = 'Experiment complete: the hidden value stayed fixed when the input changed. You can mark this check complete.';
            onExperimentComplete();
          }
        } else if (key === 'w1') {
          w1 = v;
          if (v === 0 && !experimentComplete) setW1ToZeroAtInput = inputLevel;
        } else if (key === 'w2') w2 = v;
        else bias = v;
        display.textContent = String(v.toFixed(2));
        renderVisualization();
        if (key !== 'input') queueTableUpdate();
      });
      return h('div', { className: 'ach-slider-row' },
        h('label', {}, label), inp, display
      );
    }

    container.appendChild(h('p', { className: 'ach-nn-intro' },
      'A forward pass is a signal moving through weighted connections. Change one value and watch the same input produce a different activation.'
    ));
    container.appendChild(flowDiagram);
    container.appendChild(outputPlot);
    container.appendChild(readout);
    container.appendChild(insight);
    container.appendChild(slider('Input signal x', 'input', inputLevel, 0, 1, 0.01, 'ach-nn-input-control'));
    container.appendChild(slider('Input weight w1', 'w1', w1, -2, 2, 0.1, 'ach-nn-w1'));
    container.appendChild(slider('Output weight w2', 'w2', w2, -2, 2, 0.1, 'ach-nn-w2'));
    container.appendChild(slider('Hidden bias', 'bias', bias, -2, 2, 0.1, 'ach-nn-bias'));
    container.appendChild(status);
    container.appendChild(tableContainer);
    renderVisualization();
    updateTable();
  }

  function renderSemanticSim(container, ex) {
    const inp = h('input', {
      type: 'text', className: 'ach-fill-input',
      placeholder: 'Enter words separated by commas…',
      value: 'king,queen,man,woman,cat,dog',
    });
    const pairsContainer = h('div', { className: 'ach-semantic-pairs', style: { marginTop: '10px' } });

    async function update() {
      const words = inp.value.split(',').map(w => w.trim()).filter(Boolean).slice(0, 6);
      const r = await api('POST', '/playground', { sim_id: 'semantic', params: { words } });
      pairsContainer.innerHTML = '';
      (r.pairs || []).slice(0, 10).forEach(p => {
        const pct = Math.max(0, (p.similarity + 1) / 2 * 100);
        pairsContainer.appendChild(
          h('div', { className: 'ach-pair-row' },
            h('span', { style: { minWidth: '120px', fontSize: '13px', color: '#c8d5e3' } }, `${p.a} ↔ ${p.b}`),
            h('div', { className: 'ach-pair-bar', style: { width: `${pct * 1.5}px` } }),
            h('span', { className: 'ach-pair-score' }, String(p.similarity.toFixed(2))),
          )
        );
      });
    }

    inp.addEventListener('input', debounce(update, 500));
    container.appendChild(inp);
    container.appendChild(pairsContainer);
    update();
  }

  function renderAttentionSim(container, ex) {
    const params = ex.sim_params || {};
    const inp = h('input', {
      type: 'text', className: 'ach-fill-input',
      placeholder: 'Enter a sentence…',
      value: params.sentence || "The cat sat on the mat.",
    });
    const heatmapContainer = h('div', { style: { marginTop: '10px', overflowX: 'auto' } });

    async function update() {
      const r = await api('POST', '/playground', { sim_id: 'attention', params: { sentence: inp.value } });
      heatmapContainer.innerHTML = '';
      if (r.words && r.attention_matrix) {
        const table = document.createElement('table');
        table.style.cssText = 'border-collapse:collapse;font-size:11px;';
        // Header row
        const hr = document.createElement('tr');
        hr.appendChild(document.createElement('td'));
        r.words.forEach(w => {
          const th = document.createElement('th');
          th.textContent = w;
          th.style.cssText = 'color:#8b9ab0;padding:3px 6px;font-weight:500;';
          hr.appendChild(th);
        });
        table.appendChild(hr);
        // Data rows
        r.attention_matrix.forEach((row, i) => {
          const tr = document.createElement('tr');
          const th = document.createElement('th');
          th.textContent = r.words[i];
          th.style.cssText = 'color:#8b9ab0;padding:3px 6px;text-align:right;font-weight:500;';
          tr.appendChild(th);
          row.forEach(val => {
            const td = document.createElement('td');
            td.style.cssText = `background:rgba(139,92,246,${val.toFixed(2)});color:${val > 0.4 ? '#fff' : '#8b9ab0'};padding:4px 8px;text-align:center;`;
            td.textContent = val.toFixed(2);
            tr.appendChild(td);
          });
          table.appendChild(tr);
        });
        heatmapContainer.appendChild(table);
        heatmapContainer.appendChild(h('div', { style: { fontSize: '11px', color: '#4a5568', marginTop: '6px' } }, r.note));
      }
    }

    inp.addEventListener('input', debounce(update, 500));
    container.appendChild(inp);
    container.appendChild(heatmapContainer);
    update();
  }

  // ---- Teaching Modes ----
  function renderTeachingModes(ex) {
    const wrap = h('div', { className: 'ach-teaching-modes' },
      h('span', { style: { fontSize: '12px', color: '#4a5568', alignSelf: 'center' } }, 'Help:'),
      ...TEACHING_MODES.map(m =>
        h('button', {
          className: 'ach-mode-btn',
          onClick: () => onTeachingMode(ex, m.key),
        }, m.label)
      )
    );
    return wrap;
  }

  async function onTeachingMode(ex, mode) {
    const { data } = _state.lesson;
    if (!data) return;
    const r = await api('POST', '/lesson/teaching-mode', {
      lesson_id: data.lesson_id,
      exercise_id: ex.id,
      mode,
    });
    const fbContainer = el(`fb-${ex.id}`);
    if (fbContainer) {
      fbContainer.innerHTML = '';
      if (r.error) {
        fbContainer.appendChild(h('div', { className: 'ach-feedback wrong' },
          r.message || 'Could not load that explanation. Please try again.'));
        return;
      }
      fbContainer.appendChild(
        h('div', { className: 'ach-misconception' },
          h('strong', {}, `${modeLabel(mode)}: `),
          r.content || 'No alternative explanation found.'
        )
      );
    }
  }

  function modeLabel(mode) {
    return { simpler: 'Simpler', visual: 'Visual', example: 'Example', hint: 'Hint' }[mode] || mode;
  }

  // ---- Submit Answer ----
  async function submitAnswer(ex, answer) {
    const { data } = _state.lesson;
    if (!data) return;

    const r = await api('POST', '/lesson/answer', {
      lesson_id: data.lesson_id,
      exercise_id: ex.id,
      answer,
    });
    if (r.error) {
      showToast('⚠️', r.message || 'Could not save your answer. Please try again.', 0);
      return;
    }

    // Update option styles for MC
    if (ex.type === 'mc') {
      qsa(`[id^="opt-${ex.id}-"]`).forEach(btn => {
        const key = btn.id.split('-').pop();
        btn.classList.remove('selected', 'correct', 'wrong');
        if (key === answer) btn.classList.add(r.correct ? 'correct' : 'wrong');
        if (!r.correct && key === r.correct_answer) btn.classList.add('correct');
      });
    }

    // Show feedback
    const fbContainer = el(`fb-${ex.id}`);
    if (fbContainer) {
      fbContainer.innerHTML = '';
      const cls = r.correct ? 'correct' : (r.partial ? 'partial' : 'wrong');
      const icon = r.correct ? '✅' : (r.partial ? '⚠️' : '❌');
      fbContainer.appendChild(
        h('div', { className: `ach-feedback ${cls}` },
          `${icon} ${r.explanation || (r.correct ? 'Correct!' : 'Not quite — try again or use a teaching mode.')}`)
      );
      if (r.misconception && r.adaptive_explanation) {
        fbContainer.appendChild(
          h('div', { className: 'ach-misconception' },
            h('strong', {}, '💡 '),
            r.adaptive_explanation
          )
        );
      }
    }

    if (r.correct) {
      showToast('✅', 'Correct!', r.xp_awarded);
      _state.lesson.attempts[ex.id] = true;
      const exerciseCard = el(`ex-${ex.id}`);
      if (exerciseCard) {
        qsa('button, input, textarea, select', exerciseCard).forEach(control => {
          control.disabled = true;
        });
      }
      if (fbContainer) {
        const exercises = data.exercises || [];
        const completeCount = exercises.filter(item => _state.lesson.attempts[item.id]).length;
        const progressBar = qs('.ach-lesson-progress-bar');
        if (progressBar) {
          progressBar.setAttribute('aria-valuenow', String(completeCount));
          const fill = qs('.ach-lesson-progress-fill', progressBar);
          if (fill) fill.style.width = `${Math.round((completeCount / exercises.length) * 100)}%`;
          const progressLabel = qs('.ach-lesson-progress')?.querySelector('span');
          if (progressLabel) progressLabel.textContent = `${completeCount} of ${exercises.length} checks mastered`;
        }
        fbContainer.appendChild(
          h('button', {
            className: 'ach-btn ach-btn-secondary ach-continue-btn',
            onClick: () => {
              const nextIndex = exercises.findIndex(item => !_state.lesson.attempts[item.id]);
              _state.lesson.exerciseIndex = nextIndex < 0 ? exercises.length : nextIndex;
              renderLesson();
            },
          }, completeCount === exercises.length ? 'Finish Practice' : 'Continue to Next Check →')
        );
      }
    }
    if (r.new_achievements?.length) {
      r.new_achievements.forEach(a => showToast('🏆', a.title, a.xp_bonus));
    }
    await loadProfile();
    renderHeader();
  }

  async function onCompleteLesson() {
    const { data } = _state.lesson;
    if (!data || _state.lesson.completed) return;
    const completeBtn = el('ach-complete-btn');
    if (completeBtn) completeBtn.disabled = true;
    const r = await api('POST', '/lesson/complete', { lesson_id: data.lesson_id });
    if (r.error) {
      if (r.error === 'lesson_incomplete') {
        await loadLesson(data.lesson_id);
      } else {
        if (completeBtn) completeBtn.disabled = false;
        showToast('⚠️', r.message || 'Could not save lesson completion. Please try again.', 0);
      }
      return;
    }
    _state.lesson.completed = true;
    renderLesson();
    showToast('🎓', r.already_completed ? 'Lesson already complete.' : 'Lesson complete!', r.xp_awarded || 0);
    r.new_achievements?.forEach(a => showToast('🏆', a.title, a.xp_bonus));
    await loadProfile();
    renderHeader();
    renderWorldMap();
    setTimeout(() => showScreen('map'), 2000);
  }

  // =========================================================================
  // Profile Screen
  // =========================================================================
  async function renderProfileScreen() {
    await loadProfile();
    const container = qs('.ach-profile-body');
    if (!container) return;
    container.innerHTML = '';
    const p = _state.profile || {};

    // Stats grid
    const stats = [
      { val: p.total_xp || 0,    label: 'Total XP'     },
      { val: p.streak_days || 0, label: 'Day Streak'   },
      { val: p.current_world || 1, label: 'Current World' },
      { val: (p.unlocked_achievements || []).length, label: 'Achievements' },
    ];
    container.appendChild(
      h('div', { className: 'ach-profile-grid' },
        ...stats.map(s =>
          h('div', { className: 'ach-stat-card' },
            h('div', { className: 'ach-stat-val' }, String(s.val)),
            h('div', { className: 'ach-stat-label' }, s.label),
          )
        )
      )
    );

    container.appendChild(h('h3', { style: { margin: '20px 0 10px', color: '#dfb751', fontSize: '14px' } }, 'Achievements'));

    const unlocked = new Set((p.unlocked_achievements || []).map(a => a.achievement_id));
    const allAchs = [
      { id: 'first_lesson', title: 'First Step', desc: 'Complete your first lesson', emoji: '🎓' },
      { id: 'streak_3', title: 'On a Roll', desc: '3-day streak', emoji: '🔥' },
      { id: 'streak_7', title: 'Week Warrior', desc: '7-day streak', emoji: '💪' },
      { id: 'world_1_complete', title: 'AI Foundations', desc: 'Complete World 1', emoji: '🌱' },
      { id: 'world_2_complete', title: 'LLM Decoded', desc: 'Complete World 2', emoji: '💬' },
      { id: 'diagnostic_ace', title: 'Already Know It', desc: '90%+ on diagnostic', emoji: '🎯' },
      { id: 'first_experiment', title: 'Lab Rat', desc: 'Use an interactive simulation', emoji: '🔬' },
      { id: 'explain_it_back', title: 'Teach the Teacher', desc: 'Full marks on explain exercise', emoji: '📖' },
    ];

    container.appendChild(
      h('div', { className: 'ach-achievements-grid' },
        ...allAchs.map(a =>
          h('div', { className: `ach-achievement-card${unlocked.has(a.id) ? ' unlocked' : ' locked'}` },
            h('div', { className: 'ach-ach-title' }, `${a.emoji} ${a.title}`),
            h('div', { className: 'ach-ach-desc' }, a.desc),
            !unlocked.has(a.id) ? h('div', { style: { fontSize: '11px', color: '#4a5568', marginTop: '4px' } }, '🔒 Locked') : null,
          )
        )
      )
    );
  }

  // =========================================================================
  // Resource Library Screen
  // =========================================================================
  function renderLibraryScreen() {
    const container = qs('.ach-library-body');
    if (!container) return;
    container.innerHTML = '';
    RESOURCE_LIBRARY.forEach(r => {
      container.appendChild(
        h('div', { className: 'ach-resource-card' },
          h('div', { className: 'ach-resource-type' }, r.type),
          h('div', {},
            h('div', { className: 'ach-resource-title' }, r.title),
            h('div', { className: 'ach-resource-url' },
              h('a', { href: r.url, target: '_blank', rel: 'noopener' }, r.url)
            )
          )
        )
      );
    });
  }

  // =========================================================================
  // Utilities
  // =========================================================================
  function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  // =========================================================================
  // Workspace Activation
  // =========================================================================
  async function activate(workspace) {
    workspace.innerHTML = `
      <div id="academy-v2-workspace">
        <div class="academy-header">
          <div class="academy-header-title">
            <span class="ach-icon">⚡</span>
            <span>Pikachu Academy</span>
          </div>
          <div class="academy-header-stats" style="display:flex;gap:12px;align-items:center;"></div>
        </div>

        <div class="academy-main">

          <!-- WORLD MAP -->
          <div class="ach-screen active" data-screen="map">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
              <h2 style="margin:0;font-size:18px;color:#dfb751;">🗺️ Learning Worlds</h2>
              <button class="ach-btn ach-btn-secondary" id="ach-start-diagnostic"
                style="font-size:12px;padding:6px 14px;">
                📊 Take Assessment
              </button>
            </div>
            <div class="ach-world-map"></div>
          </div>

          <!-- DIAGNOSTIC -->
          <div class="ach-screen" data-screen="diagnostic">
            <div style="margin-bottom:16px;">
              <h2 style="margin:0 0 6px;font-size:18px;color:#dfb751;">📊 Knowledge Assessment</h2>
              <p style="margin:0;font-size:13px;color:#8b9ab0;">12 questions · 5 minutes · personalises your learning path</p>
            </div>
            <div class="ach-diagnostic-body"></div>
          </div>

          <!-- LESSON -->
          <div class="ach-screen" data-screen="lesson">
            <div class="ach-lesson-body"></div>
          </div>

          <!-- PROFILE -->
          <div class="ach-screen" data-screen="profile">
            <h2 style="margin:0 0 16px;font-size:18px;color:#dfb751;">👤 My Progress</h2>
            <div class="ach-profile-body"></div>
          </div>

          <!-- LIBRARY -->
          <div class="ach-screen" data-screen="library">
            <h2 style="margin:0 0 16px;font-size:18px;color:#dfb751;">📚 Resource Library</h2>
            <p style="margin:0 0 16px;font-size:13px;color:#8b9ab0;">Verified free educational resources. All links open externally.</p>
            <div class="ach-library-body" style="display:flex;flex-direction:column;gap:10px;"></div>
          </div>

        </div>

        <nav class="academy-nav">
          <button class="academy-nav-btn active" data-screen="map" id="nav-map">
            <span>🗺️</span>Worlds
          </button>
          <button class="academy-nav-btn" data-screen="diagnostic" id="nav-diag">
            <span>📊</span>Assessment
          </button>
          <button class="academy-nav-btn" data-screen="profile" id="nav-profile">
            <span>👤</span>Progress
          </button>
          <button class="academy-nav-btn" data-screen="library" id="nav-lib">
            <span>📚</span>Resources
          </button>
        </nav>
      </div>
    `;

    // Nav bindings
    qsa('.academy-nav-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const screen = btn.dataset.screen;
        showScreen(screen);
        if (screen === 'profile') await renderProfileScreen();
        if (screen === 'library') renderLibraryScreen();
        if (screen === 'diagnostic') await startDiagnostic();
      });
    });

    // Diagnostic button
    const diagBtn = el('ach-start-diagnostic');
    if (diagBtn) diagBtn.addEventListener('click', startDiagnostic);

    // Load data
    await loadProfile();
    renderHeader();
    renderWorldMap();
    renderCompanion();
  }

  function open({ show, header }) {
    const root = document.createElement('div');
    root.style.cssText = 'height:78vh;min-height:550px;display:flex;flex-direction:column;';
    activate(root);
    if (show && header) {
      show([header('Pikachu Academy', 'IMMERSIVE AI LEARNING PLATFORM · DUOLINGO STYLE'), root]);
    }
  }

  // =========================================================================
  // Public API
  // =========================================================================
  globalThis.PikachuAcademyV2 = {
    activate,
    open,
    showScreen,
    loadLesson,
  };

})();
