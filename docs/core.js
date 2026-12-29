// Logique pure (sans DOM ni réseau) : dates, totaux, objectifs, fusion.

export const PERIODS = { day: 'jour', week: 'semaine', month: 'mois', quarter: 'trimestre' };
import { basics, itemKey } from './recettes.js';

export const KINDS = ['habits', 'entries', 'anecdotes', 'reactions', 'todos', 'meals', 'categories', 'likes', 'challenges', 'skips', 'thanks', 'bonuses', 'courses', 'recipes'];
// Communs au couple : l'autre peut les modifier, sans en devenir propriétaire.
export const COMMON = ['todos', 'meals', 'categories', 'likes', 'challenges', 'skips', 'thanks', 'bonuses', 'courses', 'recipes'];
export const MAX_TEXT = 5000;
// À augmenter quand KINDS ou un champ partagé change : l'app redemande alors tout au serveur, au lieu de
// manquer ce qu'une ancienne version a reçu sans savoir le lire.
const SCHEMA = 16;

// `dirty` : éléments à envoyer (id -> updatedAt) ; `cursor` : dernière version reçue du serveur ;
// `shared` : ce que le foyer partage, en lecture seule ; `me` : identifiant de mon compte, ou null.
export const emptyShared = () => ({ stamp: '', ask: null, wipe: null, members: [], evenings: [], habits: {}, totals: [], anecdotes: {}, votes: [], todos: {}, meals: {}, categories: {}, likes: {}, challenges: {}, skips: {}, thanks: {}, bonuses: {}, courses: {}, recipes: {} });
export const emptyState = () => ({ schema: SCHEMA, habits: {}, entries: {}, anecdotes: {}, reactions: {}, todos: {}, meals: {}, categories: {}, likes: {}, challenges: {}, skips: {}, thanks: {}, bonuses: {}, courses: {}, recipes: {}, dirty: {}, cursor: 0, me: null, shared: emptyShared() });
export const newId = () =>
  globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
export const round = (n) => Math.round(n * 100) / 100;

// --- Dates : un jour est une chaîne locale "AAAA-MM-JJ" ---

const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function parseDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12); // midi : insensible aux changements d'heure
}
export function addDays(key, n) {
  const d = parseDay(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}
// Même jour, `n` mois plus tard ; le dernier du mois s'il n'existe pas (31 janvier -> 28 février).
export function addMonths(key, n) {
  const d = parseDay(key);
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0);
  return dayKey(new Date(last.getFullYear(), last.getMonth(), Math.min(d.getDate(), last.getDate())));
}
export const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);

export function periodStart(key, period) {
  if (period === 'week') return addDays(key, -((parseDay(key).getDay() + 6) % 7)); // lundi
  if (period === 'month') return key.slice(0, 8) + '01';
  if (period === 'quarter') return `${key.slice(0, 5)}${pad(Math.floor((Number(key.slice(5, 7)) - 1) / 3) * 3 + 1)}-01`;
  return key;
}
export function periodEnd(key, period) {
  const start = periodStart(key, period);
  if (period === 'week') return addDays(start, 6);
  if (period === 'month') return addDays(periodStart(addDays(start, 31), 'month'), -1);
  if (period === 'quarter') return addDays(periodStart(addDays(start, 95), 'quarter'), -1);
  return start;
}

// --- Lecture ---

export const liveHabits = (state, { archived = false } = {}) =>
  Object.values(state.habits)
    .filter((h) => !h.deleted && !!h.archived === archived)
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));

export const habitEntries = (state, habitId) =>
  Object.values(state.entries)
    .filter((e) => !e.deleted && e.habitId === habitId)
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.at - a.at));

export function dayTotals(state, habitId) {
  const totals = new Map();
  for (const e of Object.values(state.entries)) {
    if (!e.deleted && e.habitId === habitId) totals.set(e.day, (totals.get(e.day) ?? 0) + e.value);
  }
  return withMeals(state, findHabit(state, habitId), totals, 'me');
}

export function sumRange(totals, from, to) {
  let sum = 0;
  for (const [day, v] of totals) if (day >= from && day <= to) sum += v;
  return round(sum);
}

export const periodTotal = (habit, totals, day) =>
  sumRange(totals, periodStart(day, habit.period), periodEnd(day, habit.period));

export const goalMet = (habit, total) =>
  habit.goal == null ? null : habit.direction === 'max' ? total <= habit.goal : total >= habit.goal;

export const firstDay = (habit, totals) =>
  [...totals.keys()].reduce((a, b) => (b < a ? b : a), habit.createdDay);

// Jours écoulés, à `day`, depuis la dernière fois ; null si elle n'a encore jamais été faite.
export function daysSince(totals, day) {
  let last = '';
  for (const [d, v] of totals) if (v > 0 && d <= day && d > last) last = d;
  return last ? daysBetween(last, day) : null;
}

// Où en est l'objectif de la période qui contient `day` : 'done' (vert), 'todo' (orange), et en rouge
// 'late' (période précédente manquée, celle-ci pas encore faite), 'missed' (période finie sans l'avoir fait)
// ou 'over' (maximum dépassé). null sans objectif, ou avant la création de l'habitude.
// `skips` : les périodes où elle n'est pas nécessaire ('skip'), voir `skipsOf`.
export function status(habit, totals, day, today, skips = new Set()) {
  const first = firstDay(habit, totals);
  const end = periodEnd(day, habit.period);
  if (habit.goal == null || end < first) return null;
  if (goalMet(habit, periodTotal(habit, totals, day))) return 'done';
  if (habit.direction === 'max') return 'over';
  const start = periodStart(day, habit.period);
  if (skips.has(start)) return 'skip';
  if (end < today) return start >= first ? 'missed' : null; // créée en cours de période : pas de reproche
  const before = periodStart(addDays(start, -1), habit.period);
  return before >= first && !skips.has(before) && !goalMet(habit, periodTotal(habit, totals, before)) ? 'late' : 'todo';
}

// Périodes consécutives réussies. La période en cours ne casse une série « au moins »
// que lorsqu'elle est finie ; une série « au plus » ne la compte qu'une fois finie.
export function streak(habit, totals, today, skips = new Set()) {
  if (habit.goal == null) return null;
  const first = periodStart(firstDay(habit, totals), habit.period);
  let start = periodStart(today, habit.period);
  const met = goalMet(habit, periodTotal(habit, totals, start));
  if (habit.direction === 'max' && !met) return 0;
  let n = habit.direction !== 'max' && met ? 1 : 0;
  for (;;) {
    start = periodStart(addDays(start, -1), habit.period);
    if (start < first) return n;
    if (goalMet(habit, periodTotal(habit, totals, start))) n++;
    else if (!skips.has(start)) return n; // pas nécessaire : ni comptée, ni cassée
  }
}

export function stats(habit, totals, today, skips) {
  const tracked = Math.max(1, daysBetween(firstDay(habit, totals), today) + 1);
  const span = Math.min(30, tracked);
  const from = addDays(today, 1 - span);
  const total30 = sumRange(totals, from, today);
  const active = [...totals].filter(([d, v]) => v > 0 && d >= from && d <= today).length;
  const last = [...totals.keys()].filter((d) => d <= today).sort().pop() ?? null;
  return {
    span,
    total7: sumRange(totals, addDays(today, -6), today),
    total30,
    perDay: round(total30 / span),
    active,
    last,
    streak: streak(habit, totals, today, skips),
  };
}

export function history(habit, totals, today) {
  const count = habit.period === 'day' ? 14 : 12;
  const out = [];
  let start = periodStart(today, habit.period);
  for (let i = 0; i < count; i++) {
    out.unshift({ start, end: periodEnd(start, habit.period), total: periodTotal(habit, totals, start) });
    start = periodStart(addDays(start, -1), habit.period);
  }
  return out;
}

// --- Écriture : toute modification porte updatedAt, toute suppression laisse une trace ---

export function put(state, kind, item) {
  const prev = state[kind][item.id];
  // Toujours après la version que je vois, même si l'horloge de l'autre téléphone est en avance : sinon ma modification serait ignorée.
  const seen = Math.max(prev?.updatedAt ?? 0, state.shared[kind]?.[item.id]?.updatedAt ?? 0);
  const updatedAt = Math.max(Date.now(), seen + 1);
  state.dirty[item.id] = updatedAt;
  return (state[kind][item.id] = { ...prev, ...item, updatedAt });
}

export const addEntry = (state, habitId, day, value) =>
  put(state, 'entries', { id: newId(), habitId, day, value: round(value), at: Date.now() });

