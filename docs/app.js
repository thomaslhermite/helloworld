import * as c from './core.js';
import { party } from './party.js';
import { api } from './sync.js';
import { dictation, keyboardMic } from './speech.js';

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
const load = (userId) => Object.assign(c.normalize(readJson(dataKey(userId))), { me: userId ?? null });
let state = load(session?.userId);
let tab = 'home';
let progressDay = null; // le jour montré par « Avancement » ; null = aujourd'hui
let progressMove = 0; // -1 ou 1 : l'animation du prochain affichage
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
  const wasExpired = expired;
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
      const { email, admin } = reply.account ?? session;
      if (session.email !== email || session.admin !== admin) {
        setSession({ ...session, email, admin });
        changed = true;
      }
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
  if (changed || expired !== wasExpired) render();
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
const PERIOD_NOW = { day: 'ce jour', week: 'cette semaine', month: 'ce mois', quarter: 'ce trimestre' };
function progressText(habit, total) {
  if (habit.goal == null) return `${amount(habit, total)} ${PERIOD_NOW[habit.period]}`;
  const base = `${fmt(total)} / ${habit.direction === 'max' ? 'max ' : ''}${amount(habit, habit.goal)} ${PERIOD_NOW[habit.period]}`;
  if (habit.direction === 'max') return total > habit.goal ? `${base} · dépassé` : base;
  return total >= habit.goal ? `${base} · atteint ✓` : base;
}
const icon = (habit) => h('span', { class: 'emoji', 'aria-hidden': 'true' }, habit.emoji || h('i', { class: 'dot' }));

// --- Écrans ---

const TABS = { home: 'Accueil', habits: 'Habitudes', meals: 'Repas', anecdotes: 'Anecdotes', todos: 'À faire' };

// Redessiner sous un doigt posé ferait perdre le toucher : on attend qu'il soit levé.
let pressing = false;
let renderLater = false;
addEventListener('pointerdown', () => { pressing = true; }, true);
for (const type of ['pointerup', 'pointercancel', 'blur']) {
  addEventListener(type, (e) => {
    if (type === 'blur' && e.target !== window) return;
    pressing = false;
    if (renderLater) setTimeout(() => { if (renderLater) render(); }, 80); // après le clic qui suit
  }, true);
}

function render() {
  renderLater = pressing || (tab === 'home' && document.activeElement === word); // on attend la fin de la saisie
  if (renderLater) return;
  if (tab === 'habits' && document.activeElement?.classList.contains('filter')) return refreshHabits();
  const focused = document.activeElement?.dataset?.key;
  tabs.replaceChildren(...Object.entries(TABS).map(([id, label]) => h('button', {
    'aria-current': tab === id && 'page', 'data-key': `tab-${id}`,
    class: id === 'home' && 'home', onclick: () => goTo(id),
  }, drawing(id), h('span', null, label))));
  main.replaceChildren(settingsButton(), ...{ home: homeScreen, habits: habitsScreen, meals: mealsScreen, anecdotes: anecdotesScreen, todos: todosScreen, account: accountScreen }[tab]());
  if (focused && !sheet.open) document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

const DRAWINGS = {
  gear: [
    'M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z',
    'M19.4 13.5a7.6 7.600 0 0 0 0-3l2-1.500-2-3.500-2.400 1a7.600 7.600 0 0 0-2.600-1.500L14 2.500h-4l-.4 2.500A7.600 7.600 0 0 0 7 6.500l-2.400-1-2 3.500 2 1.500a7.600 7.600 0 0 0 0 3l-2 1.500 2 3.500 2.400-1a7.600 7.600 0 0 0 2.600 1.500l.4 2.500h4l.4-2.500a7.600 7.600 0 0 0 2.600-1.500l2.400 1 2-3.500Z',
  ],
  home: ['M3.500 11.500 12 4l8.500 7.500', 'M6 9.500V20h4.500v-5.500h3V20H18V9.500'],
  habits: ['M4.500 10.500A7.800 7.800 0 0 1 18.600 7.500', 'M19 3.800v4h-4', 'M19.500 13.500A7.800 7.800 0 0 1 5.400 16.500', 'M5 20.200v-4h4', 'm9.300 12.200 2 2 3.600-4'],
  meals: ['M7 3.500v17M4 3.500v4.500a3 3 0 0 0 6 0V3.500', 'M17 20.500v-17c-2.300 1-3.500 3.700-3.500 7.500v2H17'],
  anecdotes: ['M12 4c5 0 8.500 2.800 8.500 6.600S17 17.200 12 17.200c-.8 0-1.600-.1-2.300-.2L5 20.500l1.200-5C4.500 14.300 3.500 12.600 3.500 10.600 3.500 6.800 7 4 12 4Z', 'M8.300 10.700h.01M12 10.700h.01M15.700 10.700h.01'],
  stats: ['M5 20v-7M12 20V5M19 20v-11'],
  search: ['M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13Z', 'M15.300 15.300 20.500 20.500'],
  todos: ['m4 6.500 1.500 1.500L8 5.200M4 12.500 5.500 14 8 11.200M4 18.500 5.500 20 8 17.200', 'M11.500 7H20M11.500 13H20M11.500 19H20'],
};
const svg = (tag, attrs, ...children) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
};
const drawing = (name) => svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, ...DRAWINGS[name].map((d) => svg('path', { d })));

// Compte et réglages : une roue discrète en haut de chaque écran plutôt qu'un onglet.
function settingsButton() {
  return h('button', {
    class: `gear${expired ? ' alert' : ''}`, 'data-key': 'settings', 'aria-current': tab === 'account' && 'page',
    'aria-label': expired ? 'Compte et réglages : reconnexion nécessaire' : 'Compte et réglages',
    onclick: () => goTo('account'),
  }, drawing('gear'));
}

function goTo(id) {
  tab = id;
  query = '';
  viewedDay = progressDay = null;
  render();
  scrollTo(0, 0);
}

const GAUGE_NAMES = { day: ['Jour', 'Quotidien'], week: ['7 jours', 'Hebdo'], month: ['30 jours', 'Mensuel'] };

// Le détail d'un rond : ce qui est fait, par qui, et ce qui ne l'est pas. Lecture seule, comme celui du curseur.
function openGauge({ period, items, done, total }, today) {
  const past = today !== c.dayKey();
  const by = (habit, from) => {
    if (!session) return null;
    const names = c.isCommon(habit) ? contributions(habit).filter((m) => c.sumRange(m.totals, from, today) > 0).map((m) => m.name) : ['Vous'];
    return `par ${names.map((n) => (n === 'Vous' ? 'vous' : n)).join(' et ')}`;
  };
  // L'ancienneté, la complexité et la pastille sont celles de l'onglet Habitudes ; le classement reste celui de l'anneau.
  const line = ({ habit, from, total: sum, done: ok, skipped }) => {
    const status = dotOf(habit, today) ?? { color: 'todo', label: 'À faire' };
    const since = c.daysSince(totalsOf(state, habit), today);
    const progress = habit.recurring && habit.goal <= habit.step ? '' : `${fmt(sum)} / ${amount(habit, habit.goal)}`;
    const points = pointsOf(habit);
    return h('div', { class: 'row' }, h('span', { class: 'emoji', 'aria-hidden': 'true' }, habit.emoji || habit.name[0]),
      h('span', { class: 'grow' }, h('strong', null, habit.name),
        h('span', { class: 'sub' }, [habit.period === 'quarter' && 'Sur 3 mois', skipped && NOT_NOW[habit.period], !ok && !skipped && progress,
          past ? '' : since === 0 ? 'Aujourd’hui' : sinceText(since), ok && by(habit, from)].filter(Boolean).join(' · '))),
      habit.recurring ? h('span', { class: 'worth', role: 'img', 'aria-label': [EFFORT_NAMES[habit.effort], points && plural(points, 'point')].filter(Boolean).join(', ') },
        points ? h('span', { class: 'points' }, pointsText(points)) : null, effortBars(habit.effort)) : null,
      h('span', { class: `dot ${status.color}`, role: 'img', 'aria-label': status.label }));
  };
  const section = (title, list) => (list.length ? [h('h3', null, title), h('div', { class: 'card list' }, ...list.map(line))] : []);
  openSheet(`${period === 'day' ? relativeDay(today) : GAUGE_NAMES[period][0]}${total ? ` · ${done}/${total}` : ''}`,
    past && period !== 'day' ? h('p', { class: 'muted' }, `Jusqu’au ${dateText(today, { weekday: 'long', day: 'numeric', month: 'long' })}.`) : null,
    ...(items.length ? [...section(past ? 'Pas fait' : 'À faire', items.filter((x) => !x.done && !x.skipped)), ...section('Fait', items.filter((x) => x.done)),
      ...section('Pas nécessaire', items.filter((x) => x.skipped))]
      : [h('p', { class: 'muted' }, `Aucune habitude ${{ day: state.shared.members.length ? 'quotidienne commune' : 'quotidienne', week: 'hebdomadaire', month: 'mensuelle' }[period]} avec un objectif à atteindre.`)]));
}

// Le détail du curseur : une ligne par habitude, une colonne par personne.
function openShares(people) {
  const rows = [...c.liveHabits(state), ...c.sharedHabits(state)]
    .map((habit) => ({ habit, times: people.map((p) => p.habits.get(habit.id) ?? 0), extras: people.map((p) => p.extras.get(habit.id) ?? 0) }))
    .map((x) => ({ ...x, points: x.times.reduce((a, b) => a + b, 0) * x.habit.effort + x.extras.reduce((a, b) => a + b, 0) }))
    .filter((x) => x.points > 0)
    .sort((a, b) => b.points - a.points);
  const challenges = people.flatMap((p) => [...p.challenges.values()].map((x) => ({ x, by: p })));
  openSheet('Qui a fait quoi · 7 jours', rows.length || challenges.length
    ? h('table', { class: 'shares' },
      h('thead', null, h('tr', null, h('td', null), ...people.map((p) => h('th', { scope: 'col' }, p.name)))),
      h('tbody', null, ...rows.map(({ habit, times, extras }) => h('tr', null,
        h('th', { scope: 'row' }, `${habit.emoji} ${habit.name}`.trim(), h('small', null, `${pts(habit.effort)} à chaque fois`)),
        ...times.map((n, i) => h('td', null, ...(n ? [h('b', null, fmt(n * habit.effort + extras[i])), h('small', null, `${fmt(n)} fois${extras[i] ? ` · ⭐ +${extras[i]}` : ''}`)] : ['–']))))),
        ...challenges.map(({ x, by }) => h('tr', null, h('th', { scope: 'row' }, `⚡ ${x.text}`, h('small', null, `Défi, ${pts(x.max)} au maximum`)),
          ...people.map((p) => h('td', null, p === by ? h('b', null, fmt(x.points)) : '–'))))),
      h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, 'Total des points'),
        ...people.map((p) => h('td', null, h('b', null, fmt(p.points)), h('small', null, `${fmt(p.count)} fois`))))))
    : h('p', { class: 'muted' }, 'Aucune habitude récurrente partagée ni défi ces 7 derniers jours.'));
}

function gauge(data, day, flame) {
  const { period, items, done, total } = data;
  const [name, every] = GAUGE_NAMES[period];
  const length = 2 * Math.PI * 50;
  const percent = total ? Math.floor((done / total) * 100) : 0; // jamais arrondi vers le haut : 80 % veut dire flamme
  const circle = (cls, dash) => svg('circle', { class: cls, cx: 60, cy: 60, r: 50, 'stroke-dasharray': dash, transform: 'rotate(-90 60 60)' });
  const angle = (c.FLAME * 360 - 90) * Math.PI / 180;
  const at = (r) => [60 + r * Math.cos(angle), 60 + r * Math.sin(angle)].map((x) => x.toFixed(1));
  const [[x1, y1], [x2, y2]] = [at(42), at(58)];
  return h('button', {
    class: `gauge ${period}`, 'data-key': `gauge-${period}`, onclick: () => openGauge(data, day),
    'aria-label': `${name}, ${every.toLowerCase()} : ${total ? `${percent} %, ${done} sur ${total}` : items.length ? 'rien de nécessaire' : 'aucune habitude'}. Voir le détail`,
  },
    svg('svg', { viewBox: '0 0 120 120' }, circle('track-ring', 'none'),
      ...(done ? [circle('ring', `${(length * done) / total} ${length}`)] : []),
      ...(flame && total ? [svg('line', { class: 'flame-mark', x1, y1, x2, y2 })] : []),
      svg('text', { x: 60, y: total ? 65 : 69, 'text-anchor': 'middle' }, total ? `${percent}%` : '–'),
      ...(total ? [svg('text', { class: 'count', x: 60, y: 84, 'text-anchor': 'middle' }, `${done}/${total}`)] : [])),
    h('strong', null, name), h('span', { class: 'sub' }, `(${every})`));
}
// Où en est la flamme ce jour-là ?
function flameLine({ done, total, items }, day, today) {
  const missing = Math.ceil(total * c.FLAME - 1e-9) - done;
  if (!total) return items.length ? 'Rien de nécessaire ce jour-là' : 'Aucune tâche quotidienne commune';
  if (missing <= 0) return day === today ? '🔥 Flamme gagnée pour aujourd’hui' : '🔥 Flamme gagnée ce jour-là';
  if (day === today) return `🔥 Encore ${plural(missing, 'tâche')} pour la flamme`;
  if (streaks(today).flame.days.get(day) === 'joker') return '🃏 Un joker a sauvé la flamme';
  return `Il manquait ${plural(missing, 'tâche')} pour la flamme`;
}
function progressCard(today) {
  const couple = !!session && state.shared.members.length === 1;
  const first = c.progressStart(state, today);
  const day = progressDay && progressDay >= first && progressDay < today ? progressDay : today;
  const go = (n) => {
    const next = c.addDays(day, n);
    if (next < first || next > today) return;
    progressDay = next === today ? null : next;
    progressMove = n;
    render();
  };
  const rings = c.progress(state, day, totalsOf, couple);
  const card = h('div', { class: `card${progressMove ? ' moved' : ''}` },
    h('div', { class: 'gauges' }, ...rings.map((x) => gauge(x, day, couple && x.period === 'day'))),
    couple ? h('p', { class: 'flame-line', role: 'status' }, flameLine(rings[0], day, today)) : null,
    day === today ? null : h('button', { class: 'btn', 'data-key': 'fix-day', onclick: () => { goTo('habits'); viewedDay = day; render(); } }, 'Corriger ce jour'));
  card.style.setProperty('--from', progressMove < 0 ? '-24%' : '24%');
  progressMove = 0;
  const box = h('div', { class: 'progress' },
    h('div', { class: 'days' },
      h('button', { class: 'icon', 'aria-label': 'Avancement du jour précédent', 'data-key': 'progress-prev', disabled: day === first, onclick: () => go(-1) }, '‹'),
      h('strong', null, relativeDay(day)),
      h('button', { class: 'icon', 'aria-label': 'Avancement du jour suivant', 'data-key': 'progress-next', disabled: day === today, onclick: () => go(1) }, '›')),
    card);
  swipePages(box, go);
  return box;
}

// À deux, un curseur qui penche vers la personne qui en a fait le plus ; à plus, une ligne par personne.
function sharesCard(people) {
  const attrs = { class: 'card shares-card', 'data-key': 'shares', onclick: () => openShares(people) };
  if (people.length !== 2) {
    return h('button', attrs, ...people.map((p) => h('span', { class: 'row' }, h('span', { class: 'grow' }, p.name, h('span', { class: 'sub' }, `${fmt(p.count)} fois`)), h('strong', null, fmt(p.points)))));
  }
  const [a, b] = people;
  const sum = a.points + b.points;
  return h('button', attrs,
    h('span', { class: 'duo' },
      h('span', null, h('b', null, fmt(a.points)), ` ${a.name}`, h('span', { class: 'sub' }, `${fmt(a.count)} fois`)),
      h('span', null, `${b.name} `, h('b', null, fmt(b.points)), h('span', { class: 'sub' }, `${fmt(b.count)} fois`))),
    h('span', { class: 'cursor', 'aria-hidden': 'true' }, h('i', { style: { left: `${sum ? (b.points / sum) * 100 : 50}%` } })),
    cursorCurve(people));
}

