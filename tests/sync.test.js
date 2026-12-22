import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../docs/sync.js';
import { addEntry, emptyState, habitEntries, merge } from '../docs/core.js';

// Faux serveur : une ligne par utilisateur, écriture conditionnée par la version.
function fakeServer(rows) {
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
  const server = { rows, writes: 0, beforeWrite: null };
  globalThis.fetch = async (url, { method, headers, body }) => {
    const u = new URL(url);
    if (u.pathname.startsWith('/auth/')) return json({ error_code: 'refresh_token_not_found' }, 400);
    const user = headers.Authorization.replace('Bearer ', '');
    if (method === 'GET') return json(rows[user] ? [rows[user]] : []);
    server.beforeWrite?.();
    server.beforeWrite = null;
    const { data, version } = JSON.parse(body);
    if (method === 'POST') {
      if (rows[user]) return json({ code: '23505' }, 409);
    } else if (`eq.${rows[user].version}` !== u.searchParams.get('version')) return json([]);
    rows[user] = { data, version };
    server.writes++;
    return json([rows[user]], method === 'POST' ? 201 : 200);
  };
  return server;
}

function device(user, expiresAt = Date.now() + 1e7) {
  let session = { userId: user, accessToken: user, refreshToken: 'r', expiresAt };
  const d = { state: emptyState() };
  const client = createClient('https://x.test/', 'k', { getSession: () => session, setSession: (s) => (session = s) });
  d.sync = () => client.sync(user, (remote) => (d.state = merge(d.state, remote)));
  return d;
}

test('deux appareils convergent, deux personnes restent séparées', async () => {
  const server = fakeServer({});
  const phone = device('lui'), tablet = device('lui'), wife = device('elle');
  addEntry(phone.state, 'h', '2026-03-02', 1);
  addEntry(tablet.state, 'h', '2026-03-02', 2);
  addEntry(wife.state, 'h', '2026-03-02', 5);
  await phone.sync(); await tablet.sync(); await wife.sync(); await phone.sync();
  assert.equal(habitEntries(phone.state, 'h').length, 2);
  assert.equal(habitEntries(wife.state, 'h').length, 1);
  const { writes } = server;
  await phone.sync();
  assert.equal(server.writes, writes, 'rien à envoyer : aucune écriture');
});

test('écriture concurrente : rien n’est perdu', async () => {
  const other = emptyState();
  addEntry(other, 'h', '2026-03-03', 9);
  for (const initial of [{}, { lui: { data: emptyState(), version: 1 } }]) {
    const server = fakeServer(initial);
    const d = device('lui');
    addEntry(d.state, 'h', '2026-03-02', 1);
    server.beforeWrite = () => (server.rows.lui = { data: other, version: 7 });
    await d.sync();
    assert.equal(Object.keys(server.rows.lui.data.entries).length, 2);
    assert.equal(server.rows.lui.version, 8);
  }
});

test('session expirée signalée clairement', async () => {
  fakeServer({});
  await assert.rejects(device('lui', 0).sync(), { code: 'expired' });
});
