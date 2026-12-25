"use strict";
/* Signez ici — une seule page, deux modes :
   /s/<id>  → le signataire lit, signe et envoie
   /        → l'administrateur dépose un PDF, envoie le lien, récupère le PDF signé */
const $ = id => document.getElementById(id);
const SVGNS = "http://www.w3.org/2000/svg";
const SIG_W = 1000, SIG_H = 400, INK = "#2b2f33";
const APP_VERSION = "v14 · plusieurs documents";
const MODE_LABEL = { sign: "à signer", paraphe: "à parapher", both: "à parapher et à signer" };
const inkOf = s => s.strokes || s.initials || [];
const verbOf = s => s.strokes && s.initials ? "Paraphé et signé" : s.initials ? "Paraphé" : "Signé";
pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.js";

function show(el, on) { el.hidden = !on; }
function setMsg(el, text, kind) { el.textContent = text; el.className = "msg" + (kind ? " " + kind : ""); show(el, !!text); }
function fmtDate(t) { try { return new Date(t).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" }); } catch (e) { return ""; } }
function view(name) { for (const v of ["client", "login", "list", "doc"]) show($("v-" + v), v === name); window.scrollTo(0, 0); }
function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }

let token = store("signezici:token") || "";
async function api(path, opt) {
  opt = opt || {};
  const headers = Object.assign({}, opt.headers);
  if (opt.admin) headers.Authorization = "Bearer " + token;
  let body = opt.body;
  if (body !== undefined && !opt.raw) { headers["Content-Type"] = "application/json"; body = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, { method: opt.method || "GET", headers, body }); }
  catch (e) { const err = new Error("Pas de connexion. Vérifiez le réseau puis réessayez."); err.status = 0; throw err; }
  let data = null; try { data = await r.json(); } catch (e) {}
  if (!r.ok) {
    const err = new Error((data && data.error) || "Erreur " + r.status + "."); err.status = r.status;
    if (r.status === 401 && opt.admin) { token = ""; store("signezici:token", null); stopPoll(); $("subtitle").textContent = "Espace administrateur"; view("login"); }
    throw err;
  }
  return data;
}
async function fetchPdf(id) {
  const r = await fetch("/api/docs/" + id + "/pdf");
  if (!r.ok) throw new Error("pdf");
  return new Uint8Array(await r.arrayBuffer());
}

/* ---------- affichage d'un PDF ---------- */
// Cadre la visionneuse sur une page entière : hauteur du cadre = une page, chaque page tient dedans.
function layoutPages(container) {
  const pages = container._pages || [], cw = container.clientWidth;
  if (!cw || !pages.length) return;
  const H = Math.min(cw / pages[0].ratio, window.innerHeight * 0.78);
  container.style.height = Math.round(H) + "px";
  for (const p of pages) p.el.style.width = Math.floor(Math.min(cw, H * p.ratio)) + "px";
  container.classList.toggle("chain", pages.length > 1);
  chainScroll(container); updateLock(container);
}
// Tant que le cadre du document est coupé par le bord de l'écran, on ne peut pas faire défiler ses pages :
// le premier geste dessus ramène d'abord le cadre en entier à l'écran.
function cutBy(c) {                               // de combien le cadre dépasse (négatif : en haut, positif : en bas)
  const r = c.getBoundingClientRect(), vh = window.innerHeight;
  return r.top < -2 ? r.top - 12 : r.bottom > vh + 2 ? r.bottom - vh + 12 : 0;
}
function updateLock(c) { c.classList.toggle("locked", c.classList.contains("chain") && cutBy(c) !== 0); }
function reveal(c) { const d = cutBy(c); if (d) window.scrollBy({ top: d, behavior: "smooth" }); }
for (const ev of ["scroll", "resize"]) addEventListener(ev, () => { for (const id of ["c-pages", "d-pages"]) updateLock($(id)); }, { passive: true });
// En bout de document, le défilement de l'application se fait en deux temps : il faut relever le doigt,
// puis glisser de nouveau. Un geste qui amène à la dernière page ne fait donc jamais défiler l'application.
function chainScroll(c) {
  if (c._chain) return; c._chain = true;
  let y = 0, v = 0, t = 0, raf = 0, bottom0 = false, top0 = false, lastWheel = 0, wheelOk = false;
  const live = () => c.classList.contains("chain") && c.scrollHeight > c.clientHeight + 2;
  const atEnd = down => down ? c.scrollTop + c.clientHeight >= c.scrollHeight - 2 : c.scrollTop <= 1;
  c.addEventListener("touchstart", e => {
    cancelAnimationFrame(raf); y = e.touches[0].clientY; v = 0; t = e.timeStamp;
    if (c.classList.contains("locked")) { bottom0 = top0 = false; reveal(c); return; }   // cadre coupé : ce geste le ramène à l'écran, rien d'autre
    bottom0 = atEnd(true); top0 = atEnd(false);       // où en était le document quand le doigt s'est posé
  }, { passive: true });
  c.addEventListener("touchmove", e => {
    const ny = e.touches[0].clientY, d = y - ny, dt = Math.max(1, e.timeStamp - t);
    y = ny; t = e.timeStamp;
    if (live() && d && (d > 0 ? bottom0 : top0) && atEnd(d > 0)) { window.scrollBy(0, d); v = d / dt; } else v = 0;
  }, { passive: true });
  c.addEventListener("touchend", () => {            // petit élan après le lâcher
    const step = () => { if (Math.abs(v) < 0.03) return; window.scrollBy(0, v * 16); v *= 0.93; raf = requestAnimationFrame(step); };
    step();
  }, { passive: true });
  c.addEventListener("wheel", e => {                // à la molette : même règle, après une courte pause
    if (c.classList.contains("locked")) { e.preventDefault(); reveal(c); lastWheel = e.timeStamp; wheelOk = false; return; }
    const now = e.timeStamp, end = live() && e.deltaY && atEnd(e.deltaY > 0);
    if (!end) wheelOk = false; else if (now - lastWheel > 300) wheelOk = true;
    lastWheel = now;
    if (end && wheelOk) window.scrollBy(0, e.deltaY);
  }, { passive: false });
}
function showPage(container, index) {            // amène une page dans le cadre
  const p = (container._pages || [])[index]; if (p) container.scrollTo({ top: p.el.parentNode.offsetTop - container.offsetTop, behavior: "smooth" });
}
async function renderPdf(bytes, container, onTap) {
  container.textContent = ""; container.classList.add("paged"); container.scrollTop = 0;
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const pages = []; container._pages = pages;
  const cssW = Math.min(container.clientWidth || 600, 900);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: Math.min((cssW * dpr) / base.width, 2.5) });
    const wrap = document.createElement("div"); wrap.className = "page";
    const cv = document.createElement("canvas");
    cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
    wrap.appendChild(cv);
    const num = document.createElement("span"); num.className = "num"; num.textContent = i + " / " + pdf.numPages;
    wrap.appendChild(num);
    const slot = document.createElement("div"); slot.className = "slot"; slot.appendChild(wrap);
    container.appendChild(slot);
    const idx = i - 1;
    if (onTap) wrap.addEventListener("click", ev => {
      const r = wrap.getBoundingClientRect();
      onTap(idx, (ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height);
    });
    pages.push({ el: wrap, ratio: base.width / base.height, wPt: base.width, hPt: base.height });
    layoutPages(container);
    await page.render({ canvasContext: cv.getContext("2d"), viewport: vp }).promise;
  }
  return pages;
}
function sigSvg(strokes) {
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("viewBox", "0 0 " + SIG_W + " " + SIG_H);
  for (const s of strokes) {
    const pl = document.createElementNS(SVGNS, "polyline");
    const pts = [];
    for (let i = 0; i + 1 < s.length; i += 2) pts.push((+s[i] || 0) + "," + (+s[i + 1] || 0));
    if (pts.length === 1) pts.push(pts[0]);
    pl.setAttribute("points", pts.join(" "));
    pl.setAttribute("fill", "none"); pl.setAttribute("stroke", INK); pl.setAttribute("stroke-width", "8");
    pl.setAttribute("stroke-linecap", "round"); pl.setAttribute("stroke-linejoin", "round");
    svg.appendChild(pl);
  }
  return svg;
}

