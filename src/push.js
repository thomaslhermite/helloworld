// Notifications « web push », sans bibliothèque : chiffrement (RFC 8291) et signature du serveur (RFC 8292).
const text = new TextEncoder();
const EC = { name: 'ECDH', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', namedCurve: 'P-256' };

export const encode64 = (data) => btoa(String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const decode64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (x) => x.charCodeAt(0));
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
async function hkdf(salt, secret, info, length) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// Seul le téléphone abonné (`p256dh`, `auth`) peut lire le message. `fixed` ne sert qu'aux tests.
export async function encrypt(message, { p256dh, auth }, fixed) {
  const phone = decode64(p256dh);
  const pair = fixed?.pair ?? await crypto.subtle.generateKey(EC, true, ['deriveBits']);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const mine = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const theirs = await crypto.subtle.importKey('raw', phone, EC, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, pair.privateKey, 256));
  const secret = await hkdf(decode64(auth), shared, join(text.encode('WebPush: info\0'), phone, mine), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, secret, text.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, secret, text.encode('Content-Encoding: nonce\0'), 12);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(text.encode(message), new Uint8Array([2])));
  return join(salt, new Uint8Array([0, 0, 16, 0, mine.length]), mine, new Uint8Array(sealed));
}

// La clé du serveur, créée une fois pour toutes : la changer couperait tous les abonnements.
export async function newServerKey() {
  const pair = await crypto.subtle.generateKey(SIGN, true, ['sign']);
  return { publicKey: encode64(await crypto.subtle.exportKey('raw', pair.publicKey)), jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}
async function authorization(endpoint, { publicKey, jwk, contact }) {
  const part = (x) => encode64(text.encode(JSON.stringify(x)));
  const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact })}`;
  const key = await crypto.subtle.importKey('jwk', jwk, SIGN, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text.encode(body));
  return `vapid t=${body}.${encode64(signature)}, k=${publicKey}`;
}

// Uniquement les services des navigateurs : l'adresse vient du téléphone, le serveur ne doit pas appeler n'importe quoi.
const SERVICES = /^(web\.push\.apple\.com|[\w-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w-]+\.notify\.windows\.com)$/;
export function goodEndpoint(endpoint, testOrigin) {
  try {
    const url = new URL(endpoint);
    return endpoint.length < 1000 && ((url.protocol === 'https:' && !url.port && SERVICES.test(url.hostname)) || (!!testOrigin && url.origin === testOrigin));
  } catch { return false; }
}

// Renvoie le code de réponse ; 404 et 410 : l'abonnement n'existe plus.
export async function send(subscription, message, serverKey) {
  const res = await fetch(subscription.endpoint, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: { Authorization: await authorization(subscription.endpoint, serverKey), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '14400', Urgency: 'high' },
    body: await encrypt(JSON.stringify(message), subscription),
  });
  await res.body?.cancel();
  return res.status;
}

// --- Textes ---

export const urgentMessages = (todos) => todos.filter((t) => t.urgent).slice(0, 20)
  .map((t) => ({ title: '⚠️ Urgent', body: t.text, tag: `urgent-${t.id}` }));

// `people` : le résultat de `shares`. Un mot selon l'équilibre, jamais un reproche.
export function cursorMessage([a, b]) {
  const sum = a.points + b.points;
  const tag = 'curseur';
  if (!sum) return { title: 'Curseur : 50-50', body: 'Pas encore de points sur 7 jours. Demain est un autre jour 🙂', tag };
  const left = Math.round((a.points / sum) * 100);
  const gap = Math.abs(a.points / sum - 0.5) * 100;
  const n = (x) => String(x).replace('.', ',');
  const word = a.points === b.points ? 'Pile 50-50, bravo à vous deux ! 🎉'
    : gap <= 5 ? 'Presque 50-50, belle équipe ! 💪'
      : gap <= 15 ? 'Vous êtes tout près de l’équilibre 🙂'
        : `Grosse semaine pour ${(a.points > b.points ? a : b).name}, merci 💛`;
  return { title: `Curseur : ${left}-${100 - left}`, body: `${a.name} ${n(a.points)} point${a.points > 1 ? 's' : ''}, ${b.name} ${n(b.points)}. ${word}`, tag };
}

export const thanksMessage = (x, from, habit) => ({ title: `${x.emoji} Merci de ${from}`, body: habit, tag: x.id });

// `x` : une demande de points ; `name` : qui demande, ou qui a répondu.
export const bonusMessage = (x, name, habit) => ({
  tag: x.id,
  ...(x.step === 'sent' ? { title: `⭐ ${name} demande ${x.asked} points`, body: [habit.name, x.text].filter(Boolean).join(' · ') }
    : { title: x.step === 'accepted' ? `👍 ${name} est d’accord pour ${x.asked} points` : `${name} garde les points habituels`, body: habit.name }),
});