export function removeEntry(state, id) {
  put(state, 'entries', { id, deleted: true });
}
export function removeHabit(state, id) {
  put(state, 'habits', { id, deleted: true });
  for (const e of Object.values(state.entries)) if (e.habitId === id && !e.deleted) removeEntry(state, e.id);
}

// Fusion élément par élément : la version la plus récente gagne.
// `send` : les éléments venus de `b` restent à envoyer au serveur.
export function merge(a, b, { send = false } = {}) {
  const out = { ...a, dirty: { ...a.dirty } };
  for (const kind of KINDS) {
    out[kind] = { ...a[kind] };
    for (const [id, item] of Object.entries(b[kind])) {
      const mine = out[kind][id];
      if (mine && item.updatedAt <= mine.updatedAt) continue;
      out[kind][id] = item;
      if (send || b.dirty?.[id]) out.dirty[id] = item.updatedAt;
      else delete out.dirty[id];
    }
  }
  return out;
}

// Tâche de la maison : récurrente et partagée, faite pour tout le monde dès que l'un la fait.
// Une tâche commune peut être faite par chacun : l'objectif vaut pour chaque personne, et suffit une fois pour le couple.
export const myPartDone = (state, habit, day) => goalMet(habit, periodTotal(habit, dayTotals(state, habit.id), day));
// Une tâche commune quotidienne : une fois chacun par jour (ou l'objectif, s'il est plus grand), pas plus.
export const mayNote = (state, habit, day, value) => !isCommon(habit) || habit.period !== 'day' || habit.goal == null || habit.direction === 'max'
  || round((dayTotals(state, habit.id).get(day) ?? 0) + value) <= Math.max(habit.goal, habit.step);
export const isCommon = (habit) => habit.recurring && !!(habit.ownerId || habit.shared);

// Les totaux par jour qui comptent pour l'objectif : les miens, plus ceux du foyer si elle est commune.
export function countedTotals(state, habit) {
  const totals = dayTotals(state, habit.id);
  if (!isCommon(habit)) return totals;
  for (const m of memberTotals(state, habit)) {
    for (const [day, v] of m.totals) totals.set(day, round((totals.get(day) ?? 0) + v));
  }
  return totals;
}

// --- Anecdotes ---

export const addAnecdote = (state, text, shared) =>
  put(state, 'anecdotes', { id: newId(), text, shared, day: dayKey(), at: Date.now(), deleted: false });

// Le texte est effacé pour de bon, y compris sur le serveur ; seule reste la trace de suppression.
export function removeAnecdote(state, id) {
  put(state, 'anecdotes', { id, deleted: true, text: '' });
}

const reactionsTo = (state, anecdoteId) =>
  Object.values(state.reactions).filter((x) => !x.deleted && x.anecdoteId === anecdoteId);

// Mon vote, ou mon choix de ne plus voir l'anecdote d'un autre membre.
export function react(state, anecdoteId, { vote, hidden = false }) {
  const mine = reactionsTo(state, anecdoteId);
  if (!mine.length) put(state, 'reactions', { id: newId(), anecdoteId, vote, hidden, deleted: false });
  // Deux appareils hors ligne ont pu créer chacun la leur : toutes sont mises d'accord.
  for (const x of mine) if (x.vote !== vote || x.hidden !== hidden) put(state, 'reactions', { id: x.id, vote, hidden });
}

// Les miennes et celles que le foyer partage, de la plus récente à la plus ancienne.
export function visibleAnecdotes(state) {
  const names = new Map(state.shared.members.map((m) => [m.id, m.name]));
  return [
    ...Object.values(state.anecdotes).filter((a) => !a.deleted).map((a) => ({ ...a, mine: true })),
    ...Object.values(state.shared.anecdotes).map((a) => ({ ...a, mine: false, author: names.get(a.ownerId) ?? 'Votre partenaire' })),
  ].map((a) => {
    const reactions = reactionsTo(state, a.id);
    const others = state.shared.votes.filter((v) => v.anecdoteId === a.id);
    const voted = reactions.some((x) => x.vote);
    return { ...a, voted, hidden: reactions.some((x) => x.hidden), votes: others.length + (voted ? 1 : 0) };
  }).filter((a) => a.mine || !a.hidden).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
}

export const lastWeek = (anecdotes, today) =>
  anecdotes.filter((a) => a.day >= addDays(today, -6) && a.day <= addDays(today, 1));

// --- Tâches : une tâche partagée est commune, chaque membre peut la modifier ou la supprimer ---

export const addTodo = (state, text, shared, urgent = false) =>
  put(state, 'todos', { id: newId(), text, shared, urgent, day: dayKey(), at: Date.now(), deleted: false });

const newest = (a, b) => (!a || (b && b.updatedAt > a.updatedAt) ? b : a);

// Modifie un élément commun (tâche ou repas), même créé par l'autre.
function editCommon(state, kind, id, changes) {
  const base = newest(state[kind][id], state.shared[kind][id]);
  if (!base) return;
  state[kind][id] = base;
  put(state, kind, { id, ...changes });
}
export const editTodo = (state, id, changes) => editCommon(state, 'todos', id, changes);

// Supprime la tâche et renvoie de quoi annuler, même si la suppression est déjà partie au serveur.
export function removeTodo(state, id) {
  const before = newest(state.todos[id], state.shared.todos[id]);
  if (!before) return () => {};
  editTodo(state, id, { deleted: true, text: '' });
  const { updatedAt } = state.todos[id];
  return (current) => {
    current.todos[id] = newest(current.todos[id], { ...before, updatedAt });
    put(current, 'todos', { ...before, deleted: false });
  };
}

export function visibleTodos(state) {
  const names = new Map(state.shared.members.map((m) => [m.id, m.name]));
  return [...new Set([...Object.keys(state.todos), ...Object.keys(state.shared.todos)])]
    .map((id) => newest(state.todos[id], state.shared.todos[id]))
    .filter((t) => !t.deleted)
    .map((t) => ({ ...t, mine: !t.ownerId, author: names.get(t.ownerId) ?? 'Votre partenaire' }))
    .sort((a, b) => b.urgent - a.urgent || b.at - a.at || (a.id < b.id ? -1 : 1));
}

// Filtre : tous les mots tapés doivent être dans le nom, sans tenir compte des accents ni des majuscules.
const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/œ/g, 'oe').replace(/’/g, "'");
export function matches(name, query) {
  const text = plain(name);
  return plain(query).split(/\s+/).every((word) => text.includes(word));
}

// --- Catégories d'habitudes : communes au couple ---
// Celles de départ ne sont pas enregistrées ; ce qu'on en change l'est, avec la même `key`.
// Ainsi, deux téléphones partent de la même liste sans créer de doublons.

export const OTHER = 'autres'; // reçoit les habitudes sans catégorie : toujours là, toujours la dernière
export const PERSONAL = 'perso';
export const ALL = 'tous'; // pas une vraie catégorie : toutes les habitudes
const FIRST_CATEGORIES = [
  ['cuisine', '🍳', 'Cuisine'], ['lessive', '🧺', 'Lessive'], ['sols', '🧹', 'Sols'], ['sanitaires', '🚿', 'Sanitaires'],
  [PERSONAL, '🌱', 'Perso'], [OTHER, '🏡', 'Autres'],
].map(([key, emoji, name], order) => ({ key, emoji, name, order, gone: false }));

function allCategories(state) {
  const out = new Map(FIRST_CATEGORIES.map((x) => [x.key, x]));
  for (const id of new Set([...Object.keys(state.categories), ...Object.keys(state.shared.categories)])) {
    const x = newest(state.categories[id], state.shared.categories[id]);
    if (!x.deleted && !(out.get(x.key)?.updatedAt >= x.updatedAt)) out.set(x.key, x);
  }
  return out;
}
export const categories = (state) => [...allCategories(state).values()].filter((x) => !x.gone || x.key === OTHER)
  .sort((a, b) => (a.key === OTHER) - (b.key === OTHER) || a.order - b.order || (a.key < b.key ? -1 : 1));

const GUESSES = [
  ['lessive', /lessive|linge|repass/], ['cuisine', /cuisine|repas|surface|four|micro-?onde|vaisselle|frigo/],
  ['sols', /aspirateur|serpill|balai|\bsols?\b/], ['sanitaires', /douche|toilette|\bwc\b|salle de bain|lavabo|baignoire/],
];
export function categoryOf(habit, list) {
  const name = habit.name.toLowerCase();
  const key = habit.category ?? (habit.recurring ? GUESSES.find(([, words]) => words.test(name))?.[0] : PERSONAL);
  return list.some((x) => x.key === key) ? key : OTHER;
}