function frDate(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ""); return m ? m[3] + "/" + m[2] + "/" + m[1] : ""; }
// Ajuste une signature dans une case de cw × ch points : fonction de placement + épaisseur du trait.
function fitSig(strokes, cw, ch) {
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const s of strokes) for (let i = 0; i + 1 < s.length; i += 2) { x0 = Math.min(x0, s[i]); x1 = Math.max(x1, s[i]); y0 = Math.min(y0, s[i + 1]); y1 = Math.max(y1, s[i + 1]); }
  const bw = Math.max(x1 - x0, 40), bh = Math.max(y1 - y0, 40), pad = Math.min(3, ch * 0.12);
  const k = Math.min((cw - 2 * pad) / bw, (ch - 2 * pad) / bh);
  const ox = (cw - (x1 - x0) * k) / 2 - x0 * k, oy = (ch - (y1 - y0) * k) / 2 - y0 * k;
  return { map: (x, y) => ({ x: ox + x * k, y: oy + y * k }), thick: Math.max(0.5, Math.min(1.5, 8 * k)) };
}
function dateSize(ch) { return Math.min(9, ch * 0.5); }
function cellSvg(w, h) {
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("viewBox", "0 0 " + w + " " + h); svg.setAttribute("preserveAspectRatio", "none");
  return svg;
}
function sigCellSvg(strokes, w, h) {
  const svg = cellSvg(w, h), f = fitSig(strokes, w, h);
  for (const s of strokes) {
    const pts = [];
    for (let i = 0; i + 1 < s.length; i += 2) { const q = f.map(s[i], s[i + 1]); pts.push(q.x.toFixed(2) + "," + q.y.toFixed(2)); }
    if (pts.length === 1) pts.push(pts[0]);
    const pl = document.createElementNS(SVGNS, "polyline");
    pl.setAttribute("points", pts.join(" ")); pl.setAttribute("fill", "none"); pl.setAttribute("stroke", INK);
    pl.setAttribute("stroke-width", String(f.thick)); pl.setAttribute("stroke-linecap", "round"); pl.setAttribute("stroke-linejoin", "round");
    svg.appendChild(pl);
  }
  return svg;
}
function dateCellSvg(text, w, h) {
  const svg = cellSvg(w, h), t = document.createElementNS(SVGNS, "text"), size = dateSize(h);
  t.setAttribute("x", String(w / 2)); t.setAttribute("y", String(h / 2 + size * 0.35));
  t.setAttribute("text-anchor", "middle"); t.setAttribute("font-size", String(size));
  t.setAttribute("font-family", "Helvetica, Arial, sans-serif"); t.setAttribute("fill", INK);
  t.textContent = text; svg.appendChild(t);
  return svg;
}
function textSvg(text, w, h, size) {             // petit texte aligné à gauche (nom sous une signature)
  const svg = cellSvg(w, h), t = document.createElementNS(SVGNS, "text");
  t.setAttribute("x", "0"); t.setAttribute("y", String(size)); t.setAttribute("font-size", String(size));
  t.setAttribute("font-family", "Helvetica, Arial, sans-serif"); t.setAttribute("fill", INK);
  t.textContent = text; svg.appendChild(t);
  return svg;
}
function addCell(pg, r, cls, child) {
  const d = document.createElement("div"); d.className = "cell" + (cls ? " " + cls : "");
  d.style.left = r.u * 100 + "%"; d.style.top = r.v * 100 + "%"; d.style.width = r.w * 100 + "%"; d.style.height = r.h * 100 + "%";
  if (child) d.appendChild(child);
  pg.el.appendChild(d);
}
function clearCells(pages) { for (const pg of pages) pg.el.querySelectorAll(".cell").forEach(n => n.remove()); }

/* ---------- reconnaissance des cases d'un tableau d'émargement ----------
   On cherche une ligne d'en-têtes contenant « signature » et une colonne de noms (« salarié », « nom »…),
   puis on lit le quadrillage du tableau sur l'image de la page pour trouver, ligne par ligne,
   le nom de la personne, sa case signature et sa case date. */
const norm = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const RE_SIG = /(signature|emargement|signez ici|visa)/, RE_DATE = /^date\b/;
const RE_NAME = /(salarie|nom|prenom|collaborat|employe|participant|stagiaire|beneficiaire|personne|agent|membre)/;
const RS = 3;                                   // échelle de lecture de l'image de la page
function pageItems(page) {                      // textes de la page, en points, origine en haut à gauche
  const vp1 = page.getViewport({ scale: 1 });
  return page.getTextContent().then(tc => tc.items.filter(i => i.str && i.str.trim()).map(i => {
    const t = pdfjsLib.Util.transform(vp1.transform, i.transform), h = Math.hypot(t[2], t[3]) || i.height || 10;
    return { s: i.str.trim(), n: norm(i.str), y: t[5], h, cx: t[4] + i.width / 2, cy: t[5] - h * 0.35, x: t[4] };
  }));
}
async function rasterize(page) {                // image de la page : dark(x, y) dit si un pixel est sombre (trait, texte, fond gris foncé)
  const vp = page.getViewport({ scale: RS }), cv = document.createElement("canvas");
  const W = cv.width = Math.round(vp.width), H = cv.height = Math.round(vp.height);
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const px = ctx.getImageData(0, 0, W, H).data;
  return { W, H, dark: (x, y) => { const i = (y * W + x) * 4; return px[i] * 0.3 + px[i + 1] * 0.59 + px[i + 2] * 0.11 < 190; } };
}
async function analyzePdf(bytes) {
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const slots = [], S = RS;
  for (let n = 1; n <= pdf.numPages && n <= 40; n++) {
    const page = await pdf.getPage(n);
    const items = await pageItems(page);
    let head = null;
    for (const it of items) {
      if (!RE_SIG.test(it.n) || it.n.length > 40) continue;
      const line = items.filter(o => o !== it && Math.abs(o.y - it.y) < Math.max(it.h, o.h) * 0.8);
      const names = line.filter(o => RE_NAME.test(o.n) && o.n.length <= 40 && !RE_SIG.test(o.n));
      if (!names.length) continue;
      head = { sig: it, names, date: line.find(o => RE_DATE.test(o.n) && o.n.length <= 25) || null };
      break;
    }
    if (!head) continue;

    const R = await rasterize(page), W = R.W, H = R.H, dark = R.dark;

    // traits horizontaux : rangées de pixels portant un long trait sombre passant sous l'en-tête « signature »
    const sx = Math.round(head.sig.cx * S), bands = [];
    for (let y = 0; y < H; y++) {
      let best = 0, bs = 0, run = 0, hit = false, a = 0, b = 0;
      for (let x = 0; x <= W; x++) {
        if (x < W && dark(x, y)) { if (!run) bs = x; run++; }
        else if (run) { if (run > W * 0.2 && bs <= sx + 60 && bs + run >= sx - 60 && run > best) { best = run; a = bs; b = bs + run; hit = true; } run = 0; }
      }
      if (!hit) continue;
      const last = bands[bands.length - 1];
      if (last && y - last.y1 <= 1) { last.y1 = y; last.x0 = Math.min(last.x0, a); last.x1 = Math.max(last.x1, b); }
      else bands.push({ y0: y, y1: y, x0: a, x1: b });
    }
    const hy = head.sig.y * S;
    const start = bands.findIndex(b => b.y1 > hy - 2);
    if (start < 0 || start >= bands.length - 1) continue;
    const yA = bands[start].y1 + 1, yB = bands[bands.length - 1].y0;
    const X0 = Math.min.apply(null, bands.slice(start).map(b => b.x0)), X1 = Math.max.apply(null, bands.slice(start).map(b => b.x1));

    // traits verticaux : colonnes de pixels sombres sur presque toute la hauteur du tableau
    const vls = [];
    for (let x = Math.max(0, X0 - 2); x < Math.min(W, X1 + 2); x++) {
      let c = 0; for (let y = yA; y < yB; y++) if (dark(x, y)) c++;
      if (c < (yB - yA) * 0.85) continue;
      const last = vls[vls.length - 1];
      if (last && x - last.x1 <= 1) last.x1 = x; else vls.push({ x0: x, x1: x });
    }
    const colOf = cx => { for (let i = 0; i + 1 < vls.length; i++) if (vls[i].x1 < cx * S && cx * S < vls[i + 1].x0) return [vls[i].x1 + 1, vls[i + 1].x0 - 1]; return null; };
    const sigCol = colOf(head.sig.cx), dateCol = head.date ? colOf(head.date.cx) : null;
    const nameCols = head.names.map(o => colOf(o.cx)).filter(Boolean);
    if (!sigCol || !nameCols.length) continue;
    const rect = (col, r0, r1) => ({ u: (col[0] + 2) / W, v: (r0 + 2) / H, w: (col[1] - col[0] - 4) / W, h: (r1 - r0 - 4) / H });
    for (let k = start; k + 1 < bands.length; k++) {
      const r0 = bands[k].y1 + 1, r1 = bands[k + 1].y0 - 1;
      if (r1 - r0 < 8 * S || r1 - r0 > 200 * S) continue;
      const name = items.filter(o => o.cy * S > r0 && o.cy * S < r1 && nameCols.some(c => o.cx * S > c[0] && o.cx * S < c[1]))
        .sort((a, b) => a.x - b.x).map(o => o.s).join(" ").trim();
      if (name.length < 2) continue;
      slots.push({ name, page: n - 1, sig: rect(sigCol, r0, r1), date: dateCol ? rect(dateCol, r0, r1) : null });
    }
  }
  return slots;
}

