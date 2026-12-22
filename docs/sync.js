// Compte et synchronisation via l'API HTTP de Supabase, sans dépendance.
import { normalize } from './core.js';

export class SyncError extends Error {
  constructor(message, { code = '', status = 0 } = {}) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const MESSAGES = {
  invalid_credentials: 'E-mail ou mot de passe incorrect.',
  email_not_confirmed: 'Confirmez d’abord votre adresse grâce au lien reçu par e-mail.',
  user_already_exists: 'Un compte existe déjà avec cet e-mail.',
  weak_password: 'Mot de passe trop simple : choisissez-en un plus long.',
  over_email_send_rate_limit: 'Trop d’e-mails envoyés. Réessayez plus tard.',
  over_request_rate_limit: 'Trop d’essais. Réessayez dans quelques minutes.',
};

export function createClient(url, key, { getSession, setSession }) {
  const base = url.replace(/\/+$/, '');

  async function call(path, { method = 'GET', body, token, headers = {} } = {}) {
    let res;
    try {
      res = await fetch(base + path, {
        method,
        signal: AbortSignal.timeout(15000),
        headers: {
          apikey: key,
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(body && { 'Content-Type': 'application/json' }),
          ...headers,
        },
        body: body && JSON.stringify(body),
      });
    } catch {
      throw new SyncError('Pas de connexion au serveur.', { code: 'network' });
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const code = data?.error_code ?? data?.code ?? '';
      throw new SyncError(MESSAGES[code] ?? `Erreur du serveur (${res.status}).`, { code, status: res.status });
    }
    return data;
  }

  const toSession = (d) => ({
    userId: d.user.id,
    email: d.user.email,
    accessToken: d.access_token,
    refreshToken: d.refresh_token,
    expiresAt: Date.now() + d.expires_in * 1000,
  });

  async function freshToken() {
    const s = getSession();
    if (!s) throw new SyncError('Non connecté.', { code: 'signed_out' });
    if (s.expiresAt - Date.now() > 60000) return s.accessToken;
    try {
      const d = await call('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: s.refreshToken },
      });
      if (getSession()?.userId !== s.userId) throw new SyncError('Non connecté.', { code: 'signed_out' });
      setSession(toSession(d));
      return d.access_token;
    } catch (e) {
      if (e.status === 400 || e.status === 401 || e.status === 403) {
        throw new SyncError('Session expirée : reconnectez-vous.', { code: 'expired' });
      }
      throw e;
    }
  }

  return {
    async signIn(email, password) {
      return toSession(await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } }));
    },
    // Renvoie null si l'adresse e-mail doit d'abord être confirmée.
    async signUp(email, password) {
      const d = await call('/auth/v1/signup', { method: 'POST', body: { email, password } });
      return d.access_token ? toSession(d) : null;
    },
    async signOut(session) {
      await call('/auth/v1/logout?scope=local', { method: 'POST', token: session.accessToken }).catch(() => {});
    },
    // Lit, fusionne, réécrit. Le numéro de version empêche deux appareils de s'écraser.
    // `apply(remote)` fusionne dans l'état courant et renvoie l'état à envoyer.
    async sync(userId, apply) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const token = await freshToken();
        const [row] = await call('/rest/v1/habit_state?select=data,version', { token });
        if (getSession()?.userId !== userId) throw new SyncError('Non connecté.', { code: 'signed_out' });
        const remote = normalize(row?.data);
        const data = apply(remote);
        if (row && same(remote, data)) return;
        if (!row) {
          try {
            await call('/rest/v1/habit_state', { method: 'POST', token, body: { user_id: userId, data, version: 1 } });
            return;
          } catch (e) {
            if (e.status === 409) continue; // créé entre-temps par un autre appareil
            throw e;
          }
        }
        const updated = await call(`/rest/v1/habit_state?user_id=eq.${userId}&version=eq.${row.version}`, {
          method: 'PATCH', token,
          headers: { Prefer: 'return=representation' },
          body: { data, version: row.version + 1 },
        });
        if (updated?.length) return;
      }
      throw new SyncError('Synchronisation occupée, nouvel essai plus tard.', { code: 'conflict' });
    },
  };
}

// `local` contient toujours au moins `remote` : comparer les tailles et les dates suffit.
function same(remote, local) {
  return ['habits', 'entries'].every((kind) => {
    const ids = Object.keys(local[kind]);
    return ids.length === Object.keys(remote[kind]).length &&
      ids.every((id) => local[kind][id].updatedAt === remote[kind][id]?.updatedAt);
  });
}

