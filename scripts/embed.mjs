// Produit dist/worker.js : le serveur avec les fichiers de docs/ intégrés.
// Utile quand l'envoi séparé des fichiers vers Cloudflare est impossible (voir README).
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png',
};
const files = {};
for (const name of readdirSync('docs', { recursive: true }).map((n) => n.replaceAll('\\', '/')).sort()) {
  const type = TYPES[extname(name)];
  if (!type) continue; // dossiers et _headers
  const data = readFileSync(join('docs', name));
  const path = name === 'index.html' ? '/' : `/${name}`;
  files[path] = { type, etag: `"${createHash('sha256').update(data).digest('hex').slice(0, 20)}"`, data: data.toString('base64') };
}
// Les en-têtes de docs/_headers (une seule section, "/*").
const headers = readFileSync('docs/_headers', 'utf8').split('\n').filter((l) => /^\s+\S/.test(l))
  .map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });

mkdirSync('dist', { recursive: true });
writeFileSync('dist/worker.js', `// Fichier produit par scripts/embed.mjs : ne pas modifier.
import worker, { Store } from '../src/worker.js';
export { Store };
const files = ${JSON.stringify(files)};
const headers = ${JSON.stringify(headers)};
const ASSETS = {
  fetch(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers });
    const { pathname, origin } = new URL(request.url);
    if (pathname === '/index.html') return Response.redirect(origin + '/', 307);
    const file = Object.hasOwn(files, pathname) ? files[pathname] : null;
    if (!file) return new Response('Page introuvable', { status: 404, headers });
    const all = [...headers, ['Content-Type', file.type], ['ETag', file.etag], ['Cache-Control', 'public, max-age=0, must-revalidate']];
    if ((request.headers.get('If-None-Match') ?? '').replace('W/', '') === file.etag) return new Response(null, { status: 304, headers: all });
    const body = request.method === 'HEAD' ? null : Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
    return new Response(body, { headers: all });
  },
};
export default { fetch: (request, env) => worker.fetch(request, { ...env, ASSETS }) };
`);