// La courbe monte vers la personne de gauche du curseur, descend vers celle de droite ; au milieu, 50-50.
function cursorCurve(people) {
  const today = c.dayKey();
  const list = c.evolution(state, people, today);
  const title = h('span', { class: 'curve-title' }, 'Évolution sur 2 mois');
  if (list.length < 2) return h('span', { class: 'curve' }, title, h('span', { class: 'sub' }, 'La courbe se dessine jour après jour, à minuit.'));
  const W = 236, H = 132, left = 3, right = W - 9, top = 9, bottom = H - 23, middle = (top + bottom) / 2;
  const span = Math.max(14, c.daysBetween(list[0].day, today));
  const reach = list.every((p) => Math.abs(p.share - 0.5) <= 0.3) ? 0.3 : 0.5; // échelle : 80 % ou 100 %
  const x = (day) => right - ((right - left) * c.daysBetween(day, today)) / span;
  const y = (share) => middle - ((share - 0.5) / reach) * (middle - top);
  const points = list.map((p) => `${x(p.day).toFixed(1)},${y(p.share).toFixed(1)}`);
  const line = `M${points.join('L')}`;
  const area = `${line}L${right},${middle}L${x(list[0].day).toFixed(1)},${middle}Z`;
  const half = (id, from) => svg('clipPath', { id }, svg('rect', { x: 0, y: from, width: W, height: H / 2 }));
  const last = list.at(-1);
  const label = (day, anchor) => svg('text', { x: x(day), y: H - 4, 'text-anchor': anchor }, short(day));
  const start = c.addDays(today, -span);
  const pole = (p) => h('span', { class: 'pole' }, h('i'), h('span', { class: 'who' }, p.name), ` ${reach === 0.3 ? 80 : 100} %`);
  const said = (p) => `${dateText(p.day, { day: 'numeric', month: 'long' })}, ${people.map((q, i) => `${q.name} ${fmt(p.points[i])}`).join(', ')}`;
  return h('span', { class: 'curve' }, title, h('span', { class: 'curve-row' },
    h('span', { class: 'poles', 'aria-hidden': 'true' }, pole(people[0]), h('span', null, '50-50'), pole(people[1])),
    svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Évolution du curseur. ${said(list[0])}. ${said(last)}.` },
      half('curve-up', middle - H / 2), half('curve-down', middle),
      svg('path', { class: 'up', d: area, 'clip-path': 'url(#curve-up)' }), svg('path', { class: 'down', d: area, 'clip-path': 'url(#curve-down)' }),
      svg('line', { x1: left, x2: right, y1: middle, y2: middle }),
      svg('path', { class: 'line', d: line }), svg('circle', { cx: x(last.day), cy: y(last.share), r: 5.5 }),
      label(start, 'start'), label(c.addDays(start, Math.round(span / 2)), 'middle'), label(today, 'end'))));
}

const pts = (n) => `${n} pt${n > 1 ? 's' : ''}`;
const untilText = (day, today) => {
  const left = c.daysBetween(today, day);
  if (left < 0) return 'délai dépassé';
  if (left < 2) return left ? 'jusqu’à demain' : 'jusqu’à ce soir';
  return left < 7 ? `jusqu’à ${dateText(day, { weekday: 'long' })}` : `jusqu’au ${dateText(day, { day: 'numeric', month: 'long' })}`;
};

// La pastille de qui a lancé le défi, dans sa couleur du curseur.
function launcherFace(x) {
  const people = couple();
  const i = people.findIndex((p) => (p.id === 'me') === x.mine);
  return h('span', { class: `face mini${i ? ' second' : ''}`, 'aria-hidden': 'true' }, [...people[i].name][0].toUpperCase());
}

function challengeCards(today) {
  const other = state.shared.members[0];
  if (!session || !other) return [];
  const set = (x, changes, text) => {
    const { step } = x;
    c.editChallenge(state, x.id, changes);
    save();
    if (text) toast(text, () => { c.editChallenge(state, x.id, { step, deleted: false }); save(); });
  };
  const button = (x, label, onclick, primary = true) => h('button', { class: `btn${primary ? ' primary' : ''}`, 'data-key': `${label}-${x.id}`, onclick }, label);
  const card = (x) => {
    const late = x.until < today;
    const remove = (label) => h('button', { class: 'link', 'aria-label': `${label} : ${x.text}`, onclick: () => set(x, { deleted: true }, 'Défi retiré') }, label);
    const when = untilText(x.until, today);
    const [sub, ...actions] = x.mine ? {
      sent: () => [late ? `${other.name} n’a pas répondu à temps` : `${other.name} n’a pas encore répondu · ${when}`, remove('Retirer')],
      refused: () => [`${other.name} ne relève pas ce défi`, remove('Retirer')],
      accepted: () => [`Relevé par ${other.name} · ${when}`, late ? button(x, 'Donner la note', () => rateChallenge(x, other)) : remove('Annuler le défi')],
      done: () => [`${other.name} dit que c’est fait`, button(x, 'Donner la note', () => rateChallenge(x, other))],
    }[x.step]() : {
      sent: () => [`${other.name} vous lance ce défi · ${when}`, h('div', { class: 'pair' },
        button(x, 'Je relève 💪', () => set(x, { step: 'accepted' }, 'Défi relevé')),
        button(x, 'Je relève pas', () => set(x, { step: 'refused' }, 'Défi non relevé'), false))],
      accepted: () => [`Vous relevez le défi de ${other.name} · ${when}`, button(x, 'C’est fait', () => set(x, { step: 'done' }, `${other.name} va donner la note`))],
      done: () => [`En attente de la note de ${other.name}`],
      rated: () => [x.points ? `${other.name} vous donne ${pts(x.points)} sur ${x.max}` : `${other.name} n’a pas donné de point cette fois`,
        button(x, x.points ? 'Super ! 🎉' : 'D’accord', () => { set(x, { step: 'seen' }); if (x.points) party('⚡', document.body); })],
    }[x.step]();
    const rated = x.step === 'rated';
    return h('div', { class: 'card challenge' },
      h('div', { class: 'row' }, launcherFace(x), h('span', { class: 'grow' }, h('strong', null, x.text), h('span', { class: 'sub' }, sub)),
        h('b', { class: 'points' }, rated ? `+${x.points}` : pts(x.max), rated ? null : h('small', null, 'max'))),
      ...actions);
  };
  const list = c.openChallenges(state, today);
  return [h('h2', null, 'Défis'), ...list.map(card),
    h('button', { class: 'btn', 'data-key': 'launch', onclick: () => launchChallenge(other) }, '⚡ Lancer un défi')];
}

function launchChallenge(other) {
  const today = c.dayKey();
  const week = c.addDays(today, 7);
  const day = h('input', { type: 'date', name: 'day', min: today, value: week, 'aria-label': 'Jour' });
  const free = h('div', { class: 'other', hidden: true }, day);
  const endText = (on) => (on ? `Fin : ${dateText(on, { weekday: 'long', day: 'numeric', month: 'long' })}` : '');
  const ends = h('p', { class: 'muted ends', role: 'status' }, endText(week));
  const error = h('p', { class: 'error', role: 'alert' });
  openSheet('Lancer un défi', h('form', {
    novalidate: true,
    onchange: (e) => {
      const f = new FormData(e.currentTarget);
      free.hidden = f.get('until') !== 'other';
      ends.textContent = endText(free.hidden ? f.get('until') : f.get('day'));
    },
    onsubmit: (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      const text = f.text.trim();
      const until = f.until === 'other' ? f.day : f.until;
      if (!text) return void (error.textContent = 'Écrivez le défi.');
      if (!until || until < today) return void (error.textContent = 'Choisissez un jour à venir.');
      c.launch(state, { text, until, max: Number(f.max) });
      save();
      sheet.close();
      toast(`Défi lancé à ${other.name}`);
    },
  },
    field('Le défi', h('input', { name: 'text', maxlength: 200, autocomplete: 'off', placeholder: 'Ramasser tout le linge qui traîne' })),
    h('fieldset', null, h('legend', null, 'Durée'),
      chips('until', [[week, '1 semaine'], [c.addMonths(today, 1), '1 mois'], [c.addMonths(today, 3), '1 trimestre'], ['other', 'Autre date…']], week), free, ends),
    h('fieldset', { class: 'marks' }, h('legend', null, 'Points au maximum'),
      chips('max', Array.from({ length: c.MAX_POINTS }, (_, i) => [String(i + 1), String(i + 1)]), '3')),
    h('p', { class: 'muted' }, `${other.name} peut refuser. À la fin, vous donnez la note, de 0 à ce maximum.`),
    error,
    h('button', { class: 'btn primary' }, `Lancer le défi à ${other.name}`)));
}

function rateChallenge(x, other) {
  const label = (n) => (n ? `Donner ${n} point${n > 1 ? 's' : ''} 🎉` : 'Donner 0 point');
  const submit = h('button', { class: 'btn primary' }, label(x.max));
  openSheet('Donner la note', h('form', {
    onchange: (e) => { submit.textContent = label(Number(new FormData(e.currentTarget).get('points'))); },
    onsubmit: (e) => {
      e.preventDefault();
      c.editChallenge(state, x.id, { step: 'rated', points: Number(new FormData(e.target).get('points')), ratedDay: c.dayKey() });
      save();
      sheet.close();
      toast(`Note donnée à ${other.name}`, () => { c.editChallenge(state, x.id, { step: x.step, points: 0, ratedDay: null }); save(); });
    },
  },
    h('p', null, h('strong', null, x.text)),
    h('fieldset', { class: 'marks' }, h('legend', null, `Combien de points pour ${other.name} ?`),
      chips('points', Array.from({ length: x.max + 1 }, (_, i) => [String(i), String(i)]), String(x.max))),
    submit));
}

// --- Séries du couple : la flamme, l'équilibre, les jokers ---
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const jokers = (left) => h('span', { class: 'jokers', 'aria-hidden': 'true' }, ...Array.from({ length: c.JOKERS }, (_, i) => h('span', { class: i < left ? '' : 'used' }, '🃏')));
const streaks = (today) => {
  const people = c.shares(state, session.name, c.addDays(today, -6), today);
  return { people, flame: c.flame(state, today), balance: c.balanceStreak(state, people, today) };
};
// --- Remettre l'historique à zéro : l'un demande, l'autre décide ---
const wipeAsk = () => { const { ask } = state.shared; return session && state.shared.members.length === 1 && ask?.until > Date.now() ? ask : null; };
async function answerWipe(action, done, id) {
  try {
    // Mes dernières saisies d'abord : elles font partie de la copie de secours.
    if (action === 'accept' && !await syncNow()) return toast('Pas de connexion au serveur. Rien n’a été effacé.');
    await api('wipe', { action, id });
    toast(done);
  } catch (x) { toast(x.message); }
  await syncNow();
  render();
}
const wipeLists = () => [['Effacé pour vous deux', 'Tout ce qui a été coché, et les points', 'Le curseur, sa courbe et les séries', 'Les statistiques, les défis, les petits mots', 'Les repas passés'],
  ['Gardé', 'Vos habitudes et leurs réglages, vos suivis Perso', 'Les tâches à faire et les anecdotes', 'Les repas à venir, vos deux comptes']]
  .flatMap(([title, ...items]) => [h('p', { class: 'wipe-title' }, title), h('ul', { class: 'wipe-list' }, ...items.map((x) => h('li', null, x)))]);

function wipeQuestion() {
  const ask = wipeAsk();
  if (!ask || ask.refused || ask.userId === session.userId) return [];
  const { name } = state.shared.members[0];
  return [h('div', { class: 'card wipe-ask' },
    h('strong', null, `${name} propose de repartir de zéro`),
    h('p', { class: 'muted' }, 'Tout l’historique commun serait effacé pour vous deux.'),
    ...wipeLists(),
    h('div', { class: 'wipe-pair' },
      h('button', { class: 'btn', 'data-key': 'wipe-no', onclick: () => answerWipe('refuse', 'Historique gardé', ask.id) }, 'Refuser'),
      h('button', { class: 'btn red', 'data-key': 'wipe-yes', onclick: () => {
        if (confirm('Effacer tout l’historique commun, pour vous deux ?')) answerWipe('accept', 'C’est reparti de zéro !', ask.id);
      } }, 'Tout effacer')))];
}
function wipeCard() {
  if (!session || state.shared.members.length !== 1) return null;
  const { name } = state.shared.members[0];
  const ask = wipeAsk(), { wipe } = state.shared;
  const card = (...content) => h('div', { class: 'card' }, h('strong', null, 'Historique'), ...content);
  const text = (t) => h('p', { class: 'muted' }, t);
  if (ask && ask.userId !== session.userId && !ask.refused) return card(text(`${name} propose de repartir de zéro.`), h('button', { class: 'btn', onclick: () => goTo('home') }, 'Répondre sur l’accueil'));
  if (ask?.userId === session.userId) {
    return ask.refused
      ? card(text(`${name} préfère garder l’historique. Rien n’a été effacé.`), h('button', { class: 'btn', onclick: () => answerWipe('cancel', 'D’accord') }, 'D’accord'))
      : card(text(`Demande envoyée à ${name}. Rien n’est effacé pour l’instant.`), h('p', { class: 'wipe-title' }, '⏳ En attente de sa réponse'),
        h('button', { class: 'btn', onclick: () => answerWipe('cancel', 'Demande annulée') }, 'Annuler la demande'));
  }
  return card(text('Repartir de zéro, à deux.'),
    wipe?.until > Date.now() ? text(`Déjà réinitialisé (n° ${wipe.id}). Copie de secours gardée jusqu’au ${dateText(c.dayKey(new Date(wipe.until)), { day: 'numeric', month: 'long' })}.`) : null,
    h('button', { class: 'btn danger', onclick: () => openSheet('Tout réinitialiser ?',
      h('div', { class: 'card' }, ...wipeLists()),
      h('p', { class: 'muted' }, `Rien n’est effacé tant que ${name} n’a pas accepté.`),
      h('button', { class: 'btn red', onclick: () => { sheet.close(); answerWipe('ask', `Demande envoyée à ${name}`); } }, `Demander à ${name}`)) }, 'Réinitialiser l’historique'));
}

// --- Plus de points, exceptionnellement ---
function bonusQuestions() {
  if (!session) return [];
  return c.bonuses(state).filter((x) => x.person && x.step === 'sent').slice(0, 3).map((x) => {
    const { name } = state.shared.members[0];
    const { habit } = x;
    const answer = (step, text) => { c.answerBonus(state, x.id, step); save(); toast(text); };
    return h('div', { class: 'card bonus' },
      h('div', { class: 'thanks-got' }, h('span', { class: 'thanks-icon', 'aria-hidden': 'true' }, habit.emoji),
        h('span', { class: 'grow' }, h('strong', null, `${name} demande plus de points`), h('span', { class: 'sub' }, `${habit.name} · ${relativeDay(x.day)}`))),
      x.text ? h('p', { class: 'bonus-text' }, `« ${x.text} »`) : null,
      h('p', { class: 'bonus-points' }, pts(habit.effort), h('span', { 'aria-label': 'à' }, ' → '), h('b', null, pts(x.asked))),
      h('div', { class: 'wipe-pair' },
        h('button', { class: 'btn', 'data-key': `no-${x.id}`, onclick: () => answer('refused', 'Points habituels gardés') }, `Garder ${pts(habit.effort)}`),
        h('button', { class: 'btn primary', 'data-key': `yes-${x.id}`, onclick: () => { answer('accepted', `${pts(x.asked)} pour ${name}`); party('⭐', document.body); } }, 'D’accord 👍')));
  });
}
function askBonus(habit, day) {
  const { name } = state.shared.members[0];
  const levels = c.levelsAbove(habit);
  openSheet(`${habit.emoji} ${habit.name}`.trim(), h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      c.askBonus(state, habit, day, Number(f.asked), f.text.trim());
      save();
      sheet.close();
      toast(`Demande envoyée à ${name}`);
    },
  },
  h('p', { class: 'muted' }, `${relativeDay(day)} seulement. D’habitude : ${EFFORT_NAMES[habit.effort].toLowerCase()}, ${pts(habit.effort)}.`),
  h('fieldset', null, h('legend', null, 'Cette fois, c’était plutôt…'), h('div', { class: 'levels above' }, ...levels.map((x, i) => h('label', null,
    h('input', { type: 'radio', name: 'asked', value: x, checked: !i }), h('span', null, h('strong', null, EFFORT_NAMES[x]), h('small', null, pts(x))))))),
  field('Pourquoi ? (facultatif)', h('input', { name: 'text', maxlength: 100, autocomplete: 'off', placeholder: 'Toute la maison, après les travaux' })),
  h('button', { class: 'btn primary' }, `Demander à ${name}`)));
}

// --- Le petit mot ---
const SMILEYS = ['❤️', '😘', '🥰', '😂', '😉', '🤗', '🙏', '👏', '💪', '🎉', '🌹', '☕'];
// Toujours le même champ : l'accueil peut se redessiner sans perdre le texte commencé.
const word = h('textarea', { rows: 2, maxlength: c.WORD_MAX, 'data-key': 'word', onblur: () => setTimeout(() => { if (renderLater) render(); }, 80) });
function receivedWords() {
  return c.wordsReceived(state).slice(0, 3).map((x) => h('div', { class: 'card word-got' },
    h('span', { class: 'thanks-icon', 'aria-hidden': 'true' }, '💌'),
    h('div', { class: 'grow' }, h('strong', null, `${x.from} vous écrit`), h('p', null, x.text),
      h('span', { class: 'sub' }, `${relativeDay(c.dayKey(new Date(x.at)))}, ${new Date(x.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`),
      h('button', { class: 'link', onclick: () => { word.scrollIntoView({ block: 'center' }); word.focus(); } }, 'Répondre')),
    h('button', { class: 'icon', 'aria-label': `Fermer le mot de ${x.from}`, 'data-key': `got-${x.id}`, onclick: () => { c.closeThanks(state, x.id); save(); } }, '×')));
}
function wordCard() {
  if (!session || state.shared.members.length !== 1) { word.value = ''; return []; }
  const { name } = state.shared.members[0];
  word.placeholder = 'Merci pour le dîner…';
  word.setAttribute('aria-label', `Un petit mot à ${name}`);
  return [h('h2', null, `Un petit mot à ${name}`), h('form', { class: 'card word', onsubmit: (e) => {
    e.preventDefault();
    const text = word.value.trim();
    if (!text) return void word.focus();
    const id = c.sendWord(state, text);
    word.value = '';
    word.blur();
    save();
    toast(`Envoyé à ${name} 💌`, () => { c.cancelWord(state, id); word.value ||= text; save(); });
  } }, word,
  h('div', { class: 'smileys' }, ...SMILEYS.map((x) => h('button', { type: 'button', 'aria-label': `Ajouter ${x}`, 'data-key': `smiley-${x}`,
    onpointerdown: (e) => e.preventDefault(), // le clavier reste comme il est
    onclick: () => { if (word.value.length + x.length <= c.WORD_MAX) word.setRangeText(x, word.selectionStart, word.selectionEnd, 'end'); } }, x))),
  h('button', { class: 'btn primary' }, 'Envoyer'))];
}
function streakLine(today) {
  if (!session || state.shared.members.length !== 1) return null;
  const { flame, balance } = streaks(today);
  const item = (icon, n, word) => h('span', { 'aria-hidden': 'true' }, `${icon} `, h('b', null, n), ` ${word}${n > 1 ? 's' : ''}`);
  return h('button', {
    class: 'card streaks', 'data-key': 'streaks', onclick: openStreaks,
    'aria-label': `Flamme : ${plural(flame.count, 'jour')}. Série 50-50 : ${plural(balance.count, 'soir')}. ${plural(flame.jokers, 'joker')}. Voir le détail`,
  }, item('🔥', flame.count, 'jour'), item('⚖️', balance.count, 'soir'), jokers(flame.jokers), h('span', { class: 'more', 'aria-hidden': 'true' }, '›'));
}

function openStreaks() {
  const today = c.dayKey();
  const { people: [a, b], flame, balance } = streaks(today);
  const missing = flame.need - flame.done;
  const start = c.addDays(c.periodStart(today, 'week'), -21);
  const cells = Array.from({ length: c.daysBetween(start, today) + 1 }, (_, i) => c.addDays(start, i)).map((day) => {
    const kind = flame.days.get(day) ?? (day === today ? 'now' : 'none');
    const said = { ok: 'réussi', joker: 'joker', missed: 'manqué', now: 'en cours', none: 'aucune tâche' }[kind];
    return h('span', { class: `day ${kind}${day === today ? ' today' : ''}`, role: 'img', 'aria-label': `${short(day)} : ${said}` },
      { ok: '🔥', joker: '🃏', missed: '·' }[kind] ?? String(c.parseDay(day).getDate()));
  });
  const head = (icon, title, record) => h('div', { class: 'row' }, h('span', { class: 'emoji', 'aria-hidden': 'true' }, icon),
    h('span', { class: 'grow' }, h('strong', null, title), h('span', { class: 'sub' }, record)));
  const sum = a.points + b.points;
  const left = sum ? Math.round((a.points / sum) * 100) : 50;
  openSheet('Vos séries',
    h('div', { class: 'card' },
      head('🔥', `La flamme : ${plural(flame.count, 'jour')}`, `Record : ${plural(flame.record, 'jour')}`),
      h('p', { class: 'muted' }, 'Un jour compte quand vous avez fait, à vous deux, au moins 80 % des tâches quotidiennes communes.'),
      h('p', null, h('strong', null, !flame.need ? (flame.skipped ? 'Rien de nécessaire aujourd’hui.' : 'Ajoutez une tâche quotidienne commune pour l’allumer.')
        : missing > 0 ? `Encore ${plural(missing, 'tâche')} aujourd’hui.` : 'C’est gagné pour aujourd’hui 🎉')),
      h('div', { class: 'calendar' }, ...['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d) => h('span', { class: 'weekday', 'aria-hidden': 'true' }, d)), ...cells),
      h('p', { class: 'muted legend' }, '🔥 réussi · 🃏 joker · « · » manqué'),
      h('div', { class: 'row joker-row' }, jokers(flame.jokers), h('span', { class: 'grow' },
        h('strong', null, `${flame.jokers ? plural(flame.jokers, 'joker') : 'Aucun joker'} ${flame.jokers > 1 ? 'restants' : 'restant'} ce mois-ci`),
        h('span', { class: 'sub' }, `${c.JOKERS} par mois, utilisés tout seuls`)))),
    h('div', { class: 'card' },
      head('⚖️', `Série 50-50 : ${plural(balance.count, 'soir')}`, `Record : ${plural(balance.record, 'soir')}`),
      h('p', { class: 'muted' }, 'Un soir compte quand le curseur est entre 40 et 60, à minuit.'),
      h('p', null, h('strong', null, sum ? `En ce moment : ${left}-${100 - left}.` : 'Pas encore de points sur 7 jours.'))));
}

function homeScreen() {
  const today = c.dayKey();
  const urgent = c.visibleTodos(state).filter((t) => t.urgent);
  return [
    h('h1', null, 'Aujourd’hui'),
    h('p', { class: 'muted date' }, dateText(today, { weekday: 'long', day: 'numeric', month: 'long' })),
    ...wipeQuestion(),
    ...bonusQuestions(),
    ...receivedWords(),
    streakLine(today) ?? '',
    ...wordCard(),
    emailCard() ?? '',
    h('h2', null, 'Urgent'),
    ...(urgent.length ? urgent.map((t) => h('div', { class: 'card urgent row' },
      h('button', { class: 'open grow', 'aria-label': `Modifier : ${t.text}`, 'data-key': `todo-${t.id}`, onclick: () => editNote('todos', t) },
        h('strong', null, t.text), h('span', { class: 'sub' }, byline(t))),
      h('button', { class: 'icon', 'aria-label': `Supprimer : ${t.text}`, onclick: () => toast(NOTES.todos.removed, discard('todos', t)) }, '×')))
      : [h('p', { class: 'muted' }, 'Rien d’urgent.')]),
    ...challengeCards(today),
    h('h2', null, 'Avancement'),
    progressCard(today),
    ...(session && state.shared.members.length
      ? [h('h2', null, 'Qui a fait quoi · 7 jours ', h('span', { class: 'light' }, '(points)')), sharesCard(c.shares(state, session.name, c.addDays(today, -6), today))] : []),
  ];
}

// Raccourcis de la catégorie Récurrent, tant que l'habitude n'existe pas.
const IDEAS = [
  { name: 'Faire les surfaces', emoji: '🧽', recurring: true, shared: true, effort: 1 },
  { name: 'Préparer le repas', emoji: '🍳', recurring: true, shared: true, effort: 3 },
  { name: 'Ranger la cuisine', emoji: '🍽️', recurring: true, shared: true, effort: 3 },
  { name: 'Sortir les poubelles', emoji: '🗑️', recurring: true, shared: true, period: 'week', effort: 1 },
  { name: 'Faire une lessive', emoji: '🧺', recurring: true, shared: true, effort: 1 },
  { name: 'Étendre une lessive', emoji: '👕', recurring: true, shared: true, effort: 3 },
  { name: 'Plier le linge', emoji: '👖', recurring: true, shared: true, effort: 3 },
  { name: 'Ranger le linge', emoji: '🧦', recurring: true, shared: true, effort: 1 },
  { name: 'Aspirateur en haut', emoji: '🧹', recurring: true, shared: true, period: 'week', effort: 3 },
  { name: 'Aspirateur en bas', emoji: '🧹', recurring: true, shared: true, period: 'week', effort: 3 },
  { name: 'Serpillière en haut', emoji: '🪣', recurring: true, shared: true, period: 'week', effort: 3 },
  { name: 'Serpillière en bas', emoji: '🪣', recurring: true, shared: true, period: 'week', effort: 3 },
  { name: 'Laver la douche', emoji: '🚿', recurring: true, shared: true, period: 'month', effort: 5 },
  { name: 'Laver les toilettes du haut', emoji: '🚽', recurring: true, shared: true, period: 'week', effort: 3 },
  { name: 'Laver les toilettes du bas', emoji: '🧻', recurring: true, shared: true, period: 'week', effort: 3 },
  { name: 'Façades de la cuisine', emoji: '🧼', recurring: true, shared: true, period: 'month', effort: 5 },
  { name: 'Four et micro-ondes', emoji: '🔥', recurring: true, shared: true, period: 'month', effort: 8 },
  { name: 'Nettoyer le lave-vaisselle', emoji: '💦', recurring: true, shared: true, period: 'month', effort: 3 },
  { name: 'Faire les vitres', emoji: '🪟', recurring: true, shared: true, period: 'quarter', effort: 8 },
];

let category = c.ALL; // affichée dans l'onglet Habitudes
let query = '';
let slide = '';
let shifted = 0; // une habitude faite change de groupe, donc de place : ne pas toucher sa remplaçante par erreur
const justShifted = () => Date.now() - shifted < 350;
function changing(habit, day, action) {
  const color = () => dotOf(habit, day)?.color;
  const before = color();
  action();
  if (color() !== before) shifted = Date.now();
}

function habitsScreen() {
  const clear = h('button', { class: 'icon', 'aria-label': 'Effacer le filtre', hidden: !query, onclick: () => { query = input.value = ''; clear.hidden = true; refreshHabits(); } }, '×');
  const input = h('input', {
    class: 'filter', 'data-key': 'filter', type: 'text', enterkeyhint: 'search', autocomplete: 'off', autocapitalize: 'none', maxlength: 60, value: query,
    placeholder: 'Filtrer les habitudes', 'aria-label': 'Filtrer les habitudes',
    oninput: () => { query = input.value; clear.hidden = !query; refreshHabits(); },
    onkeydown: (e) => { if (e.key === 'Enter') input.blur(); },
  });
  return [h('h1', null, 'Habitudes'), dayPicker(), h('div', { class: 'filter-box' }, drawing('search'), input, clear), habitResults()];
}

// Redessine autour du champ sans le remplacer, sinon le clavier de l'iPhone se ferme.
function refreshHabits() {
  main.querySelector('.days').replaceWith(dayPicker());
  main.querySelector('.results').replaceWith(habitResults());
}

function dayPicker() {
  const today = c.dayKey();
  const day = viewedDay ?? today;
  const move = (n) => { const d = c.addDays(day, n); viewedDay = d >= today ? null : d; render(); };
  return h('div', { class: 'days' },
    h('button', { class: 'icon', 'aria-label': 'Jour précédent', 'data-key': 'prev', onclick: () => move(-1) }, '‹'),
    h('strong', null, relativeDay(day)),
    h('button', { class: 'icon', 'aria-label': 'Jour suivant', 'data-key': 'next', disabled: day === today, onclick: () => move(1) }, '›'));
}

// Des tuiles pour les tâches récurrentes, puis des cartes pour le suivi personnel.
const habitList = (habits, day) => {
  const tiles = habits.filter((x) => x.recurring);
  return [tiles.length ? h('div', { class: 'tiles' }, ...tiles.map((x) => habitTile(x, day))) : null,
    ...habits.filter((x) => !x.recurring).map((x) => habitCard(x, day))];
};
const ideaList = (ideas) => (ideas.length ? h('div', { class: 'ideas' }, ...ideas.map((x) =>
  h('button', { class: 'idea', 'aria-label': `Créer l’habitude ${x.name}`, onclick: () => editHabit(null, x) }, `+ ${x.emoji} ${x.name}`))) : null);
const archivedList = (habits) => (habits.length ? [h('h2', null, 'Archivées'), ...habits.map((x) => h('div', { class: 'card habit' },
  h('button', { class: 'open', 'aria-label': `Modifier ${x.name}`, 'data-key': `edit-${x.id}`, onclick: () => editHabit(x) },
    icon(x), h('span', { class: 'grow' }, h('span', { class: 'name' }, x.name), h('span', { class: 'sub' }, goalText(x))))))] : []);

// Ce qui reste à faire (les retards d'abord), ce qui est fait, puis ce qui n'a rien à atteindre.
function groupedHabits(habits, day, list) {
  const place = (x) => list.findIndex((y) => y.key === c.categoryOf(x, list));
  const color = new Map(habits.map((x) => [x.id, x.direction === 'max' ? null : dotOf(x, day)?.color]));
  const sorted = [...habits].sort((a, b) => (color.get(b.id) === 'late') - (color.get(a.id) === 'late') || place(a) - place(b));
  const group = (title, wanted) => {
    const some = sorted.filter((x) => wanted(color.get(x.id)));
    return some.length ? [h('h2', { class: 'group' }, `${title} `, h('small', null, some.length)), ...habitList(some, day)] : [];
  };
  return [...group('À faire', (x) => x === 'todo' || x === 'late'), ...group('Fait', (x) => x === 'ok'), ...group('Suivi', (x) => !x), ...group('Pas nécessaire', (x) => x === 'skip')];
}

function habitResults() {
  const day = viewedDay ?? c.dayKey();
  const real = c.categories(state);
  const list = [{ key: c.ALL, emoji: '', name: 'Tous' }, ...real];
  const inside = (key) => (x) => key === c.ALL || c.categoryOf(x, real) === key;
  const habits = [...c.liveHabits(state), ...c.sharedHabits(state)];
  const archived = c.liveHabits(state, { archived: true });
  const known = [...habits, ...archived].map((x) => x.name.trim().toLowerCase());
  const ideas = IDEAS.filter((x) => !known.includes(x.name.toLowerCase()));
  if (!list.some((x) => x.key === category)) category = c.ALL;

  if (query.trim()) {
    const found = (x) => c.matches(x.name, query);
    const n = habits.filter(found).length;
    return h('div', { class: 'results' },
      h('p', { class: 'muted', role: 'status' }, n ? `${n} habitude${n > 1 ? 's trouvées' : ' trouvée'}, dans toutes les catégories` : 'Aucune habitude trouvée'),
      ...habitList(habits.filter(found), day), ideaList(ideas.filter(found)), ...archivedList(archived.filter(found)));
  }

  const at = list.findIndex((x) => x.key === category);
  const show = (i) => {
    if (!list[i] || i === at) return;
    category = list[i].key;
    slide = i > at ? 'from-right' : 'from-left';
    render();
  };
  const count = (key) => {
    const goals = habits.filter(inside(key)).filter((x) => x.goal != null && x.direction !== 'max').map((x) => dotOf(x, day)?.color).filter((x) => x !== 'skip');
    return goals.length ? `${goals.filter((x) => x === 'ok').length}/${goals.length}` : '';
  };
  const all = category === c.ALL;
  const here = habits.filter(inside(category));
  const chips = h('nav', { class: 'cats', 'aria-label': 'Catégories' }, ...list.map((x, i) => h('button', {
    'aria-current': i === at && 'true', 'data-key': `cat-${x.key}`, onclick: () => show(i),
  }, `${x.emoji} ${x.name} `.trimStart(), h('small', null, count(x.key)))));
  const page = h('div', { class: `cat-page ${slide}` },
    ...groupedHabits(here, day, real),
    here.length ? null : h('div', { class: 'card empty' }, h('p', { class: 'muted' }, all ? 'Choisissez une tâche ci-dessous, ou créez la vôtre.'
      : category === c.PERSONAL ? 'Vos habitudes à compter (verres d’eau, cafés…) ou à mesurer (minutes, pas, km…).' : 'Rien dans cette catégorie pour le moment.')),
    here.some((x) => x.recurring) ? h('p', { class: 'muted hint' }, 'Toucher : c’est fait. Appui long : pas nécessaire, détail et réglages.') : null,
    all && here.length ? null : ideaList(ideas.filter(inside(category))),
    h('div', { class: 'pager', 'aria-hidden': 'true' }, ...list.map((x, i) => h('i', { class: i === at && 'on' }))),
    h('button', { class: 'btn primary new-habit', 'data-key': 'new', onclick: () => editHabit(null, { category: all ? c.OTHER : category, recurring: category !== c.PERSONAL }) }, 'Nouvelle habitude'),
    ...(all ? [] : archivedList(archived.filter(inside(category)))));
  slide = '';
  swipePages(page, (step) => show(at + step));
  requestAnimationFrame(() => { // la catégorie affichée reste visible dans la barre
    const on = chips.querySelector('[aria-current]');
    if (on) chips.scrollLeft = on.offsetLeft - (chips.clientWidth - on.offsetWidth) / 2;
  });
  return h('div', { class: 'results' }, chips, page);
}

// Balayer d'un geste franc et horizontal : 1 vers la suite, -1 vers le début.
function swipePages(el, go) {
  let from = null;
  el.addEventListener('touchstart', (e) => { from = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (!from) return;
    const dx = e.changedTouches[0].clientX - from[0], dy = e.changedTouches[0].clientY - from[1];
    from = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy) && !sheet.open) go(dx < 0 ? 1 : -1);
  });
}

// Vert : fait. Orange : à faire. Rouge : manqué. Toujours avec un mot, pas seulement une couleur.
function statusOf(habit, totals, day) {
  const status = c.status(habit, totals, day, c.dayKey(), c.skipsOf(state, habit));
  return status && {
    done: { color: 'ok', label: habit.direction === 'max' ? 'Respecté' : 'Fait' },
    todo: { color: 'todo', label: 'À faire' },
    late: { color: 'late', label: `Pas fait ${{ day: 'hier', week: 'la semaine dernière', month: 'le mois dernier', quarter: 'le trimestre dernier' }[habit.period]}` },
    missed: { color: 'late', label: 'Pas fait' },
    skip: { color: 'skip', label: 'Pas nécessaire' },
    over: { color: 'late', label: 'Dépassé' },
  }[status];
}
// La couleur dans l'onglet Habitudes : les tuiles anticipent l'échéance, les cartes suivent leur objectif.
function dotOf(habit, day) {
  const totals = totalsOf(state, habit);
  if (!habit.recurring || habit.goal == null || habit.direction === 'max') return statusOf(habit, totals, day);
  return {
    ok: { color: 'ok', label: 'Fait' },
    soon: { color: 'todo', label: habit.period === 'day' ? 'À faire' : 'À prévoir' },
    late: { color: 'late', label: 'Urgent' },
    skip: { color: 'skip', label: 'Pas nécessaire' },
  }[c.due(habit, totals, day, c.skipsOf(state, habit))] ?? null;
}
// Le nom, suivi de la pastille de couleur.
const nameLine = (habit, status) => h('span', { class: 'title' }, h('span', { class: 'name' }, habit.name),
  status ? h('span', { class: `dot ${status.color}`, 'aria-hidden': 'true' }) : null);

// Hors connexion à un compte, seules mes saisies comptent.
const totalsOf = (st, habit) => (session ? c.countedTotals(st, habit) : c.dayTotals(st, habit.id));

function habitCard(habit, day) {
  const totals = totalsOf(state, habit);
  const total = c.periodTotal(habit, totals, day);
  const dayEntries = c.habitEntries(state, habit.id).filter((e) => e.day === day);
  const status = statusOf(habit, totals, day);
  const ratio = habit.goal ? Math.min(1, total / habit.goal) : 0;
  const dayNote = habit.period !== 'day' && totals.get(day) ? ` · ${fmt(totals.get(day))} ce jour` : '';
  return h('div', { class: 'card' },
    h('div', { class: 'habit' },
      h('button', { class: 'open', 'data-key': `open-${habit.id}`, onclick: () => openHabit(habit.id, day) },
        icon(habit),
        h('span', { class: 'grow' }, nameLine(habit, status),
          h('span', { class: 'sub' }, progressText(habit, total).replace(/ · .*/, '') + dayNote),
          status ? h('span', { class: `status ${status.color}` }, status.label) : null)),
      h('button', {
        class: 'round', 'aria-label': `Annuler la dernière saisie : ${habit.name}`, 'data-key': `minus-${habit.id}`,
        disabled: !dayEntries.length,
        onclick: () => { if (!justShifted()) changing(habit, day, () => { c.removeEntry(state, dayEntries[0].id); save(); }); },
      }, '−'),
      h('button', {
        class: 'round plus', 'aria-label': `Ajouter ${amount(habit, habit.step)} : ${habit.name}`, 'data-key': `plus-${habit.id}`,
        onclick: () => { if (!justShifted()) changing(habit, day, () => { record(habit, day, habit.step); save(); }); },
      }, '+')),
    habit.goal ? h('div', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${ratio * 100}%` } })) : null,
    sharedLine(habit, day));
}

