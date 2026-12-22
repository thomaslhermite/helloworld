// Dictée par la reconnaissance vocale du navigateur (sur iPhone, celle d'Apple).
// Elle peut manquer ou être refusée dans une app installée : le micro du clavier reste alors utilisable.

const KEYBOARD = 'Touchez le texte, puis le micro du clavier de l’iPhone.';
const ERRORS = {
  'not-allowed': `Le micro n’est pas autorisé ici. ${KEYBOARD}`,
  'service-not-allowed': `La dictée n’est pas disponible ici. ${KEYBOARD}`,
  'audio-capture': 'Aucun micro trouvé.',
  'no-speech': 'Je n’ai rien entendu. Réessayez.',
  network: `La dictée a besoin d’une connexion. ${KEYBOARD}`,
};

export function dictation({ onText, onState }) {
  const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  let current = null;

  function start(before) {
    const base = before.trimEnd();
    const rec = new Recognition();
    let problem = '';
    rec.lang = 'fr-FR';
    rec.continuous = true;
    rec.interimResults = true;
    const waiting = setTimeout(() => {
      if (current === rec) onState(true, `Autorisez le micro si l’iPhone le demande. Sinon : ${KEYBOARD.toLowerCase()}`);
    }, 4000);
    const finish = () => {
      clearTimeout(waiting);
      if (current !== rec) return;
      current = null;
      onState(false, problem || 'Dictée terminée. Relisez, puis enregistrez.');
    };
    rec.onstart = () => { clearTimeout(waiting); if (current === rec) onState(true, 'Je vous écoute…'); };
    rec.onresult = (e) => {
      if (current !== rec) return;
      const spoken = [...e.results].map((r) => r[0].transcript.trim()).filter(Boolean).join(' ');
      if (spoken) onText(base ? `${base} ${spoken}` : spoken);
    };
    rec.onerror = (e) => { if (e.error !== 'aborted') problem = ERRORS[e.error] ?? `La dictée s’est arrêtée. ${KEYBOARD}`; };
    rec.onend = finish;
    current = rec;
    onState(true, 'Démarrage du micro…');
    try { rec.start(); } catch { problem = ERRORS['service-not-allowed']; finish(); }
  }

  return {
    supported: !!Recognition,
    active: () => !!current,
    start,
    // Laisse arriver les derniers mots.
    stop() { current?.stop(); },
    // Coupe tout de suite : le texte affiché ne bougera plus.
    cancel() {
      const rec = current;
      current = null;
      if (!rec) return;
      rec.abort();
      onState(false, 'Dictée arrêtée.');
    },
  };
}
