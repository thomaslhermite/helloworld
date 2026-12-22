// Serveur : sert l'app (dossier docs/) et garde les données dans une base SQLite
// (Durable Object). Une installation = un foyer : ses membres voient les habitudes partagées.
import { DurableObject } from 'cloudflare:workers';
import { KINDS, normalize } from '../docs/core.js';

const DAY = 86400000;
const SESSION_DAYS = 365;
const MAX_BODY = 2_000_000;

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
      CREATE INDEX IF NOT EXISTS todos_rev ON todos (user_id, rev);
      CREATE INDEX IF NOT EXISTS anecdotes_rev ON anecdotes (user_id, rev);
      CREATE INDEX IF NOT EXISTS reactions_rev ON reactions (user_id, rev);
      CREATE INDEX IF NOT EXISTS habits_rev ON habits (user_id, rev);
      CREATE INDEX IF NOT EXISTS entries_rev ON entries (user_id, rev);
      CREATE INDEX IF NOT EXISTS entries_habit ON entries (habit_id, day);
    `);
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

    const tokenHash = token && await sha256(token);
    const [user] = tokenHash ? this.rows(
      'SELECT users.id, users.name FROM sessions JOIN users ON users.id = user_id WHERE token = ? AND expires > ?', tokenHash, Date.now()) : [];
    if (!user) return json({ error: 'signed_out' }, 401);

    if (route === 'logout') {
      this.sql.exec('DELETE FROM sessions WHERE token = ?', tokenHash);
      return json({ ok: true }, 200, cookie('', 0));
    }
    if (route === 'invite') return this.invite();
    if (route === 'sync') return this.sync(user, body);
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

  async signup({ name, password, code }, ip) {
    name = String(name ?? '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 40) return json({ error: 'bad_name' }, 400);
    if (typeof password !== 'string' || password.length < 10 || password.length > 200) return json({ error: 'weak_password' }, 400);
    if (this.blocked(`ip:${ip}`, 20)) return json({ error: 'rate_limit' }, 429);
    const invite = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    // Le tout premier compte est libre ; les suivants demandent une invitation.
    const refusal = () => {
      if (!this.rows('SELECT 1 FROM users LIMIT 1').length) return null;
      if (!this.rows('SELECT 1 FROM invites WHERE code = ? AND expires > ?', invite, Date.now()).length) return ['bad_invite', 403];
      if (this.rows('SELECT 1 FROM users WHERE login = ?', loginOf(name)).length) return ['name_taken', 409];
      return null;
    };
    const salt = random(16);
    const early = refusal();
    const hash = early ? null : await derive(password, salt);
    const late = early ?? refusal(); // revérifié : une autre inscription a pu passer pendant le calcul
    if (late) {
      this.failed(`ip:${ip}`);
      return json({ error: late[0] }, late[1]);
    }
    const id = crypto.randomUUID();
    this.sql.exec('INSERT INTO users VALUES (?, ?, ?, ?, ?)', id, name, loginOf(name), salt, hash);
    this.sql.exec('DELETE FROM invites WHERE code = ?', invite);
    return this.openSession({ id, name });
  }

  async login({ name, password }, ip) {
    const login = loginOf(String(name ?? '').trim().replace(/\s+/g, ' ')).slice(0, 80);
    const keys = [`ip:${ip}`, `login:${login}`];
    if (this.blocked(keys[0], 20) || this.blocked(keys[1], 50)) return json({ error: 'rate_limit' }, 429);
    this.failed(...keys); // compté d'avance : des essais simultanés ne contournent pas la limite
    const [user] = this.rows('SELECT * FROM users WHERE login = ?', login);
    const hash = await derive(String(password ?? '').slice(0, 200), user?.salt ?? 'x');
    if (!user || !equal(hash, user.hash)) return json({ error: 'invalid_credentials' }, 401);
    this.sql.exec('DELETE FROM attempts WHERE key IN (?, ?)', ...keys);
    return this.openSession(user);
  }

  async openSession({ id, name }) {
    const token = random(32);
    const hash = await sha256(token);
    this.sql.exec('DELETE FROM sessions WHERE expires < ?', Date.now());
    this.sql.exec('INSERT INTO sessions VALUES (?, ?, ?)', hash, id, Date.now() + SESSION_DAYS * DAY);
    return json({ userId: id, name }, 200, cookie(token, SESSION_DAYS * DAY / 1000));
  }

  invite() {
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans I, O, 0, 1 ; 32 caractères
    const code = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => letters[b % 32]).join('');
    this.sql.exec('DELETE FROM invites WHERE expires < ?', Date.now());
    this.sql.exec('INSERT INTO invites VALUES (?, ?)', code, Date.now() + 7 * DAY);
    return json({ code });
  }

  // --- Données ---

  // Reçoit les éléments modifiés, renvoie ceux qui ont changé ailleurs depuis `cursor`.
  sync(user, body) {
    const incoming = normalize(body);
    const cursor = Number(body.cursor) || 0;
    return this.ctx.storage.transactionSync(() => {
      const lastRev = () => Math.max(...KINDS.map((table) => this.rows(`SELECT COALESCE(MAX(rev), 0) AS rev FROM ${table}`)[0].rev));
      const rev = lastRev() + 1;
      const rejected = [];
      const mayWrite = (table, item) => {
        const [old] = this.rows(`SELECT user_id, updated FROM ${table} WHERE id = ?`, item.id);
        if (old && old.user_id !== user.id) { rejected.push(item.id); return false; }
        return !old || item.updatedAt > old.updated;
      };
      for (const h of Object.values(incoming.habits)) {
        if (!mayWrite('habits', h)) continue;
        this.sql.exec('INSERT OR REPLACE INTO habits VALUES (?, ?, ?, ?, ?, ?)',
          h.id, user.id, rev, h.updatedAt, h.shared && !h.archived && !h.deleted ? 1 : 0, JSON.stringify(h));
      }
      for (const e of Object.values(incoming.entries)) {
        if (!mayWrite('entries', e)) continue;
        this.sql.exec('INSERT OR REPLACE INTO entries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          e.id, user.id, rev, e.updatedAt, e.habitId, e.day, e.value, e.deleted ? 1 : 0, JSON.stringify(e));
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
      for (const { ownerId, ...t } of Object.values(incoming.todos)) {
        let author = user.id;
        const [old] = this.rows('SELECT user_id, updated, data FROM todos WHERE id = ?', t.id);
        if (ownerId ? !old : old && old.user_id !== user.id) { if (old) rejected.push(t.id); continue; }
        if (old && old.user_id !== user.id) {
          // Tâche d'un autre membre : modifiable tant qu'il la partage, sans changer de propriétaire.
          if (!JSON.parse(old.data).shared) continue;
          author = old.user_id;
          t.shared = true;
        }
        if (old && t.updatedAt <= old.updated) continue;
        this.sql.exec('INSERT OR REPLACE INTO todos VALUES (?, ?, ?, ?, ?, ?, ?)',
          t.id, author, rev, t.updatedAt, t.shared && !t.deleted ? 1 : 0, t.at, JSON.stringify(t));
      }
      const mine = (table) => Object.fromEntries(
        this.rows(`SELECT id, data FROM ${table} WHERE user_id = ? AND rev > ?`, user.id, cursor).map((r) => [r.id, JSON.parse(r.data)]));
      const stamp = this.sharedStamp(user);
      return json({
        cursor: lastRev(), rejected, ...Object.fromEntries(KINDS.map((table) => [table, mine(table)])),
        shared: body.stamp === stamp ? null : this.sharedView(user, stamp),
      });
    });
  }

  // Change dès que ce que voit `user` du foyer a pu changer.
  sharedStamp(user) {
    const [r] = this.rows(`SELECT (SELECT COUNT(*) FROM users) AS n, (SELECT MAX(rev) FROM habits) AS h,
      (SELECT MAX(rev) FROM entries WHERE user_id <> ?) AS e, (SELECT MAX(rev) FROM anecdotes) AS a, (SELECT MAX(rev) FROM todos) AS t,
      (SELECT MAX(rev) FROM reactions WHERE user_id <> ?) AS r`, user.id, user.id);
    return [r.n, r.h, r.e, r.a, r.t, r.r].map((x) => x ?? 0).join('.');
  }

  // Seule porte vers les données des autres : les habitudes partagées, en totaux par jour,
  // les anecdotes et les tâches partagées, et les votes sur ce que `user` a le droit de lire.
  sharedView(user, stamp) {
    const members = this.rows('SELECT id, name FROM users WHERE id <> ? ORDER BY name', user.id);
    const habits = this.rows('SELECT user_id, data FROM habits WHERE visible = 1 AND user_id <> ?', user.id)
      .map((r) => ({ ...JSON.parse(r.data), ownerId: r.user_id }));
    const totals = this.rows(`SELECT e.habit_id AS habitId, e.user_id AS userId, e.day, ROUND(SUM(e.value), 2) AS total
      FROM entries e JOIN habits h ON h.id = e.habit_id
      WHERE h.visible = 1 AND e.deleted = 0 AND e.user_id <> ? AND e.day >= ?
      GROUP BY e.habit_id, e.user_id, e.day`, user.id, new Date(Date.now() - 400 * DAY).toISOString().slice(0, 10));
    const latest = (table) => this.rows(`SELECT user_id, data FROM ${table} WHERE visible = 1 AND user_id <> ? ORDER BY at DESC LIMIT 500`, user.id)
      .map((r) => ({ ...JSON.parse(r.data), ownerId: r.user_id }));
    const votes = this.rows(`SELECT DISTINCT r.anecdote_id AS anecdoteId, r.user_id AS userId
      FROM reactions r JOIN anecdotes a ON a.id = r.anecdote_id
      WHERE r.vote = 1 AND r.user_id <> ? AND (a.visible = 1 OR a.user_id = ?)`, user.id, user.id);
    return { stamp, members, habits, totals, anecdotes: latest('anecdotes'), todos: latest('todos'), votes };
  }
}

const loginOf = (name) => name.normalize('NFKC').toLowerCase();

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