/* =====================================================================
   MODE SIGNATAIRE
   ===================================================================== */
function makePad(cv) {                         // zone de dessin au doigt (signature ou paraphe)
  const ctx = cv.getContext("2d"), P = { strokes: [] };
  let cur = null;
  P.draw = () => {
    const k = cv.width / SIG_W;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.lineWidth = 8 * k; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = INK;
    for (const s of P.strokes) {
      ctx.beginPath(); ctx.moveTo(s[0] * k, s[1] * k);
      if (s.length === 2) ctx.lineTo(s[0] * k + 0.1, s[1] * k);
      for (let i = 2; i + 1 < s.length; i += 2) ctx.lineTo(s[i] * k, s[i + 1] * k);
      ctx.stroke();
    }
  };
  P.resize = () => {
    const r = cv.getBoundingClientRect(); if (!r.width) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    P.draw();
  };
  P.clear = () => { P.strokes = []; P.draw(); };
  P.count = () => P.strokes.reduce((n, s) => n + s.length / 2, 0);
  const point = ev => {
    const r = cv.getBoundingClientRect();
    return [Math.round(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * SIG_W),
            Math.round(Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height)) * SIG_H)];
  };
  cv.addEventListener("pointerdown", ev => { ev.preventDefault(); try { cv.setPointerCapture(ev.pointerId); } catch (e) {} cur = point(ev); P.strokes.push(cur); P.draw(); });
  cv.addEventListener("pointermove", ev => {
    if (!cur) return;
    const p = point(ev), n = cur.length;
    if (Math.hypot(p[0] - cur[n - 2], p[1] - cur[n - 1]) >= 5) { cur.push(p[0], p[1]); P.draw(); }
  });
  for (const e of ["pointerup", "pointercancel"]) cv.addEventListener(e, () => { cur = null; });
  return P;
}
const sigPad = makePad($("pad")), parPad = makePad($("pad2"));
let clientId = null, clientSlots = [], clientPages = [], clientToday = "", clientMode = "sign";
function resizePad() { sigPad.resize(); parPad.resize(); }
$("pad-clear").onclick = sigPad.clear;
$("pad2-clear").onclick = parPad.clear;
addEventListener("resize", resizePad);

function showDone(info) {
  $("c-done-text").textContent = "Merci " + info.name + ". C'est bien enregistré, le " + fmtDate(info.t) + ".";
  show($("c-sign"), false); show($("c-done"), true);
}
async function startClient(id) {
  clientId = id; view("client");
  let meta;
  try { meta = await api("/api/docs/" + id); }
  catch (e) {
    $("subtitle").textContent = "Document à signer";
    setMsg($("c-err"), e.status === 404 ? "Ce lien ne correspond à aucun document. Il a peut-être été supprimé : demandez un nouveau lien à la personne qui vous l'a envoyé." : e.message, "bad");
    return;
  }
  $("subtitle").textContent = meta.name;
  document.title = meta.name + " — Signez ici";
  show($("c-body"), true);
  clientMode = meta.mode || "sign";
  const parts = meta.parts || [];
  if (parts.length > 1) { $("c-parts").textContent = parts.length + " documents réunis : " + parts.join(" ; ") + ". Vous signez une seule fois pour l'ensemble."; show($("c-parts"), true); }
  show($("c-par-box"), clientMode !== "sign"); show($("c-sig-box"), clientMode !== "paraphe");
  $("c-title").textContent = clientMode === "both" ? "Paraphez et signez" : clientMode === "paraphe" ? "Paraphez" : "Signez";
  $("c-send").textContent = sendLabel();
  const already = store("signezici:signed:" + id);
  if (meta.closed) { show($("c-sign"), false); setMsg($("c-err"), "Ce document n'est plus ouvert à la signature.", "warn"); }
  else if (already && already.name) showDone(already);
  else { $("c-name").value = store("signezici:name") || ""; resizePad(); }
  clientSlots = meta.slots || []; clientToday = meta.today || "";
  if (clientSlots.length) {
    show($("c-who"), true); show($("c-free"), false);
    const sel = $("c-slot"); sel.textContent = "";
    const first = document.createElement("option"); first.value = ""; first.textContent = "Choisissez votre nom…"; sel.appendChild(first);
    for (const sl of clientSlots) { const o = document.createElement("option"); o.value = sl.id; o.textContent = sl.name + (sl.signed ? " (déjà signé)" : ""); sel.appendChild(o); }
    const mine = store("signezici:slot:" + id); if (mine && clientSlots.some(x => x.id === mine)) sel.value = mine;
    if (clientSlots.some(x => x.date)) { show($("c-date-box"), true); $("c-date-text").textContent = "Date inscrite automatiquement : " + frDate(clientToday) + "."; }
  }
  try { clientPages = await renderPdf(await fetchPdf(id), $("c-pages")); show($("c-load"), false); highlightMine(); }
  catch (e) { setMsg($("c-load"), "Le document ne s'affiche pas. Rechargez la page ; si le problème continue, prévenez l'expéditeur.", "bad"); }
}
function sendLabel() { return clientMode === "both" ? "Parapher, signer et envoyer" : clientMode === "paraphe" ? "Parapher et envoyer" : "Signer et envoyer"; }
function highlightMine() {          // montre au signataire sa ligne dans le document
  clearCells(clientPages);
  const sl = clientSlots.find(x => x.id === $("c-slot").value); if (!sl) return;
  const pg = clientPages[sl.page]; if (!pg) return;
  addCell(pg, sl.sig, "me");
  if (sl.date) addCell(pg, sl.date, "me", dateCellSvg(frDate(clientToday), sl.date.w * pg.wPt, sl.date.h * pg.hPt));
}
$("c-slot").addEventListener("change", () => {
  store("signezici:slot:" + clientId, $("c-slot").value || null); highlightMine();
  const sl = clientSlots.find(x => x.id === $("c-slot").value); if (sl) showPage($("c-pages"), sl.page);
});
$("c-send").onclick = async () => {
  const useSlots = clientSlots.length > 0;
  const name = $("c-name").value.trim(), slotId = $("c-slot").value;
  setMsg($("c-send-err"), "");
  if (useSlots && !slotId) { setMsg($("c-send-err"), "Choisissez votre nom dans la liste.", "bad"); $("c-slot").focus(); return; }
  if (!useSlots && !name) { setMsg($("c-send-err"), "Écrivez votre prénom et votre nom.", "bad"); $("c-name").focus(); return; }
  if (clientMode !== "sign" && parPad.count() < 6) { setMsg($("c-send-err"), "Tracez votre paraphe (vos initiales) dans le premier cadre blanc.", "bad"); return; }
  if (clientMode !== "paraphe" && sigPad.count() < 6) { setMsg($("c-send-err"), "Signez dans le cadre blanc.", "bad"); return; }
  const ink = { strokes: clientMode !== "paraphe" ? sigPad.strokes : undefined, initials: clientMode !== "sign" ? parPad.strokes : undefined };
  const btn = $("c-send"); btn.disabled = true; btn.textContent = "Envoi…";
  try {
    const r = await api("/api/docs/" + clientId + "/sign", { method: "POST", body: Object.assign(useSlots ? { slotId } : { name }, ink) });
    const info = { name: r.name, t: r.t };
    store("signezici:signed:" + clientId, info); if (!useSlots) store("signezici:name", r.name);
    showDone(info); $("c-done").scrollIntoView({ block: "center" });
  } catch (e) { setMsg($("c-send-err"), e.message, "bad"); }
  btn.disabled = false; btn.textContent = sendLabel();
};
$("c-again").onclick = () => { sigPad.strokes = []; parPad.strokes = []; show($("c-done"), false); show($("c-sign"), true); $("c-name").value = store("signezici:name") || ""; resizePad(); };

