import {finishEngine} from '../extension/finish.js';
import {finishEditor} from '../extension/finish-editor.js';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {BASE_INTENSITY, TEXTURES} from '../extension/textures.js';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const finishes = `
const {FINISH_PRESETS, finishControls, readFinish, withFinish, createFinishRenderer} = (${finishEngine})();
${finishEditor}
const messages = ${read('../extension/_locales/zh_CN/messages.json')};
`;
const page = read('index.html')
  .replace('/* styles */', () => read('base.css') + read('../extension/finish-editor.css') + read('style.css'))
  .replace('/* catalog */', () => JSON.stringify(TEXTURES))
  .replace('/* controls */', () => finishes + read('preview.js') + `const baseIntensity = ${BASE_INTENSITY};\n` + read('controls.js'));
mkdirSync(new URL('../target/', import.meta.url), {recursive: true});
writeFileSync(new URL('../target/MattePulp.html', import.meta.url), page);
