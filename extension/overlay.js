export function inspectOverlay() {
  const controller = globalThis.__mattepulp_overlay_controller__;
  if (!controller?.layer?.isConnected) return {active: false};
  return {
    active: true,
    textureId: controller.textureId,
    intensity: controller.intensity,
  };
}

export function setOverlayIntensity(expectedTextureId, intensity) {
  if (typeof intensity !== 'number' || !Number.isInteger(intensity) || intensity < 15 || intensity > 30) {
    throw new RangeError('Invalid paper intensity');
  }
  const controller = globalThis.__mattepulp_overlay_controller__;
  if (!controller?.layer?.isConnected || !controller.context || !controller.pattern) {
    return {status: 'missing'};
  }
  if (expectedTextureId && controller.textureId !== expectedTextureId) {
    return {status: 'missing'};
  }
  controller.seq += 1;
  controller.intensity = intensity;
  controller.redraw();
  return {status: 'shown', textureId: controller.textureId, intensity: controller.intensity};
}

export async function applyOverlay(textureId, texturePng, intensity) {
  if (typeof textureId !== 'string' || !textureId) {
    throw new TypeError('Invalid paper texture');
  }
  if (typeof intensity !== 'number' || !Number.isInteger(intensity) || intensity < 15 || intensity > 30) {
    throw new RangeError('Invalid paper intensity');
  }
  const key = '__mattepulp_overlay_controller__';
  let controller = globalThis[key];
  if (controller?.layer && !controller.layer.isConnected) {
    controller.remove();
    controller = undefined;
  }
  if (!controller) {
    const changed = event => { if (event.navigationType !== null) controller.remove(); };
    controller = {
      seq: 0,
      layer: null,
      resize: null,
      context: null,
      pattern: null,
      textureId: null,
      intensity: null,
      redraw: null,
      remove() {
        controller.seq += 1;
        if (window.navigation) window.navigation.removeEventListener('currententrychange', changed);
        else {
          window.removeEventListener('popstate', controller.remove);
          window.removeEventListener('hashchange', controller.remove);
        }
        window.removeEventListener('pagehide', controller.remove);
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
    if (window.navigation) window.navigation.addEventListener('currententrychange', changed);
    else {
      window.addEventListener('popstate', controller.remove);
      window.addEventListener('hashchange', controller.remove);
    }
    window.addEventListener('pagehide', controller.remove);
  }
  const token = ++controller.seq;
  if (controller.layer?.isConnected && controller.context && controller.pattern && controller.textureId === textureId) {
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
    const pattern = context.createPattern(tile, 'repeat');
    const draw = (width, height, alphaIntensity) => {
      // One backing pixel per CSS pixel preserves the tile size and bounds high-DPI allocation.
      if (layer.width !== width || layer.height !== height) {
        layer.width = width;
        layer.height = height;
      } else {
        context.clearRect(0, 0, width, height);
      }
      if (width <= 0 || height <= 0) return;
      context.globalAlpha = alphaIntensity / 30;
      context.fillStyle = pattern;
      context.fillRect(0, 0, width, height);
    };
    document.documentElement.append(layer);
    draw(layer.clientWidth, layer.clientHeight, intensity);
    resize = new ResizeObserver(() => {
      if (controller.layer !== layer) return;
      if (!layer.isConnected) { controller.remove(); return; }
      const {clientWidth, clientHeight} = layer;
      if (layer.width !== clientWidth || layer.height !== clientHeight) {
        draw(clientWidth, clientHeight, controller.intensity);
      }
    });
    resize.observe(layer);
    controller.resize?.disconnect();
    controller.layer?.remove();
    controller.layer = layer;
    controller.resize = resize;
    controller.context = context;
    controller.pattern = pattern;
    controller.textureId = textureId;
    controller.intensity = intensity;
    controller.redraw = () => draw(layer.clientWidth, layer.clientHeight, controller.intensity);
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

export function closeOverlay() {
  const controller = globalThis.__mattepulp_overlay_controller__;
  controller?.remove();
  return {status: 'closed'};
}