/* =====================================================================
   MODE ADMINISTRATEUR
   ===================================================================== */
let doc = null;        // méta complète du document ouvert
let docBytes = null, docPages = [], armedId = null, pollTimer = null;
function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

$("l-go").onclick = login;
$("l-pass").addEventListener("keydown", e => { if (e.key === "Enter") login(); });
async function login() {
  setMsg($("l-err"), "");
  try {
    const r = await api("/api/login", { method: "POST", body: { password: $("l-pass").value } });
    token = r.token; store("signezici:token", token); $("l-pass").value = "";
    openList();
  } catch (e) { setMsg($("l-err"), e.message, "bad"); }
}
$("logout").onclick = () => { token = ""; store("signezici:token", null); view("login"); };

async function openList() {
  stopPoll(); doc = null; docBytes = null; manual = null; show($("manual-box"), false);
  $("subtitle").textContent = "Espace administrateur"; document.title = "Signez ici";
  history.replaceState(null, "", "/");
  view("list");
  let data; try { data = await api("/api/admin/docs", { admin: true }); } catch (e) { return; }
  const ul = $("docs"); ul.textContent = "";
  show($("list-empty"), data.docs.length === 0);
  for (const d of data.docs) {
    const li = document.createElement("li"), b = document.createElement("button"); b.type = "button";
    const n = document.createElement("b"); n.textContent = d.name;
    const s = document.createElement("small");
    s.textContent = "Déposé le " + fmtDate(d.createdAt) + " · " + d.count + (d.count > 1 ? " signatures" : " signature") + " · " + MODE_LABEL[d.mode || "sign"] + (d.closed ? " · clos" : "");
    b.append(n, s); b.onclick = () => openDoc(d.id);
    li.appendChild(b); ul.appendChild(li);
  }
}
async function uploadPdf(body, name, mode, parPages, parts) {
  const headers = { "Content-Type": "application/pdf", "X-Filename": encodeURIComponent(name), "X-Mode": mode };
  if (parPages) headers["X-Par-Pages"] = String(parPages);
  if (parts) headers["X-Parts"] = encodeURIComponent(JSON.stringify(parts));
  return api("/api/admin/docs", { method: "POST", admin: true, raw: true, body, headers });
}
$("up-mode").addEventListener("change", () => { const m = $("up-mode").value === "merge"; show($("up-merge"), m); show($("up-single"), !m); setMsg($("up-msg"), ""); });
// Un PDF : envoi direct. Plusieurs PDF : on les range dans une liste, puis on les réunit en un seul avant l'envoi.
let upFiles = [];
function upRender() {
  const ul = $("up-list"); ul.textContent = "";
  upFiles.forEach((f, k) => {
    const li = document.createElement("li"), nm = document.createElement("span"); nm.className = "nm"; nm.textContent = (k + 1) + ". " + f.name;
    const up = document.createElement("button"); up.type = "button"; up.className = "btn small"; up.textContent = "Monter"; up.disabled = k === 0;
    up.onclick = () => { upFiles.splice(k - 1, 0, upFiles.splice(k, 1)[0]); upRender(); };
    const rm = document.createElement("button"); rm.type = "button"; rm.className = "btn small"; rm.textContent = "Retirer";
    rm.onclick = () => { upFiles.splice(k, 1); upRender(); };
    li.append(nm, up, rm); ul.appendChild(li);
  });
  const n = upFiles.length;
  $("up-label").textContent = n ? "Ajouter un PDF" : "Choisir un ou plusieurs PDF";
  $("up-pick").classList.toggle("primary", n === 0);
  show($("up-many-go"), n > 0);
  $("up-many-go").disabled = n < 2;
  $("up-many-go").textContent = n < 2 ? "Ajoutez au moins un autre PDF" : "Réunir les " + n + " documents et créer le lien";
}
async function mergeFiles(files) {                // réunit des PDF dans l'ordre donné
  const L = PDFLib, out = await L.PDFDocument.create(), parts = [];
  for (const f of files) {
    const d = await L.PDFDocument.load(await f.arrayBuffer());
    for (const p of await out.copyPages(d, d.getPageIndices())) out.addPage(p);
    parts.push({ name: f.name.replace(/\.pdf$/i, ""), pages: d.getPageCount() });
  }
  return { bytes: await out.save(), parts };
}
$("up-file").addEventListener("change", async e => {
  const picked = Array.from(e.target.files); e.target.value = "";
  if (!picked.length) return;
  if (picked.length > 1 || upFiles.length) { upFiles = upFiles.concat(picked).slice(0, 30); setMsg($("up-msg"), ""); upRender(); return; }
  const f = picked[0];
  setMsg($("up-msg"), "Envoi de « " + f.name + " »…");
  try {
    const d = await uploadPdf(f, f.name, $("up-mode").value);
    setMsg($("up-msg"), "");
    openDoc(d.id);
  } catch (err) { setMsg($("up-msg"), err.message, "bad"); }
});
$("up-many-go").onclick = async () => {
  if (upFiles.length < 2) return;
  const btn = $("up-many-go"); btn.disabled = true;
  setMsg($("up-msg"), "Réunion des " + upFiles.length + " documents…");
  let m;
  try { m = await mergeFiles(upFiles); }
  catch (err) { setMsg($("up-msg"), "Impossible de réunir ces fichiers : l'un d'eux n'est pas un PDF lisible, ou il est protégé par mot de passe.", "bad"); btn.disabled = false; return; }
  try {
    setMsg($("up-msg"), "Envoi du document réuni…");
    const name = m.parts[0].name + (m.parts.length === 2 ? " + " + m.parts[1].name : " + " + (m.parts.length - 1) + " autres") + ".pdf";
    const d = await uploadPdf(new Blob([m.bytes], { type: "application/pdf" }), name, $("up-mode").value, 0, m.parts);
    setMsg($("up-msg"), ""); upFiles = []; upRender();
    openDoc(d.id);
  } catch (err) { setMsg($("up-msg"), err.message, "bad"); btn.disabled = false; }
};
// Deux documents : le PDF à parapher puis le PDF à signer sont réunis ici, dans le navigateur, avant l'envoi.
function mergeReady() {
  const a = $("up-a").files[0], b = $("up-b").files[0];
  $("up-a-label").textContent = a ? "1. À parapher : " + a.name : "1. Choisir le PDF à parapher";
  $("up-b-label").textContent = b ? "2. À signer : " + b.name : "2. Choisir le PDF à signer";
  $("up-merge-go").disabled = !(a && b);
}
$("up-a").addEventListener("change", mergeReady);
$("up-b").addEventListener("change", mergeReady);
$("up-merge-go").onclick = async () => {
  const a = $("up-a").files[0], b = $("up-b").files[0]; if (!a || !b) return;
  const btn = $("up-merge-go"); btn.disabled = true;
  setMsg($("up-msg"), "Réunion des deux documents…");
  let bytes, n1;
  try {
    const L = PDFLib, out = await L.PDFDocument.create();
    const da = await L.PDFDocument.load(await a.arrayBuffer()), db = await L.PDFDocument.load(await b.arrayBuffer());
    for (const p of await out.copyPages(da, da.getPageIndices())) out.addPage(p);
    for (const p of await out.copyPages(db, db.getPageIndices())) out.addPage(p);
    n1 = da.getPageCount(); bytes = await out.save();
  } catch (err) { setMsg($("up-msg"), "Impossible de réunir ces deux fichiers : l'un d'eux n'est pas un PDF lisible, ou il est protégé par mot de passe.", "bad"); btn.disabled = false; return; }
  try {
    const base = n => n.replace(/\.pdf$/i, "");
    setMsg($("up-msg"), "Envoi du document réuni…");
    const d = await uploadPdf(new Blob([bytes], { type: "application/pdf" }), base(a.name) + " + " + base(b.name) + ".pdf", "both", n1);
    setMsg($("up-msg"), ""); $("up-a").value = ""; $("up-b").value = ""; mergeReady();
    openDoc(d.id);
  } catch (err) { setMsg($("up-msg"), err.message, "bad"); btn.disabled = false; }
};

