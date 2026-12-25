'use strict';
// Signez ici — petit serveur sans dépendance (Node 20+).
// Stocke chaque document dans DATA_DIR/docs/<id>/ : doc.pdf + meta.json (signatures comprises).
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const PORT = +process.env.PORT || 8080;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN = process.env.ADMIN_PASSWORD || '';
const MAX_PDF = (+process.env.MAX_PDF_MO || 30) * 1024 * 1024;
const SESSION_MS = 30 * 24 * 3600 * 1000;
const PUB = path.join(__dirname, 'public');
const DOCS = path.join(DATA, 'docs');

if (ADMIN.length < 8) {
  console.error('ADMIN_PASSWORD manquant ou trop court (8 caractères minimum). Renseignez-le dans .env.');
  process.exit(1);
}
fs.mkdirSync(DOCS, { recursive: true });

const STATIC = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8', 'public, max-age=31536000, immutable'],
  '/app.css': ['app.css', 'text/css; charset=utf-8', 'public, max-age=31536000, immutable'],
  '/vendor/pdf.min.js': ['vendor/pdf.min.js', 'text/javascript; charset=utf-8', 'public, max-age=604800'],
  '/vendor/pdf.worker.min.js': ['vendor/pdf.worker.min.js', 'text/javascript; charset=utf-8', 'public, max-age=604800'],
  '/vendor/pdf-lib.min.js': ['vendor/pdf-lib.min.js', 'text/javascript; charset=utf-8', 'public, max-age=604800'],
};
const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

// Chaque fichier de l'appli est appelé avec son empreinte (?v=…) : après une mise à jour, le navigateur
// et Cloudflare demandent forcément la nouvelle version au lieu de resservir l'ancienne.
const INDEX_HTML = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace(/(href|src)="(\/[\w./-]+\.(?:js|css))"/g, (all, attr, file) => {
  if (!STATIC[file]) return all;
  const v = crypto.createHash('sha256').update(fs.readFileSync(path.join(PUB, STATIC[file][0]))).digest('hex').slice(0, 12);
  return attr + '="' + file + '?v=' + v + '"';
});

/* ---------- utilitaires ---------- */
function send(res, code, body, headers) {
  res.writeHead(code, Object.assign({}, BASE_HEADERS, headers));
  res.end(body);
}
function json(res, code, obj) {
  send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
}
function fail(code, message) { const e = new Error(message); e.http = code; return e; }
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0, done = false;
    req.on('data', c => {
      if (done) return;
      size += c.length;
      if (size > max) { done = true; reject(fail(413, 'Fichier trop volumineux.')); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) resolve(Buffer.concat(chunks)); });
    req.on('error', () => { if (!done) reject(fail(400, 'Envoi interrompu.')); });
  });
}
async function readJson(req, max) {
  const buf = await readBody(req, max);
  try { const o = JSON.parse(buf.toString('utf8')); if (o && typeof o === 'object') return o; } catch (e) {}
  throw fail(400, 'Requête illisible.');
}
function clientIp(req) {
  return String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?');
}
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter(t => now - t < windowMs);
  list.push(now); hits.set(key, list);
  return list.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, l] of hits) if (!l.length || now - l[l.length - 1] > 3600e3) hits.delete(k); }, 600e3).unref();

