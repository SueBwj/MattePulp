export function inspectOverlay() {
  const controller = globalThis.__mattepulp_overlay_controller__;
  if (!controller?.layer?.isConnected) return {active: false};
  return {
    active: true,
    tone: controller.tone,
    ...(controller.finish && {finish:controller.finish}),
    textureId: controller.textureId,
    intensity: controller.intensity,
  };
}

// Chrome serializes each injected function separately. Keep the last order
// outside the controller so closing a layer also fences delayed injections.
export function setOverlayIntensity(expectedTextureId, intensity, tone = 'Original', order, finish) {
  if (order !== undefined) {
    if (order < globalThis.__mattepulp_order__) return {status: 'cancelled'};
    globalThis.__mattepulp_order__ = order;
  }
  if (typeof intensity !== 'number' || !Number.isInteger(intensity * 10) || intensity < 0 || intensity > 30) {
    throw new RangeError('Invalid paper intensity');
  }
  const controller = globalThis.__mattepulp_overlay_controller__;
  if (!controller?.layer?.isConnected || !controller.context || !controller.pattern) {
    return {status: 'missing'};
  }
  if (controller.tone !== tone || (expectedTextureId && controller.textureId !== expectedTextureId)) {
    return {status: 'missing'};
  }
  if (JSON.stringify(finish) !== JSON.stringify(controller.finish)) {
    if (!controller.changeFinish) return {status: 'missing'};
    controller.changeFinish(finish);
  }
  controller.seq += 1;
  controller.intensity = intensity;
  controller.redraw();
  return {status: 'shown', textureId: controller.textureId, intensity: controller.intensity};
}