const linkOf = id => location.origin + "/s/" + id;
async function openDoc(id) {
  stopPoll(); armedId = null; docBytes = null; docPages = []; manual = null; show($("manual-box"), false);
  try { doc = await api("/api/admin/docs/" + id, { admin: true }); } catch (e) { if (e.status === 404) openList(); return; }
  view("doc");
  history.replaceState(null, "", "/#" + id);
  $("subtitle").textContent = doc.name;
  $("d-name").textContent = doc.name;
  $("d-mode").value = doc.mode || "sign";
  setParInfo();
  const link = linkOf(id);
  $("d-link").value = link;
  $("d-wa").href = "https://wa.me/?text=" + encodeURIComponent("Bonjour, merci de lire et signer ce document : " + link);
  show($("d-share"), !!navigator.share);
  setMsg($("d-copy-msg"), ""); setMsg($("d-exp-msg"), "");
  $("d-pages").textContent = ""; setMsg($("d-load"), "Ouverture du document…");
  $("sig-size").value = store("signezici:size") || 26;
  renderDoc();
  pollTimer = setInterval(refreshDoc, 20000);
  try {
    docBytes = await fetchPdf(id);
    docPages = await renderPdf(docBytes, $("d-pages"), onPageTap);
    setMsg($("d-load"), "");
  } catch (e) { setMsg($("d-load"), "Le document ne s'affiche pas. Rechargez la page.", "bad"); }
  renderDoc();
  if (docBytes && doc && !doc.analyzed) await runAnalysis();
  if (doc) $("d-recap").checked = !(doc.slots && doc.slots.length) && !multi();
}
async function saveSlots(slots) {
  try { const fresh = await api("/api/admin/docs/" + doc.id + "/slots", { method: "PUT", admin: true, body: { slots } }); if (doc && fresh.id === doc.id) doc = fresh; } catch (e) {}
  if (doc) $("d-recap").checked = !(doc.slots && doc.slots.length) && !multi();
  renderDoc();
}
async function runAnalysis() {
  if (!doc || !docBytes) return;
  setMsg($("d-slots-msg"), "Recherche des cases de signature dans le document…");
  let slots = []; try { slots = await analyzePdf(docBytes); } catch (e) {}
  await saveSlots(slots);
}
$("d-reanalyze").onclick = runAnalysis;

/* ---------- cases indiquées à la main ----------
   L'administrateur touche la case Signature de la première personne, puis sa case Date.
   L'appli suit le quadrillage vers le bas pour trouver les autres lignes et propose les noms lus sur chaque ligne. */
