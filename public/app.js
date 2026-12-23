"use strict";
/* Signez ici — une seule page, deux modes :
   /s/<id>  → le signataire lit, signe et envoie
   /        → l'administrateur dépose un PDF, envoie le lien, récupère le PDF signé */
const $ = id => document.getElementById(id);
const SVGNS = "http://www.w3.org/2000/svg";
const SIG_W = 1000, SIG_H = 400, INK = "#2b2f33";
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
async function renderPdf(bytes, container, onTap) {
  container.textContent = "";
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const pages = [];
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
    container.appendChild(wrap);
    const idx = i - 1;
    if (onTap) wrap.addEventListener("click", ev => {
      const r = wrap.getBoundingClientRect();
      onTap(idx, (ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height);
    });
    pages.push({ el: wrap, ratio: base.width / base.height });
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

/* =====================================================================
   MODE SIGNATAIRE
   ===================================================================== */
const pad = $("pad"), pctx = pad.getContext("2d");
let strokes = [], cur = null, clientId = null;
function resizePad() {
  const r = pad.getBoundingClientRect(); if (!r.width) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  pad.width = Math.round(r.width * dpr); pad.height = Math.round(r.height * dpr);
  drawPad();
}
function drawPad() {
  const k = pad.width / SIG_W;
  pctx.clearRect(0, 0, pad.width, pad.height);
  pctx.lineWidth = 8 * k; pctx.lineCap = "round"; pctx.lineJoin = "round"; pctx.strokeStyle = INK;
  for (const s of strokes) {
    pctx.beginPath(); pctx.moveTo(s[0] * k, s[1] * k);
    if (s.length === 2) pctx.lineTo(s[0] * k + 0.1, s[1] * k);
    for (let i = 2; i + 1 < s.length; i += 2) pctx.lineTo(s[i] * k, s[i + 1] * k);
    pctx.stroke();
  }
}
function padPoint(ev) {
  const r = pad.getBoundingClientRect();
  return [Math.round(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * SIG_W),
          Math.round(Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height)) * SIG_H)];
}
pad.addEventListener("pointerdown", ev => { ev.preventDefault(); try { pad.setPointerCapture(ev.pointerId); } catch (e) {} cur = padPoint(ev); strokes.push(cur); drawPad(); });
pad.addEventListener("pointermove", ev => {
  if (!cur) return;
  const p = padPoint(ev), n = cur.length;
  if (Math.hypot(p[0] - cur[n - 2], p[1] - cur[n - 1]) >= 5) { cur.push(p[0], p[1]); drawPad(); }
});
for (const e of ["pointerup", "pointercancel"]) pad.addEventListener(e, () => { cur = null; });
$("pad-clear").onclick = () => { strokes = []; drawPad(); };
addEventListener("resize", resizePad);