// Qui a fait quoi, moi compris.
const contributions = (habit) => [{ name: 'Vous', totals: c.dayTotals(state, habit.id) }, ...c.memberTotals(state, habit)];

// Ajoute une saisie, et fait la fête si c'est elle qui atteint l'objectif.
function record(habit, day, value) {
  const reached = () => (habit.direction === 'max' ? 0
    : c.goalMet(habit, c.periodTotal(habit, totalsOf(state, habit), day)) + c.myPartDone(state, habit, day) + (dotOf(habit, day)?.color === 'ok'));
  const before = reached();
  const entry = c.addEntry(state, habit.id, day, value);
  // Après le redessin de la feuille, qui effacerait l'animation.
  if (reached() > before) setTimeout(() => party(habit.emoji || habit.name[0], sheet.open ? sheet : document.body));
  return entry;
}

// Note l'habitude en un geste, avec de quoi se reprendre.
function note(habit, day) {
  const { id } = record(habit, day, habit.step);
  save();
  toast(`${habit.name} : noté`, () => { c.removeEntry(state, id); save(); });
}

// Complexité : quatre niveaux, montrés par des barres qui montent.
const EFFORT_NAMES = { 1: 'Facile', 3: 'Moyen', 5: 'Difficile', 8: 'Très difficile', 13: 'Exceptionnel' };
const effortBars = (effort) => h('span', { class: 'effort', 'aria-hidden': 'true' }, ...c.EFFORTS.map((x) => h('i', { class: x <= effort && 'on' })));

