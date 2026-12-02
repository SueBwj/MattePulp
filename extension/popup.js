import {parseRule} from './rules.js';
const $ = id => document.getElementById(id);
const status = message => { $('status').textContent = message; };
async function readRules() { return (await chrome.storage.local.get('rules')).rules || []; }
async function writeRules(rules) { await chrome.storage.local.set({rules}); await render(); }
async function render() {
  const rules = await readRules();
  $('rules').replaceChildren(); $('empty').hidden = rules.length > 0;
  rules.forEach(rule => {
    const item = document.createElement('li');
    const text = document.createElement('div');
    text.textContent = `${rule.origin}${rule.path} · ${rule.scope === 'page' ? '单页' : '目录'}${rule.enabled ? '' : ' · 已暂停'}`;
    const controls = document.createElement('div'); controls.className = 'controls';
    const pause = document.createElement('button'); pause.textContent = rule.enabled ? '暂停' : '启用';
    pause.addEventListener('click', async () => { const current = await readRules(); const item = current.find(r => r.origin === rule.origin && r.path === rule.path && r.scope === rule.scope); if (!item) return; item.enabled = !item.enabled; await writeRules(current); });
    const remove = document.createElement('button'); remove.textContent = '删除';
    remove.addEventListener('click', async () => { const current = await readRules(); await writeRules(current.filter(r => !(r.origin === rule.origin && r.path === rule.path && r.scope === rule.scope))); });
    controls.append(pause, remove); item.append(text, controls); $('rules').append(item);
  });
}
$('add').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const rule = parseRule($('url').value, $('scope').value);
    const rules = await readRules();
    if (rules.some(r => r.origin === rule.origin && r.path === rule.path && r.scope === rule.scope)) throw new Error('此规则已经存在。');
    rules.push(rule); await writeRules(rules); $('url').value = ''; status('已保存。保存规则不会授予持续站点访问权。');
  } catch (error) { status(error.message); }
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.rules) render().catch(() => status('无法读取本地规则。')); });
render().catch(() => status('无法读取本地规则。'));
