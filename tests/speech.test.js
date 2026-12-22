import test from 'node:test';
import assert from 'node:assert/strict';
import { dictation } from '../docs/speech.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Un micro lent à se libérer : démarrer avant la fin de la session précédente échoue en « aborted ».
let holder = null;
let lingering = 200; // null : la fin n'est jamais signalée
class SlowMic {
  start() {
    if (holder) return void setTimeout(() => { this.onerror?.({ error: 'aborted' }); this.onend?.(); }, 5);
    holder = this;
    setTimeout(() => { this.onstart?.(); this.onresult?.({ results: [[{ transcript: 'bonjour' }]] }); }, 5);
  }
  stop() { this.abort(); }
  abort() {
    if (holder !== this || lingering == null) return;
    setTimeout(() => { holder = null; this.onend?.(); }, lingering);
  }
}
globalThis.SpeechRecognition = SlowMic;

function screen() {
  const s = { text: '', on: false, message: '' };
  s.mic = dictation({ onText: (t) => (s.text = t), onState: (on, message) => Object.assign(s, { on, message }) });
  return s;
}

test('deuxième dictée juste après avoir enregistré la première', async () => {
  const first = screen();
  first.mic.start('');
  await wait(50);
  assert.equal(first.text, 'bonjour');
  first.mic.cancel(); // enregistrement pendant l'écoute
  const second = screen();
  second.mic.start('');
  await wait(900);
  assert.deepEqual([second.text, second.on], ['bonjour', true]);
  second.mic.stop();
  await wait(300);
  assert.equal(second.on, false);
});

test('fermer pendant l’attente du micro : la dictée ne repart pas toute seule', async () => {
  const a = screen();
  a.mic.start('');
  await wait(50);
  a.mic.cancel();
  const b = screen();
  b.mic.start('');
  b.mic.cancel();
  await wait(900);
  assert.deepEqual([b.text, holder], ['', null]);
});

test('fin jamais signalée par le téléphone : le bouton ne reste pas bloqué', async () => {
  lingering = null;
  const a = screen();
  a.mic.start('');
  await wait(50);
  a.mic.stop();
  await wait(2300);
  assert.equal(a.on, false);
  assert.equal(a.text, 'bonjour');
});
