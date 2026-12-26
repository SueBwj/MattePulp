import {readFileSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {TEXTURES} from '../../extension/textures.js';

export function buildPage(template) {
  const marker = '__PLATES__';
  if (!template.includes(marker) || template.indexOf(marker) !== template.lastIndexOf(marker)) {
    throw new Error('Expected exactly one __PLATES__ in index.html');
  }
  const plates = TEXTURES.map(({id, label, png}) => ({id, label, png}));
  const json = JSON.stringify(plates).replaceAll('<', '\\u003c');
  return template.replace(marker, () => json);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const template = readFileSync(new URL('index.html', import.meta.url), 'utf8');
  writeFileSync(new URL('paper-lab.html', import.meta.url), buildPage(template));
}