function showDone(info) {
  $("c-done-text").textContent = "Merci " + info.name + ". Votre signature a bien été envoyée le " + fmtDate(info.t) + ".";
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
  const already = store("signezici:signed:" + id);
  if (meta.closed) { show($("c-sign"), false); setMsg($("c-err"), "Ce document n'est plus ouvert à la signature.", "warn"); }
  else if (already && already.name) showDone(already);
  else { $("c-name").value = store("signezici:name") || ""; resizePad(); }
  try { await renderPdf(await fetchPdf(id), $("c-pages")); show($("c-load"), false); }
  catch (e) { setMsg($("c-load"), "Le document ne s'affiche pas. Rechargez la page ; si le problème continue, prévenez l'expéditeur.", "bad"); }
}
$("c-send").onclick = async () => {
  const name = $("c-name").value.trim();
  setMsg($("c-send-err"), "");
  if (!name) { setMsg($("c-send-err"), "Écrivez votre prénom et votre nom.", "bad"); $("c-name").focus(); return; }
  if (strokes.reduce((n, s) => n + s.length / 2, 0) < 6) { setMsg($("c-send-err"), "Signez dans le cadre blanc.", "bad"); return; }
  const btn = $("c-send"); btn.disabled = true; btn.textContent = "Envoi…";
  try {
    const r = await api("/api/docs/" + clientId + "/sign", { method: "POST", body: { name, strokes } });
    const info = { name: r.name, t: r.t };
    store("signezici:signed:" + clientId, info); store("signezici:name", r.name);
    showDone(info); $("c-done").scrollIntoView({ block: "center" });
  } catch (e) { setMsg($("c-send-err"), e.message, "bad"); }
  btn.disabled = false; btn.textContent = "Signer et envoyer";
};
$("c-again").onclick = () => { strokes = []; show($("c-done"), false); show($("c-sign"), true); $("c-name").value = store("signezici:name") || ""; resizePad(); };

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
  stopPoll(); doc = null; docBytes = null;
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
    s.textContent = "Déposé le " + fmtDate(d.createdAt) + " · " + d.count + (d.count > 1 ? " signatures" : " signature") + (d.closed ? " · clos" : "");
    b.append(n, s); b.onclick = () => openDoc(d.id);
    li.appendChild(b); ul.appendChild(li);
  }
}
$("up-file").addEventListener("change", async e => {
  const f = e.target.files[0]; if (!f) return;
  setMsg($("up-msg"), "Envoi de « " + f.name + " »…");
  try {
    const d = await api("/api/admin/docs", { method: "POST", admin: true, raw: true, body: f, headers: { "Content-Type": "application/pdf", "X-Filename": encodeURIComponent(f.name) } });
    setMsg($("up-msg"), ""); e.target.value = "";
    openDoc(d.id);
  } catch (err) { setMsg($("up-msg"), err.message, "bad"); e.target.value = ""; }
});

const linkOf = id => location.origin + "/s/" + id;
async function openDoc(id) {
  stopPoll(); armedId = null; docBytes = null; docPages = [];
  try { doc = await api("/api/admin/docs/" + id, { admin: true }); } catch (e) { if (e.status === 404) openList(); return; }
  view("doc");
  history.replaceState(null, "", "/#" + id);
  $("subtitle").textContent = doc.name;
  $("d-name").textContent = doc.name;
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
}
async function refreshDoc() {
  if (!doc || armedId) return;
  try { const fresh = await api("/api/admin/docs/" + doc.id, { admin: true }); if (doc && fresh.id === doc.id) { doc = fresh; renderDoc(); } } catch (e) {}
}
$("d-refresh").onclick = refreshDoc;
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
  const s = doc && doc.signatures.find(x => x.id === armedId); if (!s) return;
  const w = sizeFrac(), h = w * (SIG_H / SIG_W) * docPages[page].ratio;
  armedId = null; setPlace(s, { page, u: u - w / 2, v: v - h / 2 });
}
$("sig-size").addEventListener("input", () => { store("signezici:size", +$("sig-size").value); renderPlacements(); });

