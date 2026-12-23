// La petite fête quand une habitude est faite : son icône dans un bonbon, et des étoiles et des cœurs qui jaillissent.
// Un simple dessin par-dessus l'écran, qui ne bloque aucun toucher et disparaît seul.

const DURATION = 2; // secondes
const COLORS = ['#ff4d8d', '#ffb300', '#8e5cff', '#19b5fe', '#2ecc71', '#ff6b3d'];
let current = null;

const clamp = (n) => Math.min(1, Math.max(0, n));
const spring = (n) => { const q = clamp(n) - 1; return 1 + 2.7 * q ** 3 + 1.7 * q ** 2; }; // dépasse un peu, puis se pose

function outline(g, heart, s) {
  g.beginPath();
  if (heart) {
    g.moveTo(0, s * 0.9);
    g.bezierCurveTo(-s * 1.5, -s * 0.1, -s * 0.75, -s * 1.15, 0, -s * 0.4);
    g.bezierCurveTo(s * 0.75, -s * 1.15, s * 1.5, -s * 0.1, 0, s * 0.9);
  } else {
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? s * 0.52 : s;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
  }
  g.closePath();
}

function shine(g, x, y, rx, ry) {
  g.fillStyle = 'rgba(255,255,255,.55)';
  g.beginPath();
  g.ellipse(x, y, rx, ry, -0.6, 0, 7);
  g.fill();
}

function sweet(g, p, x, y, size, angle, alpha) {
  if (alpha <= 0 || size <= 0) return;
  g.save();
  g.globalAlpha = clamp(alpha);
  g.translate(x, y);
  g.rotate(angle);
  g.lineJoin = 'round';
  outline(g, p.heart, size);
  for (const [color, width] of [['#fff', 0.42], [p.color, 0.22]]) {
    g.strokeStyle = color;
    g.lineWidth = size * width;
    g.stroke();
  }
  g.fillStyle = p.color;
  g.fill();
  shine(g, -size * 0.3, -size * 0.3, size * 0.26, size * 0.14);
  g.restore();
}

function badge(g, icon, x, y, scale, angle, alpha) {
  if (scale <= 0) return;
  const r = 83;
  g.save();
  g.globalAlpha = alpha;
  g.translate(x, y);
  g.scale(scale, scale);
  g.fillStyle = '#fff';
  g.beginPath();
  g.arc(0, 0, r + 7, 0, 7);
  g.fill();
  const fill = g.createRadialGradient(-r * 0.3, -r * 0.4, r * 0.1, 0, 0, r);
  fill.addColorStop(0, '#ffe27a');
  fill.addColorStop(0.55, '#ff9ac0');
  fill.addColorStop(1, '#ff4d8d');
  g.fillStyle = fill;
  g.beginPath();
  g.arc(0, 0, r, 0, 7);
  g.fill();
  shine(g, -r * 0.42, -r * 0.62, r * 0.34, r * 0.15);
  g.rotate(angle);
  g.font = '700 100px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#fff';
  g.fillText(icon, 0, 6);
  g.restore();
}

function word(g, text, x, y, scale, alpha) {
  if (scale <= 0) return;
  g.save();
  g.globalAlpha = alpha;
  g.translate(x, y);
  g.rotate(-0.05);
  g.scale(scale, scale);
  g.font = '900 46px ui-rounded, system-ui, sans-serif';
  g.textAlign = 'center';
  g.lineJoin = 'round';
  g.strokeStyle = '#fff';
  g.lineWidth = 13;
  g.strokeText(text, 0, 0);
  const fill = g.createLinearGradient(0, -34, 0, 6);
  fill.addColorStop(0, '#ff8a3d');
  fill.addColorStop(1, '#ff2e7e');
  g.fillStyle = fill;
  g.fillText(text, 0, 0);
  g.restore();
}

export function party(icon, host = document.body) {
  current?.();
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d');
  if (!g) return;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [w, h] = [innerWidth, innerHeight];
  const ratio = Math.min(2, devicePixelRatio || 1);
  canvas.className = 'party';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  g.scale(ratio, ratio);
  host.append(canvas);

  const veil = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  const [x, y] = [w / 2, h * 0.42];
  const sweets = calm ? [] : Array.from({ length: 46 }, (_, i) => ({
    angle: Math.random() * 2 * Math.PI, speed: 285 + Math.random() * 495, size: 9 + Math.random() * 11,
    turn: Math.random() * 6, spin: (Math.random() - 0.5) * 9, color: COLORS[i % COLORS.length], heart: i % 2 === 1,
  }));

  let frame;
  const start = performance.now();
  const stop = () => { cancelAnimationFrame(frame); canvas.remove(); if (current === stop) current = null; };
  current = stop;
  (function draw() {
    const t = (performance.now() - start) / 1000;
    if (t >= DURATION) return stop();
    const alpha = clamp((DURATION - t) / 0.3);
    g.clearRect(0, 0, w, h);
    g.globalAlpha = 0.62 * clamp(t / 0.15) * alpha;
    g.fillStyle = veil;
    g.fillRect(0, 0, w, h);
    g.globalAlpha = 1;
    if (calm) {
      const soft = alpha * clamp(t / 0.3);
      badge(g, icon, x, y, 1, 0, soft);
      word(g, 'Bravo !', x, y + 132, 1, soft);
    } else {
      const u = t - 0.25; // l'icône surgit d'abord, puis tout part
      if (u > 0) {
        const far = (1 - Math.exp(-2.6 * u)) / 2.6;
        for (const p of sweets) {
          sweet(g, p, x + Math.cos(p.angle) * p.speed * far, y + Math.sin(p.angle) * p.speed * far + 170 * u * u,
            p.size * clamp(u * 8), p.turn + p.spin * u, (DURATION - t) / 0.4);
        }
      }
      badge(g, icon, x, y, t ? spring(t / 0.35) * (1 + 0.07 * Math.sin(t * 13) * Math.exp(-t)) : 0,
        0.18 * Math.sin(t * 11) * Math.exp(-1.3 * t), alpha);
      word(g, 'Bravo !', x, y + 132, t > 0.35 ? spring((t - 0.35) / 0.3) : 0, alpha);
    }
    frame = requestAnimationFrame(draw);
  })();
}
