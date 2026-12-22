import * as c from './core.js';
import { createClient } from './sync.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const $ = (id) => document.getElementById(id);
const [main, tabs, sheet, toastBox] = ['main', 'tabs', 'sheet', 'toast'].map($);

// Le lien de confirmation d'e-mail ramène ici avec des jetons : on ne les garde pas dans l'URL.
if (/access_token|error_code/.test(location.hash)) history.replaceState(null, '', location.pathname);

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
function toast(text) {
  // Une feuille ouverte passe au-dessus de tout : le message doit être dedans pour être vu.
  (sheet.open ? sheet : document.body).append(toastBox);
  toastBox.textContent = text;
  toastBox.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('on'), 3000);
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

const client = SUPABASE_URL && SUPABASE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_KEY, { getSession: () => session, setSession })
  : null;
let syncTimer, running = null;
function scheduleSync() {
  if (!client || !session) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 1500);
}
async function syncNow() {
  if (!client || !session) return false;
  if (running) { // une modification a pu arriver pendant l'envoi en cours
    await running;
    return syncNow();
  }
  const { userId } = session;
  running = client.sync(userId, (remote) => {
    state = c.merge(state, remote);
    writeJson(dataKey(userId), state);
    return state;
  }).then(() => {
    syncStatus = `Synchronisé à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`;
    return true;
  }, (e) => {
    if (e.code !== 'signed_out') syncStatus = `${e.message} Vos saisies restent enregistrées sur ce téléphone.`;
    return false;
  });
  const ok = await running;
  running = null;
  render();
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

const TABS = { today: 'Saisie', habits: 'Habitudes', account: 'Compte' };

function render() {
  const focused = document.activeElement?.dataset?.key;
  tabs.replaceChildren(...Object.entries(TABS).map(([id, label]) => h('button', {
    'aria-current': tab === id && 'page', 'data-key': `tab-${id}`,
    onclick: () => { tab = id; viewedDay = null; render(); scrollTo(0, 0); },
  }, label)));
  main.replaceChildren(...{ today: todayScreen, habits: habitsScreen, account: accountScreen }[tab]());
  if (focused && !sheet.open) document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function todayScreen() {
  const today = c.dayKey();
  const day = viewedDay ?? today;
  const move = (n) => { const d = c.addDays(day, n); viewedDay = d >= today ? null : d; render(); };
  const habits = c.liveHabits(state);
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
    habit.goal ? h('div', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${ratio * 100}%` } })) : null);
}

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
        h('span', { class: 'grow' }, h('span', { class: 'name' }, habit.name), h('span', { class: 'sub' }, goalText(habit))))),
    i == null ? null : [
      h('button', { class: 'icon', 'aria-label': `Monter ${habit.name}`, 'data-key': `up-${habit.id}`, disabled: i === 0, onclick: () => swap(i, i - 1) }, '↑'),
      h('button', { class: 'icon', 'aria-label': `Descendre ${habit.name}`, 'data-key': `down-${habit.id}`, disabled: i === habits.length - 1, onclick: () => swap(i, i + 1) }, '↓')]);
  return [
    h('h1', null, 'Mes habitudes'),
    ...habits.map(row),
    h('button', { class: 'btn primary', 'data-key': 'new', onclick: () => editHabit() }, 'Nouvelle habitude'),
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
      h('strong', null, 'Partager l’app'),
      h('p', { class: 'muted' }, 'Le lien ne contient aucune de vos données. Chaque personne a ses propres habitudes et ses propres saisies.'),
      h('button', { class: 'btn', onclick: shareApp }, 'Envoyer le lien')),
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
      h('p', { class: 'muted', style: { overflowWrap: 'anywhere' } }, session.email),
      h('p', { class: 'muted', role: 'status' }, syncStatus || 'Synchronisation en attente.'),
      client && h('button', { class: 'btn', 'data-key': 'sync', onclick: syncNow }, 'Synchroniser maintenant'),
      h('button', { class: 'btn danger', onclick: signOut }, 'Se déconnecter'),
    ].filter(Boolean);
  }
  return [
    h('strong', null, 'Sans compte'),
    h('p', { class: 'muted' }, 'Vos données sont enregistrées uniquement sur ce téléphone.',
      client ? ' Connectez-vous pour les retrouver sur un autre appareil.' : ' La connexion n’est pas activée sur cette version de l’app.'),
    client && h('button', { class: 'btn primary', onclick: () => signInSheet() }, 'Se connecter ou créer un compte'),
  ].filter(Boolean);
}

// --- Feuilles ---

function openSheet(title, ...content) {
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
sheet.addEventListener('close', () => { document.body.append(toastBox); render(); });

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
  const habit = state.habits[id];
  if (!habit || habit.deleted) return sheet.close();
  const today = c.dayKey();
  const totals = c.dayTotals(state, id);
  const s = c.stats(habit, totals, today);
  const entries = c.habitEntries(state, id);
  const error = h('p', { class: 'error', role: 'alert' });
  const refresh = () => { save(); const y = sheet.scrollTop; openHabit(id, day); sheet.scrollTop = y; };
  const stat = (value, label) => h('div', { class: 'stat' }, h('b', null, value), h('span', { class: 'muted' }, label));
  const plural = (n, word) => `${fmt(n)} ${word}${n > 1 && !word.endsWith('s') ? 's' : ''}`;
  const lastText = s.last ? relativeDay(s.last) : 'Jamais';

  openSheet(`${habit.emoji} ${habit.name}`.trim(),
    h('p', { class: 'muted' }, goalText(habit)),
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
    h('h2', null, 'Fréquence'),
    h('div', { class: 'stats' },
      stat(amount(habit, s.total7), 'sur 7 jours'),
      stat(amount(habit, s.perDay), s.span === 1 ? 'en moyenne par jour' : `par jour en moyenne (${s.span} j)`),
      stat(`${s.active} / ${s.span}`, 'jours avec saisie'),
      s.streak == null ? stat(lastText, 'dernière saisie') : stat(plural(s.streak, c.PERIODS[habit.period]), 'd’affilée dans l’objectif')),
    h('h2', null, { day: '14 derniers jours', week: '12 dernières semaines', month: '12 derniers mois' }[habit.period]),
    h('div', { class: `col${habit.color}` }, ...chart(habit, totals, today)),
    h('h2', null, 'Saisies'),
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

// --- Compte ---

function signInSheet() {
  const error = h('p', { class: 'error', role: 'alert' });
  const onsubmit = async (e) => {
    e.preventDefault();
    const create = e.submitter?.value === 'create';
    const f = new FormData(e.target);
    const email = f.get('email').trim();
    const password = f.get('password');
    if (!email || !password) return void (error.textContent = 'Entrez votre e-mail et votre mot de passe.');
    if (create && password.length < 8) return void (error.textContent = 'Choisissez un mot de passe d’au moins 8 caractères.');
    const buttons = e.target.querySelectorAll('button');
    buttons.forEach((b) => (b.disabled = true));
    error.textContent = '';
    try {
      const s = await (create ? client.signUp(email, password) : client.signIn(email, password));
      if (s) signedIn(s);
      else error.textContent = 'Compte créé. Ouvrez le lien reçu par e-mail, puis revenez ici et touchez « Se connecter ».';
    } catch (err) {
      error.textContent = err.message;
    }
    buttons.forEach((b) => (b.disabled = false));
  };
  openSheet('Connexion', h('form', { onsubmit, novalidate: true },
    field('E-mail', h('input', { name: 'email', type: 'email', autocomplete: 'username', autocapitalize: 'none' })),
    field('Mot de passe', h('input', { name: 'password', type: 'password', autocomplete: 'current-password' })),
    error,
    h('button', { class: 'btn primary', value: 'login' }, 'Se connecter'),
    h('button', { class: 'btn', value: 'create' }, 'Créer un compte')));
}

function signedIn(s) {
  const local = state;
  const hasLocal = Object.values(local.habits).some((x) => !x.deleted);
  const move = hasLocal && confirm(`Ajouter les habitudes déjà saisies sur ce téléphone au compte ${s.email} ?\n\n« Annuler » les laisse de côté, sans les effacer.`);
  setSession(s);
  state = load(s.userId);
  if (move) {
    state = c.merge(state, local);
    writeJson(dataKey(s.userId), state);
    localStorage.removeItem(dataKey());
  }
  syncStatus = 'Synchronisation…';
  sheet.close();
  syncNow();
}

async function signOut() {
  const old = session;
  clearTimeout(syncTimer);
  const synced = await syncNow();
  if (session?.userId !== old.userId) return;
  if (!synced && !confirm('Certaines saisies n’ont peut-être pas été envoyées. Elles resteront sur ce téléphone et repartiront à votre prochaine connexion. Se déconnecter ?')) return;
  const last = session;
  setSession(null);
  if (synced) localStorage.removeItem(dataKey(old.userId));
  state = load();
  syncStatus = '';
  render();
  client?.signOut(last);
}

// --- Partage et sauvegarde ---

async function shareApp() {
  const url = location.origin + location.pathname;
  try {
    if (navigator.share) return await navigator.share({ title: 'Habitudes', text: 'Une app pour suivre tes habitudes. Ouvre le lien dans Safari, puis Partager > Sur l’écran d’accueil.', url });
    await navigator.clipboard.writeText(url);
    toast('Lien copié');
  } catch (e) {
    if (e.name !== 'AbortError') toast(`Lien : ${url}`);
  }
}

async function exportData() {
  const file = new File([JSON.stringify(state)], `habitudes-${c.dayKey()}.json`, { type: 'application/json' });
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
    if (!backup || !Object.keys(backup.habits).length) return toast('Ce fichier n’est pas une sauvegarde valide.');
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

render();
syncNow();
navigator.storage?.persist?.();
navigator.serviceWorker?.register('sw.js').catch(() => {});