export function saveCategory(state, key, changes) {
  const before = allCategories(state).get(key);
  if (before?.id) return editCommon(state, 'categories', before.id, changes);
  const order = before?.order ?? Math.max(...[...allCategories(state).values()].map((x) => x.order)) + 1;
  put(state, 'categories', { name: '', emoji: '', order, gone: false, ...before, ...changes, id: newId(), key, shared: true, deleted: false });
}
export function moveCategory(state, key, step) {
  const list = categories(state).filter((x) => x.key !== OTHER);
  const i = list.findIndex((x) => x.key === key);
  if (!list[i + step] || i < 0) return;
  [list[i], list[i + step]] = [list[i + step], list[i]];
  list.forEach((x, order) => { if (x.order !== order) saveCategory(state, x.key, { order }); });
}

// --- Repas : communs au couple, un par créneau (`day` + `slot`) ---
// `cooks` : identifiants des comptes qui préparent ; 'local' = la personne qui l'a noté sans compte.
// `out` : restaurant ou livraison.

// Valeur : heure à laquelle un repas prévu devient un repas mangé. ('midi' a servi à une ancienne version : ne pas
// le reprendre, ses vieux repas reviendraient et changeraient les points passés.)
export const SLOTS = { dejeuner: 14, soir: 21 };
const SLOT_NAMES = Object.keys(SLOTS);
const slotKey = ({ day, slot }) => `${day} ${SLOT_NAMES.indexOf(slot)}`;
export const isPast = ({ day, slot }, now = new Date()) =>
  day < dayKey(now) || (day === dayKey(now) && now.getHours() >= SLOTS[slot]);

// Les `count` soirs à venir, ou les derniers passés (le plus récent d'abord). Les midis ne s'ajoutent qu'à la demande.
export function slots(count, past = false, now = new Date()) {
  const first = { day: dayKey(now), slot: 'soir' };
  const start = isPast(first, now) === past ? first.day : addDays(first.day, past ? -1 : 1);
  return Array.from({ length: count }, (_, i) => ({ day: addDays(start, past ? -i : i), slot: 'soir' }));
}
// Les repas passés à montrer : les derniers soirs, et les midis notés depuis.
export function pastSlots(state, count, now = new Date()) {
  const soirs = slots(count, true, now);
  const midis = [...mealsBySlot(state).values()].filter((m) => m.slot === 'dejeuner' && m.day >= soirs.at(-1).day && isPast(m, now));
  return [...soirs, ...midis.map(({ day, slot }) => ({ day, slot }))].sort((a, b) => (slotKey(a) < slotKey(b) ? 1 : -1));
}

const liveMeals = (state) => [...new Set([...Object.keys(state.meals), ...Object.keys(state.shared.meals)])]
  .map((id) => newest(state.meals[id], state.shared.meals[id])).filter((m) => !m.deleted);

// Créneau -> repas. Deux téléphones hors ligne ont pu remplir le même : le plus récent compte.
// `who` : 'me', ou l'identifiant de l'autre ; null si la personne n'est plus dans le couple.
export function mealsBySlot(state) {
  const out = new Map();
  for (const m of liveMeals(state)) {
    const key = slotKey(m);
    if (!(out.get(key)?.updatedAt >= m.updatedAt)) out.set(key, m);
  }
  const known = new Set(state.shared.members.map((m) => m.id));
  const person = (m, id) => {
    const real = id === 'local' ? m.ownerId ?? 'me' : id;
    return real === 'me' || real === state.me ? 'me' : known.has(real) ? real : null;
  };
  for (const [key, m] of out) out.set(key, { ...m, who: [...new Set(m.cooks.map((id) => person(m, id)))] });
  return out;
}
export const mealAt = (state, at) => mealsBySlot(state).get(slotKey(at)) ?? null;

// Remplit un créneau ; `from` : le repas modifié, qui a pu changer de créneau.
export function setMeal(state, { day, slot, text, who, out }, from) {
  const cooks = who.map((id) => (id === 'me' ? state.me ?? 'local' : id));
  const target = from ?? mealAt(state, { day, slot });
  // Ce que j'ai déjà vaut pour ce plat-là, pas pour un autre.
  const have = target && dishKey(target.text) === dishKey(text) ? target.have ?? [] : [];
  const changes = { day, slot, text, cooks, out, have, shared: true, deleted: false };
  if (target) editCommon(state, 'meals', target.id, changes);
  else put(state, 'meals', { id: newId(), ...changes });
  const kept = mealAt(state, { day, slot })?.id;
  for (const m of liveMeals(state)) if (m.id !== kept && slotKey(m) === slotKey(changes)) editCommon(state, 'meals', m.id, { deleted: true, text: '' });
}
// Déplace un repas ; s'il y en a déjà un à l'arrivée, les deux échangent leurs places.
export function moveMeal(state, from, to) {
  const moved = mealAt(state, from), there = mealAt(state, to);
  if (!moved || slotKey(from) === slotKey(to)) return;
  const kept = [moved.id, there?.id];
  for (const m of liveMeals(state)) {
    if (!kept.includes(m.id) && [slotKey(from), slotKey(to)].includes(slotKey(m))) editCommon(state, 'meals', m.id, { deleted: true, text: '' });
  }
  editCommon(state, 'meals', moved.id, { day: to.day, slot: to.slot });
  if (there) editCommon(state, 'meals', there.id, { day: from.day, slot: from.slot });
}
export function removeMeal(state, at) {
  for (const m of liveMeals(state)) if (slotKey(m) === slotKey(at)) editCommon(state, 'meals', m.id, { deleted: true, text: '' });
}

// Les plats les plus fréquents, puis les plus récents, pour ne pas les retaper.
export function dishes(state, count = 6) {
  const seen = new Map();
  for (const m of [...mealsBySlot(state).values()].sort((a, b) => (slotKey(a) < slotKey(b) ? 1 : -1))) {
    const key = m.text.toLowerCase();
    seen.set(key, { text: seen.get(key)?.text ?? m.text, times: (seen.get(key)?.times ?? 0) + 1 });
  }
  return [...seen.values()].sort((a, b) => b.times - a.times).slice(0, count).map((x) => x.text);
}

// --- Ingrédients d'un plat, et courses communes ---
const live = (state, kind) => [...new Set([...Object.keys(state[kind]), ...Object.keys(state.shared[kind])])]
  .map((id) => newest(state[kind][id], state.shared[kind][id])).filter((x) => !x.deleted);
const recipeOf = (state, dish) => live(state, 'recipes').filter((x) => x.dish === dish).reduce((a, b) => (a ? newest(a, b) : b), null);
// La liste du couple pour ce plat, sinon les ingrédients de base connus.
export const ingredients = (state, text) => recipeOf(state, dishKey(text))?.items ?? basics(text);
export function setIngredients(state, text, items) {
  const dish = dishKey(text);
  const known = recipeOf(state, dish);
  const list = items.filter((x, i) => items.findIndex((y) => itemKey(y) === itemKey(x)) === i);
  if (known) editCommon(state, 'recipes', known.id, { items: list });
  else put(state, 'recipes', { id: newId(), dish, items: list, shared: true, deleted: false });
}
// Un article par ingrédient, même si deux téléphones hors ligne l'ont ajouté chacun de leur côté.
export function courses(state) {
  const names = new Map(state.shared.members.map((m) => [m.id, m.name]));
  const out = new Map();
  for (const x of live(state, 'courses').sort((a, b) => a.at - b.at)) {
    const key = itemKey(x.name);
    const same = out.get(key);
    if (!same) out.set(key, { key, name: x.name, ids: [x.id], dishes: x.dishes, manual: x.manual, done: x.done, at: x.at, by: x.ownerId ? names.get(x.ownerId) ?? null : 'me' });
    else Object.assign(same, { ids: [...same.ids, x.id], dishes: [...new Set([...same.dishes, ...x.dishes])], manual: same.manual || x.manual, done: same.done && x.done });
  }
  return [...out.values()].sort((a, b) => a.done - b.done || a.at - b.at);
}
const editItem = (state, item, changes) => { for (const id of item.ids) editCommon(state, 'courses', id, changes); };
const findItem = (state, name) => courses(state).find((x) => x.key === itemKey(name));
// `dish` : le plat pour lequel il manque ; vide si l'article est ajouté à la main.
export function addItem(state, name, dish) {
  const known = findItem(state, name);
  if (!known) return void put(state, 'courses', { id: newId(), name, dishes: dish ? [dish] : [], manual: !dish, done: false, at: Date.now(), shared: true, deleted: false });
  const before = known.done ? { dishes: [], manual: false } : known; // déjà acheté : c'est un nouveau besoin
  editItem(state, known, { done: false, dishes: [...new Set([...before.dishes, ...(dish ? [dish] : [])])], manual: before.manual || !dish });
}
export const checkItem = (state, item, done) => editItem(state, item, { done });
export const removeItems = (state, items) => { for (const x of items) editItem(state, x, { deleted: true }); };
export const restoreItems = (state, items) => { for (const x of items) editItem(state, x, { deleted: false }); };

