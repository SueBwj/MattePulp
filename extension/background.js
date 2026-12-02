import {matches} from './rules.js';
import {textureData} from './texture.js';
import {toggleOverlay} from './overlay.js';

const ports = new Set();
chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'paper') return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.onMessage.addListener(async originalRules => {
    const {rules = []} = await chrome.storage.local.get('rules');
    if (JSON.stringify(rules) !== originalRules) {
      try { port.postMessage('remove'); } catch { ports.delete(port); }
    }
  });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.rules) {
    for (const port of ports) {
      try { port.postMessage('remove'); } catch { ports.delete(port); }
    }
  }
});

chrome.action.onClicked.addListener(async tab => {
  if (!tab.id) return;
  try {
    const {rules = []} = await chrome.storage.local.get('rules');
    if (!rules.some(rule => matches(rule, tab.url))) {
      await chrome.action.setBadgeText({tabId: tab.id, text: '!'});
      await chrome.action.setTitle({tabId: tab.id, title: '当前网页不在启用的规则中。右键扩展图标并选择选项以管理规则。'});
      return;
    }
    // The isolated extension world can load data URLs that the page's CSP blocks for CSS.
    const [probe] = await chrome.scripting.executeScript({
      target: {tabId: tab.id}, world: 'MAIN', args: [textureData],
      func: texture => new Promise(resolve => {
        const image = new Image();
        image.onload = () => resolve(true);
        image.onerror = () => resolve(false);
        image.src = texture;
      })
    });
    if (!probe.result) throw new Error('Texture blocked');
    const [result] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: toggleOverlay, args: [tab.url, textureData, JSON.stringify(rules)]});
    await chrome.action.setBadgeText({tabId: tab.id, text: ''});
    await chrome.action.setTitle({tabId: tab.id, title: result.result});
  } catch {
    await chrome.action.setBadgeText({tabId: tab.id, text: '!'});
    await chrome.action.setTitle({tabId: tab.id, title: '无法在此网页显示纸层。'});
  }
});
