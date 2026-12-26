import {DEFAULT_TEXTURE, TEXTURE_CATALOG} from './catalog.js';
import {texturePng as ClassicMatte} from './texture.js';
import {texturePng as WhisperWeave} from './texture-WhisperWeave.js';
import {texturePng as Parchment} from './texture-Parchment.js';
import {texturePng as VellumMist} from './texture-VellumMist.js';

import {texturePng as RicePaper} from './texture-RicePaper.js';
import {texturePng as CottonRag} from './texture-CottonRag.js';
import {texturePng as BambooLaid} from './texture-BambooLaid.js';
import {texturePng as Mulberry} from './texture-Mulberry.js';

export const BASE_INTENSITY = 30;
export const MIN_INTENSITY = 0;
export const MAX_INTENSITY = BASE_INTENSITY;
export {DEFAULT_TEXTURE};
export const DEFAULT_INTENSITY = 15;

const images = {ClassicMatte, WhisperWeave, Parchment, VellumMist, RicePaper, CottonRag, BambooLaid, Mulberry};
export const TEXTURES = Object.freeze(TEXTURE_CATALOG.map(({id, label}) =>
  Object.freeze({id, label, png: images[id]})));

export const TEXTURE_BY_ID = new Map(TEXTURES.map(item => [item.id, item]));

export function isValidTextureId(value) {
  return typeof value === 'string' && TEXTURE_BY_ID.has(value);
}

export function isValidIntensity(value) {
  return typeof value === 'number' && Number.isInteger(value * 10)
    && value >= MIN_INTENSITY && value <= MAX_INTENSITY;
}

export function normalizeTextureId(value) {
  return isValidTextureId(value) ? value : DEFAULT_TEXTURE;
}

export function normalizeIntensity(value) {
  return isValidIntensity(value) ? value : DEFAULT_INTENSITY;
}

export function isValidTone(value) {
  return value === 'Original' || value === 'LightWarm' || value === 'WarmPaper';
}

export function normalizePreferences(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    tone: isValidTone(source.tone) ? source.tone : 'Original',
    texture: normalizeTextureId(source.texture),
    intensity: normalizeIntensity(source.intensity),
  };
}