// 'have', 'missing' ou null. Un article acheté compte comme « j'ai ».
export function ingredientStatus(state, meal, name) {
  if (meal.have?.includes(itemKey(name))) return 'have';
  const item = findItem(state, name);
  if (!item) return null;
  return !item.done ? 'missing' : item.dishes.includes(meal.text) ? 'have' : null;
}
// Répondre pour un ingrédient ; `status` vide : on ne sait plus.
export function setIngredient(state, meal, name, status) {
  const key = itemKey(name);
  const have = (meal.have ?? []).filter((x) => x !== key);
  editCommon(state, 'meals', meal.id, { have: status === 'have' ? [...have, key] : have });
  if (status === 'missing') return addItem(state, name, meal.text);
  const item = findItem(state, name);
  if (!item || (item.done && status === 'have')) return;
  // Plus besoin pour ce plat : l'article reste s'il sert à un autre, ou s'il a été ajouté à la main.
  const dishes = item.dishes.filter((x) => x !== meal.text);
  if (dishes.length === item.dishes.length && !(status === null && !item.manual && !dishes.length)) return;
  if (dishes.length || item.manual) editItem(state, item, { dishes });
  else removeItems(state, [item]);
}

// « J'aime » : un par personne et par plat (le nom, sans tenir compte des majuscules), pas par soir.
export const dishKey = (text) => text.trim().toLowerCase().replace(/\s+/g, ' ');
const myLike = (state, dish) => Object.values(state.likes).filter((x) => !x.ownerId && x.dish === dish)
  .reduce((a, b) => (a ? newest(a, b) : b), null);

// Plat -> qui l'aime : 'me' ou l'identifiant de l'autre.
export function likers(state) {
  const last = new Map();
  const known = new Set(state.shared.members.map((m) => m.id));
  for (const x of [...Object.values(state.likes), ...Object.values(state.shared.likes)]) {
    const who = !x.ownerId || x.ownerId === state.me ? 'me' : x.ownerId;
    if (x.deleted || (who !== 'me' && !known.has(who))) continue;
    const key = `${who} ${x.dish}`;
    if (!(last.get(key)?.updatedAt >= x.updatedAt)) last.set(key, { ...x, who });
  }
  const out = new Map();
  for (const x of last.values()) if (x.on) out.set(x.dish, [...(out.get(x.dish) ?? []), x.who]);
  return out;
}
export function like(state, text, on) {
  const dish = dishKey(text);
  const mine = myLike(state, dish);
  put(state, 'likes', mine ? { id: mine.id, on } : { id: newId(), dish, on, shared: true, deleted: false });
}

// Plats aimés, ni mangés depuis un mois ni déjà prévus : aimés des deux d'abord, puis les plus anciens.
export function toRedo(state, count = 3, today = dayKey()) {
  const last = new Map();
  for (const m of mealsBySlot(state).values()) if (!(last.get(dishKey(m.text))?.day >= m.day)) last.set(dishKey(m.text), m);
  const limit = addDays(today, -30);
  return [...likers(state)].map(([dish, who]) => ({ ...last.get(dish), who }))
    .filter((x) => x.day && x.day <= limit)
    .sort((a, b) => b.who.length - a.who.length || (a.day < b.day ? -1 : 1)).slice(0, count);
}

// Les repas mangés cochent l'habitude « Préparer le repas » de qui les a préparés. C'est calculé, pas
// enregistré ; et si la personne l'a aussi notée à la main ce jour-là, seul le plus grand des deux compte.
export const MEAL_HABIT = 'Préparer le repas';
const isMealName = (name) => String(name).trim().toLowerCase() === MEAL_HABIT.toLowerCase();
function withMeals(state, habit, totals, person) {
  if (!habit?.meals) return totals;
  const times = new Map();
  for (const m of mealsBySlot(state).values()) {
    if (m.who.includes(person) && isPast(m)) times.set(m.day, (times.get(m.day) ?? 0) + 1);
  }
  for (const [day, n] of times) totals.set(day, Math.max(totals.get(day) ?? 0, round(n * habit.step)));
  return totals;
}

// --- Défis : l'un lance, l'autre répond, puis le premier donne la note ---
// sent -> refused | accepted -> done -> rated -> seen (la personne qui l'a fait a vu sa note).
const STEPS = ['sent', 'refused', 'accepted', 'done', 'rated', 'seen'];
export const MAX_POINTS = 8;

// Ceux du couple actuel ; `mine` : c'est moi qui l'ai lancé. Le plus proche de l'échéance d'abord.
export function challenges(state) {
  const known = new Set(state.shared.members.map((m) => m.id));
  return [...new Set([...Object.keys(state.challenges), ...Object.keys(state.shared.challenges)])]
    .map((id) => newest(state.challenges[id], state.shared.challenges[id]))
    .filter((x) => !x.deleted && ((x.from === state.me && known.has(x.to)) || (x.to === state.me && known.has(x.from))))
    .map((x) => ({ ...x, mine: x.from === state.me }))
    .sort((a, b) => (a.until === b.until ? (a.id < b.id ? -1 : 1) : a.until < b.until ? -1 : 1));
}
// Ce qui reste à afficher : pas les refus que j'ai faits, ni ceux qui sont finis pour moi.
export const openChallenges = (state, today = dayKey()) => challenges(state).filter((x) =>
  (x.mine ? !['rated', 'seen'].includes(x.step) : !['refused', 'seen'].includes(x.step) && !(x.step === 'sent' && x.until < today)))
  .sort((a, b) => waitsForMe(b, today) - waitsForMe(a, today)); // ceux qui attendent un geste de ma part d'abord
const waitsForMe = (x, today) => (x.mine ? x.step === 'done' || (x.step === 'accepted' && x.until < today) : x.step !== 'done');

export const launch = (state, { text, until, max }) => put(state, 'challenges', {
  id: newId(), text, from: state.me, to: state.shared.members[0].id, until, max, step: 'sent', points: 0, ratedDay: null, shared: true, deleted: false,
});
export const editChallenge = (state, id, changes) => editCommon(state, 'challenges', id, changes);

// --- Accueil ---

// Avancement par fréquence, sur des jours glissants : combien d'habitudes ont atteint leur objectif.
// Les « au plus » n'y sont pas : il n'y a rien à faire pour elles.
// Une habitude trimestrielle est comptée avec les mensuelles, mais sur 90 jours.
export const GAUGES = { day: 1, week: 7, month: 30 };
// --- « Pas nécessaire » : une tâche annulée pour sa période en cours (jour, semaine…), pour les deux ---
// Le premier jour de la période sert de repère ; la fréquence est gardée, au cas où elle changerait ensuite.
const skipsFor = (state, habit) => {
  const last = new Map();
  for (const x of [...Object.values(state.skips), ...Object.values(state.shared.skips)]) {
    if (x.habitId === habit.id && x.period === habit.period && !x.deleted && !(last.get(x.day)?.updatedAt >= x.updatedAt)) last.set(x.day, x);
  }
  return last;
};
export const skipsOf = (state, habit) => new Set([...skipsFor(state, habit).values()].filter((x) => x.on).map((x) => x.day));
export function skip(state, habit, day, on) {
  const start = periodStart(day, habit.period);
  const known = skipsFor(state, habit).get(start);
  put(state, 'skips', known ? { ...known, on } : { id: newId(), habitId: habit.id, period: habit.period, day: start, on, shared: isCommon(habit), deleted: false });
}

