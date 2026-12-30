// Le curseur « Qui a fait quoi » est enregistré chaque nuit à minuit, heure de Paris :
// un « soir » est donc une journée complète.
import { addDays, round, shares } from '../docs/core.js';

const HOUR = 3600000;
const KEPT = 61; // deux mois glissants, recalculés la première fois

const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
export const parisDay = (now) => format.format(now);

// L'instant où il est `time` (« 08:00 ») à Paris ce jour-là. Si l'heure est sautée au printemps : une heure plus tard.
const minutes = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function parisAt(day, time) {
  const utc = Date.parse(`${day}T${time}:00Z`);
  return [utc - 2 * HOUR, utc - HOUR].find((t) => minutes.format(t) === time) ?? utc - HOUR;
}
// Le dernier jour terminé, et l'instant où celui-ci se termine.
export const lastEvening = (now) => addDays(parisDay(now), -1);
export const nextEvening = (now) => parisAt(addDays(parisDay(now), 1), '00:00');
export function nextTime(now, time) {
  const today = parisDay(now);
  const t = parisAt(today, time);
  return t > now ? t : parisAt(addDays(today, 1), time);
}

// Les soirs à enregistrer après `last`, jusqu'à `evening` compris. Sans rien d'enregistré, les deux
// derniers mois sont recalculés, à partir du premier soir où il y a des points.
export function missingEvenings(state, last, evening) {
  const first = addDays(evening, 1 - KEPT);
  const out = [];
  for (let day = last && last >= first ? addDays(last, 1) : first; day <= evening; day = addDays(day, 1)) {
    const people = shares(state, '', addDays(day, -6), day);
    if (!last && !out.length && !people.some((p) => p.points)) continue;
    out.push({ day, points: people.map((p) => [p.id ?? state.me, p.points]) });
  }
  return out;
}

// Un jour passé vient d'être corrigé : chaque soir enregistré qui le compte dans ses 7 jours bouge d'autant.
// Seule la différence est ajoutée : une tâche supprimée depuis garde les points qu'elle avait rapportés.
// `days` : les jours corrigés ; `saved` : [{ day, user_id, points }]. Rend les lignes à réécrire.
export function correctEvenings(before, after, days, saved) {
  const touched = new Set(days.flatMap((day) => Array.from({ length: 7 }, (_, i) => addDays(day, i))));
  const cache = new Map();
  const change = (evening, id) => {
    if (!cache.has(evening)) {
      const [old, now] = [before, after].map((state) => new Map(shares(state, '', addDays(evening, -6), evening).map((p) => [p.id ?? state.me, p.points])));
      cache.set(evening, (person) => (now.get(person) ?? 0) - (old.get(person) ?? 0));
    }
    return cache.get(evening)(id);
  };
  return saved.filter((x) => touched.has(x.day)).map((x) => ({ ...x, change: change(x.day, x.user_id) })).filter((x) => x.change)
    .map(({ change: n, ...x }) => ({ ...x, points: Math.max(0, round(x.points + n)) }));
}

// Pas de petit mot la nuit : entre 22 h et 8 h, il attend 8 h.
export function afterNight(now) {
  const day = parisDay(now);
  if (now < parisAt(day, '08:00')) return parisAt(day, '08:00');
  return now >= parisAt(day, '22:00') ? parisAt(addDays(day, 1), '08:00') : now;
}
