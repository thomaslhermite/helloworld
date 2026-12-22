// Appels au serveur (src/worker.js). La session est un cookie que le JavaScript ne voit pas.

export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const MESSAGES = {
  signed_out: 'Session expirée : reconnectez-vous.',
  invalid_credentials: 'Prénom ou mot de passe incorrect.',
  bad_name: 'Entrez un prénom de 40 caractères au plus.',
  weak_password: 'Choisissez un mot de passe d’au moins 10 caractères.',
  bad_invite: 'Il faut un code d’invitation valide pour créer ce compte.',
  name_taken: 'Ce prénom est déjà pris : ajoutez une initiale, par exemple.',
  rate_limit: 'Trop d’essais. Réessayez dans un quart d’heure.',
};

export async function api(route, body = {}) {
  let res, data;
  try {
    res = await fetch(`api/${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new ApiError('Pas de connexion au serveur.', 'network');
  }
  try { data = await res.json(); } catch { throw new ApiError('Le service de compte est indisponible à cette adresse.', 'unavailable'); }
  if (!res.ok) throw new ApiError(MESSAGES[data.error] ?? `Erreur du serveur (${res.status}).`, data.error);
  return data;
}