// --- La pastille des tuiles : anticiper, d'après les jours écoulés depuis la dernière fois ---
// 'ok' : tranquille ; 'soon' : à prévoir ; 'late' : urgent ou en retard ; 'skip' : pas nécessaire ; null : pas encore créée.
// N'entre dans aucune statistique : les anneaux, la flamme et les séries suivent `status` et leurs propres règles.
const DAYS = { day: 1, week: 7, month: 30, quarter: 90 };
export function dueLimits(habit) {
  if (habit.period === 'day') return { soon: 1, late: 2 };
  const every = DAYS[habit.period] / Math.max(1, Math.round(habit.goal / habit.step));
  const soon = Math.max(1, Math.ceil(every * 0.7 - 1e-9));
  return { soon, late: Math.max(soon + 1, Math.ceil(every * 0.85 - 1e-9)) };
}
export function due(habit, totals, day, skips = new Set()) {
  if (day < firstDay(habit, totals)) return null;
  const daily = habit.period === 'day';
  const { soon, late } = dueLimits(habit);
  const since = daysSince(totals, day);
  if (daily ? goalMet(habit, totals.get(day) ?? 0) : since !== null && since < soon) return 'ok';
  if (skips.has(periodStart(day, habit.period))) return 'skip';
  // Jamais faite, ou de retour après « pas nécessaire » : orange d'abord, et le délai repart de ce jour-là.
  let from = since === null ? firstDay(habit, totals) : addDays(day, -since);
  let restart = since === null;
  for (const start of skips) {
    const back = addDays(periodEnd(start, habit.period), 1);
    if (back <= day && back > from) { from = back; restart = true; }
  }
  return daysBetween(from, day) + (restart && daily ? 1 : 0) >= late ? 'late' : 'soon';
}

// --- Le petit merci : un emoji pour une tâche commune faite par l'autre ---
// Sans effet sur les points, la flamme ou les statistiques.
export const THANKS = ['👏', '❤️', '😘'];
const thanks = (state) => [...new Set([...Object.keys(state.thanks), ...Object.keys(state.shared.thanks)])]
  .map((id) => newest(state.thanks[id], state.shared.thanks[id])).filter((x) => !x.deleted);
// Un seul par tâche et par jour, même depuis deux téléphones : l'identifiant le dit.
const thanksId = (state, habitId, day) => `merci-${state.me}-${day}-${habitId}`;

// Ce que l'autre a fait aujourd'hui et hier : d'abord ce qui attend un merci, puis les mercis envoyés aujourd'hui.
export function toThank(state, today, max = 3) {
  const [other] = state.shared.members;
  if (!other || !state.me) return [];
  const sent = new Map(thanks(state).filter((x) => !x.ownerId && x.to === other.id).map((x) => [x.id, x]));
  const list = [...liveHabits(state), ...sharedHabits(state)].filter(isCommon).flatMap((habit) => {
    const totals = memberTotals(state, habit).find((m) => m.id === other.id)?.totals;
    return [today, addDays(today, -1)].filter((day) => totals?.get(day) > 0)
      .map((day) => ({ habit, day, sent: sent.get(thanksId(state, habit.id, day)) ?? null }));
  }).filter((x) => !x.sent || dayKey(new Date(x.sent.at)) === today)
    .sort((a, b) => (a.day === b.day ? b.habit.effort - a.habit.effort : a.day < b.day ? 1 : -1));
  const kept = new Set([...list.filter((x) => !x.sent), ...list.filter((x) => x.sent)].slice(0, max));
  return list.filter((x) => kept.has(x)); // sans changer l'ordre : rien ne bouge sous le doigt
}
// `emoji` vide : le merci est repris.
export function thank(state, habitId, day, emoji) {
  const id = thanksId(state, habitId, day);
  const old = state.thanks[id];
  if (!emoji) return void (old && put(state, 'thanks', { id, deleted: true }));
  put(state, 'thanks', {
    seen: false, ...state.shared.thanks[id], ...old, id, habitId, day, to: state.shared.members[0].id, emoji,
    at: old && !old.deleted ? old.at : Date.now(), shared: true, deleted: false,
  });
}
// Les mercis reçus, jusqu'à ce que je les ferme.
export function thanksReceived(state) {
  const names = new Map(state.shared.members.map((m) => [m.id, m.name]));
  return thanks(state).filter((x) => x.to === state.me && names.has(x.ownerId) && !x.seen)
    .map((x) => ({ ...x, from: names.get(x.ownerId), habit: findHabit(state, x.habitId) ?? null }))
    .sort((a, b) => b.at - a.at);
}

// --- Plus de points, exceptionnellement : l'un demande, l'autre accepte ou refuse ---
// Le supplément compte une fois, le jour où la tâche a été faite, et seulement si elle y est toujours cochée.
export const ASK_MS = 7 * 86400000;
const bonusId = (state, habitId, day) => `plus-${state.me}-${day}-${habitId}`;
const doneBy = (state, habit, person, day) =>
  ((person ? memberTotals(state, habit).find((m) => m.id === person)?.totals : dayTotals(state, habit.id))?.get(day) ?? 0) > 0;
// `person` : null pour moi, sinon l'identifiant de l'autre.
export function bonuses(state, now = Date.now()) {
  const known = new Set(state.shared.members.map((m) => m.id));
  return [...new Set([...Object.keys(state.bonuses), ...Object.keys(state.shared.bonuses)])]
    .map((id) => newest(state.bonuses[id], state.shared.bonuses[id]))
    .map((x) => ({ ...x, person: x.ownerId || null, habit: findHabit(state, x.habitId) }))
    .filter((x) => !x.deleted && x.habit && isCommon(x.habit) && known.size && (!x.person || known.has(x.person))
      && !(x.step === 'sent' && x.at + ASK_MS < now) && doneBy(state, x.habit, x.person, x.day))
    .sort((a, b) => (a.day === b.day ? b.at - a.at : a.day < b.day ? 1 : -1));
}
export const extraOf = (x) => (x.step === 'accepted' ? Math.max(0, x.asked - x.habit.effort) : 0);
export const levelsAbove = (habit) => (habit.effort < EFFORTS.at(-1) ? EFFORTS : LEVELS).filter((x) => x > habit.effort);
// Le jour pour lequel je peux demander, vu depuis `day` : aujourd'hui ou hier, si j'ai fait la tâche.
export function bonusDay(state, habit, day, today) {
  if (!isCommon(habit) || !state.shared.members.length) return null;
  const before = addDays(today, -1);
  return (day === today ? [today, before] : day === before ? [before] : []).find((d) => doneBy(state, habit, null, d)) ?? null;
}
export function askBonus(state, habit, day, asked, text) {
  put(state, 'bonuses', { id: bonusId(state, habit.id, day), habitId: habit.id, day, asked, text, step: 'sent', at: Date.now(), shared: true, deleted: false });
}
export const cancelBonus = (state, id) => put(state, 'bonuses', { id, deleted: true });
export const answerBonus = (state, id, step) => editCommon(state, 'bonuses', id, { step });

export const closeThanks = (state, id) => editCommon(state, 'thanks', id, { seen: true });