function renderDoc() {
  if (!doc) return;
  const ul = $("signers"); ul.textContent = "";
  for (const s of doc.signatures) {
    const li = document.createElement("li");
    const th = document.createElement("div"); th.className = "thumb"; th.appendChild(sigSvg(s.strokes));
    const who = document.createElement("div"); who.className = "who";
    const b = document.createElement("b"); b.textContent = s.name;
    const sm = document.createElement("small"); sm.textContent = "Signé le " + fmtDate(s.t);
    who.append(b, sm);
    const acts = document.createElement("div"); acts.className = "acts";
    if (docPages.length) {
      const p = document.createElement("button"); p.type = "button"; p.className = "btn small";
      p.textContent = armedId === s.id ? "Annuler" : (s.place ? "Déplacer (page " + (s.place.page + 1) + ")" : "Placer sur le document");
      p.onclick = () => { armedId = armedId === s.id ? null : s.id; renderDoc(); if (armedId) $("arm-msg").scrollIntoView({ block: "start", behavior: "smooth" }); };
      acts.appendChild(p);
      if (s.place) {
        const u = document.createElement("button"); u.type = "button"; u.className = "btn small"; u.textContent = "Enlever du document";
        u.onclick = () => setPlace(s, null); acts.appendChild(u);
      }
    }
    const d = document.createElement("button"); d.type = "button"; d.className = "btn small"; d.textContent = "Retirer";
    let armed = false;
    d.onclick = async () => {
      if (!armed) { armed = true; d.textContent = "Confirmer le retrait"; return; }
      try { await api("/api/admin/docs/" + doc.id + "/signatures/" + s.id, { method: "DELETE", admin: true }); doc.signatures = doc.signatures.filter(x => x !== s); if (armedId === s.id) armedId = null; renderDoc(); } catch (e) {}
    };
    acts.appendChild(d);
    li.append(th, who, acts); ul.appendChild(li);
  }
  const n = doc.signatures.length;
  $("d-summary").textContent = (n === 0 ? "Aucune signature pour l'instant." : n + (n > 1 ? " signatures reçues." : " signature reçue.")) + (doc.closed ? " Signatures closes." : "");
  $("d-close").textContent = doc.closed ? "Rouvrir les signatures" : "Clore les signatures";
  $("d-export").disabled = !(docBytes && n > 0);
  renderPlacements();
}
function renderPlacements() {
  if (!doc) return;
  for (const pg of docPages) pg.el.querySelectorAll(".placed").forEach(n => n.remove());
  for (const s of doc.signatures) {
    if (!s.place) continue;
    const pg = docPages[s.place.page]; if (!pg) continue;
    const bx = boxFor(s, pg);
    const d = document.createElement("div"); d.className = "placed";
    d.style.left = bx.u * 100 + "%"; d.style.top = bx.v * 100 + "%"; d.style.width = bx.w * 100 + "%"; d.style.height = bx.h * 100 + "%";
    d.appendChild(sigSvg(s.strokes));
    const lab = document.createElement("span"); lab.textContent = s.name; d.appendChild(lab);
    pg.el.appendChild(d);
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

  for (const s of list) {                       // 1. signatures placées dans le document
    if (!s.place) continue;
    const page = out.getPages()[s.place.page], pg = docPages[s.place.page];
    if (!page || !pg) continue;
    const cb = page.getCropBox(), R = ((page.getRotation().angle % 360) + 360) % 360;
    const toPdf = (u, v) => R === 90 ? { x: cb.x + v * cb.width, y: cb.y + u * cb.height }
      : R === 180 ? { x: cb.x + (1 - u) * cb.width, y: cb.y + v * cb.height }
      : R === 270 ? { x: cb.x + (1 - v) * cb.width, y: cb.y + (1 - u) * cb.height }
      : { x: cb.x + u * cb.width, y: cb.y + (1 - v) * cb.height };
    const bx = boxFor(s, pg);
    const dispW = (R === 90 || R === 270) ? cb.height : cb.width, dispH = (R === 90 || R === 270) ? cb.width : cb.height;
    drawStrokes(page, s.strokes, (x, y) => toPdf(bx.u + x / SIG_W * bx.w, bx.v + y / SIG_H * bx.h), Math.max(0.7, bx.w * dispW * 0.008), L);
    const p = toPdf(bx.u, bx.v + bx.h + 8 / dispH);
    page.drawText(pdfSafe(s.name + " - " + fmtDate(s.t)), { x: p.x, y: p.y, size: 7, font, color: ink, rotate: L.degrees(R) });
  }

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
    drawStrokes(page, s.strokes, (x, yy) => ({ x: x0 + x / SIG_W * bw, y: by + bh - yy / SIG_H * bh }), 1.5, L);
    page.drawLine({ start: { x: x0, y: by - 4 }, end: { x: x0 + colW, y: by - 4 }, thickness: 0.5, color: grey });
    page.drawText(pdfSafe(s.name), { x: x0, y: by - 18, size: 11, font: bold, color: ink });
    page.drawText(pdfSafe("Signé le " + fmtDate(s.t)), { x: x0, y: by - 31, size: 8.5, font, color: grey });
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
  if (!token) return view("login");
  const id = location.hash.slice(1);
  if (/^[\w-]{16,40}$/.test(id)) openDoc(id); else openList();
})();
