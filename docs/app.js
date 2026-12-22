import * as c from './core.js';
import { api } from './sync.js';
import { dictation, micReleased, needsFreshPage } from './speech.js';

const $ = (id) => document.getElementById(id);
const [main, tabs, sheet, toastBox] = ['main', 'tabs', 'sheet', 'toast'].map($);

// Lien d'invitation : le code est repris dans le formulaire de création de compte.
const invitation = /^#invitation-(\w+)$/.exec(location.hash)?.[1] ?? '';
if (invitation) history.replaceState(null, '', location.pathname);

// --- Construction du DOM (le texte saisi n'est jamais interprété comme du HTML) ---

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((x) => x != null && x !== false));
  return el;
}
let toastTimer;
function toast(text, undo) {
  // Une feuille ouverte passe au-dessus de tout : le message doit être dedans pour être vu.
  (sheet.open ? sheet : document.body).append(toastBox);
  toastBox.replaceChildren(text, ...(undo ? [h('button', { onclick: () => { toastBox.classList.remove('on'); undo(); } }, 'Annuler')] : []));
  toastBox.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('on'), undo ? 7000 : 3000);
}

// --- Stockage : un espace local, plus un espace par compte connecté ---

const SESSION = 'habitudes:session';
const dataKey = (userId) => `habitudes:data:${userId ?? 'local'}`;
function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    toast('Enregistrement impossible : stockage de l’iPhone plein ou bloqué.');
  }
}

let session = readJson(SESSION);
const load = (userId) => c.normalize(readJson(dataKey(userId)));
let state = load(session?.userId);
let tab = 'today';
let viewedDay = null; // null = aujourd'hui, même après minuit
let syncStatus = '';

function setSession(s) {
  session = s;
  if (s) writeJson(SESSION, s);
  else localStorage.removeItem(SESSION);
}
function save() {
  writeJson(dataKey(session?.userId), state);
  render();
  scheduleSync();
}

// --- Synchronisation ---

let syncTimer, running = null, expired = false;
function scheduleSync() {
  if (!session) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 1500);
}
async function syncNow() {
  if (!session) return false;
  if (running) { // une modification a pu arriver pendant l'envoi en cours
    await running;
    return syncNow();
  }
  running = exchange(session.userId);
  const ok = await running;
  running = null;
  return ok;
}
async function exchange(userId) {
  let changed = tab === 'account';
  let rejected = 0;
  let ok = true;
  try {
    do {
      const sent = c.outgoing(state);
      const reply = await api('sync', { ...sent, cursor: state.cursor, stamp: state.shared.stamp });
      if (session?.userId !== userId) return false; // déconnexion pendant l'envoi
      changed ||= !!reply.shared || c.KINDS.some((kind) => Object.keys(reply[kind]).length > 0);
      rejected += reply.rejected.length;
      state = c.receive(state, sent, reply);
      writeJson(dataKey(userId), state);
    } while (Object.keys(state.dirty).length);
    expired = false;
    syncStatus = rejected
      ? 'Certaines données appartiennent à un autre compte : elles restent sur ce téléphone seulement.'
      : `Synchronisé à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`;
  } catch (e) {
    ok = false;
    if (e.code === 'signed_out') expired = true;
    syncStatus = `${e.message} Vos saisies restent enregistrées sur ce téléphone.`;
  }
  if (changed) render();
  return ok;
}

// --- Textes ---

const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
const fmt = (n) => number.format(n);
const amount = (habit, n) => `${fmt(n)} ${habit.unit || 'fois'}`;
const dateText = (day, opts) => c.parseDay(day).toLocaleDateString('fr-FR', opts);
const short = (day) => dateText(day, { day: 'numeric', month: 'short' });
function relativeDay(day) {
  const n = c.daysBetween(day, c.dayKey());
  return n === 0 ? 'Aujourd’hui' : n === 1 ? 'Hier' : dateText(day, { weekday: 'long', day: 'numeric', month: 'long' });
}
const goalText = (habit) => habit.goal == null
  ? 'Sans objectif'
  : `${habit.direction === 'max' ? 'Au plus' : 'Au moins'} ${amount(habit, habit.goal)} par ${c.PERIODS[habit.period]}`;
const PERIOD_NOW = { day: 'ce jour', week: 'cette semaine', month: 'ce mois' };
function progressText(habit, total) {
  if (habit.goal == null) return `${amount(habit, total)} ${PERIOD_NOW[habit.period]}`;
  const base = `${fmt(total)} / ${habit.direction === 'max' ? 'max ' : ''}${amount(habit, habit.goal)} ${PERIOD_NOW[habit.period]}`;
  if (habit.direction === 'max') return total > habit.goal ? `${base} · dépassé` : base;
  return total >= habit.goal ? `${base} · atteint ✓` : base;
}
const icon = (habit) => h('span', { class: 'emoji', 'aria-hidden': 'true' }, habit.emoji || h('i', { class: 'dot' }));

// --- Écrans ---

const TABS = { today: 'Saisie', habits: 'Habitudes', anecdotes: 'Anecdotes', todos: 'À faire', account: 'Compte' };

