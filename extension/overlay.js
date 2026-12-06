export async function toggleOverlay(textures) {
  const key = '__mattepulp_overlay_controller__';
  let remove = globalThis[key];
  if (remove?.layer && !remove.layer.isConnected) {
    remove();
    remove = undefined;
  }
  if (!remove) {
    const changed = event => { if (event.navigationType !== null) remove(); };
    remove = () => {
      if (window.navigation) window.navigation.removeEventListener('currententrychange', changed);
      else { window.removeEventListener('popstate', remove); window.removeEventListener('hashchange', remove); }
      window.removeEventListener('pagehide', remove);
      remove.resize?.disconnect();
      remove.layer?.remove();
      if (globalThis[key] === remove) delete globalThis[key];
    };
    remove.index = -1;
    globalThis[key] = remove;
    if (window.navigation) window.navigation.addEventListener('currententrychange', changed);
    else { window.addEventListener('popstate', remove); window.addEventListener('hashchange', remove); }
    window.addEventListener('pagehide', remove);
  }
  const index = ++remove.index;
  if (index === textures.length) {
    remove();
    return 'closed';
  }
  let tile, layer, resize;
  try {
    const bytes = Uint8Array.from(atob(textures[index]), byte => byte.charCodeAt(0));
    tile = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
    if (globalThis[key] !== remove || remove.index !== index) return 'cancelled';
    layer = document.createElement('canvas');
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
    document.documentElement.append(layer);
    draw(layer.clientWidth, layer.clientHeight);
    resize = new ResizeObserver(() => {
      if (remove.layer !== layer) return;
      if (!layer.isConnected) { remove(); return; }
      const {clientWidth, clientHeight} = layer;
      if (layer.width !== clientWidth || layer.height !== clientHeight) draw(clientWidth, clientHeight);
    });
    resize.observe(layer);
    remove.resize?.disconnect();
    remove.layer?.remove();
    remove.layer = layer;
    remove.resize = resize;
    remove.shownIndex = index;
    return 'shown';
  } catch (error) {
    resize?.disconnect();
    layer?.remove();
    if (globalThis[key] !== remove || remove.index !== index) return 'cancelled';
    if (remove.layer) remove.index = remove.shownIndex;
    else remove();
    throw error;
  } finally {
    tile?.close();
  }
}
