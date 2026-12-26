import {finishEngine, readFinish, withFinish} from './finish.js';
import {
  TEXTURE_BY_ID,
  isValidIntensity,
  isValidTextureId,
  isValidTone,
  normalizePreferences,
} from './textures.js';
import {
  applyOverlay,
  closeOverlay,
  inspectOverlay,
  setOverlayIntensity,
} from './overlay.js';

const TITLE_DEFAULT = 'MattePulp';
const TITLE_SHOWN = chrome.i18n.getMessage('shown');
const TITLE_CLOSED = chrome.i18n.getMessage('closed');
const TITLE_UNAVAILABLE = chrome.i18n.getMessage('blocked');

const latest = new Map();
const previews = new Map();
const baselines = new Map();
const renderedTexture = new Map();
const sessionWrites = new Map();
const revoked = new Set();
const restores = new Map();
let lastOrder = 0;

function beginAction(tabId, closing = false) {
  // The isolated world can outlive this worker. Use a cross-context monotonic
  // timestamp, breaking ties for actions within the same clock tick.
  lastOrder = Math.max(lastOrder + 1, Math.floor((performance.timeOrigin + performance.now()) * 1000));
  const token = {closing, order: lastOrder};
  latest.set(tabId, token);
  return token;
}

function sessionKey(tabId) {
  return `active-tab-${tabId}`;
}

function revokedKey(tabId) {
  return `revoked-tab-${tabId}`;
}

