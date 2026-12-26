import {FINISH_PRESETS, finishControls, readFinish} from './finish.js';

// A draft belongs to the paper currently on display. The host owns persistence
// and restores the actual preview layer when the editor is dismissed.
export function finishEditor(container, message, {preview, cancel, save, settled}) {
  const doc = container.ownerDocument;
  function element(parent, tag, id, key) {
    const node = doc.createElement(tag);
    if (id) node.id = id;
    if (key) node.textContent = message(key);
    parent.append(node);
    return node;
  }
  function choice(parent, id, key, choices) {
    const label = element(parent, 'label', null, key);
    const select = element(label, 'select', id);
    for (const option of choices) element(select, 'option', null, 'finish_' + option).value = option;
    return select;
  }

  const preset = choice(container, 'finish', 'finishLabel', [...Object.keys(FINISH_PRESETS), 'custom']);
  const details = element(container, 'details', 'finish-details');
  element(details, 'summary', null, 'advanced');
  const appearance = choice(details, 'appearance', 'backgroundLabel', ['auto', 'light', 'dark']);
  const ranges = ['scale', 'contrast', 'base', 'fibers', 'adapt', 'soften'].map((key, i) => {
    const label = element(details, 'label', null, 'finish_' + key);
    const input = element(label, 'input', 'finish-' + key);
    input.type = 'range';
    input.min = i === 0 ? 50 : 0;
    input.max = [250, 200][i] ?? 100;
    const value = element(label, 'span');
    input.oninput = () => {
      const custom = [...finishControls(current())];
      custom[i] = Number(input.value);
      edit({preset: 'custom', custom});
    };
    return {input, value};
  });
  const footer = element(container, 'div', 'finish-actions');
  const reset = element(footer, 'button', 'finish-reset', 'resetFinish');
  const cancelButton = element(footer, 'button', 'finish-cancel', 'cancelFinish');
  const saveButton = element(footer, 'button', 'finish-save', 'saveFinish');
  const status = element(footer, 'span', 'finish-status');
  status.setAttribute('role', 'status');

  let saved = readFinish(), draft, busy = false, disabled = true, frame;
  const current = () => draft ?? saved;
  function render() {
    const entry = current();
    preset.value = entry.preset;
    appearance.value = entry.appearance;
    const knobs = finishControls(entry);
    ranges.forEach(({input, value}, i) => {
      input.value = knobs[i];
      value.textContent = knobs[i] + '%';
      input.setAttribute('aria-valuetext', value.textContent);
    });
    for (const control of container.querySelectorAll('button, select, input')) control.disabled = disabled || busy;
    saveButton.hidden = cancelButton.hidden = !draft;
    details.inert = disabled;
    reset.hidden = disabled;
    status.hidden = !status.textContent;
  }
  function edit(changes) {
    if (disabled || busy) return;
    draft = {...current(), ...changes};
    status.textContent = '';
    render();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => preview(draft));
  }
  function discard() {
    cancelAnimationFrame(frame);
    draft = null;
    status.textContent = '';
    render();
  }
  function dismiss() {
    if (!draft || busy) return;
    discard();
    cancel();
  }
  preset.onchange = () => {
    const custom = current().custom ?? finishControls(current());
    edit(preset.value === 'custom' ? {preset:'custom', custom} : {preset:preset.value, custom:saved.custom});
  };
  appearance.onchange = () => edit({appearance:appearance.value});
  reset.onclick = () => edit({preset:'original', appearance:'auto', custom:saved.custom});
  cancelButton.onclick = dismiss;
  saveButton.onclick = async () => {
    cancelAnimationFrame(frame);
    busy = true;
    render();
    let ok;
    try {
      ok = await save(draft);
    } finally {
      busy = false;
      if (ok) saved = draft;
      draft = null;
      status.textContent = message(ok ? 'finishSaved' : 'saveFailed');
      status.dataset.error = String(!ok);
      render();
      settled?.();
    }
  };
  doc.addEventListener('keydown', event => {
    if (event.key === 'Escape' && draft && !busy) {
      event.preventDefault();
      dismiss();
    }
  });
  return {
    discard, dismiss,
    get busy() { return busy; },
    update(entry, inactive = false) {
      disabled = inactive;
      saved = readFinish(entry);
      render();
    },
  };
}
