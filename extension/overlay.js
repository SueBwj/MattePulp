export function prepareOverlay(token) {
  const key = '__mattepulp_overlay_controller__';
  if (globalThis[key]) {
    const visible = !globalThis[key].layer || globalThis[key].layer.isConnected;
    globalThis[key]();
    if (visible) return 'closed';
  }
  const changed = event => { if (event.navigationType !== null) remove(); };
  const remove = () => {
    if (window.navigation) window.navigation.removeEventListener('currententrychange', changed);
    else { window.removeEventListener('popstate', remove); window.removeEventListener('hashchange', remove); }
    window.removeEventListener('pagehide', remove);
    if (remove.layer) remove.layer.remove();
    if (globalThis[key] === remove) delete globalThis[key];
  };
  remove.token = token;
  globalThis[key] = remove;
  if (window.navigation) window.navigation.addEventListener('currententrychange', changed);
  else { window.addEventListener('popstate', remove); window.addEventListener('hashchange', remove); }
  window.addEventListener('pagehide', remove);
  return 'prepared';
}

export function showOverlay(token, allowed, textureData) {
  const remove = globalThis.__mattepulp_overlay_controller__;
  if (!remove || remove.token !== token) return false;
  if (!allowed) { remove(); return false; }
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {position: 'fixed', inset: '0', zIndex: '2147483647', pointerEvents: 'none', backgroundImage: `url("${textureData}")`, backgroundRepeat: 'repeat'});
  remove.layer = layer;
  document.documentElement.append(layer);
  return true;
}

export function discardOverlay(token) {
  const remove = globalThis.__mattepulp_overlay_controller__;
  if (remove && remove.token === token) remove();
}
