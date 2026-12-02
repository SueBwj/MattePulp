export function toggleOverlay(expectedUrl, textureData, originalRules) {
  if (location.href !== expectedUrl) return '页面已变化，请重新点击。';
  const key = '__mattepulp_overlay_controller__';
  if (globalThis[key]) { globalThis[key](); return '已关闭当前页纸层。'; }
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {position: 'fixed', inset: '0', zIndex: '2147483647', pointerEvents: 'none', backgroundImage: `url("${textureData}")`, backgroundRepeat: 'repeat'});
  document.documentElement.append(layer);
  const initial = location.href;
  let timer;
  let port;
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    clearInterval(timer); window.removeEventListener('popstate', remove); window.removeEventListener('hashchange', remove);
    if (window.navigation) window.navigation.removeEventListener('navigate', remove);
    layer.remove(); delete globalThis[key]; if (port) port.disconnect();
  };
  globalThis[key] = remove;
  const connect = () => {
    try {
      port = chrome.runtime.connect({name: 'paper'});
      port.onMessage.addListener(remove);
      // MV3 workers may stop while a page remains open; reconnect and recheck rules.
      port.onDisconnect.addListener(() => { if (!removed) connect(); });
      port.postMessage(originalRules);
    } catch { remove(); }
  };
  window.addEventListener('popstate', remove); window.addEventListener('hashchange', remove);
  if (window.navigation) window.navigation.addEventListener('navigate', remove);
  timer = setInterval(() => { if (location.href !== initial || !layer.isConnected) remove(); }, 250);
  connect();
  return '已显示当前页纸层。刷新或离开页面后需重新点击。';
}