/* ---------- session administrateur (jeton signé, sans état) ---------- */
const KEY = crypto.createHash('sha256').update('signezici:' + ADMIN).digest();
function makeToken() {
  const exp = String(Date.now() + SESSION_MS);
  return exp + '.' + crypto.createHmac('sha256', KEY).update(exp).digest('base64url');
}
function isAdmin(req) {
  const m = /^Bearer (\d{1,16})\.([\w-]{20,64})$/.exec(req.headers.authorization || '');
  if (!m || +m[1] < Date.now()) return false;
  const a = Buffer.from(m[2]), b = Buffer.from(crypto.createHmac('sha256', KEY).update(m[1]).digest('base64url'));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function passwordOk(p) {
  const a = crypto.createHash('sha256').update(String(p)).digest(), b = crypto.createHash('sha256').update(ADMIN).digest();
  return crypto.timingSafeEqual(a, b);
}

/* ---------- stockage ---------- */
const ID_RE = /^[A-Za-z0-9_-]{16,40}$/;
const dirOf = id => path.join(DOCS, id);
async function loadMeta(id) {
  if (!ID_RE.test(id)) throw fail(404, 'Document introuvable.');
  try { return JSON.parse(await fsp.readFile(path.join(dirOf(id), 'meta.json'), 'utf8')); }
  catch (e) { throw fail(404, 'Document introuvable.'); }
}
async function saveMeta(meta) {
  const f = path.join(dirOf(meta.id), 'meta.json'), tmp = f + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(meta));
  await fsp.rename(tmp, f);
}
const locks = new Map();
function withDoc(id, fn) {            // une écriture à la fois par document
  const prev = locks.get(id) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(id, next);
  next.catch(() => {}).then(() => { if (locks.get(id) === next) locks.delete(id); });
  return next;
}
function cleanName(s, max) { return String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
function cleanStrokes(input) {
  if (!Array.isArray(input)) return null;
  const out = []; let points = 0;
  for (const s of input.slice(0, 400)) {
    if (!Array.isArray(s) || s.length < 2) continue;
    const c = [];
    for (let i = 0; i + 1 < s.length && i < 4000; i += 2) {
      const x = Math.round(Number(s[i])), y = Math.round(Number(s[i + 1]));
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      c.push(Math.max(0, Math.min(1000, x)), Math.max(0, Math.min(400, y)));
    }
    if (c.length >= 2) { out.push(c); points += c.length / 2; }
    if (points > 20000) break;
  }
  return points >= 6 ? out : null;
}
function cleanPlace(p) {
  if (p === null) return null;
  if (!p || typeof p !== 'object') return undefined;
  const page = Math.floor(Number(p.page)), u = Number(p.u), v = Number(p.v);
  if (!(page >= 0 && page < 5000) || !Number.isFinite(u) || !Number.isFinite(v)) return undefined;
  return { page, u: Math.max(-1, Math.min(2, u)), v: Math.max(-1, Math.min(2, v)) };
}
function cleanRect(r) {
  if (!r || typeof r !== 'object') return null;
  const o = {};
  for (const k of ['u', 'v', 'w', 'h']) { const n = Number(r[k]); if (!Number.isFinite(n) || n < 0 || n > 1) return null; o[k] = n; }
  return o.w > 0.002 && o.h > 0.002 ? o : null;
}
function cleanSlots(input) {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const s of input.slice(0, 300)) {
    const name = cleanName(s && s.name, 80), sig = cleanRect(s && s.sig), page = Math.floor(Number(s && s.page));
    if (!name || !sig || !(page >= 0 && page < 5000)) continue;
    out.push({ id: crypto.randomBytes(6).toString('base64url'), name, page, sig, date: cleanRect(s.date) });
  }
  return out;
}
function todayParis() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date()); }
const MODES = ['sign', 'paraphe', 'both'];
const modeOf = m => MODES.includes(m.mode) ? m.mode : 'sign';
const summary = m => ({ mode: modeOf(m), id: m.id, name: m.name, size: m.size, createdAt: m.createdAt, closed: !!m.closed, count: m.signatures.length, slots: (m.slots || []).length });