let manual = null, rasterCache = null;
async function pageData(index) {
  if (rasterCache && rasterCache.doc === doc.id && rasterCache.index === index) return rasterCache;
  const pdf = await pdfjsLib.getDocument({ data: docBytes.slice(), isEvalSupported: false }).promise;
  const page = await pdf.getPage(index + 1);
  rasterCache = { doc: doc.id, index, R: await rasterize(page), items: await pageItems(page) };
  return rasterCache;
}
function cellAt(R, x, y) {                      // case vide autour d'un point : on avance jusqu'aux traits
  x = Math.round(x); y = Math.round(y);
  if (x < 1 || y < 1 || x >= R.W - 1 || y >= R.H - 1 || R.dark(x, y)) return null;
  const span = (cx, cy) => {
    let l = cx; while (l > 0 && !R.dark(l, cy)) l--;
    let r = cx; while (r < R.W - 1 && !R.dark(r, cy)) r++;
    let t = cy; while (t > 0 && !R.dark(cx, t)) t--;
    let b = cy; while (b < R.H - 1 && !R.dark(cx, b)) b++;
    return (l <= 0 || r >= R.W - 1 || t <= 0 || b >= R.H - 1) ? null : { x0: l + 1, x1: r - 1, y0: t + 1, y1: b - 1 };
  };
  const c = span(x, y); if (!c) return null;
  return span(Math.round((c.x0 + c.x1) / 2), Math.round((c.y0 + c.y1) / 2)) || c;
}
function rowsBelow(R, cell) {                   // mêmes cases, ligne après ligne, tant que le quadrillage continue
  const rows = [cell], xm = Math.round((cell.x0 + cell.x1) / 2), h0 = cell.y1 - cell.y0;
  let cur = cell;
  for (let k = 0; k < 300; k++) {
    let y = cur.y1 + 1; while (y < R.H - 1 && R.dark(xm, y)) y++;
    if (y >= R.H - 1) break;
    let b = y; while (b < R.H - 1 && !R.dark(xm, b)) b++;
    if (b >= R.H - 1) break;
    const h = b - 1 - y; if (h < h0 * 0.4 || h > h0 * 2.5) break;
    const ym = Math.round((y + b) / 2);
    let l = xm; while (l > 0 && !R.dark(l, ym)) l--;
    let r = xm; while (r < R.W - 1 && !R.dark(r, ym)) r++;
    if (Math.abs(l + 1 - cell.x0) > 8 || Math.abs(r - 1 - cell.x1) > 8) break;
    cur = { x0: cell.x0, x1: cell.x1, y0: y, y1: b - 1 }; rows.push(cur);
  }
  return rows;
}
const fracRect = (R, c) => ({ u: (c.x0 + 3) / R.W, v: (c.y0 + 3) / R.H, w: Math.max(4, c.x1 - c.x0 - 6) / R.W, h: Math.max(4, c.y1 - c.y0 - 6) / R.H });
function looseCell(R, x, y) { const w = R.W * 0.18, h = R.H * 0.028; return { x0: Math.max(1, x - w / 2), x1: Math.min(R.W - 2, x + w / 2), y0: Math.max(1, y - h / 2), y1: Math.min(R.H - 2, y + h / 2), loose: true }; }
function manualStart() {
  if (!docBytes) return;
  armedId = null; manual = { step: "sig" };
  show($("manual-box"), true); manualRender();
  $("manual-box").scrollIntoView({ block: "start", behavior: "smooth" });
}
function manualStop() { manual = null; show($("manual-box"), false); $("d-pages").classList.remove("picking"); renderPlacements(); }
function manualRender() {
  if (!manual) return;
  const ul = $("manual-rows"); ul.textContent = "";
  $("d-pages").classList.toggle("picking", manual.step !== "review");
  show($("manual-skip"), manual.step === "date"); show($("manual-save"), manual.step === "review");
  if (manual.step === "sig") setMsg($("manual-msg"), "Étape 1 sur 2. Dans le document ci-dessous, touchez la case Signature de la première personne.", "ok");
  else if (manual.step === "date") setMsg($("manual-msg"), "Étape 2 sur 2. Touchez maintenant la case Date de cette même personne.", "ok");
  else {
    const n = manual.rows.length;
    setMsg($("manual-msg"), n + (n > 1 ? " lignes trouvées" : " ligne trouvée") + ". Vérifiez ou corrigez les noms, retirez les lignes en trop, puis enregistrez.", "ok");
    manual.rows.forEach((row, k) => {
      const li = document.createElement("li"), inp = document.createElement("input");
      inp.type = "text"; inp.id = "mrow-" + k; inp.maxLength = 80; inp.value = row.name; inp.placeholder = "Prénom et nom";
      inp.setAttribute("aria-label", "Nom du signataire " + (k + 1));
      inp.addEventListener("input", () => { row.name = inp.value; });
      const x = document.createElement("button"); x.type = "button"; x.className = "btn small"; x.textContent = "Retirer";
      x.onclick = () => { manual.rows.splice(k, 1); manualRender(); };
      li.append(inp, x); ul.appendChild(li);
    });
  }
  renderPlacements();
}
async function manualTap(index, u, v) {
  const D = await pageData(index), R = D.R; if (!manual) return;
  const x = u * R.W, y = v * R.H;
  if (manual.step === "sig") {
    manual.page = index; manual.sig = cellAt(R, x, y) || looseCell(R, x, y); manual.step = "date";
    return manualRender();
  }
  if (manual.step === "date") {
    if (index !== manual.page) return;
    manual.date = cellAt(R, x, y) || looseCell(R, x, y);
    return manualBuild();
  }
}
async function manualBuild() {
  const D = await pageData(manual.page), R = D.R, sig = manual.sig, date = manual.date || null;
  const cells = sig.loose ? [sig] : rowsBelow(R, sig);
  manual.rows = [];
  for (const c of cells) {
    const inCol = (o, col) => col && o.cx * RS > col.x0 - 2 && o.cx * RS < col.x1 + 2;
    const name = D.items.filter(o => o.cy * RS > c.y0 && o.cy * RS < c.y1 && !inCol(o, sig) && !inCol(o, date) && !/^[\d\s./-]+$/.test(o.s))
      .sort((a, b) => a.x - b.x).map(o => o.s).join(" ").trim();
    if (!name && cells.length > 1) continue;
    const drow = date ? (c === sig ? date : { x0: date.x0, x1: date.x1, y0: c.y0, y1: c.y1 }) : null;
    manual.rows.push({ name, page: manual.page, sig: fracRect(R, c), date: drow ? fracRect(R, drow) : null });
  }
  manual.step = "review"; manualRender();
}
$("d-manual").onclick = manualStart;
$("manual-cancel").onclick = manualStop;
$("manual-skip").onclick = () => { if (manual && manual.step === "date") { manual.date = null; manualBuild(); } };
$("manual-save").onclick = async () => {
  const rows = manual.rows.map(r => ({ name: r.name.trim(), page: r.page, sig: r.sig, date: r.date })).filter(r => r.name);
  if (!rows.length) { setMsg($("manual-msg"), "Écrivez au moins un nom avant d'enregistrer.", "bad"); return; }
  const keep = (doc.slots || []).filter(sl => sl.page !== manual.page || !rows.some(r => r.name.toLowerCase() === sl.name.toLowerCase()));
  const other = keep.filter(sl => sl.page !== manual.page);
  manualStop();
  await saveSlots(other.concat(rows));
};
$("d-noslots").onclick = () => saveSlots([]);
async function refreshDoc() {
  if (!doc || armedId || manual) return;
  try { const fresh = await api("/api/admin/docs/" + doc.id, { admin: true }); if (doc && fresh.id === doc.id) { doc = fresh; renderDoc(); } } catch (e) {}
}
$("d-refresh").onclick = refreshDoc;
const multi = () => !!(doc && doc.parts && doc.parts.length > 1);
function setParInfo() {
  const n = doc && doc.mode === "both" ? doc.parPages || 0 : 0;
  let txt = n ? "Deux documents réunis : paraphe sur " + (n > 1 ? "les pages 1 à " + n : "la page 1") + ", signature sur la suite." : "";
  if (multi()) txt = doc.parts.length + " documents réunis : " + doc.parts.map(p => p.name).join(" ; ") + "." + (doc.mode !== "paraphe" ? " Chaque signature est apposée sur chacun d'eux, à la fin du document." : "");
  $("d-par-info").textContent = txt;
  show($("d-par-info"), !!txt);
}
// Plusieurs documents réunis : la signature unique de chaque personne est reportée à la fin de chaque document,
// sauf sur celui où elle a déjà sa case (tableau reconnu) ou un emplacement choisi à la main.
function signRects(wPt, hPt, n) {
  const W = 120, H = 44, G = 8, M = 24, per = Math.max(1, Math.floor((wPt - 2 * M + G) / (W + G))), out = [];
  for (let i = 0; i < n; i++) { const row = Math.floor(i / per), col = i % per; out.push({ x: M + col * (W + G), y: hPt - 56 - H - row * (H + 16), w: W, h: H }); }
  return out;
}
function autoSignPlan() {
  if (!multi() || !docPages.length) return [];
  const slots = doc.slots || [], plan = [];
  let start = 0;
  for (const part of doc.parts) {
    const end = start + part.pages - 1, pg = docPages[end];
    const inPart = p => p >= start && p <= end;
    const need = doc.signatures.filter(s => {
      if (!s.strokes) return false;
      if (s.place) return !inPart(s.place.page);
      const sl = s.slotId ? slots.find(x => x.id === s.slotId) : null;
      return !(sl && inPart(sl.page));
    });
    if (pg) signRects(pg.wPt, pg.hPt, need.length).forEach((r, i) => plan.push({ page: end, s: need[i], r }));
    start = end + 1;
  }
  return plan;
}
const parOn = i => !(doc.mode === "both" && doc.parPages > 0 && i >= doc.parPages);   // cette page reçoit-elle les paraphes ?
$("d-mode").addEventListener("change", async () => {
  try { const r = await api("/api/admin/docs/" + doc.id, { method: "PATCH", admin: true, body: { mode: $("d-mode").value } }); doc.mode = r.mode; setParInfo(); renderDoc(); } catch (e) {}
});
$("d-back").onclick = openList;
$("d-copy").onclick = async () => {
  const inp = $("d-link"); let ok = false;
  try { await navigator.clipboard.writeText(inp.value); ok = true; }
  catch (e) { inp.focus(); inp.select(); try { ok = document.execCommand("copy"); } catch (e2) {} }
  setMsg($("d-copy-msg"), ok ? "Lien copié. Collez-le dans un message à vos collaborateurs." : "Le lien est sélectionné : copiez-le à la main.", ok ? "ok" : "warn");
};
$("d-share").onclick = () => { navigator.share({ title: doc.name, text: "Merci de lire et signer ce document :", url: linkOf(doc.id) }).catch(() => {}); };
$("d-close").onclick = async () => {
  try { const r = await api("/api/admin/docs/" + doc.id, { method: "PATCH", admin: true, body: { closed: !doc.closed } }); doc.closed = r.closed; renderDoc(); } catch (e) {}
};
let delArmed = false;
$("d-delete").onclick = async () => {
  const b = $("d-delete");
  if (!delArmed) { delArmed = true; b.textContent = "Confirmer : supprimer le document et ses signatures"; setTimeout(() => { delArmed = false; b.textContent = "Supprimer ce document"; }, 5000); return; }
  delArmed = false; b.textContent = "Supprimer ce document";
  try { await api("/api/admin/docs/" + doc.id, { method: "DELETE", admin: true }); openList(); } catch (e) {}
};

function sizeFrac() { return (+$("sig-size").value || 26) / 100; }
function boxFor(s, pg) {
  const w = sizeFrac(), h = w * (SIG_H / SIG_W) * pg.ratio;
  return { u: Math.max(0, Math.min(1 - w, s.place.u)), v: Math.max(0, Math.min(1 - h, s.place.v)), w, h };
}
async function setPlace(s, place) {
  s.place = place; renderDoc();
  try { await api("/api/admin/docs/" + doc.id + "/signatures/" + s.id, { method: "PATCH", admin: true, body: { place } }); } catch (e) {}
}
function onPageTap(page, u, v) {
  if (manual) { if (manual.step !== "review") manualTap(page, u, v); return; }
  const s = doc && doc.signatures.find(x => x.id === armedId); if (!s) return;
  const w = sizeFrac(), h = w * (SIG_H / SIG_W) * docPages[page].ratio;
  armedId = null; setPlace(s, { page, u: u - w / 2, v: v - h / 2 });
}
$("sig-size").addEventListener("input", () => { store("signezici:size", +$("sig-size").value); renderPlacements(); });

