import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm, readFile, writeFile, mkdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';

console.log('Approved plan: toolbar popup (manual-on) with 8 paper textures, 0%-100% intensity, and local preference storage');
const chrome = process.argv[2];
const evidence = resolve(process.argv[3]);
if (!chrome || !process.argv[3]) throw new Error('Usage: node extension.mjs CHROME EVIDENCE');
let profile, child, browser, browserHttp, debugSession, fixtureServer;

async function within(promise, label, ms = 15000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function startChrome(restore = false) {
  const display = process.env.MATTEPULP_HEADLESS ? '--headless=new' : '--start-maximized';
  child = spawn(
    chrome,
    [
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-sync',
      '--enable-unsafe-extension-debugging',
      '--remote-debugging-port=0',
      display,
      ...(process.env.MATTEPULP_HEADLESS ? ['--use-mock-keychain'] : []),
      ...(restore ? ['--restore-last-session'] : ['about:blank']),
    ],
    {stdio: ['ignore', 'ignore', 'pipe']},
  );
  let output = '';
  const ws = await new Promise((resolveUrl, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome did not expose a debugging endpoint')), 20000);
    const fail = error => { clearTimeout(timer); reject(error); };
    child.once('error', fail);
    child.once('exit', code => fail(new Error(`Chrome exited before startup: ${code}`)));
    child.stderr.on('data', data => {
      output += data.toString();
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolveUrl(match[1]); }
    });
  });
  if (process.env.MATTEPULP_PIDFILE) await writeFile(process.env.MATTEPULP_PIDFILE, String(child.pid));
  browserHttp = ws.replace('ws://', 'http://').replace(/\/devtools\/browser\/.*/, '');
  try {
    browser = await connect(ws);
  } catch (error) {
    await stopChrome();
    throw error;
  }
}

async function stopChrome() {
  const running = () => child?.pid && child.exitCode === null && child.signalCode === null;
  const exited = running() ? once(child, 'exit') : null;
  try {
    if (browser) {
      try { await within(browser.call('Browser.close'), 'Browser close', 5000); }
      catch (error) { if (error.message !== 'DevTools connection closed' && running()) child.kill(); }
    } else if (running()) child.kill();
    if (exited) {
      try { await within(exited, 'Browser exit', 5000); }
      catch {
        if (running()) child.kill('SIGKILL');
        await within(exited, 'Forced browser exit', 5000);
      }
    }
  } finally {
    browser?.close();
    browser = undefined;
    child = undefined;
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolveOpen, reject) => {
    const timer = setTimeout(() => {
      socket.onopen = null;
      socket.onerror = () => {};
      socket.onclose = null;
      try { socket.close(); } catch {}
      reject(Error('DevTools WebSocket handshake timed out'));
    }, 5000);
    socket.onopen = () => { clearTimeout(timer); resolveOpen(); };
    socket.onerror = () => { clearTimeout(timer); try { socket.close(); } catch {} reject(Error('DevTools WebSocket handshake failed')); };
    socket.onclose = () => { clearTimeout(timer); reject(Error('DevTools WebSocket closed during handshake')); };
  });
  let next = 0;
  const pending = new Map();
  const events = new Map();
  const contexts = [];
  socket.onclose = () => {
    for (const [, reject] of pending.values()) reject(new Error('DevTools connection closed'));
    pending.clear();
  };
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.executionContextCreated') contexts.push(message.params.context);
    if (message.method === 'Runtime.executionContextsCleared') contexts.length = 0;
    if (message.method && events.has(message.method)) {
      events.get(message.method)(message.params);
      events.delete(message.method);
    }
    if (!message.id || !pending.has(message.id)) return;
    const [resolveCall, reject] = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolveCall(message.result);
  };
  return {
    contexts,
    event: name => new Promise(resolveEvent => events.set(name, resolveEvent)),
    call: (method, params = {}, sessionId) => new Promise((resolveCall, reject) => {
      const id = ++next;
      pending.set(id, [resolveCall, reject]);
      socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
    }),
    close: () => socket.close(),
  };
}

function readValue(result) {
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

const evalIn = async (page, expression) => readValue(await page.call('Runtime.evaluate', {
  expression, awaitPromise: true, returnByValue: true,
}));

const snap = async (page, name) => {
  const bytes = Buffer.from((await page.call('Page.captureScreenshot', {format: 'png'})).data, 'base64');
  await writeFile(join(evidence, name), bytes);
  return createHash('sha256').update(bytes).digest('hex');
};

async function pageFor(url) {
  const target = await browser.call('Target.createTarget', {url: 'about:blank'});
  const {targetInfos} = await browser.call('Target.getTargets');
  assert(targetInfos.some(info => info.targetId === target.targetId));
  const version = await fetch(browserHttp + '/json/list').then(r => r.json());
  const page = await connect(version.find(info => info.id === target.targetId).webSocketDebuggerUrl);
  await page.call('Page.enable');
  const loaded = page.event('Page.loadEventFired');
  await page.call('Page.navigate', {url});
  await within(loaded, 'Page load');
  return {page, id: target.targetId};
}

async function workerFor(id) {
  const {page} = await pageFor(`chrome-extension://${id}/manifest.json`);
  return page;
}

const overlayNode = `Array.from(document.documentElement.children).find(e => e.getAttribute('aria-hidden') === 'true' && e.style.position === 'fixed' && e.style.pointerEvents === 'none')`;
const overlay = `Boolean(${overlayNode})`;

async function observeVisiblePaper(page) {
  const state = await evalIn(page, `(() => {
    const canvas = ${overlayNode};
    if (!canvas) return {visible: false, painted: false};
    const style = getComputedStyle(canvas);
    const rect = canvas.getBoundingClientRect();
    const visible = style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
    const pixels = canvas.getContext('2d').getImageData(0, 0, Math.min(32, canvas.width), Math.min(32, canvas.height)).data;
    return {visible, painted: pixels.some((value, index) => index % 4 === 3 && value > 0)};
  })()`);
  if (!state.visible || !state.painted) return {...state, changesPixels: false};
  const screenshot = async () => (await page.call('Page.captureScreenshot', {format: 'png', clip: {x: 800, y: 500, width: 128, height: 128, scale: 1}})).data;
  const shown = await screenshot();
  await evalIn(page, `(() => { const canvas = ${overlayNode}; window.__paperVisibility = [canvas.style.getPropertyValue('visibility'), canvas.style.getPropertyPriority('visibility')]; canvas.style.setProperty('visibility', 'hidden', 'important'); })()`);
  try {
    await within(evalIn(page, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'), 'Paper visibility paint');
    return {...state, changesPixels: shown !== await screenshot()};
  } finally {
    await evalIn(page, `(() => { const canvas = ${overlayNode}; const [value, priority] = window.__paperVisibility; if (value) canvas.style.setProperty('visibility', value, priority); else canvas.style.removeProperty('visibility'); delete window.__paperVisibility; })()`);
  }
}

async function waitOverlayState(page, expected) {
  const result = await page.call('Runtime.evaluate', {
    expression: `new Promise((resolve, reject) => {
      const check = () => ${overlay};
      if (check() === ${expected}) return resolve(check());
      const observer = new MutationObserver(() => {
        if (check() === ${expected}) { observer.disconnect(); clearTimeout(timer); resolve(check()); }
      });
      observer.observe(document.documentElement, {childList: true});
      const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Paper layer did not reach expected state')); }, 10000);
    })`,
    awaitPromise: true,
    returnByValue: true,
  });
  return readValue(result);
}

async function waitForPopupTarget(extensionId, present) {
  const popupUrl = `chrome-extension://${extensionId}/popup.html`;
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const targets = await fetch(browserHttp + '/json/list').then(r => r.json());
    const found = targets.find(item => item.url === popupUrl);
    if (present && found) return found;
    if (!present && !found) return null;
    await new Promise(resolveDelay => setTimeout(resolveDelay, 30));
  }
  throw new Error(present ? 'Extension popup did not open' : 'Extension popup did not close');
}

async function waitForWorker(extensionId, predicate, label) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const {targetInfos} = await within(browser.call('Target.getTargets'), label, Math.max(1, end - Date.now()));
    const workers = targetInfos.filter(info => info.type === 'service_worker' && info.url.startsWith(`chrome-extension://${extensionId}/`));
    if (predicate(workers)) return;
    await new Promise(resolveDelay => setTimeout(resolveDelay, 30));
  }
  throw Error(label);
}

async function openPopup(extensionId) {
  const {targetInfos} = await browser.call('Target.getTargets', {filter: [{type: 'tab', exclude: false}]});
  const tab = targetInfos.find(info => info.embedderData?.tabActive);
  assert(tab, 'An active browser tab is required to open the popup');
  await browser.call('Extensions.triggerAction', {id: extensionId, targetId: tab.targetId});
  const info = await waitForPopupTarget(extensionId, true);
  const popup = await connect(info.webSocketDebuggerUrl);
  await popup.call('Page.enable');
  const end = Date.now() + 15000;
  let pillState = null;
  while (Date.now() < end) {
    try {
      pillState = await within(
        evalIn(popup, `document.readyState === 'complete' ? (document.getElementById('status-pill')?.dataset?.state || null) : null`),
        'Poll popup state',
        2000,
      );
      if (pillState && pillState !== 'loading') break;
    } catch {}
    await new Promise(resolveDelay => setTimeout(resolveDelay, 30));
  }
  assert(pillState && pillState !== 'loading', `Popup did not finish loading (state=${pillState})`);
  // Allow swatch canvases to finish painting.
  await evalIn(popup, `new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  return popup;
}

async function closePopup(extensionId, popup) {
  try { await evalIn(popup, 'window.close()'); } catch {}
  popup.close();
  await waitForPopupTarget(extensionId, false);
}

async function popupState(popup) {
  return evalIn(popup, `({
    statusState: document.getElementById('status-pill').dataset.state,
    statusText: document.getElementById('status-pill').textContent,
    tone: document.querySelector('[data-tone][aria-pressed=true]')?.dataset.tone,
    selectedTexture: document.querySelector('.texture-card[aria-pressed="true"]')?.dataset.texture ?? null,
    intensity: Number(document.getElementById('intensity-slider').value),
    intensityText: document.getElementById('intensity-value').textContent,
    toggleState: document.getElementById('toggle-btn').dataset.state,
    toggleText: document.getElementById('toggle-btn').textContent,
    toggleDisabled: document.getElementById('toggle-btn').disabled,
    sliderDisabled: document.getElementById('intensity-slider').disabled,
    allTexturesDisabled: Array.from(document.querySelectorAll('.texture-card')).every(b => b.disabled),
    noticeHidden: document.getElementById('notice').hidden,
    noticeText: document.getElementById('notice-text').textContent,
    retryHidden: document.getElementById('retry-btn').hidden,
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
  })`);
}

async function popupCenter(popup, selector) {
  return evalIn(popup, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Missing element ' + ${JSON.stringify(selector)});
    const r = el.getBoundingClientRect();
    return {x: r.left + r.width / 2, y: r.top + r.height / 2};
  })()`);
}

async function clickInPopup(popup, selector) {
  const rect = await popupCenter(popup, selector);
  await popup.call('Input.dispatchMouseEvent', {type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1});
  await popup.call('Input.dispatchMouseEvent', {type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1});
}

