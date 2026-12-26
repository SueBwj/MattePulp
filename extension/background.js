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

let nextAction = 0;
const latest = new Map();
const previews = new Map();
const baselines = new Map();
const renderedTexture = new Map();
const sessionWrites = new Map();

function sessionKey(tabId) {
  return `active-tab-${tabId}`;
}

function writeSession(tabId, value) {
  const key = sessionKey(tabId);
  const previous = sessionWrites.get(tabId) ?? Promise.resolve();
  const write = previous.catch(() => {}).then(() => value
    ? chrome.storage.session.set({[key]: value})
    // If removal fails, overwrite the stale restore record in the same write queue.
    : chrome.storage.session.remove(key).catch(() => chrome.storage.session.set({[key]: null})));
  sessionWrites.set(tabId, write);
  return write.finally(() => {
    if (sessionWrites.get(tabId) === write) sessionWrites.delete(tabId);
  });
}

async function readSession(tabId) {
  await sessionWrites.get(tabId)?.catch(() => {});
  const key = sessionKey(tabId);
  return (await chrome.storage.session.get(key))[key];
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
    const stored = await chrome.storage.local.get(['texture', 'intensity', 'tone']);
    return {prefs: normalizePreferences(stored), loadFailed: false};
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

async function inspectTab(tabId) {
  const result = await runInTopFrame(tabId, inspectOverlay);
  if (result?.active && isValidTextureId(result.textureId) && isValidIntensity(result.intensity)) {
    return {active: true, ...normalizePreferences({...result, texture: result.textureId})};
  }
  return {active: false};
}

async function renderToTab(tabId, {texture, intensity, tone = 'Original'}, tryFastPath, token) {
  if (tryFastPath) {
    const fast = await runInTopFrame(tabId, setOverlayIntensity, [texture, intensity, tone]);
    if (token !== undefined && latest.get(tabId) !== token) return {status: 'cancelled'};
    if (fast?.status === 'shown') {
      renderedTexture.set(tabId, texture);
      return fast;
    }
  }
  const entry = TEXTURE_BY_ID.get(texture);
  const applied = await runInTopFrame(tabId, applyOverlay, [texture, entry.png, intensity, tone]);
  if (applied?.status === 'shown') renderedTexture.set(tabId, texture);
  return applied;
}

async function restoreBaseline(tabId, baseline) {
  if (baseline?.active && isValidTextureId(baseline.texture) && isValidIntensity(baseline.intensity)) {
    const tryFast = renderedTexture.get(tabId) === baseline.texture;
    await renderToTab(tabId, baseline, tryFast);
    await setActionIndicator(tabId, '', TITLE_SHOWN);
    return;
  }
  await runInTopFrame(tabId, closeOverlay);
  renderedTexture.delete(tabId);
  await setActionIndicator(tabId, '', TITLE_DEFAULT);
}

function appearance(prefs, current = prefs) {
  return {
    texture: current.texture,
    intensity: current.intensity,
    tone: current.tone,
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
  const token = ++nextAction;
  latest.set(tabId, token);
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

async function handleApply(tabId, paper, persist) {
  const token = ++nextAction;
  latest.set(tabId, token);
  try {
    let baseline = baselines.get(tabId);
    if (!baseline) {
      baseline = await inspectTab(tabId);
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
    if (persist) {
      try {
        await chrome.storage.local.set(paper);
      } catch {
        if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
        baselines.delete(tabId);
        let rollbackSucceeded = true;
        try {
          await restoreBaseline(tabId, baseline);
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
          retry: {...paper, persist: true},
        };
      }
      if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    }
    await writeSession(tabId, paper);
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    baselines.delete(tabId);
    await setActionIndicator(tabId, '', TITLE_SHOWN);
    const {prefs} = persist ? {prefs: paper} : await readPreferences();
    return {
      ok: true,
      supported: true,
      active: true,
      ...appearance(prefs, paper),
    };
  } catch {
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    return await handleApplyFailure(tabId, token, {...paper, persist: Boolean(persist)});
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
  const token = ++nextAction;
  latest.set(tabId, token);
  baselines.delete(tabId);
  try {
    await restoreBaseline(tabId, baseline);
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
  const token = ++nextAction;
  latest.set(tabId, token);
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
    await runInTopFrame(tabId, closeOverlay);
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    await setActionIndicator(tabId, '', TITLE_CLOSED);
    const {prefs} = await readPreferences();
    return {
      ok: true,
      supported: true,
      active: false,
      ...appearance(prefs),
    };
  } catch {
    if (latest.get(tabId) !== token) return {ok: false, cancelled: true};
    await setActionIndicator(tabId, '!', TITLE_UNAVAILABLE);
    const {prefs} = await readPreferences();
    return {
      ok: false,
      supported: false,
      errorCode: 'page-unavailable',
      active: false,
      ...appearance(prefs),
    };
  } finally {
    if (latest.get(tabId) === token) latest.delete(tabId);
  }
}

export async function handleMessage(message) {
  const tabId = message?.tabId;
  if (!Number.isInteger(tabId)) return {ok: false, errorCode: 'invalid-tab'};
  switch (message.type) {
    case 'get-state':
      return handleGetState(tabId);
    case 'preview-intensity':
    case 'apply': {
      const {texture, intensity, tone = 'Original'} = message;
      if (!isValidTextureId(texture) || !isValidIntensity(intensity) || !isValidTone(tone)) {
        return {ok: false, errorCode: 'invalid-input'};
      }
      const paper = {texture, intensity, tone};
      return message.type === 'apply'
        ? handleApply(tabId, paper, Boolean(message.persist))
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
  const token = ++nextAction;
  latest.set(tabId, token);
  try {
    const saved = await readSession(tabId);
    if (latest.get(tabId) !== token || !saved) return;
    if (!isValidTextureId(saved.texture) || !isValidIntensity(saved.intensity)) {
      await writeSession(tabId, null);
      return;
    }
    const result = await renderToTab(tabId, normalizePreferences(saved), false);
    if (latest.get(tabId) !== token) return;
    if (result?.status !== 'shown') throw new Error('Paper unavailable');
    await setActionIndicator(tabId, '', TITLE_SHOWN, token);
  } catch {
    if (latest.get(tabId) !== token) return;
    await writeSession(tabId, null).catch(() => {});
    if (latest.get(tabId) === token) await setActionIndicator(tabId, '!', TITLE_UNAVAILABLE, token);
  } finally {
    if (latest.get(tabId) === token) latest.delete(tabId);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    latest.set(tabId, ++nextAction);
    baselines.delete(tabId);
    renderedTexture.delete(tabId);
  } else if (changeInfo.status === 'complete') {
    return restoreAfterNavigation(tabId);
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  const token = ++nextAction;
  latest.set(tabId, token);
  baselines.delete(tabId);
  renderedTexture.delete(tabId);
  void writeSession(tabId, null).catch(() => {}).finally(() => {
    if (latest.get(tabId) === token) latest.delete(tabId);
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch(() => sendResponse({ok: false, errorCode: 'unexpected-error'}));
  return true;
});
