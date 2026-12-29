// Le curseur « Qui a fait quoi » est enregistré chaque soir à 23 h, heure de Paris.
import { addDays, shares } from '../docs/core.js';

const HOUR = 3600000;
const EVENING = 23;
const KEPT = 61; // deux mois glissants, recalculés la première fois

const format = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});
function paris(ms) {
  const p = Object.fromEntries(format.formatToParts(ms).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

// Le dernier soir passé, et l'instant du prochain. Avancer heure par heure évite tout calcul de changement d'heure.
export function lastEvening(now) {
  const { day, hour } = paris(now);
  return hour >= EVENING ? day : addDays(day, -1);
}
export function nextEvening(now) {
  let t = (Math.floor(now / HOUR) + 1) * HOUR;
  while (paris(t).hour !== EVENING) t += HOUR;
  return t;
}

// L'instant où il est `time` (« 08:00 ») à Paris ce jour-là. Si l'heure est sautée au printemps : une heure plus tard.
const minutes = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function parisAt(day, time) {
  const utc = Date.parse(`${day}T${time}:00Z`);
  return [utc - 2 * HOUR, utc - HOUR].find((t) => minutes.format(t) === time) ?? utc - HOUR;
}
export const parisDay = (now) => paris(now).day;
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

// Pas de petit mot la nuit : entre 22 h et 8 h, il attend 8 h.
export function afterNight(now) {
  const day = parisDay(now);
  if (now < parisAt(day, '08:00')) return parisAt(day, '08:00');
  return now >= parisAt(day, '22:00') ? parisAt(addDays(day, 1), '08:00') : now;
}
