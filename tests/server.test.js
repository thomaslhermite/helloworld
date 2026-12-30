// Lance le serveur dans le moteur de Cloudflare (wrangler dev), avec une base vide.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as c from '../docs/core.js';
import { afterNight } from '../src/evenings.js';

process.env.TZ = 'Europe/Paris'; // le serveur compte les jours à Paris
const BASE = 'http://localhost:8799';
const dir = mkdtempSync(join(tmpdir(), 'habitudes-'));
let server;
async function start(...options) {
  server = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', '8799', '--persist-to', dir, ...options],
    { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  for (let i = 0; i < 120; i++) {
    if (await fetch(BASE).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev ne démarre pas');
}
async function stop() {
  const closed = new Promise((r) => server.once('exit', r));
  server.kill('SIGINT');
  await closed;
}
before(() => start());
after(async () => {
  await stop();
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
const habit = (id, o = {}) => ({ id, name: id, emoji: '', unit: '', step: 1, goal: 2, direction: 'min', period: 'day', order: 0, createdDay: c.dayKey(), ...o });
const today = c.dayKey();
const pass = 'un bon mot de passe';
let lui, elle;

const cookieOf = (account) => account.setCookie.split(';')[0];
const as = (account) => ({ cookie: cookieOf(account) });
const signup = (name, code, email = `${name}@exemple.fr`) => post('signup', { name, email, password: pass, code });

test('comptes : premier libre, suivants sur invitation à usage unique', async () => {
  assert.equal((await post('sync')).status, 401);
  assert.equal((await post('signup', { name: 'Lui', email: 'lui@exemple.fr', password: 'court' })).error, 'weak_password');
  assert.equal((await signup('Lui', '', 'pas un e-mail')).error, 'bad_email');
  assert.equal((await post('signup', { name: 'Lui', email: 'lui@exemple.fr', password: pass }, { origin: 'https://ailleurs.test' })).error, 'origin');
  lui = await signup('Lui');
  assert.equal(lui.status, 200);
  assert.match(lui.setCookie, /HttpOnly; Secure; SameSite=Strict/);
  assert.match(lui.recovery, /^\w{4}-\w{4}-\w{4}$/);
  assert.equal((await signup('Intrus')).error, 'bad_invite');
  const { code } = await post('invite', {}, as(lui));
  const { code: spare } = await post('invite', {}, as(lui));
  assert.equal((await signup('Elle', code, 'LUI@exemple.fr')).error, 'email_taken');
  elle = await signup('Elle', code.toLowerCase());
  assert.equal(elle.status, 200);
  for (const c of [code, spare]) assert.equal((await signup('Intrus', c)).error, 'bad_invite', 'jamais de troisième personne');
  assert.equal((await post('invite', {}, as(lui))).error, 'couple_full');
  assert.equal((await post('invite', { newCouple: true }, as(elle))).error, 'forbidden');
});

test('connexion : mot de passe vérifié, déconnexion effective', async () => {
  assert.equal((await post('login', { email: 'lui@exemple.fr', password: 'faux' })).error, 'invalid_credentials');
  const s = await post('login', { email: ' Lui@Exemple.fr ', password: pass });
  assert.equal(s.userId, lui.userId);
  await post('logout', {}, as(s));
  assert.equal((await post('sync', {}, as(s))).status, 401);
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

test('deux couples ne voient ni ne modifient rien l’un de l’autre', async () => {
  const { code } = await post('invite', { newCouple: true }, as(lui));
  const laure = await signup('Elle', code, 'laure@exemple.fr'); // même prénom : permis
  assert.equal(laure.status, 200);
  const seb = await signup('Seb', (await post('invite', {}, as(laure))).code);
  const a = device(lui), l = device(laure), s = device(seb);
  await a.sync();
  c.put(a.state, 'habits', habit('menage', { shared: true, recurring: true }));
  c.addEntry(a.state, 'menage', today, 1);
  const drole = c.addAnecdote(a.state, 'histoire du couple un', true);
  const pain = c.addTodo(a.state, 'tâche du couple un', true);
  await a.sync();

  // En devinant les identifiants, et en se disant propriétaire ou non.
  c.addEntry(l.state, 'menage', today, 50);
  c.react(l.state, drole.id, { vote: true });
  c.put(l.state, 'todos', { ...pain, ownerId: lui.userId, text: 'piraté' });
  c.put(l.state, 'habits', habit('menage', { shared: true, updatedAt: Date.now() + 1e9 }));
  const reply = await l.sync();
  assert.deepEqual(reply.shared.members.map((m) => m.name), ['Seb']);
  assert.ok(!JSON.stringify(reply).includes('couple un'));
  for (const d of [l, s]) {
    const { shared } = await post('sync', {}, { cookie: d.cookie });
    assert.deepEqual([shared.habits, shared.totals, shared.anecdotes, shared.todos, shared.votes], [[], [], [], [], []]);
    assert.ok(!JSON.stringify(shared).includes('exemple.fr'), 'les e-mails ne sont pas transmis');
  }
  const { shared, todos, habits } = await post('sync', {}, as(lui));
  assert.deepEqual(shared.members.map((m) => m.id), [elle.userId]);
  assert.ok(!shared.totals.some((t) => t.total === 50) && !shared.votes.some((v) => v.userId === laure.userId));
  assert.deepEqual([todos[pain.id].text, habits.menage.goal], ['tâche du couple un', 2]);
  assert.equal((await post('invite', { newCouple: true }, as(laure))).error, 'forbidden');
});

test('délier puis relier deux comptes', async () => {
  const [laure, seb] = await Promise.all(['laure', 'seb'].map((n) => post('login', { email: `${n}@exemple.fr`, password: pass })));
  const l = device(laure), s = device(seb);
  const todo = c.addTodo(l.state, 'pour nous deux', true);
  c.put(l.state, 'habits', habit('vaisselle', { shared: true, recurring: true }));
  await l.sync(); await s.sync();
  c.addEntry(s.state, 'vaisselle', today, 1);
  await s.sync(); await l.sync();
  assert.equal(c.memberTotals(l.state, l.state.habits.vaisselle)[0].totals.get(today), 1);

  assert.equal((await post('unlink', {}, as(seb))).status, 200);
  c.editTodo(s.state, todo.id, { text: 'encore modifiable ?' });
  await s.sync(); await l.sync();
  for (const d of [l, s]) assert.deepEqual([d.state.shared.members, d.state.shared.totals, d.state.shared.todos], [[], [], {}]);
  assert.equal(l.state.todos[todo.id].text, 'pour nous deux');
  assert.equal(c.habitEntries(s.state, 'vaisselle').length, 1, 'chacun garde ses saisies');

  assert.equal((await post('join', { code: 'FAUX' }, as(seb))).error, 'bad_partner_code');
  const nouveau = (await post('invite', { newCouple: true }, as(lui))).code;
  assert.equal((await post('join', { code: nouveau }, as(seb))).error, 'bad_partner_code');
  const { code } = await post('invite', {}, as(laure));
  assert.equal((await post('join', { code }, as(elle))).error, 'couple_full');
  assert.equal((await post('join', { code }, as(laure))).error, 'bad_partner_code', 'pas avec soi-même');
  assert.equal((await post('join', { code }, as(seb))).status, 200);
  await s.sync();
  assert.deepEqual(c.visibleTodos(s.state).map((t) => t.text), ['pour nous deux']);
});

test('repas : communs au couple, invisibles pour les autres', async () => {
  const a = device(lui), b = device(elle);
  a.state.me = lui.userId; b.state.me = elle.userId;
  await a.sync(); await b.sync();
  const hier = { day: c.addDays(today, -1), slot: 'soir' };
  c.setMeal(a.state, { ...hier, text: 'Gratin', who: [elle.userId], out: false });
  await a.sync(); await b.sync();
  assert.deepEqual([c.mealAt(b.state, hier).text, c.mealAt(b.state, hier).who], ['Gratin', ['me']]);
  c.setMeal(b.state, { ...hier, text: 'Gratin de courgettes', who: ['me', lui.userId], out: false });
  await b.sync(); await a.sync();
  assert.deepEqual([c.mealAt(a.state, hier).text, c.mealAt(a.state, hier).who], ['Gratin de courgettes', [elle.userId, 'me']]);
  assert.equal(a.state.meals[c.mealAt(a.state, hier).id].ownerId, undefined, 'même propriétaire');
  const laure = await post('login', { email: 'laure@exemple.fr', password: pass });
  assert.ok(!JSON.stringify(await post('sync', {}, as(laure))).includes('Gratin'));
  c.removeMeal(b.state, hier);
  await b.sync(); await a.sync();
  assert.deepEqual([c.mealAt(a.state, hier), c.mealAt(b.state, hier)], [null, null]);
});

test('défis : aller-retour entre les deux, invisibles pour les autres', async () => {
  const a = device(lui), b = device(elle);
  a.state.me = lui.userId; b.state.me = elle.userId;
  await a.sync(); await b.sync();
  const { id } = c.launch(a.state, { text: 'Défi secret', until: today, max: 6 });
  await a.sync(); await b.sync();
  assert.deepEqual(c.openChallenges(b.state, today).map((x) => [x.text, x.mine]), [['Défi secret', false]]);
  c.editChallenge(b.state, id, { step: 'done' });
  await b.sync(); await a.sync();
  c.editChallenge(a.state, id, { step: 'rated', points: 6, ratedDay: today });
  await a.sync(); await b.sync();
  const points = (d, name) => c.shares(d.state, name, today, today).map((p) => p.challenges.size);
  assert.deepEqual([points(a, 'A'), points(b, 'B')].map((x) => x.reduce((m, n) => m + n)), [1, 1]);
  const laure = await post('login', { email: 'laure@exemple.fr', password: pass });
  assert.ok(!JSON.stringify(await post('sync', {}, as(laure))).includes('Défi secret'));
});

test('petit mot : aller-retour, invisible pour les autres', async () => {
  const [un, deux] = [device(lui), device(elle)];
  un.state.me = lui.userId; deux.state.me = elle.userId;
  await un.sync(); await deux.sync();
  c.sendWord(un.state, 'Mot secret 🌹');
  await un.sync(); await deux.sync();
  const [x] = c.wordsReceived(deux.state);
  assert.deepEqual([x.text, x.from, x.day], ['Mot secret 🌹', deux.state.shared.members[0].name, today]);
  assert.equal(c.wordsReceived(un.state).length, 0);
  c.closeThanks(deux.state, x.id);
  await deux.sync(); await un.sync();
  assert.equal(c.wordsReceived(deux.state).length, 0);
  const laure = await post('login', { email: 'laure@exemple.fr', password: pass });
  assert.ok(!JSON.stringify(await post('sync', {}, as(laure))).includes('Mot secret'));
});

test('plus de points : seul l’autre peut accepter, une seule fois', async () => {
  const [a, b] = [device(lui), device(elle)];
  a.state.me = lui.userId; b.state.me = elle.userId;
  const all = async () => { for (const d of [a, b, a, b]) await d.sync(); };
  await all();
  c.put(a.state, 'habits', { ...habit('plus-h'), goal: 1, effort: 3, recurring: true, shared: true, deleted: false });
  c.put(a.state, 'entries', { id: 'plus-e', habitId: 'plus-h', day: today, value: 1, deleted: false });
  await all();
  const h = a.state.habits['plus-h'];
  const points = (d) => c.shares(d.state, 'x', today, today).find((p) => (d === a ? p.id === null : p.id === lui.userId)).points;
  const base = points(a);
  assert.deepEqual([c.levelsAbove(h), c.levelsAbove({ effort: 8 })], [[5, 8], [13]]);
  assert.deepEqual([c.bonusDay(a.state, h, today, today), c.bonusDay(b.state, c.findHabit(b.state, 'plus-h'), today, today)], [today, null]);
  c.askBonus(a.state, h, today, 8, 'après les travaux');
  await all();
  const { id } = c.bonuses(a.state)[0];
  assert.equal(points(a), base, 'rien avant l’accord');
  c.put(a.state, 'bonuses', { id, step: 'accepted' }); // triche : ignorée par le serveur
  await all();
  assert.equal(b.state.shared.bonuses[id].step, 'sent');
  c.cancelBonus(a.state, id); await all();
  assert.equal(c.bonuses(b.state).length, 0);
  c.askBonus(a.state, h, today, 5, ''); await all();
  c.put(b.state, 'bonuses', { ...b.state.shared.bonuses[id], asked: 13, step: 'accepted' }); // l'autre ne change que la réponse
  await all();
  assert.deepEqual([points(a), points(b), c.bonuses(a.state)[0].asked], [base + 2, base + 2, 5]);
  c.cancelBonus(a.state, id); await all();
  assert.equal(points(a), base + 2, 'une demande acceptée ne change plus');
  c.put(a.state, 'entries', { id: 'plus-e', deleted: true }); await all();
  assert.equal(points(b), base - 3, 'tâche décochée : plus de supplément');
  const laure = await post('login', { email: 'laure@exemple.fr', password: pass });
  assert.ok(!JSON.stringify(await post('sync', {}, as(laure))).includes('plus-'));
});

test('pas de petit mot la nuit', () => {
  const at = (t) => new Date(afterNight(Date.parse(t))).toISOString();
  assert.equal(at('2026-12-26T18:00:00Z'), '2026-12-26T18:00:00.000Z');
  assert.equal(at('2026-12-26T21:00:00Z'), '2026-12-27T07:00:00.000Z');
  assert.equal(at('2026-12-27T03:00:00Z'), '2026-12-27T07:00:00.000Z');
  assert.equal(at('2026-07-01T20:30:00Z'), '2026-07-02T06:00:00.000Z');
});

test('repas : chacun son « j’aime »', async () => {
  const a = device(lui), b = device(elle);
  a.state.me = lui.userId; b.state.me = elle.userId;
  await a.sync(); await b.sync();
  c.like(a.state, 'Lasagnes', true); c.like(b.state, 'lasagnes', true);
  await a.sync(); await b.sync(); await a.sync();
  assert.deepEqual([c.likers(a.state).get('lasagnes'), c.likers(b.state).get('lasagnes')], [['me', elle.userId], ['me', lui.userId]]);
  c.like(b.state, 'Lasagnes', false);
  await b.sync(); await a.sync();
  assert.deepEqual(c.likers(a.state).get('lasagnes'), ['me']);
  const laure = await post('login', { email: 'laure@exemple.fr', password: pass });
  assert.deepEqual((await post('sync', {}, as(laure))).shared.likes, []);
});

test('catégories : communes au couple', async () => {
  const a = device(lui), b = device(elle);
  await a.sync(); await b.sync();
  c.saveCategory(a.state, 'jardin', { name: 'Jardin' });
  await a.sync(); await b.sync();
  c.saveCategory(b.state, 'jardin', { name: 'Potager' });
  c.saveCategory(b.state, 'sols', { gone: true });
  await b.sync(); await a.sync();
  for (const d of [a, b]) assert.deepEqual(c.categories(d.state).map((x) => x.name), ['Cuisine', 'Lessive', 'Sanitaires', 'Perso', 'Potager', 'Autres']);
  const laure = await post('login', { email: 'laure@exemple.fr', password: pass });
  assert.deepEqual((await post('sync', {}, as(laure))).shared.categories, []);
});

test('mot de passe : changement, code de secours', async () => {
  const seb = await post('login', { email: 'seb@exemple.fr', password: pass });
  const autre = await post('login', { email: 'seb@exemple.fr', password: pass });
  assert.equal((await post('password', { password: 'faux', next: 'encore un bon' }, as(seb))).error, 'invalid_credentials');
  assert.equal((await post('password', { password: pass, next: 'court' }, as(seb))).error, 'weak_password');
  assert.equal((await post('password', { password: pass, next: 'encore un bon' }, as(seb))).status, 200);
  assert.deepEqual([(await post('sync', {}, as(seb))).status, (await post('sync', {}, as(autre))).status], [200, 401]);

  const { recovery } = await post('recovery', { password: 'encore un bon' }, as(seb));
  const recover = (o) => post('recover', { email: 'seb@exemple.fr', code: recovery, password: pass, ...o });
  assert.equal((await recover({ code: 'AAAA-BBBB-CCCC' })).error, 'bad_recovery');
  assert.equal((await recover({ email: 'lui@exemple.fr' })).error, 'bad_recovery');
  const back = await recover({ code: recovery.toLowerCase().replaceAll('-', ' ') });
  assert.equal(back.userId, seb.userId);
  assert.notEqual(back.recovery, recovery);
  assert.equal((await recover()).error, 'bad_recovery', 'usage unique');
  assert.equal((await post('sync', {}, as(seb))).status, 401);
  assert.equal((await post('login', { email: 'seb@exemple.fr', password: pass })).status, 200);
});

test('supprimer un compte efface ses données et ne bloque pas les autres', async () => {
  const [laure, seb] = await Promise.all(['laure', 'seb'].map((n) => post('login', { email: `${n}@exemple.fr`, password: pass })));
  const s = device(seb);
  await s.sync();
  assert.equal((await post('delete', { password: 'faux' }, as(laure))).error, 'invalid_credentials');
  c.addTodo(s.state, 'avant', true);
  await s.sync();
  const l = device(laure);
  c.addTodo(l.state, 'le plus récent', true);
  await l.sync(); await s.sync();
  assert.equal((await post('delete', { password: pass }, as(laure))).status, 200);
  assert.equal((await post('sync', {}, as(laure))).status, 401);
  const s2 = device(seb);
  await s2.sync();
  c.addTodo(s2.state, 'après', true);
  await s2.sync(); await s.sync();
  assert.deepEqual(s.state.shared.members, []);
  assert.deepEqual(c.visibleTodos(s.state).map((t) => t.text).sort(), ['après', 'avant'], 'le compteur de révisions n’a pas reculé');
});

test('essais de mot de passe limités', async () => {
  let last;
  for (let i = 0; i < 25; i++) last = await post('login', { email: 'elle@exemple.fr', password: `faux${i}` });
  assert.equal(last.error, 'rate_limit');
});

test('historique : remis à zéro à deux, même pour un téléphone hors ligne, puis récupéré', async () => {
  // Le blocage du test précédent vise la connexion : les sessions déjà ouvertes suffisent.
  const [a, a2, b] = [device(lui), device(lui), device(elle)];
  for (const d of [a, a2]) d.state.me = lui.userId;
  b.state.me = elle.userId;
  const all = async () => { for (const d of [a, b, a, b]) await d.sync(); };
  await all();
  const old = c.addDays(today, -20), later = c.addDays(today, 3);
  const add = (d, id, habitId, day = old) => c.put(d.state, 'entries', { id, habitId, day, value: 1, deleted: false });
  c.put(a.state, 'habits', { ...habit('z-commun'), goal: 1, recurring: true, shared: true, createdDay: old, deleted: false });
  c.put(a.state, 'habits', { ...habit('z-perso'), goal: 1, recurring: true, shared: false, createdDay: old, deleted: false });
  await all(); await a2.sync();
  add(a, 'z1', 'z-commun'); add(a, 'z2', 'z-perso'); add(b, 'z3', 'z-commun', today);
  for (const [id, day] of [['z-hier', old], ['z-demain', later]]) c.put(a.state, 'meals', { id, day, slot: 'soir', text: 'Soupe', out: false, cooks: [], shared: true, deleted: false });
  const { id: defi } = c.launch(a.state, { text: 'Défi effacé', until: later, max: 3 });
  c.addTodo(a.state, 'z-tâche', true);
  await all();
  c.sendWord(a.state, 'Merci !');
  await all();
  // a2 est hors ligne : une saisie commune et une perso
  add(a2, 'z4', 'z-commun'); add(a2, 'z5', 'z-perso', c.addDays(old, 1));

  const wipe = (d, action, id) => post('wipe', { action, id }, { cookie: d.cookie });
  assert.equal((await post('wipe', { action: 'ask' })).status, 401);
  assert.equal((await wipe(b, 'accept', 'x')).error, 'wipe_gone');
  assert.equal((await wipe(a, 'ask')).ok, true);
  assert.equal((await wipe(b, 'ask')).error, 'wipe_pending');
  await all();
  const { ask } = b.state.shared;
  assert.equal(ask.userId, lui.userId);
  assert.equal((await wipe(a, 'accept', ask.id)).error, 'wipe_gone', 'jamais sa propre demande');
  assert.equal((await wipe(b, 'accept', 'autre')).error, 'wipe_gone');
  assert.equal((await wipe(b, 'refuse', ask.id)).ok, true);
  assert.equal((await wipe(b, 'accept', ask.id)).error, 'wipe_gone');
  await all();
  assert.equal(a.state.shared.ask.refused, true);
  const live = (d, kind) => Object.values(d.state[kind]).filter((x) => !x.deleted).map((x) => x.id);
  assert.ok(live(a, 'entries').includes('z1'), 'rien effacé');

  await wipe(a, 'cancel'); await wipe(a, 'ask'); await b.sync();
  assert.equal((await wipe(b, 'accept', b.state.shared.ask.id)).ok, true);
  await new Promise((r) => setTimeout(r, 20));
  add(b, 'z6', 'z-commun', today); // après la remise à zéro : gardée
  await a2.sync(); await all(); await a2.sync(); await b.sync();
  for (const d of [a, a2]) {
    assert.deepEqual(live(d, 'entries').filter((x) => /^z\d/.test(x)).sort(), ['z2', 'z5']);
    assert.ok(!live(d, 'meals').includes('z-hier') && live(d, 'meals').includes('z-demain'));
    assert.ok(!live(d, 'challenges').includes(defi) && !live(d, 'thanks').length);
    assert.deepEqual([d.state.habits['z-commun'].createdDay, d.state.habits['z-perso'].createdDay], [today, old]);
    assert.ok(c.visibleTodos(d.state).some((t) => t.text === 'z-tâche'));
  }
  assert.deepEqual(live(b, 'entries').filter((x) => /^z\d/.test(x)), ['z6']);
  assert.equal(a.state.shared.ask, null);
  assert.deepEqual(c.flame(a.state, today).days.size <= 1, true, 'aucun jour passé ne paraît manqué');
  assert.deepEqual(a.state.shared.evenings, []);

  await stop(); await start('--var', `RESTORE_WIPE:${a.state.shared.wipe.id}`);
  await all(); await a2.sync();
  assert.deepEqual(live(a, 'entries').filter((x) => /^z\d/.test(x)).sort(), ['z1', 'z2', 'z5']);
  assert.deepEqual(live(b, 'entries').filter((x) => /^z\d/.test(x)).sort(), ['z3', 'z6']);
  assert.ok(live(a, 'meals').includes('z-hier') && live(a, 'challenges').includes(defi) && live(a, 'thanks').length);
  assert.equal(a.state.habits['z-commun'].createdDay, old);
  assert.equal(a.state.shared.wipe, null);
});

test('courbe : une correction du passé arrive chez les deux', async () => {
  const [a, b] = [device(lui), device(elle)];
  a.state.me = lui.userId; b.state.me = elle.userId;
  await a.sync(); await b.sync();
  const day = c.addDays(today, -3);
  c.put(a.state, 'habits', { ...habit('courbe-h'), goal: 1, effort: 5, createdDay: day, recurring: true, shared: true, deleted: false });
  await a.sync(); await b.sync();
  // des soirs enregistrés, comme après quelques nuits
  await stop();
  const file = readdirSync(dir, { recursive: true }).map(String).filter((x) => x.endsWith('.sqlite') && !x.includes('metadata')).map((x) => join(dir, x))
    .find((x) => { const db = new DatabaseSync(x); try { return db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'evenings'").get(); } finally { db.close(); } });
  const db = new DatabaseSync(file);
  const { couple } = db.prepare('SELECT couple FROM users WHERE id = ?').get(lui.userId);
  db.prepare('DELETE FROM evenings WHERE couple = ?').run(couple);
  for (let i = 1; i <= 5; i++) for (const id of [lui.userId, elle.userId]) db.prepare('INSERT INTO evenings (couple, day, user_id, points) VALUES (?, ?, ?, 40)').run(couple, c.addDays(today, -i), id);
  db.close();
  await start();
  await a.sync(); await b.sync();
  const curve = (d, id) => d.state.shared.evenings.filter((x) => x.userId === id).map((x) => x.points);
  assert.deepEqual(curve(a, lui.userId), [40, 40, 40, 40, 40]);
  const e = c.addEntry(a.state, 'courbe-h', day, 1);
  await a.sync();
  assert.deepEqual(curve(a, lui.userId), [40, 40, 45, 45, 45], 'dès la réponse');
  await b.sync();
  assert.deepEqual([curve(b, lui.userId), curve(b, elle.userId)], [[40, 40, 45, 45, 45], [40, 40, 40, 40, 40]]);
  c.addEntry(a.state, 'courbe-h', today, 1); await a.sync();
  assert.deepEqual(curve(a, lui.userId), [40, 40, 45, 45, 45], 'aujourd’hui ne change rien au passé');
  c.removeEntry(a.state, e.id); await a.sync(); await b.sync();
  assert.deepEqual(curve(b, lui.userId), [40, 40, 40, 40, 40]);
  // tout recalculer, une seule fois, puis revenir
  c.addEntry(a.state, 'courbe-h', day, 1); await a.sync(); await b.sync();
  const again = async (n) => { await stop(); await start('--var', `RECALC_CURVE:${n}`); await a.sync(); await b.sync(); };
  const stored = [40, 40, 45, 45, 45];
  await again(7);
  const last5 = (d, id) => curve(d, id).slice(-5);
  const expected = [5, 4, 3, 2, 1].map((i) => { const end = c.addDays(today, -i); return c.shares(a.state, 'x', c.addDays(end, -6), end).find((p) => !p.id).points; });
  const fresh = curve(a, lui.userId);
  assert.notDeepEqual(last5(a, lui.userId), stored);
  assert.deepEqual(fresh.slice(-3), expected.slice(-3));
  assert.deepEqual(curve(b, lui.userId), fresh);
  await again(7);
  assert.deepEqual(curve(a, lui.userId), fresh, 'pas deux fois');
  await again(-7);
  assert.deepEqual(last5(a, lui.userId), stored, 'ancienne courbe remise');
});
