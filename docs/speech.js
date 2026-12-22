// Dictée par la reconnaissance vocale du navigateur.
// Pas sur iPhone ni iPad : après une première dictée, Safari fournit un micro muet (audiostart, puis
// jamais soundstart), même après rechargement de la page. On y utilise le micro du clavier.
// `standalone` n'existe que dans Safari sur iPhone et iPad.
export const keyboardMic = 'standalone' in navigator;

const KEYBOARD = 'Touchez le texte, puis le micro du clavier.';
const ERRORS = {
  'not-allowed': `Le micro n’est pas autorisé ici. ${KEYBOARD}`,
  'service-not-allowed': `La dictée n’est pas disponible ici. ${KEYBOARD}`,
  'audio-capture': 'Aucun micro trouvé.',
  'no-speech': 'Je n’ai rien entendu. Réessayez.',
  network: `La dictée a besoin d’une connexion. ${KEYBOARD}`,
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// La session qui tient encore le micro. Safari ne le libère qu'un moment après l'arrêt : en ouvrir
// une autre avant fait échouer la seconde. Commun à tous les écrans, d'où la variable du module.
let holding = null;

async function release() {
  const last = holding;
  last.rec.abort();
  await Promise.race([last.ended, wait(1500)]);
  if (holding === last) holding = null; // fin jamais signalée : on tente quand même
  await wait(150);
}

export function dictation({ onText, onState }) {
  const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  let current = null; // la dictée voulue par la personne, qui peut demander plusieurs essais

  async function listen(session, attempt = 1) {
    while (holding) await release();
    if (current !== session) return; // fermée pendant l'attente

    const rec = new Recognition();
    const launched = Date.now();
    let error = '';
    let heard = false;
    let markEnded;
    const hold = { rec, ended: new Promise((r) => (markEnded = r)) };
    holding = hold;
    const say = (message) => { if (current === session) onState(true, message); };
    let hint = setTimeout(say, 4000, `Autorisez le micro si on vous le demande. Sinon : ${KEYBOARD.toLowerCase()}`);

    session.finish = () => {
      clearTimeout(hint);
      if (current !== session) return;
      // Coupée d'emblée sans qu'on l'ait demandé : le micro n'était pas prêt.
      const cut = !heard && !session.stopping && (!error || error === 'aborted');
      if (cut && attempt < 3 && Date.now() - launched < 1500) return void wait(400).then(() => listen(session, attempt + 1));
      current = null;
      onState(false, heard ? 'Dictée terminée. Relisez, puis enregistrez.'
        : ERRORS[error] ?? `Aucun texte reçu${error ? ` (${error})` : ''}. Touchez Dicter pour réessayer. Sinon : ${KEYBOARD.toLowerCase()}`);
    };

    rec.lang = 'fr-FR';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onstart = () => {
      clearTimeout(hint);
      say('Je vous écoute…');
      hint = setTimeout(say, 8000, 'Je n’entends rien. Touchez Arrêter, puis Dicter pour réessayer.');
    };
    rec.onresult = (e) => {
      if (current !== session) return;
      const spoken = [...e.results].map((r) => r[0].transcript.trim()).filter(Boolean).join(' ');
      if (!spoken) return;
      clearTimeout(hint);
      if (!heard) say('Je vous écoute…');
      heard = true;
      onText(session.base ? `${session.base} ${spoken}` : spoken);
    };
    rec.onerror = (e) => { error = e.error; };
    rec.onend = () => {
      if (holding === hold) holding = null;
      markEnded();
      session.finish();
    };
    session.rec = rec;
    try { rec.start(); } catch { error = 'service-not-allowed'; rec.onend(); }
  }

  return {
    supported: !!Recognition && !keyboardMic,
    active: () => !!current,
    start(before) {
      current = { base: before.trimEnd(), rec: null, stopping: false, finish: null };
      onState(true, 'Démarrage du micro…');
      listen(current);
    },
    // Laisse arriver les derniers mots, 2 secondes au plus.
    stop() {
      const session = current;
      if (!session) return;
      if (!session.rec || !holding) return this.cancel(); // en attente du micro, ou entre deux essais
      session.stopping = true;
      session.rec.stop();
      setTimeout(() => { if (current === session) session.finish(); }, 2000);
    },
    // Coupe tout de suite : le texte affiché ne bougera plus.
    cancel() {
      const session = current;
      current = null;
      if (!session) return;
      session.rec?.abort();
      onState(false, 'Dictée arrêtée.');
    },
  };
}