const EVERY_DAYS = { day: '1 j', week: '7 j', month: '30 j', quarter: '90 j' };
const EVERY = { day: 'Quotidien', week: 'Hebdo', month: 'Mensuel', quarter: 'Trimestre' };
// Récurrentes : une tuile chacune. Toucher note l'habitude (sans effet si elle est déjà faite) ; un appui long ouvre un menu.
const pointsOf = (habit) => (c.isCommon(habit) ? habit.effort : 0); // une habitude perso ne compte pas dans le curseur
const pointsText = (n) => `${n}\u00a0pt${n > 1 ? 's' : ''}`;
const sinceText = (since) => (since === null ? 'Jamais' : `Il y a ${since}\u00a0j`);

// Verte : la toucher ne fait rien. Une tâche quotidienne faite par l'autre reste à noter pour moi.
const settled = (habit, day) => habit.direction !== 'max' && dotOf(habit, day)?.color === 'ok' && (habit.period !== 'day' || c.myPartDone(state, habit, day));
const NOT_NOW = { day: 'Pas aujourd’hui', week: 'Pas cette semaine', month: 'Pas ce mois-ci', quarter: 'Pas ce trimestre' };
const NOT_THEN = { day: 'Pas ce jour-là', week: 'Pas cette semaine-là', month: 'Pas ce mois-là', quarter: 'Pas ce trimestre-là' };

// Le menu d'une tuile. `held` : ouvert par un appui long, le doigt est encore posé ; le lever ne doit rien choisir.
function habitMenu(habit, day, held) {
  const status = dotOf(habit, day)?.color;
  const again = c.dayTotals(state, habit.id).get(day) > 0 && settled(habit, day); // déjà faite par moi ce jour-là
  const mine = Object.values(state.entries).filter((e) => e.habitId === habit.id && e.day === day && !e.deleted);
  const points = pointsOf(habit);
  const now = c.periodStart(day, habit.period) === c.periodStart(c.dayKey(), habit.period);
  const notNow = (now ? NOT_NOW : NOT_THEN)[habit.period];
  const skip = (on) => { c.skip(state, habit, day, on); save(); };
  const bonusDay = session ? c.bonusDay(state, habit, day, c.dayKey()) : null;
  const asked = bonusDay && c.bonuses(state).find((x) => !x.person && x.habitId === habit.id && x.day === bonusDay);
  const partner = state.shared.members[0]?.name;
  const item = (mark, text, action) => h('button', { class: 'menu-item', onclick: (e) => {
    if (held && e.detail) return;
    sheet.close();
    action();
  } }, h('span', { class: 'mark', 'aria-hidden': 'true' }, mark), text);
  openSheet(`${habit.emoji} ${habit.name}`.trim(),
    h('p', { class: 'muted' }, [EVERY[habit.period], points && plural(points, 'point')].filter(Boolean).join(' · ')),
    asked ? h('p', { class: 'muted' }, {
      sent: `⏳ ${pts(asked.asked)} demandés, en attente de ${partner}`,
      accepted: `⭐ ${pts(asked.asked)} pour cette fois : ${partner} est d’accord`,
      refused: `${partner} a gardé les points habituels cette fois`,
    }[asked.step]) : null,
    h('div', { class: 'menu', onpointerdown: () => { held = false; } },
      again ? null : item('✓', habit.goal > habit.step ? `Ajouter ${amount(habit, habit.step)}` : 'C’est fait', () => changing(habit, day, () => note(habit, day))),
      habit.direction !== 'max' && ['todo', 'late'].includes(status) ? item(h('i', { class: 'dot skip' }), notNow, () => {
        changing(habit, day, () => skip(true));
        toast(`${habit.name} : ${notNow.toLowerCase()}`, () => skip(false));
      }) : null,
      mine.length ? item('↺', day === c.dayKey() ? 'Finalement, pas fait' : 'Finalement, pas fait ce jour-là', () => changing(habit, day, () => {
        for (const e of mine) c.removeEntry(state, e.id);
        save();
        toast(`${habit.name} : retiré`, () => { for (const e of mine) c.put(state, 'entries', { ...e, deleted: false }); save(); });
      })) : null,
      status === 'skip' ? item('↺', 'Remettre à faire', () => changing(habit, day, () => skip(false))) : null,
      bonusDay && !asked ? item('⭐', `Demander plus de points${bonusDay === day ? '' : ' (hier)'}`, () => askBonus(habit, bonusDay)) : null,
      asked?.step === 'sent' ? item('⭐', 'Annuler la demande de points', () => { c.cancelBonus(state, asked.id); save(); toast('Demande annulée'); }) : null,
      item(drawing('stats'), 'Statistiques', () => openStats(habit.id)),
      item('›', 'Détail et réglages', () => openHabit(habit.id, day))));
}

function habitTile(habit, day) {
  const totals = totalsOf(state, habit);
  const total = c.periodTotal(habit, totals, day);
  const status = dotOf(habit, day);
  const done = status?.color === 'ok' && habit.direction !== 'max';
  const finished = settled(habit, day);
  const since = c.daysSince(totals, day);
  const last = since === null ? null : c.addDays(day, -since);
  const who = last && session && c.isCommon(habit) ? contributions(habit).filter((m) => m.totals.get(last) > 0).map((m) => m.name) : [];
  const bonus = session && pointsOf(habit) ? c.bonuses(state).find((x) => x.habitId === habit.id && x.step !== 'refused' && x.day <= day && x.day >= c.periodStart(day, habit.period)) : null;
  const points = pointsOf(habit) + (bonus ? c.extraOf(bonus) : 0);
  const ago = since === 0 ? '' : sinceText(since);
  const progress = total > 0 && !(habit.goal && total >= habit.goal) ? `${fmt(total)}${habit.goal ? ` / ${fmt(habit.goal)}` : ''}` : '';
  const sub = (done ? [ago || 'Fait', who.join(', ')] : [progress, ago]).filter(Boolean).join(' · ');
  const said = since === null ? 'jamais faite' : since ? `dernière fois il y a ${since} jour${since > 1 ? 's' : ''}` : 'faite ce jour';
  const open = (byHand) => habitMenu(habit, day, byHand);
  let timer, from, held = false;
  const release = () => clearTimeout(timer);
  return h('div', { class: 'tile-box' },
    h('button', {
      class: `tile${done || status?.color === 'skip' ? ' done' : ''}`, 'data-key': `tile-${habit.id}`,
      'aria-label': `${habit.name}, ${EVERY[habit.period]}, ${EFFORT_NAMES[habit.effort].toLowerCase()}${points ? `, ${plural(points, 'point')}${bonus ? (bonus.step === 'sent' ? ', plus de points demandés' : ' exceptionnellement') : ''}` : ''}, ${status?.label ?? 'sans objectif'}${who.length ? `, par ${who.join(', ')}` : ''}, ${said}. ${finished ? 'Déjà fait' : `Ajouter ${amount(habit, habit.step)}`}`,
      'aria-disabled': finished ? 'true' : null,
      onpointerdown: (e) => {
        if (e.button) return;
        held = false;
        from = [e.clientX, e.clientY];
        release();
        timer = setTimeout(() => { held = true; open(true); }, 500);
      },
      onpointermove: (e) => { if (from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 10) release(); },
      onpointerup: release, onpointercancel: release, onpointerleave: release,
      oncontextmenu: (e) => e.preventDefault(),
      onclick: (e) => {
        release();
        if (held && e.detail) return; // fin d'un appui long
        if (finished || justShifted()) return; // déjà faite : seul l'appui long ouvre le menu
        changing(habit, day, () => note(habit, day));
      },
    },
      h('span', { class: 'top' }, h('span', { class: 'big', 'aria-hidden': 'true' }, habit.emoji || habit.name[0]),
        h('span', { class: 'every' }, EVERY_DAYS[habit.period])),
      h('span', { class: `name${habit.name.includes('-') ? ' as-is' : ''}` }, habit.name),
      points ? h('span', { class: 'points' }, bonus ? `${bonus.step === 'sent' ? '⏳' : '⭐'} ` : '', pointsText(points)) : null,
      h('span', { class: 'foot' }, h('span', { class: 'sub' }, sub), effortBars(habit.effort))),
    status ? h('span', { class: `dot ${status.color}` }) : null,
    // L'appui long n'existe ni au clavier ni avec VoiceOver.
    h('button', { class: 'details', 'data-key': `details-${habit.id}`, onclick: () => open(false) }, `Options : ${habit.name}`));
}

function sharedLine(habit, day) {
  if (!habit.shared || !session) return null;
  const others = c.memberTotals(state, habit).map((m) => `${m.name} : ${fmt(c.periodTotal(habit, m.totals, day))}`);
  return h('p', { class: 'shared' }, `Partagée${others.length ? ` · ${others.join(' · ')}` : ''}`);
}
const ownerName = (habit) => state.shared.members.find((m) => m.id === habit.ownerId)?.name ?? 'votre partenaire';

// --- Notifications de ce téléphone ---
const PUSH_DEFAULTS = { urgent: true, urgentAt: '08:00', cursor: true, cursorAt: '21:00', thanks: true };
let push = null; // { user, key, subscription, settings } une fois lu sur le serveur
let pushError = '';
let pushTimer;

const pushKeys = (sub) => { const { endpoint, keys } = sub.toJSON(); return { endpoint, ...keys }; };
const redrawPush = () => { if (tab === 'account') main.querySelector('.push')?.replaceWith(pushCard()); };

async function loadPush() {
  const user = session.userId;
  push = { user };
  pushError = '';
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    const { key, settings } = await api('push', subscription ? { endpoint: subscription.endpoint } : {});
    push = { user, registration, subscription, key, settings };
  } catch (e) {
    push = { user, failed: true };
    pushError = e.message;
  }
  redrawPush();
}
async function savePush(settings) {
  pushError = '';
  try {
    await api('push', { ...pushKeys(push.subscription), settings });
    push.settings = settings;
  } catch (e) {
    pushError = e.message;
    redrawPush();
  }
}
async function enablePush(e) {
  e.currentTarget.disabled = true;
  pushError = '';
  try {
    if (await Notification.requestPermission() === 'granted') {
      const key = Uint8Array.from(atob(push.key.replace(/-/g, '+').replace(/_/g, '/')), (x) => x.charCodeAt(0));
      push.subscription ??= await push.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await savePush({ ...PUSH_DEFAULTS });
    }
  } catch {
    pushError = 'L’activation n’a pas abouti. Réessayez.';
  }
  redrawPush();
}
async function disablePush() {
  try {
    await push.subscription.unsubscribe();
    push = null;
  } catch {
    pushError = 'La désactivation n’a pas abouti. Réessayez.';
  }
  redrawPush();
}

