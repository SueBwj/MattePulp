export function parseRule(input, scope) {
  let url;
  try { url = new URL(input.trim()); } catch { throw new Error('请输入完整的 HTTPS 网址。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || input.includes('?') || input.includes('#')) {
    throw new Error('仅支持不含账号、密码、查询参数或锚点的 HTTPS 网址。');
  }
  if (scope !== 'page' && scope !== 'directory') throw new Error('请选择网页或目录。');
  if (scope === 'directory' && !url.pathname.endsWith('/')) throw new Error('目录网址必须以 / 结尾。');
  return { origin: url.origin, path: url.pathname, scope, enabled: true };
}

export function matches(rule, address) {
  try {
    const url = new URL(address);
    if (url.protocol !== 'https:' || url.username || url.password || address.includes('?') || address.includes('#') || !rule.enabled || url.origin !== rule.origin) return false;
    return rule.scope === 'page' ? url.pathname === rule.path : rule.scope === 'directory' && url.pathname.startsWith(rule.path);
  } catch { return false; }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});
const context = encoder.encode('MattePulp rules v1');

const encode = bytes => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
const decode = text => Uint8Array.from(atob(text), character => character.charCodeAt(0));

export function newSalt() {
  return encode(crypto.getRandomValues(new Uint8Array(16)));
}

export async function deriveRuleKey(passphrase, salt) {
  const input = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt: decode(salt), iterations: 600_000}, input, 256);
  return encode(new Uint8Array(bits));
}

function importKey(key, usage) {
  return crypto.subtle.importKey('raw', decode(key), 'AES-GCM', false, [usage]);
}

export async function sealRules(rules, key, salt) {
  // Every write under the same key needs a distinct nonce, including pause and delete.
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: context}, await importKey(key, 'encrypt'), encoder.encode(JSON.stringify(rules)));
  return {version: 1, salt, iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext))};
}

export async function openRules(vault, key) {
  if (vault.version !== 1) throw new Error('Unsupported vault version');
  const plaintext = await crypto.subtle.decrypt({name: 'AES-GCM', iv: decode(vault.iv), additionalData: context}, await importKey(key, 'decrypt'), decode(vault.ciphertext));
  return JSON.parse(decoder.decode(plaintext));
}

export const vaultField = 'ruleVault';
export const keyField = 'ruleKey';
const legacyField = 'rules';
const locked = '请先在扩展选项中解锁网址规则。';
const unreadable = '无法读取加密规则。';

class RuleError extends Error {}
export const ruleErrorMessage = error => error instanceof RuleError ? error.message : '无法访问本机规则。请重试。';

async function readVault() {
  const {[vaultField]: vault, [legacyField]: legacy} = await chrome.storage.local.get([vaultField, legacyField]);
  const {[keyField]: session} = await chrome.storage.session.get(keyField);
  return {vault, legacy, session};
}

function paperRevision(vault, session) {
  // The overlay needs to detect missed edits and locks without receiving rules or key material.
  return vault && session ? `${vault.iv}:${session.unlockId}` : null;
}

export async function readPaperRevision() {
  const {vault, session} = await readVault();
  return paperRevision(vault, session);
}

export async function readRuleState() {
  const {vault, legacy, session} = await readVault();
  if (!vault) return {mode: 'setup', legacy: Array.isArray(legacy) && legacy.length > 0};
  if (!session) return {mode: 'locked'};
  try { return {mode: 'open', rules: await openRules(vault, session.key), paperRevision: paperRevision(vault, session)}; }
  catch { throw new RuleError(unreadable); }
}

async function unlock(passphrase, setup) {
  const length = typeof passphrase === 'string' ? [...passphrase].length : 0;
  if (length > 256 || length < (setup ? 16 : 1)) throw new RuleError('请输入 16 至 256 个字符的口令。');
  const {[vaultField]: vault, [legacyField]: legacy} = await chrome.storage.local.get([vaultField, legacyField]);
  if (setup === Boolean(vault)) throw new RuleError('规则状态已更改，请重试。');
  const salt = vault ? vault.salt : newSalt();
  const key = await deriveRuleKey(passphrase, salt);
  if (vault) {
    try { await openRules(vault, key); }
    catch { throw new RuleError('口令不正确，或加密规则已损坏。'); }
  } else {
    await chrome.storage.local.set({[vaultField]: await sealRules(legacy ?? [], key, salt)});
  }
  if (legacy !== undefined) await chrome.storage.local.remove(legacyField);
  await chrome.storage.session.set({[keyField]: {key, unlockId: crypto.randomUUID()}});
}

const sameRule = (a, b) => a.origin === b.origin && a.path === b.path && a.scope === b.scope;

export async function handleRuleRequest(request) {
  switch (request.type) {
    case 'state': break;
    case 'setup': await unlock(request.passphrase, true); break;
    case 'unlock': await unlock(request.passphrase, false); break;
    case 'lock': await chrome.storage.session.remove(keyField); break;
    case 'add':
    case 'toggle':
    case 'remove': await updateRules(request); break;
    default: throw new RuleError('不支持此规则操作。');
  }
  return readRuleState();
}

async function updateRules(request) {
  const {vault, session} = await readVault();
  if (!vault || !session) throw new RuleError(locked);
  const rules = await openRules(vault, session.key);
  if (request.type === 'add') {
    let rule;
    try { rule = parseRule(request.url, request.scope); }
    catch (error) { throw new RuleError(error.message); }
    if (rules.some(existing => sameRule(existing, rule))) throw new RuleError('此规则已经存在。');
    rules.push(rule);
  } else {
    const index = rules.findIndex(rule => sameRule(rule, request.rule));
    if (index < 0) throw new RuleError('此规则已不存在。');
    if (request.type === 'toggle') rules[index].enabled = !rules[index].enabled;
    else rules.splice(index, 1);
  }
  await chrome.storage.local.set({[vaultField]: await sealRules(rules, session.key, vault.salt)});
}
