import {texturePng as classic} from './texture.js';
import {texturePng as weave} from './texture-WhisperWeave.js';
import {texturePng as parchment} from './texture-Parchment.js';
import {texturePng as vellum} from './texture-VellumMist.js';
const textures = [classic, weave, parchment, vellum];
import {toggleOverlay} from './overlay.js';

let nextAction = 0;
const latest = new Map();

chrome.action.onClicked.addListener(tab => {
  const tabId = tab.id;
  if (tabId == null) return;
  const token = ++nextAction;
  latest.set(tabId, token);
  chrome.scripting.executeScript({
    target: {tabId, frameIds: [0]}, world: 'ISOLATED', func: toggleOverlay, args: [textures]
  }).then(async ([result]) => {
    if (latest.get(tabId) !== token || result.result === 'cancelled') return;
    if (result.result !== 'shown' && result.result !== 'closed') throw new Error('Paper unavailable');
    const title = result.result === 'shown' ? '已显示当前页纸层。刷新或离开页面后需重新点击。' : '已关闭当前页纸层。';
    await chrome.action.setBadgeText({tabId, text: ''});
    await chrome.action.setTitle({tabId, title});
  }).catch(async () => {
    if (latest.get(tabId) !== token) return;
    await chrome.action.setBadgeText({tabId, text: '!'});
    await chrome.action.setTitle({tabId, title: '无法在此网页显示纸层。'});
  }).finally(() => { if (latest.get(tabId) === token) latest.delete(tabId); });
});
