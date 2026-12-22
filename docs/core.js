// Logique pure (sans DOM ni réseau) : dates, totaux, objectifs, fusion.

export const PERIODS = { day: 'jour', week: 'semaine', month: 'mois' };
export const COLOR_COUNT = 8;

// `dirty` : éléments à envoyer (id -> updatedAt) ; `cursor` : dernière version reçue du serveur ;
// `shared` : ce que le foyer partage, en lecture seule.
export const emptyShared = () => ({ stamp: '', members: [], habits: {}, totals: [] });
export const emptyState = () => ({ habits: {}, entries: {}, dirty: {}, cursor: 0, shared: emptyShared() });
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
export const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);

export function periodStart(key, period) {
  if (period === 'week') return addDays(key, -((parseDay(key).getDay() + 6) % 7)); // lundi
  if (period === 'month') return key.slice(0, 8) + '01';
  return key;
}
export function periodEnd(key, period) {
  const start = periodStart(key, period);
  if (period === 'week') return addDays(start, 6);
  if (period === 'month') return addDays(periodStart(addDays(start, 31), 'month'), -1);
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
  return totals;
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

// Périodes consécutives réussies. La période en cours ne casse une série « au moins »
// que lorsqu'elle est finie ; une série « au plus » ne la compte qu'une fois finie.
export function streak(habit, totals, today) {
  if (habit.goal == null) return null;
  const first = periodStart(firstDay(habit, totals), habit.period);
  let start = periodStart(today, habit.period);
  const met = goalMet(habit, periodTotal(habit, totals, start));
  if (habit.direction === 'max' && !met) return 0;
  let n = habit.direction !== 'max' && met ? 1 : 0;
  for (;;) {
    start = periodStart(addDays(start, -1), habit.period);
    if (start < first || !goalMet(habit, periodTotal(habit, totals, start))) return n;
    n++;
  }
}

export function stats(habit, totals, today) {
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
    streak: streak(habit, totals, today),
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
  const updatedAt = Math.max(Date.now(), (prev?.updatedAt ?? 0) + 1);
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
  for (const kind of ['habits', 'entries']) {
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

// --- Échanges avec le serveur ---

export function outgoing(state, max = 500) {
  const out = { habits: {}, entries: {} };
  for (const id of Object.keys(state.dirty).slice(0, max)) {
    if (state.habits[id]) out.habits[id] = state.habits[id];
    else if (state.entries[id]) out.entries[id] = state.entries[id];
  }
  return out;
}

export function receive(state, sent, reply) {
  const next = merge(state, normalize(reply));
  for (const item of [...Object.values(sent.habits), ...Object.values(sent.entries)]) {
    if (next.dirty[item.id] === item.updatedAt) delete next.dirty[item.id]; // pas modifié depuis l'envoi
  }
  next.cursor = reply.cursor;
  if (reply.shared) {
    next.shared = normalizeShared({ ...reply.shared, habits: Object.fromEntries(reply.shared.habits.map((h) => [h.id, h])) });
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
    totals: new Map(state.shared.totals.filter((t) => t.habitId === habit.id && t.userId === m.id).map((t) => [t.day, t.total])),
  }));
}

// Restaure une sauvegarde, y compris les éléments supprimés depuis.
export function restore(current, backup) {
  const now = Date.now();
  const bumped = emptyState();
  for (const kind of ['habits', 'entries']) {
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
      color: Number.isInteger(h.color) && h.color >= 0 && h.color < COLOR_COUNT ? h.color : 0,
      unit: String(h.unit ?? '').slice(0, 20),
      step: num(h.step) && h.step > 0 ? h.step : 1,
      goal: num(h.goal) && h.goal >= 0 ? h.goal : null,
      direction: h.direction === 'max' ? 'max' : 'min',
      period: Object.hasOwn(PERIODS, h.period) ? h.period : 'day',
      order: num(h.order) ? h.order : 0,
      createdDay: isDay(h.createdDay) ? h.createdDay : dayKey(),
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
  for (const [id, at] of Object.entries(raw?.dirty ?? {})) if (num(at) && (out.habits[id] || out.entries[id])) out.dirty[id] = at;
  if (num(raw?.cursor)) out.cursor = raw.cursor;
  if (raw?.shared && typeof raw.shared === 'object') out.shared = normalizeShared(raw.shared);
  return out;
}

// "1,5" ou "1.5" -> 1.5 ; null si invalide.
export function parseNumber(text) {
  const t = String(text).trim().replace(/\s/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$|^\.\d+$/.test(t) ? round(Number(t)) : null;
}
