const $ = selector => document.querySelector(selector);
const sheet = $('#sheet');
const canvas = $('#paper');
const split = $('#split');
const intensity = $('#intensity');
const papers = document.querySelectorAll('.choices button');
const tones = document.querySelectorAll('.tones button');
const shifts = {Original: [0, 0, 0], LightWarm: [14, 3, -18], WarmPaper: [30, 6, -38]};
const released = ['ClassicMatte', 'WhisperWeave', 'Parchment', 'VellumMist'];
const english = !navigator.language.startsWith('zh');
let paper = $('.choices [value="BambooLaid"]');
let tone = $('.tones [aria-pressed="true"]');
let image, pending, pattern, failed;
const packages = document.querySelectorAll('.packages button');
let selection, sample, legacyOpacity;
function currentOpacity() {
  return legacyOpacity ?? intensity.valueAsNumber * 30 / 100;
}

// Keep the exact old opacity separate from its rounded slider position.
function showPackage(button) {
  selection ??= {paper, tone, strength: intensity.valueAsNumber, legacyOpacity};
  const step = button.value === 'Chrome' ? 1 : 5;
  const desired = selection.legacyOpacity ?? selection.strength * 30 / 100;
  legacyOpacity = Math.max(15, Math.round(desired / step) * step);
  sample = button;
  intensity.value = Math.round(legacyOpacity * 100 / 30);
  tone = $('.tones [value="Original"]');
  load(released.includes(selection.paper.value) ? selection.paper : $('.choices [value="ClassicMatte"]'));
}

function leaveSample() {
  sample = selection = null;
}

$('#restore').onclick = () => {
  const original = selection;
  leaveSample();
  legacyOpacity = original.legacyOpacity;
  intensity.value = original.strength;
  tone = original.tone;
  load(original.paper);
};

function compatibility() {
  const opacity = currentOpacity();
  if (sample) {
    return english
      ? `${sample.value} download · ${paper.textContent}, original tone, ${opacity}% opacity (about ${intensity.value}% strength).`
      : `${sample.value} 下载包 · ${paper.textContent}，原色，选 ${opacity}% 不透明度（约为新版 ${intensity.value}% 强度）。`;
  }
  // Preserve the exact preview opacity before looking for the nearest whole setting.
  const source = english
    ? `Build from source for ${intensity.value}% strength (${opacity}% opacity).`
    : `从源码构建即可使用 ${intensity.value}% 强度（${opacity}% 不透明度）。`;
  if (!released.includes(paper.value) || tone.value !== 'Original') return source;
  if (opacity < 15) {
    return source + (english
      ? ' The minimum opacity in the downloads is 15%.'
      : '下载包最低不透明度为 15%。');
  }

  const level = Math.round(opacity);
  const desktopLevel = [15, 20, 25, 30].includes(level);
  if (opacity !== level) {
    const target = desktopLevel ? (english ? 'all three downloads' : '三个下载包')
      : (english ? 'the Chrome preview ZIP' : 'Chrome 预览版');
    return english
      ? `${source} The closest whole setting in ${target} is ${level}%.`
      : `${source}${target}最接近的整数档为 ${level}%。`;
  }
  if (desktopLevel) {
    return english ? `Use ${level}% in all three downloads.` : `三个下载包均可选 ${level}%。`;
  }
  return english ? `Only the Chrome preview ZIP offers this setting (${level}%).` : `仅 Chrome 预览版支持这组设置，请选 ${level}%。`;
}

// Dragging the divider should not repeat an unchanged live-region announcement.
function announce(selector, message) {
  const element = $(selector);
  if (element.textContent !== message) element.textContent = message;
}

function describe() {
  const live = !!pattern && !failed;
  canvas.hidden = split.hidden = !live;
  $('#original').hidden = !live || split.value === '0' || split.value === '100';
  $('#summary').textContent = live && split.value !== '100'
    ? `${paper.textContent} · ${intensity.value}%` : (english ? 'Original only' : '全页原屏');
  $('#hint').classList.toggle('error', failed);
  announce('#hint', failed ? (english ? 'Paper unavailable. Showing original.' : '纸纹加载失败，当前为原屏。')
    : live ? (english ? 'Drag to compare' : '拖动分界线对比') : (english ? 'Loading paper…' : '纸纹加载中…'));
  announce('#fit', live ? compatibility() : '');
  announce('output', `${intensity.value}%`);
  intensity.style.setProperty('--strength', `${intensity.value}%`);
  intensity.setAttribute('aria-valuetext', `${intensity.value}%`);
  split.setAttribute('aria-valuetext', (english ? 'Original ' : '原屏 ') + split.value + '%');
  sheet.style.setProperty('--split', split.value + '%');
}

