// Lance le serveur dans le moteur de Cloudflare (wrangler dev), avec une base vide.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as c from '../docs/core.js';

const BASE = 'http://localhost:8799';
const dir = mkdtempSync(join(tmpdir(), 'habitudes-'));
let server;
before(async () => {
  server = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', '8799', '--persist-to', dir],
    { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  for (let i = 0; i < 120; i++) {
    if (await fetch(BASE).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev ne démarre pas');
});
after(async () => {
  const closed = new Promise((r) => server.once('exit', r));
  server.kill('SIGINT');
  await closed;
  rmSync(dir, { recursive: true, force: true });
});

async function post(route, body, { cookie = '', origin = BASE } = {}) {
  const res = await fetch(`${BASE}/api/${route}`, { method: 'POST', headers: { Cookie: cookie, Origin: origin }, body: JSON.stringify(body ?? {}) });
  return { status: res.status, setCookie: res.headers.get('set-cookie'), ...(await res.json()) };
}
function device(account) {
  const cookie = account.setCookie.split(';')[0];
  const d = { state: c.emptyState(), cookie };
  d.sync = async () => {
    const sent = c.outgoing(d.state);
    const reply = await post('sync', { ...sent, cursor: d.state.cursor, stamp: d.state.shared.stamp }, { cookie });
    assert.equal(reply.status, 200);
    d.state = c.receive(d.state, sent, reply);
    return reply;
  };
  return d;
}
const habit = (id, o = {}) => ({ id, name: id, emoji: '', color: 0, unit: '', step: 1, goal: 2, direction: 'min', period: 'day', order: 0, createdDay: c.dayKey(), ...o });
const today = c.dayKey();
const pass = 'un bon mot de passe';
let lui, elle;

test('comptes : premier libre, suivants sur invitation à usage unique', async () => {
  assert.equal((await post('sync')).status, 401);
  assert.equal((await post('signup', { name: 'Lui', password: 'court' })).error, 'weak_password');
  assert.equal((await post('signup', { name: 'Lui', password: pass }, { origin: 'https://ailleurs.test' })).error, 'origin');
  lui = await post('signup', { name: 'Lui', password: pass });
  assert.equal(lui.status, 200);
  assert.match(lui.setCookie, /HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await post('signup', { name: 'Intrus', password: pass })).error, 'bad_invite');
  const { code } = await post('invite', {}, { cookie: lui.setCookie.split(';')[0] });
  assert.equal((await post('signup', { name: 'LUI', password: pass, code })).error, 'name_taken');
  elle = await post('signup', { name: 'Elle', password: pass, code: code.toLowerCase() });
  assert.equal(elle.status, 200);
  assert.equal((await post('signup', { name: 'Intrus', password: pass, code })).error, 'bad_invite');
});

test('connexion : mot de passe vérifié, déconnexion effective', async () => {
  assert.equal((await post('login', { name: 'lui', password: 'faux' })).error, 'invalid_credentials');
  const s = await post('login', { name: ' lui ', password: pass });
  assert.equal(s.userId, lui.userId);
  const cookie = s.setCookie.split(';')[0];
  await post('logout', {}, { cookie });
  assert.equal((await post('sync', {}, { cookie })).status, 401);
});

test('partage : seul ce qui est partagé est visible, chacun garde ses saisies', async () => {
  const a = device(lui), b = device(elle);
  c.put(a.state, 'habits', habit('prive'));
  c.put(a.state, 'habits', habit('sport', { shared: true }));
  c.addEntry(a.state, 'prive', today, 7);
  c.addEntry(a.state, 'sport', today, 1);
  c.addEntry(a.state, 'sport', today, 2);
  await a.sync();
  const reply = await b.sync();
  assert.ok(!JSON.stringify(reply).includes('prive'));
  assert.deepEqual(c.sharedHabits(b.state).map((h) => h.id), ['sport']);
  assert.equal(c.memberTotals(b.state, c.findHabit(b.state, 'sport'))[0].totals.get(today), 3);

  c.addEntry(b.state, 'sport', today, 5);
  await b.sync();
  await a.sync();
  assert.equal(c.memberTotals(a.state, a.state.habits.sport)[0].totals.get(today), 5);
  assert.equal(c.dayTotals(a.state, 'sport').get(today), 3);
  assert.equal((await a.sync()).shared, null, 'rien de neuf : rien de renvoyé');

  c.put(a.state, 'habits', { id: 'sport', shared: false });
  await a.sync();
  await b.sync();
  assert.deepEqual([c.sharedHabits(b.state), b.state.shared.totals], [[], []]);
});

test('impossible de modifier ou de capter les données d’un autre', async () => {
  const b = device(elle);
  c.put(b.state, 'habits', habit('prive', { shared: true, updatedAt: Date.now() + 1e9 }));
  const reply = await b.sync();
  assert.deepEqual(reply.rejected, ['prive']);
  const a = device(lui);
  await a.sync();
  assert.equal(a.state.habits.prive.shared, false);
});

test('deux appareils d’une même personne convergent', async () => {
  const one = device(lui), two = device(lui);
  await one.sync(); await two.sync();
  const before = c.habitEntries(one.state, 'prive').length;
  c.addEntry(one.state, 'prive', today, 1);
  c.addEntry(two.state, 'prive', today, 1);
  c.removeEntry(two.state, c.habitEntries(two.state, 'sport')[0].id);
  await one.sync(); await two.sync(); await one.sync();
  for (const d of [one, two]) {
    assert.equal(c.habitEntries(d.state, 'prive').length, before + 2);
    assert.equal(c.habitEntries(d.state, 'sport').length, 1);
    assert.deepEqual(d.state.dirty, {});
  }
});

test('anecdotes : partage, votes et suppression', async () => {
  const a = device(lui), b = device(elle);
  const secret = c.addAnecdote(a.state, 'texte secret', false);
  const drole = c.addAnecdote(a.state, 'texte drôle', true);
  await a.sync();
  c.react(b.state, secret.id, { vote: true }); // même en devinant l'identifiant
  assert.ok(!JSON.stringify(await b.sync()).includes('secret'));
  assert.deepEqual(c.visibleAnecdotes(b.state).map((x) => [x.text, x.author]), [['texte drôle', 'Lui']]);

  c.react(b.state, drole.id, { vote: true });
  await b.sync(); await a.sync();
  assert.equal(c.visibleAnecdotes(a.state).find((x) => x.id === drole.id).votes, 1);

  c.react(b.state, drole.id, { vote: false, hidden: true });
  await b.sync();
  const reply = await a.sync();
  assert.ok(!JSON.stringify(reply).includes('hidden'), 'masquer reste privé');
  assert.equal(c.visibleAnecdotes(a.state).find((x) => x.id === drole.id).votes, 0);

  const b2 = device(elle);
  await b2.sync();
  assert.deepEqual(c.visibleAnecdotes(b2.state), [], 'masquée aussi sur son autre appareil');

  c.removeAnecdote(a.state, drole.id);
  await a.sync(); await b.sync();
  assert.deepEqual(b.state.shared.anecdotes, {});
});

test('tâches : communes si partagées, privées sinon', async () => {
  const a = device(lui), b = device(elle);
  const texts = (d) => c.visibleTodos(d.state).map((t) => t.text).sort();
  const pain = c.addTodo(a.state, 'pain', true);
  const cadeau = c.addTodo(a.state, 'cadeau secret', false);
  await a.sync();
  assert.ok(!JSON.stringify(await b.sync()).includes('cadeau'));
  assert.deepEqual(texts(b), ['pain']);

  c.editTodo(b.state, pain.id, { text: 'pain complet', shared: false, urgent: true }); // ne peut pas la privatiser
  assert.deepEqual(texts(b), ['pain complet'], 'visible avant même l’envoi');
  await b.sync(); await a.sync();
  assert.deepEqual(texts(a), ['cadeau secret', 'pain complet']);
  assert.equal(c.visibleTodos(a.state)[0].id, pain.id, 'urgente : en premier, même marquée par l’autre');
  assert.deepEqual([a.state.todos[pain.id].shared, a.state.todos[pain.id].ownerId], [true, undefined]);

  const undo = c.removeTodo(b.state, pain.id);
  await b.sync(); await a.sync();
  assert.deepEqual([texts(a), texts(b)], [['cadeau secret'], []]);
  undo(b.state); // annulé après l'envoi
  await b.sync(); await a.sync();
  assert.deepEqual([texts(a), texts(b)], [['cadeau secret', 'pain complet'], ['pain complet']]);

  c.editTodo(a.state, pain.id, { shared: false });
  await a.sync();
  c.removeTodo(b.state, pain.id); // plus partagée : la demande est sans effet
  c.put(b.state, 'todos', { ...cadeau, ownerId: lui.userId, text: 'piraté' });
  await b.sync(); await a.sync();
  assert.deepEqual([texts(a), texts(b)], [['cadeau secret', 'pain complet'], []]);
});

test('essais de mot de passe limités', async () => {
  let last;
  for (let i = 0; i < 25; i++) last = await post('login', { name: 'Elle', password: `faux${i}` });
  assert.equal(last.error, 'rate_limit');
});
