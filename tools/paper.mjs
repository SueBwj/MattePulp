// Deterministic, periodic luminance maps. No Canvas or native random source.
import {writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const size = 512;
export const papers = ['RicePaper', 'CottonRag', 'BambooLaid', 'Mulberry'];

function randomStream(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function field(random, columns, rows = columns) {
  const grid = Float64Array.from({length: columns * rows}, () => 2 * random() - 1);
  const smooth = t => t * t * (3 - 2 * t);
  const mix = (a, b, t) => a + (b - a) * t;
  return (x, y) => {
    const u = x * columns / size, v = y * rows / size;
    const i = Math.floor(u), j = Math.floor(v);
    const a = i % columns, b = (i + 1) % columns;
    const c = (j % rows) * columns, d = ((j + 1) % rows) * columns;
    const f = smooth(u - i);
    return mix(mix(grid[c+a], grid[c+b], f), mix(grid[d+a], grid[d+b], f), smooth(v - j));
  };
}

// Tapered, gently curved fibers. Splat into four neighbors across both tile edges.
function fibers(random, count, length, strength) {
  const layer = new Float64Array(size * size);
  const add = (x, y, amount) => { layer[(y & 511) * size + (x & 511)] += amount; };
  for (let i = 0; i < count; i++) {
    const x0 = random() * size, y0 = random() * size;
    const angle = random() * Math.PI, dx = Math.cos(angle), dy = Math.sin(angle);
    const bend = (random() - 0.5) * length * 0.18;
    const n = Math.ceil(length * (0.3 + random()));
    const ink = (random() - 0.54) * strength;
    for (let j = 0; j < n; j++) {
      const t = j / n, weight = 4 * t * (1 - t);
      const x = x0 + dx*j - dy*bend*weight, y = y0 + dy*j + dx*bend*weight;
      const ix = Math.floor(x), iy = Math.floor(y);
      const u = x - ix, v = y - iy, p = ink * weight;
      add(ix, iy, p*(1-u)*(1-v));
      add(ix+1, iy, p*u*(1-v));
      add(ix, iy+1, p*(1-u)*v);
      add(ix+1, iy+1, p*u*v);
    }
  }
  return layer;
}

export function generate(id) {
  const random = randomStream({RicePaper: 71, CottonRag: 83, BambooLaid: 97, Mulberry: 113}[id]);
  const cloud = field(random, 9), pulp = field(random, 60), grain = field(random, 232);
  let surface;
  switch (id) {
    case 'RicePaper': {
      const silk = fibers(random, 12600, 12, 115);
      surface = (x,y,i) => 15*cloud(x,y) + 13*pulp(x,y) + 19*grain(x,y) + silk[i];
      break;
    }
    case 'CottonRag': {
      // Directional relief from a pebbled, cold-pressed surface.
      const relief = field(random, 124);
      surface = (x,y) => 10*cloud(x,y) + 21*pulp(x,y) + 22*grain(x,y)
        + 47*(relief(x,y) - relief(x+1,y+2));
      break;
    }
    case 'BambooLaid': {
      const strands = field(random, 16, 256);
      surface = (x,y) => 18*grain(x,y) + 23*strands(x,y) + 14*pulp(x,y)
        + (19 + 6*cloud(x,y))*Math.cos(2*Math.PI*(y + 0.65*cloud(x,y))/8)
        - 13*Math.pow(Math.cos(Math.PI*x/64), 120);
      break;
    }
    case 'Mulberry': {
      const bark = fibers(random, 3600, 31, 208);
      const tufts = field(random, 26, 45);
      surface = (x,y,i) => 21*cloud(x,y) + 22*tufts(x,y) + 26*grain(x,y) + bark[i];
      break;
    }
    default: throw new RangeError('Unknown paper');
  }
  return Uint8ClampedArray.from({length: size*size}, (_, i) =>
    128 + surface(i % size, Math.floor(i / size), i) + 14*(random() - 0.5));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const id of papers) writeFileSync(new URL('../assets/grain/' + id + '.gray', import.meta.url), generate(id));
}
