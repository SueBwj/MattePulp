// Shared metadata. The homepage loads the selected module, while the extension
// service worker needs static imports for its bundled textures.
export const DEFAULT_TEXTURE = 'ClassicMatte';
export const TEXTURE_CATALOG = Object.freeze([
  ['ClassicMatte', '经典哑光'],
  ['WhisperWeave', '织物纹理'],
  ['Parchment', '羊皮纸'],
  ['VellumMist', '薄纱雾面'],
  ['RicePaper', '云纤宣纸'],
  ['CottonRag', '冷压棉纸'],
  ['BambooLaid', '竹帘纹纸'],
  ['Mulberry', '桑皮纸'],
].map(([id, label]) => Object.freeze({
  id, label, file: id === 'ClassicMatte' ? 'texture.js' : `texture-${id}.js`,
})));
