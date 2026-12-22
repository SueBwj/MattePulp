const byId = (id) => document.getElementById(id);
const theme = byId('theme');
function setDark(dark) {
  document.documentElement.classList.toggle('dark', dark);
  theme.setAttribute('aria-pressed', dark);
}
setDark(matchMedia('(prefers-color-scheme: dark)').matches);
theme.hidden = false;
theme.onclick = () => setDark(!document.documentElement.classList.contains('dark'));

const sheet = byId('sheet');
const layer = sheet.querySelector('canvas');
const drawPaper = paperRenderer(sheet, layer);
const paper = byId('paper');
const tone = byId('tone');
const amount = byId('amount');
const split = byId('split');
const notice = byId('notice');
const label = byId('after');
let currentImage;

drawHills(byId('hills'));

function compare() {
  sheet.style.setProperty('--split', split.value + '%');
  split.setAttribute('aria-valuetext', '原屏 ' + split.value + '%，纸纹 ' + (100 - split.value) + '%');
}

function paint() {
  if (!currentImage) return;
  drawPaper(currentImage, tone.value, amount.valueAsNumber / 100);
  document.querySelector('output').value = amount.value + '%';
  label.textContent = paper.selectedOptions[0].text + ' · ' + tone.selectedOptions[0].text;
}

function pending(message) {
  currentImage = null;
  layer.hidden = true;
  split.parentElement.hidden = true;
  split.disabled = tone.disabled = amount.disabled = true;
  label.textContent = message;
}

function unavailable(message) {
  pending('');
  const retry = document.createElement('button');
  retry.textContent = '重新加载';
  retry.onclick = () => location.reload();
  notice.replaceChildren(message + ' ', retry);
  notice.hidden = false;
  document.querySelector('.controls').hidden = paper.disabled;
}

async function loadPaper(item) {
  pending('正在加载纸纹…');
  notice.hidden = true;
  const image = new Image();
  image.src = 'data:image/png;base64,' + item.png;
  try {
    await image.decode();
    if (paper.value !== item.id) return;
    currentImage = image;
    paint();
    layer.hidden = false;
    split.parentElement.hidden = false;
    split.disabled = tone.disabled = amount.disabled = false;
  } catch {
    if (paper.value === item.id) unavailable('这款纸纹加载失败，请换一种或');
  }
}

async function start() {
  pending('正在加载纸纹…');
  document.querySelector('.controls').hidden = false;
  try {
    const { TEXTURES, TEXTURE_BY_ID } = await import('../extension/textures.js');
    if (!TEXTURES.length) {
      unavailable('暂时没有可用纸纹。');
      return;
    }
    for (const item of TEXTURES) paper.add(new Option(item.label, item.id));
    paper.disabled = false;
    paper.onchange = () => loadPaper(TEXTURE_BY_ID.get(paper.value));
    await loadPaper(TEXTURE_BY_ID.get(paper.value));
  } catch {
    unavailable('纸纹目录加载失败。');
  }
}

tone.onchange = amount.oninput = paint;
split.oninput = compare;
compare();
new ResizeObserver(paint).observe(sheet);
start();