// --- Statistiques d'une tâche ---
// `people` : [{ name, totals }]. Toutes les dates sont des jours, jusqu'à `today` compris.
const isDone = (habit, v) => v > 0 && (habit.goal == null || habit.direction === 'max' || v >= habit.goal);
export function habitStats(habit, people, today, skips = new Set()) {
  const totals = new Map();
  for (const p of people) for (const [day, v] of p.totals) if (v > 0 && day <= today) totals.set(day, round((totals.get(day) ?? 0) + v));
  const days = [...totals.keys()].sort();
  const daily = habit.period === 'day';
  const out = { days, daily, last: days.at(-1) ?? null, months: [], weekdays: Array(7).fill(0), counts: people.map(() => 0), run: null };

  for (const day of days) out.weekdays[(parseDay(day).getDay() + 6) % 7] += 1;

  // Le partage, par mois civil : 3 mois, ou 12 pour ce qui se fait rarement.
  const times = (v) => (v > 0 ? Math.max(1, Math.round(v / habit.step)) : 0);
  let start = periodStart(today, 'month');
  for (let i = daily || habit.period === 'week' ? 3 : 12; i > 0; i--) {
    out.months.unshift({ start, counts: people.map(() => 0) });
    start = periodStart(addDays(start, -1), 'month');
  }
  people.forEach((p, i) => {
    for (const [day, v] of p.totals) {
      const month = day <= today && out.months.find((m) => m.start === periodStart(day, 'month'));
      if (month) { month.counts[i] += times(v); out.counts[i] += times(v); }
    }
  });
  // La plus longue suite de fois par la même personne ; un jour fait par les deux l'interrompt.
  let who = -1, n = 0;
  for (const day of days) {
    const by = people.flatMap((p, i) => (p.totals.get(day) > 0 ? [i] : []));
    n = by.length === 1 ? (by[0] === who ? n + 1 : 1) : 0;
    who = by.length === 1 ? by[0] : -1;
    if (n > (out.run?.n ?? 0)) out.run = { who, n };
  }

  if (daily) {
    // Jours réussis par semaine ; un jour pas nécessaire et pas fait ne compte pas.
    const first = firstDay(habit, totals);
    const monday = periodStart(today, 'week');
    out.weeks = Array.from({ length: 12 }, (_, i) => ({ start: addDays(monday, (i - 11) * 7), done: 0, of: 0 }));
    let row = 0;
    out.best = 0;
    for (let day = first; day <= today; day = addDays(day, 1)) {
      const ok = isDone(habit, totals.get(day) ?? 0);
      const known = ok || (!skips.has(day) && day !== today); // la journée en cours n'est pas encore manquée
      if (!known) continue;
      row = ok ? row + 1 : 0;
      out.best = Math.max(out.best, row);
      const week = out.weeks.find((w) => w.start === periodStart(day, 'week'));
      if (week) { week.of += 1; week.done += ok ? 1 : 0; }
    }
    out.row = row;
    out.weeks = out.weeks.filter((w) => w.of);
    out.done = out.weeks.reduce((a, w) => a + w.done, 0);
    out.of = out.weeks.reduce((a, w) => a + w.of, 0);
    return out;
  }

  // Jours entre deux fois, sans ceux des périodes pas nécessaires.
  const often = habit.goal && habit.direction !== 'max' ? Math.max(1, Math.round(habit.goal / habit.step)) : null;
  out.every = often && DAYS[habit.period] / often;
  const limit = often && { week: 7, month: 31, quarter: 92 }[habit.period] / often;
  out.gaps = days.slice(1).map((to, i) => {
    const from = days[i];
    let off = 0;
    for (const s of skips) {
      const end = periodEnd(s, habit.period);
      if (s > from && end < to) off += daysBetween(s, end) + 1;
    }
    const length = Math.max(1, daysBetween(from, to) - off);
    return { from, to, days: length, skipped: off > 0, ok: limit == null || length <= limit };
  }).slice(-12);
  out.average = out.gaps.length ? out.gaps.reduce((a, g) => a + g.days, 0) / out.gaps.length : null;
  if (often && out.last) {
    let from = out.last;
    for (const s of skips) { const back = addDays(periodEnd(s, habit.period), 1); if (back > from) from = back; }
    out.next = addDays(from, Math.floor(out.every));
  }
  return out;
}

export function progress(state, today, totalsOf = countedTotals) {
  const habits = [...liveHabits(state), ...sharedHabits(state)].filter((x) => x.goal != null && x.direction !== 'max');
  return Object.entries(GAUGES).map(([period, days]) => {
    const items = habits.filter((x) => x.period === period || (period === 'month' && x.period === 'quarter')).map((habit) => {
      const from = addDays(today, 1 - (habit.period === 'quarter' ? 90 : days));
      const total = sumRange(totalsOf(state, habit), from, today);
      const done = total >= habit.goal;
      return { habit, from, total, done, skipped: !done && skipsOf(state, habit).has(periodStart(today, habit.period)) };
    });
    return { period, items, done: items.filter((x) => x.done).length, total: items.filter((x) => !x.skipped).length };
  });
}

// Complexité d'une habitude récurrente, en points.
export const EFFORTS = [1, 3, 5, 8];
export const LEVELS = [...EFFORTS, 13]; // 13 : exceptionnel, seulement pour une demande de points

// Ce que chacun a fait des habitudes communes depuis `from` : le nombre de fois, et les points selon la complexité.
// Classé par nom, pour que chacun soit du même côté sur tous les téléphones.
// Un « + » compte pour une fois, quelle que soit l'unité.
export function shares(state, me, from, today) {
  const people = [{ id: null, name: me }, ...state.shared.members];
  const sums = new Map(people.map((p) => [p.id, { count: 0, points: 0, habits: new Map(), extras: new Map(), challenges: new Map() }]));
  for (const habit of [...liveHabits(state), ...sharedHabits(state)].filter(isCommon)) {
    const all = [{ id: null, totals: dayTotals(state, habit.id) }, ...memberTotals(state, habit)];
    for (const { id, totals } of all) {
      for (const [day, v] of totals) {
        if (!(v > 0 && day >= from && day <= today)) continue;
        const times = Math.max(1, Math.round(v / habit.step));
        const sum = sums.get(id);
        sum.count += times;
        sum.points += times * (habit.effort ?? 1);
        sum.habits.set(habit.id, (sum.habits.get(habit.id) ?? 0) + times); // nombre de fois, pour le détail
      }
    }
  }
  for (const x of bonuses(state)) {
    if (!extraOf(x) || x.day < from || x.day > today) continue;
    const sum = sums.get(x.person);
    sum.points += extraOf(x);
    sum.extras.set(x.habitId, (sum.extras.get(x.habitId) ?? 0) + extraOf(x));
  }
  // Un défi compte le jour où sa note est donnée, pour la personne qui l'a fait.
  for (const x of challenges(state)) {
    if (!['rated', 'seen'].includes(x.step) || !(x.points > 0 && x.ratedDay >= from && x.ratedDay <= today)) continue;
    const sum = sums.get(x.mine ? x.to : null);
    sum.count += 1;
    sum.points += x.points;
    sum.challenges.set(x.id, x);
  }
  return people.map((p) => ({ id: p.id, name: p.name, ...sums.get(p.id) })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

// Les soirs enregistrés par le serveur pour ces deux personnes, du plus ancien au plus récent.
// `people` : le résultat de `shares` ; `share` : la part de la première personne, 0,5 si personne n'a de points.
const eveningPoint = (day, [a, b]) => ({ day, points: [a, b], share: a + b ? a / (a + b) : 0.5 });
function pastEvenings(state, people, today) {
  const days = new Map();
  for (const { day, userId, points } of state.shared.evenings) if (day < today) days.set(day, { ...days.get(day), [userId]: points });
  return [...days].map(([day, by]) => [day, people.map((p) => by[p.id ?? state.me])])
    .filter(([, both]) => both.every((n) => n !== undefined)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, both]) => eveningPoint(day, both));
}
// Évolution du curseur sur deux mois : les soirs passés, puis l'état actuel.
export const evolution = (state, people, today) => [
  ...pastEvenings(state, people, today).filter((x) => x.day >= addDays(today, -60)),
  eveningPoint(today, people.map((p) => p.points)),
];

// --- Séries du couple ---

// Soirs d'affilée où le curseur est entre 40 et 60. Un soir sans aucun point ne compte ni pour ni contre.
export function balanceStreak(state, people, today) {
  let count = 0, record = 0;
  for (const { points: [a, b], share } of pastEvenings(state, people, addDays(today, 1))) {
    if (!(a + b)) continue;
    count = Math.abs(share - 0.5) <= 0.1 + 1e-9 ? count + 1 : 0;
    record = Math.max(record, count);
  }
  return { count, record };
}

// La flamme : jours d'affilée avec au moins 80 % des tâches quotidiennes communes faites, peu importe par qui.
// Deux jokers par mois civil sauvent chacun un jour manqué, sans l'ajouter à la série. Aujourd'hui n'éteint jamais la flamme.
// Tout est recalculé depuis les saisies : noter la veille en retard peut donc la rallumer.
export const JOKERS = 2;
export function flame(state, today) {
  const oldest = addDays(today, -399); // le serveur ne partage que 400 jours : même résultat sur les deux téléphones
  const habits = [...liveHabits(state), ...sharedHabits(state)]
    .filter((x) => isCommon(x) && x.period === 'day' && x.goal != null && x.direction !== 'max')
    .map((habit) => { const totals = countedTotals(state, habit); return { habit, totals, from: firstDay(habit, totals), skips: skipsOf(state, habit) }; });
  const days = new Map(); // jour -> 'ok' | 'joker' | 'missed' ; absent : aucune tâche ce jour-là
  let count = 0, record = 0, month = '', left = JOKERS, now = { done: 0, need: 0, skipped: 0 };
  let day = habits.reduce((min, x) => (x.from < min ? x.from : min), today);
  if (day < oldest) day = oldest;
  for (; day <= today; day = addDays(day, 1)) {
    if (day.slice(0, 7) !== month) { month = day.slice(0, 7); left = JOKERS; }
    const met = (x) => goalMet(x.habit, x.totals.get(day) ?? 0);
    const known = habits.filter((x) => x.from <= day);
    const list = known.filter((x) => met(x) || !x.skips.has(day));
    const done = list.filter(met).length;
    const need = Math.max(0, Math.ceil(list.length * 0.8 - 1e-9));
    if (day === today) now = { done, need, skipped: known.length - list.length };
    if (!list.length) continue;
    if (done >= need) {
      days.set(day, 'ok');
      count += 1;
      record = Math.max(record, count);
    } else if (day !== today) {
      const saved = count > 0 && left > 0; // rien à sauver si la flamme est déjà éteinte
      days.set(day, saved ? 'joker' : 'missed');
      if (saved) left -= 1; else count = 0;
    }
  }
  return { count, record, jokers: left, days, ...now };
}

