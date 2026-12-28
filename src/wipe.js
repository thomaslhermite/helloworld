// Remettre l'historique du couple à zéro. Les suivis Perso, les habitudes, les tâches à faire et les anecdotes restent.
import { isPast } from '../docs/core.js';

export const ASK_DAYS = 7, BACKUP_DAYS = 7;

// Une ligne fait-elle partie de l'historique commun ? `habits` : id -> { userId, shared }, pour le couple ;
// `now` : une date dont l'heure locale est celle de Paris.
export function inHistory(table, item, userId, habits, now) {
  if (table === 'challenges' || table === 'thanks' || table === 'bonuses') return true;
  if (table === 'meals') return isPast(item, now);
  if (table !== 'entries' && table !== 'skips') return false;
  const habit = habits.get(item.habitId);
  return !!habit && (habit.shared || habit.userId !== userId);
}
// Ce qui reste d'une ligne effacée : de quoi prévenir les téléphones, sans son contenu.
export const erased = (table, item, updatedAt) => ({
  ...item, updatedAt, deleted: true,
  ...(table === 'entries' && { value: 0 }),
  ...(['meals', 'challenges', 'bonuses'].includes(table) && { text: '' }),
  ...(table === 'meals' && { cooks: [] }),
});

export const wipeMessages = {
  ask: (name) => ({ title: `${name} propose de repartir de zéro`, body: 'Ouvrez l’app pour accepter ou refuser.', tag: 'historique' }),
  accept: (name) => ({ title: 'Historique réinitialisé', body: `${name} a accepté. C’est reparti de zéro !`, tag: 'historique' }),
  refuse: (name) => ({ title: 'Historique gardé', body: `${name} préfère ne pas le réinitialiser.`, tag: 'historique' }),
};
