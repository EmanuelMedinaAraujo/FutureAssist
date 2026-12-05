import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const key = parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8')).ELEVENLABS_API_KEY;
if (!key) throw new Error('Missing ELEVENLABS_API_KEY in project .env');

export const agentName = 'night-companion-spike';
export async function request(path, method = 'GET', body) {
  const response = await fetch('https://api.elevenlabs.io/v1/' + path, {
    method,
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const detail = data.detail?.message ?? data.detail ?? response.statusText;
    throw new Error(method + ' ' + path.split('?')[0] + ' HTTP ' + response.status + ' ' +
      JSON.stringify(detail).replaceAll(key, '[redacted]'));
  }
  return response;
}
export async function api(...args) { return (await request(...args)).json(); }

export async function findAgent(name) {
  let cursor;
  const matches = [];
  do {
    const params = new URLSearchParams({ search: name, page_size: '100' });
    if (cursor) params.set('cursor', cursor);
    const page = await api('convai/agents?' + params);
    matches.push(...page.agents.filter(agent => agent.name === name));
    cursor = page.next_cursor;
  } while (cursor);
  if (matches.length > 1) throw new Error('Multiple agents named ' + name);
  return matches[0]?.agent_id;
}
export async function credits() {
  const usage = await api('user/subscription');
  console.log('subscription character_count', usage.character_count, '/', usage.character_limit);
}
