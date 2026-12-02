chrome.runtime.sendMessage('shortcut-ready').then((registered) => {
  if (registered) document.querySelector('#probe-state').dataset.ready = 'true';
});