function signerRow(s, title, sub, pillKind, pillText) {
  const li = document.createElement("li");
  const th = document.createElement("div"); th.className = "thumb"; if (s) th.appendChild(sigSvg(inkOf(s)));
  const who = document.createElement("div"); who.className = "who";
  const b = document.createElement("b"); b.textContent = title;
  const sm = document.createElement("small"); sm.textContent = sub;
  who.append(b, sm);
  if (pillText) { const p = document.createElement("span"); p.className = "pill " + pillKind; p.textContent = pillText; who.appendChild(p); }
  const acts = document.createElement("div"); acts.className = "acts";
  li.append(th, who, acts);
  return { li, acts };
}
function removeButton(s) {
  const d = document.createElement("button"); d.type = "button"; d.className = "btn small"; d.textContent = "Retirer la signature";
  let armed = false;
  d.onclick = async () => {
    if (!armed) { armed = true; d.textContent = "Confirmer le retrait"; return; }
    try { await api("/api/admin/docs/" + doc.id + "/signatures/" + s.id, { method: "DELETE", admin: true }); doc.signatures = doc.signatures.filter(x => x !== s); if (armedId === s.id) armedId = null; renderDoc(); } catch (e) {}
  };
  return d;
}
function renderDoc() {
  if (!doc) return;
  const ul = $("signers"); ul.textContent = "";
  const slots = doc.slots || [], n = doc.signatures.length;
  for (const sl of slots) {                                   // signataires désignés par le document
    const s = doc.signatures.find(x => x.slotId === sl.id);
    const row = signerRow(s, sl.name, s ? verbOf(s) + " le " + fmtDate(s.t) + (s.date ? " · date inscrite : " + frDate(s.date) : "") : "En attente", s ? "ok" : "wait", s ? verbOf(s) : "En attente");
    if (s) row.acts.appendChild(removeButton(s));
    ul.appendChild(row.li);
  }
  for (const s of doc.signatures) {                           // signatures libres
    if (s.slotId && slots.some(x => x.id === s.slotId)) continue;
    const row = signerRow(s, s.name, verbOf(s) + " le " + fmtDate(s.t));
    if (docPages.length && s.strokes) {
      const p = document.createElement("button"); p.type = "button"; p.className = "btn small";
      p.textContent = armedId === s.id ? "Annuler" : (s.place ? "Déplacer (page " + (s.place.page + 1) + ")" : "Placer sur le document");
      p.onclick = () => { armedId = armedId === s.id ? null : s.id; renderDoc(); if (armedId) $("arm-msg").scrollIntoView({ block: "start", behavior: "smooth" }); };
      row.acts.appendChild(p);
      if (s.place) {
        const u = document.createElement("button"); u.type = "button"; u.className = "btn small"; u.textContent = "Enlever du document";
        u.onclick = () => setPlace(s, null); row.acts.appendChild(u);
      }
    }
    row.acts.appendChild(removeButton(s));
    ul.appendChild(row.li);
  }
  if (slots.length) {
    const done = slots.filter(sl => doc.signatures.some(x => x.slotId === sl.id)).length;
    $("d-summary").textContent = done + (done > 1 ? " signatures sur " : " signature sur ") + slots.length + "." + (doc.closed ? " Signatures closes." : "");
    setMsg($("d-slots-msg"), slots.length + " signataires reconnus dans le tableau du document. Chacun choisit son nom dans la liste ; sa signature et la date vont directement dans sa ligne.", "ok");
    $("d-place-hint").textContent = "Aperçu : les cases reconnues sont entourées en pointillés et se remplissent à mesure que les signatures arrivent.";
  } else {
    $("d-summary").textContent = (n === 0 ? "Aucune signature pour l'instant." : n + (n > 1 ? " signatures reçues." : " signature reçue.")) + (doc.closed ? " Signatures closes." : "");
    if (doc.analyzed) setMsg($("d-slots-msg"), multi() ? "Pas de tableau de signatures reconnu : chaque signataire écrit son nom, et sa signature est reportée à la fin de chaque document." : "Pas de tableau de signatures reconnu dans ce document : chaque signataire écrit son nom, et vous placez les signatures vous-même si besoin.");
    $("d-place-hint").textContent = "Facultatif. Touchez « Placer » sur un signataire, puis l'endroit voulu dans le document.";
  }
  show($("d-noslots"), slots.length > 0);
  $("d-close").textContent = doc.closed ? "Rouvrir les signatures" : "Clore les signatures";
  $("d-export").disabled = !(docBytes && n > 0);
  renderPlacements();
}
// Emplacement des paraphes : petites cases alignées en bas à droite de la page, une par signataire.
function parapheRects(wPt, hPt, n) {
  const W = 40, H = 20, G = 4, M = 18, per = Math.max(1, Math.floor((wPt - 2 * M + G) / (W + G))), out = [];
  for (let i = 0; i < n; i++) { const row = Math.floor(i / per), col = i % per; out.push({ x: wPt - M - (col + 1) * W - col * G, y: hPt - 8 - (row + 1) * H - row * 2, w: W, h: H }); }
  return out;
}
function renderPlacements() {
  if (!doc) return;
  for (const pg of docPages) pg.el.querySelectorAll(".placed").forEach(n => n.remove());
  clearCells(docPages);
  const slots = doc.slots || [];
  for (const sl of slots) {
    const pg = docPages[sl.page]; if (!pg) continue;
    const s = doc.signatures.find(x => x.slotId === sl.id && !x.place && x.strokes);
    addCell(pg, sl.sig, s ? "filled" : "", s ? sigCellSvg(s.strokes, sl.sig.w * pg.wPt, sl.sig.h * pg.hPt) : null);
    if (sl.date) addCell(pg, sl.date, s ? "filled" : "", s && s.date ? dateCellSvg(frDate(s.date), sl.date.w * pg.wPt, sl.date.h * pg.hPt) : null);
  }
  for (const it of autoSignPlan()) {                               // signatures reportées à la fin de chaque document
    const pg = docPages[it.page], r = it.r;
    addCell(pg, { u: r.x / pg.wPt, v: r.y / pg.hPt, w: r.w / pg.wPt, h: r.h / pg.hPt }, "filled", sigCellSvg(it.s.strokes, r.w, r.h));
    addCell(pg, { u: r.x / pg.wPt, v: (r.y + r.h + 1) / pg.hPt, w: r.w / pg.wPt, h: 8 / pg.hPt }, "filled", textSvg(it.s.name, r.w, 8, 6.5));
  }
  const pars = doc.signatures.filter(x => x.initials);            // paraphes en bas de chaque page
  docPages.forEach((pg, pi) => parOn(pi) && parapheRects(pg.wPt, pg.hPt, pars.length).forEach((r, i) =>
    addCell(pg, { u: r.x / pg.wPt, v: r.y / pg.hPt, w: r.w / pg.wPt, h: r.h / pg.hPt }, "filled", sigCellSvg(pars[i].initials, r.w, r.h))));
  for (const s of doc.signatures) {
    if (!s.place || !s.strokes) continue;
    const pg = docPages[s.place.page]; if (!pg) continue;
    const bx = boxFor(s, pg);
    const d = document.createElement("div"); d.className = "placed";
    d.style.left = bx.u * 100 + "%"; d.style.top = bx.v * 100 + "%"; d.style.width = bx.w * 100 + "%"; d.style.height = bx.h * 100 + "%";
    d.appendChild(sigSvg(s.strokes));
    const lab = document.createElement("span"); lab.textContent = s.name; d.appendChild(lab);
    pg.el.appendChild(d);
  }
  if (manual && rasterCache && manual.page !== undefined && docPages[manual.page]) {
    const pg = docPages[manual.page], R = rasterCache.R;
    if (manual.step === "review") for (const r of manual.rows) { addCell(pg, r.sig, "pick"); if (r.date) addCell(pg, r.date, "pick"); }
    else if (manual.sig) addCell(pg, fracRect(R, manual.sig), "pick");
  }
  const armed = doc.signatures.find(s => s.id === armedId);
  $("d-pages").classList.toggle("armed", !!armed);
  setMsg($("arm-msg"), armed ? "Touchez l'endroit du document où placer la signature de " + armed.name + "." : "", "ok");
}

