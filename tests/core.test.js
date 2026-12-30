import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../docs/core.js';
import { correctEvenings, lastEvening, missingEvenings, nextEvening, nextTime } from '../src/evenings.js';
import { cursorMessage, decode64, encode64, encrypt, goodEndpoint, urgentMessages } from '../src/push.js';

const habit = (o = {}) => ({
  id: 'h', name: 'Test', emoji: '', unit: '', step: 1, goal: 2, direction: 'min',
  period: 'day', order: 0, createdDay: '2026-03-01', updatedAt: 1, ...o,
});
const T = (o) => new Map(Object.entries(o));

test('périodes : semaine du lundi, fin de mois, changements d’heure', () => {
  assert.equal(c.periodStart('2026-03-01', 'week'), '2026-02-23'); // dimanche
  assert.equal(c.periodEnd('2026-03-01', 'week'), '2026-03-01');
  assert.equal(c.periodEnd('2028-02-10', 'month'), '2028-02-29');
  assert.equal(c.periodEnd('2026-01-31', 'month'), '2026-01-31');
  assert.deepEqual(['2026-01-01', '2026-03-31', '2026-05-20', '2026-12-23'].map((d) => [c.periodStart(d, 'quarter'), c.periodEnd(d, 'quarter')]),
    [['2026-01-01', '2026-03-31'], ['2026-01-01', '2026-03-31'], ['2026-04-01', '2026-06-30'], ['2026-10-01', '2026-12-31']]);
  assert.equal(c.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(c.daysBetween('2026-03-28', '2026-03-30'), 2);
});

test('série « au moins » : le jour en cours ne la casse pas', () => {
  const h = habit();
  assert.equal(c.streak(h, T({ '2026-03-08': 2, '2026-03-09': 3 }), '2026-03-10'), 2);
  assert.equal(c.streak(h, T({ '2026-03-08': 2, '2026-03-09': 3, '2026-03-10': 2 }), '2026-03-10'), 3);
  assert.equal(c.streak(h, T({ '2026-03-07': 2, '2026-03-08': 1 }), '2026-03-09'), 0);
});

test('série « au plus » : depuis la création, cassée par un dépassement', () => {
  const h = habit({ direction: 'max' });
  assert.equal(c.streak(h, T({}), '2026-03-05'), 4);
  assert.equal(c.streak(h, T({ '2026-03-03': 5 }), '2026-03-05'), 1);
  assert.equal(c.streak(h, T({ '2026-03-05': 3 }), '2026-03-05'), 0);
});

test('série : objectif zéro terminée à la première période', () => {
  assert.equal(c.streak(habit({ goal: 0 }), T({}), '2026-03-03'), 3);
});

test('statistiques : moyenne sur la durée réellement suivie', () => {
  const s = c.stats(habit(), T({ '2026-03-01': 4, '2026-03-04': 2 }), '2026-03-04');
  assert.deepEqual([s.span, s.total7, s.perDay, s.active, s.last], [4, 6, 1.5, 2, '2026-03-04']);
});

test('historique hebdomadaire : 12 semaines contiguës', () => {
  const rows = c.history(habit({ period: 'week' }), T({ '2026-03-04': 3 }), '2026-03-04');
  assert.equal(rows.length, 12);
  assert.equal(rows.at(-1).total, 3);
  for (let i = 1; i < 12; i++) assert.equal(c.addDays(rows[i - 1].end, 1), rows[i].start);
});

test('fusion : union des saisies, la suppression la plus récente gagne', () => {
  const a = c.emptyState();
  c.put(a, 'habits', habit());
  let b = structuredClone(a);
  const e1 = c.addEntry(a, 'h', '2026-03-02', 1);
  c.addEntry(b, 'h', '2026-03-02', 2);
  let m = c.merge(a, b);
  assert.equal(c.dayTotals(m, 'h').get('2026-03-02'), 3);
  b = c.merge(b, m);
  c.removeEntry(b, e1.id);
  m = c.merge(a, b);
  assert.equal(c.dayTotals(m, 'h').get('2026-03-02'), 2);
});

test('restauration : ramène ce qui a été supprimé', () => {
  const s = c.emptyState();
  c.put(s, 'habits', habit());
  c.addEntry(s, 'h', '2026-03-02', 1);
  const backup = structuredClone(s);
  c.removeHabit(s, 'h');
  assert.equal(c.liveHabits(s).length, 0);
  const r = c.restore(s, backup);
  assert.equal(c.liveHabits(r).length, 1);
  assert.equal(c.habitEntries(r, 'h').length, 1);
});

test('normalisation : rejette les données invalides', () => {
  const n = c.normalize({
    habits: { h: habit({ step: -1, period: 'toString' }), x: null },
    entries: {
      ok: { id: 'ok', habitId: 'h', day: '2026-03-02', value: 1, updatedAt: 1 },
      ko: { id: 'ko', habitId: 'h', day: '2026-02-31', value: 1, updatedAt: 1 },
    },
  });
  assert.deepEqual([n.habits.h.step, n.habits.h.period], [1, 'day']);
  assert.deepEqual(Object.keys(n.entries), ['ok']);
  assert.deepEqual(c.normalize(null), c.emptyState());
});

test('nombres saisis à la française', () => {
  assert.equal(c.parseNumber('1,5'), 1.5);
  assert.equal(c.parseNumber(' 10 000 '), 10000);
  for (const bad of ['', 'abc', '-1', '1,2,3', 'Infinity']) assert.equal(c.parseNumber(bad), null);
});

test('déplacer une habitude : seulement parmi celles de sa catégorie', () => {
  const s = c.emptyState();
  ['a', 'b', 'x', 'd'].forEach((id, order) => c.put(s, 'habits', habit({ id, order, recurring: id !== 'x' && id !== 'b' })));
  const ids = () => c.liveHabits(s).map((h) => h.id).join('');
  c.moveHabit(s, 'd', -1);
  assert.equal(ids(), 'dbxa');
  c.moveHabit(s, 'd', -1); // déjà en haut
  assert.equal(ids(), 'dbxa');
  c.moveHabit(s, 'b', 1);
  assert.equal(ids(), 'dxba');
});

test('compteur commun : récurrente et partagée seulement', () => {
  const s = c.emptyState();
  for (const [id, recurring, shared] of [['cuisine', true, true], ['lecture', false, true], ['perso', true, false]]) {
    c.put(s, 'habits', habit({ id, recurring, shared, goal: 1 }));
    c.addEntry(s, id, '2026-03-02', 1);
  }
  s.shared.members = [{ id: 'u2', name: 'Elle' }];
  s.shared.totals = ['cuisine', 'lecture', 'perso'].flatMap((habitId) =>
    ['2026-03-02', '2026-03-03'].map((day) => ({ habitId, userId: 'u2', day, total: 2 })));
  const counted = (id) => Object.fromEntries(c.countedTotals(s, s.habits[id]));
  assert.deepEqual(counted('cuisine'), { '2026-03-02': 3, '2026-03-03': 2 });
  assert.deepEqual(counted('lecture'), { '2026-03-02': 1 });
  assert.deepEqual(counted('perso'), { '2026-03-02': 1 });
  assert.deepEqual(c.habitLog(s, s.habits.cuisine).map((e) => [e.day, e.mine ? 'moi' : e.author, e.value]),
    [['2026-03-03', 'Elle', 2], ['2026-03-02', 'moi', 1], ['2026-03-02', 'Elle', 2]]);
  assert.equal(c.habitLog(s, s.habits.perso).length, 1, 'habitude privée : mes saisies seulement');
  assert.equal(c.streak(s.habits.cuisine, c.countedTotals(s, s.habits.cuisine), '2026-03-03'), 2);
});

test('état : vert fait, orange à faire, rouge manqué', () => {
  const t = (o) => new Map(Object.entries(o));
  const day = habit({ goal: 1, direction: 'min', period: 'day', createdDay: '2026-03-02' });
  assert.equal(c.status(day, t({ '2026-03-04': 1 }), '2026-03-04', '2026-03-04'), 'done');
  assert.equal(c.status(day, t({ '2026-03-03': 1 }), '2026-03-04', '2026-03-04'), 'todo');
  assert.equal(c.status(day, t({}), '2026-03-04', '2026-03-04'), 'late');
  assert.equal(c.status(day, t({}), '2026-03-03', '2026-03-04'), 'missed');
  assert.equal(c.status(day, t({}), '2026-03-02', '2026-03-02'), 'todo', 'créée aujourd’hui');
  assert.equal(c.status(day, t({}), '2026-03-01', '2026-03-04'), null, 'avant sa création');
  // Semaines du lundi 2 et du lundi 9 mars ; mercredi 4 = créée en cours de semaine.
  const week = { ...day, period: 'week' };
  assert.equal(c.status(week, t({}), '2026-03-10', '2026-03-10'), 'late');
  assert.equal(c.status(week, t({ '2026-03-08': 1 }), '2026-03-10', '2026-03-10'), 'todo');
  assert.equal(c.status({ ...week, createdDay: '2026-03-04' }, t({}), '2026-03-10', '2026-03-10'), 'todo');
  const month = { ...day, period: 'month', createdDay: '2026-02-01' };
  assert.equal(c.status(month, t({}), '2026-03-10', '2026-03-10'), 'late');
  const max = { ...day, direction: 'max', goal: 2 };
  assert.equal(c.status(max, t({ '2026-03-04': 2 }), '2026-03-04', '2026-03-04'), 'done');
  assert.equal(c.status(max, t({ '2026-03-04': 3 }), '2026-03-04', '2026-03-04'), 'over');
  assert.equal(c.status({ ...day, goal: null }, t({}), '2026-03-04', '2026-03-04'), null);
});

test('accueil : avancement par fréquence, sur des jours glissants', () => {
  const s = c.emptyState();
  const add = (id, o) => c.put(s, 'habits', habit({ id, goal: 1, direction: 'min', period: 'day', ...o }));
  add('j1', {}); add('j2', { goal: 2 }); add('h', { period: 'week' }); add('m', { period: 'month' });
  add('libre', { goal: null }); add('max', { direction: 'max' }); add('archivee', { archived: true });
  c.addEntry(s, 'j1', '2026-03-10', 1);
  c.addEntry(s, 'j2', '2026-03-10', 1);
  c.addEntry(s, 'h', '2026-03-04', 1); // semaine précédente, mais il y a 6 jours
  c.addEntry(s, 'm', '2026-02-08', 1); // il y a 30 jours : trop vieux d'un jour
  const now = () => c.progress(s, '2026-03-10').map((g) => `${g.done}/${g.total}`);
  assert.deepEqual(now(), ['1/2', '1/1', '0/1']);
  assert.deepEqual(c.progress(s, '2026-03-10')[0].items.map((x) => [x.habit.id, x.total, x.done]), [['j1', 1, true], ['j2', 1, false]]);
  c.addEntry(s, 'm', '2026-02-09', 1);
  assert.deepEqual(now(), ['1/2', '1/1', '1/1']);
  add('vitres', { period: 'quarter' }); // avec les mensuelles, mais sur 90 jours
  c.addEntry(s, 'vitres', '2025-12-10', 1);
  assert.equal(now()[2], '1/2');
  c.addEntry(s, 'vitres', '2025-12-11', 1);
  assert.equal(now()[2], '2/2');
});

test('accueil : qui a fait quoi, habitudes communes seulement', () => {
  const s = c.emptyState();
  const add = (id, o) => c.put(s, 'habits', habit({ id, recurring: true, shared: true, step: 1, ...o }));
  add('cuisine', { effort: 5 }); add('marche', { step: 10, effort: 3 }); add('perso', { shared: false }); add('lecture', { recurring: false });
  for (const id of ['cuisine', 'perso', 'lecture']) c.addEntry(s, id, '2026-03-10', 1);
  c.addEntry(s, 'cuisine', '2026-03-03', 1); // hors des 7 jours
  s.shared.members = [{ id: 'u2', name: 'Anne' }];
  s.shared.totals = [['cuisine', 2], ['marche', 20], ['lecture', 5]].map(([habitId, total]) => ({ habitId, userId: 'u2', day: '2026-03-04', total }));
  assert.deepEqual(c.shares(s, 'Zoé', '2026-03-04', '2026-03-10').map(({ id, challenges, extras, ...p }) => ({ ...p, habits: Object.fromEntries(p.habits) })), [
    { name: 'Anne', count: 4, points: 16, habits: { cuisine: 2, marche: 2 } }, { name: 'Zoé', count: 1, points: 5, habits: { cuisine: 1 } }]);
  const effort = (x) => c.normalize({ habits: { h: { ...s.habits.cuisine, id: 'h', effort: x } } }).habits.h.effort;
  assert.deepEqual([effort(8), effort(undefined), effort(4)], [8, 1, 1]);
});

test('repas : créneaux, modification, plats proposés', () => {
  const at = (day, hour) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00`);
  const show = (list) => list.map((x) => `${x.day.slice(8)} ${x.slot}`);
  assert.deepEqual(show(c.slots(3, false, at('2026-03-10', 20))), ['10 soir', '11 soir', '12 soir']);
  assert.deepEqual(show(c.slots(3, false, at('2026-03-10', 21))), ['11 soir', '12 soir', '13 soir']);
  assert.deepEqual(show(c.slots(2, true, at('2026-03-10', 20))), ['09 soir', '08 soir']);
  assert.deepEqual(show(c.slots(2, true, at('2026-03-10', 21))), ['10 soir', '09 soir']);

  const s = c.emptyState();
  const lundi = { day: '2026-03-09', slot: 'soir' }, mardi = { day: '2026-03-10', slot: 'soir' };
  c.setMeal(s, { ...lundi, text: 'Pâtes', who: ['me'], out: false });
  c.setMeal(s, { ...mardi, text: 'Soupe', who: [], out: true });
  c.setMeal(s, { ...lundi, text: 'pâtes', who: ['me'], out: false }); // même soir : remplacé
  assert.equal(Object.keys(s.meals).length, 2);
  c.setMeal(s, { ...mardi, text: 'pâtes', who: ['me'], out: false }, c.mealAt(s, lundi)); // déplacé sur un soir rempli
  assert.deepEqual([c.mealAt(s, lundi), c.mealAt(s, mardi).text, c.mealsBySlot(s).size], [null, 'pâtes', 1]);
  c.setMeal(s, { ...lundi, text: 'Riz', who: [], out: false });
  c.setMeal(s, { day: '2026-03-08', slot: 'soir', text: 'Pâtes', who: [], out: false });
  assert.deepEqual(c.dishes(s), ['pâtes', 'Riz']);
  c.removeMeal(s, mardi);
  assert.equal(c.mealAt(s, mardi), null);
  assert.deepEqual(c.normalize(JSON.parse(JSON.stringify(s))).meals, s.meals);
  assert.deepEqual(c.normalize({ meals: [{ id: 'm', updatedAt: 1, day: '2026-03-09', slot: 'midi', text: 'x' }] }).meals, {});
});

test('repas mangés : cochent « Préparer le repas » sans compter deux fois', () => {
  const s = c.emptyState();
  s.me = 'moi';
  s.shared.members = [{ id: 'elle', name: 'Elle' }];
  const h = c.put(s, 'habits', c.normalize({ habits: [habit({ id: 'r', name: 'préparer le repas', recurring: true, shared: true, updatedAt: 1 })] }).habits.r);
  assert.equal(h.meals, true);
  const d = (n) => c.addDays(c.dayKey(), n);
  const meal = (n, who, out = false) => c.setMeal(s, { day: d(n), slot: 'soir', text: 'x', who, out });
  meal(-1, ['me', 'elle']); meal(-2, [], true); meal(1, ['me']); meal(-3, ['parti']);
  const mine = () => c.dayTotals(s, 'r');
  assert.deepEqual([...mine()], [[d(-1), 1]], 'ni à venir, ni au restaurant');
  assert.deepEqual([...c.memberTotals(s, s.habits.r)[0].totals], [[d(-1), 1]]);
  const log = () => c.habitLog(s, s.habits.r).filter((e) => e.mine).map((e) => [!!e.id, e.value]);
  assert.deepEqual(log(), [[false, 1]]);
  c.addEntry(s, 'r', d(-1), 1);
  assert.deepEqual([mine().get(d(-1)), log()], [1, [[true, 1]]]);
  c.addEntry(s, 'r', d(-1), 1);
  assert.equal(mine().get(d(-1)), 2);
  assert.deepEqual(c.shares(s, 'Moi', d(-6), d(0)).map((p) => [p.name, p.count]), [['Elle', 1], ['Moi', 2]]);
});

test('catégories : rangement automatique, modification, suppression', () => {
  const s = c.emptyState();
  const names = () => c.categories(s).map((x) => x.name);
  const of = (name, o) => c.categoryOf(habit({ name, recurring: true, ...o }), c.categories(s));
  assert.deepEqual(names(), ['Cuisine', 'Lessive', 'Sols', 'Sanitaires', 'Perso', 'Autres']);
  assert.deepEqual(['Plier le linge', 'Façades de la cuisine', 'Nettoyer le lave-vaisselle', 'Serpillière en haut', 'Laver les toilettes du bas', 'Sortir les poubelles'].map((n) => of(n)),
    ['lessive', 'cuisine', 'cuisine', 'sols', 'sanitaires', 'autres']);
  assert.deepEqual([of('Lecture', { recurring: false }), of('Plier le linge', { category: 'sols' }), of('x', { category: 'inconnue' })], ['perso', 'sols', 'autres']);

  c.saveCategory(s, 'jardin', { name: 'Jardin', emoji: '🪴' });
  c.saveCategory(s, 'sols', { name: 'Ménage' });
  c.moveCategory(s, 'jardin', -1);
  c.moveCategory(s, 'cuisine', -1); // déjà la première
  c.moveCategory(s, 'jardin', 1); c.moveCategory(s, 'jardin', 1); // « Autres » reste la dernière
  assert.deepEqual(names(), ['Cuisine', 'Lessive', 'Ménage', 'Sanitaires', 'Perso', 'Jardin', 'Autres']);
  c.saveCategory(s, 'lessive', { gone: true });
  assert.deepEqual([names().includes('Lessive'), of('Plier le linge')], [false, 'autres']);
  assert.deepEqual(c.normalize(JSON.parse(JSON.stringify(s))).categories, s.categories);
  // Deux téléphones changent la même : la plus récente compte, sans doublon.
  s.shared.categories.z = { id: 'z', key: 'sols', name: 'Balai', emoji: '', order: 2, gone: false, updatedAt: Date.now() + 1000, ownerId: 'elle' };
  assert.deepEqual(names().filter((n) => ['Sols', 'Ménage', 'Balai'].includes(n)), ['Balai']);
});

test('repas : j’aime de chacun, plats à refaire', () => {
  const s = c.emptyState();
  s.me = 'moi';
  s.shared.members = [{ id: 'elle', name: 'Elle' }];
  const d = (n) => c.addDays(c.dayKey(), n);
  const meal = (n, text) => c.setMeal(s, { day: d(n), slot: 'soir', text, who: [], out: false });
  const hers = (dish, on = true, updatedAt = 1, ownerId = 'elle') => { const id = dish + updatedAt + ownerId; s.shared.likes[id] = { id, dish, on, updatedAt, ownerId }; };
  meal(-60, 'Lasagnes'); meal(-30, 'Curry'); meal(-90, 'Soupe'); meal(-29, 'Riz'); meal(-70, 'Pizza'); meal(-80, 'Tarte'); meal(2, 'pizza');
  for (const t of ['Lasagnes', 'Riz', 'Pizza', 'Curry', 'Jamais mangé']) c.like(s, t, true);
  c.like(s, ' curry ', false); c.like(s, 'CURRY', true); // un seul « j'aime » par plat
  assert.equal(Object.values(s.likes).filter((x) => x.dish === 'curry').length, 1);
  hers('curry'); hers('tarte'); hers('soupe'); hers('soupe', false, 2); hers('soupe', true, 3, 'parti');
  assert.deepEqual(c.likers(s).get('curry'), ['me', 'elle']);
  assert.deepEqual(c.toRedo(s).map((x) => [x.text, x.who.length]), [['Curry', 2], ['Tarte', 1], ['Lasagnes', 1]]);
  c.like(s, 'Lasagnes', false);
  assert.equal(c.toRedo(s).length, 2);
  assert.deepEqual(c.normalize(JSON.parse(JSON.stringify(s))).likes, s.likes);
});

test('défis : étapes, points dans le curseur, couple actuel seulement', () => {
  const s = c.emptyState();
  s.me = 'moi';
  s.shared.members = [{ id: 'elle', name: 'Elle' }];
  const today = c.dayKey();
  const visible = () => c.openChallenges(s, today).map((x) => [x.text, x.mine]);
  const { id } = c.launch(s, { text: 'Linge', until: today, max: 5 });
  const hers = (n, o) => { s.shared.challenges[n] = { id: n, text: n, from: 'elle', to: 'moi', until: today, max: 8, step: 'sent', points: 0, ratedDay: null, shared: true, deleted: false, updatedAt: 1, ownerId: 'elle', ...o }; };
  hers('a'); hers('perime', { until: c.addDays(today, -1) }); hers('ancien', { from: 'parti' });
  assert.deepEqual(visible().sort(), [['Linge', true], ['a', false]]);
  const score = (from = c.addDays(today, -6)) => c.shares(s, 'Moi', from, today).map((p) => [p.name, p.count, p.points]);
  c.editChallenge(s, id, { step: 'done', points: 4 });
  assert.deepEqual(score(), [['Elle', 0, 0], ['Moi', 0, 0]], 'rien avant la note');
  c.editChallenge(s, id, { step: 'rated', points: 4, ratedDay: today });
  c.editChallenge(s, 'a', { step: 'seen', points: 7, ratedDay: c.addDays(today, -6) });
  assert.deepEqual(score(), [['Elle', 1, 4], ['Moi', 1, 7]]);
  assert.deepEqual(score(c.addDays(today, -5)), [['Elle', 1, 4], ['Moi', 0, 0]]);
  assert.deepEqual(visible(), []);
  const kept = c.normalize(JSON.parse(JSON.stringify(s))).challenges;
  assert.deepEqual(kept, s.challenges);
  assert.equal(c.normalize({ challenges: [{ ...kept[id], points: 50, max: 100 }] }).challenges[id].points, 8);
  assert.deepEqual(c.normalize({ challenges: [{ ...kept[id], step: 'toString' }] }).challenges, {});
});

test('soirs : minuit à Paris, été comme hiver', () => {
  const at = (iso) => Date.parse(iso);
  assert.deepEqual(['2026-12-23T22:59:59Z', '2026-12-23T23:00:00Z', '2026-07-01T21:59:59Z', '2026-07-01T22:00:00Z'].map((x) => lastEvening(at(x))),
    ['2026-12-22', '2026-12-23', '2026-06-30', '2026-07-01']);
  const next = (x) => new Date(nextEvening(at(x))).toISOString().slice(0, 16);
  assert.deepEqual(['2026-12-23T12:34:00Z', '2026-12-23T23:00:00Z', '2026-10-24T22:00:01Z', '2026-03-28T23:00:01Z'].map(next),
    ['2026-12-23T23:00', '2026-12-24T23:00', '2026-10-25T23:00', '2026-03-29T22:00'], 'changements d’heure compris');
});

test('courbe : corriger un jour passé ajuste les 7 soirs qui le comptent', () => {
  const s = { ...c.emptyState(), me: 'moi' };
  s.shared.members = [{ id: 'elle', name: 'Elle' }];
  c.put(s, 'habits', habit({ id: 'h', recurring: true, shared: true, step: 1, effort: 3 }));
  // 50 points venaient d'une tâche supprimée depuis : ils restent
  const saved = Array.from({ length: 12 }, (_, i) => c.addDays('2026-03-01', i)).flatMap((day) => [{ day, user_id: 'moi', points: 50 }, { day, user_id: 'elle', points: 4 }]);
  const before = structuredClone(s);
  const e = c.addEntry(s, 'h', '2026-03-03', 1);
  const out = correctEvenings(before, s, ['2026-03-03'], saved);
  assert.deepEqual(out, Array.from({ length: 7 }, (_, i) => ({ day: c.addDays('2026-03-03', i), user_id: 'moi', points: 53 })));
  const after = structuredClone(s); c.removeEntry(after, e.id);
  assert.deepEqual(correctEvenings(s, after, ['2026-03-03'], out).map((x) => x.points), Array(7).fill(50), 'aller-retour');
  assert.deepEqual(correctEvenings(s, s, ['2026-03-03'], saved), []);
});

test('courbe : soirs passés recalculés, puis un par soir, et l’état actuel', () => {
  const s = c.emptyState();
  s.me = 'moi';
  s.shared.members = [{ id: 'elle', name: 'Elle' }];
  c.put(s, 'habits', habit({ id: 'h', recurring: true, shared: true, step: 1, effort: 3 }));
  c.addEntry(s, 'h', '2026-03-01', 1);
  s.shared.totals = [{ habitId: 'h', userId: 'elle', day: '2026-03-03', total: 3 }];
  const show = (list) => list.map((x) => [x.day.slice(8), Object.fromEntries(x.points)]);
  const all = missingEvenings(s, null, '2026-03-10');
  assert.deepEqual([all.length, show(all)[0], show(all)[2], show(all)[7], show(all)[9]],
    [10, ['01', { elle: 0, moi: 3 }], ['03', { elle: 9, moi: 3 }], ['08', { elle: 9, moi: 0 }], ['10', { elle: 0, moi: 0 }]]);
  assert.deepEqual(missingEvenings(s, '2026-03-08', '2026-03-10').map((x) => x.day), ['2026-03-09', '2026-03-10']);
  assert.deepEqual([missingEvenings(s, '2026-03-10', '2026-03-10'), missingEvenings(c.emptyState(), null, '2026-03-10')], [[], []]);
  s.shared.evenings = all.flatMap((x) => x.points.map(([userId, points]) => ({ day: x.day, userId, points })));
  s.shared.evenings.push({ day: '2026-03-09', userId: 'parti', points: 5 }, { day: '2025-12-01', userId: 'moi', points: 5 }, { day: '2025-12-01', userId: 'elle', points: 5 });
  const curve = c.evolution(s, c.shares(s, 'Moi', '2026-03-05', '2026-03-11'), '2026-03-11');
  assert.deepEqual([curve.length, curve[0].share, curve[2].share, curve[7].share, curve.at(-1)], [11, 0, 0.75, 1, { day: '2026-03-11', points: [0, 0], share: 0.5 }]);
});

test('tâche commune quotidienne : une fois chacun', () => {
  const s = c.emptyState();
  s.me = 'moi';
  s.shared.members = [{ id: 'elle', name: 'Elle' }];
  const day = '2026-03-10';
  const h = c.put(s, 'habits', habit({ id: 'h', recurring: true, shared: true, goal: 1, effort: 3 }));
  s.shared.totals = [{ habitId: 'h', userId: 'elle', day, total: 1 }];
  assert.deepEqual([c.myPartDone(s, h, day), c.mayNote(s, h, day, 1)], [false, true], 'faite par elle, encore possible pour moi');
  c.addEntry(s, 'h', day, 1);
  assert.deepEqual([c.myPartDone(s, h, day), c.mayNote(s, h, day, 1), c.mayNote(s, h, '2026-03-09', 1)], [true, false, true]);
  assert.deepEqual(c.shares(s, 'Moi', day, day).map((p) => p.points), [3, 3]);
  const may = (o) => c.mayNote(s, { ...h, ...o }, day, 1);
  assert.deepEqual([may({ goal: 2 }), may({ period: 'week' }), may({ shared: false }), may({ goal: null })], [true, true, true, true]);
});

test('filtre : accents, majuscules, plusieurs mots', () => {
  const found = (q) => ['Étendre une lessive', 'Faire une lessive', 'Laver les toilettes du haut', 'Sœur'].filter((n) => c.matches(n, q)).length;
  assert.deepEqual(['etendre', 'LESSIVE', 'lessive faire', 'haut  toil ', 'soeur', 'rien', ''].map(found), [1, 2, 1, 1, 1, 0, 4]);
});

test('mois suivants : fin de mois et changement d’année', () => {
  assert.deepEqual([['2026-12-23', 1], ['2026-12-23', 3], ['2027-01-31', 1], ['2027-11-30', 3]].map(([d, n]) => c.addMonths(d, n)),
    ['2027-01-23', '2027-03-23', '2027-02-28', '2028-02-29']);
});

test('notifications : heure de Paris, changements d’heure compris', () => {
  const next = (now, time) => new Date(nextTime(Date.parse(now), time)).toISOString().slice(0, 16);
  assert.deepEqual([next('2026-12-24T06:59:00Z', '08:00'), next('2026-12-24T07:00:00Z', '08:00'), next('2026-07-01T05:00:00Z', '21:30'),
    next('2026-03-28T12:00:00Z', '08:00'), next('2026-10-24T12:00:00Z', '08:00'), next('2026-03-28T12:00:00Z', '02:30')],
  ['2026-12-24T07:00', '2026-12-25T07:00', '2026-07-01T19:30', '2026-03-29T06:00', '2026-10-25T07:00', '2026-03-29T01:30']);
});

test('notifications : chiffrement conforme à l’exemple officiel (RFC 8291)', async () => {
  const pub = decode64('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', x: encode64(pub.slice(1, 33)), y: encode64(pub.slice(33)), ext: true };
  const key = (k, use) => crypto.subtle.importKey('jwk', k, { name: 'ECDH', namedCurve: 'P-256' }, true, use);
  const pair = { publicKey: await key(jwk, []), privateKey: await key({ ...jwk, d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, ['deriveBits']) };
  const out = await encrypt('When I grow up, I want to be a watermelon',
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    { pair, salt: decode64('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(encode64(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('notifications : textes et adresses acceptées', () => {
  const say = (a, b) => { const m = cursorMessage([{ name: 'Anne', points: a }, { name: 'Zoé', points: b }]); return `${m.title} | ${m.body}`; };
  assert.deepEqual([say(34, 29), say(5, 5), say(0, 0), say(1, 9), say(6, 4)], [
    'Curseur : 54-46 | Anne 34 points, Zoé 29. Presque 50-50, belle équipe ! 💪', 'Curseur : 50-50 | Anne 5 points, Zoé 5. Pile 50-50, bravo à vous deux ! 🎉',
    'Curseur : 50-50 | Pas encore de points sur 7 jours. Demain est un autre jour 🙂', 'Curseur : 10-90 | Anne 1 point, Zoé 9. Grosse semaine pour Zoé, merci 💛',
    'Curseur : 60-40 | Anne 6 points, Zoé 4. Vous êtes tout près de l’équilibre 🙂']);
  assert.deepEqual(urgentMessages([{ id: 'a', text: 'Plombier', urgent: true }, { id: 'b', text: 'Livre', urgent: false }]).map((m) => m.body), ['Plombier']);
  assert.deepEqual(['https://web.push.apple.com/abc', 'https://web.push.apple.com.pirate.fr/x', 'http://web.push.apple.com/x', 'https://127.0.0.1/x', 'https://web.push.apple.com:8443/x', 'x'].map((u) => goodEndpoint(u)),
    [true, false, false, false, false, false]);
});

test('flamme : 80 % à deux, jokers du mois, jour en cours', () => {
  const s = c.emptyState();
  s.me = 'moi';
  s.shared.members = [{ id: 'elle', name: 'Elle' }];
  const ids = ['a', 'b', 'd', 'e', 'f'];
  for (const id of ids) c.put(s, 'habits', habit({ id, goal: 1, recurring: true, shared: true, createdDay: '2026-01-25' }));
  c.put(s, 'habits', habit({ id: 'perso', goal: 1, recurring: true, createdDay: '2026-01-25' }));
  const full = (day, n = 4) => { c.addEntry(s, 'a', day, 1); for (const habitId of ids.slice(1, n)) s.shared.totals.push({ habitId, userId: 'elle', day, total: 1 }); };
  const look = (today) => { const f = c.flame(s, today); return [f.count, f.record, f.jokers]; };
  assert.deepEqual(look('2026-01-25'), [0, 0, 2]);
  for (const d of ['25', '26', '27']) full(`2026-01-${d}`);
  full('2026-01-28', 3); // 3 sur 5 : manqué, joker
  assert.deepEqual(look('2026-01-28'), [3, 3, 2], 'le jour en cours n’éteint rien');
  assert.deepEqual([c.flame(s, '2026-01-28').done, c.flame(s, '2026-01-28').need], [3, 4]);
  full('2026-01-29');
  assert.deepEqual(look('2026-01-30'), [4, 4, 1]);
  full('2026-02-01'); // le 30 joker, le 31 n'en a plus : éteinte, puis jokers neufs en février
  assert.deepEqual(look('2026-02-01'), [1, 4, 2]);
  assert.deepEqual(['28', '30', '31'].map((d) => c.flame(s, '2026-02-01').days.get(`2026-01-${d}`)), ['joker', 'joker', 'missed']);
  full('2026-01-31'); // noté en retard : rallumée
  assert.deepEqual(look('2026-02-01'), [6, 6, 2]);
  assert.deepEqual([c.flame(c.emptyState(), '2026-02-01').count, c.flame(c.emptyState(), '2026-02-01').need], [0, 0]);
});

test('série 50-50 : entre 40 et 60, soirs vides ignorés', () => {
  const s = c.emptyState();
  s.me = 'moi';
  const people = [{ id: 'elle', points: 0 }, { id: null, points: 0 }];
  const evenings = (...list) => { s.shared.evenings = list.flatMap(([a, b], i) => [['elle', a], ['moi', b]].map(([userId, points]) => ({ day: c.addDays('2026-03-01', i), userId, points }))); };
  const look = () => { const x = c.balanceStreak(s, people, '2026-03-31'); return [x.count, x.record]; };
  evenings([5, 5], [6, 4], [4, 6], [7, 3], [5, 5], [0, 0], [9, 9]);
  assert.deepEqual(look(), [2, 3]);
  evenings([5, 5], [61, 39]);
  assert.deepEqual(look(), [0, 1]);
  evenings();
  assert.deepEqual(look(), [0, 0]);
});

test('jours depuis la dernière fois', () => {
  const totals = T({ '2026-03-01': 1, '2026-03-05': 2, '2026-03-07': 0, '2026-03-20': 1 });
  assert.deepEqual(['2026-02-28', '2026-03-01', '2026-03-04', '2026-03-08', '2026-03-20'].map((d) => c.daysSince(totals, d)), [null, 0, 3, 3, 0]);
});

test('pas nécessaire : statut, période, retard, séries, anneaux et flamme', () => {
  const s = c.emptyState();
  s.me = 'moi';
  s.shared.members = [{ id: 'elle', name: 'Elle' }];
  const make = (id, period = 'day') => { c.put(s, 'habits', habit({ id, goal: 1, period, recurring: true, shared: true, createdDay: '2026-03-02' })); return s.habits[id]; };
  const [a, b, w] = [make('a'), make('b'), make('w', 'week')];
  const look = (x, day, today = day) => c.status(x, c.countedTotals(s, x), day, today, c.skipsOf(s, x));
  for (const d of ['02', '03']) for (const id of ['a', 'b']) c.addEntry(s, id, `2026-03-${d}`, 1);
  c.addEntry(s, 'a', '2026-03-04', 1);
  assert.equal(look(b, '2026-03-04'), 'todo');
  c.skip(s, b, '2026-03-04', true);
  assert.deepEqual([look(b, '2026-03-04'), look(b, '2026-03-04', '2026-03-05'), look(b, '2026-03-05')], ['skip', 'skip', 'todo'], 'pas de retard le lendemain');
  const f = c.flame(s, '2026-03-04');
  assert.deepEqual([f.count, f.done, f.need, f.skipped], [3, 1, 1, 1]);
  assert.equal(c.streak(b, c.countedTotals(s, b), '2026-03-05', c.skipsOf(s, b)), 2);
  assert.deepEqual(c.progress(s, '2026-03-04').map((x) => [x.done, x.total])[0], [1, 1]);
  // toute la semaine, quel que soit le jour ; un seul élément par période
  c.skip(s, w, '2026-03-05', true);
  assert.deepEqual([look(w, '2026-03-03'), look(w, '2026-03-08'), look(w, '2026-03-09')], ['skip', 'skip', 'todo']);
  c.skip(s, w, '2026-03-07', false);
  assert.equal(look(w, '2026-03-08'), 'todo');
  assert.equal(Object.values(s.skips).length, 2);
  // l'autre l'a annulée : je peux la remettre, sans en devenir propriétaire
  s.shared.skips.x = { id: 'x', habitId: 'a', period: 'day', day: '2026-03-06', on: true, shared: true, deleted: false, updatedAt: 1, ownerId: 'elle' };
  assert.equal(look(a, '2026-03-06'), 'skip');
  c.skip(s, a, '2026-03-06', false);
  assert.deepEqual([look(a, '2026-03-06'), s.skips.x.ownerId], ['late', 'elle']);
  // la faire quand même
  c.addEntry(s, 'b', '2026-03-04', 1);
  assert.equal(look(b, '2026-03-04'), 'done');
  // tout annuler : jour neutre
  for (const x of [a, b]) c.skip(s, x, '2026-03-05', true);
  assert.deepEqual([c.flame(s, '2026-03-06').count, c.flame(s, '2026-03-06').jokers, c.flame(s, '2026-03-06').days.has('2026-03-05')], [3, 2, false]);
  assert.deepEqual(c.normalize(JSON.parse(JSON.stringify(s))).skips, s.skips);
});

test('pastille : anticipe l’échéance d’après les jours écoulés', () => {
  const at = (h, totals, n, skips) => c.due(h, totals, c.addDays('2026-03-04', n), new Set(skips));
  const series = (h, days, totals = T({ '2026-03-04': 1 })) => days.map((n) => at(h, totals, n)).join(' ');
  const make = (period, o) => habit({ goal: 1, period, createdDay: '2026-03-04', ...o });
  assert.equal(series(make('day'), [0, 1, 2]), 'ok soon late');
  assert.equal(series(make('week'), [0, 4, 5, 6, 20]), 'ok ok soon late late');
  assert.equal(series(make('month'), [20, 21, 25, 26]), 'ok soon soon late');
  assert.equal(series(make('quarter'), [62, 63, 76, 77]), 'ok soon soon late');
  assert.equal(series(make('week', { goal: 2 }), [2, 3, 4]), 'ok soon late');
  assert.equal(series(make('week'), [-1, 0, 5, 6], T({})), ' soon soon late', 'jamais faite');
  assert.equal(series(make('day'), [0, 1], T({})), 'soon late');
  assert.equal(at(make('day', { goal: 2 }), T({ '2026-03-04': 1 }), 0), 'soon', 'commencée');
  // pas nécessaire : semaine du 9 au 15, puis orange au retour ; faite quand même : verte
  const [w, week] = [make('week'), ['2026-03-09']];
  assert.deepEqual([4, 5, 11, 12, 17, 18].map((n) => at(w, T({ '2026-03-04': 1 }), n, week)), ['ok', 'skip', 'skip', 'soon', 'soon', 'late']);
  assert.equal(at(w, T({ '2026-03-04': 1, '2026-03-12': 1 }), 9, week), 'ok');
  assert.deepEqual([1, 2, 3].map((n) => at(make('day'), T({ '2026-03-04': 1 }), n, ['2026-03-05'])), ['skip', 'soon', 'late']);
});

test('modifier un élément commun l’emporte, même si l’horloge de l’autre est en avance', () => {
  const s = c.emptyState();
  s.me = 'moi';
  const ahead = Date.now() + 60000;
  const h = c.put(s, 'habits', habit({ goal: 1, recurring: true, shared: true, createdDay: '2026-03-01' }));
  s.shared.skips.x = { id: 'x', habitId: h.id, period: 'day', day: '2026-03-06', on: true, shared: true, deleted: false, updatedAt: ahead, ownerId: 'elle' };
  c.skip(s, h, '2026-03-06', false);
  assert.equal(s.skips.x.updatedAt, ahead + 1);
  assert.equal(c.skipsOf(s, h).size, 0);
});

test('statistiques d’une tâche : rythme, partage, suites', () => {
  const list = (...days) => new Map(days.map((d) => [`2026-${d}`, 1]));
  const w = habit({ goal: 1, period: 'week', recurring: true, createdDay: '2026-09-28' });
  const julie = list('09-28', '10-12', '10-18', '11-03', '11-15', '12-01', '12-08', '12-20'), thomas = list('10-04', '10-25', '11-10', '11-22', '12-13');
  const people = [{ name: 'Julie', totals: julie }, { name: 'Thomas', totals: thomas }];
  const x = c.habitStats(w, people, '2026-12-25');
  assert.deepEqual(x.gaps.map((g) => g.days), [6, 8, 6, 7, 9, 7, 5, 7, 9, 7, 5, 7]);
  assert.deepEqual([Math.round(x.average), x.gaps.filter((g) => g.ok).length, x.next, x.last], [7, 9, '2026-12-27', '2026-12-20']);
  assert.deepEqual(x.months.map((m) => m.counts), [[2, 2], [2, 2], [3, 1]]);
  assert.deepEqual([x.counts, x.weekdays, x.run], [[7, 5], [2, 4, 0, 0, 0, 0, 7], { who: 0, n: 2 }]);
  // une semaine pas nécessaire ne compte pas dans l'attente, et repousse l'échéance
  const y = c.habitStats(w, [{ name: 'Moi', totals: list('10-04', '10-18') }], '2026-10-20', new Set(['2026-10-05', '2026-10-19']));
  assert.deepEqual([y.gaps[0].days, y.gaps[0].ok, y.next], [7, true, '2026-11-02']);
  // quotidien : la journée en cours n'est pas manquée, un jour pas nécessaire est neutre
  const d = habit({ goal: 1, recurring: true, createdDay: '2026-12-14' });
  const z = c.habitStats(d, [{ name: 'Moi', totals: list('12-14', '12-15', '12-17', '12-18', '12-19', '12-21') }], '2026-12-22', new Set(['2026-12-20']));
  assert.deepEqual([z.done, z.of, z.row, z.best, z.weeks.map((k) => [k.done, k.of])], [6, 7, 4, 4, [[5, 6], [1, 1]]]);
  assert.equal(c.habitStats(d, [{ name: 'Moi', totals: new Map() }], '2026-12-22').last, null);
});

test('petit mot : envoyé, annulé, sans texte ignoré', () => {
  const s = { ...c.emptyState(), me: 'moi' };
  s.shared.members = [{ id: 'elle', name: 'Julie' }];
  const id = c.sendWord(s, 'Merci pour les courses ❤️');
  c.cancelWord(s, c.sendWord(s, 'oups'));
  assert.deepEqual(Object.values(s.thanks).filter((x) => !x.deleted).map((x) => [x.id, x.text, x.to]), [[id, 'Merci pour les courses ❤️', 'elle']]);
  assert.deepEqual(c.wordsReceived(s), [], 'pas les miens');
  const raw = JSON.parse(JSON.stringify(s));
  raw.thanks.vieux = { ...raw.thanks[id], id: 'vieux', text: undefined, emoji: '👏', habitId: 'a' };
  assert.deepEqual(c.normalize(raw).thanks, s.thanks);
});

test('midis et déplacement : échange sans rien écraser, points des midis', () => {
  const s = { ...c.emptyState(), me: 'moi' };
  s.shared.members = [{ id: 'elle', name: 'Julie' }];
  const at = (day, slot = 'soir') => ({ day, slot });
  const [d1, d2] = [c.addDays(c.dayKey(), 1), c.addDays(c.dayKey(), 2)];
  c.setMeal(s, { ...at(d1), text: 'Pâtes', who: ['me'], out: false });
  c.setMeal(s, { ...at(d2, 'dejeuner'), text: 'Soupe', who: ['elle'], out: false });
  const text = (x) => { const m = c.mealAt(s, x); return m && `${m.text} ${m.who}`; };
  c.moveMeal(s, at(d1), at(d2, 'dejeuner'));
  assert.deepEqual([text(at(d1)), text(at(d2, 'dejeuner'))], ['Soupe elle', 'Pâtes me']);
  c.moveMeal(s, at(d2, 'dejeuner'), at(d2));
  assert.deepEqual([text(at(d1)), text(at(d2, 'dejeuner')), text(at(d2))], ['Soupe elle', null, 'Pâtes me']);
  c.moveMeal(s, at(d2), at(d2)); c.moveMeal(s, at(c.addDays(d2, 1)), at(d1)); // sur place, ou place vide : rien
  assert.deepEqual([text(at(d1)), text(at(d2))], ['Soupe elle', 'Pâtes me']);
  assert.deepEqual(c.normalize(JSON.parse(JSON.stringify(s))).meals, s.meals);
  // hier : un midi et un soir préparés comptent deux fois
  const hier = c.addDays(c.dayKey(), -1);
  s.habits.r = habit({ id: 'r', name: 'Préparer le repas', meals: true, recurring: true, shared: true, effort: 3, createdDay: hier });
  c.setMeal(s, { ...at(hier), text: 'Riz', who: ['me'], out: false });
  c.setMeal(s, { ...at(hier, 'dejeuner'), text: 'Tarte', who: ['me'], out: false });
  c.setMeal(s, { ...at(c.addDays(hier, -3), 'dejeuner'), text: 'Vieux', who: [], out: false });
  assert.equal(c.shares(s, 'Moi', hier, hier).find((p) => !p.id).points, 6);
  assert.deepEqual(c.pastSlots(s, 2, new Date(`${c.dayKey()}T09:00`)).map((x) => c.mealAt(s, x)?.text ?? null), ['Riz', 'Tarte', null]);
});

test('ingrédients : j’ai, il manque, courses communes', () => {
  const s = { ...c.emptyState(), me: 'moi' };
  s.shared.members = [{ id: 'elle', name: 'Julie' }];
  const at = { day: c.addDays(c.dayKey(), 1), slot: 'soir' }, other = { ...at, slot: 'dejeuner' };
  const meal = () => c.mealAt(s, at), list = () => c.courses(s).map((x) => [x.name, x.dishes.join('+'), x.done]);
  const status = (n, m = meal()) => c.ingredientStatus(s, m, n);
  c.setMeal(s, { ...at, text: 'Gratin dauphinois', who: [], out: false });
  c.setMeal(s, { ...other, text: 'Quiche', who: [], out: false });
  assert.ok(c.ingredients(s, 'gratin  dauphinois').includes('Crème'));
  c.setIngredient(s, meal(), 'Lait', 'have'); c.setIngredient(s, meal(), 'Crème', 'missing'); c.setIngredient(s, c.mealAt(s, other), 'crèmes', 'missing');
  assert.deepEqual([status('Lait'), status('Crème'), status('Ail')], ['have', 'missing', null]);
  assert.deepEqual(list(), [['Crème', 'Gratin dauphinois+Quiche', false]]);
  c.setIngredient(s, meal(), 'Crème', 'have'); // encore utile pour l'autre plat
  assert.deepEqual([status('Crème'), list()], ['have', [['Crème', 'Quiche', false]]]);
  c.setIngredient(s, c.mealAt(s, other), 'Crème', null);
  assert.deepEqual(list(), []);
  c.setIngredient(s, meal(), 'Ail', 'missing'); c.checkItem(s, c.courses(s)[0], true);
  assert.deepEqual([status('Ail'), status('Ail', c.mealAt(s, other))], ['have', null], 'acheté');
  c.addItem(s, 'Café'); c.setIngredient(s, meal(), 'café', 'missing'); c.setIngredient(s, meal(), 'café', null);
  assert.deepEqual(list(), [['Café', '', false], ['Ail', 'Gratin dauphinois', true]], 'ajouté à la main : reste');
  const bought = c.courses(s).filter((x) => x.done);
  c.removeItems(s, bought); assert.equal(list().length, 1); c.restoreItems(s, bought); assert.equal(list().length, 2);
  // la même chose ajoutée hors ligne par l'autre : une seule ligne, cochée des deux côtés
  s.shared.courses.x = { ...Object.values(s.courses).find((x) => x.name === 'Café'), id: 'x', ownerId: 'elle', name: 'café' };
  assert.equal(list().length, 2); c.checkItem(s, c.courses(s).find((x) => x.key === 'cafe'), true); assert.ok(c.courses(s).every((x) => x.done));
  // plat inconnu, puis retenu ; changer de plat oublie « j'ai »
  assert.deepEqual(c.ingredients(s, 'Machin'), []); c.setIngredients(s, 'Machin', ['Truc', 'truc', 'Sel']); assert.deepEqual(c.ingredients(s, 'machin'), ['Truc', 'Sel']);
  c.setMeal(s, { ...at, text: 'Gratin dauphinois', who: ['me'], out: false }, meal()); assert.equal(status('Lait'), 'have');
  c.setMeal(s, { ...at, text: 'Pizza', who: [], out: false }, meal()); assert.equal(status('Lait'), null);
  const back = c.normalize(JSON.parse(JSON.stringify(s)));
  assert.deepEqual([back.courses, back.recipes, back.meals], [s.courses, s.recipes, s.meals]);
});

test('avancement d’un jour passé : mêmes tâches que la flamme', () => {
  const s = { ...c.emptyState(), me: 'moi' };
  const add = (id, o) => c.put(s, 'habits', habit({ id, goal: 1, direction: 'min', period: 'day', recurring: true, shared: true, createdDay: '2026-03-01', ...o }));
  for (const id of ['a', 'b', 'c', 'd', 'e']) add(id, {});
  add('perso', { shared: false }); add('nouvelle', { createdDay: '2026-03-05' });
  for (const id of ['a', 'b', 'c', 'd']) c.addEntry(s, id, '2026-03-03', 1);
  for (const id of ['a', 'b', 'c']) c.addEntry(s, id, '2026-03-04', 1);
  const day = (d, couple = true) => { const [g] = c.progress(s, d, c.countedTotals, couple); return [g.done, g.total]; };
  assert.deepEqual([day('2026-03-03'), day('2026-03-04'), day('2026-03-05'), day('2026-03-04', false)], [[4, 5], [3, 5], [0, 6], [3, 6]]);
  const f = c.flame(s, '2026-03-05');
  for (const d of ['2026-03-01', '2026-03-03', '2026-03-04']) assert.equal(f.days.get(d) === 'ok', day(d)[0] / day(d)[1] >= c.FLAME, d);
  assert.deepEqual([c.progressStart(s, '2026-03-05'), c.progressStart(s, '2028-03-05'), c.progressStart(c.emptyState(), '2026-03-05')], ['2026-03-01', c.addDays('2028-03-05', -399), '2026-03-05']);
});
