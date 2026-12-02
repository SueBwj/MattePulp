import {handleRuleRequest, keyField, matches, readPaperRevision, readRuleState, ruleErrorMessage, vaultField} from './rules.js';
import {textureData} from './texture.js';
import {toggleOverlay} from './overlay.js';

const ports = new Set();
const accessReady = chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
let pending = Promise.resolve();

// A single writer keeps simultaneous options pages from overwriting each other's changes.
function enqueue(operation) {
  const result = pending.then(() => accessReady).then(operation);
  pending = result.then(() => {}, () => {});
  return result;
}

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html') || request?.channel !== 'rules') return false;
  enqueue(() => handleRuleRequest(request)).then(state => respond({state}), error => respond({error: ruleErrorMessage(error)}));
  return true;
});
function removePaper(port) {
  try { port.postMessage('remove'); } catch { ports.delete(port); }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'paper') return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.onMessage.addListener(revision => {
    enqueue(async () => {
      const current = await readPaperRevision();
      if (!current || current !== revision) removePaper(port);
    }).catch(() => removePaper(port));
  });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if ((area === 'local' && changes[vaultField]) || (area === 'session' && changes[keyField] && !changes[keyField].newValue)) {
    for (const port of ports) removePaper(port);
  }
});

chrome.action.onClicked.addListener(tab => {
  if (!tab.id) return;
  enqueue(async () => {
    const state = await readRuleState();
    if (state.mode !== 'open') {
      await chrome.action.setBadgeText({tabId: tab.id, text: '!'});
      await chrome.action.setTitle({tabId: tab.id, title: '请右键点击扩展图标并打开选项，解锁网址规则。'});
      return;
    }
    if (!state.rules.some(rule => matches(rule, tab.url))) {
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
    const [result] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: toggleOverlay, args: [tab.url, textureData, state.paperRevision]});
    await chrome.action.setBadgeText({tabId: tab.id, text: ''});
    await chrome.action.setTitle({tabId: tab.id, title: result.result});
  }).catch(async () => {
    await chrome.action.setBadgeText({tabId: tab.id, text: '!'});
    await chrome.action.setTitle({tabId: tab.id, title: '无法在此网页显示纸层。'});
  });
});
