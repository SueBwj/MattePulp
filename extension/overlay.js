export async function toggleOverlay(texturePng) {
  const key = '__mattepulp_overlay_controller__';
  if (globalThis[key]) {
    const active = !globalThis[key].layer || globalThis[key].layer.isConnected;
    globalThis[key]();
    if (active) return 'closed';
  }
  const changed = event => { if (event.navigationType !== null) remove(); };
  const remove = () => {
    if (window.navigation) window.navigation.removeEventListener('currententrychange', changed);
    else { window.removeEventListener('popstate', remove); window.removeEventListener('hashchange', remove); }
    window.removeEventListener('pagehide', remove);
    remove.resize?.disconnect();
    remove.layer?.remove();
    if (globalThis[key] === remove) delete globalThis[key];
  };
  globalThis[key] = remove;
  if (window.navigation) window.navigation.addEventListener('currententrychange', changed);
  else { window.addEventListener('popstate', remove); window.addEventListener('hashchange', remove); }
  window.addEventListener('pagehide', remove);
  let tile;
  try {
    // Decode the bundled bytes without loading an image URL under the document's policy.
    const bytes = Uint8Array.from(atob(texturePng), byte => byte.charCodeAt(0));
    tile = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
    if (globalThis[key] !== remove) return 'cancelled';
    const layer = document.createElement('canvas');
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, {all:'initial', display:'block', position:'fixed', inset:'0', width:'100%', height:'100%', zIndex:'2147483647', pointerEvents:'none'});
    const context = layer.getContext('2d');
    const pattern = context.createPattern(tile, 'repeat');
    const draw = (width, height) => {
      // One backing pixel per CSS pixel preserves the tile size and bounds high-DPI allocation.
      layer.width = width;
      layer.height = height;
      context.fillStyle = pattern;
      context.fillRect(0, 0, width, height);
    };
    remove.layer = layer;
    document.documentElement.append(layer);
    draw(layer.clientWidth, layer.clientHeight);
    remove.resize = new ResizeObserver(() => {
      if (!layer.isConnected) { remove(); return; }
      const {clientWidth, clientHeight} = layer;
      if (layer.width !== clientWidth || layer.height !== clientHeight) draw(clientWidth, clientHeight);
    });
    remove.resize.observe(layer);
    return 'shown';
  } catch (error) {
    if (globalThis[key] !== remove) return 'cancelled';
    remove();
    throw error;
  } finally {
    tile?.close();
  }
}
