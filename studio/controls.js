const byId = id => document.getElementById(id);
const sheet = byId('sheet');
const canvas = byId('paper');
const slider = byId('intensity');
const tones = {Original: [0,0,0], LightWarm: [14,3,-18], WarmPaper: [30,6,-38]};
const descriptions = {
  ClassicMatte: '细密均匀的哑光颗粒，适合长篇阅读。',
  WhisperWeave: '交错的细纹，让平整的背景多一点织物感。',
  Parchment: '琥珀色底，明暗斑驳，像一本旧书的内页。',
  VellumMist: '细节藏在薄雾里，留白更柔和。',
  RicePaper: '轻薄的纸底，细短纤维随纸浆散开。',
  CottonRag: '冷白纸面带有细小凹凸，像冷压水彩纸。',
  BambooLaid: '细密的帘纹横贯纸面，间有疏朗的竖线。',
  Mulberry: '暖褐色纸底，长纤维自然弯曲、交叠。'
};
const defaults = {texture:'ClassicMatte', intensity:20, tone:'Original'};
const storageKey = 'MattePulp.paper';
let settings = {...defaults}, original = {}, mode = 'full';
let pattern, renderedKey;
const images = new Map();

function validate(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      !papers.some(item => item.id === data.texture) ||
      typeof data.intensity !== 'number' || !Number.isInteger(data.intensity * 10) ||
      data.intensity < 0 || data.intensity > baseIntensity ||
      (data.tone !== undefined && !Object.hasOwn(tones, data.tone))) {
    throw Error('无效的纸纹、强度或色调');
  }
  return {texture:data.texture, intensity:data.intensity, tone:data.tone ?? 'Original'};
}

try {
  const saved = localStorage.getItem(storageKey);
  if (saved) settings = validate(JSON.parse(saved));
} catch { /* Offline preview also works when browser storage is disabled. */ }

// Draw a contour illustration directly in the sample page.
for (let i = 0; i < 54; i++) {
  const path = document.createElementNS('http://www.w3.org/2000/svg','path');
  let d = '';
  for (let x = 0; x <= 600; x += 2) {
    const t = i/54;
    const y = 43 + 101*t + (1-t)*(24*Math.sin(x/61+3*t) + 11*Math.cos(x/24+t)
      + 22*Math.cos(x/140+5) + 1.3*Math.sin(x/4+i/9));
    d += (x ? 'L' : 'M') + x + ' ' + y.toFixed(1);
  }
  path.setAttribute('d', d);
  path.setAttribute('fill','none');
  path.setAttribute('stroke','currentColor');
  path.setAttribute('stroke-width',0.6 + i/70);
  path.setAttribute('opacity',0.42 + i/100);
  byId('hills').append(path);
}

function paint() {
  const image = images.get(settings.texture);
  if (!image?.naturalWidth || mode === 'none') return;
  const ctx = canvas.getContext('2d');
  const key = settings.texture + settings.tone;
  if (key !== renderedKey) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 512;
    const brush = tile.getContext('2d');
    brush.drawImage(image,0,0);
    if (settings.tone !== 'Original') {
      const pixels = brush.getImageData(0,0,512,512);
      const shifts = tones[settings.tone];
      for (let i = 0; i < pixels.data.length; i += 4) {
        for (let c = 0; c < 3; ++c) pixels.data[i+c] += shifts[c];
      }
      brush.putImageData(pixels,0,0);
    }
    pattern = ctx.createPattern(tile,'repeat');
    renderedKey = key;
  }
  const width = Math.round(sheet.clientWidth*devicePixelRatio);
  const height = Math.round(sheet.clientHeight*devicePixelRatio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.clearRect(0,0,width,height);
  ctx.fillStyle = pattern;
  ctx.globalAlpha = settings.intensity / baseIntensity;
  ctx.fillRect(0,0,width,height);
}

function showSplit() {
  const position = byId('split').value + '%';
  byId('divider').style.setProperty('--split', position);
  canvas.style.clipPath = mode === 'split' ? 'inset(0 0 0 ' + position + ')' : 'none';
}
function render() {
  for (const [id, value] of [['mode', mode], ['tone',settings.tone], ['cards',settings.texture]]) {
    for (const button of byId(id).children) button.setAttribute('aria-pressed',button.value === value);
  }
  const percent = Math.round(settings.intensity * 100 / baseIntensity);
  slider.value = percent;
  slider.setAttribute('aria-valuetext', percent + '%');
  byId('amount').textContent = percent + '%';
  byId('description').textContent = descriptions[settings.texture];
  byId('summary').textContent = mode === 'none' ? '未叠加纸纹' :
    papers.find(item => item.id === settings.texture).label + ' · ' + percent + '%';
  byId('hint').textContent = mode === 'split' ? '左侧原屏，拖动分界线对比' : '点击正文可替换样文';
  byId('divider').hidden = mode !== 'split';
  canvas.hidden = mode === 'none';
  showSplit();
  paint();
}
function change(values) {
  settings = {...settings, ...values};
  if (mode === 'none') mode = 'full';
  render();
  try { localStorage.setItem(storageKey, JSON.stringify(settings)); }
  catch { byId('note').textContent = '浏览器未保存偏好，仍可导出设置。'; }
}

for (const item of papers) {
  const button = document.createElement('button');
  button.value = item.id;
  const swatch = document.createElement('canvas');
  swatch.width = 64;
  swatch.height = 60;
  button.append(swatch, item.label);
  byId('cards').append(button);
  button.onclick = () => change({texture:item.id});
  const image = new Image();
  images.set(item.id,image);
  image.onload = () => {
    const ctx = swatch.getContext('2d');
    for (let n = 0; n < 2; ++n) ctx.drawImage(image,0,0);
    if (item.id === settings.texture) paint();
  };
  image.onerror = () => { button.disabled = true; byId('note').textContent = item.label + ' 加载失败'; };
  image.src = 'data:image/png;base64,' + item.png;
}
for (const button of byId('tone').children) button.onclick = () => change({tone:button.value});
for (const button of byId('mode').children) button.onclick = () => { mode = button.value; render(); };
slider.oninput = () => change({intensity:Number(slider.value) * baseIntensity / 100});
byId('split').oninput = showSplit;
byId('dark').onclick = event => event.currentTarget.setAttribute('aria-pressed',sheet.classList.toggle('dark'));
byId('reset').onclick = () => {
  mode = 'full';
  byId('split').value = 50;
  sheet.classList.remove('dark');
  byId('dark').setAttribute('aria-pressed','false');
  change(defaults);
};
byId('load').onclick = () => byId('file').click();
byId('file').onchange = async event => {
  const [file] = event.target.files;
  if (!file) return;
  try {
    if (file.size > 1024*1024) throw Error('oversize');
    const data = JSON.parse(await file.text());
    const values = validate(data);
    original = data;
    change(values);
    byId('note').textContent = '已载入设置。导出时只更新纸纹、色调和强度，其他字段保持原样。';
  } catch {
    byId('note').textContent = '导入失败，请检查文件格式和强度范围。当前设置未改变。';
  } finally { event.target.value = ''; }
};
byId('save').onclick = () => {
  const link = document.createElement('a');
  link.download = 'settings.json';
  link.href = URL.createObjectURL(new Blob([JSON.stringify({...original,...settings},null,2)], {type:'application/json'}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  byId('note').textContent = '退出桌面端，备份原设置后再放入下载的文件，重新启动即可应用。';
};
new ResizeObserver(paint).observe(sheet);
render();
