import {finishEditor} from './finish-editor.js';
import {
  DEFAULT_INTENSITY,
  DEFAULT_TEXTURE,
  MAX_INTENSITY,
  TEXTURES,
  isValidIntensity,
  isValidTextureId,
  isValidTone,
} from './textures.js';

// Match PaperButton's sin² lift over the first 78% of the selection.
const liftFrames = Array.from({length: 25}, (_, i) => {
  const lift = Math.sin(Math.PI * i / 24) ** 2;
  return {
    offset: 0.78 * i / 24,
    transform: `translateY(${-3 * lift}px) rotate(${-0.1 * lift}rad)`,
    boxShadow: `0 2px 4px rgb(0 0 0 / ${0.25 * lift})`,
  };
});

function animateSelection(button) {
  // The two segments measure 5 and 10 pixels. Keep the round cap hidden until pen-down.
  button.querySelector('.swatch').animate(liftFrames, 340);
  button.querySelector('path').animate([
    {strokeDashoffset: '15px', opacity: 0, offset: 0},
    {strokeDashoffset: '15px', opacity: 0, offset: 0.32},
    {opacity: 1, offset: 0.33},
    {strokeDashoffset: '10px', opacity: 1, offset: 0.52},
    {strokeDashoffset: '0px', opacity: 1, offset: 1},
  ], 340);
}

// Settings store actual opacity. The control shows a fraction of the strongest paper.
function sliderIntensity(slider) {
  return Number(slider.value) * MAX_INTENSITY / 100;
}

async function paintSwatches(root) {
  if (typeof createImageBitmap !== 'function') return;
  const tasks = TEXTURES.map(async item => {
    const button = root.querySelector(`.texture-card[data-texture="${item.id}"]`);
    const canvas = button?.querySelector('.swatch');
    const context = canvas?.getContext?.('2d');
    if (!canvas || !context) return;
    let bitmap;
    try {
      const bytes = Uint8Array.from(atob(item.png), byte => byte.charCodeAt(0));
      bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
      context.fillStyle = '#f4f0e8';
      context.fillRect(0, 0, canvas.width, canvas.height);
      // The canvas clips the original 30% tile to its top-left 184 x 48 pixels.
      context.drawImage(bitmap, 0, 0);
      context.drawImage(bitmap, 0, 0);
    } catch {
      // Leave the neutral paper backdrop if swatch decoding fails.
    } finally {
      bitmap?.close();
    }
  });
  await Promise.all(tasks);
}

