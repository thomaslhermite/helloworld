import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../docs/core.js';

const today = c.dayKey();
const withShared = (anecdotes, votes = []) => {
  const s = c.emptyState();
  s.shared = { ...c.emptyShared(), members: [{ id: 'u2', name: 'Elle' }], anecdotes, votes };
  return s;
};
const theirs = { x: { id: 'x', text: 'Bonjour', day: today, at: 5, shared: true, updatedAt: 1, ownerId: 'u2' } };

test('liste : les miennes et celles du foyer, votes comptés une fois par personne', () => {
  const s = withShared(theirs, [{ anecdoteId: 'x', userId: 'u2' }]);
  const mine = c.addAnecdote(s, 'La mienne', false);
  c.react(s, 'x', { vote: true });
  c.react(s, 'x', { vote: true });
  const [first, second] = c.visibleAnecdotes(s);
  assert.deepEqual([first.id, first.mine, first.votes], [mine.id, true, 0]);
  assert.deepEqual([second.author, second.votes, second.voted], ['Elle', 2, true]);
});

test('supprimer efface le texte ; masquer ne touche que ma liste', () => {
  const s = withShared(theirs);
  const mine = c.addAnecdote(s, 'secret', false);
  c.removeAnecdote(s, mine.id);
  c.react(s, 'x', { vote: false, hidden: true });
  assert.deepEqual(c.visibleAnecdotes(s), []);
  assert.ok(!JSON.stringify(s.anecdotes).includes('secret'));
  c.react(s, 'x', { vote: false });
  assert.equal(c.visibleAnecdotes(s).length, 1);
});

test('dernière semaine : aujourd’hui et les six jours d’avant', () => {
  const list = [0, -6, -7].map((n) => ({ day: c.addDays(today, n) }));
  assert.equal(c.lastWeek(list, today).length, 2);
});

test('données d’une ancienne version : gardées, mais tout est redemandé au serveur', () => {
  const old = { habits: { h: { id: 'h', name: 'H', updatedAt: 1 } }, entries: {}, dirty: { h: 1 }, cursor: 42, shared: { stamp: '1.2.3' } };
  const s = c.normalize(old);
  assert.deepEqual([s.cursor, s.shared.stamp, s.dirty.h, s.habits.h.name], [0, '', 1, 'H']);
  s.cursor = 7;
  assert.equal(c.normalize(JSON.parse(JSON.stringify(s))).cursor, 7);
});

test('textes longs envoyés en plusieurs fois', () => {
  const s = c.emptyState();
  for (let i = 0; i < 200; i++) c.addAnecdote(s, 'a'.repeat(5000), false);
  const n = Object.keys(c.outgoing(s).anecdotes).length;
  assert.ok(n > 0 && n < 100);
});

test('accueil : ajouts du jour, avec leur auteur, sans les anciens ni les supprimés', () => {
  const s = withShared(theirs);
  c.put(s, 'habits', { id: 'h1', name: 'Marche', emoji: '🚶', order: 0, createdDay: today, at: 9 });
  c.put(s, 'habits', { id: 'h2', name: 'Ancienne', emoji: '', order: 1, createdDay: c.addDays(today, -1) });
  s.shared.habits = { h3: { id: 'h3', name: 'Yoga', emoji: '', order: 0, createdDay: today, at: null, ownerId: 'u2' } };
  const todo = c.addTodo(s, 'Pain', true);
  c.removeTodo(s, c.addTodo(s, 'Supprimée', true).id);
  assert.deepEqual(c.eventsOn(s, today).map((x) => [x.kind, x.text, x.mine ? 'moi' : x.author]), [
    ['todos', 'Pain', 'moi'], ['habits', '🚶 Marche', 'moi'], ['anecdotes', 'Bonjour', 'Elle'], ['habits', 'Yoga', 'Elle'],
  ]);
  assert.equal(c.normalize({ habits: { h1: s.habits.h1 } }).habits.h1.at, 9);
  assert.ok(todo.at);
});
