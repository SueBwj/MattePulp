export function inspectOverlay() {
  const controller = globalThis.__mattepulp_overlay_controller__;
  if (!controller?.layer?.isConnected) return {active: false};
  return {
    active: true,
    tone: controller.tone,
    textureId: controller.textureId,
    intensity: controller.intensity,
  };
}

// Chrome serializes each injected function separately. Keep the last order
// outside the controller so closing a layer also fences delayed injections.
export function setOverlayIntensity(expectedTextureId, intensity, tone = 'Original', order) {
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
  controller.seq += 1;
  controller.intensity = intensity;
  controller.redraw();
  return {status: 'shown', textureId: controller.textureId, intensity: controller.intensity};
}

export async function applyOverlay(textureId, texturePng, intensity, tone = 'Original', order) {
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
  if (controller.layer?.isConnected && controller.context && controller.pattern && controller.textureId === textureId && controller.tone === tone) {
    controller.intensity = intensity;
    controller.redraw();
    return {status: 'shown', textureId, intensity};
  }
  let tile, layer, resize;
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
    const pattern = context.createPattern(source, 'repeat');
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
      const x = Math.round(window.scrollX * scale) % tileWidth;
      const y = Math.round(window.scrollY * scale) % tileHeight;
      if (layer.width !== width || layer.height !== height) {
        layer.width = width;
        layer.height = height;
      } else {
        if (!force && x === lastX && y === lastY) return;
        context.clearRect(0, 0, width, height);
      }
      pattern.setTransform({e: -x, f: -y});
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