export function initPopup(root = document, api = chrome) {
  const message = key => api.i18n.getMessage(key);
  root.documentElement.lang = message('documentLanguage');
  root.getElementById('texture-label').textContent = message('texture');
  root.getElementById('intensity-label').textContent = message('intensity');
  root.getElementById('tab-scope').textContent = message('tabScope');
  root.getElementById('auto-save').textContent = message('autoSave');
  const statusPill = root.getElementById('status-pill');
  const notice = root.getElementById('notice');
  const noticeText = root.getElementById('notice-text');
  const retryBtn = root.getElementById('retry-btn');
  retryBtn.textContent = message('retry');
  const grid = root.getElementById('texture-grid');
  if (grid) {
    const pairs = [];
    for (const {id} of TEXTURES) {
      if (!pairs.length || pairs.at(-1).childElementCount === 2) {
        const pair = root.createElement('div');
        pair.className = 'texture-pair';
        pairs.push(pair);
      }
      const button = root.createElement('button');
      button.type = 'button';
      button.className = 'texture-card';
      button.dataset.texture = id;
      const canvas = root.createElement('canvas');
      canvas.className = 'swatch';
      // Allow a pair to fill the row for long captions without stretching the grain.
      canvas.width = 184;
      canvas.height = 48;
      canvas.setAttribute('aria-hidden', 'true');
      const name = root.createElement('span');
      name.className = 'texture-name';
      name.textContent = message(id);
      const check = root.getElementById('texture-check').content.cloneNode(true);
      button.append(canvas, name, check);
      pairs.at(-1).append(button);
    }
    grid.replaceChildren(...pairs);
  }
  root.getElementById('tones').setAttribute('aria-label', message('tone'));
  const toneButtons = Array.from(root.querySelectorAll('[data-tone]'));
  for (const button of toneButtons) button.textContent = message(button.dataset.tone);
  const textureButtons = Array.from(root.querySelectorAll('.texture-card'));
  const slider = root.getElementById('intensity-slider');
  const intensityValue = root.getElementById('intensity-value');
  const toggleBtn = root.getElementById('toggle-btn');

  const state = {
    tabId: null,
    ready: false,
    supported: false,
    active: false,
    texture: DEFAULT_TEXTURE,
    tone: 'Original',
    intensity: DEFAULT_INTENSITY,
    retry: null,
    noticeMessage: '',
  };

  let uiSeq = 0;
  let pointerDragging = false;
  let dragCancelled = false;
  let dragStartValue = DEFAULT_INTENSITY;
  let dragStartActive = false;
  let dragPreviewed = false;
  const reducedMotion = root.defaultView?.matchMedia('(prefers-reduced-motion: reduce)');
  let renderedTexture;
  function stopSelection() {
    for (const animation of grid.getAnimations({subtree: true})) animation.cancel();
  }
  reducedMotion?.addEventListener('change', stopSelection);

  const container = root.getElementById('finish-editor');
  let applying = false;
  let previewPort;
  function endPreview() {
    if (!previewPort) return;
    try {
      previewPort.postMessage('done');
    } catch {
      // A suspended worker may already have closed the port.
    }
    previewPort.disconnect();
    previewPort = null;
  }
  function beginPreview(kind) {
    if (previewPort?.name.startsWith(kind + '/')) return;
    endPreview();
    const port = api.runtime.connect({name:kind + '/' + state.tabId + '/' + state.texture});
    previewPort = port;
    port.onDisconnect.addListener(() => {
      if (previewPort !== port) return;
      previewPort = null;
      // The popup outlived its worker. Withdraw the draft through the new worker.
      if (kind === 'finish') editor.dismiss();
      else cancelDrag(true);
    });
  }
  async function updateFinish(type, finish) {
    const seq = ++uiSeq;
    if (type === 'preview-finish') beginPreview('finish');
    else endPreview();
    if (type === 'save-finish') render();
    const response = await send({type, texture:state.texture, finish});
    if (seq !== uiSeq) return false;
    if (response?.ok) {
      if (type === 'save-finish') state.finish = response.finish;
      state.noticeMessage = '';
    } else if (type !== 'save-finish') {
      state.noticeMessage = message('applyFailed');
    }
    render();
    return Boolean(response?.ok);
  }
  const editor = container && finishEditor(container, message, {
    preview: entry => updateFinish('preview-finish', entry),
    cancel: () => updateFinish('cancel-finish'),
    save: entry => updateFinish('save-finish', entry),
    settled: render,
  });
  if (container) {
    const draft = root.createElement('div');
    draft.id = 'finish-draft';
    draft.className = 'hint';
    draft.setAttribute('role', 'status');
    const actions = container.querySelector('#finish-actions');
    const save = actions.querySelector('#finish-save');
    const details = container.querySelector('details');
    actions.prepend(draft);
    // Keep the whole editor in view when it fits. Taller editors scroll in document order.
    function revealEditor() {
      requestAnimationFrame(() => container.scrollIntoView({block:'nearest'}));
    }
    details.addEventListener('toggle', () => {
      if (details.open) revealEditor();
    });
    new MutationObserver(() => {
      const text = save.hidden ? '' : message('finishDraft');
      if (draft.textContent === text) return;
      draft.textContent = text;
      if (text) revealEditor();
    }).observe(save, {attributes:true, attributeFilter:['hidden']});
  }

  function render() {
    if (!state.ready) {
      statusPill.dataset.state = 'loading';
      statusPill.textContent = message('loading');
    } else if (!state.supported) {
      statusPill.dataset.state = 'unavailable';
      statusPill.textContent = message('unavailable');
    } else if (state.active) {
      statusPill.dataset.state = 'on';
      statusPill.textContent = message('on');
    } else {
      statusPill.dataset.state = 'off';
      statusPill.textContent = message('off');
    }

    const disabled = !state.ready || !state.supported || Boolean(editor?.busy);
    editor?.update(state.finish, !state.ready || !state.supported || !state.active || applying);
    if (grid && (disabled || renderedTexture !== state.texture)) stopSelection();
    renderedTexture = state.texture;
    for (const button of textureButtons) {
      button.disabled = disabled;
      button.setAttribute('aria-pressed', String(button.dataset.texture === state.texture));
    }

    for (const button of toneButtons) {
      button.disabled = disabled;
      button.setAttribute('aria-pressed', String(button.dataset.tone === state.tone));
    }
    slider.disabled = disabled;
    const percent = Math.round(state.intensity * 100 / MAX_INTENSITY);
    slider.value = String(percent);
    slider.setAttribute('aria-valuetext', `${percent}%`);
    slider.style.setProperty('--fill-pct', `${percent}%`);
    intensityValue.textContent = `${percent}%`;

    toggleBtn.disabled = disabled;
    toggleBtn.setAttribute('aria-checked', String(state.active));
    toggleBtn.dataset.state = state.active ? 'on' : 'off';
    toggleBtn.textContent = state.active ? message('disable') : message('enable');

    if (state.noticeMessage) {
      notice.hidden = false;
      noticeText.textContent = state.noticeMessage;
      retryBtn.hidden = !state.retry;
      retryBtn.disabled = !state.retry;
    } else {
      notice.hidden = true;
      noticeText.textContent = '';
      retryBtn.hidden = true;
    }
  }

  function applyServerState(response) {
    if (typeof response.supported === 'boolean') state.supported = response.supported;
    if (typeof response.active === 'boolean') state.active = response.active;
    if (isValidTextureId(response.texture)) state.texture = response.texture;
    if ('finish' in response) state.finish = response.finish;
    if (isValidTone(response.tone)) state.tone = response.tone;
    if (isValidIntensity(response.intensity)) state.intensity = response.intensity;
  }

  function applyErrorNotice(response) {
    if (response.errorCode === 'page-unavailable' || response.supported === false) {
      state.supported = false;
      state.active = false;
      state.noticeMessage = message('blocked');
      state.retry = null;
      return;
    }
    if (response.errorCode === 'storage-save-failed' || response.errorCode === 'storage-load-failed') {
      state.noticeMessage = message(response.errorCode === 'storage-save-failed' ? 'saveFailed' : 'loadFailed');
      state.retry = response.retry ?? null;
      return;
    }
    state.noticeMessage = message('applyFailed');
    state.retry = response.retry ?? null;
  }

  async function send(message) {
    if (!Number.isInteger(state.tabId)) return {ok: false, errorCode: 'page-unavailable', supported: false};
    try {
      return await api.runtime.sendMessage({...message, tabId: state.tabId});
    } catch {
      return {ok: false, errorCode: 'apply-failed'};
    }
  }

  // A later edit may cancel an in-flight render. Carry only the user's unconfirmed edits forward.
  const pendingFields = new Set();
  async function commitApply(texture, intensity, edits = [], tone = state.tone) {
    endPreview();
    editor?.discard();
    applying = true;
    for (const key of edits) pendingFields.add(key);
    const fields = pendingFields.size ? [...pendingFields] : undefined;
    const seq = ++uiSeq;
    state.texture = texture;
    state.tone = tone;
    state.intensity = intensity;
    state.active = true;
    state.noticeMessage = '';
    state.retry = null;
    render();

    const response = await send({type: 'apply', texture, intensity, tone, fields, persist: Boolean(fields),
      ...(!fields && state.finish && {finish:state.finish})});
    applying = false;
    if (seq !== uiSeq || response?.cancelled) return;
    pendingFields.clear();
    applyServerState(response ?? {});
    if (response?.ok) {
      state.noticeMessage = '';
      state.retry = null;
    } else {
      applyErrorNotice(response ?? {});
    }
    render();
  }

  async function previewIntensity(intensity) {
    if (pointerDragging) beginPreview('intensity');
    else endPreview();
    editor?.discard();
    const seq = ++uiSeq;
    state.intensity = intensity;
    state.active = true;
    state.noticeMessage = '';
    state.retry = null;
    render();

    const response = await send({type: 'preview-intensity', texture: state.texture, intensity, tone: state.tone,
      ...(state.finish && {finish:state.finish})});
    if (seq !== uiSeq || response?.cancelled) return;
    if (response?.ok) {
      applyServerState(response);
    } else {
      applyServerState(response ?? {});
      applyErrorNotice(response ?? {});
    }
    render();
  }

  for (const button of textureButtons) {
    button.addEventListener('click', () => {
      if (!state.ready || !state.supported) return;
      const texture = button.dataset.texture;
      if (!isValidTextureId(texture)) return;
      const changed = texture !== state.texture;
      void commitApply(texture, state.intensity, ['texture']);
      if (changed && reducedMotion && !reducedMotion.matches) {
        animateSelection(button);
      }
    });
  }

  for (const button of toneButtons) {
    button.addEventListener('click', () => {
      if (!state.ready || !state.supported) return;
      void commitApply(state.texture, state.intensity, ['tone'], button.dataset.tone);
    });
  }

  slider.addEventListener('pointerdown', () => {
    if (!state.ready || !state.supported) return;
    dragCancelled = false;
    pointerDragging = true;
    dragStartValue = state.intensity;
    dragStartActive = state.active;
    dragPreviewed = false;
  });

  slider.addEventListener('keydown', () => { dragCancelled = false; });
  slider.addEventListener('input', () => {
    if (dragCancelled) return render();
    if (!state.ready || !state.supported) return;
    const value = sliderIntensity(slider);
    if (!isValidIntensity(value)) return;
    if (pointerDragging) dragPreviewed = true;
    void previewIntensity(value);
  });

  slider.addEventListener('change', () => {
    // Chrome can dispatch change on popup teardown without a pointerup.
    if (!state.ready || !state.supported || pointerDragging || dragCancelled) return;
    const value = sliderIntensity(slider);
    if (!isValidIntensity(value)) return;
    void commitApply(state.texture, value, ['intensity']);
  });

  slider.addEventListener('pointerup', () => {
    if (!pointerDragging) return;
    const wasPreviewed = dragPreviewed;
    const startValue = Math.round(dragStartValue * 100 / MAX_INTENSITY);
    const startActive = dragStartActive;
    queueMicrotask(() => {
      if (!pointerDragging) return;
      pointerDragging = false;
      dragPreviewed = false;
      const current = sliderIntensity(slider);
      if (!wasPreviewed || !isValidIntensity(current) || Number(slider.value) !== startValue) return;
      if (!startActive) {
        void commitApply(state.texture, dragStartValue, ['intensity']);
      } else {
        void cancelPreview();
      }
    });
  });

  async function cancelPreview(reconnect = false) {
    endPreview();
    const seq = ++uiSeq;
    state.active = dragStartActive;
    state.intensity = dragStartValue;
    render();
    const response = await send({type: 'cancel-preview', reconnect});
    if (seq !== uiSeq || response?.cancelled) return;
    applyServerState(response ?? {});
    if (!response?.ok) applyErrorNotice(response ?? {});
    render();
  }

  function cancelDrag(reconnect = false) {
    if (!pointerDragging) return;
    pointerDragging = false;
    dragCancelled = true;
    if (dragPreviewed) void cancelPreview(reconnect);
    dragPreviewed = false;
  }
  slider.addEventListener('pointercancel', () => cancelDrag());
  root.defaultView?.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !pointerDragging || !dragPreviewed) return;
    event.preventDefault();
    cancelDrag();
  });

  toggleBtn.addEventListener('click', () => {
    if (!state.ready || !state.supported) return;
    if (!state.active) {
      void commitApply(state.texture, state.intensity);
      return;
    }
    const seq = ++uiSeq;
    pendingFields.clear();
    endPreview();
    editor?.discard();
    state.active = false;
    state.noticeMessage = '';
    state.retry = null;
    render();

    void send({type: 'close'}).then(response => {
      if (seq !== uiSeq || response?.cancelled) return;
      applyServerState(response ?? {});
      if (!response?.ok) applyErrorNotice(response ?? {});
      render();
    });
  });

  async function loadState() {
    const seq = ++uiSeq;
    const response = await send({type: 'get-state'});
    if (seq !== uiSeq) return;
    state.ready = true;
    state.noticeMessage = '';
    state.retry = null;
    if (response?.ok) applyServerState(response);
    if (!response?.ok || !state.supported) {
      state.supported = false;
      state.noticeMessage = message('blocked');
    } else if (response.storageLoadFailed) {
      state.noticeMessage = message('loadFailed');
      state.retry = {type:'get-state'};
    }
    render();
  }

  retryBtn.addEventListener('click', () => {
    if (!state.ready || !state.supported || !state.retry) return;
    if (state.retry.type === 'get-state') {
      retryBtn.disabled = true;
      void loadState();
      return;
    }
    const {texture, intensity, fields, tone} = state.retry;
    void commitApply(texture, intensity, fields, tone);
  });

  render();
  const swatchesDone = paintSwatches(root);
  const ready = (async () => {
    try {
      const [tab] = await api.tabs.query({active: true, currentWindow: true});
      const tabId = tab?.id;
      if (!Number.isInteger(tabId)) {
        state.ready = true;
        state.supported = false;
        state.noticeMessage = message('blocked');
        render();
        return;
      }
      state.tabId = tabId;
      await loadState();
    } catch {
      state.ready = true;
      state.supported = false;
      state.noticeMessage = message('blocked');
      render();
    }
  })();

  return {ready, swatchesDone, state};
}

if (typeof document !== 'undefined' && document.getElementById('texture-grid')) {
  initPopup();
}