/* ---------- fabrication du PDF signé ---------- */
function pdfSafe(s) { return String(s).normalize("NFC").replace(/[^\x20-\x7E\xA0-\xFF’‘“”–—…€œŒ]/g, "?"); }
function drawStrokes(page, list, map, thickness, L) {
  const color = L.rgb(0.169, 0.184, 0.2);
  for (const s of list) {
    if (s.length === 2) { const p = map(s[0], s[1]); page.drawCircle({ x: p.x, y: p.y, size: thickness / 2, color }); continue; }
    for (let i = 0; i + 3 < s.length; i += 2)
      page.drawLine({ start: map(s[i], s[i + 1]), end: map(s[i + 2], s[i + 3]), thickness, color, lineCap: L.LineCapStyle.Round });
  }
}
async function buildSignedPdf() {
  const L = PDFLib;
  const out = await L.PDFDocument.load(docBytes);
  const font = await out.embedFont(L.StandardFonts.Helvetica), bold = await out.embedFont(L.StandardFonts.HelveticaBold);
  const list = doc.signatures;
  const ink = L.rgb(0.169, 0.184, 0.2), grey = L.rgb(0.36, 0.4, 0.42), green = L.rgb(0.11, 0.54, 0.29);

  const mapper = page => {
    const cb = page.getCropBox(), R = ((page.getRotation().angle % 360) + 360) % 360;
    const toPdf = (u, v) => R === 90 ? { x: cb.x + v * cb.width, y: cb.y + u * cb.height }
      : R === 180 ? { x: cb.x + (1 - u) * cb.width, y: cb.y + v * cb.height }
      : R === 270 ? { x: cb.x + (1 - v) * cb.width, y: cb.y + (1 - u) * cb.height }
      : { x: cb.x + u * cb.width, y: cb.y + (1 - v) * cb.height };
    const side = R === 90 || R === 270;
    return { toPdf, R, dispW: side ? cb.height : cb.width, dispH: side ? cb.width : cb.height };
  };
  const slots = doc.slots || [];
  for (const s of list) {
    if (!s.strokes) continue;
    const slot = !s.place && s.slotId ? slots.find(x => x.id === s.slotId) : null;
    if (slot) {                                   // 1a. signature et date dans les cases reconnues
      const page = out.getPages()[slot.page]; if (!page) continue;
      const m = mapper(page), r = slot.sig, cw = r.w * m.dispW, ch = r.h * m.dispH, f = fitSig(s.strokes, cw, ch);
      drawStrokes(page, s.strokes, (x, y) => { const q = f.map(x, y); return m.toPdf(r.u + q.x / m.dispW, r.v + q.y / m.dispH); }, f.thick, L);
      if (slot.date && s.date) {
        const d = slot.date, dw = d.w * m.dispW, dh = d.h * m.dispH, size = dateSize(dh), txt = frDate(s.date), tw = font.widthOfTextAtSize(txt, size);
        const q = m.toPdf(d.u + ((dw - tw) / 2) / m.dispW, d.v + (dh / 2 + size * 0.35) / m.dispH);
        page.drawText(txt, { x: q.x, y: q.y, size, font, color: ink, rotate: L.degrees(m.R) });
      }
      continue;
    }
    if (!s.place) continue;                       // 1b. signatures placées à la main
    const page = out.getPages()[s.place.page], pg = docPages[s.place.page];
    if (!page || !pg) continue;
    const m = mapper(page), toPdf = m.toPdf, R = m.R, dispW = m.dispW, dispH = m.dispH;
    const bx = boxFor(s, pg);
    drawStrokes(page, s.strokes, (x, y) => toPdf(bx.u + x / SIG_W * bx.w, bx.v + y / SIG_H * bx.h), Math.max(0.7, bx.w * dispW * 0.008), L);
    const p = toPdf(bx.u, bx.v + bx.h + 8 / dispH);
    page.drawText(pdfSafe(s.name + " - " + fmtDate(s.t)), { x: p.x, y: p.y, size: 7, font, color: ink, rotate: L.degrees(R) });
  }
  for (const it of autoSignPlan()) {            // 1c. plusieurs documents : signature reportée à la fin de chacun
    const page = out.getPages()[it.page]; if (!page) continue;
    const m = mapper(page), r = it.r, f = fitSig(it.s.strokes, r.w, r.h);
    drawStrokes(page, it.s.strokes, (x, y) => { const q = f.map(x, y); return m.toPdf((r.x + q.x) / m.dispW, (r.y + q.y) / m.dispH); }, Math.max(0.8, f.thick), L);
    const q1 = m.toPdf(r.x / m.dispW, (r.y + r.h + 7) / m.dispH), q2 = m.toPdf(r.x / m.dispW, (r.y + r.h + 13.5) / m.dispH);
    page.drawText(pdfSafe(it.s.name).slice(0, 40), { x: q1.x, y: q1.y, size: 6.5, font: bold, color: ink, rotate: L.degrees(m.R) });
    page.drawText(pdfSafe("Signé le " + fmtDate(it.s.t)), { x: q2.x, y: q2.y, size: 5.5, font, color: grey, rotate: L.degrees(m.R) });
  }
  const pars = list.filter(x => x.initials);    // 1d. paraphes en bas de chaque page du document
  if (pars.length) out.getPages().forEach((page, pi) => {
    if (!parOn(pi)) return;
    const m = mapper(page);
    parapheRects(m.dispW, m.dispH, pars.length).forEach((r, i) => {
      const f = fitSig(pars[i].initials, r.w, r.h);
      drawStrokes(page, pars[i].initials, (x, y) => { const q = f.map(x, y); return m.toPdf((r.x + q.x) / m.dispW, (r.y + q.y) / m.dispH); }, f.thick, L);
    });
  });
  if (!$("d-recap").checked) return await out.save();

  const W = 595.28, H = 841.89, M = 48, colW = (W - 2 * M - 20) / 2, cellH = 130;   // 2. page récapitulative
  let page = null, y = 0, col = 0;
  const newPage = first => {
    page = out.addPage([W, H]); col = 0;
    page.drawRectangle({ x: M, y: H - M - 22, width: 4, height: 22, color: green });
    page.drawText(first ? "Page de signatures" : "Page de signatures (suite)", { x: M + 12, y: H - M - 18, size: 18, font: bold, color: ink });
    let yy = H - M - 42;
    if (first) {
      page.drawText(pdfSafe("Document : " + doc.name).slice(0, 95), { x: M, y: yy, size: 10, font, color: ink }); yy -= 14;
      page.drawText("Empreinte du document d'origine (SHA-256) : " + doc.hash.slice(0, 32), { x: M, y: yy, size: 8, font, color: grey }); yy -= 12;
      page.drawText(pdfSafe(list.length + (list.length > 1 ? " signataires" : " signataire") + " - signatures recueillies en ligne - fichier assemblé le " + fmtDate(Date.now())), { x: M, y: yy, size: 9, font, color: grey }); yy -= 10;
    }
    page.drawLine({ start: { x: M, y: yy }, end: { x: W - M, y: yy }, thickness: 0.7, color: grey });
    y = yy - 14;
  };
  newPage(true);
  for (const s of list) {
    if (col === 0 && y - cellH < M) newPage(false);
    const x0 = M + col * (colW + 20), bw = 200, bh = 80, by = y - bh;
    const fr = fitSig(inkOf(s), bw, bh);
    drawStrokes(page, inkOf(s), (x, yy) => { const q = fr.map(x, yy); return { x: x0 + q.x, y: by + bh - q.y }; }, Math.max(1, fr.thick), L);
    page.drawLine({ start: { x: x0, y: by - 4 }, end: { x: x0 + colW, y: by - 4 }, thickness: 0.5, color: grey });
    page.drawText(pdfSafe(s.name), { x: x0, y: by - 18, size: 11, font: bold, color: ink });
    page.drawText(pdfSafe(verbOf(s) + " le " + fmtDate(s.t)), { x: x0, y: by - 31, size: 8.5, font, color: grey });
    if (++col === 2) { col = 0; y -= cellH; }
  }
  return await out.save();
}
window.__buildSignedPdf = buildSignedPdf;
$("d-export").onclick = async () => {
  const btn = $("d-export"); btn.disabled = true;
  setMsg($("d-exp-msg"), "Préparation du PDF…");
  try {
    await refreshDoc();
    const bytes = await buildSignedPdf();
    const base = doc.name.replace(/\.pdf$/i, "").replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 80) || "document";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" })); a.download = base + " - signe.pdf";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    const n = doc.signatures.length;
    setMsg($("d-exp-msg"), "PDF téléchargé : " + n + (n > 1 ? " signatures" : " signature") + " dans un seul fichier.", "ok");
  } catch (e) {
    setMsg($("d-exp-msg"), "Ce PDF ne peut pas être modifié (protégé ou endommagé). Réenregistrez-le en PDF simple et déposez-le de nouveau.", "bad");
  }
  btn.disabled = !(docBytes && doc && doc.signatures.length > 0);
};

/* ---------- démarrage ---------- */
(function start() {
  const m = /^\/s\/([\w-]+)$/.exec(location.pathname);
  if (m) return startClient(m[1]);
  $("subtitle").textContent = "Espace administrateur";
  $("ver").textContent = "Signez ici · " + APP_VERSION; show($("ver"), true);
  if (!token) return view("login");
  const id = location.hash.slice(1);
  if (/^[\w-]{16,40}$/.test(id)) openDoc(id); else openList();
})();
