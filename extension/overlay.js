export async function toggleOverlay(textureData) {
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
    if (remove.cancel) remove.cancel();
    if (remove.probe) remove.probe.remove();
    if (remove.layer) remove.layer.remove();
    if (globalThis[key] === remove) delete globalThis[key];
  };
  globalThis[key] = remove;
  if (window.navigation) window.navigation.addEventListener('currententrychange', changed);
  else { window.addEventListener('popstate', remove); window.addEventListener('hashchange', remove); }
  window.addEventListener('pagehide', remove);
  try {
    const host = document.createElement('div');
    Object.assign(host.style, {position:'fixed', visibility:'hidden', pointerEvents:'none'});
    const shadow = host.attachShadow({mode:'closed'});
    const image = document.createElement('span');
    Object.assign(image.style, {position:'absolute', display:'block', width:'max-content', height:'max-content', content:`url("${textureData}")`});
    shadow.append(image);
    remove.probe = host;
    document.documentElement.append(host);
    const allowed = await new Promise(resolve => {
      let frame;
      const finish = value => { clearTimeout(timer); cancelAnimationFrame(frame); remove.cancel = undefined; resolve(value); };
      const timer = setTimeout(() => finish(false), 5000);
      remove.cancel = () => finish(false);
      const check = () => {
        if (!host.isConnected) return finish(false);
        const width = image.offsetWidth, height = image.offsetHeight;
        if (width && height) return finish(width === 512 && height === 512);
        frame = requestAnimationFrame(check);
      };
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(check); });
    });
    host.remove();
    remove.probe = undefined;
    if (globalThis[key] !== remove) return 'cancelled';
    if (!allowed) { remove(); return 'failed'; }
    const layer = document.createElement('div');
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, {position:'fixed', inset:'0', zIndex:'2147483647', pointerEvents:'none', backgroundImage:`url("${textureData}")`, backgroundRepeat:'repeat'});
    remove.layer = layer;
    document.documentElement.append(layer);
    return 'shown';
  } catch (error) {
    remove();
    throw error;
  }
}
