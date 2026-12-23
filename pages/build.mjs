import assert from 'node:assert/strict';
import {copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
import {BASE_INTENSITY, MIN_INTENSITY, MAX_INTENSITY, TEXTURES, isValidIntensity} from '../extension/textures.js';

const source = file => new URL(file, import.meta.url);
const output = file => source(`../target/pages/MattePulp/${file}`);
const repo = 'SueBwj/MattePulp';
const names = {
  ClassicMatte: 'Classic Matte', WhisperWeave: 'Whisper Weave', Parchment: 'Sunbaked Parchment',
  VellumMist: 'Vellum Mist', RicePaper: 'Rice Paper', CottonRag: 'Cotton Rag',
  BambooLaid: 'Bamboo Laid', Mulberry: 'Mulberry',
};
const downloads = {
  windows: {tag: 'v0.1.0', file: 'matte-pulp-v0.1.0-windows-x64.zip', preview: false, match: /windows.*\.zip$/i},
  mac: {tag: 'v0.1.1-macos.1', file: 'matte-pulp-v0.1.1-macos.1-arm64.dmg', preview: true, match: /\.dmg$/i},
  chrome: {tag: 'chrome-extension-v0.1.5', file: 'matte-pulp-chrome-v0.1.5.zip', preview: true, match: /chrome.*\.zip$/i},
};

assert.deepEqual(TEXTURES.map(p => p.id), Object.keys(names));
// Keep the compatibility hints in preview.js aligned with the source controls.
assert.deepEqual([MIN_INTENSITY, MAX_INTENSITY, BASE_INTENSITY], [15, 30, 30]);
for (let tenths = 150; tenths <= 300; tenths++) {
  assert.equal(isValidIntensity(tenths / 10), tenths % 10 === 0);
}
let html = readFileSync(source('index.html'), 'utf8');
for (const [platform, {tag, file, match}] of Object.entries(downloads)) {
  const version = tag.replace(/^chrome-extension-/, '');
  assert.match(version, /^v\d+\.\d+\.\d+(-macos\.\d+)?$/);
  assert.match(file, match);
  const slot = `{{${platform}}}`;
  assert(html.includes(slot));
  html = html.replace(slot, `<a href="https://github.com/${repo}/releases/tag/${tag}">${version} · ${file.split('.').at(-1).toUpperCase()} ↗</a>`);
}
assert(!html.includes('{{'));

// Keep PR builds offline. On publication, stop rather than advertising a superseded download.
if (process.argv.includes('--verify-releases')) {
  const response = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`);
  assert(response.ok, `Cannot verify releases: ${response.status}`);
  const releases = (await response.json()).filter(r => !r.draft).sort((a, b) => b.published_at.localeCompare(a.published_at));
  for (const {tag, file, match, preview} of Object.values(downloads)) {
    const latest = releases.find(r => r.assets.some(asset => match.test(asset.name)));
    assert.equal(latest?.tag_name, tag, `Review ${tag} and its available settings before publishing`);
    assert.equal(latest.prerelease, preview);
    assert(latest.assets.some(asset => asset.name === file && asset.state === 'uploaded'), file);
  }
}

// export_texture.py emits one IDAT of unfiltered RGBA rows. Embed only a small
// crop for each button so the other full-size papers need no initial request.
function swatch(png) {
  assert.equal(png.toString('ascii', 37, 41), 'IDAT');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512]);
  const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  assert.equal(rows.length, 512 * 2049);
  const crop = Buffer.alloc(44 * 44 * 4);
  for (let y = 0; y < 44; y++) {
    const start = y * 2049;
    assert.equal(rows[start], 0);
    rows.copy(crop, y * 176, start + 1, start + 177);
  }
  return crop.toString('base64');
}

rmSync(output(''), {recursive: true, force: true});
mkdirSync(output(''), {recursive: true});
const choices = TEXTURES.map(({id, label, png}) => {
  const data = Buffer.from(png, 'base64');
  writeFileSync(output(`${id}.png`), data);
  return `<button value="${id}"><canvas aria-hidden="true" width="44" height="44" data-crop="${swatch(data)}"></canvas><span data-en="${names[id]}">${label}</span></button>`;
});
writeFileSync(output('index.html'), html.replace('<!-- papers -->', choices.join('\n')));
copyFileSync(source('../download/index.html'), output('download.html'));
copyFileSync(source('../extension/icon-128.png'), output('logo.png'));
for (const file of ['style.css', 'preview.js']) copyFileSync(source(file), output(file));
