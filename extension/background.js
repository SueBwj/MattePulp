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

function beginAction(tabId, closing = false) {
  const token = {closing};
  latest.set(tabId, token);
  return token;
}

function sessionKey(tabId) {
  return `active-tab-${tabId}`;
}

function revokedKey(tabId) {
  return `revoked-tab-${tabId}`;
}

function writeSession(tabId, value, revoke = false) {
  const key = sessionKey(tabId);
  const previous = sessionWrites.get(tabId) ?? Promise.resolve();
  // Queue invalidation and re-enabling together so a late failure cannot block a newer enable.
  const write = previous.catch(() => {}).then(async () => {
    if (value) {
      await chrome.storage.session.set({[key]: value});
      await chrome.storage.local.remove(revokedKey(tabId));
      revoked.delete(tabId);
      return;
    }
    try {
      await chrome.storage.session.remove(key).catch(() => chrome.storage.session.set({[key]: null}));
    } catch (error) {
      if (!revoke) throw error;
      // A worker restart loses the in-memory guard, but can retain the stale session record.
      revoked.add(tabId);
      await chrome.storage.local.set({[revokedKey(tabId)]: true});
    }
  });
  sessionWrites.set(tabId, write);
  return write.finally(() => {
    if (sessionWrites.get(tabId) === write) sessionWrites.delete(tabId);
  });
}