function pushCard() {
  const card = (...content) => h('div', { class: 'card push' }, h('strong', null, 'Notifications'), ...content,
    pushError ? h('p', { class: 'error', role: 'alert' }, pushError) : null);
  const text = (t) => h('p', { class: 'muted' }, t);
  if (!('PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator)) {
    return card(text('Sur iPhone, elles demandent iOS 16.4 ou plus récent, et l’app installée sur l’écran d’accueil puis ouverte par son icône.'));
  }
  if (Notification.permission === 'denied') return card(text('Elles sont bloquées sur ce téléphone. Autorisez-les dans Réglages > Notifications > 50-50 Family, puis rouvrez l’app.'));
  if (push?.user !== session.userId) loadPush();
  if (push.failed) return card(h('button', { class: 'btn', onclick: () => { push = null; redrawPush(); } }, 'Réessayer'));
  if (!push.key) return card(text('Un instant…'));
  if (!push.settings || !push.subscription) {
    return card(text('Les actions urgentes le matin, le curseur le soir, et les petits mots. À activer sur chaque iPhone.'),
      h('button', { class: 'btn primary', onclick: enablePush }, 'Activer les notifications'));
  }
  const settings = push.settings;
  const choice = (name, title, detail) => {
    const time = `${name}At` in settings && h('input', { type: 'time', value: settings[`${name}At`], 'aria-label': `Heure : ${title}`, onchange: () => {
      if (!time.value) return void (time.value = settings[`${name}At`]);
      settings[`${name}At`] = time.value.slice(0, 5);
      // La molette de l'iPhone envoie chaque valeur traversée : attendre qu'elle s'arrête.
      clearTimeout(pushTimer);
      pushTimer = setTimeout(() => savePush(settings), 700);
    } });
    const hour = time && h('label', { class: 'push-time', hidden: !settings[name] }, h('span', null, 'Heure'), time);
    return h('div', { class: 'push-row' },
      h('label', { class: 'push-switch' }, h('span', { class: 'grow' }, h('strong', null, title), h('span', { class: 'sub' }, detail)),
        h('input', { type: 'checkbox', role: 'switch', checked: settings[name], onchange: (e) => { settings[name] = e.target.checked; if (hour) hour.hidden = !settings[name]; savePush(settings); } })),
      hour || null);
  };
  return card(text('Sur ce téléphone. Chacun règle les siennes.'),
    choice('urgent', 'Actions urgentes', 'Une notification par action, chaque matin'),
    choice('cursor', 'Curseur du jour', 'Le point sur vos 7 derniers jours, chaque soir'),
    choice('thanks', 'Petits mots et demandes de points', 'Dès que l’autre vous écrit ou vous répond, sauf entre 22 h et 8 h'),
    h('button', { class: 'btn', onclick: async (e) => {
      const button = e.currentTarget;
      button.disabled = true;
      try { await api('push', { endpoint: push.subscription.endpoint, test: true }); toast('Essai envoyé'); } catch (x) { toast(x.message); }
      button.disabled = false;
    } }, 'Envoyer un essai'),
    h('button', { class: 'link danger', onclick: disablePush }, 'Désactiver sur ce téléphone'));
}

function accountScreen() {
  const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  return [
    h('h1', null, 'Compte et réglages'),
    !installed && h('div', { class: 'card' },
      h('strong', null, 'Installer sur l’iPhone'),
      h('p', { class: 'muted' }, 'Dans Safari : bouton Partager, puis « Sur l’écran d’accueil ». Faites-le avant de saisir vos habitudes : l’app installée a son propre stockage, et Safari peut effacer celui d’un site non visité pendant 7 jours.')),
    ...(session ? [emailCard(), coupleCard()] : []),
    h('div', { class: 'card' }, ...connectionCard()),
    session && pushCard(),
    h('div', { class: 'card' },
      h('strong', null, 'Catégories d’habitudes'),
      h('p', { class: 'muted' }, c.categories(state).map((x) => x.name).join(', ')),
      h('button', { class: 'btn', onclick: categoriesSheet }, 'Gérer les catégories')),
    session?.admin && h('div', { class: 'card' },
      h('strong', null, 'Inviter un autre couple'),
      h('p', { class: 'muted' }, 'Pour vos proches : ils auront leur propre espace. Vous ne verrez rien d’eux dans l’app, et eux rien de vous.'),
      h('button', { class: 'btn', onclick: () => inviteSheet(true) }, 'Inviter un couple')),
    h('div', { class: 'card' },
      h('strong', null, 'Sauvegarde'),
      h('p', { class: 'muted' }, 'Enregistrez une copie de vos données dans un fichier, ou restaurez-la.'),
      h('button', { class: 'btn', onclick: exportData }, 'Exporter'),
      h('button', { class: 'btn', onclick: importData }, 'Restaurer')),
    wipeCard(),
    h('p', { class: 'center' }, privacyLink()),
  ].filter(Boolean);
}

function categoriesSheet() {
  const list = c.categories(state);
  const habits = [...c.liveHabits(state), ...c.sharedHabits(state)];
  const last = list.length - 2; // « Autres » reste à la fin
  const move = (key, step) => { c.moveCategory(state, key, step); save(); categoriesSheet(); };
  openSheet('Catégories d’habitudes',
    session ? h('p', { class: 'muted' }, 'Elles sont communes à vous deux.') : '',
    h('div', { class: 'card' }, ...list.map((x, i) => {
      const n = habits.filter((y) => c.categoryOf(y, list) === x.key).length;
      return h('div', { class: 'cat-row' }, h('span', { class: 'emoji', 'aria-hidden': 'true' }, x.emoji),
        h('span', { class: 'grow' }, h('strong', null, x.name), h('span', { class: 'sub' }, n ? `${n} habitude${n > 1 ? 's' : ''}` : 'Vide')),
        x.key !== c.OTHER && [
          h('button', { class: 'icon', disabled: i === 0, 'aria-label': `Monter ${x.name}`, onclick: () => move(x.key, -1) }, '↑'),
          h('button', { class: 'icon', disabled: i === last, 'aria-label': `Descendre ${x.name}`, onclick: () => move(x.key, 1) }, '↓')],
        h('button', { class: 'link', 'aria-label': `Modifier ${x.name}`, onclick: () => editCategory(x) }, 'Modifier'));
    })),
    h('button', { class: 'btn primary', onclick: () => editCategory() }, 'Ajouter une catégorie'));
}

function editCategory(x) {
  const error = h('p', { class: 'error', role: 'alert' });
  const done = () => { save(); categoriesSheet(); };
  openSheet(x ? 'Modifier la catégorie' : 'Nouvelle catégorie',
    h('form', {
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.target));
        const name = f.name.trim();
        if (!name) return void (error.textContent = 'Donnez un nom à la catégorie.');
        if (c.categories(state).some((y) => y.key !== x?.key && y.name.toLowerCase() === name.toLowerCase())) return void (error.textContent = 'Cette catégorie existe déjà.');
        c.saveCategory(state, x?.key ?? c.newId(), { name, emoji: f.emoji.trim() });
        done();
      },
    },
      h('div', { class: 'pair icon-name' },
        field('Emoji', h('input', { name: 'emoji', value: x?.emoji, maxlength: 16, autocomplete: 'off', placeholder: '🪴' })),
        field('Nom', h('input', { name: 'name', value: x?.name, maxlength: 30, autocomplete: 'off', placeholder: 'Jardin' }))),
      error,
      h('button', { class: 'btn primary' }, 'Enregistrer')),
    x && x.key !== c.OTHER ? h('button', {
      class: 'btn danger', style: { marginTop: '10px' },
      onclick: () => {
        if (!confirm(`Supprimer la catégorie « ${x.name} » ?\n\nSes habitudes ne sont pas supprimées : elles vont dans « ${c.categories(state).at(-1).name} ».`)) return;
        c.saveCategory(state, x.key, { gone: true });
        done();
      },
    }, 'Supprimer la catégorie') : '');
}

const privacyLink = () => h('a', { href: 'confidentialite.html', target: '_blank' }, 'Confidentialité');

// Ancien compte, créé avec un prénom seulement (`email` est absent tant que le serveur n'a pas répondu).
function emailCard() {
  if (!session || session.email !== null) return null;
  return h('div', { class: 'card' },
    h('strong', null, 'Ajoutez votre e-mail'),
    h('p', { class: 'muted' }, 'Il remplace votre prénom pour vous connecter. Vos données ne changent pas.'),
    h('button', { class: 'btn primary', onclick: emailSheet }, 'Ajouter mon e-mail'));
}

function coupleCard() {
  const others = state.shared.members;
  const person = (name, side) => h('span', { class: `person ${side}` },
    h('span', { class: 'face', 'aria-hidden': 'true' }, name ? [...name][0].toUpperCase() : '?'), h('strong', null, name ?? 'À inviter'));
  // Même ordre et mêmes couleurs que le curseur de l'accueil.
  const names = [session.name, ...others.map((m) => m.name)].sort((x, y) => x.localeCompare(y, 'fr'));
  return h('div', { class: 'card' },
    h('strong', null, 'Mon couple'),
    h('div', { class: 'couple' }, person(names[0], 'left'), h('span', { class: 'heart', 'aria-hidden': 'true' }, others.length ? '❤️' : '···'),
      ...(others.length ? names.slice(1).map((n) => person(n, 'right')) : [person(null, 'missing')])),
    ...(others.length ? [
      h('p', { class: 'muted' }, 'Vos comptes sont reliés. Personne d’autre ne peut vous rejoindre.'),
      h('button', { class: 'link danger', onclick: unlink }, 'Délier nos comptes'),
    ] : [
      h('p', { class: 'muted' }, 'Il manque la personne avec qui vous partagez l’app.'),
      h('button', { class: 'btn primary', onclick: () => inviteSheet() }, 'Inviter mon/ma partenaire'),
      h('button', { class: 'btn', onclick: () => joinSheet() }, 'J’ai reçu un code'),
    ]));
}

function connectionCard() {
  if (session) {
    return [
      h('strong', null, 'Mon compte'),
      h('p', { class: 'muted' }, session.email ? `${session.name} · ${session.email}` : session.name),
      h('p', { class: 'muted', role: 'status' }, syncStatus || 'Synchronisation en attente.'),
      expired
        ? h('button', { class: 'btn primary', onclick: () => signInSheet() }, 'Se reconnecter')
        : h('button', { class: 'btn', 'data-key': 'sync', onclick: syncNow }, 'Synchroniser maintenant'),
      ...(session.email && !expired ? [
        h('button', { class: 'btn', onclick: passwordSheet }, 'Changer mon mot de passe'),
        h('button', { class: 'btn', onclick: newRecoverySheet }, 'Nouveau code de secours'),
      ] : []),
      h('button', { class: 'btn', onclick: signOut }, 'Se déconnecter'),
      !expired && h('button', { class: 'btn danger', onclick: deleteAccountSheet }, 'Supprimer mon compte'),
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
  sheet.classList.remove('typing');
  sheet.replaceChildren(
    h('div', { class: 'head' }, h('h2', { id: 'sheet-title' }, title),
      h('button', { class: 'link', onclick: () => sheet.close() }, 'Fermer')),
    ...content.filter((x) => x != null && x !== false));
  sheet.setAttribute('aria-labelledby', 'sheet-title');
  if (!sheet.open) sheet.showModal();
}
sheet.addEventListener('click', (e) => {
  const r = sheet.getBoundingClientRect();
  if (e.target === sheet && e.clientY && e.clientY < r.top) sheet.close();
});
sheet.addEventListener('close', () => {
  stopDictation?.(); document.body.append(toastBox); render(); });

const field = (label, input, hint) => h('label', { class: 'field' }, h('span', null, label), input, hint && h('small', null, hint));
const decimal = (n) => n == null ? '' : String(n).replace('.', ',');

function deleteHabit(habit) {
  const everyone = session && habit.shared ? ' Elle disparaîtra pour vous deux.' : '';
  if (!confirm(`Supprimer « ${habit.name} » et tout son historique ?${everyone}`)) return;
  c.removeHabit(state, habit.id);
  save();
  sheet.close();
  toast('Habitude supprimée');
}

function editHabit(habit, preset) {
  const v = habit ?? { name: '', emoji: '', unit: '', step: 1, goal: 1, direction: 'min', period: 'day', effort: 1, ...preset };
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
        id: c.newId(), createdDay: c.dayKey(), at: Date.now(), archived: false, deleted: false,
        order: Math.max(-1, ...c.liveHabits(state).map((x) => x.order)) + 1,
      }),
      name, emoji: f.emoji.trim(), unit: f.unit.trim(), step, goal, direction: f.direction, period: f.period,
      recurring: f.type === 'recurring', category: f.category, effort: Number(f.effort),
      ...(!habit && { meals: c.normalize({ habits: [{ id: 'x', updatedAt: 0, name }] }).habits.x.meals }),
      shared: session ? f.shared === 'on' : !!habit?.shared,
    });
    if (category !== c.ALL) category = f.category;
    save();
    sheet.close();
  };
  // La complexité ne sert qu'aux récurrentes.
  const effort = h('fieldset', { hidden: !v.recurring }, h('legend', null, 'Complexité'),
    h('div', { class: 'levels' }, ...c.EFFORTS.map((x) => h('label', null,
      h('input', { type: 'radio', name: 'effort', value: x, checked: v.effort === x }),
      h('span', null, effortBars(x), h('strong', null, EFFORT_NAMES[x]), h('small', null, `${x} pt${x > 1 ? 's' : ''}`))))));
  const type = select('type', { recurring: 'Tâche récurrente, avec des points', other: 'Suivi personnel, sans points' }, v.recurring ? 'recurring' : 'other');
  type.addEventListener('change', () => { effort.hidden = type.value !== 'recurring'; });
  const groups = c.categories(state);
  const group = select('category', Object.fromEntries(groups.map((x) => [x.key, `${x.emoji} ${x.name}`.trim()])), c.categoryOf(v, groups));
  if (!habit) {
    group.addEventListener('change', () => {
      type.value = group.value === c.PERSONAL ? 'other' : 'recurring';
      type.dispatchEvent(new Event('change'));
    });
  }
  openSheet(habit ? 'Modifier l’habitude' : 'Nouvelle habitude',
    h('form', { onsubmit: submit, novalidate: true },
      h('div', { class: 'pair icon-name' },
        field('Emoji', h('input', { name: 'emoji', value: v.emoji, maxlength: 16, autocomplete: 'off', placeholder: '💧' })),
        field('Nom', h('input', { name: 'name', value: v.name, maxlength: 60, autocomplete: 'off', placeholder: 'Boire de l’eau' }))),
      h('div', { class: 'pair' },
        field('Catégorie', group),
        field('Fréquence', select('period', { day: 'Quotidien', week: 'Hebdomadaire', month: 'Mensuel', quarter: 'Trimestriel' }, v.period))),
      field('Type', type),
      effort,
      h('div', { class: 'pair' },
        field('Unité', h('input', { name: 'unit', value: v.unit, maxlength: 20, autocomplete: 'off', autocapitalize: 'none', placeholder: 'fois' })),
        field('Ajouté par « + »', h('input', { name: 'step', value: decimal(v.step), inputmode: 'decimal', autocomplete: 'off' }))),
      h('p', { class: 'muted' }, 'Unité : verres, minutes, km… Vide pour compter simplement des « fois ».'),
      h('div', { class: 'pair' },
        field('Objectif', select('direction', { min: 'Au moins', max: 'Au plus' }, v.direction)),
        field('Quantité', h('input', { name: 'goal', value: decimal(v.goal), inputmode: 'decimal', autocomplete: 'off', placeholder: 'Aucun' }))),
      h('label', { class: 'check' },
        h('input', { type: 'checkbox', name: 'shared', checked: !!v.shared && !!(session || habit), disabled: !session }),
        h('span', null, h('strong', null, 'Partager avec mon/ma partenaire'),
          h('span', { class: 'sub' }, session
            ? 'Les autres membres voient cette habitude et vos totaux, même passés, et y ajoutent leurs propres saisies. Si vous arrêtez, elle disparaît de leur app. Pour une tâche récurrente, le compteur est commun : dès que l’un l’a fait, c’est fait pour vous deux. L’autre peut la faire aussi : une tâche quotidienne, une fois chacun par jour.'
            : 'Il faut d’abord se connecter, avec la roue en haut à droite de l’écran.'))),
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
        onclick: () => deleteHabit(habit),
      }, 'Supprimer')) || '');
}