// Mes habitudes affichées dans le même groupe que celle-ci.
export function neighbours(state, habit) {
  const list = categories(state);
  const key = categoryOf(habit, list);
  return liveHabits(state).filter((x) => x.recurring === habit.recurring && categoryOf(x, list) === key);
}

// Échange une de mes habitudes avec sa voisine : -1 vers le haut, 1 vers le bas.
export function moveHabit(state, id, step) {
  const list = liveHabits(state);
  const group = neighbours(state, state.habits[id]);
  const other = group[group.findIndex((x) => x.id === id) + step];
  if (!other) return;
  const [i, j] = [id, other.id].map((k) => list.findIndex((x) => x.id === k));
  [list[i], list[j]] = [list[j], list[i]];
  list.forEach((x, order) => { if (x.order !== order) put(state, 'habits', { id: x.id, order }); });
}

// --- Échanges avec le serveur ---

export function outgoing(state, max = 500) {
  const out = Object.fromEntries(KINDS.map((kind) => [kind, {}]));
  let size = 0;
  for (const id of Object.keys(state.dirty).slice(0, max)) {
    const kind = KINDS.find((k) => state[k][id]);
    if (!kind) continue;
    out[kind][id] = state[kind][id];
    size += state[kind][id].text?.length ?? 0;
    if (size > 300000) break; // les textes longs partent en plusieurs envois
  }
  return out;
}

export function receive(state, sent, reply) {
  const next = merge(state, normalize(reply));
  for (const item of KINDS.flatMap((kind) => Object.values(sent[kind]))) {
    if (next.dirty[item.id] === item.updatedAt) delete next.dirty[item.id]; // pas modifié depuis l'envoi
  }
  // Les éléments communs d'un autre membre ne restent ici que le temps d'envoyer ma modification :
  // ensuite, seule compte la version que le foyer partage.
  for (const kind of COMMON) {
    for (const t of Object.values(next[kind])) if (t.ownerId && !next.dirty[t.id]) delete next[kind][t.id];
  }
  next.cursor = reply.cursor;
  if (reply.shared) {
    const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));
    next.shared = normalizeShared({ ...reply.shared, habits: byId(reply.shared.habits), anecdotes: byId(reply.shared.anecdotes), ...Object.fromEntries(COMMON.map((kind) => [kind, byId(reply.shared[kind] ?? [])])) });
  }
  return next;
}

// --- Foyer ---

export const sharedHabits = (state) =>
  Object.values(state.shared.habits).sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));

export const findHabit = (state, id) => {
  const own = state.habits[id];
  return own && !own.deleted ? own : state.shared.habits[id] ?? null;
};

// Pour une habitude partagée : les totaux par jour de chaque autre membre.
export function memberTotals(state, habit) {
  if (!habit.ownerId && !habit.shared) return [];
  return state.shared.members.map((m) => ({
    ...m,
    totals: withMeals(state, habit,
      new Map(state.shared.totals.filter((t) => t.habitId === habit.id && t.userId === m.id).map((t) => [t.day, t.total])), m.id),
  }));
}