async function readSession(tabId) {
  await sessionWrites.get(tabId)?.catch(() => {});
  const key = sessionKey(tabId);
  if (revoked.has(tabId)) return;
  const saved = (await chrome.storage.session.get(key))[key];
  if (!saved) return;
  const blocked = revokedKey(tabId);
  if ((await chrome.storage.local.get(blocked))[blocked]) return;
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

async function renderToTab(tabId, {texture, intensity, tone = 'Original', finish}, tryFastPath, token) {
  const extra = finish ? [finish] : [];
  if (tryFastPath) {
    const fast = await runInTopFrame(tabId, setOverlayIntensity, [texture, intensity, tone, ...extra]);
    if (token !== undefined && latest.get(tabId) !== token) return {status: 'cancelled'};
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
  const applied = await runInTopFrame(tabId, applyOverlay, [texture, entry.png, intensity, tone, ...extra]);
  if (latest.get(tabId) !== token) {
    // An injection dispatched before close can reach the document after closeOverlay.
    if (applied?.status === 'shown' && latest.get(tabId)?.closed) await runInTopFrame(tabId, closeOverlay);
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
  await runInTopFrame(tabId, closeOverlay);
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

async function handleGetState(tabId) {
  const {prefs, loadFailed} = await readPreferences();
  try {
    const live = await inspectTab(tabId);
    if (live.active) {
      renderedTexture.set(tabId, live.texture);
      await setActionIndicator(tabId, '', TITLE_SHOWN);
      return {
        ok: true,
        supported: true,
        active: true,
        ...appearance(prefs, live),
        storageLoadFailed: loadFailed,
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
      if (loadFailed) {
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
      if (fields.includes('texture')) paper = paperWithFinish(paper, paperFinishes?.[paper.texture]);
      if (!baseline.active) paper = saved;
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

async function handleCancelPreview(tabId) {
  const baseline = baselines.get(tabId);
  if (!baseline) {
    // The first preview may still be waiting for inspectTab. Leave newer actions alone.
    if (previews.has(tabId) && previews.get(tabId) === latest.get(tabId)) latest.delete(tabId);
    return {ok: true, cancelled: false};
  }
  const token = beginAction(tabId);
  baselines.delete(tabId);
  try {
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
    token.closed = true;
    await runInTopFrame(tabId, closeOverlay);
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

// A finish preview never grants access, enables a tab, or changes its saved session.
// Read the committed tab record on each action so cancellation survives worker sleep.
let finishWrites = Promise.resolve();
async function changeFinish(tabId, type, texture, entry) {
  if (latest.get(tabId)?.closing) return {ok:false, cancelled:true};
  const token = beginAction(tabId);
  const current = () => latest.get(tabId) === token;
  const cancelled = {ok:false, cancelled:true};
  let baseline, sessionChanged = false;
  try {
    const saved = await readSession(tabId);
    if (!current()) return cancelled;
    if (saved?.texture !== texture || !isValidIntensity(saved.intensity)) return cancelled;
    baseline = paperWithFinish(saved, saved.finish);
    const live = await inspectTab(tabId);
    if (!current() || !live.active || live.texture !== texture) return cancelled;
    const paper = type === 'cancel-finish' ? baseline : paperWithFinish(saved, entry);
    const result = await renderToTab(tabId, paper, true, token);
    if (!current()) return cancelled;
    if (result?.status !== 'shown') throw Error('Paper unavailable');
    if (type === 'save-finish') {
      // Serialize read-modify-write across windows. Write local preferences last.
      const save = async () => {
        const stored = await chrome.storage.local.get('paperFinishes');
        if (!current()) return;
        const {preset, appearance} = paper.finish;
        const paperFinishes = withFinish(stored.paperFinishes, texture,
          preset === 'custom' ? paper.finish : {preset, appearance});
        paper.finish = readFinish(paperFinishes[texture]);
        await chrome.storage.session.set({[sessionKey(tabId)]:paper});
        sessionChanged = true;
        if (current()) await chrome.storage.local.set({paperFinishes});
      };
      const write = finishWrites.then(save);
      finishWrites = write.catch(() => {});
      await write;
    }
    return current() ? {ok:true, ...paper} : cancelled;
  } catch {
    if (!current()) return cancelled;
    if (sessionChanged) await chrome.storage.session.set({[sessionKey(tabId)]:baseline}).catch(() => {});
    if (baseline && current()) await renderToTab(tabId, baseline, true, token).catch(() => {});
    return {ok:false, errorCode:'storage-save-failed'};
  } finally {
    if (current()) latest.delete(tabId);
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
      return handleCancelPreview(tabId);
    case 'close':
      return handleClose(tabId);
    default:
      return {ok: false, errorCode: 'unknown-message'};
  }
}

async function restoreAfterNavigation(tabId) {
  const token = beginAction(tabId);
  try {
    const saved = await readSession(tabId);
    if (latest.get(tabId) !== token || !saved) return;
    if (!isValidTextureId(saved.texture) || !isValidIntensity(saved.intensity)) {
      await writeSession(tabId, null);
      return;
    }
    const result = await renderToTab(tabId, paperWithFinish(saved, saved.finish), false, token);
    if (latest.get(tabId) !== token) return;
    if (result?.status !== 'shown') throw new Error('Paper unavailable');
    await setActionIndicator(tabId, '', TITLE_SHOWN, token);
  } catch {
    if (latest.get(tabId) !== token) return;
    await writeSession(tabId, null, true).catch(() => {});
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
    return restoreAfterNavigation(tabId);
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  const token = beginAction(tabId);
  baselines.delete(tabId);
  renderedTexture.delete(tabId);
  void writeSession(tabId, null).catch(() => {}).finally(() => {
    revoked.delete(tabId);
    void chrome.storage.local.remove(revokedKey(tabId)).catch(() => {});
    if (latest.get(tabId) === token) latest.delete(tabId);
  });
});

// A popup can be destroyed before pagehide delivers any messages. The port
// disconnects even then. Explicit save/cancel and other controls disarm it.
chrome.runtime.onConnect?.addListener(port => {
  const [kind, tab, texture] = port.name.split('/');
  const tabId = Number(tab);
  if (kind !== 'finish' || !Number.isInteger(tabId) || !isValidTextureId(texture)) return;
  let armed = true;
  port.onMessage.addListener(value => { if (value === 'done') armed = false; });
  port.onDisconnect.addListener(() => {
    if (armed) void changeFinish(tabId, 'cancel-finish', texture);
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch(() => sendResponse({ok: false, errorCode: 'unexpected-error'}));
  return true;
});