export async function applyOverlay(textureId, texturePng, intensity, tone = 'Original', order, finish) {
  if (order !== undefined) {
    if (order < globalThis.__mattepulp_order__) return {status: 'cancelled'};
    globalThis.__mattepulp_order__ = order;
  }
  if (typeof textureId !== 'string' || !textureId) {
    throw new TypeError('Invalid paper texture');
  }
  if (typeof intensity !== 'number' || !Number.isInteger(intensity * 10) || intensity < 0 || intensity > 30) {
    throw new RangeError('Invalid paper intensity');
  }
  const key = '__mattepulp_overlay_controller__';
  let controller = globalThis[key];
  if (controller?.layer && !controller.layer.isConnected) {
    controller.remove();
    controller = undefined;
  }
  if (!controller) {
    controller = {
      seq: 0,
      layer: null,
      resize: null,
      context: null,
      pattern: null,
      textureId: null,
      intensity: null,
      redraw: null,
      updatePosition() {
        if (!controller.layer) return;
        if (!controller.layer.isConnected) { controller.remove(); return; }
        controller.redraw(false);
      },
      remove() {
        controller.seq += 1;
        window.removeEventListener('pagehide', controller.remove);
        window.removeEventListener('scroll', controller.updatePosition);
        window.removeEventListener('resize', controller.updatePosition);
        controller.stopAppearance?.();
        controller.resize?.disconnect();
        controller.layer?.remove();
        controller.layer = null;
        controller.resize = null;
        controller.context = null;
        controller.pattern = null;
        controller.redraw = null;
        if (globalThis[key] === controller) delete globalThis[key];
      },
    };
    globalThis[key] = controller;
    window.addEventListener('pagehide', controller.remove);
    window.addEventListener('scroll', controller.updatePosition, {passive: true});
    window.addEventListener('resize', controller.updatePosition);
  }
  const token = ++controller.seq;
  if (controller.layer?.isConnected && controller.context && controller.pattern && controller.textureId === textureId &&
      controller.tone === tone && JSON.stringify(controller.finish) === JSON.stringify(finish)) {
    controller.intensity = intensity;
    controller.redraw();
    return {status: 'shown', textureId, intensity};
  }
  let tile, layer, resize, stopAppearance;
  try {
    if (typeof texturePng !== 'string' || !texturePng) {
      throw new TypeError('Missing paper texture data');
    }
    const bytes = Uint8Array.from(atob(texturePng), byte => byte.charCodeAt(0));
    tile = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
    if (globalThis[key] !== controller || controller.seq !== token) return {status: 'cancelled'};
    layer = document.createElement('canvas');
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, {
      all: 'initial',
      display: 'block',
      position: 'fixed',
      inset: '0',
      width: '100%',
      height: '100%',
      zIndex: '2147483647',
      pointerEvents: 'none',
    });
    const context = layer.getContext('2d');
    // Match the studio's RGB shifts on the unpremultiplied tile before scaling alpha.
    let source = tile;
    if (tone !== 'Original') {
      const shift = tone === 'LightWarm' ? [14, 3, -18] : [30, 6, -38];
      source = document.createElement('canvas');
      source.width = tile.width;
      source.height = tile.height;
      const brush = source.getContext('2d');
      brush.drawImage(tile, 0, 0);
      const pixels = brush.getImageData(0, 0, tile.width, tile.height);
      for (let i = 0; i < pixels.data.length; i += 4) {
        for (let c = 0; c < 3; c++) pixels.data[i + c] += shift[c];
      }
      brush.putImageData(pixels, 0, 0);
    }
    const original = context.createPattern(source, 'repeat');
    let pattern = original, period = 1, changeFinish;
    if (finish) {
      const engine = globalThis.__mattepulp_finish__;
      const render = engine.createFinishRenderer();
      const media = matchMedia('(prefers-color-scheme: dark)');
      const neutral = document.createElement('canvas');
      neutral.width = neutral.height = 512;
      const brush = neutral.getContext('2d');
      brush.drawImage(tile, 0, 0);
      const load = () => brush.getImageData(0, 0, 512, 512).data;
      let rendered;
      const update = entry => {
        const pixels = render(textureId, load, tone, entry, media.matches);
        if (pixels !== rendered) {
          if (pixels) {
            const sample = document.createElement('canvas');
            sample.width = sample.height = 512;
            sample.getContext('2d').putImageData(new ImageData(pixels, 512), 0, 0);
            pattern = context.createPattern(sample, 'repeat');
          } else {
            pattern = original;
          }
          rendered = pixels;
        }
        period = engine.finishControls(entry)[0] / 100;
      };
      update(finish);
      changeFinish = entry => {
        update(entry);
        controller.pattern = pattern;
        controller.finish = entry;
      };
      const onAppearance = () => {
        const entry = controller.finish;
        if (entry?.appearance === 'auto' && engine.finishControls(entry)[4]) {
          changeFinish(entry);
          controller.redraw();
        }
      };
      media.addEventListener('change', onAppearance);
      stopAppearance = () => media.removeEventListener('change', onAppearance);
    }
    if (!pattern) throw new Error('Cannot create paper pattern');
    const tileWidth = tile.width, tileHeight = tile.height;
    let lastX, lastY;
    const draw = (alphaIntensity, force = true) => {
      // Match physical pixels under zoom, with a 16 MP ceiling per tab.
      const w = layer.clientWidth, h = layer.clientHeight;
      if (!w || !h) return;
      const scale = Math.min(globalThis.devicePixelRatio || 1, Math.sqrt(16777216 / (w*h)), 16384 / Math.max(w,h));
      const width = Math.max(1, Math.round(w*scale)), height = Math.max(1, Math.round(h*scale));
      // Anchor the repeating grain to document pixels, even on very long pages.
      const x = Math.round(window.scrollX * scale) % (tileWidth * period);
      const y = Math.round(window.scrollY * scale) % (tileHeight * period);
      if (layer.width !== width || layer.height !== height) {
        layer.width = width;
        layer.height = height;
      } else {
        if (!force && x === lastX && y === lastY) return;
        context.clearRect(0, 0, width, height);
      }
      pattern.setTransform(period === 1 ? {e: -x, f: -y} : {a: period, d: period, e: -x, f: -y});
      context.globalAlpha = alphaIntensity / 30;
      context.fillStyle = pattern;
      context.fillRect(0, 0, width, height);
      lastX = x;
      lastY = y;
    };
    document.documentElement.append(layer);
    draw(intensity);
    resize = new ResizeObserver(() => {
      if (controller.layer === layer) controller.updatePosition();
    });
    resize.observe(layer, {box: 'device-pixel-content-box'});
    controller.resize?.disconnect();
    controller.layer?.remove();
    controller.stopAppearance?.();
    controller.stopAppearance = stopAppearance;
    controller.finish = finish;
    controller.changeFinish = changeFinish;
    controller.layer = layer;
    controller.resize = resize;
    controller.context = context;
    controller.pattern = pattern;
    controller.tone = tone;
    controller.textureId = textureId;
    controller.intensity = intensity;
    controller.redraw = force => draw(controller.intensity, force);
    return {status: 'shown', textureId, intensity};
  } catch (error) {
    stopAppearance?.();
    resize?.disconnect();
    layer?.remove();
    if (globalThis[key] !== controller || controller.seq !== token) return {status: 'cancelled'};
    if (!controller.layer?.isConnected) controller.remove();
    throw error;
  } finally {
    tile?.close();
  }
}

export function closeOverlay(order) {
  if (order !== undefined) {
    if (order < globalThis.__mattepulp_order__) return {status: 'cancelled'};
    globalThis.__mattepulp_order__ = order;
  }
  const controller = globalThis.__mattepulp_overlay_controller__;
  controller?.remove();
  return {status: 'closed'};
}
