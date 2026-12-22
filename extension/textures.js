import {texturePng as classic} from './texture.js';
import {texturePng as weave} from './texture-WhisperWeave.js';
import {texturePng as parchment} from './texture-Parchment.js';
import {texturePng as vellum} from './texture-VellumMist.js';

import {texturePng as RicePaper} from './texture-RicePaper.js';
import {texturePng as CottonRag} from './texture-CottonRag.js';
import {texturePng as BambooLaid} from './texture-BambooLaid.js';
import {texturePng as Mulberry} from './texture-Mulberry.js';

export const BASE_INTENSITY = 30;
export const MIN_INTENSITY = 0;
export const MAX_INTENSITY = BASE_INTENSITY;
export const DEFAULT_TEXTURE = 'ClassicMatte';
export const DEFAULT_INTENSITY = 15;

export const TEXTURES = Object.freeze([
  Object.freeze({id: 'ClassicMatte', label: '经典哑光', png: classic}),
  Object.freeze({id: 'WhisperWeave', label: '织物纹理', png: weave}),
  Object.freeze({id: 'Parchment', label: '羊皮纸', png: parchment}),
  Object.freeze({id: 'VellumMist', label: '薄纱雾面', png: vellum}),
  Object.freeze({id: 'RicePaper', label: '云纤宣纸', png: RicePaper}),
  Object.freeze({id: 'CottonRag', label: '冷压棉纸', png: CottonRag}),
  Object.freeze({id: 'BambooLaid', label: '竹帘纹纸', png: BambooLaid}),
  Object.freeze({id: 'Mulberry', label: '桑皮纸', png: Mulberry}),
]);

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

export function normalizePreferences(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    texture: normalizeTextureId(source.texture),
    intensity: normalizeIntensity(source.intensity),
  };
}
