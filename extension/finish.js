// executeScript serializes a function without its module scope. Install this same
// engine in the isolated top frame only for non-default finishes.
export function finishEngine(install = false) {
  if (install && globalThis.__mattepulp_finish__) return;
  // Input is a neutral 512px tile in straight RGBA. Scale and strength stay in the compositor.
  const FINISH_PRESETS = Object.freeze({
    original: Object.freeze([100, 100, 100, 0, 0, 0]),
    adaptive: Object.freeze([100, 110, 85, 0, 80, 0]),
    fine: Object.freeze([85, 80, 80, 0, 18, 78]),
    coarse: Object.freeze([175, 150, 100, 0, 0, 0]),
    fiber: Object.freeze([130, 125, 92, 65, 10, 0]),
  });

  const offsets = {Original: [0, 0, 0], LightWarm: [14, 3, -18], WarmPaper: [30, 6, -38]};
  const limits = [250, 200, 100, 100, 100, 100];

  function readFinish(entry) {
    const values = entry?.custom;
    const custom = Array.isArray(values) && values.length === 6 &&
      limits.every((max, i) => Number.isInteger(values[i]) &&
        values[i] >= (i ? 0 : 50) && values[i] <= max) ? values.slice() : undefined;
    const preset = typeof entry?.preset === 'string' && (Object.hasOwn(FINISH_PRESETS, entry.preset) ||
      (entry.preset === 'custom' && custom)) ? entry.preset : 'original';
    const appearance = ['light', 'dark'].includes(entry?.appearance) ? entry.appearance : 'auto';
    return custom ? {preset, appearance, custom} : {preset, appearance};
  }

  function finishControls(entry) {
    const {preset, custom} = readFinish(entry);
    return preset === 'custom' ? custom : FINISH_PRESETS[preset];
  }

  function threads(density) {
    const field = new Float32Array(512 * 512);
    let seed = 937;
    function random() {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    for (let j = 0; j < density * 35; j++) {
      const x = random() * 512, y = random() * 512, t = random() * Math.PI;
      const u = Math.cos(t), v = Math.sin(t), len = 12 + Math.floor(38 * random());
      const bend = 8 * random() - 4, ink = (random() - 0.53) * 280;
      for (let i = 0; i < len; i++) {
        const f = Math.sin(Math.PI * i / len);
        const px = x + i * u - v * bend * f, py = y + i * v + u * bend * f;
        const ox = Math.floor(px), oy = Math.floor(py), dx = px - ox, dy = py - oy;
        for (let a = 0; a < 2; a++) {
          for (let b = 0; b < 2; b++) {
            field[((oy + b) & 511) * 512 + ((ox + a) & 511)] +=
              ink * f * (a ? dx : 1 - dx) * (b ? dy : 1 - dy);
          }
        }
      }
    }
    return field;
  }

  function prepare(raw) {
    if (raw.length !== 512 * 512 * 4) throw new RangeError('Expected a 512x512 RGBA tile');
    const mean = [0, 0, 0], soft = new Uint8ClampedArray(raw.length);
    for (let i = 0; i < raw.length; i += 4) {
      const x = (i / 4) & 511;
      for (let k = i; k < i + 3; k++) {
        mean[k - i] += raw[k];
        soft[k] = (4 * raw[k] + raw[x ? k - 4 : k + 2044] + raw[x === 511 ? k - 2044 : k + 4] +
          raw[(k + 2048) % raw.length] + raw[(k + raw.length - 2048) % raw.length]) / 8;
      }
    }
    return {raw, soft, mean: mean.map(v => v / (512 * 512))};
  }

  // One cache per active renderer. A null result tells the caller to use its original
  // image and tone path without even decoding the PNG. Treat returned pixels as immutable.
  function createFinishRenderer() {
    let paper, source, density, field, key, output;
    return function render(id, loadNeutral, tone, entry, systemDark) {
      const {appearance, preset, custom} = readFinish(entry);
      const controls = preset === 'custom' ? custom : FINISH_PRESETS[preset];
      if (controls.every((v, i) => !i || v === FINISH_PRESETS.original[i])) return null;
      const [, grain, base, fiber, adapt, soften] = controls;
      const dark = adapt > 0 && (appearance === 'auto' ? !!systemDark : appearance === 'dark');
      const next = [id, tone, dark, grain, base, fiber, adapt, soften].join('/');
      if (key === next) return output;
      if (!source || paper !== id) {
        source = prepare(loadNeutral());
        paper = id;
      }
      if (fiber !== density) {
        field = fiber ? threads(fiber) : null;
        density = fiber;
      }
      const {raw, soft, mean} = source;
      const shift = Object.hasOwn(offsets, tone) ? offsets[tone] : offsets.Original;
      const floor = mean.map((m, c) => m + shift[c] + adapt / 100 * (dark ? 36 - m : (230 - m) * 0.55));
      output = new Uint8ClampedArray(raw.length);
      for (let i = 0; i < raw.length; i += 4) {
        output[i + 3] = raw[i + 3] * (base / 100);
        const ink = field ? field[i / 4] : 0;
        for (let c = 0; c < 3; c++) {
          const k = i + c;
          const v = raw[k] + (soften / 100) * (soft[k] - raw[k]);
          output[k] = floor[c] + (v - mean[c]) * (grain / 100) + ink;
        }
      }
      key = next;
      return output;
    };
  }

  // Return a new local map for a draft. Saving and rollback belong to the host.
  function withFinish(papers, id, draft) {
    const previous = papers?.[id];
    const next = {...previous, ...draft};
    if (draft.custom === undefined) next.custom = previous?.custom;
    const value = readFinish(next);
    if ((draft.custom !== undefined && !value.custom) || value.preset !== draft.preset) {
      throw new RangeError('Invalid paper finish');
    }
    return {...papers, [id]: {...previous, ...value}};
  }

  const engine = {FINISH_PRESETS, finishControls, readFinish, withFinish, createFinishRenderer};
  if (install) globalThis.__mattepulp_finish__ = engine;
  else return engine;
}

export const {FINISH_PRESETS, finishControls, readFinish, withFinish, createFinishRenderer} = finishEngine();