function translate() {
  document.documentElement.lang = english ? 'en' : 'zh-Hans';
  if (english) {
    for (const item of document.querySelectorAll('[data-en]')) {
      item.textContent = item.dataset.en;
      if (item.dataset.anchor) {
        item.href = item.href.replace(/README\.zh-CN\.md#.*/, 'README.md#' + item.dataset.anchor);
      }
    }
  }
  split.setAttribute('aria-label', english ? 'Original share on the left' : '左侧原屏占比');
  describe();
}

// Match the offline studio: shift unpremultiplied RGB before applying strength to the 30% tile.
function makePattern(context) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 512;
  const brush = tile.getContext('2d');
  brush.drawImage(image, 0, 0);
  if (tone.value !== 'Original') {
    const pixels = brush.getImageData(0, 0, 512, 512);
    const shift = shifts[tone.value];
    for (let i = 0; i < pixels.data.length; i += 4) {
      for (let c = 0; c < 3; c++) pixels.data[i + c] += shift[c];
    }
    brush.putImageData(pixels, 0, 0);
  }
  return context.createPattern(tile, 'repeat');
}

function paint() {
  if (image?.naturalWidth && !failed) {
    try {
      const scale = Math.min(3, devicePixelRatio);
      const width = Math.round(sheet.clientWidth * scale);
      const height = Math.round(sheet.clientHeight * scale);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const context = canvas.getContext('2d');
      pattern ??= makePattern(context);
      if (!pattern || context.isContextLost?.()) throw Error('Paper canvas unavailable');
      context.clearRect(0, 0, width, height);
      context.fillStyle = pattern;
      context.globalAlpha = currentOpacity() / 30;
      context.fillRect(0, 0, width, height);
    } catch {
      failed = true;
    }
  }
  describe();
}

function change() {
  $('#restore').hidden = !sample;
  for (const button of packages) button.setAttribute('aria-pressed', button === sample);
  if (split.value === '100') split.value = 50;
  for (const button of [...papers, ...tones]) {
    button.setAttribute('aria-pressed', button === paper || button === tone);
  }
  paint();
}

async function load(button) {
  paper = button;
  image = pattern = null;
  failed = false;
  change();
  const next = pending = new Image();
  next.src = `${button.value}.png`;
  try {
    await next.decode();
    if (next.naturalWidth !== 512 || next.naturalHeight !== 512) throw Error('Invalid paper size');
  } catch {
    if (pending === next) {
      failed = true;
      describe();
    }
    return;
  }
  if (pending !== next) return;
  image = next;
  paint();
}

function drawHills() {
  for (let i = 0; i < 54; i++) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const t = i / 54;
    let d = '';
    for (let x = 0; x <= 600; x += 2) {
      const y = 43 + 101*t + (1-t)*(24*Math.sin(x/61+3*t) + 11*Math.cos(x/24+t)
        + 22*Math.cos(x/140+5) + 1.3*Math.sin(x/4+i/9));
      d += (x ? 'L' : 'M') + x + ' ' + y.toFixed(1);
    }
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', .6 + i/70);
    path.setAttribute('opacity', .42 + i/100);
    $('#hills').append(path);
  }
}

translate();
$('.preview').hidden = false;
drawHills();
for (const button of papers) {
  button.onclick = () => { leaveSample(); load(button); };
  const swatch = button.querySelector('canvas');
  const pixels = Uint8ClampedArray.from(atob(swatch.dataset.crop), byte => byte.charCodeAt(0));
  const context = swatch.getContext('2d');
  if (context) {
    context.putImageData(new ImageData(pixels, 44, 44), 0, 0);
    context.drawImage(swatch, 0, 0);
  }
}
for (const button of tones) {
  button.onclick = () => { leaveSample(); tone = button; pattern = null; change(); };
}
split.oninput = describe;
intensity.oninput = () => { legacyOpacity = undefined; leaveSample(); change(); };
for (const button of packages) button.onclick = () => showPackage(button);
$('#dark').onclick = event => event.currentTarget.setAttribute('aria-pressed', sheet.classList.toggle('dark'));
canvas.oncontextlost = () => { failed = true; describe(); };
new ResizeObserver(paint).observe(sheet);
load(paper);