function openHabit(id, day) {
  const habit = c.findHabit(state, id);
  if (!habit) return sheet.close();
  const today = c.dayKey();
  const common = !!session && c.isCommon(habit);
  const totals = common ? c.countedTotals(state, habit) : c.dayTotals(state, id);
  const s = c.stats(habit, totals, today, c.skipsOf(state, habit));
  const others = common ? contributions(habit) : session ? c.memberTotals(state, habit) : [];
  const log = c.habitLog(state, habit).filter((e) => e.mine || session);
  const error = h('p', { class: 'error', role: 'alert' });
  const refresh = () => { save(); const y = sheet.scrollTop; openHabit(id, day); sheet.scrollTop = y; };
  const stat = (value, label) => h('div', { class: 'stat' }, h('b', null, value), h('span', { class: 'muted' }, label));
  const plural = (n, word) => `${fmt(n)} ${word}${n > 1 && !word.endsWith('s') ? 's' : ''}`;
  const lastText = s.last ? relativeDay(s.last) : 'Jamais';

  const settings = () => {
    const list = c.neighbours(state, state.habits[id]);
    const place = list.findIndex((x) => x.id === id);
    const move = (step) => { c.moveHabit(state, id, step); refresh(); };
    return h('div', null,
      h('h2', null, 'Réglages'),
      h('button', { class: 'btn', onclick: () => editHabit(state.habits[id]) }, 'Modifier l’habitude'),
      list.length > 1 && h('div', { class: 'pair', style: { marginTop: '10px' } },
        h('button', { class: 'btn', disabled: place === 0, onclick: () => move(-1) }, '↑ Monter'),
        h('button', { class: 'btn', style: { marginTop: '0' }, disabled: place === list.length - 1, onclick: () => move(1) }, '↓ Descendre')),
      h('button', { class: 'btn danger', style: { marginTop: '10px' }, onclick: () => deleteHabit(state.habits[id]) }, '🗑️ Supprimer l’habitude'));
  };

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
        if (session && !c.mayNote(state, habit, on, value)) return void (error.textContent = `Vous l’avez déjà faite ${relativeDay(on).toLowerCase()} : ${habit.goal > habit.step ? `${amount(habit, habit.goal)} chacun` : 'une fois chacun'} par jour.`);
        record(habit, on, value);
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
    // Les tâches ont leurs statistiques à part ; le suivi personnel garde les siennes ici.
    ...(habit.recurring ? [] : [h('h2', null, others.length ? 'Ma fréquence' : 'Fréquence'),
    h('div', { class: 'stats' },
      stat(amount(habit, s.total7), 'sur 7 jours'),
      stat(amount(habit, s.perDay), s.span === 1 ? 'en moyenne par jour' : `par jour en moyenne (${s.span} j)`),
      stat(`${s.active} / ${s.span}`, 'jours avec saisie'),
      s.streak == null ? stat(lastText, 'dernière saisie') : stat(plural(s.streak, c.PERIODS[habit.period]), 'd’affilée dans l’objectif')),
    h('h2', null, { day: '14 derniers jours', week: '12 dernières semaines', month: '12 derniers mois', quarter: '12 derniers trimestres' }[habit.period]),
    h('div', null, ...chart(habit, totals, today))]),
    ...(others.length && !habit.recurring ? [h('h2', null, 'Mon/ma partenaire'), h('div', { class: 'stats' }, ...others.map((m) => {
      const o = c.stats(habit, m.totals, today);
      return h('div', { class: 'stat' }, h('b', null, m.name),
        h('span', { class: 'muted' }, `${progressText(common ? { ...habit, goal: null } : habit, c.periodTotal(habit, m.totals, today))}, ${fmt(o.total7)} sur 7 jours`));
    }))] : []),
    habit.ownerId ? '' : settings(),
    h('h2', null, others.length ? 'Qui a fait quoi' : 'Saisies'),
    log.length
      ? h('div', null, ...log.slice(0, 50).map((e) => h('div', { class: 'row log' },
        h('span', { class: 'grow' }, others.length ? h('strong', null, e.mine ? 'Vous' : e.author) : null,
          e.mine && !e.id && h('span', { class: 'sub' }, 'Noté dans Repas'),
          h('span', { class: others.length ? 'sub' : '' }, relativeDay(e.day))),
        h('strong', null, amount(habit, e.value)),
        e.id ? h('button', { class: 'icon', 'aria-label': `Supprimer ${amount(habit, e.value)}, ${relativeDay(e.day)}`, onclick: () => { c.removeEntry(state, e.id); refresh(); } }, '×') : h('span', { class: 'icon' }))),
        log.length > 50 && h('p', { class: 'muted' }, 'Seules les 50 dernières lignes sont affichées.'))
      : h('p', { class: 'muted' }, 'Aucune saisie pour le moment.'));
}

function chart(habit, totals, today) {
  const rows = c.history(habit, totals, today);
  const label = (r) => habit.period === 'day' ? relativeDay(r.start)
    : habit.period === 'week' ? `Du ${short(r.start)} au ${short(r.end)}`
      : habit.period === 'quarter' ? `De ${dateText(r.start, { month: 'long' })} à ${dateText(r.end, { month: 'long', year: 'numeric' })}`
        : dateText(r.start, { month: 'long', year: 'numeric' });
  return bars(rows.map((r) => ({ value: r.total, text: `${label(r)} : ${amount(habit, r.total)}`, axis: short(r.start) })), habit.goal, `objectif : ${fmt(habit.goal ?? 0)}`);
}
// Des colonnes à toucher pour lire leur valeur. `rows` : { value, text, axis }.
function bars(rows, goal, goalLabel) {
  const top = Math.max(1e-9, goal ?? 0, ...rows.map((r) => r.value)) * 1.05;
  const readout = h('p', { class: 'readout muted' });
  const columns = rows.map((r) => h('button', {
    type: 'button', 'aria-label': r.text, onclick: () => pick(r), onpointerenter: () => pick(r), onfocus: () => pick(r),
  }, h('i', { style: { height: `${(r.value / top) * 100}%` } })));
  const pick = (r) => {
    readout.textContent = r.text;
    columns.forEach((b, i) => b.setAttribute('aria-pressed', rows[i] === r));
  };
  pick(rows.at(-1));
  return [readout,
    h('div', { class: 'chart' }, ...columns, goal ? h('span', { class: 'goal', style: { bottom: `${(goal / top) * 100}%` } }) : null),
    h('div', { class: 'axis' }, h('span', null, rows[0].axis),
      goal ? h('span', null, `- - ${goalLabel}`) : null,
      h('span', null, rows.at(-1).axis))];
}

// --- Statistiques d'une tâche : son rythme, son calendrier, et qui la fait ---
const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const statTile = (value, label) => h('div', { class: 'stat' }, h('b', null, value), h('span', { class: 'muted' }, label));
const statCard = (title, ...content) => h('div', { class: 'card' }, h('strong', null, title), ...content);

function openStats(id, tab = 'rhythm') {
  const habit = c.findHabit(state, id);
  if (!habit) return sheet.close();
  const today = c.dayKey();
  const pair = !!session && c.isCommon(habit) && state.shared.members.length === 1;
  // Même ordre, donc mêmes couleurs, que le curseur de l'accueil.
  const people = [{ name: session?.name ?? 'Vous', totals: c.dayTotals(state, id) }, ...(pair ? c.memberTotals(state, habit) : [])]
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  if (pair && people.length < 2) people.push({ ...state.shared.members[0], totals: new Map() });
  people.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const data = c.habitStats(habit, people, today, c.skipsOf(state, habit));
  const tabs = { rhythm: 'Rythme', calendar: 'Calendrier', ...(pair && { pair: 'À deux' }) };
  openSheet(`${habit.emoji} ${habit.name}`.trim(),
    h('nav', { class: 'segments', 'aria-label': 'Statistiques' }, ...Object.entries(tabs).map(([key, name]) => h('button', {
      'aria-current': key === tab && 'true', onclick: () => { openStats(id, key); sheet.querySelector('.segments [aria-current]').focus(); },
    }, name))),
    ...{ rhythm: rhythmStats, calendar: calendarStats, pair: pairStats }[tab](habit, data, people, today));
}

const sinceLast = (data, today) => statTile(sinceText(data.last && c.daysBetween(data.last, today)).replace(/^Il y a 0.*/, 'Aujourd’hui'), 'la dernière fois');
const tooFew = () => h('div', { class: 'card empty' }, h('p', { class: 'muted' }, 'Pas encore assez de recul : ces chiffres apparaîtront quand la tâche aura été faite 3 fois.'));

function rhythmStats(habit, data, people, today) {
  if (data.days.length < 3) return [tooFew()];
  const hero = (value, label) => h('div', { class: 'card' }, h('strong', { class: 'hero' }, value), h('span', { class: 'sub' }, label));
  if (data.daily) {
    const mean = Math.round((data.done / data.of) * 7);
    return [
      hero(`${plural(mean, 'jour')} sur 7`, 'en moyenne · 12 dernières semaines au plus'),
      statCard('Jours réussis par semaine', ...bars(data.weeks.map((w) => ({
        value: w.done, axis: short(w.start), text: `Semaine du ${short(w.start)} : ${w.done} sur ${w.of}`,
      })), 7, '7 jours')),
      h('div', { class: 'stats' }, statTile(`${data.done} sur ${data.of}`, 'jours réussis'), sinceLast(data, today),
        statTile(plural(data.row, 'jour'), 'd’affilée en ce moment'), statTile(plural(data.best, 'jour'), 'd’affilée, votre record')),
    ];
  }
  const planned = data.every && `prévu : ${fmt(data.every)} jours`;
  const longest = Math.max(...data.gaps.map((g) => g.days));
  const mean = Math.round(data.average);
  return [
    hero(mean === 1 ? 'Tous les jours' : `Tous les ${mean} jours`, ['en moyenne', planned].filter(Boolean).join(' · ')),
    statCard('Jours entre deux fois', ...bars(data.gaps.map((g) => ({
      value: g.days, axis: short(g.to), text: `Le ${short(g.to)} : après ${plural(g.days, 'jour')}`,
    })), data.every, planned),
      data.gaps.some((g) => g.skipped) ? h('p', { class: 'muted legend' }, 'Sans les périodes « pas nécessaires ».') : null),
    h('div', { class: 'stats' },
      data.every ? statTile(`${data.gaps.filter((g) => g.ok).length} sur ${data.gaps.length}`, 'fois à temps') : null,
      statTile(plural(longest, 'jour'), 'la plus longue attente'), sinceLast(data, today),
      data.next ? statTile(dateText(data.next, { weekday: 'short', day: 'numeric', month: 'short' }), data.next < today ? 'était à refaire avant' : 'à refaire avant') : null),
  ];
}

// Une lettre par personne ; deux si elles ont la même initiale.
function initials(people) {
  const cut = (n) => people.map((p) => p.name.slice(0, n));
  return people.length > 1 && new Set(cut(1)).size < 2 ? cut(2) : cut(1);
}
const peopleLegend = (people, both) => (people.length > 1
  ? h('p', { class: 'people-legend' }, ...people.map((p, i) => h('span', null, h('i', { class: `who-${i}` }), p.name)),
    both ? h('span', null, h('i', { class: 'cell both' }), 'Tous les deux') : null) : null);

