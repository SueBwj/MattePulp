chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message !== 'shortcut-ready') return false;
  chrome.commands.getAll().then((commands) => {
    reply(commands.some(({ name, shortcut }) => name === '_execute_action' && Boolean(shortcut)));
  });
  return true;
});

chrome.action.onClicked.addListener(({ id }) => {
  chrome.scripting.executeScript({
    target: { tabId: id },
    func: () => {
      const state = document.querySelector('#probe-state');
      if (state) state.dataset.active = String(state.dataset.active !== 'true');
    },
  });
});
