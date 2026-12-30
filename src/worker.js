// Serveur : sert l'app (dossier docs/) et garde les données dans une base SQLite
// (Durable Object). Un compte appartient à un couple de deux personnes au plus ; rien ne
// circule d'un couple à l'autre : toute lecture des données d'autrui passe par `couple`.
import { DurableObject } from 'cloudflare:workers';
import { ASK_MS, COMMON, KINDS, addDays, emptyState, normalize, receive, shares, visibleTodos } from '../docs/core.js';
import { afterNight, correctEvenings, lastEvening, missingEvenings, nextEvening, nextTime, parisAt, parisDay } from './evenings.js';
import { bonusMessage, cursorMessage, goodEndpoint, newServerKey, send, urgentMessages, wordMessage } from './push.js';
import { ASK_DAYS, BACKUP_DAYS, erased, inHistory, wipeMessages } from './wipe.js';

const DAY = 86400000;
const SESSION_DAYS = 365;
const MAX_BODY = 2_000_000;
const COUPLE = 2;
const UNDO = 15000; // le temps d'annuler un mot avant que l'autre soit prévenu

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (request.method !== 'POST') return json({ error: 'method' }, 405);
    // Refuse les requêtes déclenchées depuis un autre site.
    if (request.headers.get('Origin') !== url.origin) return json({ error: 'origin' }, 403);
    return env.STORE.get(env.STORE.idFromName('foyer')).fetch(request);
  },
};

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, login TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS habits (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        habit_id TEXT NOT NULL, day TEXT NOT NULL, value REAL NOT NULL, deleted INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS anecdotes (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reactions (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        anecdote_id TEXT NOT NULL, vote INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS todos (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meals (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS meals_rev ON meals (user_id, rev);
      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS categories_rev ON categories (user_id, rev);
      CREATE TABLE IF NOT EXISTS likes (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS likes_rev ON likes (user_id, rev);
      CREATE TABLE IF NOT EXISTS challenges (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS challenges_rev ON challenges (user_id, rev);
      CREATE TABLE IF NOT EXISTS skips (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS skips_rev ON skips (user_id, rev);
      CREATE TABLE IF NOT EXISTS thanks (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS thanks_rev ON thanks (user_id, rev);
      CREATE TABLE IF NOT EXISTS thanks_push (id TEXT PRIMARY KEY, due INTEGER NOT NULL, sent INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS bonuses (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS bonuses_rev ON bonuses (user_id, rev);
      CREATE TABLE IF NOT EXISTS courses (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS courses_rev ON courses (user_id, rev);
      CREATE TABLE IF NOT EXISTS recipes (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL,
        visible INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS recipes_rev ON recipes (user_id, rev);
      CREATE TABLE IF NOT EXISTS wipe_asks (couple TEXT PRIMARY KEY, id TEXT NOT NULL, user_id TEXT NOT NULL, until INTEGER NOT NULL, refused INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS wipes (id INTEGER PRIMARY KEY AUTOINCREMENT, couple TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS wipe_backup (wipe INTEGER NOT NULL, user_id TEXT NOT NULL, tbl TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS evenings (
        couple TEXT NOT NULL, day TEXT NOT NULL, user_id TEXT NOT NULL, points REAL NOT NULL, PRIMARY KEY (couple, day, user_id));
      CREATE TABLE IF NOT EXISTS push (
        endpoint TEXT PRIMARY KEY, token TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
        urgent INTEGER NOT NULL, urgent_at TEXT NOT NULL, urgent_sent TEXT NOT NULL,
        cursor INTEGER NOT NULL, cursor_at TEXT NOT NULL, cursor_sent TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS todos_rev ON todos (user_id, rev);
      CREATE INDEX IF NOT EXISTS anecdotes_rev ON anecdotes (user_id, rev);
      CREATE INDEX IF NOT EXISTS reactions_rev ON reactions (user_id, rev);
      CREATE INDEX IF NOT EXISTS habits_rev ON habits (user_id, rev);
      CREATE INDEX IF NOT EXISTS entries_rev ON entries (user_id, rev);
      CREATE INDEX IF NOT EXISTS entries_habit ON entries (habit_id, day);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `);
    ctx.storage.transactionSync(() => this.migrate());
    if (!this.rows("SELECT 1 FROM pragma_table_info('push') WHERE name = 'thanks'").length) {
      this.sql.exec('ALTER TABLE push ADD COLUMN thanks INTEGER NOT NULL DEFAULT 1');
    }
    if (!this.rows("SELECT 1 FROM pragma_table_info('evenings') WHERE name = 'rev'").length) {
      this.sql.exec('ALTER TABLE evenings ADD COLUMN rev INTEGER NOT NULL DEFAULT 0'); // la dernière correction
    }
    // Récupérer un historique effacé : publier une fois avec `--var RESTORE_WIPE:<numéro affiché dans les réglages>`.
    if (env.RESTORE_WIPE) ctx.storage.transactionSync(() => this.restoreWipe(Number(env.RESTORE_WIPE)));
    // Recalculer la courbe des deux derniers mois : publier une fois avec `--var RECALC_CURVE:<numéro jamais utilisé>`,
    // ou avec le même numéro en négatif pour remettre l'ancienne.
    if (Number(env.RECALC_CURVE)) ctx.storage.transactionSync(() => this.recalcCurve(Number(env.RECALC_CURVE)));
    // Sans réveil programmé (première fois), rattraper tout de suite les soirs passés.
    ctx.blockConcurrencyWhile(async () => {
      if (await ctx.storage.getAlarm() === null) await ctx.storage.setAlarm(Date.now());
    });
  }

  // Réveil : le curseur à minuit (un soir manqué est rattrapé au réveil suivant) et les notifications à l'heure de chacun.
  async alarm() {
    const evening = lastEvening(Date.now());
    for (const { couple } of this.rows('SELECT couple FROM users GROUP BY couple HAVING COUNT(*) = ?', COUPLE)) {
      try {
        this.ctx.storage.transactionSync(() => this.recordEvenings(couple, evening));
      } catch (e) {
        console.error('soir non enregistré', e); // les autres couples ne doivent pas en pâtir
      }
    }
    this.sql.exec('DELETE FROM wipe_backup WHERE wipe IN (SELECT id FROM wipes WHERE until < ?)', Date.now());
    try {
      await this.notifyAll(Date.now());
    } catch (e) {
      console.error('notifications', e);
    }
    await this.schedule();
  }
  async schedule() {
    const now = Date.now();
    const times = this.rows('SELECT urgent, urgent_at, cursor, cursor_at FROM push')
      .flatMap((p) => [p.urgent && p.urgent_at, p.cursor && p.cursor_at].filter(Boolean));
    const thanks = this.rows('SELECT due FROM thanks_push WHERE sent = 0').map((x) => x.due);
    await this.ctx.storage.setAlarm(Math.min(nextEvening(now), ...thanks, ...[...new Set(times)].map((time) => nextTime(now, time))));
  }
  recordEvenings(couple, evening) {
    const [user] = this.rows('SELECT id, name, couple FROM users WHERE couple = ? ORDER BY id', couple);
    const last = this.rows('SELECT MAX(day) AS day FROM evenings WHERE couple = ?', couple)[0].day;
    if (last >= evening) return;
    for (const { day, points } of missingEvenings(this.stateOf(user), last, evening)) {
      for (const [id, n] of points) this.sql.exec('INSERT OR REPLACE INTO evenings (couple, day, user_id, points) VALUES (?, ?, ?, ?)', couple, day, id, n);
    }
  }

  // Une seule fois par numéro, et seulement pour le couple qui administre cette installation.
  recalcCurve(number) {
    const key = `courbe${number}`;
    if (this.rows('SELECT 1 FROM meta WHERE key = ?', key).length) return;
    this.sql.exec('INSERT INTO meta VALUES (?, ?)', key, Date.now());
    this.sql.exec('CREATE TABLE IF NOT EXISTS evenings_backup (number INTEGER NOT NULL, couple TEXT NOT NULL, day TEXT NOT NULL, user_id TEXT NOT NULL, points REAL NOT NULL)');
    const evening = lastEvening(Date.now());
    for (const { couple } of this.rows('SELECT couple FROM users GROUP BY couple HAVING COUNT(*) = ? AND MAX(admin) = 1', COUPLE)) {
      const saved = number < 0 ? this.rows('SELECT day, user_id, points FROM evenings_backup WHERE number = ? AND couple = ?', -number, couple) : null;
      if (saved && !saved.length) continue;
      const to = saved ? saved.map((x) => x.day).sort().at(-1) : evening;
      const from = addDays(to, -60);
      const [user] = this.rows('SELECT id, name, couple FROM users WHERE couple = ? ORDER BY id', couple);
      const rows = saved ?? missingEvenings(this.stateOf(user), null, evening).flatMap(({ day, points }) => points.map(([id, n]) => ({ day, user_id: id, points: n })));
      const old = this.rows('SELECT day, user_id, points FROM evenings WHERE couple = ? AND day >= ? AND day <= ?', couple, from, to);
      if (!rows.length) continue; // ne jamais vider la courbe
      const rev = this.nextRev();
      if (!saved) for (const x of old) this.sql.exec('INSERT INTO evenings_backup VALUES (?, ?, ?, ?, ?)', number, couple, x.day, x.user_id, x.points);
      this.sql.exec('DELETE FROM evenings WHERE couple = ? AND day >= ? AND day <= ?', couple, from, to);
      for (const x of rows) this.sql.exec('INSERT INTO evenings (couple, day, user_id, points, rev) VALUES (?, ?, ?, ?, ?)', couple, x.day, x.user_id, x.points, rev);
      const known = new Map(old.map((x) => [x.day + x.user_id, x.points]));
      const changed = new Set(rows.filter((x) => known.get(x.day + x.user_id) !== x.points).map((x) => x.day)).size;
      console.log(`courbe : ${new Set(old.map((x) => x.day)).size} jours avant, ${new Set(rows.map((x) => x.day)).size} après, ${changed} changés`); // des nombres, aucun contenu
    }
  }

  // Ce que verrait l'app de `user` : les calculs du serveur sont ainsi les mêmes que les siens.
  stateOf(user) {
    const all = Object.fromEntries(KINDS.map((table) => [table, this.itemsOf(user, table)]));
    return { ...receive(emptyState(), emptyState(), { ...all, cursor: 0, shared: this.sharedView(user, '') }), me: user.id };
  }

  // --- Notifications : un abonnement par téléphone, lié à sa session. Se déconnecter les arrête. ---

  async notifyAll(now) {
    this.sql.exec('DELETE FROM push WHERE token NOT IN (SELECT token FROM sessions WHERE expires > ?)', now);
    const day = parisDay(now);
    // Au plus une heure de retard : au-delà, mieux vaut se taire jusqu'au lendemain.
    const due = (on, time, sent) => on && sent !== day && now >= parisAt(day, time) && now - parisAt(day, time) < 3600000;
    const work = [];
    for (const p of this.rows('SELECT push.*, users.id, users.name, users.couple FROM push JOIN sessions USING (token) JOIN users ON users.id = user_id')) {
      const urgent = due(p.urgent, p.urgent_at, p.urgent_sent), cursor = due(p.cursor, p.cursor_at, p.cursor_sent);
      if (!urgent && !cursor) continue;
      const state = this.stateOf(p);
      const messages = urgent ? urgentMessages(visibleTodos(state)) : [];
      const people = cursor ? shares(state, p.name, addDays(day, -6), day) : [];
      if (people.length === COUPLE) messages.push(cursorMessage(people));
      // Noté avant l'envoi : plutôt une notification perdue qu'une reçue deux fois.
      if (urgent) this.sql.exec('UPDATE push SET urgent_sent = ? WHERE endpoint = ?', day, p.endpoint);
      if (cursor) this.sql.exec('UPDATE push SET cursor_sent = ? WHERE endpoint = ?', day, p.endpoint);
      work.push(...messages.map((m) => this.notify(p, m)));
    }
    work.push(...this.thanksDue(now));
    await Promise.all(work);
  }

  // Un mot tout neuf prévient l'autre une seule fois ; repris à temps, il ne prévient pas.
  planThanks(t, user, couple) {
    if (t.deleted) return void this.sql.exec('DELETE FROM thanks_push WHERE id = ? AND sent = 0', t.id);
    const now = Date.now();
    if (t.to === user.id || !couple.has(t.to) || t.day < addDays(parisDay(now), -1)) return; // saisi il y a longtemps, hors ligne
    this.sql.exec('INSERT OR IGNORE INTO thanks_push VALUES (?, ?, 0)', t.id, afterNight(now + UNDO));
  }
  // Même file d'attente : la demande de points, puis la réponse (« ! » à la fin de l'identifiant).
  planBonus(t, answered) {
    if (t.deleted) return void this.sql.exec('DELETE FROM thanks_push WHERE id = ? AND sent = 0', t.id);
    const now = Date.now();
    if (answered || t.day >= addDays(parisDay(now), -2)) {
      this.sql.exec('INSERT OR IGNORE INTO thanks_push VALUES (?, ?, 0)', answered ? `${t.id}!` : t.id, afterNight(now + (answered ? 0 : UNDO)));
    }
  }
  bonusDue(id) {
    const answer = id.endsWith('!');
    const [row] = this.rows('SELECT bonuses.data, users.id, users.name, users.couple FROM bonuses JOIN users ON users.id = user_id WHERE bonuses.id = ? AND visible = 1', answer ? id.slice(0, -1) : id);
    const x = row && JSON.parse(row.data);
    if (!x || (x.step === 'sent') === answer) return [];
    const [habit] = this.rows('SELECT data FROM habits WHERE id = ? AND visible = 1 AND user_id IN (SELECT id FROM users WHERE couple = ?)', x.habitId, row.couple);
    const [other] = this.members(row);
    if (!habit || !other) return [];
    const message = bonusMessage(x, answer ? other.name : row.name, JSON.parse(habit.data));
    return this.rows('SELECT push.* FROM push JOIN sessions USING (token) WHERE push.thanks = 1 AND user_id = ?', answer ? row.id : other.id).map((p) => this.notify(p, message));
  }
  // L'accord ne peut venir que de l'autre, une seule fois ; une demande qui a sa réponse ne change plus.
  bonusRules(old, t, mine) {
    if (!old) return { ...t, step: 'sent' };
    const open = old.step === 'sent' && !old.deleted;
    const kept = { ...old, updatedAt: t.updatedAt + 1 };
    if (mine) return open || old.deleted ? { ...t, step: 'sent' } : kept;
    return open && t.step !== 'sent' && t.updatedAt <= old.at + ASK_MS ? { ...old, step: t.step, updatedAt: t.updatedAt } : kept;
  }
  // Avance le réveil si besoin, sans jamais repousser celui qui est prévu.
  async wakeForThanks() {
    const { due } = this.rows('SELECT MIN(due) AS due FROM thanks_push WHERE sent = 0')[0];
    if (due === null) return;
    const planned = await this.ctx.storage.getAlarm();
    if (planned === null || due < planned) await this.ctx.storage.setAlarm(due);
  }
  thanksDue(now) {
    const work = [];
    for (const { id } of this.rows('SELECT id FROM thanks_push WHERE sent = 0 AND due <= ?', now)) {
      this.sql.exec('UPDATE thanks_push SET sent = 1 WHERE id = ?', id);
      if (id.startsWith('plus-')) { work.push(...this.bonusDue(id)); continue; }
      const [row] = this.rows('SELECT thanks.data, users.id, users.name, users.couple FROM thanks JOIN users ON users.id = user_id WHERE thanks.id = ? AND visible = 1', id);
      const x = row && JSON.parse(row.data);
      if (!x?.text || x.seen) continue;
      const message = wordMessage(x, row.name);
      work.push(...this.rows('SELECT push.* FROM push JOIN sessions USING (token) JOIN users ON users.id = user_id WHERE push.thanks = 1 AND users.id = ? AND users.couple = ?', x.to, row.couple)
        .map((p) => this.notify(p, message)));
    }
    this.sql.exec('DELETE FROM thanks_push WHERE sent = 1 AND due < ?', now - 7 * DAY);
    return work;
  }
  async notify(subscription, message) {
    try {
      const status = await send(subscription, message, await this.serverKey());
      if (status === 404 || status === 410) this.sql.exec('DELETE FROM push WHERE endpoint = ?', subscription.endpoint);
      if (status >= 400) console.error('notification refusée', status);
      return status < 300;
    } catch (e) {
      console.error('notification non envoyée', e);
      return false;
    }
  }
  notifyUser(id, message) {
    return Promise.all(this.rows('SELECT push.* FROM push JOIN sessions USING (token) WHERE user_id = ? AND expires > ?', id, Date.now()).map((p) => this.notify(p, message)));
  }
  serverKey(origin) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const [row] = this.rows("SELECT value FROM meta WHERE key = 'push'");
      if (row) return JSON.parse(row.value);
      const key = { ...await newServerKey(), contact: origin };
      this.sql.exec("INSERT INTO meta VALUES ('push', ?)", JSON.stringify(key));
      return key;
    });
  }

  // Lire (sans `settings`), enregistrer ou essayer les réglages de ce téléphone.
  async push(user, token, { endpoint, p256dh, auth, settings, test }, origin) {
    const key = await this.serverKey(origin);
    const mine = () => this.rows('SELECT * FROM push WHERE endpoint = ? AND token = ?', String(endpoint ?? ''), token)[0];
    if (settings) {
      const { urgent, urgentAt, cursor, cursorAt, thanks = true } = settings;
      if (!goodEndpoint(String(endpoint ?? ''), this.env.PUSH_TEST) || !/^[\w-]{87}$/.test(p256dh) || !/^[\w-]{22}$/.test(auth)
        || ![urgentAt, cursorAt].every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return json({ error: 'bad_push' }, 400);
      const now = Date.now(), day = parisDay(now), old = mine();
      // Une heure déjà passée aujourd'hui commence demain ; une heure inchangée garde ce qui a été envoyé.
      const sent = (time, before, was) => (before === time ? was : now >= parisAt(day, time) ? day : '');
      this.sql.exec('INSERT OR REPLACE INTO push VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', endpoint, token, p256dh, auth,
        urgent ? 1 : 0, urgentAt, sent(urgentAt, old?.urgent_at, old?.urgent_sent), cursor ? 1 : 0, cursorAt, sent(cursorAt, old?.cursor_at, old?.cursor_sent), thanks ? 1 : 0);
      await this.schedule();
    }
    const p = mine();
    if (test) {
      if (this.blocked(`push:${user.id}`, 10)) return json({ error: 'rate_limit' }, 429);
      this.failed(`push:${user.id}`);
      if (!p || !await this.notify(p, { title: '50-50 Family', body: 'Les notifications fonctionnent 🎉', tag: 'essai' })) return json({ error: 'push_failed' }, 502);
    }
    return json({ key: key.publicKey, settings: p ? { urgent: !!p.urgent, urgentAt: p.urgent_at, cursor: !!p.cursor, cursorAt: p.cursor_at, thanks: !!p.thanks } : null });
  }

  // Avant les couples, une installation = un foyer. Les comptes existants restent reliés entre eux
  // et peuvent inviter d'autres couples. `login` contient l'e-mail, ou le prénom d'un ancien compte.
  migrate() {
    if (this.rows("SELECT 1 FROM pragma_table_info('users') WHERE name = 'couple'").length) return;
    this.sql.exec(`
      ALTER TABLE users ADD COLUMN couple TEXT;
      ALTER TABLE users ADD COLUMN recovery TEXT;
      ALTER TABLE users ADD COLUMN admin INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE invites ADD COLUMN couple TEXT;
      CREATE INDEX users_couple ON users (couple);
    `);
    const couple = crypto.randomUUID();
    this.sql.exec('UPDATE users SET couple = ?, admin = 1', couple);
    this.sql.exec('UPDATE invites SET couple = ?', couple);
    if (this.isFull(couple)) this.sql.exec('DELETE FROM invites');
    // Compteur à part : supprimer un compte ne doit jamais faire reculer les révisions.
    const rev = Math.max(...KINDS.map((table) => this.rows(`SELECT COALESCE(MAX(rev), 0) AS rev FROM ${table}`)[0].rev));
    this.sql.exec("INSERT INTO meta VALUES ('rev', ?)", rev);
  }

  rows(query, ...args) {
    return this.sql.exec(query, ...args).toArray();
  }

  async fetch(request) {
    const text = await request.text();
    if (text.length > MAX_BODY) return json({ error: 'too_large' }, 413);
    let body;
    try { body = JSON.parse(text || '{}'); } catch { return json({ error: 'json' }, 400); }
    if (!body || typeof body !== 'object') return json({ error: 'json' }, 400);

    const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
    const token = /(?:^|;\s*)session=([\w-]+)/.exec(request.headers.get('Cookie') ?? '')?.[1];
    const route = new URL(request.url).pathname.slice('/api/'.length);

    if (route === 'signup') return this.signup(body, ip);
    if (route === 'login') return this.login(body, ip);
    if (route === 'recover') return this.recover(body, ip);

    const tokenHash = token && await sha256(token);
    const [user] = tokenHash ? this.rows(
      'SELECT users.id, users.name, users.login, users.couple, users.admin FROM sessions JOIN users ON users.id = user_id WHERE token = ? AND expires > ?', tokenHash, Date.now()) : [];
    if (!user) return json({ error: 'signed_out' }, 401);

    if (route === 'logout') {
      this.sql.exec('DELETE FROM sessions WHERE token = ?', tokenHash);
      return json({ ok: true }, 200, cookie('', 0));
    }
    if (route === 'invite') return this.invite(user, body);
    if (route === 'join') return this.join(user, body, ip);
    if (route === 'unlink') return this.unlink(user);
    if (route === 'email') return this.addEmail(user, body);
    if (['password', 'recovery', 'delete'].includes(route)) {
      const [row] = this.rows('SELECT * FROM users WHERE id = ?', user.id);
      const refused = await this.verify(row, body.password, [`ip:${ip}`, `login:${user.login}`]);
      if (refused) return refused;
      if (route === 'password') return this.changePassword(user, body.next, tokenHash);
      if (route === 'recovery') return json({ recovery: await this.newRecovery(user.id) });
      return this.deleteAccount(user);
    }
    if (route === 'wipe') return this.wipe(user, body);
    if (route === 'push') return this.push(user, tokenHash, body, new URL(request.url).origin);
    if (route === 'sync') {
      const reply = this.sync(user, body);
      if ([body.thanks, body.bonuses].some((x) => x && Object.keys(x).length)) await this.wakeForThanks();
      return reply;
    }
    return json({ error: 'not_found' }, 404);
  }

  // --- Comptes ---

  // Au plus `max` échecs par quart d'heure pour cette clé.
  blocked(key, max) {
    this.sql.exec('DELETE FROM attempts WHERE reset < ?', Date.now());
    return (this.rows('SELECT count FROM attempts WHERE key = ?', key)[0]?.count ?? 0) >= max;
  }
  failed(...keys) {
    for (const key of keys) {
      this.sql.exec('INSERT INTO attempts VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET count = count + 1', key, Date.now() + 15 * 60000);
    }
  }

  async signup({ name, email, password, code }, ip) {
    name = String(name ?? '').trim().replace(/\s+/g, ' ');
    const login = loginOf(email);
    if (!name || name.length > 40) return json({ error: 'bad_name' }, 400);
    if (!isEmail(login)) return json({ error: 'bad_email' }, 400);
    if (!goodPassword(password)) return json({ error: 'weak_password' }, 400);
    if (this.blocked(`ip:${ip}`, 20)) return json({ error: 'rate_limit' }, 429);
    // Le tout premier compte est libre ; les suivants demandent une invitation.
    const check = () => {
      const first = !this.rows('SELECT 1 FROM users LIMIT 1').length;
      const invite = first ? null : this.findInvite(code);
      if (!first && !invite) return { refusal: ['bad_invite', 403] };
      if (this.rows('SELECT 1 FROM users WHERE login = ?', login).length) return { refusal: ['email_taken', 409] };
      return { first, invite };
    };
    const salt = random(16);
    let { refusal } = check();
    const hash = refusal ? null : await derive(password, salt);
    const now = refusal ? {} : check(); // revérifié : une autre inscription a pu passer pendant le calcul
    refusal ??= now.refusal;
    if (refusal) {
      this.failed(`ip:${ip}`);
      return json({ error: refusal[0] }, refusal[1]);
    }
    const id = crypto.randomUUID();
    const couple = now.invite?.couple ?? crypto.randomUUID();
    this.sql.exec('INSERT INTO users (id, name, login, salt, hash, couple, admin) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, name, login, salt, hash, couple, now.first ? 1 : 0);
    if (now.invite) this.useInvite(now.invite, couple);
    return this.openSession({ id, name }, { recovery: await this.newRecovery(id) });
  }

  // Renvoie un refus, ou null si le mot de passe est bon.
  async verify(user, password, keys) {
    if (this.blocked(keys[0], 20) || this.blocked(keys[1], 50)) return json({ error: 'rate_limit' }, 429);
    this.failed(...keys); // compté d'avance : des essais simultanés ne contournent pas la limite
    const hash = await derive(String(password ?? '').slice(0, 200), user?.salt ?? 'x');
    if (!user || !equal(hash, user.hash)) return json({ error: 'invalid_credentials' }, 403);
    this.sql.exec('DELETE FROM attempts WHERE key IN (?, ?)', ...keys);
    return null;
  }

  async login({ email, name, password }, ip) {
    const login = loginOf(email ?? name).slice(0, 200); // `name` : app pas encore à jour
    const [user] = this.rows('SELECT * FROM users WHERE login = ?', login);
    return await this.verify(user, password, [`ip:${ip}`, `login:${login}`]) ?? this.openSession(user);
  }

  // Mot de passe oublié : le code de secours en fixe un nouveau et ferme toutes les sessions.
  async recover({ email, code, password }, ip) {
    const login = loginOf(email).slice(0, 200);
    if (!goodPassword(password)) return json({ error: 'weak_password' }, 400);
    const keys = [`ip:${ip}`, `login:${login}`];
    if (this.blocked(keys[0], 20) || this.blocked(keys[1], 50)) return json({ error: 'rate_limit' }, 429);
    this.failed(...keys);
    const salt = random(16);
    const [given, hash] = await Promise.all([sha256(codeOf(code)), derive(password, salt)]);
    const [user] = this.rows('SELECT id, name FROM users WHERE login = ? AND recovery = ?', login, given);
    if (!user) return json({ error: 'bad_recovery' }, 403);
    this.sql.exec('UPDATE users SET salt = ?, hash = ?, recovery = NULL WHERE id = ?', salt, hash, user.id);
    this.sql.exec('DELETE FROM sessions WHERE user_id = ?', user.id);
    this.sql.exec('DELETE FROM attempts WHERE key IN (?, ?)', ...keys);
    return this.openSession(user, { recovery: await this.newRecovery(user.id) });
  }

  // Seule l'empreinte est gardée : le code n'est montré qu'une fois.
  async newRecovery(id) {
    const code = randomCode(12);
    const hash = await sha256(code);
    this.sql.exec('UPDATE users SET recovery = ? WHERE id = ?', hash, id);
    return code.replace(/(.{4})(?=.)/g, '$1-');
  }

  async changePassword(user, next, tokenHash) {
    if (!goodPassword(next)) return json({ error: 'weak_password' }, 400);
    const salt = random(16);
    const hash = await derive(next, salt);
    this.sql.exec('UPDATE users SET salt = ?, hash = ? WHERE id = ?', salt, hash, user.id);
    this.sql.exec('DELETE FROM sessions WHERE user_id = ? AND token <> ?', user.id, tokenHash);
    return json({ ok: true });
  }

  // Ancien compte, connecté avec un prénom : l'e-mail le remplace, une seule fois.
  async addEmail(user, { email }) {
    const login = loginOf(email);
    if (user.login.includes('@')) return json({ error: 'has_email' }, 409);
    if (!isEmail(login)) return json({ error: 'bad_email' }, 400);
    if (this.rows('SELECT 1 FROM users WHERE login = ?', login).length) return json({ error: 'email_taken' }, 409);
    this.sql.exec('UPDATE users SET login = ? WHERE id = ?', login, user.id);
    return json({ email: login, recovery: await this.newRecovery(user.id) });
  }

  deleteAccount(user) {
    this.ctx.storage.transactionSync(() => {
      for (const table of KINDS) this.sql.exec(`DELETE FROM ${table} WHERE user_id = ?`, user.id);
      this.sql.exec('DELETE FROM sessions WHERE user_id = ?', user.id);
      this.sql.exec('DELETE FROM users WHERE id = ?', user.id);
      this.sql.exec('DELETE FROM invites WHERE couple = ?', user.couple);
      this.sql.exec('DELETE FROM evenings WHERE couple = ?', user.couple);
      this.sql.exec('DELETE FROM wipe_asks WHERE couple = ?', user.couple);
      this.sql.exec('DELETE FROM wipe_backup WHERE user_id = ?', user.id);
      // Le droit d'inviter d'autres couples ne doit pas disparaître avec son dernier titulaire.
      if (user.admin && !this.rows('SELECT 1 FROM users WHERE admin = 1').length) {
        this.sql.exec('UPDATE users SET admin = 1 WHERE couple = ?', user.couple);
      }
    });
    return json({ ok: true }, 200, cookie('', 0));
  }

  async openSession({ id, name }, extra) {
    const token = random(32);
    const hash = await sha256(token);
    this.sql.exec('DELETE FROM sessions WHERE expires < ?', Date.now());
    this.sql.exec('INSERT INTO sessions VALUES (?, ?, ?)', hash, id, Date.now() + SESSION_DAYS * DAY);
    return json({ userId: id, name, ...extra }, 200, cookie(token, SESSION_DAYS * DAY / 1000));
  }

  // --- Couples ---

  isFull(couple) {
    return this.rows('SELECT COUNT(*) AS n FROM users WHERE couple = ?', couple)[0].n >= COUPLE;
  }

  // `couple` vide : l'invitation crée un nouveau couple.
  invite(user, { newCouple }) {
    if (newCouple ? !user.admin : this.isFull(user.couple)) return json({ error: newCouple ? 'forbidden' : 'couple_full' }, 403);
    const code = randomCode(10);
    this.sql.exec('DELETE FROM invites WHERE expires < ?', Date.now());
    this.sql.exec('INSERT INTO invites (code, expires, couple) VALUES (?, ?, ?)', code, Date.now() + 7 * DAY, newCouple ? null : user.couple);
    return json({ code });
  }

  findInvite(code) {
    const [invite] = this.rows('SELECT code, couple FROM invites WHERE code = ? AND expires > ?', codeOf(code), Date.now());
    return invite && !(invite.couple && this.isFull(invite.couple)) ? invite : null;
  }
  useInvite(invite, couple) {
    this.sql.exec('DELETE FROM invites WHERE code = ?', invite.code);
    if (this.isFull(couple)) this.sql.exec('DELETE FROM invites WHERE couple = ?', couple);
  }

  // Relie deux comptes existants.
  join(user, { code }, ip) {
    if (this.blocked(`ip:${ip}`, 20)) return json({ error: 'rate_limit' }, 429);
    if (this.isFull(user.couple)) return json({ error: 'couple_full' }, 403);
    const invite = this.findInvite(code);
    if (!invite?.couple || invite.couple === user.couple) {
      this.failed(`ip:${ip}`);
      return json({ error: 'bad_partner_code' }, 403);
    }
    this.sql.exec('DELETE FROM invites WHERE couple = ?', user.couple);
    this.sql.exec('UPDATE users SET couple = ? WHERE id = ?', invite.couple, user.id);
    this.useInvite(invite, invite.couple);
    return json({ ok: true });
  }

  // Chacun garde ce qu'il a créé et ne voit plus rien de l'autre. La courbe commune disparaît.
  unlink(user) {
    this.sql.exec('DELETE FROM evenings WHERE couple = ?', user.couple);
    this.sql.exec('DELETE FROM wipe_asks WHERE couple = ?', user.couple);
    this.sql.exec('UPDATE users SET couple = ? WHERE id = ?', crypto.randomUUID(), user.id);
    return json({ ok: true });
  }

  // --- Remise à zéro de l'historique : l'un demande, l'autre accepte ou refuse ---

  async wipe(user, { action, id }) {
    const now = Date.now();
    const [other] = this.members(user);
    if (!other) return json({ error: 'wipe_gone' }, 409);
    const ask = this.wipeAsk(user.couple);
    if (action === 'ask') {
      if (ask && ask.userId !== user.id && !ask.refused) return json({ error: 'wipe_pending' }, 409);
      if (this.blocked(`wipe:${user.id}`, 5)) return json({ error: 'rate_limit' }, 429);
      this.failed(`wipe:${user.id}`);
      this.sql.exec('INSERT OR REPLACE INTO wipe_asks VALUES (?, ?, ?, ?, 0)', user.couple, crypto.randomUUID(), user.id, now + ASK_DAYS * DAY);
    } else if (action === 'cancel') { // ou : j'ai vu le refus
      this.sql.exec('DELETE FROM wipe_asks WHERE couple = ? AND user_id = ?', user.couple, user.id);
      return json({ ok: true });
    } else {
      // Exactement la demande affichée, et jamais la sienne.
      if (!['accept', 'refuse'].includes(action) || !ask || ask.id !== id || ask.userId === user.id || ask.refused) return json({ error: 'wipe_gone' }, 409);
      if (action === 'refuse') this.sql.exec('UPDATE wipe_asks SET refused = 1 WHERE couple = ?', user.couple);
      else this.ctx.storage.transactionSync(() => this.eraseHistory(user.couple, now));
    }
    this.ctx.waitUntil(this.notifyUser(other.id, wipeMessages[action](user.name)));
    return json({ ok: true });
  }
  wipeAsk(couple) {
    const [ask] = this.rows('SELECT id, user_id AS userId, until, refused FROM wipe_asks WHERE couple = ? AND until > ?', couple, Date.now());
    return ask ?? null;
  }
  lastWipe(couple) {
    return this.rows('SELECT id, at, until FROM wipes WHERE couple = ? ORDER BY id DESC LIMIT 1', couple)[0] ?? null;
  }
  habitsOf(couple) {
    return new Map(this.rows('SELECT id, user_id, data FROM habits WHERE user_id IN (SELECT id FROM users WHERE couple = ?)', couple)
      .map((r) => { const data = JSON.parse(r.data); return [r.id, { userId: r.user_id, shared: data.shared, data }]; }));
  }
  nextRev() {
    this.sql.exec("UPDATE meta SET value = value + 1 WHERE key = 'rev'");
    return this.rows("SELECT value FROM meta WHERE key = 'rev'")[0].value;
  }
  eraseHistory(couple, now) {
    const rev = this.nextRev();
    this.sql.exec('INSERT INTO wipes (couple, at, until) VALUES (?, ?, ?)', couple, now, now + BACKUP_DAYS * DAY);
    const { id } = this.lastWipe(couple);
    const keep = (userId, table, data) => this.sql.exec('INSERT INTO wipe_backup VALUES (?, ?, ?, ?)', id, userId, table, JSON.stringify(data));
    const habits = this.habitsOf(couple);
    for (const table of ['entries', 'meals', 'challenges', 'skips', 'thanks', 'bonuses']) {
      for (const row of this.rows(`SELECT user_id, updated, data FROM ${table} WHERE user_id IN (SELECT id FROM users WHERE couple = ?)`, couple)) {
        const item = JSON.parse(row.data);
        if (item.deleted || !inHistory(table, item, row.user_id, habits, parisClock(now))) continue;
        keep(row.user_id, table, item);
        this.store(table, row.user_id, rev, erased(table, item, Math.max(now, row.updated + 1)));
        if (table === 'thanks' || table === 'bonuses') this.sql.exec('DELETE FROM thanks_push WHERE id = ? AND sent = 0', item.id);
      }
    }
    for (const e of this.rows('SELECT day, user_id, points FROM evenings WHERE couple = ?', couple)) keep(e.user_id, 'evenings', e);
    this.sql.exec('DELETE FROM evenings WHERE couple = ?', couple);
    // Les habitudes communes repartent d'aujourd'hui : sinon, tous les jours passés paraîtraient manqués.
    for (const { userId, shared, data } of habits.values()) {
      if (!shared || data.deleted) continue;
      keep(userId, 'habits', data);
      this.store('habits', userId, rev, { ...data, createdDay: parisDay(now), at: now, updatedAt: Math.max(now, data.updatedAt + 1) });
    }
    this.sql.exec('DELETE FROM wipe_asks WHERE couple = ?', couple);
  }
  restoreWipe(id) {
    const [wipe] = this.rows('SELECT couple FROM wipes WHERE id = ?', id);
    const saved = this.rows('SELECT user_id, tbl, data FROM wipe_backup WHERE wipe = ?', id);
    if (!wipe || !saved.length) return;
    const rev = this.nextRev(), now = Date.now();
    for (const { user_id: userId, tbl, data } of saved) {
      const item = JSON.parse(data);
      if (tbl === 'evenings') {
        this.sql.exec('INSERT OR REPLACE INTO evenings (couple, day, user_id, points) VALUES (?, ?, ?, ?)', wipe.couple, item.day, userId, item.points);
        continue;
      }
      const [row] = this.rows(`SELECT updated, data FROM ${tbl} WHERE id = ?`, item.id);
      const current = row && JSON.parse(row.data);
      const updatedAt = Math.max(now, (row?.updated ?? 0) + 1);
      if (tbl === 'habits') {
        if (current && !current.deleted) this.store(tbl, userId, rev, { ...current, createdDay: item.createdDay, at: item.at, updatedAt });
      } else if (!current || current.deleted) this.store(tbl, userId, rev, { ...item, updatedAt });
    }
    this.sql.exec('DELETE FROM wipe_backup WHERE wipe = ?', id);
    this.sql.exec('DELETE FROM wipes WHERE id = ?', id);
  }

  // --- Données ---

  store(table, userId, rev, t) {
    const row = [t.id, userId, rev, t.updatedAt];
    const values = table === 'habits' ? [t.shared && !t.archived && !t.deleted ? 1 : 0]
      : table === 'entries' ? [t.habitId, t.day, t.value, t.deleted ? 1 : 0]
        : [t.shared && !t.deleted ? 1 : 0, t.at ?? (t.day ? Date.parse(t.day) : 0)];
    row.push(...values, JSON.stringify(t));
    this.sql.exec(`INSERT OR REPLACE INTO ${table} VALUES (${row.map(() => '?').join(', ')})`, ...row);
  }

  // Reçoit les éléments modifiés, renvoie ceux qui ont changé ailleurs depuis `cursor`.
  sync(user, body) {
    const incoming = normalize(body);
    const cursor = Number(body.cursor) || 0;
    return this.ctx.storage.transactionSync(() => {
      const last = this.rows("SELECT value FROM meta WHERE key = 'rev'")[0].value;
      const writes = KINDS.some((table) => Object.keys(incoming[table]).length);
      const rev = writes ? last + 1 : last;
      if (writes) this.sql.exec("UPDATE meta SET value = ? WHERE key = 'rev'", rev);
      const couple = new Set(this.rows('SELECT id FROM users WHERE couple = ?', user.couple).map((r) => r.id));
      const rejected = [];
      const mayWrite = (table, item) => {
        const [old] = this.rows(`SELECT user_id, updated FROM ${table} WHERE id = ?`, item.id);
        if (old && old.user_id !== user.id) { rejected.push(item.id); return false; }
        return !old || item.updatedAt > old.updated;
      };
      for (const h of Object.values(incoming.habits)) {
        if (!mayWrite('habits', h)) continue;
        this.store('habits', user.id, rev, h);
      }
      const corrected = this.correctedDays(user.couple, incoming);
      const before = corrected.length && this.stateOf(user);
      // Saisi avant une remise à zéro, mais arrivé après (téléphone hors ligne) : effacé aussi.
      const wipe = this.lastWipe(user.couple);
      const late = wipe && KINDS.some((table) => Object.values(incoming[table]).some((x) => x.updatedAt <= wipe.at)) && this.habitsOf(user.couple);
      const current = (table, item) => (late && item.updatedAt <= wipe.at && !item.deleted && inHistory(table, item, user.id, late, parisClock(wipe.at))
        ? erased(table, item, wipe.at + 1) : item);
      for (const e of Object.values(incoming.entries)) {
        if (!mayWrite('entries', e)) continue;
        this.store('entries', user.id, rev, current('entries', e));
      }
      for (const a of Object.values(incoming.anecdotes)) {
        if (!mayWrite('anecdotes', a)) continue;
        this.sql.exec('INSERT OR REPLACE INTO anecdotes VALUES (?, ?, ?, ?, ?, ?, ?)',
          a.id, user.id, rev, a.updatedAt, a.shared && !a.deleted ? 1 : 0, a.at, JSON.stringify(a));
      }
      for (const x of Object.values(incoming.reactions)) {
        if (!mayWrite('reactions', x)) continue;
        this.sql.exec('INSERT OR REPLACE INTO reactions VALUES (?, ?, ?, ?, ?, ?, ?)',
          x.id, user.id, rev, x.updatedAt, x.anecdoteId, x.vote && !x.deleted ? 1 : 0, JSON.stringify(x));
      }
      // Éléments communs : l'autre peut les modifier tant qu'ils sont partagés, sans en devenir propriétaire.
      for (const table of COMMON) {
        for (const { ownerId, ...sent } of Object.values(incoming[table])) {
          let t = current(table, sent);
          let author = user.id;
          const [old] = this.rows(`SELECT user_id, updated, data FROM ${table} WHERE id = ?`, t.id);
          if (ownerId ? !old : old && old.user_id !== user.id) { if (old) rejected.push(t.id); continue; }
          if (old && old.user_id !== user.id) {
            if (!couple.has(old.user_id)) continue; // autre couple, ou comptes déliés
            if (!JSON.parse(old.data).shared) continue;
            author = old.user_id;
            t.shared = true;
          }
          if (old && sent.updatedAt <= old.updated) continue;
          if (table === 'bonuses') {
            const before = old && JSON.parse(old.data);
            t = this.bonusRules(before, t, author === user.id);
            const answered = author !== user.id && t.step !== before.step;
            if (answered || author === user.id) this.planBonus(t, answered);
          }
          this.store(table, author, rev, t);
          if (table === 'thanks' && author === user.id) this.planThanks(t, user, couple);
        }
      }
      if (before) {
        const saved = this.rows('SELECT day, user_id, points FROM evenings WHERE couple = ? AND day >= ?', user.couple, corrected[0]);
        for (const x of correctEvenings(before, this.stateOf(user), corrected, saved)) {
          this.sql.exec('UPDATE evenings SET points = ?, rev = ? WHERE couple = ? AND day = ? AND user_id = ?', x.points, rev, user.couple, x.day, x.user_id);
        }
      }
      const stamp = this.sharedStamp(user);
      return json({
        cursor: rev, rejected, account: { email: user.login.includes('@') ? user.login : null, admin: !!user.admin }, ...Object.fromEntries(KINDS.map((table) => [table, this.itemsOf(user, table, cursor)])),
        shared: body.stamp === stamp ? null : this.sharedView(user, stamp),
      });
    });
  }

  // Les jours déjà enregistrés sur la courbe que cet envoi change, du plus ancien au plus récent.
  correctedDays(couple, incoming) {
    const { day: last } = this.rows('SELECT MAX(day) AS day FROM evenings WHERE couple = ?', couple)[0];
    if (!last) return [];
    const days = new Set();
    for (const table of ['entries', 'meals', 'bonuses', 'challenges']) {
      for (const item of Object.values(incoming[table])) {
        const [old] = this.rows(`SELECT data FROM ${table} WHERE id = ?`, item.id);
        for (const x of [item, old && JSON.parse(old.data)]) {
          const day = x && (table === 'challenges' ? x.ratedDay : x.day);
          if (day && day <= last) days.add(day);
        }
      }
    }
    return [...days].sort();
  }

  // Ce que `user` a créé et qui a changé depuis `cursor`.
  itemsOf(user, table, cursor = 0) {
    return Object.fromEntries(this.rows(`SELECT id, data FROM ${table} WHERE user_id = ? AND rev > ?`, user.id, cursor).map((r) => [r.id, JSON.parse(r.data)]));
  }

  // Change dès que ce que voit `user` de l'autre a pu changer.
  sharedStamp(user) {
    const members = this.members(user).map((m) => m.id);
    const max = (table, ids) => Math.max(0, ...ids.map((id) => this.rows(`SELECT MAX(rev) AS rev FROM ${table} WHERE user_id = ?`, id)[0].rev ?? 0));
    const all = [user.id, ...members];
    return [members.join(), max('habits', all), max('entries', members), max('anecdotes', all), ...COMMON.map((table) => max(table, all)), max('reactions', members),
      Object.values(this.rows('SELECT MAX(day) AS day, MAX(rev) AS rev FROM evenings WHERE couple = ?', user.couple)[0]).join('-'),
      Object.values(this.wipeAsk(user.couple) ?? {}).join(), this.lastWipe(user.couple)?.id ?? ''].join('.');
  }
  members(user) {
    return this.rows('SELECT id, name FROM users WHERE couple = ? AND id <> ? ORDER BY name', user.couple, user.id);
  }

  // Seule porte vers les données de l'autre : les habitudes partagées, en totaux par jour,
  // les anecdotes partagées, les éléments communs, et les votes sur ce que `user` a le droit de lire.
  sharedView(user, stamp) {
    const theirs = '(SELECT id FROM users WHERE couple = ? AND id <> ?)';
    const them = [user.couple, user.id];
    const habits = this.rows(`SELECT user_id, data FROM habits WHERE visible = 1 AND user_id IN ${theirs}`, ...them)
      .map((r) => ({ ...JSON.parse(r.data), ownerId: r.user_id }));
    const totals = this.rows(`SELECT e.habit_id AS habitId, e.user_id AS userId, e.day, ROUND(SUM(e.value), 2) AS total
      FROM entries e JOIN habits h ON h.id = e.habit_id
      WHERE h.visible = 1 AND e.deleted = 0 AND e.user_id IN ${theirs} AND (h.user_id = ? OR h.user_id IN ${theirs}) AND e.day >= ?
      GROUP BY e.habit_id, e.user_id, e.day`, ...them, user.id, ...them, new Date(Date.now() - 400 * DAY).toISOString().slice(0, 10));
    const latest = (table) => this.rows(`SELECT user_id, data FROM ${table} WHERE visible = 1 AND user_id IN ${theirs} ORDER BY at DESC LIMIT 500`, ...them)
      .map((r) => ({ ...JSON.parse(r.data), ownerId: r.user_id }));
    const votes = this.rows(`SELECT DISTINCT r.anecdote_id AS anecdoteId, r.user_id AS userId
      FROM reactions r JOIN anecdotes a ON a.id = r.anecdote_id
      WHERE r.vote = 1 AND r.user_id IN ${theirs} AND (a.user_id = ? OR (a.visible = 1 AND a.user_id IN ${theirs}))`, ...them, user.id, ...them);
    const evenings = this.rows('SELECT day, user_id AS userId, points FROM evenings WHERE couple = ? AND day >= ? ORDER BY day',
      user.couple, addDays(lastEvening(Date.now()), -400)); // la courbe en montre 60, les records remontent plus loin
    return { stamp, ask: this.wipeAsk(user.couple), wipe: this.lastWipe(user.couple), members: this.members(user), evenings, habits, totals, anecdotes: latest('anecdotes'), votes, ...Object.fromEntries(COMMON.map((table) => [table, latest(table)])) };
  }
}

// Une date dont l'heure locale est celle de Paris, où que soit le serveur.
const parisClock = (now) => new Date(new Date(now).toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).replace(' ', 'T'));
const loginOf = (text) => String(text ?? '').trim().replace(/\s+/g, ' ').normalize('NFKC').toLowerCase();
const isEmail = (login) => login.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login);
const goodPassword = (p) => typeof p === 'string' && p.length >= 10 && p.length <= 200;
const codeOf = (text) => String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const randomCode = (length) => {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans I, O, 0, 1 ; 32 caractères
  return [...crypto.getRandomValues(new Uint8Array(length))].map((b) => letters[b % 32]).join('');
};

function json(data, status = 200, setCookie) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...(setCookie && { 'Set-Cookie': setCookie }) } });
}
const cookie = (value, maxAge) => `session=${value}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const random = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const bytes = (s) => new TextEncoder().encode(s);
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', bytes(s)));
async function derive(password, salt) {
  const key = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits']);
  // 100 000 est le maximum accepté par Cloudflare Workers.
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(salt), iterations: 100000 }, key, 256));
}
const equal = (a, b) => crypto.subtle.timingSafeEqual(bytes(a), bytes(b));