function calendarStats(habit, data, people, today) {
  const marks = initials(people);
  const by = (day) => people.flatMap((p, i) => (p.totals.get(day) > 0 ? [i] : []));
  const kind = (list) => (!list.length ? '' : people.length === 1 ? 'mine' : list.length > 1 ? 'both' : `who-${list[0]}`);
  const top = Math.max(...data.weekdays);
  const often = WEEKDAYS.filter((_, i) => data.weekdays[i] === top);
  let grid;
  if (habit.period === 'day' || habit.period === 'week') {
    const start = c.addDays(c.periodStart(today, 'week'), -84);
    const cells = [];
    let month = '';
    for (let w = 0; w < 13; w++) {
      const monday = c.addDays(start, w * 7);
      const name = dateText(monday, { month: 'short' });
      // Pas deux noms de mois collés : le premier est omis s'il ne dure qu'une semaine ou deux.
      const soon = w === 0 && dateText(c.addDays(monday, 14), { month: 'short' }) !== name;
      cells.push(h('span', { class: 'tick' }, name !== month && !soon && w < 12 ? name : ''));
      month = soon ? '' : name;
      for (let d = 0; d < 7; d++) {
        const day = c.addDays(monday, d);
        const list = day <= today ? by(day) : [];
        cells.push(h('span', { class: `cell ${kind(list)}${day > today ? ' future' : ''}${day === today ? ' today' : ''}` },
          people.length > 1 && list.length === 1 ? marks[list[0]] : list.length > 1 ? '2' : ''));
      }
    }
    const recent = data.days.filter((d) => d >= start).length;
    grid = h('div', { class: 'heat', role: 'img', 'aria-label': `Faite ${plural(recent, 'jour')} sur les 13 dernières semaines. La liste est dans « Détail et réglages ».` },
      h('span'), ...['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((x) => h('span', { class: 'tick' }, x)), ...cells);
  } else {
    grid = h('div', { class: 'year' }, ...data.months.map((m) => {
      const days = data.days.filter((d) => c.periodStart(d, 'month') === m.start);
      return h('div', { class: days.length ? '' : 'none' }, h('span', { class: 'muted' }, dateText(m.start, { month: 'short' })),
        h('span', { class: 'marks' }, ...(days.length ? days.slice(-3).map((d) => h('span', { class: `cell ${kind(by(d))}`, role: 'img', 'aria-label': `${short(d)}, ${by(d).map((i) => people[i].name).join(' et ')}` }, String(c.parseDay(d).getDate()))) : ['–'])));
    }));
  }
  return [
    statCard(habit.period === 'day' || habit.period === 'week' ? '3 derniers mois' : '12 derniers mois', grid,
      peopleLegend(people, data.days.some((d) => by(d).length > 1))),
    data.days.length >= 3 ? statCard('Jours préférés',
      h('span', { class: 'sub' }, often.length === 1 ? `Le plus souvent le ${often[0]}` : 'Pas de jour qui se détache'),
      h('div', { class: 'weekdays' }, ...data.weekdays.map((n, i) => h('span', { role: 'img', 'aria-label': `${WEEKDAYS[i]} : ${n} fois` },
        h('b', null, n || ''), h('i', { style: { height: `${(n / top) * 60}px` } }), h('span', { class: 'muted' }, WEEKDAYS[i][0].toUpperCase()))))) : null,
  ];
}

function pairStats(habit, data, people, today) {
  const extra = (p) => c.bonuses(state).filter((x) => x.habitId === habit.id && x.person === (p.id ?? null) && x.day >= data.months[0].start && x.day <= today).reduce((sum, x) => sum + c.extraOf(x), 0);
  const sum = data.counts[0] + data.counts[1];
  const title = data.months.length === 3 ? '3 derniers mois' : '12 derniers mois';
  if (!sum) return [h('div', { class: 'card empty' }, h('p', { class: 'muted' }, `Personne ne l’a faite sur les ${title}.`))];
  const top = Math.max(...data.months.map((m) => m.counts[0] + m.counts[1]));
  const split = (counts, whole) => h('span', { class: 'split', 'aria-hidden': 'true' }, ...counts.map((n, i) => (n ? h('i', { class: `who-${i}`, style: { width: `${(n / whole) * 100}%` } }) : null)));
  const last = people.filter((p) => p.totals.get(data.last) > 0).map((p) => p.name).join(' et ');
  const since = c.daysBetween(data.last, today);
  return [
    statCard(title, h('div', { class: 'versus' }, ...people.map((p, i) => h('span', null, h('b', null, `${data.counts[i]} fois`),
      h('span', { class: 'sub' }, `${p.name} · ${pts(data.counts[i] * habit.effort + extra(p))}`)))), split(data.counts, sum)),
    statCard('Mois par mois', ...data.months.filter((m) => data.months.length === 3 || m.counts[0] + m.counts[1]).map((m) => h('div', { class: 'month-row' },
      h('span', { class: 'muted' }, dateText(m.start, { month: 'short' })), split(m.counts, top),
      h('b', { 'aria-label': people.map((p, i) => `${p.name} ${m.counts[i]} fois`).join(', ') }, `${m.counts[0]} – ${m.counts[1]}`))), peopleLegend(people)),
    h('div', { class: 'stats' }, statTile(last, since ? `la dernière fois, il y a ${since}\u00a0j` : 'la dernière fois, aujourd’hui'),
      data.run?.n > 1 ? statTile(`${people[data.run.who].name}, ${data.run.n} fois`, 'la plus longue suite') : null),
  ];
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

function todoCard(t) {
  return h('article', { class: `card${t.urgent ? ' urgent' : ''}` },
    t.urgent && h('p', { class: 'tag' }, 'Urgent') || '',
    h('p', { class: 'story' }, t.text),
    h('div', { class: 'row' },
      h('span', { class: 'sub grow' }, byline(t)),
      h('button', { class: 'link', 'data-key': `todo-${t.id}`, 'aria-label': `Modifier : ${t.text}`, onclick: () => editNote('todos', t) }, 'Modifier'),
      h('button', { class: 'icon', 'aria-label': `Supprimer : ${t.text}`, onclick: () => toast(NOTES.todos.removed, discard('todos', t)) }, '×')));
}

function todosScreen() {
  const all = c.visibleTodos(state);
  return [
    h('h1', null, 'À faire'),
    h('button', { class: 'btn primary', 'data-key': 'todo-new', onclick: () => editNote('todos') }, 'Ajouter une tâche'),
    h('button', { class: 'btn', 'data-key': 'todo-review', disabled: !all.length, onclick: () => review('todos') },
      `Passer en revue (${all.length})`),
    h('div', { class: 'anecdotes' }, ...all.map((t) => todoCard(t))),
    !all.length && h('p', { class: 'muted empty' }, 'Rien à faire. Les tâches partagées sont communes : chacun peut les modifier ou les supprimer pour tous les deux.'),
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
    !all.length && h('p', { class: 'muted empty' }, 'Dictez ou écrivez un petit moment à ne pas oublier. Vos anecdotes et celles que votre partenaire partage apparaîtront ici.'),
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

function editNote(kind, a) {
  const words = NOTES[kind];
  const key = draftKey(kind);
  const text = h('textarea', { name: 'text', rows: keyboardMic ? Math.min(4, words.rows) : words.rows, maxlength: c.MAX_TEXT, 'aria-label': words.label, placeholder: words.placeholder },
    a ? a.text : readJson(key) ?? '');
  const keepDraft = () => { // une fermeture par erreur ne perd pas ce qui a été dicté
    if (a) return;
    if (text.value.trim()) writeJson(key, text.value);
    else localStorage.removeItem(key);
  };
  const status = h('p', { class: 'muted', role: 'status' }, keyboardMic ? 'Pour dicter, touchez le micro en bas du clavier. Vous pouvez aussi écrire.'
    : 'Vous pouvez aussi écrire, ou utiliser le micro du clavier.');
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
  mic.addEventListener('click', () => (recorder.active() ? recorder.stop() : recorder.start(text.value)));
  text.addEventListener('input', () => { recorder.cancel(); keepDraft(); });
  const shared = a ? a.shared : !!session; // partagé par défaut ; sans compte, rien ne l'est
  const others = state.shared.members.map((m) => m.name).join(', ');
  const hint = !session ? 'Il faut d’abord se connecter, avec la roue en haut à droite de l’écran.'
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
        const urgent = !!e.target.elements.urgent?.checked;
        if (a) words.edit(a.id, { text: value, shared: share, ...(kind === 'todos' && { urgent }) });
        else words.add(state, value, share, urgent);
        if (!a) localStorage.removeItem(key);
        save();
        sheet.close();
      },
    },
      ...(keyboardMic ? [status, text] : [recorder.supported ? mic : '', text, status]),
      kind === 'todos' ? h('label', { class: 'check' },
        h('input', { type: 'checkbox', name: 'urgent', checked: !!a?.urgent }),
        h('span', null, h('strong', null, 'Urgente'), h('span', { class: 'sub' }, 'Affichée en haut de l’accueil.'))) : '',
      h('label', { class: 'check' },
        h('input', { type: 'checkbox', name: 'shared', checked: shared && !!session, disabled: !session || !!a?.ownerId }),
        h('span', null, h('strong', null, 'Partager avec mon/ma partenaire'), h('span', { class: 'sub' }, hint))),
      error,
      h('button', { class: 'btn primary' }, 'Enregistrer')),
    a ? h('button', { class: 'btn danger', style: { marginTop: '10px' }, onclick: () => { const undo = discard(kind, a); sheet.close(); toast(words.removed, undo); } }, 'Supprimer') : '');
  stopDictation = recorder.cancel;
  if (keyboardMic) { // le clavier s'ouvre tout de suite, et la feuille reste au-dessus de lui
    sheet.classList.add('typing');
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
  }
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
    const note = todos ? (a.shared && session ? 'Tâche commune : la supprimer la retire pour vous deux.' : '')
      : a.mine ? '' : `Masquer la retire de votre app ; ${a.author} la garde.`;
    const card = h('article', { class: 'card swipe', tabindex: 0 },
      h('span', { class: 'stamp keep', 'aria-hidden': 'true' }, keepText),
      h('span', { class: 'stamp drop', 'aria-hidden': 'true' }, drop),
      h('p', { class: 'story' }, a.text),
      h('p', { class: 'sub' }, (a.urgent ? 'Urgent · ' : '') + byline(a) + (todos ? '' : ` · ${a.votes} vote${a.votes > 1 ? 's' : ''}`)));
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

// --- Repas ---

function dayName(day, today = 'Aujourd’hui', weekday = 'short') {
  const n = c.daysBetween(c.dayKey(), day);
  const name = n === 0 ? today : n === 1 ? 'Demain' : n === -1 ? 'Hier' : Math.abs(n) < 7 ? dateText(day, { weekday, ...(weekday === 'long' && { day: 'numeric' }) }) : short(day);
  return name[0].toUpperCase() + name.slice(1);
}
const slotName = ({ day, slot }) => (slot === 'soir' ? dayName(day, 'Ce soir') : dayName(day, 'Ce') + ' midi');
// Même ordre et mêmes couleurs que le curseur de l'accueil.
const couple = () => [{ id: 'me', name: session?.name ?? 'Moi' }, ...state.shared.members].sort((a, b) => a.name.localeCompare(b.name, 'fr'));

function mealFaces(meal) {
  if (!meal) return null;
  const people = couple();
  const cooks = people.map((p, i) => ({ ...p, i })).filter((p) => meal.who.includes(p.id));
  const label = meal.out ? 'Restaurant ou livraison' : cooks.length ? `Préparé par ${cooks.map((p) => p.name).join(' et ')}` : 'On ne sait pas encore qui prépare';
  return h('span', { class: 'faces', role: 'img', 'aria-label': label },
    ...(meal.out ? [h('span', { class: 'emoji' }, '🛵')]
      : cooks.length ? cooks.map((p) => h('span', { class: `face mini${p.i ? ' second' : ''}` }, [...p.name][0].toUpperCase()))
        : [h('span', { class: 'face mini unknown' }, '?')]));
}

// Le cœur : je touche, j'aime ce plat. Le nombre dit combien de nous deux l'aiment.
function heartButton(meal, likers) {
  const who = likers.get(c.dishKey(meal.text)) ?? [];
  const mine = who.includes('me');
  const names = couple().filter((p) => who.includes(p.id)).map((p) => p.name).join(' et ');
  return h('button', {
    class: `like${mine ? ' mine' : ''}`, 'aria-pressed': String(mine), 'data-key': `like-${meal.day}-${meal.slot}`,
    'aria-label': `J’aime ${meal.text}${names ? `, aimé par ${names}` : ''}`,
    onclick: () => { c.like(state, meal.text, !mine); save(); },
  }, h('span', { 'aria-hidden': 'true' }, mine ? '♥' : '♡'), who.length ? h('small', null, who.length) : null);
}

const agoText = (day) => {
  const days = c.daysBetween(day, c.dayKey());
  return days < 60 ? `Il y a ${Math.round(days / 7)} semaines` : `Il y a ${Math.round(days / 30.4)} mois`;
};

function redoList() {
  const list = c.toRedo(state);
  if (!list.length) return [];
  const plan = (dish) => {
    const free = c.slots(14).find((at) => !c.mealAt(state, at));
    if (!free) return void toast('Aucun soir libre dans les deux semaines');
    c.setMeal(state, { ...free, text: dish.text, who: [], out: dish.out });
    save();
    toast(`${dish.text} : ${slotName(free).toLowerCase()}`, () => { c.removeMeal(state, free); save(); });
  };
  return [h('h2', null, 'À refaire ?'), h('div', { class: 'card meals' }, ...list.map((x) => h('div', { class: 'meal' },
    h('span', { class: 'grow' }, h('strong', null, x.text),
      h('span', { class: 'sub' }, `${agoText(x.day)} · ♥ ${couple().filter((p) => x.who.includes(p.id)).map((p) => p.name).join(' et ')}`)),
    h('button', { class: 'plan', 'aria-label': `Prévoir ${x.text}`, onclick: () => plan(x) }, 'Prévoir'))))];
}

const DAYS_AHEAD = 5;
let mealView = 'meals'; // ou 'courses'
function mealsScreen() {
  const missing = c.courses(state).filter((x) => !x.done).length;
  const view = (id, label, n) => h('button', { 'aria-current': mealView === id && 'true', 'data-key': `view-${id}`, onclick: () => { mealView = id; render(); scrollTo(0, 0); } }, label, n ? h('b', null, ` ${n}`) : null);
  return [h('h1', null, 'Repas'),
    h('nav', { class: 'segments', 'aria-label': 'Repas et courses' }, view('meals', 'Repas'), view('courses', 'Courses', missing)),
    ...(mealView === 'courses' ? coursesList() : mealsList())];
}
function coursesList() {
  const list = c.courses(state);
  const bought = list.filter((x) => x.done);
  return [
    list.length ? h('div', { class: 'card courses' }, ...list.map((x) => h('button', {
      class: `course${x.done ? ' bought' : ''}`, role: 'checkbox', 'aria-checked': String(x.done), 'data-key': `course-${x.key}`,
      onclick: () => { c.checkItem(state, x, !x.done); save(); },
    }, h('span', { class: 'box', 'aria-hidden': 'true' }, x.done ? '✓' : ''),
    h('span', { class: 'grow' }, h('strong', null, x.name),
      h('span', { class: 'sub' }, x.dishes.length ? x.dishes.join(', ') : x.by && session ? `Ajouté par ${x.by === 'me' ? 'vous' : x.by}` : '')))))
      : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'Rien à acheter. Touchez un repas à venir pour dire ce qu’il manque, ou ajoutez un article.')),
    h('button', { class: 'btn primary', onclick: addCourse }, 'Ajouter un article'),
    bought.length ? h('button', { class: 'btn', onclick: () => {
      c.removeItems(state, bought);
      save();
      toast(plural(bought.length, 'article') + (bought.length > 1 ? ' retirés' : ' retiré'), () => { c.restoreItems(state, bought); save(); });
    } }, bought.length > 1 ? 'Retirer les articles cochés' : 'Retirer l’article coché') : null,
  ].filter(Boolean);
}
const namesIn = (text) => text.split(/[,\n]/).map((x) => x.trim()).filter(Boolean).map((x) => x[0].toUpperCase() + x.slice(1));
function addCourse() {
  const input = h('input', { name: 'text', maxlength: 200, autocomplete: 'off', placeholder: 'Café, papier toilette' });
  openSheet('Ajouter un article', h('form', { onsubmit: (e) => {
    e.preventDefault();
    const names = namesIn(input.value);
    if (!names.length) return void input.focus();
    for (const x of names) c.addItem(state, x.slice(0, 60));
    save();
    input.value = '';
    input.focus();
    toast(`${names.join(', ')} : dans les courses`);
  } }, field('Quoi', input), h('p', { class: 'muted' }, 'Pour en ajouter plusieurs, séparez-les par une virgule.'), h('button', { class: 'btn primary' }, 'Ajouter')));
}

// La fiche d'un repas prévu : ce qu'on a, ce qu'il manque. `sorting` : on retire des ingrédients de la liste.
function openMeal(at, sorting = false) {
  const meal = c.mealAt(state, at);
  if (!meal) return sheet.close();
  const names = c.ingredients(state, meal.text);
  const cooks = couple().filter((p) => meal.who.includes(p.id)).map((p) => p.name);
  const again = (key, next = sorting) => {
    const y = sheet.scrollTop;
    save();
    openMeal(at, next);
    sheet.scrollTop = y;
    if (key) [...sheet.querySelectorAll('[data-key]')].find((x) => x.dataset.key === key)?.focus({ preventScroll: true });
  };
  const missing = names.filter((x) => c.ingredientStatus(state, meal, x) === 'missing');
  const row = (name) => {
    const status = c.ingredientStatus(state, meal, name);
    const choice = (value, label) => h('button', { class: `stock ${value}`, 'aria-pressed': String(status === value), 'aria-label': `${label} : ${name}`, 'data-key': `${value}-${name}`,
      onclick: () => { c.setIngredient(state, meal, name, status === value ? null : value); again(`${value}-${name}`); } }, label);
    return h('div', { class: 'ingredient' }, h('strong', { class: 'grow' }, name),
      ...(sorting ? [h('button', { class: 'icon', 'aria-label': `Retirer ${name}`, onclick: () => { c.setIngredients(state, meal.text, names.filter((x) => x !== name)); again(); } }, '×')]
        : [choice('have', 'J’ai'), choice('missing', 'Il manque')]));
  };
  const input = h('input', { name: 'text', maxlength: 200, autocomplete: 'off', placeholder: 'Ajouter un ingrédient', 'aria-label': 'Ajouter un ingrédient', 'data-key': 'add-ingredient' });
  openSheet(meal.text,
    h('p', { class: 'muted' }, [slotName(at), cooks.length ? `${cooks.join(' et ')} ${cooks.length > 1 ? 'préparent' : 'prépare'}` : ''].filter(Boolean).join(' · ')),
    h('h2', null, 'Ingrédients'),
    h('div', { class: 'card ingredients' }, ...names.map(row),
      names.length ? null : h('p', { class: 'muted' }, 'Je ne connais pas ce plat. Ajoutez ses ingrédients une fois : ils seront proposés la prochaine fois.'),
      h('form', { class: 'ingredient', onsubmit: (e) => {
        e.preventDefault();
        const added = namesIn(input.value).map((x) => x.slice(0, 60));
        if (!added.length) return;
        c.setIngredients(state, meal.text, [...names, ...added]);
        again('add-ingredient', false);
      } }, input, h('button', { class: 'stock' }, 'Ajouter'))),
    h('p', { class: 'in-courses', role: 'status' }, missing.length ? `🛒 Dans vos courses : ${missing.join(', ').toLowerCase()}` : ''),
    names.length ? h('button', { class: 'btn', onclick: () => again(null, !sorting) }, sorting ? 'Terminé' : 'Retirer des ingrédients') : null,
    h('button', { class: 'btn', onclick: () => editMeal(at, meal) }, 'Modifier le repas'));
}
function mealsList() {
  const likers = c.likers(state);
  const line = (at, name, empty) => {
    const meal = c.mealAt(state, at);
    const past = c.isPast(at);
    const row = h('button', { class: 'meal', 'data-key': `meal-${at.day}-${at.slot}`, onclick: () => (meal && !past && !meal.out ? openMeal(at) : editMeal(at, meal)) },
      h('span', { class: 'when' }, name), h('strong', { class: meal ? '' : 'add' }, meal?.text ?? `+ ${empty}`), mealFaces(meal));
    return h('div', { class: 'meal-row', 'data-drop': past ? null : `${at.day} ${at.slot}` }, row,
      !meal ? null : past ? heartButton(meal, likers) : mealGrip(at, meal));
  };
  const next = c.slots(DAYS_AHEAD);
  const linked = [...c.liveHabits(state), ...c.sharedHabits(state)].some((x) => x.meals);
  return [
    h('h2', null, 'À venir'),
    ...next.map((soir) => {
      const midi = { day: soir.day, slot: 'dejeuner' };
      const planned = c.mealAt(state, midi), over = c.isPast(midi);
      const name = dayName(soir.day, 'Aujourd’hui', 'long');
      const free = !planned && !over;
      return h('div', { class: 'card meals' },
        h('div', { class: 'meal-head', 'data-drop': free ? `${midi.day} ${midi.slot}` : null }, h('h3', null, name),
          free ? h('button', { class: 'add-lunch', 'data-key': `lunch-${soir.day}`, 'aria-label': `Prévoir un midi : ${name}`, onclick: () => editMeal(midi) }, '+ Midi') : null),
        planned && !over ? line(midi, 'Midi') : null, line(soir, 'Soir', 'Prévoir un repas'));
    }),
    h('p', { class: 'muted note' }, 'Pour déplacer un repas, glissez-le par ses trois traits. Si la place est prise, les deux repas s’échangent.'),
    ...redoList(),
    h('h2', null, 'Derniers repas'),
    h('div', { class: 'card meals' }, ...c.pastSlots(state, 2).map((at) => line(at, slotName(at), 'Noter ce repas'))),
    h('button', { class: 'btn primary', onclick: () => editMeal(next.find((at) => !c.mealAt(state, at)) ?? next[0]) }, 'Ajouter un repas'),
    linked ? h('p', { class: 'muted note' }, 'Un repas prévu passe dans les repas mangés à 14 h le midi et à 21 h le soir, et coche « Préparer le repas » pour qui l’a préparé.')
      : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'Pour que les repas comptent dans les points, ajoutez la tâche « Préparer le repas ». Elle se cochera toute seule.'),
        h('button', { class: 'btn', onclick: () => editHabit(null, IDEAS.find((x) => x.name === c.MEAL_HABIT)) }, 'Ajouter la tâche')),
  ];
}

