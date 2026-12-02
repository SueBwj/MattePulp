const $ = id => document.getElementById(id);
const status = message => { $('status').textContent = message; };
let mode;
let busy = false;
let refreshNeeded = false;
let revision = 0;

async function request(type, data) {
  const response = await chrome.runtime.sendMessage({channel: 'rules', type, ...data});
  if (!response) throw new Error('无法访问本机规则。请重试。');
  if (response.error) throw new Error(response.error);
  return response.state;
}

function render(state) {
  const setup = state.mode === 'setup';
  const open = state.mode === 'open';
  const changed = mode !== state.mode;
  mode = state.mode;
  $('access').hidden = open;
  $('manage').hidden = !open;
  $('setup-hint').hidden = !setup;
  $('legacy-hint').hidden = !setup || !state.legacy;
  $('unlock-hint').hidden = setup;
  $('confirm-row').hidden = !setup;
  $('confirm').required = setup;
  $('access-title').textContent = setup ? '设置规则口令' : '解锁网址规则';
  $('access-submit').textContent = setup ? '加密并解锁' : '解锁';
  $('rules').replaceChildren();
  if (!open) {
    $('url').value = '';
    if (changed) $('passphrase').focus();
    return;
  }
  $('empty').hidden = state.rules.length > 0;
  state.rules.forEach(rule => {
    const item = document.createElement('li');
    const text = document.createElement('div');
    text.textContent = `${rule.origin}${rule.path} · ${rule.scope === 'page' ? '单页' : '目录'}${rule.enabled ? '' : ' · 已暂停'}`;
    const controls = document.createElement('div'); controls.className = 'controls';
    const pause = document.createElement('button'); pause.textContent = rule.enabled ? '暂停' : '启用';
    pause.addEventListener('click', () => perform('toggle', {rule}));
    const remove = document.createElement('button'); remove.textContent = '删除';
    remove.addEventListener('click', () => perform('remove', {rule}));
    controls.append(pause, remove); item.append(text, controls); $('rules').append(item);
  });
  if (changed) $('url').focus();
}

async function refresh() {
  const current = ++revision;
  try {
    const state = await request('state');
    if (current === revision) render(state);
  } catch (error) {
    if (current === revision) status(error.message);
  }
}

async function perform(type, data, message = '') {
  if (busy) return;
  busy = true;
  ++revision;
  $('access-submit').disabled = true;
  try {
    render(await request(type, data));
    status(message);
    if (type === 'add') $('url').value = '';
  } catch (error) {
    status(error.message);
    if (type === 'setup' || type === 'unlock') $('passphrase').focus();
  } finally {
    $('access-submit').disabled = false;
    busy = false;
    if (refreshNeeded) {
      refreshNeeded = false;
      void refresh();
    }
  }
}

$('access').addEventListener('submit', event => {
  event.preventDefault();
  if (busy) return;
  const passphrase = $('passphrase').value;
  const confirm = $('confirm').value;
  $('passphrase').value = $('confirm').value = '';
  if (mode === 'setup' && passphrase !== confirm) {
    status('两次输入的口令不同。请重新输入。');
    $('passphrase').focus();
    return;
  }
  void perform(mode === 'setup' ? 'setup' : 'unlock', {passphrase}, '现在可以添加或使用已选网页。');
});
$('lock').addEventListener('click', () => perform('lock', undefined, '网址规则已锁定。'));
$('add').addEventListener('submit', event => {
  event.preventDefault();
  void perform('add', {url: $('url').value, scope: $('scope').value}, '已保存。保存规则不会授予持续站点访问权。');
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (!(area === 'local' && changes.ruleVault) && !(area === 'session' && changes.ruleKey)) return;
  if (busy) refreshNeeded = true;
  else void refresh();
});
void refresh();