// Last resort when both Chrome storage areas reject writes. Only the tab ID
// and a boolean are stored. Wait for commit before reporting a durable block.
async function fallbackMarker(tabId, operation) {
  const name = 'mattepulp-revocations';
  // Do not create a database for normal enables, navigation, or tab removal.
  if (operation !== 'put' && !(await indexedDB.databases()).some(db => db.name === name)) return;
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('tabs');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('tabs', operation === 'get' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('tabs');
        const request = operation === 'put' ? store.put(true, tabId) : store[operation](tabId);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

// A finish save and its possible rollback share one position in the same
// per-tab queue as enables, closes, removals and permission denials.
function queueSessionWrite(tabId, operation) {
  const previous = sessionWrites.get(tabId) ?? Promise.resolve();
  const write = previous.catch(() => {}).then(operation);
  sessionWrites.set(tabId, write);
  return write.finally(() => {
    if (sessionWrites.get(tabId) === write) sessionWrites.delete(tabId);
  });
}

function writeSession(tabId, value, deniedRestore) {
  const key = sessionKey(tabId);
  return queueSessionWrite(tabId, async () => {
    if (value) {
      await chrome.storage.session.set({[key]: value});
      restores.delete(tabId);
      await chrome.storage.local.remove(revokedKey(tabId));
      await fallbackMarker(tabId, 'delete');
      revoked.delete(tabId);
      return;
    }
    // Compare inside the write queue, including when the replacement has identical settings.
    if (deniedRestore && restores.get(tabId) !== deniedRestore) return;
    if (deniedRestore) baselines.delete(tabId);
    try {
      await chrome.storage.session.remove(key).catch(() => chrome.storage.session.set({[key]: null}));
    } catch (error) {
      if (!deniedRestore) throw error;
      // A worker restart loses the in-memory guard, but can retain the stale session record.
      revoked.add(tabId);
      try {
        await chrome.storage.local.set({[revokedKey(tabId)]: true});
      } catch {
        await fallbackMarker(tabId, 'put');
      }
    }
  });
}

async function readSession(tabId) {
  await sessionWrites.get(tabId)?.catch(() => {});
  const key = sessionKey(tabId);
  if (revoked.has(tabId)) return;
  const saved = (await chrome.storage.session.get(key))[key];
  if (!saved) return;
  const blocked = revokedKey(tabId);
  const local = await chrome.storage.local.get(saved.pending ? [blocked, 'finishCommits'] : blocked);
  if (local[blocked] || await fallbackMarker(tabId, 'get')) return;
  if (saved.pending && Array.isArray(local.finishCommits) && local.finishCommits.includes(saved.pending.id)) {
    return {...saved, finish:saved.pending.finish};
  }
  return saved;
}

async function setActionIndicator(tabId, badge, title, token) {
  try {
    if (token !== undefined && latest.get(tabId) !== token) return false;
    await chrome.action.setBadgeText({tabId, text: badge});
    if (token !== undefined && latest.get(tabId) !== token) return false;
    await chrome.action.setTitle({tabId, title});
  } catch {
    // Tab may have closed before the indicator update completed.
  }
  return token === undefined || latest.get(tabId) === token;
}

async function readPreferences() {
  try {
    const stored = await chrome.storage.local.get(['texture', 'intensity', 'tone', 'paperFinishes']);
    const prefs = normalizePreferences(stored);
    return {prefs: paperWithFinish(prefs, stored.paperFinishes?.[prefs.texture]),
      paperFinishes: stored.paperFinishes, loadFailed: false};
  } catch {
    return {prefs: normalizePreferences(null), loadFailed: true};
  }
}

async function runInTopFrame(tabId, func, args) {
  const request = {target: {tabId, frameIds: [0]}, world: 'ISOLATED', func};
  if (args) request.args = args;
  const results = await chrome.scripting.executeScript(request);
  return results?.[0]?.result;
}

function paperWithFinish(paper, finish) {
  const value = normalizePreferences(paper);
  if (finish) value.finish = readFinish(finish);
  return value;
}

async function inspectTab(tabId) {
  const result = await runInTopFrame(tabId, inspectOverlay);
  if (result?.active && isValidTextureId(result.textureId) && isValidIntensity(result.intensity)) {
    return {active: true, ...paperWithFinish({...result, texture: result.textureId}, result.finish)};
  }
  return {active: false};
}

function updateExistingLayer(tabId, {texture, intensity, tone = 'Original', finish}, token) {
  const args = [texture, intensity, tone, token.order];
  if (finish) args.push(finish);
  return runInTopFrame(tabId, setOverlayIntensity, args);
}

async function renderToTab(tabId, paper, tryFastPath, token) {
  const {texture, intensity, tone = 'Original', finish} = paper;
  if (tryFastPath) {
    const fast = await updateExistingLayer(tabId, paper, token);
    if (latest.get(tabId) !== token) return {status: 'cancelled'};
    if (fast?.status === 'shown') {
      renderedTexture.set(tabId, texture);
      return fast;
    }
  }
  if (finish) {
    await runInTopFrame(tabId, finishEngine, [true]);
    if (latest.get(tabId) !== token) return {status:'cancelled'};
  }
  const entry = TEXTURE_BY_ID.get(texture);
  const extra = finish ? [finish] : [];
  const applied = await runInTopFrame(tabId, applyOverlay, [texture, entry.png, intensity, tone, token.order, ...extra]);
  const current = latest.get(tabId);
  if (current !== token) {
    // A replacement document may never have received the close. The same
    // order check keeps this cleanup from deleting a later manual enable.
    if (applied?.status === 'shown' && current?.closed) {
      await runInTopFrame(tabId, closeOverlay, [current.order]);
    }
    return {status: 'cancelled'};
  }
  if (applied?.status === 'shown') renderedTexture.set(tabId, texture);
  return applied;
}

async function restoreBaseline(tabId, baseline, token) {
  if (baseline?.active && isValidTextureId(baseline.texture) && isValidIntensity(baseline.intensity)) {
    const tryFast = renderedTexture.get(tabId) === baseline.texture;
    await renderToTab(tabId, baseline, tryFast, token);
    await setActionIndicator(tabId, '', TITLE_SHOWN, token);
    return;
  }
  await runInTopFrame(tabId, closeOverlay, [token.order]);
  if (latest.get(tabId) !== token) return;
  renderedTexture.delete(tabId);
  await setActionIndicator(tabId, '', TITLE_DEFAULT, token);
}

function appearance(prefs, current = prefs) {
  return {
    texture: current.texture,
    intensity: current.intensity,
    tone: current.tone,
    finish: current.finish ?? null,
    savedTexture: prefs.texture,
    savedIntensity: prefs.intensity,
    savedTone: prefs.tone,
  };
}

// A replacement worker can encounter the old draft before the next reload.
// Reconcile only a live layer, before the popup can carry it into another edit.
async function recoverFinish(tabId, live) {
  if (latest.has(tabId) || renderedTexture.has(tabId) || baselines.has(tabId)) return;
  const token = beginAction(tabId);
  try {
    // The worker can stop during preview or before saveFinish stages pending.
    // Only a session read failure is retryable here. Injection can still be denied.
    let saved;
    try {
      saved = await readSession(tabId);
    } catch {
      return {loadFailed:true};
    }
    if (latest.get(tabId) !== token || saved?.texture !== live.texture) return;
    const paper = paperWithFinish(saved, saved.finish);
    if (live.intensity === paper.intensity && JSON.stringify(live.finish) === JSON.stringify(paper.finish)) return;
    const result = await updateExistingLayer(tabId, paper, token);
    if (latest.get(tabId) === token && result?.status === 'shown') return {paper};
  } finally {
    if (latest.get(tabId) === token) latest.delete(tabId);
  }
}

async function handleGetState(tabId) {
  const {prefs, loadFailed} = await readPreferences();
  try {
    const live = await inspectTab(tabId);
    if (live.active) {
      const recovery = await recoverFinish(tabId, live);
      if (!recovery?.loadFailed) renderedTexture.set(tabId, live.texture);
      await setActionIndicator(tabId, '', TITLE_SHOWN);
      return {
        ok: true,
        supported: true,
        active: true,
        ...appearance(prefs, recovery?.paper ?? live),
        storageLoadFailed: loadFailed || Boolean(recovery?.loadFailed),
      };
    }
    renderedTexture.delete(tabId);
    await setActionIndicator(tabId, '', TITLE_DEFAULT);
    return {
      ok: true,
      supported: true,
      active: false,
      ...appearance(prefs),
      storageLoadFailed: loadFailed,
    };
  } catch {
    await setActionIndicator(tabId, '!', TITLE_UNAVAILABLE);
    return {
      ok: true,
      supported: false,
      active: false,
      ...appearance(prefs),
      storageLoadFailed: loadFailed,
    };
  }
}

async function handlePreview(tabId, paper) {
  const token = beginAction(tabId);
  previews.set(tabId, token);
  try {
    if (!baselines.has(tabId)) {
      const baseline = await inspectTab(tabId);
      if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
      baselines.set(tabId, baseline);
      if (baseline.active) renderedTexture.set(tabId, baseline.texture);
      else renderedTexture.delete(tabId);
    }
    const tryFast = renderedTexture.get(tabId) === paper.texture;
    const result = await renderToTab(tabId, paper, tryFast, token);
    if (latest.get(tabId) !== token || result?.status === 'cancelled') {
      return {ok: false, cancelled: true};
    }
    if (result?.status !== 'shown') throw new Error('Paper unavailable');
    if (!await setActionIndicator(tabId, '', TITLE_SHOWN, token)) return {ok: false, cancelled: true};
    return {ok: true, supported: true, active: true, ...paper};
  } catch {
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    return await handleApplyFailure(tabId, token);
  } finally {
    if (previews.get(tabId) === token) previews.delete(tabId);
    if (latest.get(tabId) === token) latest.delete(tabId);
  }
}

async function handleApply(tabId, paper, persist, fields) {
  const retry = fields ? {...paper, persist, fields} : {...paper, persist};
  const token = beginAction(tabId);
  try {
    let baseline = baselines.get(tabId);
    if (!baseline) {
      baseline = await inspectTab(tabId);
      if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
      baselines.set(tabId, baseline);
      if (baseline.active) renderedTexture.set(tabId, baseline.texture);
      else renderedTexture.delete(tabId);
    }
    // Only commit edited preferences. Defaults shown after a read failure are not user choices.
    const changes = fields ? Object.fromEntries(fields.map(key => [key, paper[key]])) : paper;
    let saved = paper;
    if (fields) {
      const {prefs, paperFinishes, loadFailed} = await readPreferences();
      if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
      // Tone and strength edit the confirmed tab, even if a stale popup sends
      // a visible draft or another tab has changed this paper's defaults.
      const editTab = baseline.active && !fields.includes('texture');
      const confirmed = editTab && !loadFailed ? await readSession(tabId).catch(() => null) : undefined;
      if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
      if (loadFailed || (editTab && confirmed?.texture !== paper.texture)) {
        baselines.delete(tabId);
        await restoreBaseline(tabId, baseline, token);
        return {
          ok: false, supported: true, active: baseline.active,
          errorCode: 'storage-load-failed',
          ...appearance(prefs, baseline.active ? baseline : prefs),
          retry,
        };
      }
      saved = paperWithFinish({...prefs, ...changes}, paperFinishes?.[changes.texture ?? prefs.texture]);
      if (!baseline.active) paper = saved;
      else if (!editTab) paper = paperWithFinish(paper, paperFinishes?.[paper.texture]);
      else {
        baseline = {active:true, ...paperWithFinish(confirmed, confirmed.finish)};
        paper = paperWithFinish({...baseline, ...changes}, baseline.finish);
      }
    }
    const tryFast = renderedTexture.get(tabId) === paper.texture;
    const result = await renderToTab(tabId, paper, tryFast, token);
    if (latest.get(tabId) !== token || result?.status === 'cancelled') {
      return {ok: false, cancelled: true};
    }
    if (result?.status !== 'shown') throw new Error('Paper unavailable');
    if (persist) {
      try {
        await chrome.storage.local.set(changes);
      } catch {
        if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
        baselines.delete(tabId);
        let rollbackSucceeded = true;
        try {
          await restoreBaseline(tabId, baseline, token);
        } catch {
          rollbackSucceeded = false;
        }
        const {prefs} = await readPreferences();
        return {
          ok: false,
          supported: true,
          errorCode: 'storage-save-failed',
          rolledBack: rollbackSucceeded,
          active: baseline.active,
          ...appearance(prefs, baseline.active ? baseline : prefs),
          retry,
        };
      }
      if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    }
    await writeSession(tabId, paper);
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    baselines.delete(tabId);
    if (!await setActionIndicator(tabId, '', TITLE_SHOWN, token)) return {ok: false, cancelled: true};
    const {prefs} = persist ? {prefs: saved} : await readPreferences();
    return {
      ok: true,
      supported: true,
      active: true,
      ...appearance(prefs, paper),
    };
  } catch {
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    return await handleApplyFailure(tabId, token, retry);
  } finally {
    if (latest.get(tabId) === token) latest.delete(tabId);
  }
}

async function handleApplyFailure(tabId, token, retry) {
  baselines.delete(tabId);
  const {prefs} = await readPreferences();
  try {
    const live = await inspectTab(tabId);
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    if (live.active) {
      renderedTexture.set(tabId, live.texture);
      if (!await setActionIndicator(tabId, '', TITLE_SHOWN, token)) return {ok: false, cancelled: true};
      return {
        ok: false,
        supported: true,
        errorCode: 'apply-failed',
        active: true,
        ...appearance(prefs, live),
        retry,
      };
    }
    if (!await setActionIndicator(tabId, '!', TITLE_UNAVAILABLE, token)) return {ok: false, cancelled: true};
    return {
      ok: false,
      supported: true,
      errorCode: 'apply-failed',
      active: false,
      ...appearance(prefs),
      retry,
    };
  } catch {
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    if (!await setActionIndicator(tabId, '!', TITLE_UNAVAILABLE, token)) return {ok: false, cancelled: true};
    return {
      ok: false,
      supported: false,
      errorCode: 'page-unavailable',
      active: false,
      ...appearance(prefs),
    };
  }
}

async function handleCancelPreview(tabId, reconnect = false) {
  let baseline = baselines.get(tabId);
  if (!baseline && (!reconnect || latest.has(tabId))) {
    // The first preview may still be waiting for inspectTab. Leave newer actions alone.
    if (previews.has(tabId) && previews.get(tabId) === latest.get(tabId)) latest.delete(tabId);
    return {ok: true, cancelled: false};
  }
  const token = beginAction(tabId);
  baselines.delete(tabId);
  try {
    if (!baseline) {
      // A replacement worker has no drag baseline. Only undo a visible preview.
      const saved = await readSession(tabId);
      const live = await inspectTab(tabId);
      if (latest.get(tabId) !== token || !live.active) return {ok:false, cancelled:true};
      baseline = saved ? {active:true, ...paperWithFinish(saved, saved.finish)} : {active:false};
    }
    await restoreBaseline(tabId, baseline, token);
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    const {prefs} = await readPreferences();
    return {
      ok: true,
      supported: true,
      active: baseline.active,
      ...appearance(prefs, baseline.active ? baseline : prefs),
    };
  } catch {
    return {ok: false, errorCode: 'cancel-failed'};
  } finally {
    if (latest.get(tabId) === token) latest.delete(tabId);
  }
}

async function handleClose(tabId) {
  const token = beginAction(tabId, true);
  baselines.delete(tabId);
  renderedTexture.delete(tabId);
  try {
    const cleared = await writeSession(tabId, null).then(() => true, () => false);
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    if (!cleared) {
      // Keep the live state consistent with storage and let the user try closing again.
      const live = await handleGetState(tabId);
      return {...live, ok: false, errorCode: 'apply-failed'};
    }
    restores.delete(tabId);
    token.closed = true;
    await runInTopFrame(tabId, closeOverlay, [token.order]);
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    await setActionIndicator(tabId, '', TITLE_CLOSED, token);
    const {prefs} = await readPreferences();
    return {
      ok: true,
      supported: true,
      active: false,
      ...appearance(prefs),
    };
  } catch {
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    await setActionIndicator(tabId, '!', TITLE_UNAVAILABLE, token);
    const {prefs} = await readPreferences();
    return {
      ok: false,
      supported: false,
      errorCode: 'page-unavailable',
      active: false,
      ...appearance(prefs),
    };
  } finally {
    // Keep the close token until another manual action or tab removal supersedes it.
    if (!token.closed && latest.get(tabId) === token) latest.delete(tabId);
  }
}

// Serialize preference merges across windows. Keep the old session readable
// until the same local write stores both the preference and its commit ID.
let finishWrites = Promise.resolve();
async function saveFinish(tabId, baseline, paper, current) {
  const key = sessionKey(tabId);
  const {texture} = paper;
  const {preset, appearance} = paper.finish;
  const stored = await chrome.storage.local.get(['paperFinishes', 'finishCommits']);
  const paperFinishes = withFinish(stored.paperFinishes, texture,
    preset === 'custom' ? paper.finish : {preset, appearance});
  paper.finish = readFinish(paperFinishes[texture]);

  // Retain receipts only for other tabs whose final session write was
  // interrupted. A later save of the same texture must not change those tabs.
  const sessions = await chrome.storage.session.get(null);
  const pending = new Set(Object.values(sessions).map(s => s?.pending?.id));
  pending.delete(sessions[key]?.pending?.id);
  const id = crypto.randomUUID();
  const finishCommits = Array.isArray(stored.finishCommits)
    ? stored.finishCommits.filter(value => pending.has(value)) : [];
  finishCommits.push(id);

  await queueSessionWrite(tabId, async () => {
    if (!current()) return;
    await chrome.storage.session.set({[key]:{...baseline, pending:{id, finish:paper.finish}}});
    let committed = false;
    try {
      if (!current()) return;
      await chrome.storage.local.set({paperFinishes, finishCommits});
      committed = true;
    } finally {
      // Cleanup only. readSession resolves either outcome even if Chrome
      // rejects this write or stops the worker before it can run.
      await chrome.storage.session.set({[key]:committed ? paper : baseline}).catch(() => {});
    }
  });
}

// A finish preview never grants access, enables a tab, or changes its saved session.
async function changeFinish(tabId, type, texture, entry) {
  if (latest.get(tabId)?.closing) return {ok:false, cancelled:true};
  const token = beginAction(tabId);
  const current = () => latest.get(tabId) === token;
  const cancelled = {ok:false, cancelled:true};
  let baseline;
  try {
    const saved = await readSession(tabId);
    if (!current()) return cancelled;
    if (saved?.texture !== texture || !isValidIntensity(saved.intensity)) return cancelled;
    baseline = paperWithFinish(saved, saved.finish);
    const live = await inspectTab(tabId);
    if (!current() || !live.active || live.texture !== texture) return cancelled;
    // A slider drag can discard the draft while it is still visible. Its
    // cancellation must return to the committed paper, including exact opacity.
    baselines.set(tabId, {active:true, ...baseline});
    const paper = type === 'cancel-finish' ? baseline : paperWithFinish(saved, entry);
    const result = await renderToTab(tabId, paper, true, token);
    if (!current()) return cancelled;
    if (result?.status !== 'shown') throw Error('Paper unavailable');
    if (type === 'save-finish') {
      const write = finishWrites.then(() => saveFinish(tabId, baseline, paper, current));
      finishWrites = write.catch(() => {});
      await write;
    }
    return current() ? {ok:true, ...paper} : cancelled;
  } catch {
    if (!current()) return cancelled;
    // A failed read must not strand a visible draft. Only update an existing
    // matching layer, never recreate one after a close or loss of access.
    const previous = baseline ?? baselines.get(tabId);
    if (previous?.texture === texture && !revoked.has(tabId)) {
      const result = await updateExistingLayer(tabId, previous, token).catch(() => {});
      if (!current()) return cancelled;
      if (type === 'cancel-finish' && result?.status === 'shown') return {ok:true, ...previous};
    }
    return {ok:false, errorCode:'storage-save-failed'};
  } finally {
    if (current()) {
      if (type !== 'preview-finish') baselines.delete(tabId);
      latest.delete(tabId);
    }
  }
}

export async function handleMessage(message) {
  const tabId = message?.tabId;
  if (!Number.isInteger(tabId)) return {ok: false, errorCode: 'invalid-tab'};
  switch (message.type) {
    case 'preview-finish':
    case 'save-finish':
    case 'cancel-finish':
      if (!isValidTextureId(message.texture) || (message.type !== 'cancel-finish' &&
          (!message.finish || readFinish(message.finish).preset !== message.finish.preset))) {
        return {ok:false, errorCode:'invalid-input'};
      }
      return changeFinish(tabId, message.type, message.texture, message.finish);
    case 'get-state':
      return handleGetState(tabId);
    case 'preview-intensity':
    case 'apply': {
      const {texture, intensity, tone = 'Original', fields} = message;
      if (fields !== undefined && (!message.persist || !Array.isArray(fields) || !fields.length
          || !fields.every(key => ['texture', 'intensity', 'tone'].includes(key)))) {
        return {ok: false, errorCode: 'invalid-input'};
      }
      if (!isValidTextureId(texture) || !isValidIntensity(intensity) || !isValidTone(tone)) {
        return {ok: false, errorCode: 'invalid-input'};
      }
      const paper = paperWithFinish({texture, intensity, tone}, message.finish);
      return message.type === 'apply'
        ? handleApply(tabId, paper, Boolean(message.persist), fields)
        : handlePreview(tabId, paper);
    }
    case 'cancel-preview':
      return handleCancelPreview(tabId, message.reconnect === true);
    case 'close':
      return handleClose(tabId);
    default:
      return {ok: false, errorCode: 'unknown-message'};
  }
}

async function restoreAfterNavigation(tabId, token, restore) {
  try {
    if (latest.get(tabId) !== token) return;
    // Unreadable storage is not evidence that Chrome refused page access.
    const saved = await readSession(tabId).catch(() => null);
    if (latest.get(tabId) !== token || !saved) return;
    if (!isValidTextureId(saved.texture) || !isValidIntensity(saved.intensity)) {
      await writeSession(tabId, null);
      return;
    }
    const result = await renderToTab(tabId, paperWithFinish(saved, saved.finish), false, token);
    if (latest.get(tabId) !== token) return;
    if (result?.status !== 'shown') throw new Error('Paper unavailable');
    await setActionIndicator(tabId, '', TITLE_SHOWN, token);
  } catch (error) {
    // A hash change can start a restore just before a reload destroys its
    // frame. Chrome can report this before the next loading event.
    if (error?.message === 'Frame with ID 0 was removed.') return;
    // Loading invalidates the document, but a refusal still belongs to the
    // same enabled session until a successful manual action replaces it.
    await writeSession(tabId, null, restore).catch(() => {});
    if (latest.get(tabId) === token) await setActionIndicator(tabId, '!', TITLE_UNAVAILABLE, token);
  } finally {
    if (latest.get(tabId) === token) latest.delete(tabId);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // Navigation must not cancel a manual close between clearing storage and removing the layer.
  if (latest.get(tabId)?.closing) return;
  if (changeInfo.status === 'loading') {
    latest.delete(tabId);
    baselines.delete(tabId);
    renderedTexture.delete(tabId);
  } else if (changeInfo.status === 'complete') {
    if (latest.has(tabId) && !latest.get(tabId).automatic) return;
    const token = beginAction(tabId);
    token.automatic = true;
    // Only automatic restores wait for earlier access decisions. Manual actions
    // and other tabs remain independent.
    const restore = restores.get(tabId) ?? {pending: Promise.resolve()};
    restores.set(tabId, restore);
    const pending = restore.pending.then(() => restoreAfterNavigation(tabId, token, restore));
    restore.pending = pending;
    return pending.finally(() => {
      if (restores.get(tabId) === restore && restore.pending === pending) restores.delete(tabId);
    });
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  restores.delete(tabId);
  const token = beginAction(tabId);
  baselines.delete(tabId);
  renderedTexture.delete(tabId);
  void writeSession(tabId, null).catch(() => {}).finally(() => {
    revoked.delete(tabId);
    void chrome.storage.local.remove(revokedKey(tabId)).catch(() => {});
    void fallbackMarker(tabId, 'delete').catch(() => {});
    if (latest.get(tabId) === token) latest.delete(tabId);
  });
});

// A popup can be destroyed before pagehide delivers any messages. The port
// disconnects even then. Explicit save/cancel and other controls disarm it.
chrome.runtime.onConnect?.addListener(port => {
  const [kind, tab, texture] = port.name.split('/');
  const tabId = Number(tab);
  if (!['finish', 'intensity'].includes(kind) || !Number.isInteger(tabId) || !isValidTextureId(texture)) return;
  let armed = true;
  port.onMessage.addListener(value => { if (value === 'done') armed = false; });
  port.onDisconnect.addListener(() => {
    if (!armed) return;
    if (kind === 'finish') void changeFinish(tabId, 'cancel-finish', texture);
    else void handleCancelPreview(tabId);
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch(() => sendResponse({ok: false, errorCode: 'unexpected-error'}));
  return true;
});