// Qui a fait quoi, le jour le plus récent d'abord : mes saisies une par une, et le total du jour de chaque autre membre.
export function habitLog(state, habit) {
  const mine = habitEntries(state, habit.id).map(({ id, day, value }) => ({ id, day, value, mine: true }));
  // Ce que les repas ajoutent à mes saisies : sans `id`, car cela se corrige dans l'onglet Repas.
  for (const [day, total] of habit.meals ? dayTotals(state, habit.id) : []) {
    const rest = round(total - mine.reduce((sum, e) => sum + (e.id && e.day === day ? e.value : 0), 0));
    if (rest > 0) mine.push({ day, value: rest, mine: true });
  }
  const theirs = memberTotals(state, habit).flatMap((m) =>
    [...m.totals].filter(([, value]) => value > 0).map(([day, value]) => ({ day, value, mine: false, author: m.name })));
  return [...mine, ...theirs].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

// Restaure une sauvegarde, y compris les éléments supprimés depuis.
export function restore(current, backup) {
  const now = Date.now();
  const bumped = emptyState();
  for (const kind of KINDS) {
    for (const [id, item] of Object.entries(backup[kind])) {
      if (item.deleted) continue;
      const mine = current[kind][id];
      bumped[kind][id] = mine?.deleted ? { ...item, updatedAt: Math.max(now, mine.updatedAt + 1) } : item;
    }
  }
  return merge(current, bumped, { send: true });
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const isDay = (v) => /^\d{4}-\d\d-\d\d$/.test(v) && dayKey(parseDay(v)) === v;

function normalizeShared(raw) {
  const out = emptyShared();
  if (!raw) return out;
  out.stamp = String(raw.stamp ?? '');
  out.members = (raw.members ?? []).map((m) => ({ id: String(m.id), name: String(m.name) }));
  out.habits = normalize({ habits: raw.habits }).habits;
  for (const h of Object.values(out.habits)) h.ownerId = String(raw.habits[h.id]?.ownerId ?? '');
  out.anecdotes = normalize({ anecdotes: raw.anecdotes }).anecdotes;
  for (const a of Object.values(out.anecdotes)) a.ownerId = String(raw.anecdotes[a.id]?.ownerId ?? '');
  for (const kind of COMMON) {
    out[kind] = normalize({ [kind]: raw[kind] })[kind];
    for (const x of Object.values(out[kind])) x.ownerId = String(raw[kind][x.id]?.ownerId ?? '');
  }
  out.evenings = (raw.evenings ?? []).filter((x) => isDay(x?.day) && num(x.points)).map((x) => ({ day: x.day, userId: String(x.userId), points: x.points }));
  const { ask, wipe } = raw; // remise à zéro : la demande en cours, et la dernière faite
  if (typeof ask?.id === 'string' && num(ask.until)) out.ask = { id: ask.id, userId: String(ask.userId), until: ask.until, refused: !!ask.refused };
  if (num(wipe?.id) && num(wipe.until)) out.wipe = { id: wipe.id, until: wipe.until };
  out.votes = (raw.votes ?? []).map((v) => ({ anecdoteId: String(v.anecdoteId), userId: String(v.userId) }));
  out.totals = (raw.totals ?? []).filter((t) => isDay(t.day) && num(t.total));
  return out;
}

// Ne garde que des données bien formées (sauvegarde importée, stockage abîmé…).
export function normalize(raw) {
  const out = emptyState();
  for (const h of Object.values(raw?.habits ?? {})) {
    if (!h || typeof h.id !== 'string' || !num(h.updatedAt)) continue;
    out.habits[h.id] = {
      id: h.id,
      name: String(h.name ?? '').slice(0, 60),
      emoji: String(h.emoji ?? '').slice(0, 16),
      unit: String(h.unit ?? '').slice(0, 20),
      step: num(h.step) && h.step > 0 ? h.step : 1,
      goal: num(h.goal) && h.goal >= 0 ? h.goal : null,
      direction: h.direction === 'max' ? 'max' : 'min',
      period: Object.hasOwn(PERIODS, h.period) ? h.period : 'day',
      order: num(h.order) ? h.order : 0,
      createdDay: isDay(h.createdDay) ? h.createdDay : dayKey(),
      at: num(h.at) ? h.at : null, // heure de création, inconnue pour les plus anciennes
      recurring: !!h.recurring,
      category: typeof h.category === 'string' ? h.category.slice(0, 64) : null, // null : rangée d'après son nom
      meals: typeof h.meals === 'boolean' ? h.meals : isMealName(h.name), // cochée par les repas
      effort: EFFORTS.includes(h.effort) ? h.effort : 1,
      archived: !!h.archived,
      shared: !!h.shared,
      deleted: !!h.deleted,
      updatedAt: h.updatedAt,
    };
  }
  for (const e of Object.values(raw?.entries ?? {})) {
    if (!e || typeof e.id !== 'string' || !num(e.updatedAt) || !num(e.value) || !isDay(e.day)) continue;
    out.entries[e.id] = {
      id: e.id, habitId: String(e.habitId), day: e.day, value: e.value,
      at: num(e.at) ? e.at : e.updatedAt, deleted: !!e.deleted, updatedAt: e.updatedAt,
    };
  }
  for (const kind of ['anecdotes', 'todos']) {
    for (const a of Object.values(raw?.[kind] ?? {})) {
      if (!a || typeof a.id !== 'string' || !num(a.updatedAt) || !isDay(a.day)) continue;
      out[kind][a.id] = {
        id: a.id, text: String(a.text ?? '').slice(0, MAX_TEXT), day: a.day, at: num(a.at) ? a.at : a.updatedAt,
        shared: !!a.shared, deleted: !!a.deleted, updatedAt: a.updatedAt,
        ...(kind === 'todos' && { urgent: !!a.urgent }),
        ...(kind === 'todos' && a.ownerId && { ownerId: String(a.ownerId) }), // tâche d'un autre membre
      };
    }
  }
  for (const m of Object.values(raw?.meals ?? {})) {
    if (!m || typeof m.id !== 'string' || !num(m.updatedAt) || !isDay(m.day) || !Object.hasOwn(SLOTS, m.slot)) continue;
    out.meals[m.id] = {
      id: m.id, day: m.day, slot: m.slot, text: String(m.text ?? '').slice(0, 120), out: !!m.out,
      cooks: Array.isArray(m.cooks) ? m.cooks.filter((x) => typeof x === 'string').slice(0, 2).map((x) => x.slice(0, 64)) : [],
      shared: !!m.shared, deleted: !!m.deleted, updatedAt: m.updatedAt,
      have: Array.isArray(m.have) ? m.have.filter((x) => typeof x === 'string').slice(0, 40).map((x) => x.slice(0, 60)) : [],
      ...(m.ownerId && { ownerId: String(m.ownerId) }),
    };
  }
  for (const x of Object.values(raw?.challenges ?? {})) {
    if (!x || typeof x.id !== 'string' || !num(x.updatedAt) || typeof x.from !== 'string' || typeof x.to !== 'string'
      || !isDay(x.until) || !STEPS.includes(x.step)) continue;
    const max = Math.min(MAX_POINTS, Math.max(1, Math.round(num(x.max) ? x.max : 1)));
    out.challenges[x.id] = {
      id: x.id, text: String(x.text ?? '').slice(0, 200), from: x.from.slice(0, 64), to: x.to.slice(0, 64), until: x.until, max, step: x.step,
      points: num(x.points) ? Math.min(max, Math.max(0, Math.round(x.points))) : 0, ratedDay: isDay(x.ratedDay) ? x.ratedDay : null,
      shared: !!x.shared, deleted: !!x.deleted, updatedAt: x.updatedAt,
      ...(x.ownerId && { ownerId: String(x.ownerId) }),
    };
  }
  for (const x of Object.values(raw?.likes ?? {})) {
    if (!x || typeof x.id !== 'string' || !num(x.updatedAt) || typeof x.dish !== 'string') continue;
    out.likes[x.id] = {
      id: x.id, dish: x.dish.slice(0, 120), on: !!x.on, shared: !!x.shared, deleted: !!x.deleted, updatedAt: x.updatedAt,
      ...(x.ownerId && { ownerId: String(x.ownerId) }),
    };
  }
  for (const x of Object.values(raw?.skips ?? {})) {
    if (!x || typeof x.id !== 'string' || !num(x.updatedAt) || typeof x.habitId !== 'string' || !isDay(x.day) || !Object.hasOwn(PERIODS, x.period)) continue;
    out.skips[x.id] = {
      id: x.id, habitId: x.habitId.slice(0, 64), period: x.period, day: x.day, on: !!x.on, shared: !!x.shared, deleted: !!x.deleted, updatedAt: x.updatedAt,
      ...(x.ownerId && { ownerId: String(x.ownerId) }),
    };
  }
  for (const x of Object.values(raw?.thanks ?? {})) {
    if (!x || typeof x.id !== 'string' || !num(x.updatedAt) || typeof x.habitId !== 'string' || typeof x.to !== 'string' || !isDay(x.day) || !THANKS.includes(x.emoji)) continue;
    out.thanks[x.id] = {
      id: x.id, habitId: x.habitId.slice(0, 64), day: x.day, to: x.to.slice(0, 64), emoji: x.emoji, at: num(x.at) ? x.at : x.updatedAt,
      seen: !!x.seen, shared: !!x.shared, deleted: !!x.deleted, updatedAt: x.updatedAt,
      ...(x.ownerId && { ownerId: String(x.ownerId) }),
    };
  }
  for (const x of Object.values(raw?.bonuses ?? {})) {
    if (!x || typeof x.id !== 'string' || !num(x.updatedAt) || typeof x.habitId !== 'string' || !isDay(x.day) || !LEVELS.includes(x.asked)) continue;
    out.bonuses[x.id] = {
      id: x.id, habitId: x.habitId.slice(0, 64), day: x.day, asked: x.asked, text: String(x.text ?? '').slice(0, 100), at: num(x.at) ? x.at : x.updatedAt,
      step: ['accepted', 'refused'].includes(x.step) ? x.step : 'sent', shared: !!x.shared, deleted: !!x.deleted, updatedAt: x.updatedAt,
      ...(x.ownerId && { ownerId: String(x.ownerId) }),
    };
  }
  const texts = (list, max, size) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x.trim()).slice(0, max).map((x) => x.slice(0, size)) : []);
  for (const x of Object.values(raw?.courses ?? {})) {
    if (!x || typeof x.id !== 'string' || !num(x.updatedAt) || typeof x.name !== 'string' || !x.name.trim()) continue;
    out.courses[x.id] = {
      id: x.id, name: x.name.slice(0, 60), dishes: texts(x.dishes, 10, 120), manual: !!x.manual, done: !!x.done, at: num(x.at) ? x.at : x.updatedAt,
      shared: !!x.shared, deleted: !!x.deleted, updatedAt: x.updatedAt, ...(x.ownerId && { ownerId: String(x.ownerId) }),
    };
  }
  for (const x of Object.values(raw?.recipes ?? {})) {
    if (!x || typeof x.id !== 'string' || !num(x.updatedAt) || typeof x.dish !== 'string') continue;
    out.recipes[x.id] = {
      id: x.id, dish: x.dish.slice(0, 120), items: texts(x.items, 40, 60), shared: !!x.shared, deleted: !!x.deleted, updatedAt: x.updatedAt,
      ...(x.ownerId && { ownerId: String(x.ownerId) }),
    };
  }
  for (const x of Object.values(raw?.categories ?? {})) {
    if (!x || typeof x.id !== 'string' || !num(x.updatedAt) || typeof x.key !== 'string') continue;
    out.categories[x.id] = {
      id: x.id, key: x.key.slice(0, 64), name: String(x.name ?? '').slice(0, 30), emoji: String(x.emoji ?? '').slice(0, 16),
      order: num(x.order) ? x.order : 0, gone: !!x.gone, shared: !!x.shared, deleted: !!x.deleted, updatedAt: x.updatedAt,
      ...(x.ownerId && { ownerId: String(x.ownerId) }),
    };
  }
  for (const x of Object.values(raw?.reactions ?? {})) {
    if (!x || typeof x.id !== 'string' || !num(x.updatedAt)) continue;
    out.reactions[x.id] = {
      id: x.id, anecdoteId: String(x.anecdoteId), vote: !!x.vote, hidden: !!x.hidden, deleted: !!x.deleted, updatedAt: x.updatedAt,
    };
  }
  for (const [id, at] of Object.entries(raw?.dirty ?? {})) if (num(at) && KINDS.some((kind) => out[kind][id])) out.dirty[id] = at;
  if (raw?.schema !== SCHEMA) return out; // enregistré par une ancienne version : tout redemander
  if (num(raw.cursor)) out.cursor = raw.cursor;
  if (raw.shared && typeof raw.shared === 'object') out.shared = normalizeShared(raw.shared);
  return out;
}

// "1,5" ou "1.5" -> 1.5 ; null si invalide.
export function parseNumber(text) {
  const t = String(text).trim().replace(/\s/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$|^\.\d+$/.test(t) ? round(Number(t)) : null;
}