/* ---------- routes ---------- */
async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname, M = req.method;

  if (M === 'GET' && (p === '/' || p === '/admin' || /^\/s\/[\w-]+$/.test(p))) {
    return send(res, 200, INDEX_HTML, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  }
  if (M === 'GET' && STATIC[p]) {
    const [file, type, cache] = STATIC[p];
    return send(res, 200, await fsp.readFile(path.join(PUB, file)), { 'Content-Type': type, 'Cache-Control': cache });
  }
  if (M === 'GET' && p === '/favicon.ico') return send(res, 204, '');
  if (!p.startsWith('/api/')) throw fail(404, 'Page introuvable.');
  if (M === 'GET' && p === '/api/health') return json(res, 200, { ok: true });

  // connexion administrateur
  if (M === 'POST' && p === '/api/login') {
    if (limited('login:' + clientIp(req), 8, 15 * 60e3)) throw fail(429, 'Trop de tentatives. Réessayez dans un quart d\'heure.');
    const b = await readJson(req, 4096);
    if (!passwordOk(b.password)) throw fail(401, 'Mot de passe incorrect.');
    return json(res, 200, { token: makeToken() });
  }

  // ----- côté signataire : tout passe par le lien du document -----
  let m;
  if ((m = /^\/api\/docs\/([\w-]+)$/.exec(p)) && M === 'GET') {
    const meta = await loadMeta(m[1]);
    const slots = (meta.slots || []).map(s => ({ id: s.id, name: s.name, page: s.page, sig: s.sig, date: s.date, signed: meta.signatures.some(x => x.slotId === s.id) }));
    return json(res, 200, { name: meta.name, size: meta.size, createdAt: meta.createdAt, closed: !!meta.closed, mode: modeOf(meta), parts: (meta.parts || []).map(p => p.name), slots, today: todayParis() });
  }
  if ((m = /^\/api\/docs\/([\w-]+)\/pdf$/.exec(p)) && M === 'GET') {
    await loadMeta(m[1]);
    const buf = await fsp.readFile(path.join(dirOf(m[1]), 'doc.pdf'));
    return send(res, 200, buf, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store' });
  }
  if ((m = /^\/api\/docs\/([\w-]+)\/sign$/.exec(p)) && M === 'POST') {
    if (limited('sign:' + clientIp(req), 40, 10 * 60e3)) throw fail(429, 'Trop d\'envois. Réessayez dans quelques minutes.');
    const b = await readJson(req, 300 * 1024);
    let strokes = cleanStrokes(b.strokes), initials = cleanStrokes(b.initials);
    const date = todayParis();                   // la date est toujours celle du jour de la signature
    let name = cleanName(b.name, 60);
    const t = await withDoc(m[1], async () => {
      const meta = await loadMeta(m[1]);
      if (meta.closed) throw fail(403, 'Ce document n\'est plus ouvert à la signature.');
      const mode = modeOf(meta);               // à signer, à parapher, ou les deux
      if (mode === 'paraphe') strokes = null; else if (!strokes) throw fail(400, 'La signature est vide.');
      if (mode === 'sign') initials = null; else if (!initials) throw fail(400, 'Le paraphe est vide.');
      const now = Date.now(), slots = meta.slots || [];
      let i, slotId = null;
      if (slots.length) {                      // document à cases : le signataire se désigne dans la liste
        const slot = slots.find(x => x.id === b.slotId);
        if (!slot) throw fail(400, 'Choisissez votre nom dans la liste.');
        name = slot.name; slotId = slot.id;
        i = meta.signatures.findIndex(x => x.slotId === slotId);
      } else {
        if (!name) throw fail(400, 'Indiquez votre prénom et votre nom.');
        i = meta.signatures.findIndex(x => x.name.toLowerCase() === name.toLowerCase());
      }
      if (i >= 0) Object.assign(meta.signatures[i], { name, t: now, strokes, initials, date, slotId });
      else {
        if (meta.signatures.length >= 300) throw fail(403, 'Nombre maximal de signatures atteint.');
        meta.signatures.push({ id: crypto.randomBytes(8).toString('base64url'), name, t: now, strokes, initials, date, slotId, place: null });
      }
      await saveMeta(meta);
      return now;
    });
    return json(res, 200, { ok: true, name, t });
  }

  // ----- côté administrateur -----
  if (!p.startsWith('/api/admin/')) throw fail(404, 'Adresse inconnue.');
  if (!isAdmin(req)) throw fail(401, 'Connexion requise.');

  if (p === '/api/admin/docs' && M === 'GET') {
    const out = [];
    for (const id of await fsp.readdir(DOCS)) { try { out.push(summary(await loadMeta(id))); } catch (e) {} }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return json(res, 200, { docs: out });
  }
  if (p === '/api/admin/docs' && M === 'POST') {
    const buf = await readBody(req, MAX_PDF);
    if (buf.length < 100 || buf.subarray(0, 1024).indexOf('%PDF-') < 0) throw fail(400, 'Ce fichier n\'est pas un PDF.');
    let name = 'document.pdf';
    try { name = cleanName(decodeURIComponent(String(req.headers['x-filename'] || '')), 120) || name; } catch (e) {}
    const id = crypto.randomBytes(18).toString('base64url');
    const mode = MODES.includes(req.headers['x-mode']) ? req.headers['x-mode'] : 'sign';
    const parPages = mode === 'both' ? Math.floor(Number(req.headers['x-par-pages'])) : 0;   // deux PDF réunis : paraphe sur les premières pages seulement
    let parts = [];                               // plusieurs PDF réunis : nom et nombre de pages de chacun, dans l'ordre
    try {
      const raw = JSON.parse(decodeURIComponent(String(req.headers['x-parts'] || '[]')));
      if (Array.isArray(raw)) parts = raw.slice(0, 30).map(p => ({ name: cleanName(p && p.name, 80) || 'Document', pages: Math.floor(Number(p && p.pages)) })).filter(p => p.pages >= 1 && p.pages < 5000);
    } catch (e) {}
    if (parts.length < 2) parts = [];
    const meta = { id, name, mode, parts, parPages: parPages > 0 && parPages < 5000 ? parPages : 0, size: buf.length, hash: crypto.createHash('sha256').update(buf).digest('hex'), createdAt: Date.now(), closed: false, signatures: [] };
    await fsp.mkdir(dirOf(id), { recursive: true });
    await fsp.writeFile(path.join(dirOf(id), 'doc.pdf'), buf);
    await saveMeta(meta);
    return json(res, 200, summary(meta));
  }
  if ((m = /^\/api\/admin\/docs\/([\w-]+)$/.exec(p))) {
    if (M === 'GET') return json(res, 200, await loadMeta(m[1]));
    if (M === 'PATCH') {
      const b = await readJson(req, 4096);
      const meta = await withDoc(m[1], async () => { const x = await loadMeta(m[1]); if ('closed' in b) x.closed = !!b.closed; if (MODES.includes(b.mode)) x.mode = b.mode; await saveMeta(x); return x; });
      return json(res, 200, summary(meta));
    }
    if (M === 'DELETE') {
      await withDoc(m[1], async () => { await loadMeta(m[1]); await fsp.rm(dirOf(m[1]), { recursive: true, force: true }); });
      return json(res, 200, { ok: true });
    }
  }
  if ((m = /^\/api\/admin\/docs\/([\w-]+)\/slots$/.exec(p)) && M === 'PUT') {
    const b = await readJson(req, 200 * 1024), slots = cleanSlots(b.slots);
    if (!slots) throw fail(400, 'Cases illisibles.');
    const meta = await withDoc(m[1], async () => {
      const x = await loadMeta(m[1]);
      const oldName = new Map((x.slots || []).map(o => [o.id, o.name.toLowerCase()]));
      for (const sg of x.signatures) {         // une signature déjà reçue suit son nom
        const nm = sg.slotId ? oldName.get(sg.slotId) : null;
        const ns = nm ? slots.find(o => o.name.toLowerCase() === nm) : null;
        sg.slotId = ns ? ns.id : null;
      }
      x.slots = slots; x.analyzed = true; await saveMeta(x); return x;
    });
    return json(res, 200, meta);
  }
  if ((m = /^\/api\/admin\/docs\/([\w-]+)\/signatures\/([\w-]+)$/.exec(p))) {
    if (M === 'PATCH') {
      const b = await readJson(req, 4096), place = cleanPlace(b.place);
      if (place === undefined) throw fail(400, 'Position illisible.');
      await withDoc(m[1], async () => {
        const meta = await loadMeta(m[1]); const s = meta.signatures.find(x => x.id === m[2]);
        if (!s) throw fail(404, 'Signature introuvable.');
        s.place = place; await saveMeta(meta);
      });
      return json(res, 200, { ok: true });
    }
    if (M === 'DELETE') {
      await withDoc(m[1], async () => {
        const meta = await loadMeta(m[1]);
        meta.signatures = meta.signatures.filter(x => x.id !== m[2]); await saveMeta(meta);
      });
      return json(res, 200, { ok: true });
    }
  }
  throw fail(404, 'Adresse inconnue.');
}

http.createServer((req, res) => {
  route(req, res).catch(e => {
    if (!e.http) console.error(e);
    if (res.headersSent) return res.end();
    json(res, e.http || 500, { error: e.http ? e.message : 'Erreur du serveur.' });
  });
}).listen(PORT, () => console.log('Signez ici écoute sur le port ' + PORT + ' — données dans ' + DATA));
