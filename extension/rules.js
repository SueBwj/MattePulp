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