async function dragSlider(popup, fraction, release = true) {
  const rect = await evalIn(popup, `(() => {
    const el = document.getElementById('intensity-slider');
    const r = el.getBoundingClientRect();
    const currentFraction = (Number(el.value) - Number(el.min)) / (Number(el.max) - Number(el.min));
    return {
      startX: r.left + 8 + currentFraction * (r.width - 16),
      endX: r.left + 8 + ${fraction} * (r.width - 16),
      y: r.top + r.height / 2,
      startValue: Number(el.value),
    };
  })()`);
  assert(Math.abs(rect.endX - rect.startX) > 20, 'Slider drag must move by a non-zero horizontal distance');
  await popup.call('Input.dispatchMouseEvent', {type: 'mousePressed', x: rect.startX, y: rect.y, button: 'left', clickCount: 1});
  const steps = 6;
  for (let i = 1; i <= steps; i++) {
    const x = rect.startX + ((rect.endX - rect.startX) * i) / steps;
    await popup.call('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y: rect.y, button: 'left', buttons: 1});
    await new Promise(resolveStep => setTimeout(resolveStep, 25));
  }
  if (!release) return rect;
  await popup.call('Input.dispatchMouseEvent', {type: 'mouseReleased', x: rect.endX, y: rect.y, button: 'left', clickCount: 1});
}

async function waitPopupCondition(popup, predicateExpr, label) {
  return within(evalIn(popup, `new Promise((resolve, reject) => {
    const end = Date.now() + 10000;
    const check = async () => {
      let val;
      try { val = await (${predicateExpr}); }
      catch (error) { reject(error); return; }
      if (val) return resolve(val);
      if (Date.now() > end) return reject(new Error(${JSON.stringify(label)} + ' failed'));
      setTimeout(check, 25);
    };
    check();
  })`), label);
}

async function sendKey(target, key, code, windowsVirtualKeyCode, text) {
  await target.call('Input.dispatchKeyEvent', {
    type: text ? 'keyDown' : 'rawKeyDown',
    key,
    code,
    windowsVirtualKeyCode,
    ...(text ? {text, unmodifiedText: text} : {}),
  });
  await target.call('Input.dispatchKeyEvent', {type: 'keyUp', key, code, windowsVirtualKeyCode});
}

const pickerAnimations = "document.getElementById('texture-grid').getAnimations({subtree: true})";

async function checkPaperGrid(popup) {
  assert.equal(await evalIn(popup, `${pickerAnimations}.length`), 0, 'Open without animation');
  await waitPopupCondition(popup, `[...document.querySelectorAll('.swatch')].every(canvas =>
    canvas.getContext('2d').getImageData(0, 0, 1, 1).data[3] === 255)`, 'Paint paper samples');
  const matches = await evalIn(popup, `(async () => {
    const {TEXTURES} = await import(chrome.runtime.getURL('textures.js'));
    const cards = [...document.querySelectorAll('.texture-card')];
    return Promise.all(cards.map(async (card, i) => {
      const {id, png} = TEXTURES[i];
      const label = chrome.i18n.getMessage(id);
      const sample = card.querySelector('canvas');
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const ref = document.createElement('canvas');
      ref.width = 184;
      ref.height = 48;
      const ctx = ref.getContext('2d');
      ctx.fillStyle = '#f4f0e8';
      ctx.fillRect(0, 0, 184, 48);
      for (let pass = 0; pass < 2; pass++) ctx.drawImage(image, 0, 0, 184, 48, 0, 0, 184, 48);
      const expected = ctx.getImageData(0, 0, 184, 48).data;
      const actual = sample.getContext('2d').getImageData(0, 0, 184, 48).data;
      return card.dataset.texture === id && card.innerText.trim() === label &&
        sample.width === 184 && sample.height === 48 && actual.every((v, j) => v === expected[j]);
    }));
  })()`);
  assert.deepEqual(matches, Array(8).fill(true), 'All labels and double-painted 30% crops match');
  const layout = await evalIn(popup, `(() => {
    const cards = [...document.querySelectorAll('.texture-card')];
    const labels = cards.map(card => card.querySelector('.texture-name'));
    const originals = labels.map(label => label.textContent);
    const names = ['Transparentpapier', 'ライスペーパー', 'Sunbaked Parchment', 'Baumwollpapier',
      'Maulbeerpapier', 'Whisper Weave', 'Parchemin', 'Algodón'];
    const errors = [];
    for (const width of [320, 400]) {
      document.body.style.width = width + 'px';
      for (const scale of [1, 1.25, 2]) {
        document.body.style.zoom = scale;
        for (const texts of [originals, names]) {
          labels.forEach((label, i) => {
            label.style.fontFamily = texts === names ? 'Verdana, system-ui' : '';
            label.textContent = texts[i];
          });
          cards.forEach((card, i) => {
            const [sample, label, check] = [...card.children].map(el => el.getBoundingClientRect());
            const box = card.getBoundingClientRect();
            const pair = cards[i - i % 2].getBoundingClientRect();
            const grid = document.getElementById('texture-grid').getBoundingClientRect();
            const minWidth = width === 320 ? 54 : 66;
            const height = width === 400 ? 48 : card.matches(':lang(de)') ? 32 : 36;
            if (sample.width / scale < minWidth || sample.width / scale > 184 ||
                Math.abs(sample.height / scale - height) >= 1 ||
                box.top !== pair.top || box.left < grid.left || box.right > grid.right ||
                sample.bottom >= label.top || check.bottom >= label.top ||
                check.right >= sample.right || check.top <= sample.top || label.bottom >= box.bottom ||
                card.scrollWidth > card.clientWidth || labels[i].scrollWidth > labels[i].clientWidth) {
              errors.push({width, scale, overflow: texts[i], sample:sample.width / scale, card:box.width / scale});
            }
            const range = document.createRange();
            for (const word of texts[i].matchAll(/[^ ]+/g)) {
              range.setStart(labels[i].firstChild, word.index);
              range.setEnd(labels[i].firstChild, word.index + word[0].length);
              if (range.getClientRects().length > 1) errors.push({width, scale, split: word[0]});
            }
          });
        }
      }
    }
    document.body.style.zoom = '';
    document.body.style.width = '';
    labels.forEach((label, i) => { label.style.fontFamily = ''; label.textContent = originals[i]; });
    return errors;
  })()`);
  assert.deepEqual(layout, [], 'Paper names fit without broken words at 320/400px and 100%, 125%, 200% zoom');
  await waitPopupCondition(popup, `Math.abs(innerWidth - document.body.offsetWidth) <= 1 &&
    document.documentElement.scrollHeight <= innerHeight + 1`, 'Popup auto-resize after zoom');
  const size = await evalIn(popup, '({width: innerWidth, height: innerHeight})');
  assert(Math.abs(size.width - 400) <= 1 && size.height <= 600, JSON.stringify(size));
  const {nodes} = await popup.call('Accessibility.getFullAXTree');
  const toggle = nodes.find(node => node.role.value === 'switch');
  assert.equal(toggle.name.value, await evalIn(popup, "chrome.i18n.getMessage('tabScope') + ' ' + chrome.i18n.getMessage('texture')"));
  assert.equal(toggle.properties.find(p => p.name === 'checked').value.value, 'false');
  const buttons = nodes.filter(node => node.role.value === 'button' && node.properties?.some(p => p.name === 'pressed'));
  // The accessibility tree lists nodes by depth, independent of keyboard order.
  const accessible = buttons.map(node => [node.name.value, node.properties.find(p => p.name === 'pressed').value.value]);
  const expected = await evalIn(popup, `[...document.querySelectorAll('.texture-card,[data-tone]')].map(card => {
    const key = card.dataset.texture || card.dataset.tone;
    return [chrome.i18n.getMessage(key), String(key === 'ClassicMatte' || key === 'Original')];
  })`);
  assert.deepEqual(accessible.sort(), expected.sort());
  console.log('Paper grid pixels and layout passed', size);
}

async function checkSelectionMotion(popup) {
  const media = value => popup.call('Emulation.setEmulatedMedia', {
    features: [{name: 'prefers-reduced-motion', value}],
  });
  await media('no-preference');
  const motion = await evalIn(popup, `(() => {
    const [classic, weave] = document.querySelectorAll('.texture-card');
    weave.click();
    classic.click();
    weave.click();
    const animations = ${pickerAnimations};
    const frame = p => {
      for (const a of animations) {
        a.pause();
        a.currentTime = p * 340;
      }
      const matrix = new DOMMatrix(getComputedStyle(weave.querySelector('canvas')).transform);
      const tick = getComputedStyle(weave.querySelector('path'));
      return [matrix.f, matrix.b, Number(tick.opacity), parseFloat(tick.strokeDashoffset)];
    };
    const frames = [0.2, 0.39, 0.52, 0.8].map(frame);
    frame(0.39);
    return {
      targets: animations.map(a => [a.effect.target.closest('button').dataset.texture, a.effect.getTiming().duration]),
      checks: [...document.querySelectorAll('.texture-check')].filter(el => getComputedStyle(el).visibility === 'visible').length,
      frames,
    };
  })()`);
  assert.deepEqual(motion.targets, [['WhisperWeave', 340], ['WhisperWeave', 340]]);
  assert.equal(motion.checks, 1);
  const [before, lift, corner, settle] = motion.frames;
  assert.equal(before[2], 0);
  assert(Math.abs(lift[0] + 3) < 0.01 && Math.abs(lift[1] + 0.1) < 0.001);
  assert(lift[3] > 10 && lift[3] < 15 && Math.abs(corner[3] - 10) < 0.01);
  assert(Math.abs(settle[0]) < 0.01 && settle[3] > 0 && settle[3] < 10);
  await snap(popup, 'after-popup-lift.png');
  await media('reduce');
  await waitPopupCondition(popup, `${pickerAnimations}.length === 0`, 'Cancel lift when reduced motion changes');
  await evalIn(popup, "document.querySelector('.texture-card').focus()");
  await sendKey(popup, 'Enter', 'Enter', 13, '\r');
  assert.equal((await popupState(popup)).selectedTexture, 'ClassicMatte');
  assert.equal(await evalIn(popup, `${pickerAnimations}.length`), 0, 'Reduced motion selection');
  await media('no-preference');
  await sendKey(popup, 'Enter', 'Enter', 13, '\r');
  assert.equal(await evalIn(popup, `${pickerAnimations}.length`), 0, 'Selecting current paper stays still');
}

async function status(worker, ...keys) {
  return within(evalIn(worker, `new Promise((resolve, reject) => {
    const end = Date.now() + 10000;
    const check = async () => {
      try {
        const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
        const title = await chrome.action.getTitle({tabId: tab.id});
        if (${JSON.stringify(keys)}.some(key => chrome.i18n.getMessage(key) === title)) return resolve({title, badge: await chrome.action.getBadgeText({tabId: tab.id})});
        if (Date.now() > end) return reject(Error(title));
        setTimeout(check, 20);
      } catch (error) { reject(error); }
    };
    check();
  })`), 'Action status');
}

async function readStorage(worker) {
  return evalIn(worker, `chrome.storage.local.get(null)`);
}

// The strict-image-policy regression uses identical reading content with and without the policy.
async function cspFixture(strict, extensionId, worker) {
  const name = strict ? 'strict' : 'normal';
  const {targetId} = await browser.call('Target.createTarget', {url: 'about:blank'});
  const targets = await fetch(browserHttp + '/json/list').then(r => r.json());
  const page = await connect(targets.find(info => info.id === targetId).webSocketDebuggerUrl);
  try {
    await page.call('Page.enable');
    await page.call('Emulation.setDeviceMetricsOverride', {width: 1000, height: 700, deviceScaleFactor: 1, mobile: false});
    await page.call('Fetch.enable', {patterns: [{urlPattern: 'https://paper.test/*'}]});
    const request = page.event('Fetch.requestPaused');
    const loaded = page.event('Page.loadEventFired');
    const navigating = page.call('Page.navigate', {url: `https://paper.test/read/${name}`});
    const {requestId} = await within(request, 'CSP request');
    const responseHeaders = [{name: 'Content-Type', value: 'text/html; charset=utf-8'}];
    if (strict) {
      responseHeaders.push({
        name: 'Content-Security-Policy',
        value: "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'",
      });
    }
    const body = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Terms and definitions</title><main><h1>HTTP Semantics</h1><p>HTTP is a family of stateless, application-level, request/response protocols that share a generic interface, extensible semantics, and self-descriptive messages.</p></main></html>';
    await page.call('Fetch.fulfillRequest', {
      requestId, responseCode: 200, responseHeaders, body: Buffer.from(body).toString('base64'),
    });
    await navigating;
    await within(loaded, 'CSP fixture load');
    await browser.call('Target.activateTarget', {targetId});
    await evalIn(page, `window.imageViolations = []; document.addEventListener('securitypolicyviolation', event => {
      if (event.effectiveDirective === 'img-src') imageViolations.push({blocked: event.blockedURI, disposition: event.disposition});
    })`);
    const screenshot = async phase => {
      const {data} = await page.call('Page.captureScreenshot', {format: 'png', clip: {x: 30, y: 180, width: 128, height: 128, scale: 1}});
      const bytes = Buffer.from(data, 'base64');
      await writeFile(join(evidence, `${name}-${phase}.png`), bytes);
      return createHash('sha256').update(bytes).digest('hex');
    };
    const before = await screenshot('before');

    // Opening the popup must be strictly read-only (no DOM writes until the user acts).
    const popup = await openPopup(extensionId);
    assert.equal(await evalIn(page, overlay), false, `${name}: opening popup must not draw before selection`);
    const ui = await popupState(popup);
    assert.equal(ui.statusState, 'off');
    assert.equal(ui.overflowX, false);

    await clickInPopup(popup, '#toggle-btn');
    await waitOverlayState(page, true);
    const result = await status(worker, 'shown', 'blocked');
    const after = await screenshot('after');
    const imageViolations = await evalIn(page, 'imageViolations');
    console.log('Paper on reading page:', JSON.stringify({name, before, after, ...result, imageViolations}));
    assert.notEqual(after, before, `${name}: enabling paper must change rendered pixels`);
    assert.equal(result.badge, '');
    assert.deepEqual(imageViolations, [], 'Drawing the bundled tile must not load a blocked image');

    if (strict) {
      const icon = (await readFile(resolve('extension/icon-128.png'))).toString('base64');
      const blocked = await within(evalIn(page, `Promise.all([
        new Promise(resolve => document.addEventListener('securitypolicyviolation', event => {
          if (event.effectiveDirective === 'img-src') resolve({blocked: event.blockedURI, disposition: event.disposition});
        })),
        new Promise(resolve => {
          const image = new Image();
          image.onerror = () => resolve('error');
          image.onload = () => resolve('load');
          image.src = 'data:image/png;base64,${icon}';
        })
      ])`), 'Page image policy enforcement');
      assert.deepEqual(blocked, [{blocked: 'data', disposition: 'enforce'}, 'error']);
      console.log('Page image policy still enforced:', JSON.stringify(blocked));
    }

    await clickInPopup(popup, '#toggle-btn');
    await waitOverlayState(page, false);
    await status(worker, 'closed');
    await closePopup(extensionId, popup);
    const closed = await screenshot('closed');
    assert.equal(closed, before, `${name}: closing must restore the reading pixels`);
    console.log('Paper closed:', JSON.stringify({name, closed}));
    return after;
  } finally {
    page.close();
    await browser.call('Target.closeTarget', {targetId});
  }
}

let studioPixels;
async function checkStudioPixels(page) {
  const {strengths, tones, hidden, restored} = await evalIn(page, `(() => {
    const canvas = document.querySelector('#paper');
    const range = document.querySelector('#intensity');
    const context = canvas.getContext('2d');
    function sample() {
      const data = context.getImageData(0, 0, 64, 64).data;
      let alpha = 0, warmth = 0;
      for (let i = 0; i < data.length; i += 4) {
        alpha += data[i+3];
        warmth += data[i] - data[i+2];
      }
      return {alpha, warmth};
    }
    document.querySelector('[value=none]').click();
    const hidden = getComputedStyle(canvas).display === 'none';
    const strengths = [];
    for (let n = 0; n <= 100; n++) {
      range.value = n;
      range.dispatchEvent(new Event('input'));
      strengths.push(sample().alpha);
    }
    const tones = ['Original', 'LightWarm', 'WarmPaper'].map(value => {
      document.querySelector('#tone [value=' + value + ']').click();
      return {...sample(), pixels: [...context.getImageData(0, 0, 64, 64).data]};
    });
    return {strengths, tones, hidden, restored: !canvas.hidden && canvas.style.clipPath === 'none'};
  })()`);
  studioPixels = tones.map(t => Buffer.from(t.pixels));
  assert(hidden && restored, 'Changing strength must leave original-only mode');
  assert.equal(strengths[0], 0, 'Zero strength must fully clear the paper');
  // Canvas rounds each pixel to an 8-bit alpha channel. One UI step is 0.765 alpha units.
  assert(strengths.slice(1).every((a, i) => a >= strengths[i]), 'Strength must never decrease opacity');
  for (const [percent, alpha] of strengths.entries()) {
    assert(Math.abs(alpha - strengths[100] * percent / 100) <= 64 * 64, 'Unexpected alpha at ' + percent + '%');
  }
  assert(Math.abs(strengths[50] / strengths[100] - 0.5) < 0.01);
  assert(Math.abs(strengths[100] / (64 * 64 * 255) - 0.30) < 0.02);
  assert(tones.every(({alpha}) => alpha === strengths.at(-1)), 'Changing tone must preserve opacity');
  assert(tones[0].warmth < tones[1].warmth && tones[1].warmth < tones[2].warmth,
    'Each warmer tone must increase red relative to blue');
}

async function readDownload(file) {
  for (let attempt = 0; ; attempt++) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT' || attempt >= 200) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}

async function checkStudioSettings(page) {
  const {root} = await page.call('DOM.getDocument');
  const {nodeId} = await page.call('DOM.querySelector', {nodeId: root.nodeId, selector: '#file'});
  const input = join(profile, 'import.json');
  const state = () => evalIn(page, `[
    document.querySelector('#cards [aria-pressed=true]').value,
    document.querySelector('#tone [aria-pressed=true]').value,
    Number(document.querySelector('#intensity').value),
    JSON.parse(localStorage.getItem('MattePulp.paper'))
  ]`);
  async function load(contents) {
    await writeFile(input, contents);
    await evalIn(page, "document.querySelector('#note').textContent = ''");
    await page.call('DOM.setFileInputFiles', {nodeId, files: [input]});
    await waitPopupCondition(page,
      "document.querySelector('#file').files.length === 0 && document.querySelector('#note').textContent",
      'Read and clear the selected settings file');
  }

  // Older desktop settings omit tone. Only the three paper preferences belong in browser storage.
  const original = {texture: 'RicePaper', intensity: 15, enabled: false, exclusions: ['reader.exe'],
    schedule: {timed: true, start: '22:30', end: '06:00'}, future: {label: '保留', values: [null, 0]}};
  await load(JSON.stringify(original));
  const imported = await state();
  assert.deepEqual(imported, ['RicePaper', 'Original', 50, {texture:'RicePaper', tone:'Original', intensity:15}]);

  const other = {texture: 'CottonRag', intensity: 20, tone: 'LightWarm'};
  for (const [reason, contents] of [
    ['syntax', '{'], ['array', '[]'], ['oversize', JSON.stringify(other).padEnd(1024*1024+1)],
    ...[{intensity:-1}, {intensity:31}, {intensity:15.55}, {intensity:'17'}, {texture:'Unknown'}, {tone:'toString'}]
      .map(fields => [JSON.stringify(fields), JSON.stringify({...other, ...fields})]),
  ]) {
    await load(contents);
    assert.deepEqual(await state(), imported, 'Invalid import changed preferences: ' + reason);
  }

  const edited = {texture:'BambooLaid', tone:'WarmPaper', intensity:1.5};
  await evalIn(page, `(() => {
    document.querySelector('[value=BambooLaid]').click();
    document.querySelector('[value=WarmPaper]').click();
    const range = document.querySelector('#intensity');
    range.value = 5;
    range.dispatchEvent(new Event('input'));
  })()`);
  assert.deepEqual(await state(), ['BambooLaid', 'WarmPaper', 5, edited]);
  const downloadPath = await mkdtemp(join(profile, 'export-'));
  await browser.call('Browser.setDownloadBehavior', {behavior: 'allow', downloadPath});
  try {
    await evalIn(page, "document.querySelector('#save').click()");
    const exported = await readDownload(join(downloadPath, 'settings.json'));
    assert.deepEqual(exported, {...original, ...edited});
    await evalIn(page, "document.querySelector('#reset').click()");
    await load(JSON.stringify(exported));
    assert.deepEqual(await state(), ['BambooLaid', 'WarmPaper', 5, edited]);
  } finally {
    await browser.call('Browser.setDownloadBehavior', {behavior:'default'});
  }

  await evalIn(page, "document.querySelector('#reset').click()");
  assert.deepEqual(await state(), ['ClassicMatte', 'Original', 67,
    {texture:'ClassicMatte', tone:'Original', intensity:20}]);
  await load(JSON.stringify(other));
  assert(await evalIn(page, "document.querySelector('#save').disabled"));
  await load(JSON.stringify(original));
  assert(await evalIn(page, "!document.querySelector('#save').disabled"));
  const desktop = {...original, intensity:20, paperFinishes:{
    RicePaper:{preset:'fiber', appearance:'dark', futureKey:2},
    FuturePaper:{preset:'future'}, BambooLaid:{preset:'coarse', appearance:'light'},
  }};
  await load(JSON.stringify(desktop));
  assert.equal(await evalIn(page, "document.querySelector('#finish').value"), 'fiber');
  const edit = async (id, value, event = 'change') => evalIn(page, `(() => {
    const input = document.getElementById('${id}');
    input.value = '${value}';
    input.dispatchEvent(new Event('${event}'));
    return new Promise(resolve => requestAnimationFrame(() => resolve(true)));
  })()`);
  const pixels = () => evalIn(page, "document.querySelector('#paper').getContext('2d').getImageData(0,0,16,16).data.join(',')");
  const before = await pixels();
  await edit('finish', 'adaptive');
  await edit('appearance', 'auto');
  const light = await pixels();
  assert.notEqual(light, before);
  await evalIn(page, "document.querySelector('#dark').click()");
  assert.notEqual(await pixels(), light);
  await edit('appearance', 'light');
  assert.equal(await pixels(), light);
  await evalIn(page, "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
  assert.equal(await pixels(), before);
  await evalIn(page, "document.querySelector('#finish-details').open = true");
  const custom = [123, 130, 74, 40, 25, 55];
  for (const [i,key] of ['scale','contrast','base','fibers','adapt','soften'].entries()) {
    await edit('finish-' + key, custom[i], 'input');
  }
  await evalIn(page, "document.querySelector('#finish-save').click()");
  const saved = (await state())[3];
  assert.deepEqual(saved.paperFinishes.RicePaper, {preset:'custom', appearance:'dark', custom});
  assert.equal(saved.intensity, 20);
  await edit('finish', 'fine');
  await evalIn(page, `Storage.prototype.oldSet = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw Error('quota'); };
    document.querySelector('#finish-save').click();
    Storage.prototype.setItem = Storage.prototype.oldSet;`);
  assert.equal(await evalIn(page, "document.querySelector('#finish-status').dataset.error"), 'true');
  assert.deepEqual((await state())[3], saved);
  await evalIn(page, "document.querySelector('#finish-reset').click(); document.querySelector('#finish-save').click()");
  const reset = (await state())[3];
  assert.deepEqual(reset, {...saved, paperFinishes:{...saved.paperFinishes,
    RicePaper:{preset:'original', appearance:'auto', custom}}});
  const finishesPath = await mkdtemp(join(profile, 'finishes-'));
  await browser.call('Browser.setDownloadBehavior', {behavior:'allow', downloadPath:finishesPath});
  try {
    await evalIn(page, "document.querySelector('#preset').click()");
    const preset = await readDownload(join(finishesPath, 'matte-pulp-appearance.json'));
    assert.deepEqual(preset, reset);
    await load(JSON.stringify(preset));
    await evalIn(page, "document.querySelector('#save').click()");
    const full = await readDownload(join(finishesPath, 'settings.json'));
    assert.deepEqual(full, {...desktop, tone:'Original', paperFinishes:{...desktop.paperFinishes,
      RicePaper:{...reset.paperFinishes.RicePaper, futureKey:2}}});
  } finally {
    await browser.call('Browser.setDownloadBehavior', {behavior:'default'});
  }
  await evalIn(page, "document.querySelector('#finish-details').open = false");
  await load(JSON.stringify(original));
  console.log('Studio finish preview, cancellation, precision, failure, reset and both exports passed.');
  console.log('Studio settings import, invalid-file rollback, local storage, download and reset passed.');
}

async function checkNavigationRaces(extensionId, page, background) {
  const tabId = await background('chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => tab.id)');
  const key = 'active-tab-' + tabId;
  const session = () => background(`chrome.storage.session.get('${key}').then(data => data['${key}'] ?? null)`);
  const reload = async () => {
    const loaded = page.event('Page.loadEventFired');
    await page.call('Page.reload');
    await within(loaded, 'Navigation race reload');
  };
  async function delayRestore() {
    await background(`(() => {
      const execute = chrome.scripting.executeScript.bind(chrome.scripting);
      const started = Promise.withResolvers(), release = Promise.withResolvers(), done = Promise.withResolvers();
      globalThis.restoreGate = {started:started.promise, release:release.resolve, deny:release.reject, done:done.promise};
      chrome.scripting.executeScript = async request => {
        if (request.target.tabId !== ${tabId} || request.func.name !== 'applyOverlay') return execute(request);
        chrome.scripting.executeScript = execute;
        started.resolve(request.args[0]);
        await release.promise;
        const result = await execute(request);
        done.resolve(result[0]?.result);
        return result;
      };
    })()`);
    await reload();
    return within(background('restoreGate.started'), 'Automatic injection');
  }

  await background("chrome.storage.local.set({texture:'Parchment',intensity:20.2,tone:'Original'})");
  const popup = await trackedPopup(extensionId);
  const toggle = async () => {
    await clickInPopup(popup, '#toggle-btn');
    assert.equal(await evalIn(popup, 'lastResponse.then(response => response.ok)'), true);
  };
  await toggle();
  await background("chrome.storage.local.set({texture:'ClassicMatte',intensity:15})");
  assert.equal(await delayRestore(), 'Parchment');
  await toggle();
  assert.equal((await popupState(popup)).statusState, 'off');
  await toggle();
  const late = await within(background('restoreGate.release(); restoreGate.done'), 'Late injection');
  assert.equal(late.status, 'cancelled');
  assert.equal(await evalIn(page, overlay), true);
  const open = await popupState(popup);
  await closePopup(extensionId, popup);
  const reopened = await openPopup(extensionId);
  const live = await popupState(reopened);
  await closePopup(extensionId, reopened);
  const saved = await session();
  for (const ui of [open, live]) {
    assert.deepEqual([ui.statusState, ui.selectedTexture, ui.intensity], ['on', 'ClassicMatte', 50]);
  }
  assert.deepEqual(saved, {texture:'ClassicMatte', intensity:15, tone:'Original'});
  assert.deepEqual(await background('chrome.storage.local.get(null)'), saved);
  console.log('Late restore cancelled. Popup, reopened popup and storage agree:', saved);

  await background(`(() => {
    const local = chrome.storage.local, get = local.get.bind(local);
    globalThis.markerRead = new Promise(resolve => {
      local.get = async key => {
        if (key !== 'revoked-tab-${tabId}') return get(key);
        local.get = get;
        resolve();
        throw Error('Injected marker read failure');
      };
    });
  })()`);
  await reload();
  await within(background('markerRead'), 'Failed marker read');
  assert.equal(await evalIn(page, overlay), false);
  await reload();
  const retained = await session();
  assert.deepEqual(retained, saved);
  await waitOverlayState(page, true);
  console.log('Session after transient marker read failure:', retained);

  assert.equal(await delayRestore(), 'ClassicMatte');
  await background(`(() => {
    restoreGate.cleared = new Promise(resolve => {
      const onChange = changes => {
        if (!changes['${key}']) return;
        chrome.storage.session.onChanged.removeListener(onChange);
        resolve();
      };
      chrome.storage.session.onChanged.addListener(onChange);
    });
    const listener = (id, change) => {
      if (id !== ${tabId} || change.status !== 'loading') return;
      chrome.tabs.onUpdated.removeListener(listener);
      restoreGate.deny(Error('Injected access denial'));
    };
    chrome.tabs.onUpdated.addListener(listener);
  })()`);
  await reload();
  await within(background('restoreGate.cleared'), 'Clear denied session');
  assert.equal(await session(), null);
  assert.equal(await evalIn(page, overlay), false);
  console.log('Denial during loading cleared the old session and left the page off.');
  await background("chrome.storage.local.set({texture:'ClassicMatte',intensity:20,tone:'LightWarm'})");
}

async function checkCancellation(extensionId, url, worker) {
  const {page, id} = await pageFor(url);
  await browser.call('Target.activateTarget', {targetId:id});
  // Wait for the worker to handle a message before instrumenting its storage API.
  await closePopup(extensionId, await openPopup(extensionId));
  const sw = await extensionWorker(extensionId);
  const {sessionId} = await browser.call('Target.attachToTarget', {targetId:sw.targetId, flatten:true});
  const background = expression => browser.call('Runtime.evaluate',
    {expression, awaitPromise:true, returnByValue:true}, sessionId).then(readValue);
  try {
    await background(`(async () => {
      const local = chrome.storage.local;
      await local.set({texture:'Parchment', intensity:20.2, tone:'WarmPaper', future:{keep:true}});
      const get = local.get.bind(local);
      local.get = keys => {
        local.get = get;
        return Promise.reject(Error('Injected preference read failure'));
      };
    })()`);
    const recovery = await trackedPopup(extensionId);
    assert.equal((await popupState(recovery)).noticeHidden, false);
    await clickInPopup(recovery, '[data-tone=LightWarm]');
    assert.equal(await evalIn(recovery, 'window.lastResponse.then(response => response.ok)'), true);
    assert.deepEqual(await readStorage(worker),
      {texture:'Parchment', intensity:20.2, tone:'LightWarm', future:{keep:true}});
    assert.equal((await popupState(recovery)).selectedTexture, 'Parchment');
    await waitOverlayState(page, true);
    await clickInPopup(recovery, '#toggle-btn');
    await evalIn(recovery, 'window.lastResponse');
    await waitOverlayState(page, false);
    await closePopup(extensionId, recovery);
    await background("chrome.storage.local.remove(['tone','future'])");
    await background("chrome.storage.local.set({texture:'ClassicMatte',intensity:20})");
    console.log('Tone-only edit recovered Parchment at 20.2 after a failed preference read.');
    const popup = await openPopup(extensionId);
    await background(`(() => {
      const execute = chrome.scripting.executeScript.bind(chrome.scripting);
      const ready = Promise.withResolvers(), release = Promise.withResolvers();
      globalThis.inspectStarted = ready.promise;
      globalThis.releaseInspect = release.resolve;
      chrome.scripting.executeScript = async request => {
        if (request.func.name !== 'inspectOverlay') return execute(request);
        chrome.scripting.executeScript = execute;
        const live = await execute(request);
        ready.resolve();
        await release.promise;
        return live;
      };
    })()`);
    await evalIn(popup, `(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = msg => globalThis[msg.type === 'close' ? 'closeResult' : msg.type] = send(msg);
      const slider = document.querySelector('#intensity-slider');
      slider.dispatchEvent(new PointerEvent('pointerdown'));
      slider.value = 80;
      slider.dispatchEvent(new Event('input'));
    })()`);
    await within(background('inspectStarted'), 'Delayed preview');
    await evalIn(popup, `document.querySelector('#intensity-slider').dispatchEvent(new PointerEvent('pointercancel'))`);
    await within(evalIn(popup, "window['cancel-preview']"), 'Cancel before inspection completes');
    await background('releaseInspect()');
    await within(evalIn(popup, "Promise.all([window['preview-intensity'],window['cancel-preview']])"), 'Cancelled preview');
    assert.equal(await evalIn(page, overlay), false);
    const ui = await popupState(popup);
    assert.equal(ui.statusState, 'off');
    assert.equal(ui.intensity, 67);
    assert.equal(ui.tone, 'Original');
    await clickInPopup(popup, '[data-tone=LightWarm]');
    await evalIn(popup, 'window.apply');
    assert.deepEqual(await readStorage(worker), {texture:'ClassicMatte', intensity:20, tone:'LightWarm'});
    await waitOverlayState(page, true);
    await background(`(() => {
      const remove = chrome.storage.session.remove.bind(chrome.storage.session);
      const pending = Promise.withResolvers();
      globalThis.removing = pending.promise;
      chrome.storage.session.remove = async key => {
        chrome.storage.session.remove = remove;
        await new Promise(resolve => {
          const listener = (tabId, change) => {
            if (key !== 'active-tab-' + tabId || change.status !== 'complete') return;
            chrome.tabs.onUpdated.removeListener(listener);
            resolve();
          };
          chrome.tabs.onUpdated.addListener(listener);
          pending.resolve();
        });
        throw Error('Injected remove failure');
      };
    })()`);
    await clickInPopup(popup, '#toggle-btn');
    await within(background('removing'), 'Session removal started');
    await page.call('Page.reload');
    assert.equal(await within(evalIn(popup, 'window.closeResult.then(response => response.ok)'), 'Close during navigation'), true);
    assert.equal(await evalIn(worker, 'chrome.storage.session.get(null).then(data => Object.values(data).some(Boolean))'), false);
    await waitOverlayState(page, false);
    await closePopup(extensionId, popup);
    const loaded = page.event('Page.loadEventFired');
    await page.call('Page.reload');
    await within(loaded, 'Reload after close');
    assert.equal(await evalIn(page, overlay), false);
    console.log('Manual close won over reload during failed session removal.');

    await checkNavigationRaces(extensionId, page, background);
    await browser.call('Target.detachFromTarget', {sessionId});
    const enabled = await openPopup(extensionId);
    await clickInPopup(enabled, '#toggle-btn');
    await status(worker, 'shown');
    await closePopup(extensionId, enabled);
    for (const marker of ['local', 'IndexedDB', 'none']) {
      await checkRevocationRestart(extensionId, worker, page, marker);
    }
    await evalIn(worker, "chrome.storage.local.remove(['texture', 'intensity', 'tone'])");
  } finally {
    await browser.call('Target.detachFromTarget', {sessionId}).catch(() => {});
    page.close();
    await browser.call('Target.closeTarget', {targetId:id});
  }
}

async function trackedPopup(extensionId) {
  const popup = await openPopup(extensionId);
  await evalIn(popup, `(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = msg => window.lastResponse = send(msg);
  })()`);
  return popup;
}

async function selectFinish(popup, preset, save = false) {
  await evalIn(popup, `(() => {
    const select = document.querySelector('#finish');
    select.value = '${preset}';
    select.dispatchEvent(new Event('change'));
    if (${save}) document.querySelector('#finish-save').click();
  })()`);
  if (!save) await evalIn(popup, 'new Promise(resolve => requestAnimationFrame(() => resolve()))');
}

async function checkFinishDrag(extensionId, url, worker) {
  await evalIn(worker, "chrome.storage.local.set({texture:'ClassicMatte', intensity:20.2, tone:'LightWarm'})");
  const {page, id} = await pageFor(url);
  let popup = await trackedPopup(extensionId);
  const tabId = await evalIn(worker, 'chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => tab.id)');
  const live = () => evalIn(worker, `chrome.runtime.sendMessage({type:'get-state',tabId:${tabId}})`);
  const session = () => evalIn(worker, `chrome.storage.session.get('active-tab-${tabId}')`);
  try {
    await clickInPopup(popup, '#toggle-btn');
    assert.equal((await evalIn(popup, 'lastResponse')).ok, true);
    for (const method of ['pointercancel', 'Escape', 'disconnect', 'saved', 'restart']) {
      if (method === 'saved') {
        await selectFinish(popup, 'fiber', true);
        assert.equal((await evalIn(popup, 'lastResponse')).ok, true);
      }
      const expected = ['saved', 'restart'].includes(method) ? 'fiber' : 'original';
      const before = await session();
      await selectFinish(popup, 'coarse');
      assert.equal((await evalIn(popup, 'lastResponse')).ok, true);
      assert.equal((await live()).finish.preset, 'coarse');
      const rect = await dragSlider(popup, 0.25, false);
      const preview = await evalIn(popup, 'lastResponse');
      assert.ok(preview.ok && preview.intensity < 10);
      if (method === 'disconnect' || method === 'restart') {
        if (method === 'restart') {
          await stopWorker(extensionId, await extensionWorker(extensionId));
        } else {
          await closePopup(extensionId, popup);
          popup = null;
        }
        await waitPopupCondition(worker, `chrome.runtime.sendMessage({type:'get-state',tabId:${tabId}}).then(s => s.intensity === 20.2)`, 'Disconnect drag rollback');
        if (!popup) popup = await trackedPopup(extensionId);
      } else {
        if (method === 'Escape') await sendKey(popup, 'Escape', 'Escape', 27);
        else await evalIn(popup, "document.querySelector('#intensity-slider').dispatchEvent(new PointerEvent('pointercancel'))");
        await evalIn(popup, 'lastResponse');
      }
      if (method !== 'disconnect') {
        await popup.call('Input.dispatchMouseEvent', {type:'mouseReleased', x:rect.endX, y:rect.y, button:'left', clickCount:1});
        await evalIn(popup, 'lastResponse');
      }
      const state = await live();
      const ui = await evalIn(popup, "[document.querySelector('#finish').value, document.querySelector('#intensity-slider').value]");
      console.log('Drag cancellation', method, state.finish?.preset ?? 'original', state.intensity, ui);
      assert.deepEqual(await session(), before);
      assert.deepEqual([state.finish?.preset ?? 'original', state.intensity, ...ui], [expected, 20.2, expected, '67']);
      const local = await readStorage(worker);
      assert.equal(local.intensity, 20.2);
      assert.equal(local.paperFinishes?.ClassicMatte?.preset ?? 'original', expected);
    }
  } finally {
    if (popup) await closePopup(extensionId, popup);
    page.close();
    await browser.call('Target.closeTarget', {targetId:id});
    await evalIn(worker, 'chrome.storage.local.clear()');
  }
}

async function extensionWorker(extensionId) {
  const {targetInfos} = await browser.call('Target.getTargets');
  return targetInfos.find(t => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extensionId}/`));
}

async function stopWorker(extensionId, sw) {
  await browser.call('Target.closeTarget', {targetId:sw.targetId});
  await waitForWorker(extensionId, workers => !workers.some(w => w.targetId === sw.targetId), 'Stop extension worker');
}

// Only intercept the worker's storage calls. The extension page used for
// observation still sees native Chrome storage, even while a save is paused.
function injectFinishFault(key, fault) {
  const {session, local} = chrome.storage;
  const reached = Promise.withResolvers();
  globalThis.faultReached = reached.promise;
  const trace = globalThis.finishTrace = [];
  const get = session.get.bind(session);
  if (fault === 'before-pending' || fault === 'preview') {
    // Pause either the save's session scan or the disconnect rollback of
    // a preview that was never saved.
    session.get = keys => {
      if (keys !== (fault === 'preview' ? key : null)) return get(keys);
      trace.push(keys === null ? 'session list paused' : 'cancel paused');
      reached.resolve();
      return new Promise(() => {});
    };
    return;
  }
  const stage = session.set.bind(session);
  const commit = local.set.bind(local);
  if (['Escape', 'cancel', 'disconnect', 'save'].includes(fault)) {
    session.get = async () => {
      session.get = get;
      trace.push('get rejected');
      reached.resolve();
      throw Error('Injected session read failure');
    };
    return;
  }
  session.set = async data => {
    if (!data[key]) return stage(data);
    if (fault === 'stage' || trace.length) {
      trace.push('session rejected');
      throw Error('Injected session write failure');
    }
    await stage(data);
    trace.push('session written');
  };
  local.set = async data => {
    if (!data.paperFinishes) return commit(data);
    if (fault === 'rollback') {
      trace.push('local rejected');
      throw Error('Injected local write failure');
    }
    if (['cleanup','committed'].includes(fault)) {
      await commit(data);
      trace.push('local written');
      if (fault === 'cleanup') return;
    }
    trace.push('paused');
    reached.resolve();
    await new Promise(() => {});
  };
}

// Inspect the isolated layer directly so the assertion itself cannot retry get-state.
async function checkSessionRetry(extensionId, url, worker) {
  const storage = {texture:'ClassicMatte', intensity:20.2, tone:'Original',
    paperFinishes:{ClassicMatte:{preset:'original', appearance:'auto'}}};
  await evalIn(worker, `chrome.storage.local.set(${JSON.stringify(storage)})`);
  const {page, id} = await pageFor(url);
  let popup = await trackedPopup(extensionId);
  await clickInPopup(popup, '#toggle-btn');
  assert.ok((await evalIn(popup, 'lastResponse')).ok);
  await closePopup(extensionId, popup);
  const tabId = await evalIn(worker, 'chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => tab.id)');
  const key = 'active-tab-' + tabId;
  const snapshot = () => evalIn(worker, `(async () => {
    const [{result}] = await chrome.scripting.executeScript({target:{tabId:${tabId}, frameIds:[0]}, func:() => {
      const c = globalThis.__mattepulp_overlay_controller__;
      return [c.layer.isConnected, c.textureId, c.finish, c.intensity, c.tone];
    }});
    return [result, await chrome.storage.session.get('${key}'), await chrome.storage.local.get(null)];
  })()`);
  const before = await snapshot();
  assert.deepEqual(before[0], [true, storage.texture, storage.paperFinishes.ClassicMatte, 20.2, 'Original']);
  assert.ok(before[1][key]);
  await stopWorker(extensionId, await extensionWorker(extensionId));
  // Wake the new worker without inspecting this tab before its first popup.
  await evalIn(worker, "chrome.runtime.sendMessage({type:'wake'})");
  const sw = await extensionWorker(extensionId);
  const {sessionId} = await browser.call('Target.attachToTarget', {targetId:sw.targetId, flatten:true});
  const background = expression => browser.call('Runtime.evaluate',
    {expression, awaitPromise:true, returnByValue:true}, sessionId).then(readValue);
  await background(`(() => {
    const session = chrome.storage.session, get = session.get.bind(session);
    session.get = async keys => {
      if (keys !== '${key}') return get(keys);
      session.get = get;
      globalThis.readFailed = true;
      throw Error('Injected first session read failure');
    };
  })()`);
  popup = await trackedPopup(extensionId);
  assert.equal(await background('readFailed'), true);
  const failed = await popupState(popup);
  await snap(popup, 'session-retry.png');
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual([failed.statusState, failed.toggleState, failed.intensity, failed.noticeHidden, failed.retryHidden],
    ['on', 'on', 67, false, false]);
  assert.equal(failed.noticeText, await evalIn(worker, "chrome.i18n.getMessage('loadFailed')"));
  assert.equal((await status(worker, 'shown')).badge, '');
  await clickInPopup(popup, '#retry-btn');
  const retry = await evalIn(popup, 'lastResponse');
  assert.deepEqual([retry.supported, retry.active, retry.storageLoadFailed, retry.intensity], [true, true, false, 20.2]);
  const ready = await popupState(popup);
  assert.deepEqual([ready.statusState, ready.toggleState, ready.noticeHidden, ready.retryHidden], ['on','on',true,true]);
  assert.deepEqual(await snapshot(), before);
  await browser.call('Target.detachFromTarget', {sessionId});
  await closePopup(extensionId, popup);
  page.close();
  await browser.call('Target.closeTarget', {targetId:id});
  await evalIn(worker, 'chrome.storage.local.clear()');
  console.log('First session read failed once. Popup stayed on and retry preserved the live layer and storage.');
}

async function checkFinishFaults(extensionId, url, worker) {
  const failures = [];
  for (const fault of ['before-pending','preview','Escape','cancel','disconnect','save','stage','rollback','interrupted','reopen','committed','cleanup']) {
    let tone = fault === 'before-pending' ? 'Original' : 'LightWarm';
    const storage = {texture:'ClassicMatte', intensity:20.2, tone,
      paperFinishes:{ClassicMatte:{preset:'original', appearance:'auto'}, RicePaper:{preset:'fiber'}}};
    await evalIn(worker, `chrome.storage.local.set(${JSON.stringify(storage)})`);
    const {page, id} = await pageFor(url);
    let popup = await trackedPopup(extensionId);
    await clickInPopup(popup, '#toggle-btn');
    assert.ok((await evalIn(popup, 'lastResponse')).ok);
    const tabId = await evalIn(worker, 'chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => tab.id)');
    const key = 'active-tab-' + tabId;
    const live = async () => {
      const state = await evalIn(worker, `chrome.runtime.sendMessage({type:'get-state',tabId:${tabId}})`);
      assert.equal(state.intensity, 20.2);
      assert.equal(state.tone, tone);
      return state.finish.preset;
    };
    const session = () => evalIn(worker, `chrome.storage.session.get('${key}').then(s => s['${key}'])`);
    assert.equal(await live(), 'original');
    await selectFinish(popup, 'coarse');
    assert.ok((await evalIn(popup, 'lastResponse')).ok);
    assert.equal(await live(), 'coarse');
    const sw = await extensionWorker(extensionId);
    const {sessionId} = await browser.call('Target.attachToTarget', {targetId:sw.targetId, flatten:true});
    const background = expression => browser.call('Runtime.evaluate',
      {expression, awaitPromise:true, returnByValue:true}, sessionId).then(readValue);
    await background(`(${injectFinishFault})('${key}', '${fault}')`);
    const interrupted = ['before-pending','preview','interrupted','reopen','committed'].includes(fault);
    if (fault === 'Escape') await sendKey(popup, 'Escape', 'Escape', 27);
    else if (fault === 'disconnect' || fault === 'preview') {
      await closePopup(extensionId, popup);
      popup = null;
    } else await clickInPopup(popup, fault === 'cancel' ? '#finish-cancel' : '#finish-save');
    if (interrupted || !popup) await within(background('faultReached'), fault);
    else {
      const response = await within(evalIn(popup, 'lastResponse'), fault);
      if (!['Escape','cancel'].includes(fault)) {
        assert.equal(response.ok, fault === 'cleanup');
        assert.equal(await evalIn(popup, "document.querySelector('#finish-status').dataset.error"), String(!response.ok));
      }
    }
    const trace = await background('finishTrace');
    const expectedTrace = {
      'before-pending':['session list paused'],
      preview:['cancel paused'],
      stage:['session rejected'],
      rollback:['session written','local rejected','session rejected'],
      cleanup:['session written','local written','session rejected'],
      interrupted:['session written','paused'],
      reopen:['session written','paused'],
      committed:['session written','local written','paused'],
    };
    assert.deepEqual(trace, expectedTrace[fault] ?? ['get rejected']);
    if (fault === 'disconnect') {
      // Disconnect has no response. Wait for the asynchronous page injection.
      const end = Date.now() + 2000;
      while (await live() !== 'original' && Date.now() < end) await new Promise(r => setTimeout(r, 30));
    }
    const before = await live();
    const raw = await session();
    const local = await readStorage(worker);
    assert.deepEqual(local.paperFinishes.RicePaper, storage.paperFinishes.RicePaper);
    const expected = ['committed', 'cleanup'].includes(fault) ? 'coarse' : 'original';
    assert.equal(local.paperFinishes.ClassicMatte.preset, expected);
    if (interrupted) assert.equal(before, 'coarse');
    await browser.call('Target.detachFromTarget', {sessionId});
    if (interrupted) await stopWorker(extensionId, sw);
    if (popup) await closePopup(extensionId, popup);
    const reload = async () => {
      const loaded = page.event('Page.loadEventFired');
      await page.call('Page.reload');
      await within(loaded, 'Reload after ' + fault);
      await waitOverlayState(page, true);
      return live();
    };
    if (!interrupted) {
      if (await reload() !== expected) failures.push(fault + ' reload');
      await stopWorker(extensionId, sw);
    } else if (fault !== 'interrupted') {
      const reopened = await trackedPopup(extensionId);
      const choice = await evalIn(reopened, "document.querySelector('#finish').value");
      console.log('Popup on interrupted document', choice);
      assert.equal(choice, expected);
      assert.equal(await live(), expected);
      if (fault === 'before-pending') {
        assert.equal(raw.pending, undefined);
        assert.equal(raw.finish.preset, 'original');
        await clickInPopup(reopened, '[data-tone=LightWarm]');
        assert.ok((await evalIn(reopened, 'lastResponse')).ok);
        tone = 'LightWarm';
        assert.deepEqual(await session(), {...raw, tone});
        assert.deepEqual(await readStorage(worker), {...storage, tone});
        assert.equal(await live(), expected);
      }
      await closePopup(extensionId, reopened);
    }
    if (fault === 'cleanup' || fault === 'rollback') {
      // A different tab can commit the same paper while this one still has
      // a pending record. Its preference must neither confirm nor erase ours.
      const other = await pageFor(url);
      const second = await trackedPopup(extensionId);
      await clickInPopup(second, '#toggle-btn');
      assert.ok((await evalIn(second, 'lastResponse')).ok);
      await selectFinish(second, fault === 'cleanup' ? 'fiber' : 'coarse', true);
      assert.ok((await evalIn(second, 'lastResponse')).ok);
      await closePopup(extensionId, second);
      other.page.close();
      await browser.call('Target.closeTarget', {targetId:other.id});
      await browser.call('Target.activateTarget', {targetId:id});
    }
    const after = await reload();
    assert.notEqual((await extensionWorker(extensionId)).targetId, sw.targetId);
    console.log('Finish fault', fault, JSON.stringify({trace, before, session:raw.finish.preset,
      local:local.paperFinishes.ClassicMatte.preset, after}));
    if ((!interrupted && before !== expected) || after !== expected) failures.push(fault);
    popup = await trackedPopup(extensionId);
    assert.equal(await evalIn(popup, "document.querySelector('#finish').value"), after);
    await selectFinish(popup, 'fine', true);
    assert.ok((await evalIn(popup, 'lastResponse')).ok);
    assert.equal(await live(), 'fine');
    assert.equal((await readStorage(worker)).paperFinishes.ClassicMatte.preset, 'fine');
    await closePopup(extensionId, popup);
    await stopWorker(extensionId, await extensionWorker(extensionId));
    assert.equal(await reload(), 'fine');
    page.close();
    await browser.call('Target.closeTarget', {targetId:id});
    await evalIn(worker, 'chrome.storage.local.clear()');
  }
  assert.deepEqual(failures, [], 'Finish must match the last committed choice');
}

// Runs in the service worker. Gate the actual mutation by default. In the
// reopen case hold only its result, after the native call has finished.
function delayFinish(tabId, phase, action) {
  let paused = false;
  const started = Promise.withResolvers(), release = Promise.withResolvers(), done = Promise.withResolvers();
  const observed = Promise.withResolvers();
  globalThis.gate = {started:started.promise, release:release.resolve, done:done.promise, observed:observed.promise};
  const key = 'active-tab-' + tabId;
  if (action === 'tab') chrome.tabs.onRemoved.addListener(id => { if (id === tabId) observed.resolve(); });
  else if (action === 'denied' || action === 'reload') chrome.tabs.onUpdated.addListener((id, info) => {
    if (id === tabId && info.status === 'complete') observed.resolve();
  });
  else chrome.runtime.onMessage.addListener(msg => {
    const next = {close:'close', paper:'apply', finish:'save-finish', reopen:'apply'};
    if (paused && msg.tabId === tabId && msg.type === next[action]) observed.resolve();
  });
  const {session, local} = chrome.storage;
  gate.removed = new Promise(resolve => session.onChanged.addListener(changes => {
    if (changes[key] && !changes[key].newValue) resolve();
  }));
  if (phase === 'rollback') {
    const set = local.set.bind(local);
    local.set = async data => {
      if (!data.paperFinishes) return set(data);
      local.set = set;
      throw Error('Injected finish preference failure');
    };
  }
  const cancel = phase === 'cancel' || phase === 'cancel-read-failure';
  if (phase === 'cancel-read-failure') {
    const get = session.get.bind(session);
    session.get = async () => {
      session.get = get;
      throw Error('Injected cancellation read failure');
    };
  }
  const api = cancel ? chrome.scripting : session;
  const method = cancel ? 'executeScript' : 'set';
  const original = api[method].bind(api);
  api[method] = async data => {
    const matches = cancel ? data.target.tabId === tabId && data.func.name === 'setOverlayIntensity'
      : data[key] && Boolean(data[key].pending) === (phase === 'save');
    if (!matches) return original(data);
    api[method] = original;
    const callbackOnly = action === 'reopen';
    const result = callbackOnly ? await original(data) : undefined;
    paused = true;
    started.resolve();
    await release.promise;
    try {
      return callbackOnly ? result : await original(data);
    } finally {
      done.resolve();
    }
  };
}

async function checkFinishRaces(extensionId, url, worker) {
  for (const phase of ['save','rollback','cancel','cancel-read-failure']) {
    const cancel = phase.startsWith('cancel');
    for (const action of ['close','denied','tab','paper','finish','disconnect','reload','reopen']) {
      await evalIn(worker, "chrome.storage.local.set({texture:'ClassicMatte', intensity:20.2, tone:'LightWarm'})");
      const {page, id} = await pageFor(url);
      let popup = await trackedPopup(extensionId);
      await clickInPopup(popup, '#toggle-btn');
      assert.equal((await evalIn(popup, 'lastResponse')).ok, true);
      const tabId = await evalIn(worker, 'chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => tab.id)');
      const key = 'active-tab-' + tabId;
      const session = () => evalIn(worker, `chrome.storage.session.get('${key}').then(s => s['${key}'])`);
      const sw = await extensionWorker(extensionId);
      const {sessionId} = await browser.call('Target.attachToTarget', {targetId:sw.targetId, flatten:true});
      const background = expression => browser.call('Runtime.evaluate',
        {expression, awaitPromise:true, returnByValue:true}, sessionId).then(readValue);
      if (cancel) {
        await selectFinish(popup, 'coarse');
        assert.equal((await evalIn(popup, 'lastResponse')).ok, true);
      }
      await background(`(${delayFinish})(${tabId}, '${phase}', '${action}')`);
      if (!cancel) {
        await selectFinish(popup, 'coarse', true);
        await within(background('gate.started'), phase);
      }
      await closePopup(extensionId, popup);
      if (cancel) await within(background('gate.started'), 'Port disconnect cancellation');
      popup = null;
      if (action === 'tab') {
        await browser.call('Target.closeTarget', {targetId:id});
      } else if (action === 'reload') {
        await page.call('Page.reload');
      } else if (action === 'denied') {
        // Crossing origins revokes activeTab. The next toolbar click grants it again.
        await page.call('Page.navigate', {url:url.replace('127.0.0.1', 'localhost')});
      } else if (action !== 'disconnect') {
        popup = await trackedPopup(extensionId);
        if (action === 'finish') {
          await selectFinish(popup, 'fine', true);
        } else {
          if (action === 'reopen') await clickInPopup(popup, '#toggle-btn');
          await clickInPopup(popup, action === 'close' ? '#toggle-btn' : '[data-texture=Parchment]');
        }
      }
      if (action !== 'disconnect') {
        await within(background('gate.observed'), 'New action ' + action);
        // A queued save blocks competing session writes. A delayed page injection
        // does not, so finish the newer action before releasing that injection.
        if (cancel && popup) await within(evalIn(popup, 'lastResponse'), action);
        else await new Promise(resolve => setTimeout(resolve, 180));
      }
      await within(background('gate.release(); gate.done'), phase + ' released');
      if (popup) {
        assert.equal((await evalIn(popup, 'lastResponse')).ok, true);
        await closePopup(extensionId, popup);
      }
      if (action === 'denied') await status(worker, 'blocked');
      if (action === 'tab') await within(background('gate.removed'), 'Tab removal');
      if (action === 'disconnect' && phase === 'save') {
        await waitPopupCondition(worker, "chrome.storage.local.get('paperFinishes').then(s => !!s.paperFinishes)", 'Save survived popup close');
      }
      if (action === 'reload') await waitOverlayState(page, true);
      if (action === 'disconnect' && phase === 'rollback') {
        await waitPopupCondition(worker, `chrome.runtime.sendMessage({type:'get-state',tabId:${tabId}}).then(s => s.active && !s.finish)`, 'Rollback survived popup close');
      }
      const enabled = ['paper','finish','disconnect','reload','reopen'].includes(action);
      const texture = ['paper','reopen'].includes(action) ? 'Parchment' : 'ClassicMatte';
      const preset = action === 'finish' ? 'fine' : action === 'disconnect' && phase === 'save' ? 'coarse' : 'original';
      const saved = await session();
      const local = await readStorage(worker);
      assert.equal(local.texture, texture);
      assert.equal(local.paperFinishes?.ClassicMatte?.preset ?? 'original', preset);
      const state = async () => {
        const live = await evalIn(worker, `chrome.runtime.sendMessage({type:'get-state',tabId:${tabId}})`);
        return live.active ? [live.texture, live.finish?.preset ?? 'original', live.intensity] : null;
      };
      const before = action !== 'tab' && action !== 'denied' ? await state() : null;
      if (action === 'denied') assert.equal(await evalIn(page, overlay), false);
      await browser.call('Target.detachFromTarget', {sessionId});
      await stopWorker(extensionId, sw);
      let after = null;
      if (action === 'tab') {
        assert.equal(await session(), undefined);
      } else {
        const reopened = await openPopup(extensionId);
        assert.equal((await popupState(reopened)).statusState, enabled ? 'on' : 'off');
        assert.equal(await evalIn(reopened, "document.querySelector('#finish').value"), preset);
        await closePopup(extensionId, reopened);
        const loaded = page.event('Page.loadEventFired');
        await page.call('Page.reload');
        await within(loaded, 'Reload after finish race');
        await waitOverlayState(page, enabled);
        after = await state();
        await browser.call('Target.closeTarget', {targetId:id});
      }
      page.close();
      await evalIn(worker, 'chrome.storage.local.clear()');
      const expected = enabled ? [texture, preset, 20.2] : null;
      const stored = saved ? [saved.texture, saved.finish?.preset ?? 'original', saved.intensity] : null;
      assert.deepEqual([stored, before, after], [expected, expected, expected], phase + ' / ' + action);
      console.log('Finish race passed', phase, action, stored);
    }
  }
}

async function checkFinishLocales(popup) {
  for (const locale of ['en','zh_CN','zh_TW','ja','ko','es','fr','de']) {
    const catalog = JSON.parse(await readFile(resolve('extension/_locales', locale, 'messages.json')));
    const errors = await evalIn(popup, `(async () => {
      const {initPopup} = await import('./popup.js');
      const catalog = ${JSON.stringify(catalog)};
      const panel = document.createElement('div');
      panel.append(document.querySelector('.panel').cloneNode(true), document.querySelector('template').cloneNode(true));
      panel.querySelector('#finish-editor').replaceChildren();
      panel.style.cssText = 'position:absolute;top:0;left:0;visibility:hidden';
      document.body.append(panel);
      try {
        const root = {
          documentElement: panel, createElement: name => document.createElement(name),
          getElementById: id => panel.querySelector('#' + id),
          querySelector: sel => panel.querySelector(sel), querySelectorAll: sel => panel.querySelectorAll(sel),
        };
        const controller = initPopup(root, {
          i18n:{getMessage:key => catalog[key].message},
          tabs:{query:async () => [{id:0}]},
          runtime:{sendMessage:async () => ({ok:true, supported:true, active:true})},
        });
        await Promise.all([controller.ready, controller.swatchesDone]);
        const editor = panel.querySelector('#finish-editor');
        const details = editor.querySelector('details');
        const errors = [];
        for (const width of [320,400]) {
          panel.style.width = width + 'px';
          for (const zoom of [1,1.25,2]) {
            panel.style.zoom = zoom;
            const rect = selector => panel.querySelector(selector).getBoundingClientRect();
            const samples = [...panel.querySelectorAll('.swatch')].map(el => el.getBoundingClientRect());
            const rows = new Set(samples.map(r => r.top)).size;
            if (rows < 2 || (rows !== 2 && ['zh_CN','zh_TW','en','ko'].includes('${locale}'))) {
              errors.push({width,zoom,rows});
            }
            for (const selector of ['#toggle-btn','#texture-grid','#intensity-slider','#tones']) {
              const r = rect(selector);
              if (r.top < 0 || r.bottom > 498 * zoom || r.right > width * zoom || r.left < 0) {
                errors.push({width,zoom,selector,bottom:r.bottom / zoom});
              }
            }
            details.open = true;
            editor.querySelector('#finish-reset').click();
            await Promise.resolve();
            for (const el of panel.querySelectorAll('label, button, span, summary, #finish-draft')) {
              if (el.scrollWidth > el.clientWidth + 1) errors.push([width,zoom,el.textContent]);
            }
            if (panel.scrollWidth > width || !editor.querySelector('#finish-draft').textContent ||
                rect('#finish-save').top !== rect('#finish-cancel').top) errors.push({width,zoom,actions:true});
            editor.querySelector('#finish-cancel').click();
            details.open = false;
            await Promise.resolve();
          }
        }
        return errors;
      } finally {
        panel.remove();
      }
    })()`);
    assert.deepEqual(errors, [], locale);
  }
  console.log('All eight catalogs: primary controls within 498px and editor fits at 320/400px, 100/125/200% zoom.');
}

async function checkFinishes(extensionId, url, worker) {
  const storage = {texture:'ClassicMatte', intensity:20, tone:'LightWarm',
    paperFinishes:{RicePaper:{preset:'coarse', appearance:'dark', future:4}}};
  await evalIn(worker, `chrome.storage.local.set(${JSON.stringify(storage)})`);
  const {page, id} = await pageFor(url);
  await browser.call('Target.activateTarget', {targetId:id});
  await page.call('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme',value:'light'}]});
  let popup = await openPopup(extensionId);
  const choose = (value, key = 'finish') => evalIn(popup, `(() => {
    const el = document.getElementById('${key}');
    el.value = '${value}';
    el.dispatchEvent(new Event(el.type === 'range' ? 'input' : 'change'));
  })()`);
  const click = key => evalIn(popup, `document.getElementById('${key}').click()`);
  const save = async () => {
    await click('finish-save');
    await waitPopupCondition(popup,
      "document.querySelector('#finish-status').dataset.error === 'false' && !document.querySelector('#finish-status').hidden",
      'Save current finish');
  };
  // Canvas readback can switch from GPU to CPU after repeated samples. Compare
  // premultiplied bytes within one rounding step instead of straight alpha RGB.
  const pixel = `(() => {
    const bytes = (${overlayNode}).getContext('2d').getImageData(0,0,8,8).data;
    return Array.from(bytes, (v,i) => i % 4 === 3 ? v : Math.round(v * bytes[i | 3] / 255));
  })()`;
  const similar = expected => `((ref) => ${pixel}.every((v,i) => Math.abs(v - ref[i]) <= 1))(${JSON.stringify(expected)})`;
  const prefs = () => evalIn(worker, "chrome.storage.local.get(['texture','tone','intensity','paperFinishes'])");
  try {
    assert.equal(await evalIn(popup, "document.querySelector('#finish').disabled"), true);
    await click('toggle-btn');
    await waitOverlayState(page, true);
    await waitPopupCondition(popup, "!document.querySelector('#finish').disabled", 'Finish editor enabled');
    assert.equal((await popupState(popup)).intensity, 67);
    const original = await evalIn(page, pixel);
    await checkFinishLocales(popup);
    await choose('adaptive');
    await waitPopupCondition(page, '!' + similar(original), 'Adaptive texture preview');
    const adaptive = await evalIn(page, pixel);
    await page.call('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme',value:'dark'}]});
    await waitPopupCondition(page, '!' + similar(adaptive), 'System appearance redraw');
    await choose('light', 'appearance');
    await waitPopupCondition(page, similar(adaptive), 'Manual appearance');
    await click('finish-cancel');
    await waitPopupCondition(page, similar(original), 'Cancel preview');
    await choose('coarse');
    await waitPopupCondition(page, '!' + similar(original), 'Coarse texture preview');
    if (popup) await closePopup(extensionId, popup);
    popup = null;
    await waitPopupCondition(page, similar(original), 'Close reverts preview');
    assert.deepEqual(await prefs(), storage);
    popup = await openPopup(extensionId);
    await choose('fiber');
    await evalIn(popup, "document.querySelector('#finish-details').open = true");
    await choose(166, 'finish-scale');
    await waitPopupCondition(popup, "document.querySelector('#finish-details').open", 'Expanded popup');
    await waitPopupCondition(popup, `document.querySelector('#finish-draft').textContent === chrome.i18n.getMessage('finishDraft') &&
      document.querySelector('#finish-save').getBoundingClientRect().bottom <= innerHeight`, 'Draft actions visible');
    for (const zoom of [2, 1]) {
      await evalIn(popup, `document.documentElement.style.width = ${zoom} === 2 ? '640px' : '';
        document.body.style.width = ${zoom} === 2 ? '320px' : '';
        document.body.style.zoom = ${zoom};
        new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))`);
      await evalIn(popup, "document.querySelector('summary').focus()");
      for (const id of ['appearance','finish-scale','finish-contrast','finish-base','finish-fibers','finish-adapt',
        'finish-soften','finish-reset','finish-cancel','finish-save']) {
        await sendKey(popup, 'Tab', 'Tab', 9);
        assert.equal(await evalIn(popup, `(() => {
          const el = document.activeElement;
          const r = el.getBoundingClientRect();
          const ring = 4 * ${zoom};
          return el.matches(':focus-visible') && r.top >= ring && r.bottom <= innerHeight - ring &&
            document.elementFromPoint(r.x + r.width/2, r.y + r.height/2) === el && el.id;
        })()`), id);
      }
    }
    await snap(popup, 'finish-advanced.png');
    await sendKey(popup, 'Enter', 'Enter', 13, '\r');
    await waitPopupCondition(popup, `document.querySelector('#finish-status').dataset.error === 'false' &&
      !document.querySelector('#finish-status').hidden && !document.querySelector('#finish-draft').textContent`, 'Keyboard save clears the draft');
    const custom = [166,125,92,65,10,0];
    const entry = {preset:'custom', appearance:'auto', custom};
    assert.deepEqual(await prefs(), {...storage, paperFinishes:{...storage.paperFinishes, ClassicMatte:entry}});
    const savedPixels = await evalIn(page, pixel);
    await choose('fine');
    await save();
    assert.deepEqual((await prefs()).paperFinishes.ClassicMatte, {...entry,preset:'fine'});
    await choose('custom');
    await save();
    if (popup) await closePopup(extensionId, popup);
    popup = null;
    const loaded = page.event('Page.loadEventFired');
    await page.call('Page.reload');
    await within(loaded, 'Reload saved finish');
    await waitOverlayState(page, true);
    assert(await evalIn(page, similar(savedPixels)));
    popup = await openPopup(extensionId);
    assert.equal(await evalIn(popup, "document.querySelector('#finish').value"), 'custom');
    for (const [id, preset] of [['RicePaper','coarse'], ['ClassicMatte','custom']]) {
      await evalIn(popup, `document.querySelector('[data-texture="${id}"]').click()`);
      await waitPopupCondition(popup, `document.querySelector('#finish').value === '${preset}' &&
        !document.querySelector('#finish').disabled`, 'Remember finish for ' + id);
    }
    await evalIn(popup, "document.querySelector('#finish-details').open = true");
    await click('finish-reset');
    await save();
    assert.deepEqual(await prefs(), {...storage, paperFinishes:{...storage.paperFinishes,
      ClassicMatte:{...entry,preset:'original'}}});
    assert(await evalIn(page, similar(original)));
    await click('toggle-btn');
    await waitOverlayState(page, false);
    console.log('Chrome finish preview, cancel, close, appearance, custom memory, reload and reset passed.');
  } finally {
    if (popup) await closePopup(extensionId, popup);
    page.close();
    await browser.call('Target.closeTarget', {targetId:id});
    await evalIn(worker, 'chrome.storage.local.clear()');
  }
}

async function checkRevocationRestart(extensionId, worker, page, marker) {
  const sw = await extensionWorker(extensionId);
  const {sessionId} = await browser.call('Target.attachToTarget', {targetId:sw.targetId, flatten:true});
  const background = expression => browser.call('Runtime.evaluate',
    {expression, awaitPromise:true, returnByValue:true}, sessionId).then(readValue);
  const tabId = await background(`(async () => {
    const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
    chrome.scripting.executeScript = async () => { throw Error('Injected access denial'); };
    chrome.storage.session.remove = chrome.storage.session.set = async () => { throw Error('Session read only'); };
    if ('${marker}' !== 'local') chrome.storage.local.set = async () => { throw Error('Local marker write failed'); };
    if ('${marker}' === 'none') IDBObjectStore.prototype.put = () => { throw Error('IndexedDB write failed'); };
    return tab.id;
  })()`);
  await page.call('Page.reload');
  assert.equal((await status(worker, 'blocked')).badge, '!');
  assert.ok(await background(`chrome.storage.session.get('active-tab-${tabId}').then(s => s['active-tab-${tabId}'])`));
  assert.equal(Boolean((await readStorage(worker))['revoked-tab-' + tabId]), marker === 'local');
  if (marker === 'IndexedDB') {
    assert.equal(await background(`new Promise((resolve, reject) => {
      const open = indexedDB.open('mattepulp-revocations');
      open.onsuccess = () => {
        const get = open.result.transaction('tabs').objectStore('tabs').get(${tabId});
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
        open.result.close();
      };
      open.onerror = () => reject(open.error);
    })`), true);
  }
  await browser.call('Target.detachFromTarget', {sessionId});
  await stopWorker(extensionId, sw);

  // Opening the popup grants access again but does not explicitly enable the tab.
  await closePopup(extensionId, await openPopup(extensionId));
  const reloaded = page.event('Page.loadEventFired');
  await page.call('Page.reload');
  await within(reloaded, 'Reload with stale session after worker restart');
  if (marker === 'none') {
    // No durable evidence of denial survived. Document the actual limit.
    await waitOverlayState(page, true);
    console.log('All writes failed: stale session restored after worker restart and renewed access.');
    return;
  }
  const manual = await openPopup(extensionId);
  assert.equal((await popupState(manual)).statusState, 'off');
  assert.equal(await evalIn(page, overlay), false);
  await clickInPopup(manual, '#toggle-btn');
  await status(worker, 'shown');
  await closePopup(extensionId, manual);
  const restored = page.event('Page.loadEventFired');
  await page.call('Page.reload');
  await within(restored, 'Reload after manual enable');
  await waitOverlayState(page, true);
  assert.deepEqual(await readStorage(worker), {texture:'ClassicMatte', intensity:20, tone:'LightWarm'});
  console.log(marker, 'blocked stale session after worker restart until manual enable.');
}

async function checkStudio(path) {
  const {page, id} = await pageFor(pathToFileURL(resolve(path)).href);
  try {
    const result = await evalIn(page, `(() => {
      const canvas = document.querySelector('#paper');
      const context = canvas.getContext('2d');
      const tiles = new Set();
      for (const button of document.querySelectorAll('#cards button')) {
        button.click();
        tiles.add(context.getImageData(0,0,16,16).data.join(','));
      }
      document.querySelector('#dark').click();
      document.querySelector('button[value=split]').click();
      document.querySelector('button[value=LightWarm]').click();
      const slider = document.querySelector('#intensity');
      slider.value = '17';
      slider.dispatchEvent(new Event('input'));
      return [tiles.size, document.querySelector('#amount').textContent,
        document.querySelector('#sheet').classList.contains('dark'), canvas.style.clipPath];
    })()`);
    assert.deepEqual(result, [8, '17%', true, 'inset(0px 0px 0px 50%)']);
    await snap(page, 'studio.png');
    const loaded = page.event('Page.loadEventFired');
    await page.call('Page.reload');
    await within(loaded, 'Offline preview reload');
    assert.deepEqual(await evalIn(page, `[document.querySelector('#cards [aria-pressed=true]').value,
      document.querySelector('#tone [aria-pressed=true]').value, document.querySelector('#intensity').value]`),
      ['Mulberry', 'LightWarm', '17']);
    await checkStudioPixels(page);
    await checkStudioSettings(page);
    const refreshed = page.event('Page.loadEventFired');
    await page.call('Page.reload');
    await within(refreshed, 'Forget the imported desktop settings');
    assert(await evalIn(page, "document.querySelector('#save').disabled"));
    const downloadPath = await mkdtemp(join(profile, 'preset-'));
    await browser.call('Browser.setDownloadBehavior', {behavior:'allow', downloadPath});
    try {
      await evalIn(page, "document.querySelector('#preset').click()");
      const file = join(downloadPath, 'matte-pulp-appearance.json');
      assert.deepEqual(await readDownload(file), {texture:'RicePaper', tone:'Original', intensity:15});
      assert.match(await evalIn(page, "document.querySelector('#note').textContent"), /请勿.*覆盖/);
      console.log('Reload exports only the appearance preset, without desktop fields.');
    } finally {
      await browser.call('Browser.setDownloadBehavior', {behavior:'default'});
    }
    await evalIn(page, "document.querySelector('#finish-details').open = true");
    for (const width of [320,375]) {
      await page.call('Emulation.setDeviceMetricsOverride', {width, height:812, deviceScaleFactor:2, mobile:true});
      assert(await evalIn(page, 'document.documentElement.scrollWidth <= innerWidth'));
    }
    await evalIn(page, "document.querySelector('#finish-editor').scrollIntoView()");
    await snap(page, 'studio-mobile.png');
  } finally {
    page.close();
    await browser.call('Target.closeTarget', {targetId:id});
  }
}

try {
  await mkdir(evidence, {recursive: true});
  const reading = await readFile(new URL('./reading.html', import.meta.url));
  profile = await mkdtemp(join(tmpdir(), 'mattepulp-extension-'));
  fixtureServer = createServer((request, response) => {
    if (request.method !== 'GET' || !['/read', '/next'].includes(new URL(request.url, 'http://localhost').pathname)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}).end(
      reading.toString().replace('</head>', '<style>body { min-height: 1800px; }</style></head>'),
    );
  });
  fixtureServer.listen(0, '127.0.0.1');
  await once(fixtureServer, 'listening');
  if (process.env.MATTEPULP_FIXTURE_PORT_FILE) await writeFile(process.env.MATTEPULP_FIXTURE_PORT_FILE, String(fixtureServer.address().port));
  const fixtureOrigin = `http://127.0.0.1:${fixtureServer.address().port}`;
  const readingUrl = `${fixtureOrigin}/read`;
  const nextUrl = `${fixtureOrigin}/next`;
  if (process.env.MATTEPULP_PROFILE_FILE) await writeFile(process.env.MATTEPULP_PROFILE_FILE, profile);
  await startChrome();
  if (process.env.MATTEPULP_TEST_FAIL_AFTER_START === '1') throw Error('Requested early failure after browser startup');
  if (process.argv[4]) await checkStudio(process.argv[4]);
  const extension = await browser.call('Extensions.loadUnpacked', {path: resolve('extension')});
  let worker = await workerFor(extension.id);
  const messages = await evalIn(worker, `Object.fromEntries(['enable', 'applyFailed', 'saveFailed', 'blocked']
    .map(key => [key, chrome.i18n.getMessage(key)]))`);
  assert(Object.values(messages).every(Boolean));
  const permissions = await evalIn(worker, 'chrome.permissions.getAll()');
  assert.deepEqual(permissions.permissions.sort(), ['activeTab', 'scripting', 'storage']);
  assert.deepEqual(permissions.origins, []);

  await checkSessionRetry(extension.id, readingUrl, worker);
  await checkFinishFaults(extension.id, readingUrl, worker);
  await checkFinishes(extension.id, readingUrl, worker);
  await checkFinishDrag(extension.id, readingUrl, worker);
  await checkFinishRaces(extension.id, readingUrl, worker);
  await checkCancellation(extension.id, readingUrl, worker);
  const normal = await cspFixture(false, extension.id, worker);
  assert.equal(await cspFixture(true, extension.id, worker), normal, 'The image policy must not change the rendered paper');

  const reader = await pageFor(readingUrl);
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width: 1000, height: 700, deviceScaleFactor: 1, mobile: false});
  assert.match(await evalIn(reader.page, 'document.title'), /MattePulp Windows Chrome lab/, 'The reading page must load before testing the extension');
  assert.equal(await evalIn(reader.page, overlay), false);
  const offHash = await snap(reader.page, 'after-reading-off.png');

  await browser.call('Target.activateTarget', {targetId: reader.id});

  let popup = await openPopup(extension.id);
  assert.equal(await evalIn(reader.page, overlay), false, 'Opening popup must leave the reading page unchanged');
  const offUi = await popupState(popup);
  assert.equal(await evalIn(popup, 'document.documentElement.lang'),
    await evalIn(worker, "chrome.i18n.getMessage('documentLanguage')"));
  assert.equal(offUi.statusState, 'off');
  assert.equal(offUi.toggleText, messages.enable);
  assert.equal(offUi.selectedTexture, 'ClassicMatte');
  assert.equal(offUi.intensity, 50);
  assert.equal(offUi.overflowX, false, 'Popup must have zero horizontal overflow');
  await reader.page.call('Runtime.enable');
  const failureWorld = reader.page.contexts.find(context => context.origin === `chrome-extension://${extension.id}`);
  assert(failureWorld, 'Inspecting the page must create an extension isolated context');
  const inFailureWorld = expression => reader.page.call('Runtime.evaluate', {contextId: failureWorld.id, expression, awaitPromise: true, returnByValue: true}).then(readValue);
  const waitFailureTexture = texture => within(inFailureWorld(`new Promise((resolve, reject) => {
    const end = Date.now() + 10000;
    const check = () => {
      if (globalThis.__mattepulp_overlay_controller__?.textureId === ${JSON.stringify(texture)}) return resolve(true);
      if (Date.now() > end) return reject(Error('Paper texture did not settle'));
      setTimeout(check, 25);
    };
    check();
  })`), 'Paper texture after retry');
  for (const stage of ['decode', 'draw']) {
    for (const initial of ['off', 'shown']) {
      if (initial === 'shown') {
        await clickInPopup(popup, '#toggle-btn');
        await waitOverlayState(reader.page, true);
      }
      await evalIn(reader.page, `window.__previousPaper = ${overlayNode} || null`);
      await inFailureWorld(stage === 'decode'
        ? `globalThis.__failureHookCalls = 0; globalThis.__originalFailureHook = createImageBitmap; globalThis.createImageBitmap = () => { globalThis.__failureHookCalls++; return Promise.reject(Error('fixture decode failure')); }`
        : `globalThis.__failureHookCalls = 0; globalThis.__originalFailureHook = CanvasRenderingContext2D.prototype.fillRect; CanvasRenderingContext2D.prototype.fillRect = () => { globalThis.__failureHookCalls++; throw Error('fixture draw failure'); }`);
      await clickInPopup(popup, initial === 'off' ? '#toggle-btn' : '.texture-card[data-texture="Parchment"]');
      try {
        await waitPopupCondition(popup, `!document.getElementById('notice').hidden && !document.getElementById('retry-btn').hidden`, `${initial} ${stage} failure`);
      } catch (error) {
        try {
          const reads = {
            popup: () => popupState(popup),
            layerPresent: () => evalIn(reader.page, overlay),
            hookCalls: () => inFailureWorld('globalThis.__failureHookCalls'),
          };
          const entries = await Promise.all(Object.entries(reads).map(async ([name, read]) => {
            try { return [name, await within(Promise.resolve().then(read), `Diagnostic ${name}`, 1500)]; }
            catch (failure) { return [name, {unavailable: String(failure)}]; }
          }));
          console.error('Render failure diagnostic:', JSON.stringify({stage, initial, ...Object.fromEntries(entries)}));
        } finally {
          throw error;
        }
      }
      const failureUi = await popupState(popup);
      assert.equal(failureUi.statusState, initial === 'off' ? 'off' : 'on');
      assert.equal(failureUi.selectedTexture, 'ClassicMatte');
      assert.equal(failureUi.intensity, 50);
      assert.deepEqual(await inFailureWorld(`(() => { const c = globalThis.__mattepulp_overlay_controller__; return c?.layer?.isConnected ? {texture: c.textureId, intensity: c.intensity} : null; })()`), initial === 'off' ? null : {texture: 'ClassicMatte', intensity: 15});
      assert.equal(await evalIn(reader.page, `(${overlayNode} || null) === window.__previousPaper`), true);
      assert.equal(failureUi.noticeText, messages.applyFailed);
      await inFailureWorld(stage === 'decode'
        ? 'globalThis.createImageBitmap = globalThis.__originalFailureHook'
        : 'CanvasRenderingContext2D.prototype.fillRect = globalThis.__originalFailureHook');
      await clickInPopup(popup, '#retry-btn');
      await waitOverlayState(reader.page, true);
      await waitFailureTexture(initial === 'off' ? 'ClassicMatte' : 'Parchment');
      await waitPopupCondition(popup, `document.getElementById('notice').hidden && document.getElementById('status-pill').dataset.state === 'on'`, `${initial} ${stage} retry`);
      const retryTexture = initial === 'off' ? 'ClassicMatte' : 'Parchment';
      const retryUi = await popupState(popup);
      assert.equal(retryUi.selectedTexture, retryTexture);
      assert.equal(retryUi.intensity, 50);
      assert.deepEqual(await inFailureWorld(`(() => { const c = globalThis.__mattepulp_overlay_controller__; return {texture: c.textureId, intensity: c.intensity}; })()`), {texture: retryTexture, intensity: 15});
      if (initial === 'shown') {
        await within(evalIn(worker, `new Promise((resolve, reject) => { const end = Date.now() + 5000; const check = async () => { const saved = await chrome.storage.local.get(['texture']); if (saved.texture === 'Parchment') return resolve(); if (Date.now() > end) return reject(Error('Retry preference did not settle')); setTimeout(check, 25); }; check(); })`), 'Persist retried texture');
        await clickInPopup(popup, '.texture-card[data-texture="ClassicMatte"]');
        await waitPopupCondition(popup, `document.querySelector('.texture-card[aria-pressed="true"]')?.dataset.texture === 'ClassicMatte'`, 'Restore initial texture');
        await waitFailureTexture('ClassicMatte');
        await within(evalIn(worker, `new Promise((resolve, reject) => { const end = Date.now() + 5000; const check = async () => { const saved = await chrome.storage.local.get(['texture']); if (saved.texture === 'ClassicMatte') return resolve(); if (Date.now() > end) return reject(Error('Restored preference did not settle')); setTimeout(check, 25); }; check(); })`), 'Persist restored texture');
      }
      await clickInPopup(popup, '#toggle-btn');
      await waitOverlayState(reader.page, false);
    }
  }
  await closePopup(extension.id, popup);
  popup = await openPopup(extension.id);
  const freshKeyboardUi = await popupState(popup);
  assert.equal(freshKeyboardUi.statusState, 'off');
  assert.equal(freshKeyboardUi.selectedTexture, 'ClassicMatte');
  assert.equal(freshKeyboardUi.intensity, 50);
  await checkPaperGrid(popup);
  await popup.call('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'light'}]});
  await snap(popup, 'after-popup-light-off.png');

  await popup.call('Emulation.setEmulatedMedia', {
    features: [
      {name: 'prefers-color-scheme', value: 'light'},
      {name: 'prefers-reduced-motion', value: 'reduce'},
    ],
  });
  const reducedDuration = await evalIn(popup, `getComputedStyle(document.getElementById('toggle-btn')).transitionDuration`);
  assert(reducedDuration.split(',').every(part => part.trim() === '0s'), `prefers-reduced-motion must disable transitions (got ${reducedDuration})`);
  await popup.call('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'light'}]});

  const switchOutline = async state => {
    const outline = await evalIn(popup, `(() => {
      const button = document.querySelector('#toggle-btn:enabled${state}');
      if (!button) return null;
      const style = getComputedStyle(button);
      return {width: style.outlineWidth, color: style.outlineColor, style: style.outlineStyle, offset: style.outlineOffset};
    })()`);
    assert(outline, `Expected enabled switch matching ${state}`);
    assert.equal(outline.style, 'solid');
    assert.equal(outline.offset, '2px');
    return outline;
  };
  await popup.call('Input.dispatchMouseEvent', {type: 'mouseMoved', ...await popupCenter(popup, '#toggle-btn')});
  assert.equal((await switchOutline(':hover:not(:focus-visible)')).width, '1px');

  const focusedIds = [];
  for (let i = 0; i < 13; i++) {
    await sendKey(popup, 'Tab', 'Tab', 9);
    const active = await evalIn(popup, `document.activeElement?.id || document.activeElement?.dataset?.texture || document.activeElement?.dataset?.tone || document.activeElement?.tagName`);
    focusedIds.push(active);
    if (i === 0) {
      const both = await switchOutline(':hover:focus-visible');
      await popup.call('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 1, y: 1});
      const focus = await switchOutline(':focus-visible:not(:hover)');
      assert.deepEqual(both, focus, 'Hover must preserve the keyboard focus ring');
    }
    if (i <= 1) {
      assert(await evalIn(popup, `document.activeElement.matches(':focus-visible') &&
        getComputedStyle(document.activeElement).outlineWidth === '2px'`));
      await snap(popup, i ? 'after-popup-focus.png' : 'after-switch-focus.png');
    }
    if (active === 'intensity-slider') {
      assert.equal(await evalIn(popup, 'getComputedStyle(document.activeElement.parentElement).outlineWidth'), '2px');
      await snap(popup, 'after-popup-slider-focus.png');
    }
  }
  assert.deepEqual(focusedIds, ['toggle-btn', 'ClassicMatte', 'WhisperWeave', 'Parchment', 'VellumMist', 'RicePaper', 'CottonRag', 'BambooLaid', 'Mulberry', 'intensity-slider', 'Original', 'LightWarm', 'WarmPaper']);
  await evalIn(popup, "document.querySelector('#toggle-btn').focus()");

  await sendKey(popup, 'Enter', 'Enter', 13, '\r');
  await waitOverlayState(reader.page, true);
  await waitPopupCondition(popup, `document.getElementById('status-pill').dataset.state === 'on'`, 'Keyboard toggle ON');
  assert.equal(await evalIn(popup, "document.querySelector('#toggle-btn').getAttribute('aria-checked')"), 'true');
  const classic15Hash = await snap(reader.page, 'after-reading-classic-15.png');
  assert.notEqual(classic15Hash, offHash);

  await evalIn(popup, `document.getElementById('intensity-slider').focus()`);
  await sendKey(popup, 'ArrowRight', 'ArrowRight', 39);
  await waitPopupCondition(popup, `document.getElementById('intensity-value').textContent === '51%'`, 'Keyboard ArrowRight 51%');
  await within(evalIn(worker, `new Promise((res, rej) => { const end = Date.now() + 5000; const f = async () => { const s = await chrome.storage.local.get(['intensity']); if (s.intensity === 15.3) return res(s); if (Date.now() > end) return rej(new Error('storage not 15.3')); setTimeout(f, 25); }; f(); })`), 'Keyboard commit 51%');
  await sendKey(popup, 'ArrowRight', 'ArrowRight', 39);
  await waitPopupCondition(popup, "document.getElementById('intensity-slider').getAttribute('aria-valuetext') === '52%'", 'Keyboard 52%');
  assert.equal(await evalIn(popup, `${pickerAnimations}.length`), 0, 'Strength changes stay still');
  await sendKey(popup, 'ArrowLeft', 'ArrowLeft', 37);
  await sendKey(popup, 'ArrowLeft', 'ArrowLeft', 37);
  await waitPopupCondition(popup, `document.getElementById('intensity-value').textContent === '50%'`, 'Keyboard ArrowLeft 50%');
  await within(evalIn(worker, `new Promise((res, rej) => { const end = Date.now() + 5000; const f = async () => { const s = await chrome.storage.local.get(['intensity']); if (s.intensity === 15) return res(s); if (Date.now() > end) return rej(new Error('storage not 15')); setTimeout(f, 25); }; f(); })`), 'Keyboard commit 50%');

  await reader.page.call('Runtime.enable');
  const readerIsolated = reader.page.contexts.find(c => c.origin === `chrome-extension://${extension.id}`);
  assert(readerIsolated, 'Isolated extension context must exist on active reading page');
  readValue(await reader.page.call('Runtime.evaluate', {
    contextId: readerIsolated.id,
    expression: `(() => {
      const orig = globalThis.createImageBitmap;
      globalThis.__mattepulpDecodeCount = 0;
      globalThis.__mattepulpOrigDecode = orig;
      globalThis.createImageBitmap = (...args) => { globalThis.__mattepulpDecodeCount += 1; return orig(...args); };
    })()`,
  }));
  await dragSlider(popup, 1.0);
  await waitPopupCondition(popup, `document.getElementById('intensity-value').textContent === '100%'`, 'Drag slider to 100%');
  await within(evalIn(worker, `new Promise((res, rej) => { const end = Date.now() + 5000; const f = async () => { const s = await chrome.storage.local.get(['intensity']); if (s.intensity === 30) return res(s); if (Date.now() > end) return rej(new Error('storage not 30')); setTimeout(f, 25); }; f(); })`), 'Commit 30%');
  const decodeDuringDrag = readValue(await reader.page.call('Runtime.evaluate', {
    contextId: readerIsolated.id, expression: 'globalThis.__mattepulpDecodeCount', returnByValue: true,
  }));
  assert.equal(decodeDuringDrag, 0, 'Same-texture intensity drag must not re-decode the texture');
  readValue(await reader.page.call('Runtime.evaluate', {
    contextId: readerIsolated.id, expression: 'globalThis.createImageBitmap = globalThis.__mattepulpOrigDecode;',
  }));
  const classic30Hash = await snap(reader.page, 'after-reading-classic-30.png');
  assert.notEqual(classic30Hash, classic15Hash, '30% intensity must render distinct pixels from 15%');
  assert.notEqual(classic30Hash, offHash, '30% intensity must differ from off state');

  await dragSlider(popup, 0.0);
  await waitPopupCondition(popup, `document.getElementById('intensity-value').textContent === '0%'`, 'Drag slider to 0%');
  await within(evalIn(worker, `new Promise((res, rej) => { const end = Date.now() + 5000; const f = async () => { const s = await chrome.storage.local.get(['intensity']); if (s.intensity === 0) return res(s); if (Date.now() > end) return rej(new Error('storage not 0')); setTimeout(f, 25); }; f(); })`), 'Commit to 0%');

  assert.equal(await snap(reader.page, 'after-reading-classic-0.png'), offHash);
  await dragSlider(popup, 0.2);
  await waitPopupCondition(popup, `document.getElementById('intensity-value').textContent === '20%'`, '20% strength');
  await within(evalIn(worker, `new Promise((res, rej) => { const end = Date.now() + 5000; const f = async () => { const s = await chrome.storage.local.get(['intensity']); if (s.intensity === 6) return res(s); if (Date.now() > end) return rej(new Error('storage not 6')); setTimeout(f, 25); }; f(); })`), 'Commit to 20%');
  const classic20Hash = await snap(reader.page, 'after-reading-classic-20.png');
  assert.notEqual(classic20Hash, offHash);
  assert.notEqual(classic20Hash, classic15Hash);
  const textureHashes = [classic20Hash];
  await checkSelectionMotion(popup);
  for (const [id, file] of [
    ['WhisperWeave', 'after-reading-weave-20.png'],
    ['Parchment', 'after-reading-parchment-20.png'],
    ['VellumMist', 'after-reading-vellum-20.png'],
    ['RicePaper', 'after-reading-RicePaper-20.png'],
    ['CottonRag', 'after-reading-CottonRag-20.png'],
    ['BambooLaid', 'after-reading-BambooLaid-20.png'],
    ['Mulberry', 'after-reading-Mulberry-20.png'],
  ]) {
    await clickInPopup(popup, `.texture-card[data-texture="${id}"]`);
    await waitPopupCondition(popup, `document.querySelector('.texture-card[aria-pressed="true"]')?.dataset.texture === ${JSON.stringify(id)}`, `Select ${id}`);
    await within(evalIn(worker, `new Promise((res, rej) => { const end = Date.now() + 5000; const f = async () => { const s = await chrome.storage.local.get(['texture']); if (s.texture === ${JSON.stringify(id)}) return res(s); if (Date.now() > end) return rej(new Error('storage texture mismatch')); setTimeout(f, 25); }; f(); })`), `Persist ${id}`);
    textureHashes.push(await snap(reader.page, file));
  }
  assert.equal(new Set(textureHashes).size, 8, 'All eight textures must render distinct pixels');

  await dragSlider(popup, 1);
  await waitPopupCondition(popup, "chrome.storage.local.get('intensity').then(s => s.intensity === 30)", 'Commit Mulberry intensity');
  for (const [i, tone] of ['Original', 'LightWarm', 'WarmPaper'].entries()) {
    await clickInPopup(popup, `[data-tone="${tone}"]`);
    await waitPopupCondition(popup, `(async () => {
      const prefs = await chrome.storage.local.get(null);
      return prefs.tone === '${tone}' && prefs.intensity === 30;
    })()`, 'Persist Mulberry ' + tone);
    assert.equal((await popupState(popup)).tone, tone);
    const pixels = await evalIn(reader.page, `[...${overlayNode}.getContext('2d').getImageData(0,0,64,64).data]`);
    if (studioPixels) {
      const expected = studioPixels[i];
      let maxError = 0;
      for (let j = 0; j < pixels.length; j += 4) {
        assert.equal(pixels[j+3], expected[j+3]);
        for (let c = 0; c < 3; c++) {
          maxError = Math.max(maxError, Math.abs(pixels[j+c] - expected[j+c]) * pixels[j+3] / 255);
        }
      }
      console.log(tone, 'maximum premultiplied RGB difference', maxError);
      assert(maxError <= 1, tone + ' premultiplied RGB error ' + maxError);
    }
  }
  console.log('Mulberry tones verified', {studioComparison: Boolean(studioPixels)});
  await dragSlider(popup, 0.2);
  await clickInPopup(popup, '.texture-card[data-texture="Parchment"]');
  await waitPopupCondition(popup, `document.querySelector('.texture-card[aria-pressed="true"]')?.dataset.texture === 'Parchment'`, 'Select Parchment');
  await dragSlider(popup, 1.0);
  await waitPopupCondition(popup, `document.getElementById('intensity-value').textContent === '100%'`, 'Parchment 100%');
  await within(evalIn(worker, `new Promise((res, rej) => { const end = Date.now() + 5000; const f = async () => { const s = await chrome.storage.local.get(['texture', 'intensity']); if (s.texture === 'Parchment' && s.intensity === 30) return res(s); if (Date.now() > end) return rej(new Error('storage not Parchment 30')); setTimeout(f, 25); }; f(); })`), 'Persist Parchment 30%');
  const parchment30Hash = await snap(reader.page, 'after-reading-parchment-30.png');
  assert.notEqual(parchment30Hash, textureHashes[2], 'Parchment 30% must differ from Parchment 20%');

  await dragSlider(popup, 0.8);
  await waitPopupCondition(popup, `Number(document.getElementById('intensity-slider').value) >= 78 && Number(document.getElementById('intensity-slider').value) <= 82`, 'Drag near 80%');
  const showcasePercent = await evalIn(popup, `Number(document.getElementById('intensity-slider').value)`);
  const showcaseIntensity = showcasePercent * 30 / 100;
  await within(evalIn(worker, `new Promise((res, rej) => { const end = Date.now() + 5000; const f = async () => { const s = await chrome.storage.local.get(['intensity']); if (s.intensity === ${showcaseIntensity}) return res(s); if (Date.now() > end) return rej(new Error('storage not settled')); setTimeout(f, 25); }; f(); })`), 'Persist showcase intensity');
  await popup.call('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 1, y: 1});
  await popup.call('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'light'}]});
  await evalIn(popup, `Promise.all(document.getAnimations().map(a => a.finished)).catch(() => {})`);
  await new Promise(resolvePaint => setTimeout(resolvePaint, 160));
  await snap(popup, 'after-popup-light-on.png');
  await popup.call('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'dark'}]});
  await evalIn(popup, `Promise.all(document.getAnimations().map(a => a.finished)).catch(() => {})`);
  await new Promise(resolvePaint => setTimeout(resolvePaint, 160));
  await snap(popup, 'after-popup-dark-on.png');
  await popup.call('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'light'}]});
  await new Promise(resolvePaint => setTimeout(resolvePaint, 160));

  const allSwTargets = await browser.call('Target.getTargets');
  const swInfo = allSwTargets.targetInfos.find(item => item.type === 'service_worker' && item.url.startsWith(`chrome-extension://${extension.id}/`));
  assert(swInfo, 'Extension service worker must be running');
  const {sessionId: swSession} = await browser.call('Target.attachToTarget', {targetId: swInfo.targetId, flatten: true});
  debugSession = swSession;
  await browser.call('Runtime.enable', {}, swSession);
  readValue(await browser.call('Runtime.evaluate', {
    expression: `(() => {
      globalThis.__origStorageSet = chrome.storage.local.set.bind(chrome.storage.local);
      chrome.storage.local.set = () => Promise.reject(new Error('Simulated quota error'));
    })()`,
  }, swSession));
  const previousSession = await evalIn(worker, 'chrome.storage.session.get(null)');
  await evalIn(popup, `(() => {
    const select = document.querySelector('#finish');
    select.value = 'fiber';
    select.dispatchEvent(new Event('change'));
    document.querySelector('#finish-save').click();
  })()`);
  await waitPopupCondition(popup, "document.querySelector('#finish-status').dataset.error === 'true'", 'Failed finish save');
  assert.deepEqual(await evalIn(worker, 'chrome.storage.session.get(null)'), previousSession);
  assert.equal(await evalIn(popup, "document.querySelector('#finish').value"), 'original');
  assert.equal(await evalIn(worker, "chrome.storage.local.get('paperFinishes').then(v => !!v.paperFinishes)"), false);
  console.log('Failed finish save rolled back the tab session and kept local preferences.');
  await clickInPopup(popup, '.texture-card[data-texture="VellumMist"]');
  await waitPopupCondition(popup, `!document.getElementById('notice').hidden && !document.getElementById('retry-btn').hidden`, 'Save error rollback notice');
  const rollbackUi = await popupState(popup);
  assert.equal(await evalIn(popup, `${pickerAnimations}.length`), 0, 'Rollback cancels selection');
  assert.equal(rollbackUi.selectedTexture, 'Parchment', 'Popup must roll back to previous texture on save failure');
  assert.equal(rollbackUi.intensity, showcasePercent);
  assert.equal(rollbackUi.noticeText, messages.saveFailed);
  const liveAfterRollback = readValue(await reader.page.call('Runtime.evaluate', {
    contextId: readerIsolated.id,
    expression: `({textureId: globalThis.__mattepulp_overlay_controller__?.textureId, intensity: globalThis.__mattepulp_overlay_controller__?.intensity})`,
    returnByValue: true,
  }));
  assert.deepEqual(liveAfterRollback, {textureId: 'Parchment', intensity: showcaseIntensity});
  await waitPopupCondition(popup, "document.getElementById('toggle-btn').getBoundingClientRect().bottom <= innerHeight", 'Save error fits popup');
  await popup.call('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 1, y: 1});
  await new Promise(resolvePaint => setTimeout(resolvePaint, 160));
  await snap(popup, 'after-popup-save-error.png');

  readValue(await browser.call('Runtime.evaluate', {
    expression: `chrome.storage.local.set = globalThis.__origStorageSet;`,
  }, swSession));
  await clickInPopup(popup, '#retry-btn');
  await within(evalIn(worker, `new Promise((res, rej) => { const end = Date.now() + 5000; const f = async () => { const s = await chrome.storage.local.get(['texture', 'intensity']); if (s.texture === 'VellumMist' && s.intensity === ${showcaseIntensity}) return res(s); if (Date.now() > end) return rej(new Error('retry did not persist VellumMist')); setTimeout(f, 25); }; f(); })`), 'Retry persist VellumMist');
  await waitPopupCondition(popup, `document.getElementById('notice').hidden && document.querySelector('.texture-card[aria-pressed="true"]')?.dataset.texture === 'VellumMist'`, 'Retry recovery');
  await browser.call('Target.detachFromTarget', {sessionId: swSession});
  debugSession = undefined;
  assert.deepEqual(await readStorage(worker), {texture: 'VellumMist', intensity: showcaseIntensity, tone:'WarmPaper'});
  await closePopup(extension.id, popup);

  await evalIn(reader.page, `(() => {
    const box = document.createElement('div');
    box.id = 'mattepulp-input-fixture';
    box.style.cssText = 'position:fixed;left:40px;top:40px;z-index:1000;background:white;color:black;padding:10px';
    box.innerHTML = '<span id="mattepulp-select">Paper texture reading sample</span> <a id="mattepulp-link" href="#mattepulp-link-target">Reading link</a>';
    document.body.append(box);
  })()`);
  const textRect = await evalIn(reader.page, `(() => { const r = document.querySelector('#mattepulp-select').getBoundingClientRect(); return {left: r.left, right: r.right, y: r.top + r.height / 2}; })()`);
  await reader.page.call('Input.dispatchMouseEvent', {type: 'mousePressed', x: textRect.left + 2, y: textRect.y, button: 'left', clickCount: 1});
  await reader.page.call('Input.dispatchMouseEvent', {type: 'mouseMoved', x: textRect.right - 2, y: textRect.y, button: 'left', buttons: 1});
  await reader.page.call('Input.dispatchMouseEvent', {type: 'mouseReleased', x: textRect.right - 2, y: textRect.y, button: 'left', clickCount: 1});
  assert.match(await evalIn(reader.page, 'getSelection().toString()'), /texture reading/);
  // Sample the same blank patch of the document before and after scrolling.
  const paperPatch = async y => {
    const clip = {x: 60, y, width: 96, height: 96, scale: 1};
    const {data} = await reader.page.call('Page.captureScreenshot', {format: 'png', clip});
    return createHash('sha256').update(data).digest('hex');
  };
  const originalPatch = await paperPatch(540);
  const scrolled = evalIn(reader.page, `new Promise(resolve => addEventListener('scroll', () => resolve(scrollY), {once: true}))`);
  await reader.page.call('Input.dispatchMouseEvent', {type: 'mouseWheel', x: 500, y: 500, deltaX: 0, deltaY: 400});
  assert(await within(scrolled, 'Mouse wheel scroll') > 0, 'Mouse wheel must scroll the reading page');
  await evalIn(reader.page, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  assert.equal(await paperPatch(540), originalPatch, 'Paper must move with the reading page');
  await evalIn(reader.page, 'window.scrollTo(0, 0)');

  const zoom = await evalIn(worker, `(async () => { const [tab] = await chrome.tabs.query({active: true, currentWindow: true}); await chrome.tabs.setZoom(tab.id, 1.25); return chrome.tabs.getZoom(tab.id); })()`);
  assert.equal(zoom, 1.25);
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width: 1150, height: 750, deviceScaleFactor: 2, mobile: false});
  const highDensity = await within(evalIn(reader.page, `new Promise(resolve => {
    const canvas = ${overlayNode};
    const check = () => {
      if (canvas.width !== Math.round(canvas.clientWidth * devicePixelRatio) || canvas.height !== Math.round(canvas.clientHeight * devicePixelRatio)) return;
      observer.disconnect();
      const corner = canvas.getContext('2d').getImageData(canvas.width - 32, canvas.height - 32, 32, 32).data;
      resolve({dpr: devicePixelRatio, width: canvas.width, height: canvas.height, painted: corner.some((value, index) => index % 4 === 3 && value > 0)});
    };
    const observer = new MutationObserver(check);
    observer.observe(canvas, {attributes: true, attributeFilter: ['width', 'height']});
    check();
  })`), 'Resized canvas at 125% zoom and 2x density');
  assert(highDensity.dpr > 1);
  assert.equal(highDensity.painted, true);
  console.log('Resized paper backing at 125% zoom, 2x density:', JSON.stringify(highDensity));
  await snap(reader.page, 'after-zoom-125-density-2.png');
  await evalIn(worker, `(async () => { const [tab] = await chrome.tabs.query({active: true, currentWindow: true}); await chrome.tabs.setZoom(tab.id, 1); })()`);
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width: 1000, height: 700, deviceScaleFactor: 1, mobile: false});

  const beforeIdle = await observeVisiblePaper(reader.page);
  assert.deepEqual(beforeIdle, {visible: true, painted: true, changesPixels: true}, 'Paper must visibly change reading pixels before idle');
  const idleStart = Date.now();
  const idle = [];
  for (let seconds = 5; seconds <= 70; seconds += 5) {
    await new Promise(resolveWait => setTimeout(resolveWait, Math.max(0, idleStart + seconds * 1000 - Date.now())));
    idle.push({elapsedMs: Date.now() - idleStart, ...await observeVisiblePaper(reader.page)});
  }
  await writeFile(join(evidence, 'idle.json'), JSON.stringify(idle, null, 2));
  assert(idle.every(item => item.visible && item.painted && item.changesPixels), 'Paper must visibly change reading pixels throughout 70 seconds of idle');
  popup = await openPopup(extension.id);
  const afterIdleUi = await popupState(popup);
  assert.equal(afterIdleUi.statusState, 'on', 'Reopening popup after 70s idle must report active state');
  assert.equal(afterIdleUi.selectedTexture, 'VellumMist');
  assert.equal(afterIdleUi.intensity, showcasePercent);
  await closePopup(extension.id, popup);

  const beforeRestart = await browser.call('Target.getTargets');
  const oldWorker = beforeRestart.targetInfos.find(item => item.type === 'service_worker' && item.url.startsWith(`chrome-extension://${extension.id}/`));
  assert(oldWorker, 'The extension worker must be running before the restart');
  assert.equal((await browser.call('Target.closeTarget', {targetId: oldWorker.targetId})).success, true);
  await waitForWorker(extension.id, workers => !workers.some(item => item.targetId === oldWorker.targetId), 'The old worker must have stopped');
  assert.deepEqual(await observeVisiblePaper(reader.page), {visible: true, painted: true, changesPixels: true}, 'Stopping the worker must not hide or erase the paper');
  popup = await openPopup(extension.id);
  const restartedUi = await popupState(popup);
  assert.equal(restartedUi.tone, 'WarmPaper');
  assert.equal(restartedUi.statusState, 'on');
  assert.equal(restartedUi.selectedTexture, 'VellumMist');
  assert.equal(restartedUi.intensity, showcasePercent);
  await waitForWorker(extension.id, workers => workers.some(item => item.targetId !== oldWorker.targetId), 'Reopening the popup must start a new worker');
  assert.deepEqual(await observeVisiblePaper(reader.page), {visible: true, painted: true, changesPixels: true}, 'Restarting the worker must not hide or erase the paper');
  await closePopup(extension.id, popup);

  // Re-enable after DOM removal before another tab changes the default tone.
  await evalIn(reader.page, `${overlayNode}.remove()`);
  popup = await openPopup(extension.id);
  await clickInPopup(popup, '#toggle-btn');
  await waitOverlayState(reader.page, true);
  await closePopup(extension.id, popup);

  const second = await pageFor(readingUrl);
  await browser.call('Target.activateTarget', {targetId: second.id});
  assert.equal(await evalIn(second.page, overlay), false, 'New tab must not auto-apply paper');
  popup = await openPopup(extension.id);
  const secondUi = await popupState(popup);
  assert.equal(secondUi.tone, 'WarmPaper');
  assert.equal(secondUi.statusState, 'off');
  assert.equal(secondUi.selectedTexture, 'VellumMist', 'New tab popup must reuse locally saved texture');
  assert.equal(secondUi.intensity, showcasePercent, 'New tab popup must reuse locally saved intensity');
  await closePopup(extension.id, popup);
  await evalIn(second.page, `navigation.updateCurrentEntry({state: {reading: true}})`);
  assert.equal(await evalIn(second.page, 'navigation.currentEntry.getState().reading'), true);
  assert.equal(await evalIn(second.page, overlay), false);
  const cancelledWhileOff = await evalIn(second.page, `(async () => {
    const before = location.href;
    let count = 0;
    navigation.addEventListener('navigate', event => { count++; event.preventDefault(); }, {once: true});
    try { await navigation.navigate('#cancelled-off').finished; } catch {}
    return {count, unchanged: location.href === before};
  })()`);
  assert.deepEqual(cancelledWhileOff, {count: 1, unchanged: true});
  assert.equal(await evalIn(second.page, overlay), false);
  const offLoad = second.page.event('Page.loadEventFired');
  await second.page.call('Page.navigate', {url: nextUrl});
  await within(offLoad, 'Off-state navigation');
  assert.equal(await evalIn(second.page, 'location.pathname'), '/next');
  assert.equal(await evalIn(second.page, overlay), false);
  popup = await openPopup(extension.id);
  await clickInPopup(popup, '[data-tone=LightWarm]');
  await waitOverlayState(second.page, true);
  assert.equal((await popupState(popup)).tone, 'LightWarm');
  await clickInPopup(popup, '#toggle-btn');
  await waitOverlayState(second.page, false);
  await closePopup(extension.id, popup);
  assert.equal(await evalIn(reader.page, overlay), true, 'Closing second tab must not affect first tab');
  await browser.call('Target.closeTarget', {targetId: second.id});
  second.page.close();

  await browser.call('Target.activateTarget', {targetId: reader.id});
  await evalIn(reader.page, `navigation.updateCurrentEntry({state: {reading: true}})`);
  assert.equal(await evalIn(reader.page, 'navigation.currentEntry.getState().reading'), true);
  assert.equal(await evalIn(reader.page, overlay), true, 'Updating only history state must keep the paper');
  const link = await evalIn(reader.page, `(() => { const e = document.querySelector('#mattepulp-link'), r = e.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2, hit: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === e}; })()`);
  assert.equal(link.hit, true, 'The paper layer must not cover the link');
  const beforeCancelled = await evalIn(reader.page, 'location.href');
  await evalIn(reader.page, `window.__cancelledNavigation = 0; navigation.addEventListener('navigate', event => { window.__cancelledNavigation++; event.preventDefault(); }, {once: true})`);
  await reader.page.call('Input.dispatchMouseEvent', {type: 'mousePressed', x: link.x, y: link.y, button: 'left', clickCount: 1});
  await reader.page.call('Input.dispatchMouseEvent', {type: 'mouseReleased', x: link.x, y: link.y, button: 'left', clickCount: 1});
  assert.equal(await evalIn(reader.page, 'window.__cancelledNavigation'), 1, 'The cancelled navigation event must occur');
  assert.equal(await evalIn(reader.page, 'location.href'), beforeCancelled);
  assert.equal(await evalIn(reader.page, overlay), true, 'A cancelled navigation must leave the paper visible');

  await reader.page.call('Input.dispatchMouseEvent', {type: 'mousePressed', x: link.x, y: link.y, button: 'left', clickCount: 1});
  await reader.page.call('Input.dispatchMouseEvent', {type: 'mouseReleased', x: link.x, y: link.y, button: 'left', clickCount: 1});
  assert.equal(await evalIn(reader.page, overlay), true, 'Following a same-document link must retain paper');

  await evalIn(reader.page, `history.pushState({}, '', '#mattepulp-test')`);
  assert.equal(await evalIn(reader.page, overlay), true, 'pushState must retain paper');
  await evalIn(reader.page, `location.hash = 'mattepulp-anchor'`);
  assert.equal(await evalIn(reader.page, overlay), true, 'Hash navigation must retain paper');

  const loaded = reader.page.event('Page.loadEventFired');
  await reader.page.call('Page.reload');
  await within(loaded, 'Reload');
  assert.equal(await waitOverlayState(reader.page, true), true, 'An authorized reload must restore paper');

  popup = await openPopup(extension.id);
  assert.equal((await popupState(popup)).tone, 'WarmPaper', 'Reload must preserve this tab’s tone');
  await closePopup(extension.id, popup);
  await evalIn(reader.page, `window.addEventListener('pageshow', event => { window.__mattepulpRestored = event.persisted; }); window.__mattepulpRestored = undefined;`);
  const navHistory = await reader.page.call('Page.getNavigationHistory');
  const previousEntry = navHistory.entries[navHistory.currentIndex].id;
  const newLoad = reader.page.event('Page.loadEventFired');
  await reader.page.call('Page.navigate', {url: nextUrl});
  await within(newLoad, 'Cross-document navigation');
  assert.equal(await waitOverlayState(reader.page, true), true, 'An authorized new document must restore paper');
  const back = reader.page.event('Page.frameNavigated');
  await reader.page.call('Page.navigateToHistoryEntry', {entryId: previousEntry});
  await within(back, 'Back navigation');
  const cacheRestored = await within(evalIn(reader.page, `new Promise(resolve => { if (window.__mattepulpRestored !== undefined) resolve(window.__mattepulpRestored); else addEventListener('pageshow', event => resolve(event.persisted), {once: true}); })`), 'BFCache pageshow');
  assert.equal(cacheRestored, true, 'Back navigation must restore the prior document from BFCache');
  assert.equal(await waitOverlayState(reader.page, true), true, 'An authorized history traversal must restore paper');

  popup = await openPopup(extension.id);
  await clickInPopup(popup, '#toggle-btn');
  await waitOverlayState(reader.page, false);
  const isolated = reader.page.contexts.find(context => context.origin === `chrome-extension://${extension.id}`);
  assert(isolated, 'The action must create an extension isolated context in the current document');
  readValue(await reader.page.call('Runtime.evaluate', {
    contextId: isolated.id,
    expression: `globalThis.__decodeOriginal = globalThis.createImageBitmap;
      globalThis.__decodeStarted = new Promise(started => {
        globalThis.createImageBitmap = async (...args) => {
          await new Promise(release => { globalThis.__releaseDecode = release; started(); });
          return globalThis.__decodeOriginal(...args);
        };
      });`,
  }));
  const allTargets = await browser.call('Target.getTargets');
  const service = allTargets.targetInfos.find(item => item.type === 'service_worker' && item.url.startsWith(`chrome-extension://${extension.id}/`));
  assert(service, 'The extension worker must be available to record the in-flight action');
  const {sessionId} = await browser.call('Target.attachToTarget', {targetId: service.targetId, flatten: true});
  debugSession = sessionId;
  await browser.call('Runtime.enable', {}, sessionId);
  readValue(await browser.call('Runtime.evaluate', {
    expression: `(() => {
      const original = chrome.scripting.executeScript;
      const {promise, resolve} = Promise.withResolvers();
      globalThis.__mattepulpTrace = [];
      globalThis.__mattepulpFirstResult = promise;
      let firstTabId;
      chrome.scripting.executeScript = async function(request) {
        const {target, func, world} = request;
        if (func.name === 'applyOverlay' && firstTabId === undefined) firstTabId = target.tabId;
        globalThis.__mattepulpTrace.push({target, stage: func.name, world});
        const result = await original.call(this, request);
        if (func.name === 'applyOverlay' && target.tabId === firstTabId) resolve(result[0]?.result);
        return result;
      };
    })()`,
  }, sessionId));
  await clickInPopup(popup, '#toggle-btn');
  await within(reader.page.call('Runtime.evaluate', {
    contextId: isolated.id, expression: 'globalThis.__decodeStarted', awaitPromise: true, returnByValue: true,
  }), 'Original document bitmap decode started');
  await closePopup(extension.id, popup);
  await evalIn(reader.page, 'window.__mattepulpRestored = undefined');
  const raceHistory = await reader.page.call('Page.getNavigationHistory');
  const raceEntry = raceHistory.entries[raceHistory.currentIndex].id;
  const replaced = reader.page.event('Page.loadEventFired');
  await reader.page.call('Page.navigate', {url: nextUrl});
  await within(replaced, 'Document replacement');
  const trace = readValue(await browser.call('Runtime.evaluate', {expression: 'globalThis.__mattepulpTrace', returnByValue: true}, sessionId));
  const applyCalls = trace.filter(entry => entry.stage === 'applyOverlay');
  assert.equal(applyCalls.length, 1, 'The old action must not inject applyOverlay again after replacement');
  assert.equal(applyCalls[0].world, 'ISOLATED');
  assert.deepEqual(applyCalls[0].target.frameIds, [0]);
  assert.equal(await evalIn(reader.page, overlay), false, 'The old click must not draw on a replacement document');
  const concurrent = await pageFor(readingUrl);
  await browser.call('Target.activateTarget', {targetId: concurrent.id});
  const concurrentPopup = await openPopup(extension.id);
  await clickInPopup(concurrentPopup, '#toggle-btn');
  await waitOverlayState(concurrent.page, true);
  assert.equal((await popupState(concurrentPopup)).statusState, 'on');
  await closePopup(extension.id, concurrentPopup);
  assert.equal(await evalIn(reader.page, overlay), false);
  await browser.call('Target.activateTarget', {targetId: reader.id});
  const raceBack = reader.page.event('Page.frameNavigated');
  await reader.page.call('Page.navigateToHistoryEntry', {entryId: raceEntry});
  await within(raceBack, 'Return to interrupted document');
  const restoredRace = await within(evalIn(reader.page, `new Promise(resolve => { if (window.__mattepulpRestored !== undefined) resolve(window.__mattepulpRestored); else addEventListener('pageshow', event => resolve(event.persisted), {once: true}); })`), 'Interrupted document pageshow');
  assert.equal(restoredRace, true);
  assert.equal(await evalIn(reader.page, overlay), false);
  const originalWorld = reader.page.contexts.find(context => context.origin === `chrome-extension://${extension.id}`);
  assert(originalWorld);
  assert.equal(readValue(await reader.page.call('Runtime.evaluate', {
    contextId: originalWorld.id, expression: 'globalThis.__mattepulp_overlay_controller__ === undefined', returnByValue: true,
  })), true);
  await reader.page.call('Runtime.evaluate', {
    contextId: originalWorld.id, expression: 'globalThis.createImageBitmap = globalThis.__decodeOriginal; globalThis.__releaseDecode()',
  });
  const oldAction = readValue(await within(browser.call('Runtime.evaluate', {
    expression: 'globalThis.__mattepulpFirstResult', awaitPromise: true, returnByValue: true,
  }, sessionId), 'Cancelled decode result'));
  assert.deepEqual(oldAction, {status: 'cancelled'});
  assert.equal(await evalIn(reader.page, overlay), false);
  assert.equal(readValue(await browser.call('Runtime.evaluate', {
    expression: `globalThis.__mattepulpTrace.filter(e => e.stage === "applyOverlay" && e.target.tabId === ${applyCalls[0].target.tabId}).length`, returnByValue: true,
  }, sessionId)), 1);
  assert.equal(await evalIn(concurrent.page, overlay), true, 'Cancelling the old action must not remove the other tab paper');
  concurrent.page.close();
  await browser.call('Target.closeTarget', {targetId: concurrent.id});
  console.log('Interrupted action:', JSON.stringify({applyCalls: applyCalls.length, world: applyCalls[0].world, oldAction}));
  await browser.call('Target.detachFromTarget', {sessionId});
  debugSession = undefined;

  const restricted = await pageFor('chrome://extensions/');
  await browser.call('Target.activateTarget', {targetId: restricted.id});
  popup = await openPopup(extension.id);
  const restrictedUi = await popupState(popup);
  assert.equal(restrictedUi.statusState, 'unavailable');
  assert.equal(restrictedUi.noticeHidden, false);
  assert.equal(restrictedUi.noticeText, messages.blocked);
  assert.equal(restrictedUi.toggleDisabled, true);
  assert.equal(restrictedUi.sliderDisabled, true);
  assert(await evalIn(popup, "[...document.querySelectorAll('[data-tone]')].every(b => b.disabled)"));
  assert.equal(restrictedUi.allTexturesDisabled, true);
  assert.equal(restrictedUi.overflowX, false);
  await snap(popup, 'after-popup-restricted.png');
  assert.equal((await status(worker, 'blocked')).badge, '!');
  await closePopup(extension.id, popup);
  restricted.page.close();
  await browser.call('Target.closeTarget', {targetId: restricted.id});

  await browser.call('Target.activateTarget', {targetId: reader.id});
  popup = await openPopup(extension.id);
  await clickInPopup(popup, '#toggle-btn');
  await waitOverlayState(reader.page, true);
  await closePopup(extension.id, popup);
  const otherRestoredPage = await pageFor(nextUrl);
  const selectReadingTarget = targets => targets.find(item => item.type === 'page' && item.url.split('#')[0] === readingUrl);
  const otherTarget = (await browser.call('Target.getTargets')).targetInfos.find(item => item.targetId === otherRestoredPage.id);
  assert(otherTarget);
  assert.equal(selectReadingTarget([otherTarget]), undefined, 'A different reading page cannot satisfy restoration');
  otherRestoredPage.page.close();
  await browser.call('Target.activateTarget', {targetId: reader.id});
  reader.page.close();
  worker.close();
  await stopChrome();
  await startChrome(true);
  const installed = await browser.call('Extensions.getExtensions');
  if (!installed.extensions.some(item => item.id === extension.id && item.enabled)) {
    await browser.call('Extensions.loadUnpacked', {path: resolve('extension')});
  }
  const {restoredTarget, restored} = await (async () => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const targets = await fetch(browserHttp + '/json/list', {signal: AbortSignal.timeout(Math.max(1, deadline - Date.now()))}).then(r => r.json());
      const other = targets.find(item => item.type === 'page' && item.url.split('#')[0] === nextUrl);
      const ordered = other ? [other, ...targets.filter(item => item.id !== other.id)] : targets;
      const match = selectReadingTarget(ordered);
      if (match) {
        const page = await within(connect(match.webSocketDebuggerUrl), 'Restored page connection', Math.max(1, deadline - Date.now()));
        const ready = await within(evalIn(page, `document.readyState === 'complete' && location.origin === ${JSON.stringify(fixtureOrigin)} && location.pathname === '/read' && Boolean(document.querySelector('#probe-state'))`), 'Restored reading document', Math.max(1, deadline - Date.now()));
        if (ready) return {restoredTarget: match, restored: page};
        page.close();
      }
      await new Promise(resolveWait => setTimeout(resolveWait, 50));
    }
    throw Error('The previously open reading document must be restored and loaded');
  })();
  assert.equal(await evalIn(restored, overlay), false, 'Paper must not auto-return after browser restart');
  await browser.call('Target.activateTarget', {targetId: restoredTarget.id});
  popup = await openPopup(extension.id);
  const restartUi = await popupState(popup);
  assert.equal(await evalIn(popup, `${pickerAnimations}.length`), 0, 'Restore without animation');
  assert.equal(restartUi.statusState, 'off');
  assert.equal(restartUi.tone, 'LightWarm');
  assert.equal(restartUi.selectedTexture, 'VellumMist', 'Local texture preference must survive browser restart');
  assert.equal(restartUi.intensity, showcasePercent, 'Local intensity preference must survive browser restart');
  await closePopup(extension.id, popup);
  restored.close();
  console.log('Popup manual-on, 8 textures, 0%-100% intensity, local storage, rollback, CSP, idle, zoom, navigation, restricted page, and restart passed.');
} finally {
  try {
    if (debugSession) {
      try { await within(browser.call('Debugger.resume', {}, debugSession), 'Release debugger'); } catch {}
    }
    await stopChrome();
  } finally {
    try {
      if (profile) await rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
    } finally {
      if (fixtureServer?.listening) await new Promise((resolveClose, reject) => fixtureServer.close(error => error ? reject(error) : resolveClose()));
    }
  }
}
