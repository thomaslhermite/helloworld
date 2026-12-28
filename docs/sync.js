// Appels au serveur (src/worker.js). La session est un cookie que le JavaScript ne voit pas.

export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const MESSAGES = {
  signed_out: 'Session expirée : reconnectez-vous.',
  invalid_credentials: 'E-mail ou mot de passe incorrect.',
  bad_name: 'Entrez un prénom de 40 caractères au plus.',
  weak_password: 'Choisissez un mot de passe d’au moins 10 caractères.',
  bad_invite: 'Il faut un code d’invitation valide, pas encore utilisé.',
  bad_email: 'Entrez une adresse e-mail complète.',
  email_taken: 'Un compte existe déjà avec cet e-mail.',
  bad_partner_code: 'Ce code n’est pas valide. Demandez à votre partenaire d’en créer un nouveau.',
  bad_recovery: 'E-mail ou code de secours incorrect.',
  couple_full: 'Vos deux comptes sont déjà reliés.',
  forbidden: 'Votre compte ne permet pas d’inviter d’autres couples.',
  bad_push: 'Ce téléphone ne permet pas d’activer les notifications.',
  push_failed: 'La notification n’est pas partie. Désactivez puis réactivez les notifications.',
  wipe_gone: 'Cette demande n’est plus valable.',
  wipe_pending: 'Une demande attend déjà votre réponse, sur l’accueil.',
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
