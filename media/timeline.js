// Claude Time Machine — timeline webview. Vanilla JS, no build step.
(function () {
  const vscode = acquireVsCodeApi();

  const el = {
    file: document.getElementById('file'),
    count: document.getElementById('count'),
    empty: document.getElementById('empty'),
    emptyMsg: document.getElementById('empty-msg'),
    trackWrap: document.getElementById('track-wrap'),
    track: document.getElementById('track'),
    dots: document.getElementById('dots'),
    playhead: document.getElementById('playhead'),
    card: document.getElementById('card'),
  };

  let state = { events: [], file: null, captureEnabled: false, totalEvents: 0 };
  let selectedId = null;

  window.addEventListener('message', (e) => {
    if (e.data.type !== 'state') return;
    state = e.data;
    if (!state.events.some((ev) => ev.id === selectedId)) {
      selectedId = state.events.length ? state.events[state.events.length - 1].id : null;
    }
    render();
  });

  document.addEventListener('click', (e) => {
    const action = e.target.dataset && e.target.dataset.action;
    if (!action) return;
    vscode.postMessage({ type: action, id: e.target.dataset.id });
  });

  function render() {
    el.file.textContent = state.file ? state.file : 'No file open';
    el.count.textContent = state.events.length
      ? `${state.events.length} Claude edit${state.events.length === 1 ? '' : 's'}`
      : '';

    if (!state.events.length) {
      el.empty.classList.remove('hidden');
      el.trackWrap.classList.add('hidden');
      el.card.classList.add('hidden');
      el.emptyMsg.textContent = !state.captureEnabled
        ? 'Capture is off — Claude Code isn’t reporting edits yet. Enable capture, then prompt Claude to change a file.'
        : state.totalEvents
          ? 'No Claude edits recorded for this file yet. Open a file Claude has touched.'
          : 'Capture is on. Ask Claude Code to edit a file and its history shows up here.';
      return;
    }

    el.empty.classList.add('hidden');
    el.trackWrap.classList.remove('hidden');
    renderDots();
    renderCard();
  }

  /** Dots are laid out by index, not clock time — bursty sessions stay readable. */
  function renderDots() {
    el.dots.innerHTML = '';
    const n = state.events.length;
    state.events.forEach((ev, i) => {
      const dot = document.createElement('div');
      dot.className = 'dot' + (ev.id === selectedId ? ' selected' : '') + (ev.reverted ? ' reverted' : '');
      dot.style.left = position(i, n) + '%';
      dot.title = `${new Date(ev.timestamp).toLocaleString()}\n${ev.prompt || '(no prompt captured)'}`;
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedId = ev.id;
        render();
      });
      el.dots.appendChild(dot);
    });
  }

  function position(i, n) {
    return n === 1 ? 50 : 4 + (i / (n - 1)) * 92;
  }

  function renderCard() {
    const ev = state.events.find((e) => e.id === selectedId);
    if (!ev) {
      el.card.classList.add('hidden');
      return;
    }
    el.card.classList.remove('hidden');
    el.card.innerHTML = '';

    el.card.appendChild(
      row('Prompt', text('div', 'prompt', ev.prompt || '(no prompt captured — capture started mid-session)'))
    );

    const reasoning = text(
      'div',
      'reasoning' + (ev.reasoning ? '' : ' missing'),
      ev.reasoning || 'No reasoning found in the transcript for this edit.'
    );
    el.card.appendChild(row('Claude’s reasoning', reasoning));

    el.card.appendChild(row(null, diffBlock(ev.diff)));

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.appendChild(text('span', '', new Date(ev.timestamp).toLocaleString()));
    meta.appendChild(text('span', '', ev.tool));
    if (ev.reverted) meta.appendChild(text('span', 'badge', 'reverted'));
    el.card.appendChild(row(null, meta));

    el.card.appendChild(row(null, actions(ev)));
  }

  function actions(ev) {
    const wrap = document.createElement('div');
    wrap.className = 'actions';
    wrap.appendChild(button('Revert this edit', 'revert', ev.id, ev.reverted));
    wrap.appendChild(button('Preview file at this point', 'preview', ev.id, false, true));
    wrap.appendChild(button('Open before/after diff', 'diff', ev.id, false, true));
    wrap.appendChild(button('Exit preview', 'exitPreview', ev.id, false, true));
    return wrap;
  }

  function button(label, action, id, disabled, ghost) {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.action = action;
    b.dataset.id = id;
    if (ghost) b.className = 'ghost';
    if (disabled) b.disabled = true;
    return b;
  }

  function diffBlock(lines) {
    const pre = document.createElement('pre');
    pre.className = 'diff';
    if (!lines.length) {
      pre.appendChild(text('div', 'ctx', '  (no hunk recorded)'));
      return pre;
    }
    for (const line of lines) {
      const sign = line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  ';
      pre.appendChild(text('div', line.kind, sign + line.text));
    }
    return pre;
  }

  function row(label, child) {
    const div = document.createElement('div');
    div.className = 'card-row';
    if (label) div.appendChild(text('span', 'label', label));
    div.appendChild(child);
    return div;
  }

  /** textContent only — event data is untrusted model/user output, never innerHTML. */
  function text(tag, cls, value) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.textContent = value;
    return node;
  }

  // ---- scrubbing: drag anywhere on the track to move through history ----
  let dragging = false;
  el.track.addEventListener('mousedown', (e) => {
    dragging = true;
    scrubTo(e);
  });
  window.addEventListener('mousemove', (e) => dragging && scrubTo(e));
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    if (selectedId) vscode.postMessage({ type: 'preview', id: selectedId });
  });

  function scrubTo(e) {
    if (!state.events.length) return;
    const rect = el.track.getBoundingClientRect();
    const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const index = Math.round(pct * (state.events.length - 1));
    el.playhead.classList.add('on');
    el.playhead.style.left = pct * 100 + '%';
    if (state.events[index].id !== selectedId) {
      selectedId = state.events[index].id;
      render();
      el.playhead.classList.add('on');
      el.playhead.style.left = pct * 100 + '%';
    }
  }

  vscode.postMessage({ type: 'ready' });
})();