// La poignée d'un repas : glisser le déplace ; un simple toucher (ou VoiceOver) ouvre la feuille où changer le jour.
function mealGrip(at, meal) {
  const key = `${at.day} ${at.slot}`;
  let start = null, fly = null, y = 0, target = null, dragged = false;
  const find = () => [...main.querySelectorAll('[data-drop]')].find((el) => {
    const box = el.getBoundingClientRect();
    return y >= box.top && y < box.bottom && el.dataset.drop !== key;
  }) ?? null;
  const follow = () => {
    if (!fly) return;
    // Près d'un bord, la page défile pour atteindre les autres jours.
    if (y < 80) scrollBy(0, -7);
    else if (y > innerHeight - 120) scrollBy(0, 7);
    fly.style.transform = `translateY(${y - start.y}px)`;
    const over = find();
    if (over !== target) {
      target?.classList.remove('drop-here');
      over?.classList.add('drop-here');
      target = over;
    }
    requestAnimationFrame(follow);
  };
  const end = () => {
    const to = target?.dataset.drop.split(' ');
    fly?.remove();
    target?.classList.remove('drop-here');
    main.querySelector('.lifted')?.classList.remove('lifted');
    start = fly = target = null;
    return to && { day: to[0], slot: to[1] };
  };
  return h('button', {
    class: 'grip', 'data-key': `grip-${key}`, 'aria-label': `Déplacer ${meal.text}`,
    onclick: () => { if (dragged) dragged = false; else editMeal(at, meal); },
    oncontextmenu: (e) => e.preventDefault(),
    onpointerdown: (e) => {
      if (e.button || !e.isPrimary) return;
      dragged = false;
      y = e.clientY;
      start = { y };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onpointermove: (e) => {
      if (!start) return;
      y = e.clientY;
      if (fly || Math.abs(y - start.y) < 6) return;
      const row = e.currentTarget.closest('.meal-row');
      const box = row.getBoundingClientRect();
      dragged = true;
      fly = row.cloneNode(true);
      fly.className = 'meal-row meal-fly';
      fly.setAttribute('aria-hidden', 'true');
      Object.assign(fly.style, { top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px` });
      row.classList.add('lifted');
      document.body.append(fly);
      follow();
    },
    onpointercancel: end,
    onpointerup: () => {
      target = fly && find();
      const to = end();
      if (!to) return;
      if (c.isPast(to) || c.isPast(at)) return void toast('Ce repas est déjà passé'); // l'heure a tourné pendant le geste
      const there = c.mealAt(state, to);
      c.moveMeal(state, at, to);
      save();
      toast(there ? `${meal.text} et ${there.text} : échangés` : `${meal.text} : ${slotName(to).toLowerCase()}`, () => { c.moveMeal(state, to, at); save(); });
    },
  }, h('span', { 'aria-hidden': 'true' }));
}
const chips = (name, options, value) => h('div', { class: 'chips' }, ...options.map(([v, label]) => h('label', null,
  h('input', { type: 'radio', name, value: v, checked: v === value }), h('span', null, label))));

function editMeal(at, meal) {
  const people = couple();
  const days = [...new Set([at.day, ...c.slots(DAYS_AHEAD).map((x) => x.day)])].sort();
  const other = h('div', { class: 'other', hidden: true }, h('input', { type: 'date', name: 'day', value: at.day, 'aria-label': 'Jour' }));
  const text = h('input', { name: 'text', maxlength: 120, autocomplete: 'off', value: meal?.text });
  const error = h('p', { class: 'error', role: 'alert' });
  const replaces = h('p', { class: 'muted', role: 'status' });
  const chosen = (form) => {
    const f = new FormData(form);
    return { day: f.get('when') === 'other' ? f.get('day') : f.get('when'), slot: f.get('slot') };
  };
  const cook = !meal ? '' : meal.out ? 'out' : meal.who.filter(Boolean).length > 1 ? 'all' : meal.who.find((id) => people.some((p) => p.id === id)) ?? '';
  const names = c.dishes(state);
  openSheet(meal ? 'Modifier le repas' : 'Ajouter un repas',
    h('form', {
      novalidate: true,
      onchange: (e) => {
        const form = e.currentTarget;
        other.hidden = new FormData(form).get('when') !== 'other';
        const there = c.mealAt(state, chosen(form));
        replaces.textContent = !there || there.id === meal?.id ? '' : meal ? `Échangera sa place avec « ${there.text} ».` : `Remplacera « ${there.text} ».`;
      },
      onsubmit: (e) => {
        e.preventDefault();
        const { day, slot } = chosen(e.target);
        const value = text.value.trim();
        const who = new FormData(e.target).get('who');
        if (!day) return void (error.textContent = 'Choisissez un jour.');
        if (!value) return void (error.textContent = 'Écrivez ce que vous mangez.');
        if (meal) c.moveMeal(state, at, { day, slot });
        c.setMeal(state, { day, slot, text: value, out: who === 'out', who: who === 'all' ? people.map((p) => p.id) : !who || who === 'out' ? [] : [who] }, meal);
        save();
        sheet.close();
        toast('Repas enregistré');
      },
    },
      h('fieldset', null, h('legend', null, 'Quand'), chips('when', [...days.map((x) => [x, dayName(x)]), ['other', 'Autre…']], at.day), other,
        h('div', { class: 'moment' }, chips('slot', [['dejeuner', 'Midi'], ['soir', 'Soir']], at.slot)), replaces),
      field('Quoi', text),
      names.length ? h('div', { class: 'dishes' }, h('p', { class: 'muted' }, 'Déjà notés :'),
        h('div', { class: 'chips' }, ...names.map((n) => h('button', { type: 'button', onclick: () => { text.value = n; } }, n)))) : '',
      h('fieldset', null, h('legend', null, 'Qui prépare'),
        chips('who', [...people.map((p) => [p.id, p.name]), ...(people.length > 1 ? [['all', 'Ensemble']] : []), ['out', 'Resto, livraison']], cook)),
      error,
      h('button', { class: 'btn primary' }, 'Enregistrer')),
    meal ? h('button', { class: 'btn danger', style: { marginTop: '10px' }, onclick: () => {
      c.removeMeal(state, meal);
      save();
      sheet.close();
      toast('Repas supprimé', () => { c.setMeal(state, meal); save(); });
    } }, 'Supprimer') : '');
}

// --- Compte ---

// Feuille avec un formulaire : `send` reçoit les valeurs ; son erreur s'affiche au-dessus du bouton.
function formSheet(title, content, submit, send, ...after) {
  const error = h('p', { class: 'error', role: 'alert' });
  const onsubmit = async (e) => {
    e.preventDefault();
    const button = e.target.querySelector('[type=submit]');
    button.disabled = true;
    error.textContent = '';
    try {
      await send(Object.fromEntries(new FormData(e.target)));
    } catch (err) {
      if (!err.code) throw err;
      error.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  };
  openSheet(title, h('form', { onsubmit, novalidate: true }, ...content, error, h('button', { class: 'btn primary', type: 'submit' }, submit)), ...after);
}
const emailField = (value) => field('E-mail', h('input', { name: 'email', type: 'email', autocomplete: 'username', autocapitalize: 'none', maxlength: 200, value }));
const passwordField = (name = 'password', label = 'Mot de passe', isNew = false) =>
  field(label, h('input', { name, type: 'password', autocomplete: isNew ? 'new-password' : 'current-password' }), isNew && '10 caractères au moins.');
const codeField = (label, value) => field(label, h('input', { name: 'code', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', value }));
const otherChoice = (text, onclick) => h('button', { class: 'btn', style: { marginTop: '10px' }, onclick }, text);

function signInSheet(create = false) {
  if (create) {
    return formSheet('Créer un compte', [
      field('Prénom', h('input', { name: 'name', autocomplete: 'given-name', maxlength: 40 }), 'Affiché à votre partenaire et sur le curseur.'),
      emailField(),
      passwordField('password', 'Mot de passe', true),
      codeField('Code d’invitation', invitation),
      h('p', { class: 'muted' }, 'Reçu de votre partenaire, ou de la personne qui vous fait découvrir l’app. ', privacyLink()),
    ], 'Créer mon compte', async (body) => signedIn(await api('signup', body)), otherChoice('J’ai déjà un compte', () => signInSheet()));
  }
  formSheet('Connexion', [
    emailField(session?.email ?? session?.name),
    h('p', { class: 'muted' }, 'Ancien compte sans e-mail : entrez votre prénom.'),
    passwordField(),
  ], 'Se connecter', async (body) => signedIn(await api('login', body)),
  otherChoice('Mot de passe oublié', recoverSheet), !session && otherChoice('Créer un compte', () => signInSheet(true)) || '');
}

function recoverSheet() {
  formSheet('Mot de passe oublié', [
    emailField(session?.email),
    codeField('Code de secours'),
    passwordField('password', 'Nouveau mot de passe', true),
    h('p', { class: 'muted' }, 'Vos autres appareils seront déconnectés, et vous recevrez un nouveau code de secours.'),
  ], 'Changer mon mot de passe', async (body) => signedIn(await api('recover', body)));
}

function recoverySheet(code) {
  const next = h('button', { class: 'btn primary', disabled: true, onclick: () => { sheet.close(); sheet.replaceChildren(); } }, 'Continuer');
  openSheet('Votre code de secours',
    h('p', { class: 'muted' }, 'Il sert à choisir un nouveau mot de passe si vous oubliez le vôtre. Il ne sera plus affiché ensuite. Sans lui, un mot de passe oublié ne peut pas être récupéré.'),
    h('p', { class: 'code' }, code),
    h('button', {
      class: 'btn',
      onclick: () => navigator.clipboard.writeText(code).then(() => toast('Code copié'), () => toast('Appuyez longuement sur le code pour le copier.')),
    }, 'Copier'),
    navigator.share && h('button', {
      class: 'btn', style: { marginTop: '10px' },
      onclick: () => navigator.share({ text: `50-50 Family, code de secours : ${code}` }).catch(() => {}),
    }, 'Enregistrer ou envoyer…') || '',
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'kept', onchange: (e) => { next.disabled = !e.target.checked; } }),
      h('span', null, h('strong', null, 'J’ai mis ce code en lieu sûr'))),
    next);
}

function emailSheet() {
  formSheet('Ajouter mon e-mail', [
    emailField(),
    h('p', { class: 'muted' }, 'Il sert seulement à vous connecter. Votre partenaire ne le voit pas. Vérifiez-le bien : il ne se change pas ensuite.'),
  ], 'Enregistrer', async (body) => {
    const { email, recovery } = await api('email', body);
    setSession({ ...session, email });
    render();
    recoverySheet(recovery);
  });
}

function passwordSheet() {
  formSheet('Changer mon mot de passe', [passwordField('password', 'Mot de passe actuel'), passwordField('next', 'Nouveau mot de passe', true),
    h('p', { class: 'muted' }, 'Vos autres appareils seront déconnectés.')], 'Changer mon mot de passe', async (body) => {
    await api('password', body);
    sheet.close();
    toast('Mot de passe changé');
  });
}

function newRecoverySheet() {
  formSheet('Nouveau code de secours', [h('p', { class: 'muted' }, 'L’ancien code ne marchera plus.'), passwordField()],
    'Afficher un nouveau code', async (body) => recoverySheet((await api('recovery', body)).recovery));
}

function joinSheet(code) {
  formSheet('Relier nos comptes', [
    h('p', { class: 'muted' }, 'Entrez le code que votre partenaire vous a envoyé. Vous verrez alors chacun ce que l’autre partage.'),
    codeField('Code de votre partenaire', code),
  ], 'Relier nos comptes', async (body) => {
    await api('join', body);
    sheet.close();
    await syncNow();
    toast('Vos comptes sont reliés');
  });
}

async function unlink() {
  if (!confirm('Délier vos deux comptes ?\n\nChacun garde ce qu’il a créé et ne voit plus rien de l’autre. Les habitudes et les tâches créées par l’autre disparaîtront de votre app.')) return;
  try { await api('unlink'); } catch (e) { return toast(e.message); }
  await syncNow();
  toast('Comptes déliés');
}

function deleteAccountSheet() {
  formSheet('Supprimer mon compte', [
    h('p', null, 'Votre compte, vos habitudes, vos repas, vos anecdotes et vos tâches seront effacés, y compris celles que vous partagez. C’est définitif.'),
    h('p', { class: 'muted' }, 'Pour en garder une copie, touchez d’abord « Exporter » dans les réglages.'),
    passwordField(),
  ], 'Supprimer définitivement', async (body) => {
    const { userId } = session;
    await api('delete', body);
    clearTimeout(syncTimer);
    forget(userId, true);
    sheet.close();
    toast('Compte supprimé');
  });
}

function signedIn(s) {
  if (session?.userId !== s.userId) {
    const local = session ? c.emptyState() : state;
    const hasLocal = c.KINDS.some((kind) => Object.values(local[kind]).some((x) => !x.deleted));
    const move = hasLocal && confirm(`Ajouter les données déjà saisies sur ce téléphone au compte de ${s.name} ?\n\n« Annuler » les laisse de côté, sans les effacer.`);
    setSession({ userId: s.userId, name: s.name });
    state = load(s.userId);
    if (move) {
      state = c.merge(state, local, { send: true });
      writeJson(dataKey(s.userId), state);
      localStorage.removeItem(dataKey());
    }
  }
  expired = false;
  syncStatus = 'Synchronisation…';
  if (s.recovery) recoverySheet(s.recovery);
  else sheet.close();
  render();
  syncNow();
}

// Retire le compte de ce téléphone.
function forget(userId, withData) {
  setSession(null);
  if (withData) localStorage.removeItem(dataKey(userId));
  for (const kind of Object.keys(NOTES)) localStorage.removeItem(draftKey(kind, userId));
  state = load();
  syncStatus = '';
  expired = false;
  push = null;
  render();
}

async function signOut() {
  const old = session;
  clearTimeout(syncTimer);
  await syncNow();
  if (session?.userId !== old.userId) return;
  const kept = Object.keys(state.dirty).length > 0;
  if (kept && !confirm('Certaines saisies n’ont pas été envoyées. Elles resteront sur ce téléphone et repartiront à votre prochaine connexion. Se déconnecter ?')) return;
  forget(old.userId, !kept);
  api('logout').catch(() => {});
}

// --- Partage et sauvegarde ---

const appUrl = () => location.origin + location.pathname;

async function inviteSheet(newCouple = false) {
  let code;
  try { ({ code } = await api('invite', { newCouple })); } catch (e) { return toast(e.message); }
  const url = `${appUrl()}#invitation-${code}`;
  const where = 'Dans l’app : la roue en haut à droite, puis « Créer un compte »';
  openSheet(newCouple ? 'Inviter un couple' : 'Inviter mon/ma partenaire',
    h('p', null, newCouple
      ? 'Envoyez ce code à l’une des deux personnes. Une fois son compte créé, elle invitera l’autre elle-même. Le code sert une seule fois, pendant 7 jours.'
      : 'Vous verrez chacun ce que l’autre partage. Le code sert une seule fois, pendant 7 jours.'),
    h('p', { class: 'code' }, code),
    h('ol', { class: 'muted' },
      h('li', null, 'Ouvrir le lien dans Safari, puis Partager > Sur l’écran d’accueil.'),
      h('li', null, 'Ouvrir l’app depuis la nouvelle icône.'),
      h('li', null, 'Toucher la roue en haut à droite, puis « Créer un compte », et entrer le code.'),
      !newCouple && h('li', null, 'Avec un compte déjà créé : la roue, puis « J’ai reçu un code ».')),
    h('button', {
      class: 'btn primary',
      onclick: () => shareLink(`${newCouple ? 'Découvrez' : 'Rejoins-moi sur'} 50-50 Family. ${newCouple ? 'Ouvrez' : 'Ouvre'} le lien dans Safari, puis Partager > Sur l’écran d’accueil. ${where}, avec le code ${code}.`, url),
    }, 'Envoyer l’invitation'));
}

async function shareLink(text, url) {
  try {
    if (navigator.share) return await navigator.share({ title: '50-50 Family', text, url });
    await navigator.clipboard.writeText(`${text} ${url}`);
    toast('Texte copié');
  } catch (e) {
    if (e.name !== 'AbortError') toast(url);
  }
}

async function exportData() {
  const file = new File([JSON.stringify(Object.fromEntries(c.KINDS.map((kind) => [kind, state[kind]])))], `50-50-family-${c.dayKey()}.json`, { type: 'application/json' });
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
let lastSlot = '';
setInterval(() => {
  if (document.hidden) return;
  syncNow();
  // L'heure d'un repas vient de passer : les listes et les points changent.
  const now = c.dayKey() + Object.keys(c.SLOTS).filter((slot) => c.isPast({ day: c.dayKey(), slot })).join();
  if (lastSlot !== now && !sheet.open) { lastSlot = now; render(); }
}, 60000); // saisies des autres membres

if (invitation) tab = 'account';
render();
if (invitation && !session) signInSheet(true);
else if (invitation && !state.shared.members.length) joinSheet(invitation);
syncNow();
navigator.storage?.persist?.();
navigator.serviceWorker?.register('sw.js').catch(() => {});
navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data === 'accueil' && !sheet.open) goTo('home'); });