function render() {
  const focused = document.activeElement?.dataset?.key;
  tabs.replaceChildren(...Object.entries(TABS).map(([id, label]) => h('button', {
    'aria-current': tab === id && 'page', 'data-key': `tab-${id}`,
    onclick: () => { tab = id; viewedDay = null; render(); scrollTo(0, 0); },
  }, label)));
  main.replaceChildren(...{ today: todayScreen, habits: habitsScreen, anecdotes: anecdotesScreen, todos: todosScreen, account: accountScreen }[tab]());
  if (focused && !sheet.open) document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function todayScreen() {
  const today = c.dayKey();
  const day = viewedDay ?? today;
  const move = (n) => { const d = c.addDays(day, n); viewedDay = d >= today ? null : d; render(); };
  const habits = [...c.liveHabits(state), ...c.sharedHabits(state)];
  if (!habits.length) {
    return [h('h1', null, 'Saisie'), h('div', { class: 'card empty' },
      h('span', { class: 'emoji', 'aria-hidden': 'true' }, '🌱'),
      h('p', null, 'Commencez par définir une habitude à compter (verres d’eau, cafés…) ou à mesurer (minutes, pas, km…).'),
      h('button', { class: 'btn primary', onclick: () => editHabit() }, 'Créer une habitude'))];
  }
  return [
    h('h1', null, 'Saisie'),
    h('div', { class: 'days' },
      h('button', { class: 'icon', 'aria-label': 'Jour précédent', 'data-key': 'prev', onclick: () => move(-1) }, '‹'),
      h('strong', null, relativeDay(day)),
      h('button', { class: 'icon', 'aria-label': 'Jour suivant', 'data-key': 'next', disabled: day === today, onclick: () => move(1) }, '›')),
    ...habits.map((habit) => habitCard(habit, day)),
  ];
}

function habitCard(habit, day) {
  const totals = c.dayTotals(state, habit.id);
  const total = c.periodTotal(habit, totals, day);
  const dayEntries = c.habitEntries(state, habit.id).filter((e) => e.day === day);
  const ratio = habit.goal ? Math.min(1, total / habit.goal) : 0;
  const dayNote = habit.period !== 'day' && dayEntries.length ? ` · ${fmt(totals.get(day))} ce jour` : '';
  return h('div', { class: `card col${habit.color}` },
    h('div', { class: 'habit' },
      h('button', { class: 'open', 'data-key': `open-${habit.id}`, onclick: () => openHabit(habit.id, day) },
        icon(habit),
        h('span', { class: 'grow' }, h('span', { class: 'name' }, habit.name),
          h('span', { class: 'sub' }, progressText(habit, total) + dayNote))),
      h('button', {
        class: 'round', 'aria-label': `Annuler la dernière saisie : ${habit.name}`, 'data-key': `minus-${habit.id}`,
        disabled: !dayEntries.length,
        onclick: () => { c.removeEntry(state, dayEntries[0].id); save(); },
      }, '−'),
      h('button', {
        class: 'round plus', 'aria-label': `Ajouter ${amount(habit, habit.step)} : ${habit.name}`, 'data-key': `plus-${habit.id}`,
        onclick: () => { c.addEntry(state, habit.id, day, habit.step); save(); },
      }, '+')),
    habit.goal ? h('div', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${ratio * 100}%` } })) : null,
    sharedLine(habit, day));
}

function sharedLine(habit, day) {
  if (!habit.shared || !session) return null;
  const others = c.memberTotals(state, habit).map((m) => `${m.name} : ${fmt(c.periodTotal(habit, m.totals, day))}`);
  return h('p', { class: 'shared' }, `Partagée${others.length ? ` · ${others.join(' · ')}` : ''}`);
}
const ownerName = (habit) => state.shared.members.find((m) => m.id === habit.ownerId)?.name ?? 'le foyer';

function habitsScreen() {
  const habits = c.liveHabits(state);
  const archived = c.liveHabits(state, { archived: true });
  const swap = (i, j) => {
    const list = [...habits];
    [list[i], list[j]] = [list[j], list[i]];
    list.forEach((x, order) => { if (x.order !== order) c.put(state, 'habits', { id: x.id, order }); });
    save();
  };
  const row = (habit, i) => h('div', { class: `card row col${habit.color}` },
    h('div', { class: 'habit grow' },
      h('button', { class: 'open', 'aria-label': `Modifier ${habit.name}`, 'data-key': `edit-${habit.id}`, onclick: () => editHabit(habit) },
        icon(habit),
        h('span', { class: 'grow' }, h('span', { class: 'name' }, habit.name), h('span', { class: 'sub' }, goalText(habit) + (habit.shared && session ? ' · partagée' : ''))))),
    i == null ? null : [
      h('button', { class: 'icon', 'aria-label': `Monter ${habit.name}`, 'data-key': `up-${habit.id}`, disabled: i === 0, onclick: () => swap(i, i - 1) }, '↑'),
      h('button', { class: 'icon', 'aria-label': `Descendre ${habit.name}`, 'data-key': `down-${habit.id}`, disabled: i === habits.length - 1, onclick: () => swap(i, i + 1) }, '↓')]);
  const received = c.sharedHabits(state);
  return [
    h('h1', null, 'Mes habitudes'),
    ...habits.map(row),
    h('button', { class: 'btn primary', 'data-key': 'new', onclick: () => editHabit() }, 'Nouvelle habitude'),
    ...(received.length ? [h('h2', null, 'Partagées avec moi'), ...received.map((x) => h('div', { class: `card habit col${x.color}` },
      icon(x), h('span', { class: 'grow' }, h('span', { class: 'name' }, x.name),
        h('span', { class: 'sub' }, `${goalText(x)} · réglée par ${ownerName(x)}`))))] : []),
    ...(archived.length ? [h('h2', null, 'Archivées'), ...archived.map((x) => row(x))] : []),
  ];
}

function accountScreen() {
  const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  return [
    h('h1', null, 'Compte'),
    !installed && h('div', { class: 'card' },
      h('strong', null, 'Installer sur l’iPhone'),
      h('p', { class: 'muted' }, 'Dans Safari : bouton Partager, puis « Sur l’écran d’accueil ». Faites-le avant de saisir vos habitudes : l’app installée a son propre stockage, et Safari peut effacer celui d’un site non visité pendant 7 jours.')),
    h('div', { class: 'card' }, ...connectionCard()),
    h('div', { class: 'card' },
      h('strong', null, session ? 'Mon foyer' : 'Partager l’app'),
      ...(session ? [
        h('p', { class: 'muted' }, state.shared.members.length
          ? `Avec vous : ${state.shared.members.map((m) => m.name).join(', ')}.` : 'Vous êtes la seule personne pour l’instant.',
          ' Les membres voient les habitudes, les anecdotes et les tâches que vous partagez, et rien d’autre.'),
        h('button', { class: 'btn', onclick: inviteSheet }, 'Inviter quelqu’un'),
      ] : [
        h('p', { class: 'muted' }, 'Le lien ne contient aucune de vos données. Pour partager des habitudes, connectez-vous puis invitez la personne.'),
        h('button', { class: 'btn', onclick: () => shareLink('Une app pour les habitudes, les anecdotes et les tâches de la famille.', appUrl()) }, 'Envoyer le lien'),
      ])),
    h('div', { class: 'card' },
      h('strong', null, 'Sauvegarde'),
      h('p', { class: 'muted' }, 'Enregistrez une copie de vos données dans un fichier, ou restaurez-la.'),
      h('button', { class: 'btn', onclick: exportData }, 'Exporter'),
      h('button', { class: 'btn', onclick: importData }, 'Restaurer')),
  ].filter(Boolean);
}

function connectionCard() {
  if (session) {
    return [
      h('strong', null, 'Connecté'),
      h('p', { class: 'muted' }, session.name),
      h('p', { class: 'muted', role: 'status' }, syncStatus || 'Synchronisation en attente.'),
      expired
        ? h('button', { class: 'btn primary', onclick: () => signInSheet() }, 'Se reconnecter')
        : h('button', { class: 'btn', 'data-key': 'sync', onclick: syncNow }, 'Synchroniser maintenant'),
      h('button', { class: 'btn danger', onclick: signOut }, 'Se déconnecter'),
    ];
  }
  return [
    h('strong', null, 'Sans compte'),
    h('p', { class: 'muted' }, 'Vos données sont enregistrées uniquement sur ce téléphone. Connectez-vous pour les retrouver ailleurs et partager des habitudes.'),
    h('button', { class: 'btn primary', onclick: () => signInSheet() }, 'Se connecter'),
    h('button', { class: 'btn', onclick: () => signInSheet(true) }, 'Créer un compte'),
  ];
}

// --- Feuilles ---

function openSheet(title, ...content) {
  stopDictation?.();
  sheet.replaceChildren(
    h('div', { class: 'head' }, h('h2', { id: 'sheet-title' }, title),
      h('button', { class: 'link', onclick: () => sheet.close() }, 'Fermer')),
    ...content);
  sheet.setAttribute('aria-labelledby', 'sheet-title');
  if (!sheet.open) sheet.showModal();
}
sheet.addEventListener('click', (e) => {
  const r = sheet.getBoundingClientRect();
  if (e.target === sheet && e.clientY && e.clientY < r.top) sheet.close();
});
sheet.addEventListener('close', () => {
  stopDictation?.(); document.body.append(toastBox); render(); renewPage(); });

const field = (label, input) => h('label', { class: 'field' }, h('span', null, label), input);
const decimal = (n) => n == null ? '' : String(n).replace('.', ',');

function editHabit(habit) {
  const v = habit ?? { name: '', emoji: '', color: c.liveHabits(state).length % c.COLOR_COUNT, unit: '', step: 1, goal: 1, direction: 'min', period: 'day' };
  const select = (name, options, value) => h('select', { name },
    ...Object.entries(options).map(([k, label]) => h('option', { value: k, selected: k === value }, label)));
  const error = h('p', { class: 'error', role: 'alert' });
  const submit = (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const name = f.name.trim();
    const step = c.parseNumber(f.step);
    const goal = f.goal.trim() ? c.parseNumber(f.goal) : null;
    if (!name) return void (error.textContent = 'Donnez un nom à l’habitude.');
    if (!step) return void (error.textContent = 'La quantité ajoutée doit être un nombre supérieur à 0.');
    if (f.goal.trim() && (goal == null || (goal === 0 && f.direction === 'min'))) {
      return void (error.textContent = 'L’objectif doit être un nombre supérieur à 0, ou vide.');
    }
    c.put(state, 'habits', {
      ...(habit ? { id: habit.id } : {
        id: c.newId(), createdDay: c.dayKey(), archived: false, deleted: false,
        order: Math.max(-1, ...c.liveHabits(state).map((x) => x.order)) + 1,
      }),
      name, emoji: f.emoji.trim(), color: Number(f.color), unit: f.unit.trim(), step, goal, direction: f.direction, period: f.period,
      shared: session ? f.shared === 'on' : !!habit?.shared,
    });
    save();
    sheet.close();
  };
  openSheet(habit ? 'Modifier l’habitude' : 'Nouvelle habitude',
    h('form', { onsubmit: submit, novalidate: true },
      h('div', { class: 'pair icon-name' },
        field('Emoji', h('input', { name: 'emoji', value: v.emoji, maxlength: 16, autocomplete: 'off', placeholder: '💧' })),
        field('Nom', h('input', { name: 'name', value: v.name, maxlength: 60, autocomplete: 'off', placeholder: 'Boire de l’eau' }))),
      h('div', { class: 'pair' },
        field('Unité', h('input', { name: 'unit', value: v.unit, maxlength: 20, autocomplete: 'off', autocapitalize: 'none', placeholder: 'fois' })),
        field('Ajouté par « + »', h('input', { name: 'step', value: decimal(v.step), inputmode: 'decimal', autocomplete: 'off' }))),
      h('p', { class: 'muted' }, 'Unité : verres, minutes, km… Vide pour compter simplement des « fois ».'),
      h('div', { class: 'pair' },
        field('Objectif', select('direction', { min: 'Au moins', max: 'Au plus' }, v.direction)),
        field('Quantité', h('input', { name: 'goal', value: decimal(v.goal), inputmode: 'decimal', autocomplete: 'off', placeholder: 'Aucun' }))),
      field('Fréquence', select('period', { day: 'Par jour', week: 'Par semaine', month: 'Par mois' }, v.period)),
      h('fieldset', null, h('legend', null, 'Couleur'),
        h('div', { class: 'swatches' }, ...['Vert', 'Bleu', 'Orange', 'Violet', 'Rose', 'Turquoise', 'Ocre', 'Gris'].map((label, i) =>
          h('label', { class: `col${i}` }, h('input', { type: 'radio', name: 'color', value: i, 'aria-label': label, checked: v.color === i }), h('i'))))),
      h('label', { class: 'check' },
        h('input', { type: 'checkbox', name: 'shared', checked: !!v.shared, disabled: !session }),
        h('span', null, h('strong', null, 'Partager avec mon foyer'),
          h('span', { class: 'sub' }, session
            ? 'Les autres membres voient cette habitude et vos totaux, même passés, et y ajoutent leurs propres saisies. Si vous arrêtez, elle disparaît de leur app.'
            : 'Il faut d’abord se connecter, dans l’onglet Compte.'))),
      error,
      h('button', { class: 'btn primary' }, 'Enregistrer')),
    habit && h('div', { style: { marginTop: '10px' } },
      h('button', {
        class: 'btn',
        onclick: () => {
          const order = Math.max(-1, ...c.liveHabits(state).map((x) => x.order)) + 1;
          c.put(state, 'habits', { id: habit.id, archived: !habit.archived, ...(habit.archived && { order }) });
          save(); sheet.close();
        },
      }, habit.archived ? 'Réactiver' : 'Archiver (garde l’historique)'),
      h('button', {
        class: 'btn danger',
        onclick: () => {
          if (!confirm(`Supprimer « ${habit.name} » et tout son historique ?`)) return;
          c.removeHabit(state, habit.id); save(); sheet.close();
        },
      }, 'Supprimer')) || '');
}

function openHabit(id, day) {
  const habit = c.findHabit(state, id);
  if (!habit) return sheet.close();
  const today = c.dayKey();
  const totals = c.dayTotals(state, id);
  const s = c.stats(habit, totals, today);
  const entries = c.habitEntries(state, id);
  const others = session ? c.memberTotals(state, habit) : [];
  const error = h('p', { class: 'error', role: 'alert' });
  const refresh = () => { save(); const y = sheet.scrollTop; openHabit(id, day); sheet.scrollTop = y; };
  const stat = (value, label) => h('div', { class: 'stat' }, h('b', null, value), h('span', { class: 'muted' }, label));
  const plural = (n, word) => `${fmt(n)} ${word}${n > 1 && !word.endsWith('s') ? 's' : ''}`;
  const lastText = s.last ? relativeDay(s.last) : 'Jamais';

  openSheet(`${habit.emoji} ${habit.name}`.trim(),
    h('p', { class: 'muted' }, goalText(habit) + (habit.ownerId ? ` · partagée par ${ownerName(habit)}` : '')),
    h('form', {
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        const f = new FormData(e.target);
        const value = c.parseNumber(f.get('value'));
        const on = f.get('day');
        if (!value) return void (error.textContent = 'Entrez un nombre supérieur à 0.');
        if (!on || on > today) return void (error.textContent = 'Choisissez une date passée ou aujourd’hui.');
        c.addEntry(state, id, on, value);
        day = on;
        refresh();
        toast('Saisie ajoutée');
      },
    },
      h('div', { class: 'pair' },
        field(habit.unit || 'Nombre de fois', h('input', { name: 'value', inputmode: 'decimal', autocomplete: 'off', value: decimal(habit.step) })),
        field('Jour', h('input', { name: 'day', type: 'date', max: today, value: day }))),
      error,
      h('button', { class: 'btn primary' }, 'Ajouter')),
    h('h2', null, others.length ? 'Ma fréquence' : 'Fréquence'),
    h('div', { class: 'stats' },
      stat(amount(habit, s.total7), 'sur 7 jours'),
      stat(amount(habit, s.perDay), s.span === 1 ? 'en moyenne par jour' : `par jour en moyenne (${s.span} j)`),
      stat(`${s.active} / ${s.span}`, 'jours avec saisie'),
      s.streak == null ? stat(lastText, 'dernière saisie') : stat(plural(s.streak, c.PERIODS[habit.period]), 'd’affilée dans l’objectif')),
    h('h2', null, { day: '14 derniers jours', week: '12 dernières semaines', month: '12 derniers mois' }[habit.period]),
    h('div', { class: `col${habit.color}` }, ...chart(habit, totals, today)),
    ...(others.length ? [h('h2', null, 'Le foyer'), h('div', { class: 'stats' }, ...others.map((m) => {
      const o = c.stats(habit, m.totals, today);
      return h('div', { class: 'stat' }, h('b', null, m.name),
        h('span', { class: 'muted' }, `${progressText(habit, c.periodTotal(habit, m.totals, today))}, ${fmt(o.total7)} sur 7 jours`));
    }))] : []),
    h('h2', null, others.length ? 'Mes saisies' : 'Saisies'),
    entries.length
      ? h('div', null, ...entries.slice(0, 50).map((e) => h('div', { class: 'row' },
        h('span', { class: 'grow' }, relativeDay(e.day)), h('strong', null, amount(habit, e.value)),
        h('button', { class: 'icon', 'aria-label': `Supprimer ${amount(habit, e.value)}, ${relativeDay(e.day)}`, onclick: () => { c.removeEntry(state, e.id); refresh(); } }, '×'))),
        entries.length > 50 && h('p', { class: 'muted' }, 'Seules les 50 dernières saisies sont affichées.'))
      : h('p', { class: 'muted' }, 'Aucune saisie pour le moment.'));
}

function chart(habit, totals, today) {
  const rows = c.history(habit, totals, today);
  const top = Math.max(1e-9, habit.goal ?? 0, ...rows.map((r) => r.total)) * 1.05;
  const label = (r) => habit.period === 'day' ? relativeDay(r.start)
    : habit.period === 'week' ? `Du ${short(r.start)} au ${short(r.end)}`
      : dateText(r.start, { month: 'long', year: 'numeric' });
  const text = (r) => `${label(r)} : ${amount(habit, r.total)}`;
  const readout = h('p', { class: 'readout muted' });
  const bars = rows.map((r) => h('button', {
    type: 'button', 'aria-label': text(r), onclick: () => pick(r), onpointerenter: () => pick(r), onfocus: () => pick(r),
  }, h('i', { style: { height: `${(r.total / top) * 100}%` } })));
  const pick = (r) => {
    readout.textContent = text(r);
    bars.forEach((b, i) => b.setAttribute('aria-pressed', rows[i] === r));
  };
  pick(rows.at(-1));
  return [readout,
    h('div', { class: 'chart' }, ...bars, habit.goal ? h('span', { class: 'goal', style: { bottom: `${(habit.goal / top) * 100}%` } }) : null),
    h('div', { class: 'axis' }, h('span', null, short(rows[0].start)),
      habit.goal ? h('span', null, `- - objectif : ${fmt(habit.goal)}`) : null,
      h('span', null, short(rows.at(-1).start)))];
}

// --- Anecdotes et tâches : même saisie, mêmes cartes à balayer ---

const NOTES = {
  anecdotes: {
    list: () => c.visibleAnecdotes(state),
    add: c.addAnecdote,
    edit: (id, changes) => c.put(state, 'anecdotes', { id, ...changes }),
    title: 'Raconter une anecdote', editTitle: 'Modifier l’anecdote', placeholder: 'Aujourd’hui…',
    label: 'Texte de l’anecdote', missing: 'Dictez ou écrivez d’abord votre anecdote.', rows: 7,
    removed: 'Anecdote supprimée',
  },
  todos: {
    list: () => c.visibleTodos(state),
    add: c.addTodo,
    edit: (id, changes) => c.editTodo(state, id, changes),
    title: 'Ajouter une tâche', editTitle: 'Modifier la tâche', placeholder: 'Acheter du pain…',
    label: 'Texte de la tâche', missing: 'Dictez ou écrivez d’abord votre tâche.', rows: 3,
    removed: 'Tâche supprimée',
  },
};
const draftKey = (kind, userId = session?.userId) =>
  `habitudes:brouillon:${kind === 'todos' ? 'todos:' : ''}${userId ?? 'local'}`;
let stopDictation = null;
let shownAnecdotes = 30;
const heart = (on) => h('span', { 'aria-hidden': 'true' }, on ? '♥' : '♡');

function todosScreen() {
  const all = c.visibleTodos(state);
  return [
    h('h1', null, 'À faire'),
    h('button', { class: 'btn primary', 'data-key': 'todo-new', onclick: () => editNote('todos') }, 'Ajouter une tâche'),
    h('button', { class: 'btn', 'data-key': 'todo-review', disabled: !all.length, onclick: () => review('todos') },
      `Passer en revue (${all.length})`),
    h('div', { class: 'anecdotes' }, ...all.map((t) => h('article', { class: 'card' },
      h('p', { class: 'story' }, t.text),
      h('div', { class: 'row' },
        h('span', { class: 'sub grow' }, byline(t)),
        h('button', { class: 'link', 'data-key': `todo-${t.id}`, 'aria-label': `Modifier : ${t.text}`, onclick: () => editNote('todos', t) }, 'Modifier'),
        h('button', { class: 'icon', 'aria-label': `Supprimer : ${t.text}`, onclick: () => toast(NOTES.todos.removed, discard('todos', t)) }, '×'))))),
    !all.length && h('p', { class: 'muted empty' }, 'Rien à faire. Les tâches partagées sont communes : chacun peut les modifier ou les supprimer pour tout le foyer.'),
  ].filter(Boolean);
}

function anecdotesScreen() {
  const all = c.visibleAnecdotes(state);
  const week = c.lastWeek(all, c.dayKey());
  return [
    h('h1', null, 'Anecdotes'),
    h('button', { class: 'btn primary', 'data-key': 'tell', onclick: () => editNote('anecdotes') }, 'Raconter une anecdote'),
    h('button', { class: 'btn', 'data-key': 'week', disabled: !week.length, onclick: () => review('anecdotes') },
      `Consulter la dernière semaine (${week.length})`),
    h('div', { class: 'anecdotes' }, ...all.slice(0, shownAnecdotes).map(anecdoteCard)),
    !all.length && h('p', { class: 'muted empty' }, 'Dictez ou écrivez un petit moment à ne pas oublier. Vos anecdotes et celles que votre foyer partage apparaîtront ici.'),
    all.length > shownAnecdotes && h('button', { class: 'btn', onclick: () => { shownAnecdotes += 30; render(); } }, 'Afficher plus'),
  ].filter(Boolean);
}

const byline = (a) => `${a.mine ? 'Vous' : a.author} · ${relativeDay(a.day)}${a.mine && a.shared && session ? ' · partagée' : ''}`;

function anecdoteCard(a) {
  return h('article', { class: 'card' },
    h('p', { class: 'story' }, a.text),
    h('div', { class: 'row' },
      h('span', { class: 'sub grow' }, byline(a)),
      a.mine && h('button', { class: 'link', 'data-key': `story-${a.id}`, onclick: () => editNote('anecdotes', a) }, 'Modifier'),
      h('button', {
        class: 'vote', 'aria-pressed': String(a.voted), 'data-key': `vote-${a.id}`,
        'aria-label': `${a.voted ? 'Retirer mon vote' : 'Voter'}, ${a.votes} vote${a.votes > 1 ? 's' : ''}`,
        onclick: () => { c.react(state, a.id, { vote: !a.voted }); save(); },
      }, heart(a.voted), ` ${a.votes}`)));
}

// Page neuve après une dictée (voir speech.js), en revenant au même endroit.
const RESUME = 'habitudes:reprise';
function reloadTo(place) {
  try { sessionStorage.setItem(RESUME, JSON.stringify({ tab, ...place })); } catch { /* on rouvrira l'accueil */ }
  location.reload();
}
async function renewPage() {
  if (!needsFreshPage()) return;
  await micReleased();
  if (!sheet.open) reloadTo({});
}
function resume() {
  let place = null;
  try { place = JSON.parse(sessionStorage.getItem(RESUME)); sessionStorage.removeItem(RESUME); } catch { /* rien à reprendre */ }
  if (!place || !Object.hasOwn(TABS, place.tab)) return;
  tab = place.tab;
  render();
  if (!Object.hasOwn(NOTES, place.kind)) return;
  const note = place.id ? NOTES[place.kind].list().find((x) => x.id === place.id) : undefined;
  editNote(place.kind, note, place);
}

function editNote(kind, a, resumed) {
  const words = NOTES[kind];
  const key = draftKey(kind);
  const text = h('textarea', { name: 'text', rows: words.rows, maxlength: c.MAX_TEXT, 'aria-label': words.label, placeholder: words.placeholder },
    resumed?.text ?? (a ? a.text : readJson(key) ?? ''));
  const keepDraft = () => { // une fermeture par erreur ne perd pas ce qui a été dicté
    if (a) return;
    if (text.value.trim()) writeJson(key, text.value);
    else localStorage.removeItem(key);
  };
  const status = h('p', { class: 'muted', role: 'status' }, resumed ? 'Le micro est prêt : touchez Dicter pour continuer.' : 'Vous pouvez aussi écrire, ou utiliser le micro du clavier.');
  const error = h('p', { class: 'error', role: 'alert' });
  const mic = h('button', { type: 'button', class: 'btn mic' }, 'Dicter');
  const recorder = dictation({
    onText: (spoken) => { text.value = spoken.slice(0, c.MAX_TEXT); text.scrollTop = text.scrollHeight; keepDraft(); },
    onState: (on, message) => {
      mic.textContent = on ? 'Arrêter la dictée' : 'Dicter';
      mic.classList.toggle('on', on);
      status.textContent = message;
    },
  });
  mic.addEventListener('click', async (e) => {
    if (recorder.active()) return recorder.stop();
    if (!needsFreshPage()) return recorder.start(text.value);
    mic.disabled = true;
    status.textContent = 'Préparation du micro…';
    await micReleased();
    reloadTo({ kind, id: a?.id, text: text.value, shared: e.target.closest('form').elements.shared.checked });
  });
  text.addEventListener('input', () => { recorder.cancel(); keepDraft(); });
  const shared = session && resumed ? resumed.shared : a ? a.shared : !!session; // partagé par défaut ; sans compte, rien ne l'est
  const others = state.shared.members.map((m) => m.name).join(', ');
  const hint = !session ? 'Il faut d’abord se connecter, dans l’onglet Compte.'
    : a?.ownerId ? `Seul ${a.author} peut changer ce réglage.`
      : `Visible par ${others || 'les personnes que vous inviterez'}. Décochez pour garder pour vous.`;

  openSheet(a ? words.editTitle : words.title,
    h('form', {
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        recorder.cancel();
        const value = text.value.trim();
        if (!value) return void (error.textContent = words.missing);
        const share = session ? e.target.elements.shared.checked : shared;
        if (a) words.edit(a.id, { text: value, shared: share });
        else words.add(state, value, share);
        if (!a) localStorage.removeItem(key);
        save();
        sheet.close();
      },
    },
      recorder.supported ? mic : '',
      text, status,
      h('label', { class: 'check' },
        h('input', { type: 'checkbox', name: 'shared', checked: shared && !!session, disabled: !session || !!a?.ownerId }),
        h('span', null, h('strong', null, 'Partager avec mon foyer'), h('span', { class: 'sub' }, hint))),
      error,
      h('button', { class: 'btn primary' }, 'Enregistrer')),
    a ? h('button', { class: 'btn danger', style: { marginTop: '10px' }, onclick: () => { const undo = discard(kind, a); sheet.close(); toast(words.removed, undo); } }, 'Supprimer') : '');
  stopDictation = recorder.cancel;
}

// Supprime une tâche ou mon anecdote, ou masque chez moi l'anecdote d'un autre. Renvoie de quoi annuler.
function discard(kind, a) {
  if (kind === 'todos') {
    const undo = c.removeTodo(state, a.id);
    save();
    return () => { undo(state); save(); };
  }
  const { text, shared, voted } = a;
  const mine = state.anecdotes[a.id];
  if (a.mine) c.removeAnecdote(state, a.id);
  else c.react(state, a.id, { vote: false, hidden: true });
  save();
  return () => {
    if (mine) c.put(state, 'anecdotes', { id: a.id, text, shared, deleted: false });
    else c.react(state, a.id, { vote: voted });
    save();
  };
}

// Une carte à la fois : à droite pour supprimer, à gauche pour garder (et voter pour une anecdote).
function review(kind, everything = false) {
  const todos = kind === 'todos';
  const current = () => (todos ? c.visibleTodos(state) : c.lastWeek(c.visibleAnecdotes(state), c.dayKey()));
  const find = (id) => NOTES[kind].list().find((a) => a.id === id);
  const queue = current().filter((a) => todos || everything || !a.voted).map((a) => a.id);
  const deck = h('div', { class: 'deck' });
  let index = 0;

  function decide(a, keep) {
    let undo = () => {};
    if (keep && !todos) {
      c.react(state, a.id, { vote: true });
      save();
      undo = () => { c.react(state, a.id, { vote: a.voted }); save(); };
    } else if (!keep) undo = discard(kind, a);
    const at = index++;
    show();
    toast(keep ? (todos ? 'Tâche conservée' : 'Gardée, vote ajouté') : todos || a.mine ? NOTES[kind].removed : 'Anecdote masquée', () => { undo(); index = at; show(); });
  }

  function show() {
    while (index < queue.length && !find(queue[index])) index++; // supprimée entre-temps
    const a = find(queue[index]);
    if (!a) {
      const left = current().length;
      return deck.replaceChildren(h('div', { class: 'card empty' },
        h('p', null, h('strong', null, 'Vous avez tout vu.')),
        h('p', { class: 'muted' }, todos ? (left ? `Tâches restantes : ${left}.` : 'Il ne reste rien à faire.')
          : left ? 'Les anecdotes gardées restent dans la liste.' : 'Aucune anecdote sur les 7 derniers jours.'),
        left ? h('button', { class: 'btn', onclick: () => review(kind, true) }, todos ? 'Recommencer' : 'Revoir toute la semaine') : ''));
    }
    const drop = todos || a.mine ? 'Supprimer' : 'Masquer';
    const keepText = todos ? 'Conserver' : 'Garder ♥';
    const note = todos ? (a.shared && session ? 'Tâche commune : la supprimer la retire pour tout le foyer.' : '')
      : a.mine ? '' : `Masquer la retire de votre app ; ${a.author} la garde.`;
    const card = h('article', { class: 'card swipe', tabindex: 0 },
      h('span', { class: 'stamp keep', 'aria-hidden': 'true' }, keepText),
      h('span', { class: 'stamp drop', 'aria-hidden': 'true' }, drop),
      h('p', { class: 'story' }, a.text),
      h('p', { class: 'sub' }, byline(a) + (todos ? '' : ` · ${a.votes} vote${a.votes > 1 ? 's' : ''}`)));
    let done = false;
    const go = (keep) => {
      if (done) return;
      done = true;
      card.classList.add('gone');
      card.style.transform = `translateX(${keep ? -120 : 120}%) rotate(${keep ? -10 : 10}deg)`;
      setTimeout(() => { if (sheet.open && card.isConnected) decide(a, keep); }, 180);
    };
    swipe(card, go);
    card.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') go(true); if (e.key === 'ArrowRight') go(false); });
    deck.replaceChildren(
      h('p', { class: 'muted' }, `${index + 1} sur ${queue.length}`),
      card,
      h('div', { class: 'pair' },
        h('button', { class: 'btn primary', onclick: () => go(true) }, `← ${keepText}`),
        h('button', { class: 'btn danger', onclick: () => go(false) }, `${drop} →`)),
      note && h('p', { class: 'muted note' }, note));
  }

  openSheet(todos ? 'À faire' : 'Les 7 derniers jours', deck);
  show();
}

function swipe(card, go) {
  let startX = null, x = 0, startedAt = 0;
  const move = (dx) => {
    x = dx;
    card.style.transform = dx ? `translateX(${dx}px) rotate(${dx / 30}deg)` : '';
    card.style.setProperty('--keep', Math.min(1, Math.max(0, -dx / 90)));
    card.style.setProperty('--drop', Math.min(1, Math.max(0, dx / 90)));
  };
  card.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button) return;
    startX = e.clientX; startedAt = e.timeStamp;
    card.setPointerCapture(e.pointerId);
    card.classList.add('drag');
  });
  card.addEventListener('pointermove', (e) => { if (startX != null) move(e.clientX - startX); });
  const end = (e) => {
    if (startX == null) return;
    startX = null;
    card.classList.remove('drag');
    const fast = Math.abs(x) > 40 && Math.abs(x) / (e.timeStamp - startedAt) > 0.6;
    if (e.type === 'pointerup' && (Math.abs(x) > 100 || fast)) go(x < 0);
    else move(0);
  };
  card.addEventListener('pointerup', end);
  card.addEventListener('pointercancel', end); // l'iPhone a pris le geste pour un défilement
}

// --- Compte ---

function signInSheet(create = false) {
  const error = h('p', { class: 'error', role: 'alert' });
  const onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    const button = e.target.querySelector('.primary');
    button.disabled = true;
    error.textContent = '';
    try {
      signedIn(await api(create ? 'signup' : 'login', body));
    } catch (err) {
      error.textContent = err.message;
    }
    button.disabled = false;
  };
  openSheet(create ? 'Créer un compte' : 'Connexion', h('form', { onsubmit, novalidate: true },
    field('Prénom', h('input', { name: 'name', autocomplete: 'username', maxlength: 40, value: session?.name })),
    field('Mot de passe', h('input', { name: 'password', type: 'password', autocomplete: create ? 'new-password' : 'current-password' })),
    create && h('p', { class: 'muted' }, '10 caractères au moins. Notez-le : il ne peut pas être récupéré.') || '',
    create && field('Code d’invitation', h('input', { name: 'code', autocomplete: 'off', autocapitalize: 'characters', value: invitation })) || '',
    create && h('p', { class: 'muted' }, 'Laissez vide pour le tout premier compte.') || '',
    error,
    h('button', { class: 'btn primary' }, create ? 'Créer mon compte' : 'Se connecter')),
  h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: () => signInSheet(!create) },
    create ? 'J’ai déjà un compte' : 'Créer un compte'));
}

function signedIn(s) {
  if (session?.userId !== s.userId) {
    const local = session ? c.emptyState() : state;
    const hasLocal = c.KINDS.some((kind) => Object.values(local[kind]).some((x) => !x.deleted));
    const move = hasLocal && confirm(`Ajouter les données déjà saisies sur ce téléphone au compte de ${s.name} ?\n\n« Annuler » les laisse de côté, sans les effacer.`);
    setSession(s);
    state = load(s.userId);
    if (move) {
      state = c.merge(state, local, { send: true });
      writeJson(dataKey(s.userId), state);
      localStorage.removeItem(dataKey());
    }
  }
  expired = false;
  syncStatus = 'Synchronisation…';
  sheet.close();
  syncNow();
}

async function signOut() {
  const old = session;
  clearTimeout(syncTimer);
  await syncNow();
  if (session?.userId !== old.userId) return;
  const kept = Object.keys(state.dirty).length > 0;
  if (kept && !confirm('Certaines saisies n’ont pas été envoyées. Elles resteront sur ce téléphone et repartiront à votre prochaine connexion. Se déconnecter ?')) return;
  setSession(null);
  if (!kept) localStorage.removeItem(dataKey(old.userId));
  for (const kind of Object.keys(NOTES)) localStorage.removeItem(draftKey(kind, old.userId));
  state = load();
  syncStatus = '';
  expired = false;
  render();
  api('logout').catch(() => {});
}

// --- Partage et sauvegarde ---

const appUrl = () => location.origin + location.pathname;

async function inviteSheet() {
  let code;
  try { ({ code } = await api('invite')); } catch (e) { return toast(e.message); }
  const url = `${appUrl()}#invitation-${code}`;
  openSheet('Inviter quelqu’un',
    h('p', null, 'Cette personne pourra créer son compte et voir les habitudes que vous partagez. Le code sert une seule fois, pendant 7 jours.'),
    h('p', { class: 'code' }, code),
    h('ol', { class: 'muted' },
      h('li', null, 'Elle ouvre le lien dans Safari, puis Partager > Sur l’écran d’accueil.'),
      h('li', null, 'Elle ouvre l’app depuis la nouvelle icône.'),
      h('li', null, 'Dans Compte > Créer un compte, elle entre le code.')),
    h('button', {
      class: 'btn primary',
      onclick: () => shareLink(`Rejoins-moi sur Notre app famille. Ouvre le lien dans Safari, puis Partager > Sur l’écran d’accueil. Dans l’app : Compte > Créer un compte, avec le code ${code}.`, url),
    }, 'Envoyer l’invitation'));
}

async function shareLink(text, url) {
  try {
    if (navigator.share) return await navigator.share({ title: 'Notre app famille', text, url });
    await navigator.clipboard.writeText(`${text} ${url}`);
    toast('Texte copié');
  } catch (e) {
    if (e.name !== 'AbortError') toast(url);
  }
}

async function exportData() {
  const file = new File([JSON.stringify(Object.fromEntries(c.KINDS.map((kind) => [kind, state[kind]])))], `app-famille-${c.dayKey()}.json`, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  h('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function importData() {
  const input = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    let backup = null;
    try { backup = c.normalize(JSON.parse(await input.files[0].text())); } catch { /* signalé ci-dessous */ }
    input.remove();
    if (!backup || !c.KINDS.some((kind) => Object.keys(backup[kind]).length)) return toast('Ce fichier n’est pas une sauvegarde valide.');
    state = c.restore(state, backup);
    save();
    toast('Sauvegarde restaurée');
  });
  input.addEventListener('cancel', () => input.remove());
  document.body.append(input);
  input.click();
}

// --- Démarrage ---

addEventListener('storage', (e) => { // app ouverte dans deux onglets
  if (e.key === SESSION) return location.reload();
  if (e.key === dataKey(session?.userId) && e.newValue) {
    state = c.merge(state, load(session?.userId));
    render();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (!sheet.open) render(); // le jour a pu changer
  syncNow();
});
addEventListener('online', syncNow);
setInterval(() => { if (!document.hidden) syncNow(); }, 60000); // saisies des autres membres

if (invitation && !session) { tab = 'account'; render(); signInSheet(true); } else { render(); resume(); }
syncNow();
navigator.storage?.persist?.();
navigator.serviceWorker?.register('sw.js').catch(() => {});
