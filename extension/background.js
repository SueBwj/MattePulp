import {textureData} from './texture.js';
import {prepareOverlay, showOverlay, discardOverlay} from './overlay.js';

let nextAction = 0;
const latest = new Map();

async function toggle(tabId, token) {
  const [prepared] = await chrome.scripting.executeScript({
    target: {tabId, frameIds: [0]}, func: prepareOverlay, args: [token]
  });
  if (prepared.result === 'closed') return '已关闭当前页纸层。';
  const target = {tabId, documentIds: [prepared.documentId]};
  try {
    const [probe] = await chrome.scripting.executeScript({
      target, world: 'MAIN', args: [textureData],
      func: texture => new Promise(resolve => {
        const image = new Image();
        image.onload = () => resolve(true);
        image.onerror = () => resolve(false);
        image.src = texture;
      })
    });
    const [result] = await chrome.scripting.executeScript({
      target, func: showOverlay, args: [token, probe.result, textureData]
    });
    if (!result.result) throw new Error('Paper unavailable');
  } catch (error) {
    try { await chrome.scripting.executeScript({target, func: discardOverlay, args: [token]}); }
    catch { /* The original document may already be gone. */ }
    throw error;
  }
  return '已显示当前页纸层。刷新或离开页面后需重新点击。';
}

chrome.action.onClicked.addListener(tab => {
  const tabId = tab.id;
  if (tabId == null) return;
  const token = ++nextAction;
  latest.set(tabId, token);
  toggle(tabId, token).then(async title => {
    if (latest.get(tabId) !== token) return;
    await chrome.action.setBadgeText({tabId, text: ''});
    await chrome.action.setTitle({tabId, title});
  }, async () => {
    if (latest.get(tabId) !== token) return;
    await chrome.action.setBadgeText({tabId, text: '!'});
    await chrome.action.setTitle({tabId, title: '无法在此网页显示纸层。'});
  }).finally(() => { if (latest.get(tabId) === token) latest.delete(tabId); });
});
