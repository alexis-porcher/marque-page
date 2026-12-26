'use strict';
/* Marque-page : journal de lecture personnel. Aucune dépendance, sauf zxing.js (code-barres). */
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const LETTERS = { œ: 'oe', æ: 'ae', ø: 'o', ł: 'l', đ: 'd', ß: 'ss', ı: 'i' };
const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[œæøłđßı]/g, c => LETTERS[c]).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const fr = n => String(n).replace('.', ',');
const pl = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const STATUS = { lire: 'À lire', cours: 'En cours', lu: 'Lu', stop: 'Abandonné' };
const icons = {
  gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  grip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 8h14M5 12h14M5 16h14"/></svg>'
};

/* ---------- Stockage ---------- */
let db, S = { v: 1, books: {}, lists: {} }, cfg = {};
const tx = (mode, fn) => new Promise((ok, ko) => { const t = db.transaction('kv', mode), r = fn(t.objectStore('kv')); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => ko(t.error); });
async function idb(mode, fn) { // iOS peut couper la connexion en arrière-plan : on la rouvre et on réessaie une fois
  if (!db) db = await openDb();
  try { return await tx(mode, fn); } catch (e) { if (e?.name === 'QuotaExceededError') throw e; try { db.close(); } catch { } db = await openDb(); return tx(mode, fn); }
}
const openDb = () => new Promise((ok, ko) => { const r = indexedDB.open('marque-page', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { r.result.onclose = () => { db = null; }; r.result.onversionchange = () => { r.result.close(); db = null; }; ok(r.result); }; r.onerror = () => ko(r.error); });
let saveT, syncT, rev = 0;
async function flush() { // rend true seulement si tout est vraiment écrit
  clearTimeout(saveT); saveT = 0;
  try { await idb('readwrite', s => s.put(S, 'state')); alertBar(''); return true; }
  catch (e) { alertBar((e?.name === 'QuotaExceededError' ? 'Plus assez de place sur le téléphone' : 'Enregistrement impossible') + ' : tes derniers changements ne sont pas sauvés.'); return false; }
}
function later() { rev++; clearTimeout(saveT); saveT = setTimeout(flush, 250); if (cfg.token) { cfg.dirty = true; clearTimeout(syncT); syncT = setTimeout(() => sync(), 4000); } clearTimeout(cfgT); cfgT = setTimeout(saveCfg, 400); }
function touch(rec) { rec.u = Date.now(); cfg.edits = (cfg.edits || 0) + 1; later(); } // geste de l'utilisateur
function touchAuto(rec) { rec.e = Date.now(); later(); } // couverture ou résumé trouvé tout seul : ne rend jamais la fiche « plus récente »
let cfgT; const saveCfg = () => { clearTimeout(cfgT); return idb('readwrite', s => s.put(cfg, 'cfg')).catch(() => { }); };
function alertBar(m) {
  let a = $('#alert'); if (!m) { a?.remove(); return; }
  if (!a) { a = document.createElement('div'); a.id = 'alert'; a.setAttribute('role', 'alert'); document.body.prepend(a); }
  a.innerHTML = `<p>${esc(m)}</p><button data-a="retry">Réessayer</button><button data-a="export">Exporter</button>`;
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (saveT) flush(); saveDrafts(); } else if (cfg.token) sync(); });
addEventListener('pagehide', () => { if (saveT) flush(); saveDrafts(); });

/* Citations en cours de saisie : gardées par livre jusqu'à « Enregistrer » ou « Annuler » */
let drafts = {}, draftT;
const saveDrafts = () => { clearTimeout(draftT); return idb('readwrite', s => s.put(drafts, 'drafts')).catch(() => { }); };
const draftFull = (id, d) => { const q = S.books[id]?.quotes?.find(x => x.id === d.q); return (d.x || '').trim() !== (q?.text || '') || (d.p || '') !== (q?.page || ''); };

/* Copies de sécurité sur le téléphone : une par semaine et une avant chaque restauration */
const SNAPS = 4;
async function snapshot(why) {
  if (!books().length) return; const l = (await idb('readonly', s => s.get('snaps')).catch(() => null)) || [];
  l.unshift({ at: Date.now(), why, n: books().length, data: JSON.stringify({ v: 1, books: S.books, lists: S.lists }) });
  await idb('readwrite', s => s.put(l.slice(0, SNAPS), 'snaps')).catch(() => { }); cfg.snapAt = Date.now(); saveCfg();
}

const AUTO = ['cover', 'coverAt', 'pages', 'isbn', 'sum'];
function mergeOne(a, b) { // la version la plus récente gagne ; ses trous sont comblés par l'autre
  if (!a || !b) return a || b;
  const w = (b.u > a.u || (b.u === a.u && (b.e || 0) > (a.e || 0))) ? b : a, o = w === a ? b : a;
  if (w.del || o.del) return w;
  const miss = AUTO.filter(k => !w[k] && o[k]); if (!miss.length) return w;
  const x = { ...w, e: Math.max(a.e || 0, b.e || 0) + 1 }; miss.forEach(k => x[k] = o[k]); return x;
}
function merge(remote) {
  let here = false, there = false; const same = (x, y) => x && y && x.u === y.u && (x.e || 0) === (y.e || 0);
  for (const k of ['books', 'lists']) {
    const r = remote[k] || {};
    for (const id of new Set([...Object.keys(S[k]), ...Object.keys(r)])) {
      const a = S[k][id], b = r[id], w = mergeOne(a, b);
      if (!same(w, a)) { S[k][id] = w; here = true; } if (!same(w, b)) there = true;
    }
  }
  return { here, there };
}
/* Contrôle strict : un fichier abîmé ne doit jamais pouvoir bloquer l'appli */
const str = (v, n = 20000) => typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, n) : '';
const posInt = v => { v = Math.round(+v); return v > 0 && v < 1e5 ? v : null; };
const okDate = v => { v = str(v, 10); return /^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(new Date(v)) ? v : ''; };
const okEnd = v => { v = str(v, 10); return okDate(v) || (/^\d{4}$/.test(v) ? v : ''); };
const okRate = v => v == null || v === '' || !(+v >= 0 && +v <= 5) ? null : Math.round(v * 2) / 2;
function clean(d) {
  if (!d || typeof d !== 'object' || !d.books || typeof d.books !== 'object') throw Error('Ce fichier n’est pas une sauvegarde Marque-page');
  const out = { v: 1, books: {}, lists: {} }, safe = id => typeof id === 'string' && /^[\w-]{1,60}$/.test(id) && id !== '__proto__', arr = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [], when = v => Math.min(+v || 1, Date.now() + 6e4);
  const img = v => typeof v === 'string' && /^(https:\/\/|data:image\/)/.test(v) ? v : '';
  for (const [id, b] of Object.entries(d.books)) {
    if (!safe(id) || !b || typeof b !== 'object' || !(b.del || str(b.title).trim())) continue;
    if (b.del && !b.title) { out.books[id] = { id, del: true, u: when(b.u) }; continue; }
    const x = { id, title: str(b.title, 500), author: str(b.author, 300), pages: posInt(b.pages), isbn: str(b.isbn, 20), cover: img(b.cover), comment: str(b.comment, 1e5), reco: str(b.reco, 300), page: posInt(b.page), status: STATUS[b.status] ? b.status : 'lire', added: +b.added || 0, u: when(b.u),
      readings: arr(b.readings).map(r => ({ id: safe(r.id) ? r.id : uid(), start: okDate(r.start), end: okEnd(r.end), rating: okRate(r.rating), ...(r.stop ? { stop: true } : {}) })),
      quotes: arr(b.quotes).filter(q => str(q.text).trim()).map(q => ({ id: safe(q.id) ? q.id : uid(), text: str(q.text), page: str(q.page, 20), at: +q.at || 0 })) };
    if (b.e) x.e = when(b.e); if (b.own) x.own = 1; if (img(b.old)) x.old = b.old; if (okDate(b.coverAt)) x.coverAt = b.coverAt; if (b.del) { x.del = true; x.delAt = +b.delAt || Date.now(); }
    if (x.status === 'lu' && !x.readings.some(r => r.end && !r.stop)) { const r = x.readings[x.readings.length - 1]; if (r && !r.stop) r.end = '0000'; else x.readings.push({ id: uid(), start: '', end: '0000', rating: null }); }
    if (b.sum && str(b.sum.t)) x.sum = { t: str(b.sum.t, 3000), src: str(b.sum.src, 100), ...(/^https:\/\//.test(b.sum.url) ? { url: b.sum.url } : {}) };
    out.books[id] = x;
  }
  for (const [id, l] of Object.entries(d.lists && typeof d.lists === 'object' ? d.lists : {})) if (safe(id) && l && typeof l === 'object') out.lists[id] = { id, name: str(l.name, 80) || 'Liste', items: Array.isArray(l.items) ? l.items.filter(safe) : [], added: +l.added || 0, u: when(l.u), ...(l.del ? { del: true } : {}) };
  return out;
}

/* ---------- Modèle ---------- */
const books = () => Object.values(S.books).filter(b => !b.del);
const lists = () => Object.values(S.lists).filter(l => !l.del && l.id !== 'alire').sort((a, b) => a.added - b.added);
const last = b => b.readings[b.readings.length - 1];
const rating = b => { for (let i = b.readings.length; i--;) if (b.readings[i].rating != null) return b.readings[i].rating; return null; };
const yearOf = r => r && r.end ? r.end.slice(0, 4) : '';
const yLabel = y => y === '0000' ? 'Sans date' : y;
const niceDay = d => new Date(d + 'T12:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const hits = (text, q) => { const t = norm(text); return norm(q).split(' ').every(w => t.includes(w)); }; // chaque mot, dans n'importe quel ordre
const surname = a => norm(a).split(' ').pop();
function listItems(l) {
  const own = l.items.map(i => S.books[i]).filter(b => b && !b.del);
  if (l.id !== 'alire') return own;
  const w = own.filter(b => b.status === 'lire');
  return [...w, ...books().filter(b => b.status === 'lire' && !w.includes(b)).sort((a, b) => a.added - b.added)];
}
const alire = () => S.lists.alire || (S.lists.alire = { id: 'alire', name: 'À lire', items: [], added: 0, u: 1 });
function newBook(o, status) {
  const same = books().find(b => norm(b.title) === norm(o.title) && surname(b.author) === surname(o.author));
  if (same) { toast('Déjà dans ta bibliothèque'); return same; }
  const b = { id: uid(), title: '', author: '', pages: null, isbn: '', cover: '', comment: '', reco: '', page: null, readings: [], quotes: [], added: Date.now(), ...o, status: 'lire' };
  S.books[b.id] = b; if (status && status !== 'lire') setStatus(b, status, ui.addWhen || '0000'); else touch(b); trail = null; return b;
}
/* Changer de statut puis revenir remet exactement l'état d'avant (10 minutes) : un doigt qui glisse n'invente pas de lecture */
let trail = null;
function setStatus(b, s, end = '0000') { // « lu » se note sans date, sauf si on vient de le terminer
  if (b.status === s) return;
  const now = Date.now(), snap = () => structuredClone({ status: b.status, readings: b.readings, page: b.page });
  if (!trail || trail.id !== b.id || now - trail.t > 6e5) trail = { id: b.id, seen: {} };
  trail.t = now; trail.seen[b.status] = snap();
  if (trail.seen[s]) { Object.assign(b, structuredClone(trail.seen[s])); touch(b); return; }
  const r = last(b), open = r && !r.end && !r.stop;
  if (s === 'cours' && !open) { b.readings.push({ id: uid(), start: today(), end: '', rating: null }); b.page = null; }
  if (s === 'lu') { if (open) r.end = end; else if (r && r.stop) { delete r.stop; r.end = r.end || end; } else b.readings.push({ id: uid(), start: '', end, rating: null }); }
  if (s === 'stop') { if (!r) b.readings.push({ id: uid(), start: '', end: today(), rating: null, stop: true }); else { r.stop = true; r.end = r.end || today(); } }
  b.status = s; touch(b);
}
function syncStatus(b) { const r = last(b); b.status = !r ? 'lire' : r.stop ? 'stop' : r.end ? (b.status === 'lire' ? 'lire' : 'lu') : 'cours'; trail = null; }
/* Tout geste risqué passe ici : il s'exécute, puis « Annuler » remet les champs touchés */
function undoable(msg, recs, fn) {
  const olds = recs.map(([k, id, fields]) => { const x = S[k][id]; return [k, id, fields, structuredClone(fields ? Object.fromEntries(fields.map(f => [f, x[f]])) : x)]; });
  fn(); toast(msg, 'Annuler', () => { for (const [k, id, fields, v] of olds) { if (fields) Object.assign(S[k][id], v); else S[k][id] = v; touch(S[k][id]); } trail = null; cfg.edits = Math.max(0, cfg.edits - 2); render(true); toast('Annulé'); });
}

/* Style Affiche : cinq fonds [fond, texte, formes], attribués tour à tour pour que deux voisins diffèrent */
const [R, B, Y, K, W] = ['#E0301E', '#1D3FBB', '#F7C600', '#161616', '#FFFFFF'];
const PAL = [[Y, K, K, R, B], [B, W, W, Y, R], [R, W, K, Y, W], [W, K, K, R, B], [K, W, Y, R, W]];
let rank = {};
function colors() { rank = {}; books().sort((a, b) => a.added - b.added).forEach((b, i) => rank[b.id] = i); }
const pal = b => PAL[(rank[b.id] ?? hash(b.title)) % 5];
const col = b => { const c = pal(b); return `--c:${c[0]};--t:${c[1]}`; };
const hash = s => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

/* ---------- Motifs ---------- */
/* Dessins sur une grille 100 × 68. Un mot du titre choisit un dessin, sinon une composition abstraite. */
const disc = (x, y, q, f) => `<circle cx="${x}" cy="${y}" r="${q}" fill="${f}"/>`, box = (x, y, w, h, f) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${f}"/>`, path = (d, f) => `<path d="${d}" fill="${f}"/>`, line = (d, f, w) => `<path d="${d}" fill="none" stroke="${f}" stroke-width="${w}"/>`;
const WORDS = [
  [/arbre|foret|bois|jardin|fleur|printemps/, (a, b) => [18, 34, 50, 66, 82].map((x, i) => { const y = [32, 20, 28, 12, 24][i]; return box(x - 2.5, y, 5, 68 - y, a) + path(`M${x - 10} ${y + 2}a10 10 0 0 1 20 0z`, b); }).join('')],
  [/\b(mer|perle|ile|iles|ocean|eau|eaux|plage|vagues?|marin|fleuve|riviere)\b/, (a, b) => disc(50, 30, 24, a) + line('M-30 60Q-10 48 10 60T50 60T90 60T130 60', b, 6)],
  [/raisin|vigne|\bvins?\b/, a => [[23, 10], [41, 10], [59, 10], [77, 10], [32, 26], [50, 26], [68, 26], [41, 42], [59, 42], [50, 58]].map(([x, y]) => disc(x, y, 8, a)).join('')],
  [/ville|jungle|cite|\brue|paris|immeuble/, (a, b) => box(10, 26, 16, 40, a) + box(30, 8, 14, 58, a) + box(50, 34, 18, 32, a) + box(74, 18, 16, 48, a) + box(-30, 64, 160, 5, b)],
  [/\bnuits?\b|\blune|etoile|\breves?\b|sommeil/, (a, b) => path('M62 8A28 28 0 1 0 62 60A32 32 0 0 1 62 8z', a) + disc(76, 20, 4, b) + disc(88, 40, 3, b) + disc(70, 48, 2.5, b)],
  [/soleil|\bete\b|lumiere|\baube|crepuscule|celeste|\bciel/, (a, b) => path('M20 56a30 30 0 0 1 60 0z', b) + box(-30, 56, 160, 5, a) + [[50, 4, 50, 16], [16, 18, 25, 27], [84, 18, 75, 27]].map(l => line(`M${l[0]} ${l[1]}L${l[2]} ${l[3]}`, a, 5)).join('')],
  [/guerre|hussard|armee|combat|bataille|defaite|soldat/, (a, b, c) => [14, 32, 50, 68].map(x => line(`M${x} 70L${x + 22} 6`, a, 5)).join('') + path('M36 6l26 8-26 9z', b) + disc(84, 52, 9, c)],
  [/\brois?\b|reine|\bprince|empire|majeste|royaume/, (a, b) => path('M18 58V20l16 16L50 10l16 26 16-16v38z', a) + disc(50, 46, 6, b)],
  [/proces|justice|justes?\b|\bloi|crime|tribunal/, (a, b) => line('M50 6v58M18 18h64M34 64h32', a, 5) + path('M4 36a14 14 0 0 0 28 0zM68 36a14 14 0 0 0 28 0z', b)],
  [/lettre|correspondance|journal|carnet/, (a, b) => box(16, 14, 68, 46, a) + path('M16 14l34 28 34-28z', b)],
  [/\bjeux?\b|joueur|echecs|hasard/, (a, b) => Array.from({ length: 16 }, (_, i) => (i + (i >> 2)) % 2 ? '' : box(22 + i % 4 * 14, 6 + (i >> 2) * 14, 14, 14, a)).join('') + disc(71, 27, 6, b)],
  [/coeur|amour|aimer|desir/, (a, b) => path('M50 64L22 34a16 16 0 0 1 28-18 16 16 0 0 1 28 18z', b)],
  [/montagne|\btoits?\b|sommet|chateau|maison/, (a, b) => path('M6 64L36 12l30 52z', a) + path('M44 64l24-36 24 36z', b)],
  [/economie|argent|capital|banque|monnaie|bourse|finance/, (a, b, c) => [12, 24, 38, 56].map((h, i) => box(12 + i * 17, 64 - h, 13, h, i === 3 ? b : a)).join('') + disc(88, 14, 8, c)],
  [/route|voyage|chemin|clochard/, (a, b) => path('M42 6h16l26 60H16z', a) + [12, 26, 44].map((y, i) => box(48.5 - i * .5, y, 3 + i, 7 + i * 3, b)).join('')]
];
const ABSTRACT = [
  (a, b) => disc(50, 34, 30, a) + disc(50, 34, 19, b) + disc(50, 34, 8, a),
  (a, b, c) => path('M20 6h30v28H20z', a) + path('M50 34V6a28 28 0 0 1 28 28z', b) + path('M50 34v28a28 28 0 0 1-28-28z', c) + box(50, 34, 28, 28, a),
  (a, b) => [0, 1, 2, 3].map(i => path(`M${8 + i * 22} 64L${26 + i * 22} 6h10L${18 + i * 22} 64z`, i % 2 ? b : a)).join(''),
  (a, b) => path('M50 4L86 64H14z', a) + disc(50, 44, 10, b),
  (a, b) => path('M14 32a18 26 0 0 1 36 0zM50 36a18 26 0 0 0 36 0z', a) + disc(68, 20, 10, b) + disc(32, 50, 10, b),
  (a, b) => Array.from({ length: 15 }, (_, i) => disc(18 + i % 5 * 16, 14 + Math.floor(i / 5) * 20, i === 7 ? 9 : 5, i === 7 ? b : a)).join(''),
  (a, b) => [0, 1, 2, 3].map(i => box(12 + i * 19, 50 - i * 14, 19, 14 + i * 14, i === 2 ? b : a)).join(''),
  (a, b) => path('M20 64V6a30 29 0 0 1 0 58z', a) + path('M80 64V6a30 29 0 0 0 0 58z', b)
];
function motif(b) { const t = norm(b.title), w = WORDS.find(([x]) => x.test(t)), c = pal(b); return `<svg viewBox="0 0 100 68" aria-hidden="true">${(w ? w[1] : ABSTRACT[hash(b.title) % ABSTRACT.length])(c[2], c[3], c[4])}</svg>`; }

/* ---------- Fragments ---------- */
const cover = (b, cls = '') => `<span class="cover ${cls}" data-c="${esc(b.id)}" data-k="${cls}" style="${col(b)}">${motif(b)}${b.cover ? `<img src="${esc(b.cover)}" alt="" loading="lazy">` : ''}</span>`;
const tile = b => { const v = rating(b); return `<a class="tile" href="#/livre/${b.id}" style="${col(b)}">${cover(b, 'art')}<b${b.title.length > 32 ? ' class="long"' : ''}>${esc(b.title)}</b><span>${esc(shortName(b.author))}${v != null ? `<em aria-label="Note : ${fr(v)} sur 5">${fr(v)}</em>` : ''}</span></a>`; };
const STAR = 'M12 1.8l3 6.6 7.2.8-5.4 4.8 1.6 7.1L12 17.4l-6.4 3.7 1.6-7.1L1.8 9.2 9 8.4z';
const starRow = [0, 1, 2, 3, 4].map(i => `<path transform="translate(${i * 24.5})" d="${STAR}"/>`).join('');
function stars(v, small) {
  const W = small ? 100 : 260, x = v == null ? 0 : W * (Math.floor(v) * 24.5 + (v % 1 ? 12 : 0)) / 122;
  const svg = `<svg viewBox="0 0 122 24" preserveAspectRatio="none" aria-hidden="true">${starRow}</svg>`;
  const inner = `<span class="off">${svg}</span><span class="on" style="width:${v === 5 ? W : x}px">${svg}</span>`;
  return small ? `<span class="stars s" role="img" aria-label="${fr(v)} sur 5">${inner}</span>` : `<div class="stars" id="stars" role="slider" tabindex="0" aria-label="Note" aria-valuemin="0" aria-valuemax="5" aria-valuenow="${v ?? 0}" aria-valuetext="${v == null ? 'Pas encore noté' : fr(v) + ' sur 5'}">${inner}</div>`;
}
const shortName = a => (a.match(/(?:\b(?:da|de|di|le|la) )?\S+$/i) || [''])[0];
/* Étagère : tranches debout, épaisseur selon le nombre de pages, titres longs sur deux lignes */
function spineBox(b) {
  const t = b.title, long = t.length > 19; let two = [t];
  if (long) { const m = t.length / 2, cuts = [...t.matchAll(/ /g)].map(x => x.index).sort((x, y) => Math.abs(x - m) - Math.abs(y - m)); if (cuts.length) two = [t.slice(0, cuts[0]), t.slice(cuts[0] + 1)]; }
  const n = Math.max(...two.map(x => x.length)), v = rating(b), thick = Math.min(14, (b.pages || 200) / 60);
  return { b, two, v, w: Math.round((two.length > 1 ? 34 : 21) + thick), h: Math.min(196, Math.max(112, n * 8 + 26 + (v != null ? 24 : 0) + hash(t) % 14)) };
}
const spine = ({ b, two, v, w, h }) => `<a class="spine" href="#/livre/${b.id}" aria-label="${esc(b.title)}, ${esc(b.author)}${v != null ? `, noté ${fr(v)} sur 5` : ''}" style="${col(b)};flex:${w} 1 ${w}px;height:${h}px"><span>${two.map(esc).join('<br>')}</span>${v != null ? `<em>${fr(v)}</em>` : ''}</a>`;
const plant = '<svg class="deco" viewBox="0 0 70 110" aria-hidden="true"><path d="M35 72V20" stroke="#161616" stroke-width="4"/><path d="M35 66A26 26 0 0 1 9 40h26zM35 46a24 24 0 0 0 24-24H35z" fill="#1D3FBB"/><circle cx="35" cy="14" r="11" fill="#E0301E"/><path d="M12 72h46l-7 38H19z" fill="#161616"/></svg>';
const DECO = [plant, '<svg class="deco" viewBox="0 0 80 110" aria-hidden="true"><path d="M8 110a32 32 0 0 1 64 0z" fill="#F7C600"/><circle cx="40" cy="58" r="20" fill="#1D3FBB"/><path d="M40 8l17 30H23z" fill="#E0301E"/></svg>', '<svg class="deco" viewBox="0 0 80 110" aria-hidden="true"><path d="M36 40h8v62h-8z" fill="#161616"/><path d="M12 48L26 8h28l14 40z" fill="#F7C600"/><path d="M18 102h44v8H18z" fill="#E0301E"/></svg>'];
function shelves(l, label, count) {
  // planches équilibrées : on tolère 10 % de serrage plutôt qu'un livre seul sur la dernière
  const W = Math.min(640, innerWidth) - 40, all = l.map(spineBox), T = all.reduce((a, s) => a + s.w + 2, 0), k = Math.ceil(T / (W * 1.1));
  const pack = max => { const rows = [[]]; let x = 0; for (const s of all) { if (x + s.w > max && rows[rows.length - 1].length) { rows.push([]); x = 0; } rows[rows.length - 1].push(s); x += s.w + 2; } return rows; };
  let rows = pack(W * 1.1); for (let f = T / k; f < W * 1.1; f += 8) { const t = pack(f); if (t.length <= rows.length) { rows = t; break; } }
  return `<section class="shelfs"><h2 class="sr">${label}, ${count}</h2>${rows.map((r, i) => { const used = r.reduce((a, s) => a + s.w + 2, 0), room = W - used, end = i === rows.length - 1; return `<div class="books">${r.map(spine).join('')}${room > W * .18 ? `<div style="flex:${room} 1 ${room}px" class="gap">${room > 80 ? DECO[(i + +label || i) % 3] : ''}</div>` : ''}</div><div class="board" aria-hidden="true">${end ? `<b>${label}</b><span>${count}</span>` : ''}</div>`; }).join('')}</section>`;
}
const row = (b, extra = '', attr = '') => `<a class="item" href="#/livre/${b.id}" ${attr}>${cover(b, 'mini')}<span class="grow"><b>${esc(b.title)}</b><span class="soft">${esc(b.author)}</span>${extra}</span></a>`;
const band = (cls, title, sub = '', back = '') => `<header class="band ${cls}"><i class="sun" aria-hidden="true"></i>${back}<h1${title.length > 18 ? ' class="long"' : ''}>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ''}</header>`;
const backLink = (href, t) => `<a class="back" data-a="up" href="${href}">${icons.back}${t}</a>`;
const quoteHtml = (q, b, big) => `<article class="quote ${big ? 'big' : ''}"><blockquote>${esc(q.text)}</blockquote><footer><a href="#/livre/${b.id}">${esc(b.title)}${b.author ? ', ' + esc(b.author) : ''}${q.page ? `, p. ${esc(q.page)}` : ''}</a><button class="link" data-a="share" data-b="${b.id}" data-q="${q.id}">Partager</button></footer></article>`;
const field = (k, label, v, type = 'text', more = '') => `<label>${label}<input data-f="${k}" type="${type}" value="${esc(v)}" ${more}></label>`;

/* ---------- Écrans ---------- */
let ui = { view: 'affiche', filter: 'tout', q: '', year: '', addTo: 'lu', addWhen: '', results: [], find: '' };
const isIos = /iPhone|iPad/.test(navigator.userAgent), standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
const V = {};

V.lectures = () => {
  const all = books();
  if (!all.length) return `<div class="head"><h1>Marque-page</h1><a class="icon" href="#/reglages" aria-label="Réglages">${icons.gear}</a></div>
    ${isIos && !standalone ? `<div class="note"><b>Installe d’abord l’application.</b> Dans Safari, touche Partager, puis « Sur l’écran d’accueil ». Ouvre-la ensuite depuis son icône : ce que tu saisis ici, dans Safari, n’y serait pas repris.</div>` : ''}
    <p class="big" style="margin:26px 0 10px">Aucun livre pour l’instant.</p><p>Récupère tes lectures depuis le fichier « mes-lectures.json », ou ajoute un premier livre.</p>
    <div class="row"><button class="btn" data-a="import">Importer mes lectures</button><a class="btn alt" href="#/ajouter">Ajouter un livre</a></div>`;
  const now = all.filter(b => b.status === 'cours').sort((a, b) => b.u - a.u), n0 = now[0];
  const prog = b => ui.pageFor === b.id ? `<form data-s="page" data-b="${b.id}" class="pgf"><label>Page<input name="p" type="number" inputmode="numeric" min="1" value="${b.page || ''}"></label>${b.pages ? `<span>sur ${b.pages}</span>` : '<label>sur<input name="t" type="number" inputmode="numeric" min="1"></label>'}<button class="btn">OK</button><button type="button" class="btn done" data-a="finish" data-b="${b.id}">Terminé</button></form>`
    : `${b.pages && b.page ? `<span class="bar"><i style="width:${Math.min(100, b.page / b.pages * 100)}%"></i></span>` : ''}<button class="pg" data-a="page" data-b="${b.id}">${b.page ? `Page ${b.page}${b.pages ? ` sur ${b.pages}` : ''}` : 'Noter ma page'}</button>`;
  const big = t => { const m = Math.max(...t.split(/\s/).map(w => w.length)); return Math.max(20, Math.min(54, t.length > 40 ? 30 : t.length > 24 ? 36 : 46, Math.floor(370 / m))); };
  return `<header class="band hero1"><i class="sun" aria-hidden="true"></i><a class="icon" href="#/reglages" aria-label="Réglages">${icons.gear}</a>
    ${n0 ? `<h1>En cours</h1><div class="first"><div class="grow"><a href="#/livre/${n0.id}"><b style="font-size:${big(n0.title)}px">${esc(n0.title).replace(/\b(tome|vol\.|volume) (?=\S+$)/i, '$1\u00a0')}</b><span>${esc(n0.author)}</span></a>${prog(n0)}</div><a class="block" href="#/livre/${n0.id}" tabindex="-1" aria-hidden="true">${cover(n0)}</a></div>` : `<h1>En cours</h1><p class="none">Aucun livre ouvert</p><p><a class="btn" href="#/alire">Choisir dans À lire</a></p>`}</header>
  ${now.slice(1).map(b => `<div class="strip"><a href="#/livre/${b.id}" tabindex="-1" aria-hidden="true">${cover(b, 'mini')}</a><div class="grow"><a href="#/livre/${b.id}"><b>${esc(b.title)}</b><span>${esc(b.author)}</span></a>${prog(b)}</div></div>`).join('')}
  ${jobHtml()}${warnHtml()}
  <div class="seg" role="group" aria-label="Présentation" style="margin-top:20px"><button data-a="view" data-v="affiche" aria-pressed="${ui.view === 'affiche'}">Affiches</button><button data-a="view" data-v="etagere" aria-pressed="${ui.view === 'etagere'}">Étagère</button></div>
  <div style="margin-top:12px"><input type="search" data-live="q" placeholder="Chercher dans tous mes livres" aria-label="Chercher dans tous mes livres" value="${esc(ui.q)}"></div>
  <div class="row" style="margin-top:12px"><button class="chip" data-a="filter" data-v="noter" aria-pressed="${ui.filter === 'noter'}">À noter</button><button class="chip" data-a="filter" data-v="stop" aria-pressed="${ui.filter === 'stop'}">Abandonnés</button></div>
  <div id="res">${V.piles()}</div>`;
};
/* Prévenir quand la sauvegarde ne se fait plus, sans attendre une visite dans les réglages */
function warnHtml() {
  const day = 864e5, now = Date.now();
  if (cfg.token) { const bad = cfg.syncErr && !/^Hors connexion/.test(cfg.syncErr); return bad || (cfg.dirty && cfg.synced && now - cfg.synced > 7 * day) ? `<div class="note warn"><p><b>La copie sur GitHub ne se fait plus.</b> ${esc(bad ? cfg.syncErr : 'Dernière copie le ' + new Date(cfg.synced).toLocaleDateString('fr-FR') + '.')}</p><a class="btn" href="#/reglages">Ouvrir les réglages</a></div>` : ''; }
  if ((cfg.edits || 0) < 15 || now - (cfg.exported || 0) < 21 * day || now < (cfg.snooze || 0)) return '';
  return `<div class="note warn"><p><b>${cfg.edits} changements</b> ${cfg.exported ? 'depuis ton dernier export' : 'et aucun export pour l’instant'}.</p><div class="row"><button class="btn" data-a="export">Exporter</button><button class="link" data-a="snooze">Plus tard</button></div></div>`;
}
const stateOf = b => { const r = last(b), v = rating(b); return b.status === 'lu' && r ? (r.end === '0000' ? 'Lu, sans date' : 'Lu en ' + yearOf(r)) + (v != null ? `, ${fr(v)} sur 5` : '') : STATUS[b.status]; };
V.piles = () => {
  const by = {}, q = norm(ui.q);
  if (q) { // la recherche porte sur toute la bibliothèque, quels que soient le statut et le filtre
    const l = books().filter(b => hits(b.title + ' ' + b.author, q)).sort((a, b) => a.title.localeCompare(b.title, 'fr'));
    return l.length ? `<h2>${pl(l.length, 'livre')}</h2>${l.map(b => row(b, `<br><span class="small">${stateOf(b)}</span>`)).join('')}` : '<p style="margin-top:28px">Aucun de tes livres ne correspond.</p><div class="row"><button class="btn" data-a="addq">Le chercher pour l’ajouter</button></div>';
  }
  for (const b of books()) {
    if (ui.filter === 'noter' && (b.status !== 'lu' || last(b)?.rating != null)) continue;
    const seen = new Set();
    b.readings.forEach((r, i) => {
      if (!r.end || (ui.filter === 'stop') !== !!r.stop) return;
      const y = yearOf(r); if (seen.has(y)) return; seen.add(y);
      (by[y] ||= []).push({ b, k: r.end.length > 4 ? r.end : y + '-00', i });
    });
  }
  const ys = Object.keys(by).sort().reverse();
  if (!ys.length) return `<p class="soft" style="margin-top:28px">${ui.filter === 'noter' ? 'Tous tes livres lus sont notés.' : ui.filter === 'stop' ? 'Aucun livre abandonné.' : 'Termine un livre pour remplir cette page.'}</p>`;
  return ys.map(y => {
    const l = by[y].sort((a, b) => b.k.localeCompare(a.k) || b.b.added - a.b.added).map(x => x.b);
    return ui.view === 'etagere' ? shelves(l, yLabel(y), pl(l.length, 'livre')) : `<h2 class="year${y === '0000' ? ' long' : ''}">${yLabel(y)}<span>${pl(l.length, 'livre')}</span></h2><div class="tiles">${l.map(tile).join('')}</div>`;
  }).join('');
};

V.listes = () => `${band('red', 'Listes')}${lists().map((l, i) => { const it = listItems(l), c = PAL[[1, 2, 0, 4, 3][i % 5]]; return `<a class="slab" href="#/liste/${l.id}" style="--c:${c[0]};--t:${c[1]}"><b>${esc(l.name)}</b><span>${it.length ? pl(it.length, 'livre') : 'Vide'}</span><svg viewBox="0 0 100 68" aria-hidden="true">${ABSTRACT[hash(l.id) % ABSTRACT.length](c[2], c[3], c[4])}</svg></a>`; }).join('') || '<p>Regroupe tes livres par thème, par envie ou par période.</p>'}
  <form data-s="newlist"><label>Nouvelle liste<input name="n" required maxlength="80" placeholder="Vacances, polars, à offrir…"></label><div class="row"><button class="btn">Créer la liste</button></div></form>
  <h2>À explorer</h2><div id="ready">${ready ? readyHtml() : '<p class="soft">Chargement…</p>'}</div>`;

/* Listes prêtes : palmarès et sélections livrés avec l'appli. Rien n'entre dans la bibliothèque sans un geste. */
let ready = null;
const loadReady = async () => { if (!ready) ready = await getJson('listes.json'); return ready; };
const keyOf = (t, a) => norm(t) + '|' + surname(a);
/* Reconnaître un livre malgré l'article, le sous-titre, un autre titre français ou une autre graphie du nom.
   Dans listes.json, le 4e champ donne les autres titres ; « @ » y précède un autre nom d'auteur. */
const bare = t => norm(t).replace(/^(le|la|les|l|un|une) (?=.)/, '');
/* Un titre complet désigne une œuvre : « Sur la route » et « Sur la route : le rouleau original » sont deux livres, deux tomes aussi.
   Seules les mentions d'édition (« roman », « édition enrichie », « Folio »…) sont ignorées. */
const NOISE = /^(romans?|nouvelles?|recits?|theatre|poesies?|essais?|texte integral|version (integrale|francaise)|poche|(edition|editions|nouvelle edition|nouvelle traduction|traduction|traduit|folio|le livre de poche|collection|roman traduit|prix|french edition|classiques?|litterature) ?.*)$/;
const VERSION = /\b(rouleau|manuscrit|version|brouillon|inedite?s?|tomes?|volumes?|vol|t ?\d+|parties?|livre [\divxlc]+|suite|abreg\w*|extraits?|adapt\w*|bande dessinee|bd|graphique|carnets?|journal|correspondance|jeunesse)\b|(^| )[\divxlc]+$/;
const segs = t => String(t).split(/\s*:\s+|\s*[()[\]]\s*|\s+[-–—]\s+/).filter((x, i) => norm(x) && (!i || !NOISE.test(norm(x))));
const workKey = t => bare(segs(t).join(' '));
const titlesOf = t => { const [a, ...rest] = segs(t); return a ? [workKey(t), ...(rest.length && !VERSION.test(norm(rest.join(' '))) ? [bare(a)] : [])].filter(Boolean) : []; };
const who = a => norm(a).split(' ').filter(w => w.length > 2 && !/^(the|von|van|del|saint|and|comte|lord)$/.test(w)).map(w => w.replace(/y/g, 'i').replace(/^dosto.*/, 'dosto').replace(/^tols?to.*/, 'tolsto'));
const libKeys = () => { const m = new Map(); for (const b of books()) for (const t of new Set(titlesOf(b.title))) m.get(t)?.push(b) || m.set(t, [b]); return m; };
function findIn(lib, x) {
  const more = x[3] || [], names = [x[2], ...more.filter(a => a[0] === '@').map(a => a.slice(1))].flatMap(a => a.split(/ et |, /)).map(who).filter(a => a.length), found = [];
  for (const t of new Set([x[1], ...more.filter(a => a[0] !== '@')].flatMap(titlesOf))) for (const b of lib.get(t) || []) { const w = who(b.author); if (!names.length || !w.length || names.some(n => w.includes(n[n.length - 1]) || n.includes(w[w.length - 1]))) found.push(b); }
  return found.find(isRead) || found[0];
}
const isRead = b => b && b.readings.some(r => r.end && !r.stop);
const slab = (href, name, sub, c, seed) => `<a class="slab" href="${href}" style="--c:${c[0]};--t:${c[1]}"><b>${esc(name)}</b><span>${sub}</span><svg viewBox="0 0 100 68" aria-hidden="true">${ABSTRACT[hash(seed) % ABSTRACT.length](c[2], c[3], c[4])}</svg></a>`;
const readyHtml = () => { const lib = libKeys(); return ready.map((l, i) => { const head = l.g !== ready[i - 1]?.g ? `<h3>${esc(l.g)}</h3>` : '', n = l.items.filter(x => isRead(findIn(lib, x))).length; return head + slab('#/explorer/' + l.id, l.name, `${n ? `${n} sur ${l.items.length} lus` : pl(l.items.length, 'livre')}`, PAL[[2, 1, 4, 0, 3][i % 5]], l.id + 'x'); }).join(''); };
V.explorer = id => {
  const l = ready?.find(x => x.id === id); if (!ready) return `${backLink('#/listes', 'Listes')}<p class="soft">Chargement…</p>`; if (!l) return gone('#/listes', 'Listes');
  const lib = libKeys(), all = l.items.map((x, i) => ({ y: x[0], t: x[1], a: x[2], i, b: findIn(lib, x) })), n = all.filter(x => isRead(x.b)).length, c = PAL[[2, 1, 4, 0, 3][ready.indexOf(l) % 5]];
  const shown = all.filter(x => ui.left ? !isRead(x.b) : true);
  return `<header class="band guide" style="background:${c[0]};color:${c[1]}">${backLink('#/listes', 'Listes')}<h1>${esc(l.name)}</h1><p>${esc(l.sub)}</p><p class="prog"><b>${n}</b> sur ${all.length} lus</p><span class="bar" style="background:${c[1]}33"><i style="width:${n / all.length * 100}%;background:${c[3]}"></i></span></header>
  <div class="seg" role="group" aria-label="Filtrer" style="margin-top:20px"><button data-a="left" data-v="" aria-pressed="${!ui.left}">Tous</button><button data-a="left" data-v="1" aria-pressed="${!!ui.left}">Pas encore lus</button></div>
  <div class="guidel">${shown.map(x => `<div class="gitem" data-i="${x.i}"><button class="gmain" data-a="gopen" data-v="${x.i}" aria-expanded="${ui.gopen === x.i}">${x.y ? `<em>${x.y}</em>` : ''}<span class="grow"><b>${esc(x.t)}</b><span class="soft">${esc(x.a)}</span></span></button>${x.b ? `<a class="have" href="#/livre/${x.b.id}">${STATUS[isRead(x.b) ? 'lu' : x.b.status]}</a>` : `<button class="add" data-a="gadd" data-v="${x.i}" aria-label="Ajouter ${esc(x.t)} à lire"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg></button>`}${ui.gopen === x.i ? `<div class="peek" id="gpeek">${gpeek(x)}</div>` : ''}</div>`).join('') || '<p style="margin-top:20px">Tu as tout lu. Bravo.</p>'}</div>`;
};
const guide = new Map(); // couverture et résumé déjà cherchés pendant cette session
const gpeek = x => { const z = guide.get(keyOf(x.t, x.a)); return `<div class="gp">${z?.cover ? `<img src="${esc(z.cover)}" alt="">` : ''}<div class="grow">${!z || z.wait ? '<p class="soft">Recherche du résumé…</p>' : z.sum ? sumHtml(z.sum) : '<p class="soft">Aucun résumé en français trouvé.</p>'}</div></div>${x.b ? `<a class="btn" href="#/livre/${x.b.id}">Ouvrir la fiche</a>` : `<div class="row"><button class="btn" data-a="gadd" data-v="${x.i}">À lire</button><button class="btn alt" data-a="gnodate" data-v="${x.i}">Déjà lu</button></div><label>Ou lu en<select data-gy="${x.i}"><option value="">Choisir l’année</option>${yearOpts('')}</select></label>`}`; };
const gItem = i => { const x = ready.find(l => l.id === parts()[1]).items[i]; return { y: x[0], t: x[1], a: x[2], i: +i, b: findIn(libKeys(), x) }; };
function gAdd(i, year) {
  const x = gItem(i), z = guide.get(keyOf(x.t, x.a)) || {}, b = newBook({ title: x.t, author: x.a, cover: z.cover || '', ...(z.sum ? { sum: z.sum } : {}) }, 'lire');
  if (year) { b.readings = [{ id: uid(), start: '', end: year, rating: null }]; b.status = 'lu'; touch(b); }
  if (!isApple(b.cover)) completeOne(b); ui.gopen = null; render(true); toast(year ? 'Ajouté à tes lectures' : 'Ajouté à « À lire »');
}
V.alire = () => V.liste('alire');
V.liste = id => {
  const l = id === 'alire' ? alire() : S.lists[id]; if (!l || l.del) return gone('#/listes', 'Listes');
  const it = listItems(l);
  return `${id === 'alire' ? band('blue', 'À lire', it.length ? pl(it.length, 'livre') + ' en attente' : 'Rien en attente') : band('own c' + Math.max(0, lists().indexOf(l)) % 5, l.name, it.length ? `${pl(it.length, 'livre')}${it.some(isRead) ? `, dont ${it.filter(isRead).length} lu${it.filter(isRead).length > 1 ? 's' : ''}` : ''}` : 'Liste vide', backLink('#/listes', 'Listes'))}
  ${it.length ? `<ol id="sort" data-l="${l.id}">${it.map(b => `<li data-id="${b.id}" style="display:flex;align-items:center">${row(b, b.reco ? `<br><span class="small soft">Conseillé par ${esc(b.reco)}</span>` : id !== 'alire' ? `<br><span class="small soft">${STATUS[b.status]}</span>` : '')}<button class="handle" aria-label="Déplacer ${esc(b.title)} (flèches haut et bas)">${icons.grip}</button></li>`).join('')}</ol>` : `<p>${id === 'alire' ? 'Aucun livre à lire. Ajoute ceux qui te tentent, puis classe-les dans l’ordre que tu veux.' : 'Cette liste est vide. Ajoute un livre du catalogue ou de ta bibliothèque.'}</p>`}
  <div class="row"><a class="btn" href="#/ajouter/${l.id}">Ajouter un livre</a>${it.length > 1 ? `<button class="btn alt" data-a="draw" data-l="${l.id}">Tirer au sort</button>` : ''}</div><div id="drawn" aria-live="polite"></div>
  ${id !== 'alire' ? `<details><summary>Modifier la liste</summary><label>Nom<input data-ln="${l.id}" value="${esc(l.name)}"></label><button class="btn danger" data-a="dellist" data-l="${l.id}">Supprimer la liste</button></details>` : ''}`;
};

const allQuotes = () => books().flatMap(b => b.quotes.map(q => ({ q, b }))).sort((a, b) => b.q.at - a.q.at);
V.citations = () => {
  const all = allQuotes(); if (!all.length) return band('ink', 'Citations') + '<p>Aucune citation pour l’instant. Ouvre un livre et touche « Ajouter une citation ».</p>';
  const d = all[hash(today()) % all.length];
  return `${band('ink', 'Citations', all.length > 2 ? '' : pl(all.length, 'citation'))}${all.length > 2 ? `<div class="band black">${quoteHtml(d.q, d.b, 1)}</div>` : ''}<div style="margin-top:22px"><input type="search" data-live="find" placeholder="Chercher dans ${pl(all.length, 'citation')}" aria-label="Chercher une citation" value="${esc(ui.find)}"></div><div id="res">${V.quotes()}</div>`;
};
V.quotes = () => { const f = norm(ui.find), l = allQuotes().filter(({ q, b }) => !f || hits(q.text + ' ' + b.title + ' ' + b.author, f)); return l.map(x => quoteHtml(x.q, x.b)).join('') || '<p class="soft" style="margin-top:20px">Aucune citation ne correspond.</p>'; };

V.stats = () => {
  const all = books(), lus = all.filter(b => b.readings.some(r => r.end && !r.stop)), rs = lus.flatMap(b => b.readings.filter(r => r.end && !r.stop).map(r => ({ r, b })));
  const cy = today().slice(0, 4), perY = {}; rs.forEach(({ r, b }) => (perY[yearOf(r)] ||= new Set()).add(b));
  const ys = Object.keys(perY).sort().reverse(), y = perY[ui.year] ? ui.year : (ui.year = 'tout');
  const sel = rs.filter(x => y === 'tout' || yearOf(x.r) === y), uniq = [...new Set(sel.map(x => x.b))];
  const note = b => { const v = sel.filter(x => x.b === b && x.r.rating != null); return v.length ? v[v.length - 1].r.rating : null; };
  const noted = uniq.filter(b => note(b) != null), avg = noted.length ? (noted.reduce((a, b) => a + note(b), 0) / noted.length).toFixed(1) : null;
  const h = Array.from({ length: 11 }, () => []); noted.forEach(b => h[note(b) * 2].push(b)); const hm = Math.max(1, ...h.map(l => l.length));
  const withP = uniq.filter(b => +b.pages), pages = withP.reduce((a, b) => a + +b.pages, 0);
  const au = {}; uniq.forEach(b => { if (b.author) (au[norm(b.author)] ||= { n: 0, b }).n++; });
  const top = Object.values(au).sort((a, b) => b.n - a.n).slice(0, 6), am = top[0]?.n || 1, ym = Math.max(1, ...ys.map(v => perY[v].size));
  const open = ui.bar != null && h[ui.bar]?.length ? h[ui.bar] : null, nCy = perY[cy]?.size || 0;
  return `<div class="head"><h1>Statistiques</h1></div>
  <div class="figures d${String(lus.length).length}"><p><b>${lus.length}</b>${lus.length > 1 ? 'livres lus' : 'livre lu'}</p><p class="now"><b>${nCy}</b>${nCy > 1 ? 'lus' : 'lu'} en ${cy}</p></div>
  ${ys.length ? `<div class="row">${['tout', ...ys].map(v => `<button class="chip" data-a="year" data-v="${v}" aria-pressed="${v === y}">${v === 'tout' ? 'Tout' : yLabel(v)}</button>`).join('')}</div>` : ''}
  <h2>Mes notes</h2><p>${noted.length ? `${fr(avg)} en moyenne sur ${pl(noted.length, 'livre')} noté${noted.length > 1 ? 's' : ''}` : 'Note un livre pour poser le premier disque'}</p>
  <p class="hcap" role="status">${open ? `${stars(ui.bar / 2, 1)}<b>${fr(ui.bar / 2)}</b><span>${pl(open.length, 'livre')}</span>` : noted.length ? '<span>Touche une colonne pour le détail</span>' : ''}</p>
  <div class="histo ${open ? 'on' : ''}" style="--n:${hm}">${h.map((l, i) => `<button data-a="bar" data-v="${i}" ${l.length ? '' : 'disabled'} aria-pressed="${!!open && ui.bar === i}" aria-label="${fr(i / 2)} sur 5 : ${pl(l.length, 'livre')}">${'<i></i>'.repeat(l.length)}</button>`).join('')}</div>
  <div class="hends" aria-hidden="true">${h.map((_, i) => `<span>${i && !(i % 2) ? `<i></i>${i === 2 || i === 10 ? `<svg viewBox="0 0 ${i === 2 ? 24 : 122} 24">${i === 2 ? `<path d="${STAR}"/>` : starRow}</svg>` : ''}` : ''}</span>`).join('')}</div>
  ${open ? `<div id="open">${open.map(b => row(b)).join('')}</div>` : ''}
  ${uniq.length > noted.length ? `<p style="margin-top:14px">${pl(uniq.length - noted.length, 'livre')} à noter. <button class="link" data-a="tonote">Noter mes livres</button></p>` : ''}
  ${ys.length ? `<h2>Livres par année</h2>${ys.map(v => `<div class="hb"><span>${yLabel(v)}</span><i style="--c:#161616;width:${perY[v].size / ym * 100}%"></i><span>${perY[v].size}</span></div>`).join('')}` : ''}
  ${top.length ? `<h2>Auteurs les plus lus</h2>${top.map(a => `<div class="hb"><span>${esc(a.b.author)}</span><i style="--c:${[R, B, K][top.indexOf(a) % 3]};width:${a.n / am * 100}%"></i><span>${a.n}</span></div>`).join('')}` : ''}
  ${withP.length ? `<h2>Pages</h2><p>${pages.toLocaleString('fr-FR')} pages${withP.length < uniq.length ? `, d’après ${withP.length} livres sur ${uniq.length} dont le nombre de pages est connu` : ''}.</p>` : ''}`;
};

const yearOpts = v => { const c = +today().slice(0, 4), l = Array.from({ length: 80 }, (_, i) => String(c - i)); if (v && v !== '0000' && !l.includes(v)) l.push(v); return l.map(y => `<option value="${y}" ${y === v ? 'selected' : ''}>${yLabel(y)}</option>`).join(''); };
const gone = (h, t) => `${backLink(h, t)}<p style="margin-top:20px">Cet élément n’existe plus.</p>`;
/* Fin de lecture : un jour précis, une année seule, ou rien. Dans les trois cas le livre compte comme lu. */
const whenMode = e => e === '0000' ? 'rien' : e.length > 4 ? 'jour' : 'annee';
const whenBox = (id, end, label = 'Fini') => { const m = whenMode(end); return `<div class="when" data-when="${id}"><div class="seg" role="group" aria-label="${label}">${[['jour', 'Date'], ['annee', 'Année'], ['rien', 'Sans date']].map(([k, t]) => `<button type="button" data-a="wmode" data-r="${id}" data-v="${k}" aria-pressed="${m === k}">${t}</button>`).join('')}</div>${m === 'jour' ? `<label>${label} le<input type="date" max="${today()}" data-rf="end" value="${esc(end)}"></label>` : m === 'annee' ? `<label>${label} en<select data-ry="${id}">${yearOpts(end)}</select></label>` : label === 'Fini' ? '<p class="soft small" style="margin-top:8px">Compté parmi tes livres lus, sans année.</p>' : ''}</div>`; };
const wkeep = {}; // dernier jour et dernière année choisis, pour revenir en arrière sans ressaisir
function whenTo(id, end, mode) { const k = wkeep[id] ||= {}; if (end !== '0000') { k.annee = end.slice(0, 4); if (end.length > 4) k.jour = end; } return mode === 'rien' ? '0000' : mode === 'annee' ? k.annee || today().slice(0, 4) : k.jour?.slice(0, 4) === (k.annee || k.jour?.slice(0, 4)) ? k.jour || today() : today(); }
const qForm = (b, d) => `<form data-s="quote" data-q="${esc(d.q || '')}"><label>Citation<textarea name="x" required>${esc(d.x)}</textarea></label><p class="small soft" style="margin-top:6px">Pour la copier depuis le livre : touche le champ, puis « Scanner le texte » dans le menu de l’iPhone.</p><label>Page<input name="p" inputmode="numeric" value="${esc(d.p)}"></label><div class="row"><button class="btn">Enregistrer</button><button type="button" class="link" data-a="cancelq">Annuler</button>${d.q ? `<button type="button" class="btn danger" data-a="delq" data-q="${esc(d.q)}">Supprimer</button>` : ''}</div></form>`;
V.livre = id => {
  const b = S.books[id]; if (!b || b.del) return gone('#/', 'Lectures');
  const l = last(b), v = l ? l.rating : null, before = l && v == null && b.readings.length > 1 ? rating(b) : null, done = b.status === 'lu' || b.status === 'stop';
  const sum = `<div id="sum" data-b="${b.id}">${b.sum ? sumHtml(b.sum) : ''}</div>`;
  return `<button class="back" data-a="back">${icons.back}Retour</button>
  <div class="hero" style="${col(b)}"><button class="pickc" data-a="covers" aria-label="Changer la couverture">${cover(b, 'big')}<span>Changer</span></button><div class="grow"><h1${b.title.length > 60 ? ' class="xl"' : b.title.length > 28 ? ' class="long"' : ''}>${esc(b.title)}</h1><p>${authorHtml(b.author)}</p>${b.pages ? `<p class="small">${b.pages} pages</p>` : ''}</div></div>
  <div id="cv"></div>
  <div class="seg" role="group" aria-label="Statut">${Object.entries(STATUS).map(([k, t]) => `<button data-a="status" data-v="${k}" aria-pressed="${b.status === k}">${t}</button>`).join('')}</div>
  ${l ? `<div class="rate" style="margin-top:14px">${stars(v)}<output id="rv">${v == null ? '' : fr(v)}</output><button class="link" data-a="unrate" ${v == null ? 'hidden' : ''}>Effacer</button></div>${before != null ? `<p class="soft small">Ta note précédente : ${fr(before)}</p>` : ''}` : ''}
  ${done && l?.end ? whenBox(l.id, l.end, b.status === 'lu' ? 'Fini' : 'Abandonné') : ''}
  ${b.status === 'cours' ? `<div class="two">${field('page', 'Page actuelle', b.page, 'number', 'inputmode="numeric" min="1"')}${field('pages', 'Nombre de pages', b.pages, 'number', 'inputmode="numeric" min="1"')}</div>` : ''}
  ${done ? '' : `<h2>Résumé</h2>${sum}`}
  <h2>Commentaire</h2><textarea data-f="comment" class="grows" aria-label="Commentaire" placeholder="Ce que tu en as pensé">${esc(b.comment)}</textarea>
  <h2>Citations</h2>${b.quotes.map(q => `<article class="quote"><blockquote>${esc(q.text)}</blockquote><footer><span>${q.page ? `Page ${esc(q.page)}` : ''}</span><span><button class="link" data-a="share" data-b="${b.id}" data-q="${q.id}">Partager</button>&emsp;<button class="link" data-a="editq" data-q="${q.id}">Modifier</button></span></footer></article>`).join('')}
  <div id="qf">${drafts[id] ? qForm(b, drafts[id]) : '<div class="row"><button class="btn alt" data-a="editq">Ajouter une citation</button></div>'}</div>
  ${done ? `<h2>Résumé</h2>${sum}` : ''}
  <h2>Listes</h2>${lists().length ? `<div class="row" style="margin-top:0">${lists().map(l => `<button class="chip" data-a="inlist" data-l="${l.id}" aria-pressed="${l.items.includes(b.id)}">${esc(l.name)}</button>`).join('')}</div>` : '<p class="soft">Crée une liste depuis l’onglet Listes pour y ranger ce livre.</p>'}
  ${l ? `<h2>${b.readings.length > 1 ? 'Mes lectures de ce livre' : 'Dates de lecture'}</h2>${b.readings.map((r, i) => `<div class="reading" data-r="${r.id}">${b.readings.length > 1 ? `<div class="rate"><b>${i ? i + 1 + 'e' : '1re'} lecture</b>${r.rating != null ? stars(r.rating, 1) : ''}</div>` : ''}<div class="two"><label>Début, si tu veux<input type="date" max="${today()}" data-rf="start" value="${esc(r.start)}"></label>${r.end ? '' : `<label>Fin<input type="date" max="${today()}" data-rf="end" value=""></label>`}</div>${r.end && !(done && r === l) ? whenBox(r.id, r.end, r.stop ? 'Abandonné' : 'Fini') : ''}<button class="link" data-a="delread" data-r="${r.id}">Supprimer cette lecture</button></div>`).join('')}` : ''}
  ${b.status === 'lu' ? '<div class="row"><button class="btn alt" data-a="reread">Relire ce livre</button></div>' : ''}
  <details ${ui.openEdit === id ? 'open' : ''}><summary>Modifier la fiche</summary>${field('title', 'Titre', b.title)}${field('author', 'Auteur', b.author)}<div class="two">${field('pages', 'Pages', b.pages, 'number', 'inputmode="numeric" min="1"')}${field('isbn', 'ISBN', b.isbn, 'text', 'inputmode="numeric"')}</div>${field('reco', 'Conseillé par', b.reco)}
  ${/openapi\.bnf\.fr/.test(b.cover) ? `<p class="soft small" style="margin-top:12px">Couverture : Bibliothèque nationale de France, récupérée le ${new Date(b.coverAt || Date.now()).toLocaleDateString('fr-FR')}.</p>` : ''}
  <button class="btn danger" data-a="delbook" style="margin-top:14px">Supprimer ce livre</button></details>`;
};

V.ajouter = lid => {
  const l = lid && lid !== 'alire' && S.lists[lid];
  return `${l ? `${backLink('#/liste/' + l.id, esc(l.name))}<div class="head"><h1>Ajouter à la liste</h1></div>` : band('yel', 'Ajouter un livre')}
  <div class="seg" role="group" aria-label="Où ranger ce livre">${['lu', 'lire'].map(k => `<button data-a="addto" data-v="${k}" aria-pressed="${ui.addTo === k}">${STATUS[k]}</button>`).join('')}</div><div id="when" ${ui.addTo === 'lu' ? '' : 'hidden'}>${whenBox('new', ui.addWhen || '0000')}</div>
  <form data-s="search" style="margin-top:14px"><input type="search" name="q" enterkeyhint="search" autocomplete="off" placeholder="Titre, auteur ou ISBN" aria-label="Titre, auteur ou ISBN" autocorrect="off" spellcheck="false" value="${esc(ui.sq || '')}"></form>
  <div class="row"><button class="btn alt" data-a="scan">Scanner le code-barres</button></div>
  <div id="scan"></div><div id="out" aria-live="polite"></div>
  <details><summary>Saisir le livre à la main</summary><form data-s="manual"><label>Titre<input name="t" required></label><label>Auteur<input name="a"></label><label>Nombre de pages<input name="p" type="number" inputmode="numeric" min="1"></label><div class="row"><button class="btn">Ajouter</button></div></form></details>`;
};

V.reglages = () => {
  const all = books(), miss = all.filter(b => !b.cover);
  return `${backLink('#/', 'Lectures')}<div class="head"><h1>Réglages</h1></div>
  <h2 style="margin-top:8px">Couvertures</h2>${jobHtml() || `<p>${all.length - miss.length} sur ${all.length} trouvées.</p>${miss.length ? `<p class="soft small" style="margin-top:6px">Sans couverture : ${esc(miss.map(b => b.title).join(', '))}.</p><div class="row"><button class="btn alt" data-a="enrich">Chercher les manquantes</button></div>` : ''}<div class="row"><button class="btn alt" data-a="redo">Préférer Apple Books partout</button></div>`}
  <h2>Sauvegarde</h2><p>Tes données sont sur ce téléphone. Exporte-les de temps en temps dans Fichiers ou iCloud Drive.</p><p class="soft small" style="margin-top:6px">${cfg.exported ? 'Dernier export le ' + new Date(cfg.exported).toLocaleDateString('fr-FR') + (cfg.edits ? `, ${pl(cfg.edits, 'changement')} depuis.` : '.') : 'Aucun export pour l’instant.'}</p>
  <div class="row"><button class="btn" data-a="export">Exporter</button><button class="btn alt" data-a="import">Importer</button></div>
  <div id="restore" tabindex="-1">${ui.incoming ? restoreHtml() : ''}</div>
  <h2>Copies sur ce téléphone</h2><p>L’appli garde ses dernières copies : une par semaine, et une avant chaque restauration.</p><div id="snaps"><p class="soft small">Chargement…</p></div>
  ${trash().length ? `<h2>Livres supprimés</h2><p class="soft small">Gardés 30 jours.</p>${trash().map(b => `<div class="item"><span class="grow"><b>${esc(b.title)}</b><span class="soft">${esc(b.author)}</span></span><button class="link" data-a="untrash" data-b="${b.id}">Remettre</button></div>`).join('')}` : ''}
  <h2>Synchronisation automatique</h2>${cfg.token ? `<p>Reliée à ${esc(cfg.repo)}.</p><p class="soft small" id="syncs">${esc(syncMsg())}</p><div class="row"><button class="btn alt" data-a="sync">Synchroniser maintenant</button><button class="link" data-a="unsync">Déconnecter</button></div>`
    : `<p>Facultatif : enregistre une copie à chaque modification dans un dépôt GitHub privé. Le fichier README du dépôt marque-page explique comment créer le jeton.</p><form data-s="sync"><label>Dépôt privé<input name="repo" required placeholder="ton-nom/mes-lectures" autocapitalize="off" autocorrect="off" spellcheck="false" pattern="[^\\/\\s]+\\/[^\\/\\s]+"></label><label>Jeton d’accès<input name="token" type="password" required autocomplete="off"></label><div class="row"><button class="btn">Activer</button></div><p id="serr" role="alert" style="color:var(--deep);margin-top:8px"></p></form>`}
  <details><summary>Catalogues</summary><p>${Object.keys(SRC).map(k => `${SRC[k][0]} : ${health[k] || 'pas encore interrogé'}`).join('<br>')}</p><button class="btn alt" data-a="probe" style="margin:12px 0">Tester les catalogues</button><p class="soft small"> Si Google refuse souvent les recherches, colle ici une clé d’API gratuite.</p><label>Clé d’API Google Books<input data-cfg="gkey" value="${esc(cfg.gkey)}" autocapitalize="off" autocorrect="off"></label></details>`;
};

const trash = () => Object.values(S.books).filter(b => b.del && b.title).sort((a, b) => b.delAt - a.delAt);
/* Import dans une bibliothèque déjà remplie : on montre ce qui va changer, puis on choisit */
function compare(d) {
  const t = { add: 0, back: 0, diff: 0, keep: 0 }, strip = b => JSON.stringify([b.title, b.author, b.status, b.comment, b.page, b.reco, b.readings, b.quotes, b.own ? b.cover : 0]);
  for (const b of Object.values(d.books)) if (!b.del) { const a = S.books[b.id]; if (!a) t.add++; else if (a.del) t.back++; else if (strip(a) !== strip(b)) t.diff++; }
  t.keep = books().filter(b => !d.books[b.id] || d.books[b.id].del).length; return t;
}
function restoreHtml() {
  const { d, name } = ui.incoming, n = Object.values(d.books).filter(b => !b.del).length, t = compare(d);
  return `<div class="note"><p><b>${esc(name)}</b> : ${pl(n, 'livre')}.</p>
  <p style="margin-top:10px"><b>Restaurer</b> remet ces livres dans l’état de la sauvegarde${t.back || t.diff ? ` : ${[t.back && `${pl(t.back, 'livre supprimé').replace('livre supprimés', 'livres supprimés')} de retour`, t.diff && `${pl(t.diff, 'livre')} modifié${t.diff > 1 ? 's' : ''} depuis, remis comme avant`].filter(Boolean).join(', ')}` : ''}.${t.keep ? ` ${t.keep > 1 ? `Les ${t.keep} livres absents` : 'Le livre absent'} du fichier rest${t.keep > 1 ? 'ent' : 'e'} en place.` : ''}</p>
  <p style="margin-top:10px"><b>Compléter</b> ajoute seulement ce qui manque${t.add ? ` (${pl(t.add, 'livre')})` : ''} et garde partout ta version la plus récente.</p>
  <div class="row"><button class="btn" data-a="dorestore">Restaurer</button><button class="btn alt" data-a="domerge">Compléter</button><button class="link" data-a="norestore">Annuler</button></div></div>`;
}
async function showSnaps() {
  const l = (await idb('readonly', s => s.get('snaps')).catch(() => null)) || [], e = $('#snaps'); if (!e) return;
  e.innerHTML = l.length ? l.map((x, i) => `<div class="item"><span class="grow"><b>${new Date(x.at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}</b><span class="soft">${pl(x.n, 'livre')}, ${esc(x.why)}</span></span><button class="link" data-a="snap" data-v="${i}">Ouvrir</button></div>`).join('') : '<p class="soft small">Aucune copie pour l’instant.</p>';
}
async function restore(d) { // les fiches du fichier sont redatées : elles gagnent aussi sur la copie GitHub
  await snapshot('avant restauration'); const now = Date.now();
  for (const k of ['books', 'lists']) for (const x of Object.values(d[k])) if (!x.del) { const a = S[k][x.id]; S[k][x.id] = { ...x, u: now }; if (a && !a.del && k === 'books') for (const f of AUTO) if (!x[f] && a[f]) S[k][x.id][f] = a[f]; }
  trail = null; later(); return flush();
}

/* ---------- Navigation ---------- */
let cur = '', scrolls = {}, pos = 0, path_ = [], swapping = false;
const tabOf = h => { const p = h.replace(/^#\/?/, '').split('/'); return p[0] === '' ? 'lectures' : p[0] === 'liste' ? (p[1] === 'alire' ? 'alire' : 'listes') : p[0] === 'explorer' ? 'listes' : ['alire', 'listes', 'citations', 'stats'].includes(p[0]) ? p[0] : ''; };
/* Aller à un écran en remplaçant l'actuel (formulaire rempli, livre supprimé) : le retour ne ramène pas dans le vide */
function leave(h) { if (h === (location.hash || '#/')) return render(true); if (path_[pos - 1] === h) return history.back(); swapping = true; location.replace(h); }
const parts = () => location.hash.replace(/^#\/?/, '').split('/');
function render(keep) {
  let [p, id] = parts(); if (p === 'liste' && id === 'alire') p = 'alire'; if (p === 'bilan') p = 'stats'; const name = V[p] && !['piles', 'quotes'].includes(p) ? p : 'lectures', y = scrollY;
  stopScan(); colors(); document.documentElement.dataset.s = name; app.innerHTML = V[name](id);
  $$('#nav [data-t]').forEach(a => (a.dataset.t === name || (a.dataset.t === 'listes' && /^(liste|explorer)$/.test(name))) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (!tabOf(location.hash) && !['reglages'].includes(name)) { let t = ''; for (let i = pos; i >= 0 && !t; i--) t = tabOf(path_[i] || '#/x'); $(`#nav [data-t=${t || 'lectures'}]`).setAttribute('aria-current', 'true'); }
  const f = $('#fab'); f.hidden = !['lectures', 'alire', 'listes', 'citations', 'stats'].includes(name); f.href = name === 'alire' ? '#/ajouter/alire' : '#/ajouter';
  if (keep) scrollTo(0, y); else { scrollTo(0, scrolls[location.hash] || 0); app.focus({ preventScroll: true }); }
  if (name === 'ajouter') { showResults(); }
  if (/^(listes|explorer)$/.test(name) && !ready) loadReady().then(() => { const e = $('#ready'); if (e) e.innerHTML = readyHtml(); else if (parts()[0] === 'explorer') render(true); }).catch(() => { const e = $('#ready'); if (e) e.innerHTML = '<p class="soft">Listes indisponibles pour l’instant.</p>'; });
  if (name === 'livre' && book() && !book().del) { fillSummary(book()); $$('.grows').forEach(grow); }
  if (name === 'reglages') showSnaps();
  if (name === 'auteur' && !found.has(authorName())) findAuthor(authorName());
}
addEventListener('scroll', () => { if (cur === location.hash) scrolls[cur] = scrollY; }, { passive: true });
addEventListener('hashchange', () => {
  const h = location.hash || '#/', i = history.state?.i, back = i != null;
  if (back) pos = i; else { if (!swapping) pos++; path_.length = pos; path_[pos] = h; history.replaceState({ i: pos }, ''); }
  swapping = false; cur = location.hash;
  if (!back) { if (/livre|ajouter|auteur|liste\//.test(cur)) scrolls[cur] = 0; ui.left = ''; if (/ajouter/.test(cur)) { ui.addTo = parts()[1] ? 'lire' : 'lu'; ui.addWhen = ''; if (!ui.keepq) { ui.sq = ''; ui.results = []; ui.serr = ''; } ui.keepq = 0; } }
  ui.openEdit = null; ui.gopen = null; ui.pageFor = null; for (const k in drafts) if (!draftFull(k, drafts[k])) delete drafts[k]; saveDrafts(); render();
});
history.scrollRestoration = 'manual';
let lastW = innerWidth; addEventListener('resize', () => { if (innerWidth !== lastW) { lastW = innerWidth; if (ui.view === 'etagere') refresh(); } });
const paint = b => { colors(); $$(`[data-c="${b.id}"]`).forEach(e => e.outerHTML = cover(b, e.dataset.k)); };
const grow = t => { t.style.height = 'auto'; t.style.height = Math.max(110, t.scrollHeight + 4) + 'px'; };
/* Rien ne doit redessiner l'écran tant qu'une saisie est en cours, même clavier replié */
const busy = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || !!scanner || !!$('#cv > *') || !!ui.pageFor || $$('form input, form textarea', app).some(t => t.value !== t.defaultValue && t.type !== 'search') || !!(drafts[parts()[1]] && $('#qf form'));
const refresh = () => { if (!busy()) render(true); };
let toastT, toastFn; function toast(m, act, fn) {
  const t = $('#toast'); toastFn = fn || null; t.innerHTML = `<span>${esc(m)}</span>${act ? `<button data-a="toast">${esc(act)}</button>` : ''}`; t.classList.toggle('act', !!act); t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(hideToast, act ? 8000 : 4000);
}
const hideToast = () => { $('#toast').classList.remove('show'); toastFn = null; };
document.addEventListener('load', e => { if (e.target.tagName === 'IMG' && e.target.closest('.cover') && /^https/.test(e.target.src)) navigator.serviceWorker?.controller?.postMessage({ keep: e.target.src }); }, true);
// image absente : on garde la couverture typographique
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.remove(); }, true);

/* ---------- Catalogue ---------- */
const getJson = async (url, opt) => { const c = new AbortController(), t = setTimeout(() => c.abort(), 15000); try { const r = await fetch(url, { ...opt, signal: c.signal }); if (!r.ok) throw Error('HTTP ' + r.status); return await r.json(); } finally { clearTimeout(t); } };
const olCover = i => i > 0 ? `https://covers.openlibrary.org/b/id/${i}-L.jpg` : '';
const FIELDS = 'key,title,author_name,author_alternative_name,cover_i,number_of_pages_median,editions,editions.key,editions.title,editions.cover_i,editions.number_of_pages,editions.isbn,editions.language';
const isIsbn = s => /^(97[89])?\d{9}[\dXx]$/.test(s.replace(/[\s-]/g, ''));
const plain = s => s.replace(/[’‘]/g, "'").replace(/["«»:()[\]{}*?~^\\/!+&|]/g, ' ').replace(/\s+/g, ' ').trim();
async function olSearch(q, n = 10, typing, by) {
  const p = by ? '' : isIsbn(q) ? 'isbn:' + q : plain(q) + (typing && /[\p{L}\p{N}]{3,}$/u.test(plain(q)) ? '*' : '');
  const d = await getJson(`https://openlibrary.org/search.json?${by ? 'sort=editions&author=' + encodeURIComponent(plain(q)) : 'q=' + encodeURIComponent(p)}&lang=fr&limit=${n}&fields=${FIELDS}`);
  return (d.docs || []).map(x => { const e = x.editions?.docs?.[0] || {}, isFr = [].concat(e.language || []).includes('fre'); return { title: e.title || x.title, alt: x.title, author: x.author_name?.[0] || '', names: [...(x.author_name || []), ...(x.author_alternative_name || [])], pages: e.number_of_pages || x.number_of_pages_median || null, cover: olCover(e.cover_i > 0 ? e.cover_i : x.cover_i), fr: isFr && e.cover_i > 0, isFr, isbn: e.isbn?.find(i => i.length === 13) || '', ol: x.key }; });
}
async function gbSearch(q, n = 10, typing, by) {
  const d = await getJson(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(by ? `inauthor:"${plain(q)}"` : isIsbn(q) ? 'isbn:' + q : plain(q))}&langRestrict=fr&maxResults=${n}${cfg.gkey ? '&key=' + encodeURIComponent(cfg.gkey) : ''}`);
  return (d.items || []).map(({ volumeInfo: v }) => ({ title: v.title || '', alt: '', author: v.authors?.[0] || '', names: v.authors || [], pages: v.pageCount || null, cover: (v.imageLinks?.thumbnail || '').replace('http:', 'https:').replace('&edge=curl', ''), fr: true, desc: v.description || '', pub: v.publisher || '', year: (v.publishedDate || '').slice(0, 4), isbn: v.industryIdentifiers?.find(i => i.type === 'ISBN_13')?.identifier || '' })).filter(x => x.title);
}
async function apSearch(q, n = 10) { // Apple Books, boutique française
  if (isIsbn(q)) return [];
  const d = await getJson(`https://itunes.apple.com/search?term=${encodeURIComponent(plain(q))}&media=ebook&entity=ebook&country=fr&limit=${n}&site=${encodeURIComponent(location.host)}`);
  return (d.results || []).filter(x => x.trackName).map(x => ({ title: x.trackName, alt: '', author: x.artistName || '', names: [x.artistName || ''], pages: null, cover: (x.artworkUrl100 || '').replace(/\/\d+x\d+bb/, '/600x600bb'), fr: true, isbn: '', price: x.price, year: '', desc: x.description || '' }));
}
async function bnfSearch(q, n = 10) { // catalogue général de la BnF, notices Dublin Core
  const c = isIsbn(q) ? `bib.isbn all "${q}"` : `bib.anywhere all "${plain(q)}" and bib.doctype all "a"`, ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 15000);
  let x; try { const a = await fetch(`https://catalogue.bnf.fr/api/SRU?version=1.2&operation=searchRetrieve&recordSchema=dublincore&maximumRecords=${n * 2}&query=${encodeURIComponent(c)}`, { signal: ctl.signal }); if (!a.ok) throw Error('HTTP ' + a.status); x = new DOMParser().parseFromString(await a.text(), 'text/xml'); } finally { clearTimeout(t); }
  return [...x.getElementsByTagNameNS('*', 'dc')].map(d => {
    const g = k => [...d.getElementsByTagNameNS('*', k)].map(e => e.textContent.trim()), who = (g('creator')[0] || '').replace(/\s*\(.*$/, '').replace(/\.\s.*$/, '').split(',').map(z => z.trim()), author = who.length > 1 ? who[1] + ' ' + who[0] : who[0], ids = g('identifier').join(' ');
    const isbn = isbn13((ids.match(/ISBN\s*([\dXx-]{10,17})/) || [])[1]), ark = (ids.match(/ark:\/12148\/cb\w+/) || [])[0], pages = +(g('format').join(' ').match(/(\d{2,4}) p\b/) || [])[1] || null;
    return { title: (g('title')[0] || '').split(' / ')[0].replace(/\s*\[.*?\]/g, '').trim(), alt: '', author, names: [author], pages, cover: '', fr: true, isbn, ark, pub: g('publisher')[0] || '', year: (g('date')[0] || '').match(/\d{4}/)?.[0] || '' };
  }).filter(z => z.title);
}
const isbn13 = v => { v = (v || '').replace(/[^\dXx]/g, ''); if (v.length === 13) return v; if (v.length !== 10) return ''; const b = '978' + v.slice(0, 9), k = [...b].reduce((a, c, i) => a + c * (i % 2 ? 3 : 1), 0); return b + (10 - k % 10) % 10; };
/* Les fiches de lecture et résumés encombrent les résultats et ont de fausses couvertures */
const STUDY = /fiche de lecture|analyse (de|du|d’|d')|résumé|questionnaire|commentaire composé|dossier|profil d|lepetitlitteraire|summary|study guide|sparknotes/i;
const SRC = { ap: ['Apple Books', apSearch], ol: ['Open Library', olSearch], gb: ['Google Books', gbSearch], bnf: ['Bibliothèque nationale de France', bnfSearch] }, health = {}, cache = new Map();
async function ask(k, q, n, typing, by) {
  const id = [k, n, !!typing, !!by, norm(q)].join('|'); if (cache.has(id)) return cache.get(id);
  try { const r = (await SRC[k][1](q, n, typing, by)).filter(x => STUDY.test(q) || !STUDY.test(x.title + ' ' + x.author)); health[k] = 'répond'; if (cache.size > 200) cache.clear(); cache.set(id, r); return r; }
  catch (e) { health[k] = /HTTP (429|403)/.test(e.message) ? 'refuse pour l’instant (quota atteint)' : navigator.onLine === false ? 'hors connexion' : 'ne répond pas'; throw e; }
}
let searchN = 0;
/* Suggestions pendant la frappe. Les sources arrivent l'une après l'autre : on ajoute à la suite, sans déplacer ce qui est déjà affiché. */
const relevant = (q, x) => { const w = norm(q).split(' ').filter(t => t.length > 1), t = norm([x.title, x.alt, ...x.names].join(' ')).split(' '); return !w.length || w.filter(a => t.some(b => b.startsWith(a))).length / w.length >= .6; };
async function search(q) {
  q = q.trim(); if (q === ui.sq && (ui.results.length || ui.busy)) return; const n = ++searchN; ui.sq = q; ui.serr = '';
  if (norm(q).length < 3) { ui.busy = false; ui.results = []; showResults(); return; }
  const isbn = isIsbn(q) ? q.replace(/[\s-]/g, '') : ''; let first = true, bad = 0; ui.busy = true; showResults();
  const key = x => workKey(x.title) + '|' + surname(x.author);
  await Promise.all(Object.keys(SRC).map(async k => {
    let l = []; try { l = await ask(k, isbn || q, 10, true); } catch { bad++; }
    if (n !== searchN) return; l = l.filter(x => isbn || relevant(q, x)); if (!l.length) return;
    if (first) { ui.results = []; first = false; }
    for (const x of l) { const same = ui.results.find(y => key(y) === key(x)); if (!same) ui.results.push({ ...x, isbn: isbn || x.isbn }); else { if (x.cover && (!same.cover || (k === 'ap' && x.price >= 2))) same.cover = x.cover; same.pages ||= x.pages; same.isbn ||= x.isbn; } }
    showResults();
  }));
  if (n !== searchN) return; ui.busy = false; if (first) ui.results = [];
  if (!ui.results.length) ui.serr = bad === Object.keys(SRC).length ? 'Les catalogues ne répondent pas. Vérifie ta connexion, ou saisis le livre à la main ci-dessous.' : 'Rien trouvé. Essaie avec le nom de l’auteur, ou saisis le livre à la main ci-dessous.';
  showResults();
}
const peekHtml = (b, i) => `${b.sum ? sumHtml(b.sum) : b.sum === null ? '<p class="soft">Aucun résumé en français trouvé.</p>' : b.sumErr ? '<p class="soft">Résumé indisponible pour l’instant.</p>' : '<p class="soft">Recherche d’un résumé…</p>'}<button class="btn" data-a="pick" data-v="${i}">${ui.addTo === 'lu' ? 'Ajouter à mes livres lus' : 'Ajouter à « À lire »'}</button>`;
function showResults() {
  const out = $('#out'); if (!out) return; if (!ui.sq) { out.innerHTML = ''; return; } const q = norm(ui.sq), mine = q.length > 1 ? books().filter(b => hits(b.title + ' ' + b.author, q)) : [];
  out.innerHTML = (mine.length ? `<h2>Dans ta bibliothèque</h2>${mine.map(b => `<button class="item" data-a="pickmine" data-v="${b.id}">${cover(b, 'mini')}<span class="grow"><b>${esc(b.title)}</b><span class="soft">${esc(b.author)}</span></span></button>`).join('')}` : '')
    + (ui.results.length ? `<h2>Suggestions</h2>${ui.results.slice(0, 24).map((b, i) => mine.some(m => workKey(m.title) === workKey(b.title) && surname(m.author) === surname(b.author)) ? '' : `<div class="sugg"><button class="item" data-a="peek" data-v="${i}" aria-expanded="${b.open ? 'true' : 'false'}">${cover(b, 'mini')}<span class="grow"><b>${esc(b.title)}</b><span class="soft">${esc(b.author)}${b.pages ? `, ${b.pages} pages` : ''}</span></span></button><button class="add" data-a="pick" data-v="${i}" aria-label="Ajouter ${esc(b.title)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg></button>${b.open ? `<div class="peek">${peekHtml(b, i)}</div>` : ''}</div>`).join('')}` : ui.serr ? `<p style="margin-top:20px">${ui.serr}</p>` : ui.busy ? '<p class="soft" style="margin-top:20px">Recherche…</p>' : '');
}
function placed(b) { // après ajout : rejoint la liste demandée
  if (!isApple(b.cover)) completeOne(b);
  const l = parts()[1]; searchN++; ui.busy = false; ui.sq = ''; ui.results = []; ui.serr = '';
  if (l && l !== 'alire' && S.lists[l]) { const L = S.lists[l]; if (!L.items.includes(b.id)) { L.items.push(b.id); touch(L); } toast('Ajouté à ' + L.name); leave('#/liste/' + l); }
  else if (l && ui.addTo === 'lire') { if (b.status !== 'lire') setStatus(b, 'lire'); toast('Ajouté à « À lire »'); leave('#/alire'); }
  else leave('#/livre/' + b.id);
}

/* Page d'un auteur : ses livres dans la bibliothèque, puis les autres, trouvés dans les listes prêtes et les catalogues */
const authorsOf = a => a.split(/ et | & |;/).flatMap(x => { const l = x.split(/,\s+/); return l.length > 1 && l.every(y => y.trim().includes(' ')) ? l : [x]; }).map(x => x.trim()).filter(Boolean);
const authorHtml = a => authorsOf(a).map(x => `<a class="by" href="#/auteur/${encodeURIComponent(x)}">${esc(x)}</a>`).join(', ');
/* Même nom et même initiale de prénom : Fiodor ou Fédor Dostoïevski, mais pas Klaus et Thomas Mann */
const sameAuthor = (a, b) => { const x = who(a), y = who(b); if (!x.length || !y.length) return false; const n = x[x.length - 1], m = y[y.length - 1]; if (!y.includes(n) && !x.includes(m)) return false; const f = x.filter(w => w !== n && w !== m), g = y.filter(w => w !== n && w !== m); return !f.length || !g.length || f.some(w => g.some(z => z[0] === w[0])); };
const by = (a, name) => authorsOf(a).some(x => sameAuthor(x, name)), found = new Map();
async function findAuthor(name) {
  const z = { list: [], busy: true, bad: 0 }, m = new Map(); found.set(name, z); let asked = 0;
  const add = (x, pts, src) => {
    const k = workKey(x.title); if (!k || k === bare(name)) return; let y = m.get(k); if (!y) m.set(k, y = { title: x.title, author: x.author || name, pages: null, cover: '', isbn: '', pts: 0, src: new Set() });
    if (!y.src.has(src)) { y.src.add(src); y.pts += pts; } if (x.cover && (!y.cover || src === 'ap')) y.cover = x.cover; y.pages ||= x.pages; y.isbn ||= x.isbn; if (x.desc) y.desc ||= x.desc;
  };
  const show = () => { z.list = [...m.values()].sort((a, b) => b.pts - a.pts).slice(0, 40); showAuthor(); };
  await loadReady().then(() => { for (const l of ready) for (const x of l.items) if (x[2] && [x[2], ...(x[3] || []).filter(a => a[0] === '@').map(a => a.slice(1))].some(a => by(a, name))) add({ title: x[1], author: x[2] }, 9, 'liste'); show(); }).catch(() => { });
  await Promise.all(['ap', 'ol', 'gb'].map(async k => {
    asked++; let l; try { l = await ask(k, name, 40, false, k !== 'ap'); } catch { z.bad++; return; }
    l.filter(x => x.names.some(a => by(a, name)) && (k !== 'ol' || x.isFr) && !(x.desc && textOf(x.desc).length > 90 && !isFrench(textOf(x.desc)))).forEach((x, i) => add(x, 4 - i / 12 + (x.cover ? 1 : 0) - (/oeuvres|coffret|integrale|anthologie|extrait|pack/.test(norm(x.title)) ? 5 : 0), k)); show();
  }));
  z.busy = false; z.off = z.bad === asked; showAuthor();
}
const authorName = () => { try { return decodeURIComponent(parts()[1] || ''); } catch { return ''; } };
V.auteur = () => {
  const name = authorName(), own = books().filter(b => by(b.author, name)).sort((a, b) => a.title.localeCompare(b.title, 'fr'));
  return `${band('blue who', name, own.length ? `${pl(own.length, 'livre')} dans ta bibliothèque` : '', `<button class="back" data-a="back">${icons.back}Retour</button>`)}
  ${own.length ? `<h2>Dans ta bibliothèque</h2>${own.map(b => row(b, `<br><span class="small">${stateOf(b)}</span>`)).join('')}` : ''}
  <h2>Autres livres</h2><div id="au" aria-live="polite">${authorList(name)}</div>`;
};
function authorList(name) {
  const z = found.get(name); if (!z) return '<p class="soft">Recherche…</p>';
  const lib = libKeys(), l = z.list.map((b, i) => [b, i]).filter(([b]) => !findIn(lib, [0, b.title, name]) && !books().some(m => workKey(m.title) === workKey(b.title) && by(m.author, name)));
  return l.map(([b, i]) => `<div class="sugg one"><button class="item" data-a="aupeek" data-v="${i}" aria-expanded="${!!b.open}">${cover(b, 'mini')}<span class="grow"><b>${esc(b.title)}</b>${b.pages ? `<span class="soft">${b.pages} pages</span>` : ''}</span></button>${b.open ? `<div class="peek">${b.sum ? sumHtml(b.sum) : `<p class="soft">${b.sum === null ? 'Aucun résumé en français trouvé.' : b.sumErr ? 'Résumé indisponible pour l’instant.' : 'Recherche d’un résumé…'}</p>`}<div class="row"><button class="btn" data-a="auadd" data-v="${i}" data-s="lire">À lire</button><button class="btn alt" data-a="auadd" data-v="${i}" data-s="lu">Déjà lu</button></div></div>` : ''}</div>`).join('')
    + (z.busy ? '<p class="soft" style="margin-top:20px">Recherche…</p>' : z.off ? '<p class="soft" style="margin-top:20px">Les catalogues ne répondent pas pour l’instant.</p><button class="link" data-a="auretry">Réessayer</button>' : l.length ? '' : '<p class="soft">Aucun autre livre trouvé en français.</p>');
}
function showAuthor() { const e = parts()[0] === 'auteur' && $('#au'); if (e) e.innerHTML = authorList(authorName()); }

/* Complète couvertures et nombres de pages, une requête par seconde */
let job = null;
const jobHtml = () => job ? `<div class="note" id="job">Recherche des couvertures : ${job.i} sur ${job.n}</div>` : '';
const words = s => norm(s).split(' ').filter(w => w.length > 2 && !['les', 'des', 'une', 'dans', 'sur', 'the'].includes(w));
const KIND = /rouleau|manuscrit|brouillon|abrege|bande dessinee|roman graphique/; // autre version de l'œuvre : ni sa couverture ni son résumé ne conviennent
const titleOk = (a, b) => { if (KIND.test(norm(a)) !== KIND.test(norm(b))) return false; const x = words(a), y = words(b); if (!x.length || !y.length) return norm(a) === norm(b); const c = x.filter(w => y.includes(w)).length; return c / Math.max(x.length, Math.min(y.length, x.length + 3)) >= .6; };
const match = (b, x) => (titleOk(b.title, x.title) || titleOk(b.title, x.alt)) && (!b.author || x.names.some(n => norm(n).split(' ').includes(surname(b.author))));
const wait = ms => new Promise(r => setTimeout(r, ms));
let apLast = 0;
/* On réunit les couvertures de plusieurs éditions, puis on les classe : grand éditeur français, bonnes proportions, image assez grande. */
const HOUSE = /gallimard|folio|livre de poche|\blgf\b|flammarion|\bgf\b|points|seuil|10 ?18|pocket|j ?ai lu|actes sud|babel|grasset|minuit|albin michel|rivages|stock|laffont|calmann|belfond|julliard|fayard|plon|decouverte|l arche|\bpuf\b|presses universitaires|denoel|mercure de france|vauvert|\bcerf\b|payot|gallmeister|zulma|verdier|corti|libretto|phebus|losfeld|bourgois|bouquins|omnibus/;
const bnfCover = x => `https://openapi.bnf.fr/couverture/image/image/recupererImage?${x.isbn ? 'EAN=' + x.isbn : 'idArk=' + x.ark}&couverture=1&taille=originale&largeur=600&hauteur=900`;
const label = x => [x.pub && x.pub.replace(/\s*[(\[].*$/, '').split(/[;:]/)[0].trim(), x.year].filter(Boolean).join(', ');
const prior = c => (HOUSE.test(norm(c.pub)) ? 30 : 0) + (c.fr ? 20 : 0) + ({ bnf: 14, ap: c.price >= 2 ? 70 : -25, gb: 0, ol: 6 }[c.src] || 0) + (c.year > '1995' ? 6 : 0);
const seenImg = new Map();
function probe(url) { // charge l'image pour connaître sa taille ; null si elle n'existe pas
  if (!seenImg.has(url)) seenImg.set(url, new Promise(ok => { const i = new Image(), t = setTimeout(() => { seenImg.delete(url); ok(null); i.src = ''; }, 12000); i.onload = () => { clearTimeout(t); ok({ w: i.naturalWidth, h: i.naturalHeight }); }; i.onerror = () => { clearTimeout(t); ok(null); }; i.src = url; }));
  return seenImg.get(url);
}
const quality = z => { if (!z || z.w < 60) return null; const k = z.w / z.h; return (k > .56 && k < .8 ? 10 : k > .45 && k < .95 ? -10 : -45) + (z.w >= 380 ? 14 : z.w >= 240 ? 8 : z.w >= 150 ? 0 : -18); };
async function gather(b, keys, slow) {
  const title = b.title.replace(/[,(]?\s*(tome|vol\.?|volume)\s+[\divxlc]+\)?\s*$/i, ''), who = surname(b.author), B = { ...b, title }, out = [], info = { pages: null, isbn: '', down: 0 };
  const add = (src, x) => { if (x.cover) out.push({ ...x, src, url: x.cover, text: label(x) }); if (x.isbn || x.ark) out.push({ ...x, src: 'bnf', url: bnfCover(x), text: label(x) }); };
  await Promise.all(keys.map(async k => {
    try {
      if (k === 'ol') {
        let hit; for (const q of [`${title} ${who}`, words(title).join(' ') + ' ' + who]) { const l = await ask('ol', q, 8); hit = l.find(x => match(B, x)) || (who && l.find(x => x.names.some(n => norm(n).split(' ').includes(who)))); if (hit) break; }
        if (!hit) return; const sure = match(B, hit); if (sure) { info.pages ||= hit.pages; if (hit.cover) out.push({ ...hit, src: 'ol', url: hit.cover, text: '' }); }
        const e = await getJson(`https://openlibrary.org${hit.ol}/editions.json?limit=300`);
        for (const x of (e.entries || []).filter(x => x.languages?.some(z => z.key === '/languages/fre') && titleOk(title, x.title))) { info.pages ||= x.number_of_pages || null; add('ol', { fr: true, pub: (x.publishers || [])[0] || '', year: (x.publish_date || '').match(/\d{4}/)?.[0] || '', isbn: isbn13(x.isbn_13?.[0] || x.isbn_10?.[0]), cover: olCover(x.covers?.[0]) }); }
      } else {
        if (k === 'ap' && slow) { await wait(Math.max(0, apLast + 3100 - Date.now())); apLast = Date.now(); } // Apple limite à une vingtaine d'appels par minute
        for (const x of (await ask(k, `${title} ${b.author}`, 10)).filter(x => match(B, x))) { info.pages ||= x.pages; add(k, x); }
      }
    } catch { info.down++; }
  }));
  if (b.isbn) out.push({ src: 'bnf', fr: true, pub: '', isbn: b.isbn, url: bnfCover(b), text: 'Ton édition', mine: 1 });
  const seen = new Set(); info.list = out.filter(c => !seen.has(c.url) && seen.add(c.url)).map(c => ({ ...c, pre: prior(c) + (c.mine ? 12 : 0) })).sort((x, y) => y.pre - x.pre); return info;
}
async function best(list, max = 9) { // s'arrête dès qu'une image nettement bonne est trouvée
  let top = null; for (const c of list.slice(0, max)) { if (top && c.pre + 24 <= top.score) break; const q = quality(await probe(c.url)); if (q != null && (!top || c.pre + q > top.score)) top = { ...c, score: c.pre + q }; } return top;
}
const isApple = u => /mzstatic\.com/.test(u || '');
async function lookup(b, slow) { // Apple Books par défaut (éditions payantes : les gratuites ont des couvertures génériques), sinon la meilleure des autres sources
  const a = await gather(b, ['ap', 'ol', 'bnf'], slow), exact = c => norm(c.title) === norm(b.title);
  for (const c of a.list.filter(c => c.src === 'ap' && c.price >= 2).sort((x, y) => exact(y) - exact(x)).slice(0, 4)) { const q = quality(await probe(c.url)); if (q != null && q >= 0) return { cover: c.url, apple: 1, isbn: a.list.find(x => x.isbn)?.isbn || '', pages: a.pages, down: a.down }; }
  let top = await best(a.list);
  if (!top || top.score < 60) { const z = await gather(b, ['gb'], slow), t2 = await best(z.list); a.pages ||= z.pages; a.down += z.down; if (t2 && (!top || t2.score > top.score)) top = t2; }
  return { cover: top && top.score > -10 ? top.url : '', isbn: top?.isbn || '', pages: a.pages, down: a.down };
}
function apply(b, r, replace) {
  if (S.books[b.id] !== b || b.del) return false; const got = r.cover && r.cover !== b.cover && (!b.cover || (replace && !b.own && r.apple));
  if (got) { if (b.cover) b.old = b.cover; b.cover = r.cover; b.coverAt = today(); } if (!b.pages && r.pages) b.pages = r.pages; if (!b.isbn && r.isbn) b.isbn = r.isbn;
  if (r.down < Object.keys(SRC).length) { (cfg.tried ||= {})[b.id] = Date.now(); saveCfg(); }
  if (got || r.pages) { touchAuto(b); paint(b); } return !!got;
}
async function completeOne(b) { apply(b, await lookup(b), true); }
async function enrich(auto, redo) {
  if (job) return; const old = Date.now() - 7 * 864e5, todo = books().filter(b => redo ? !b.own && !/^data:/.test(b.cover) && !isApple(b.cover) && !(auto === true && cfg.apple?.[b.id]) : !b.cover && !(auto === true && cfg.tried?.[b.id] > old)); if (!todo.length) return;
  job = { i: 0, n: todo.length }; let found = 0, fails = 0; refresh();
  for (const b of todo) {
    const r = await lookup(b, true); if (apply(b, r, redo)) found++; if (redo && r.down < 3) { (cfg.apple ||= {})[b.id] = 1; saveCfg(); }
    fails = r.down >= Object.keys(SRC).length ? fails + 1 : 0; job.i++; const j = $('#job'); if (j) j.textContent = `Recherche des couvertures : ${job.i} sur ${job.n}`;
    if (fails >= 3) break; await wait(1000);
  }
  job = null; if (auto !== true || found) toast(fails >= 3 ? 'Les catalogues ne répondent pas. Nouvel essai à la prochaine ouverture.' : found ? `${pl(found, 'couverture')} ${redo ? 'changée' : 'ajoutée'}${found > 1 ? 's' : ''}` : 'Aucune nouvelle couverture trouvée'); refresh();
}
async function coverChoices(b) {
  const box = $('#cv'); box.innerHTML = `<h2>Choisir la couverture</h2><p id="cvs" role="status">Recherche des éditions…</p><div class="choices" id="cvg"></div>
    <div class="row"><button class="btn alt" data-a="photo">Photographier la mienne</button><button class="btn alt" data-a="closecv">Fermer</button></div>
    <form data-s="link"><label>Ou coller l’adresse d’une image<input name="u" type="url" inputmode="url" placeholder="https://…" autocapitalize="off" autocorrect="off" required></label><div class="row"><button class="btn">Utiliser cette image</button></div></form>`;
  box.scrollIntoView({ block: 'start' }); const g = $('#cvg'), items = [], have = new Set();
  const put = (c, q) => { if (have.has(c.url) || !g.isConnected) return; have.add(c.url); const e = document.createElement('button'); e.dataset.a = 'setcover'; e.dataset.v = c.url; if (c.url === b.cover) e.setAttribute('aria-pressed', 'true'); e.innerHTML = `<img src="${esc(c.url)}" alt=""><span>${esc(c.url === b.cover ? 'Actuelle' : c.text || SRC[c.src]?.[0] || '')}</span>`; const sc = c.pre + q, i = items.findIndex(x => x.sc < sc); if (i < 0) { g.append(e); items.push({ sc, e }); } else { g.insertBefore(e, items[i].e); items.splice(i, 0, { sc, e }); } };
  if (b.cover) put({ url: b.cover, pre: 999 }, 0); if (b.old) put({ url: b.old, pre: 998, text: 'Précédente' }, 0);
  let n = 0; await Promise.all([['ol'], ['bnf'], ['ap'], ['gb']].map(async k => { const l = (await gather(b, k)).list.slice(0, 24); for (let i = 0; i < l.length; i += 5) await Promise.all(l.slice(i, i + 5).map(async c => { const q = quality(await probe(c.url)); if (q != null && q > -40) { put(c, q); n++; } })); }));
  const s = $('#cvs'); if (s) s.textContent = n ? 'Touche celle que tu préfères.' : 'Aucune autre couverture trouvée. Photographie la tienne ou colle l’adresse d’une image.';
}

/* ---------- Résumés ---------- */
/* Textes existants, sans IA : présentation de l'éditeur (Apple Books, Google Books), sinon introduction de Wikipédia. */
function textOf(h) { const d = new DOMParser().parseFromString(String(h).replace(/<br\s*\/?>|<\/p>/gi, '\n'), 'text/html'); return d.body.textContent.replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim(); }
const isFrench = t => { const w = norm(t).split(' '), n = w.filter(x => /^(le|la|les|des|du|et|est|une|un|dans|qui|que|son|sa|ses|au|aux|par|pour)$/.test(x)).length; return w.length > 12 && n / w.length > .16; };
const usable = t => t.length > 90 && isFrench(t) && !/dirigée par la lecture|ebook gratuit|édition numérique réalisée|format professionnel électronique/i.test(t);
const cutText = t => { if (t.length <= 1400) return t; const c = t.slice(0, 1400), i = Math.max(c.lastIndexOf('. '), c.lastIndexOf('\n')); return c.slice(0, i > 700 ? i + 1 : 1400).trim() + ' […]'; };
async function wikiSummary(b) {
  const q = `${plain(b.title)} ${plain(b.author)}`.trim();
  const d = await getJson('https://fr.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*&generator=search&gsrlimit=5&gsrnamespace=0&prop=extracts|info&inprop=url&exintro=1&explaintext=1&exlimit=5&gsrsearch=' + encodeURIComponent(q));
  const who = surname(b.author), l = (d.query?.pages || []).sort((x, y) => x.index - y.index).filter(p => p.extract && titleOk(b.title, p.title.replace(/\s*\(.*\)$/, '')) && !/\((film|série|album|chanson|opéra|homonymie|téléfilm|bande dessinée).*\)$/i.test(p.title) && (!who || norm(p.extract).includes(who)) && (/roman|nouvelle|pièce|théâtre|recueil|essai|livre|ouvrage|poème|récit|conte|texte|œuvre/i.test(p.extract)));
  return l[0] ? { t: cutText(l[0].extract.replace(/\s*\n\s*/g, '\n').trim()), src: 'Wikipédia', url: l[0].fullurl } : null;
}
async function summary(b) {
  const B = { ...b, title: b.title.replace(/[,(]?\s*(tome|vol\.?|volume)\s+[\divxlc]+\)?\s*$/i, '') }, own = b.desc && textOf(b.desc); if (own && usable(own)) return { t: cutText(own), src: 'l’éditeur' };
  let ok = 0;
  for (const k of ['ap', 'gb']) try { const l = (await ask(k, `${B.title} ${B.author}`, 10)).filter(x => match(B, x)).sort((x, y) => (y.price >= 3) - (x.price >= 3)); ok++; for (const x of l) { const t = textOf(x.desc); if (usable(t)) return { t: cutText(t), src: 'l’éditeur, via ' + SRC[k][0] }; } } catch { }
  try { const w = await wikiSummary(B); ok++; if (w) return w; } catch { }
  if (!ok) throw Error('hors connexion'); return null;
}
const sumHtml = z => { const [a, c] = z.t.length > 420 ? [z.t.slice(0, z.t.lastIndexOf(' ', 380)), 1] : [z.t, 0]; return `<p class="sum">${esc(c ? a + '…' : a)}</p>${c ? `<details class="more"><summary>Lire la suite</summary><p class="sum">${esc(z.t.slice(a.length).trim())}</p></details>` : ''}<p class="soft small">${z.src === 'Wikipédia' ? `D’après <a href="${esc(z.url)}" target="_blank" rel="noopener">Wikipédia</a>, licence CC BY-SA` : `Présentation de ${esc(z.src)}`}</p>`; };
async function fillSummary(b, again) {
  const el = () => { const e = $('#sum'); return e && e.dataset.b === b.id ? e : null; }; if (b.sum && !again) return;
  if (!again && cfg.noSum?.[b.id] > Date.now() - 7 * 864e5) { if (el()) el().innerHTML = NOSUM; return; }
  if (el()) el().innerHTML = '<p class="soft">Recherche d’un résumé…</p>';
  try { const z = await summary(b); if (S.books[b.id] !== b || b.del) return; if (z) { b.sum = z; touchAuto(b); } else { (cfg.noSum ||= {})[b.id] = Date.now(); saveCfg(); } if (el()) el().innerHTML = z ? sumHtml(z) : NOSUM; }
  catch { if (el()) el().innerHTML = '<p class="soft">Résumé indisponible hors connexion.</p>'; }
}
const NOSUM = '<p class="soft">Aucun résumé en français trouvé.</p><button class="link" data-a="resum">Chercher à nouveau</button>';

/* ---------- Code-barres ---------- */
let scanner = null;
function stopScan() { if (scanner) { scanner.on = false; scanner.stream?.getTracks().forEach(t => t.stop()); scanner = null; } const s = $('#scan'); if (s) s.innerHTML = ''; }
async function scan() {
  if (scanner) return stopScan();
  const me = scanner = { on: true }, box = $('#scan'); box.innerHTML = '<div style="margin-top:14px"><video playsinline muted autoplay></video><p class="soft" style="margin:8px 0">Place le code-barres au dos du livre dans le cadre.</p><button class="link" data-a="stopscan">Arrêter</button></div>';
  try {
    const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 960 } } });
    if (!me.on) return st.getTracks().forEach(t => t.stop());
    me.stream = st; const v = $('video', box); v.srcObject = st; await v.play();
    if (!window.ZXingWASM) await new Promise((ok, ko) => { const s = document.createElement('script'); s.src = 'zxing.js'; s.onload = ok; s.onerror = ko; document.head.append(s); });
    await ZXingWASM.prepareZXingModule({ overrides: { locateFile: f => f.endsWith('.wasm') ? 'zxing_reader.wasm' : f }, fireImmediately: true });
    const c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
    while (me.on) {
      if (v.videoWidth) {
        c.width = v.videoWidth; c.height = v.videoHeight; x.drawImage(v, 0, 0);
        const r = await ZXingWASM.readBarcodes(x.getImageData(0, 0, c.width, c.height), { formats: ['EAN-13'], tryHarder: true, maxNumberOfSymbols: 4 }), hit = r.find(z => z.isValid && /^97[89]\d{10}/.test(z.text));
        if (!me.on) return;
        if (hit) { const t = hit.text.slice(0, 13); stopScan(); const i = $('form[data-s=search] input'); if (i) i.value = t; return search(t); }
      }
      await new Promise(r => setTimeout(r, 180));
    }
  } catch (e) { if (!me.on) return; stopScan(); toast(e?.name === 'NotAllowedError' ? 'Autorise l’appareil photo pour scanner un livre' : e?.name ? 'Appareil photo indisponible' : 'Lecteur de code-barres indisponible hors connexion'); }
}

/* ---------- Sauvegarde et synchronisation ---------- */
const dump = () => JSON.stringify({ v: 1, books: S.books, lists: S.lists }, null, 1);
async function exportAll() {
  const f = new File([dump()], `marque-page-${today()}.json`, { type: 'application/json' });
  try { if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f] }); else { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1e4); } cfg.exported = Date.now(); cfg.edits = 0; saveCfg(); refresh(); toast('Sauvegarde exportée'); }
  catch (e) { if (e.name !== 'AbortError') toast('Export impossible'); }
}
const pick = (accept, capture) => new Promise(ok => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; if (capture) i.capture = 'environment'; i.style.display = 'none'; document.body.append(i); i.onchange = () => { ok(i.files[0]); i.remove(); }; i.oncancel = () => { ok(null); i.remove(); }; i.click(); });
async function importAll() {
  const f = await pick('.json,application/json'); if (!f) return;
  try {
    const d = clean(JSON.parse(await f.text())); navigator.storage?.persist?.();
    if (!Object.values(d.books).some(b => !b.del)) throw Error('Cette sauvegarde ne contient aucun livre');
    if (!books().length) { await restore(d); return imported(books().length); }
    ui.incoming = { d, name: f.name }; if (parts()[0] === 'reglages') render(true); else location.hash = '#/reglages'; setTimeout(() => $('#restore')?.scrollIntoView({ block: 'start' }), 60);
  } catch (e) { toast(e instanceof SyntaxError ? 'Ce fichier n’est pas une sauvegarde Marque-page' : e.message); }
}
async function imported(n, msg) { // succès annoncé seulement après une écriture réussie
  if (!await flush()) return; if (cfg.token) sync(); ui.incoming = null; toast(msg || `${pl(n, 'livre')} importé${n > 1 ? 's' : ''}`); if (parts()[0]) leave('#/'); else render(); enrich(true).then(() => enrich(true, true));
}
let syncing = false;
const syncMsg = () => syncing ? 'Synchronisation…' : cfg.syncErr || (cfg.synced ? 'Dernière copie le ' + new Date(cfg.synced).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' }) + '.' : '');
const gh = (path, opt = {}) => fetch('https://api.github.com/repos/' + cfg.repo + path, { cache: 'no-store', ...opt, headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json', ...opt.headers } });
const b64 = s => { const u = new TextEncoder().encode(s); let o = ''; for (let i = 0; i < u.length; i += 32768) o += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(o); };
async function sync(retry) {
  if ((syncing && !retry) || !cfg.token) return; syncing = true; const F = '/contents/lectures.json', show = () => { const e = $('#syncs'); if (e) e.textContent = syncMsg(); }; show();
  try {
    let sha, state = { here: false, there: true }; const r = await gh(F);
    if (r.status === 401 || r.status === 403) throw Error('Le jeton est refusé ou expiré. Déconnecte puis reconnecte la synchronisation.');
    if (r.ok) { const j = await r.json(); sha = j.sha; const t = await gh(F, { headers: { Accept: 'application/vnd.github.raw+json' } }); if (!t.ok) throw Error('Lecture de la copie impossible.'); state = merge(clean(JSON.parse(await t.text()))); }
    else if (r.status !== 404) throw Error('GitHub ne répond pas. Nouvel essai à la prochaine ouverture.');
    if (state.here) await flush();
    if (state.there) {
      const at = rev, p = await gh(F, { method: 'PUT', body: JSON.stringify({ message: 'Lectures du ' + today(), content: b64(dump()), sha }) });
      if ((p.status === 409 || p.status === 422) && !retry) return await sync(true);
      if (!p.ok) throw Error(p.status === 403 || p.status === 404 ? 'Le jeton n’a pas le droit d’écrire dans ce dépôt.' : 'Copie refusée par GitHub.');
      cfg.dirty = rev !== at; if (cfg.dirty) { clearTimeout(syncT); syncT = setTimeout(() => sync(), 4000); } // un changement est arrivé pendant l'envoi
    }
    else cfg.dirty = false;
    const was = cfg.syncErr; cfg.synced = Date.now(); cfg.syncErr = ''; saveCfg(); if (state.here || was) refresh();
  } catch (e) { const was = cfg.syncErr; cfg.syncErr = e instanceof TypeError ? 'Hors connexion. La copie se fera plus tard.' : e.message; saveCfg(); if (!was && !parts()[0]) refresh(); }
  finally { syncing = false; show(); }
}
async function connect(repo, token) {
  const old = { ...cfg }; cfg.repo = repo; cfg.token = token; let r;
  try { r = await gh(''); if (!r.ok) throw Error(r.status === 404 ? 'Dépôt introuvable. Vérifie son nom et les droits du jeton.' : 'Jeton refusé par GitHub.'); if (!(await r.json()).private) throw Error('Ce dépôt est public. Choisis un dépôt privé.'); }
  catch (e) { cfg = old; throw e instanceof TypeError ? Error('Pas de connexion.') : e; }
  await saveCfg(); await sync();
}

/* ---------- Gestes ---------- */
const book = () => S.books[parts()[1]];
function finish(b) { ui.pageFor = null; undoable('Bravo ! Marqué comme lu', [['books', b.id, ['status', 'readings', 'page']]], () => { if (b.pages) b.page = b.pages; setStatus(b, 'lu', today()); }); if (parts()[0] === 'livre') render(true); else location.hash = '#/livre/' + b.id; }
function setPage(b, p) { // renvoie false si la page est impossible
  if (b.pages && p > b.pages) { toast(`Ce livre a ${b.pages} pages. Corrige le total si ton édition en a plus.`); return false; }
  b.page = p; touch(b); if (b.pages && p === b.pages) toast('Dernière page !', 'Marquer comme lu', () => finish(b)); return true;
}
const A = {
  back: () => pos > 0 ? history.back() : leave('#/'),
  up: e => leave(e.getAttribute('href')),
  toast: () => { const f = toastFn; hideToast(); f?.(); }, retry: async () => { if (await flush()) toast('Enregistré'); },
  snooze: () => { cfg.snooze = Date.now() + 14 * 864e5; saveCfg(); render(true); },
  addq: () => { const q = ui.q; ui.q = ''; ui.keepq = 1; location.hash = '#/ajouter'; ui.results = []; ui.sq = ''; setTimeout(() => { const i = $('form[data-s=search] input'); if (i) { i.value = q; search(q); } }, 60); },
  page: e => { ui.pageFor = e.dataset.b; render(true); const i = $('.pgf input'); i.focus(); i.select(); },
  finish: e => finish(S.books[e.dataset.b]),
  dorestore: async () => { const { d } = ui.incoming, n = Object.values(d.books).filter(b => !b.del).length; if (await restore(d)) imported(n, `Sauvegarde restaurée : ${pl(n, 'livre')}`); },
  domerge: () => { const n = books().length; merge(ui.incoming.d); later(); const k = books().length - n; imported(k, k ? '' : 'Sauvegarde fusionnée, aucun livre à ajouter'); },
  norestore: () => { ui.incoming = null; render(true); },
  snap: async e => { const x = ((await idb('readonly', s => s.get('snaps'))) || [])[e.dataset.v]; if (!x) return; ui.incoming = { d: clean(JSON.parse(x.data)), name: 'Copie du ' + new Date(x.at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }) }; render(true); $('#restore').scrollIntoView({ block: 'start' }); },
  untrash: e => { const b = S.books[e.dataset.b]; delete b.del; delete b.delAt; touch(b); render(true); toast('Livre remis dans ta bibliothèque'); },
  filter: e => { ui.filter = ui.filter === e.dataset.v ? 'tout' : e.dataset.v; render(true); },
  view: e => { ui.view = cfg.view = e.dataset.v; saveCfg(); render(true); },
  year: e => { ui.year = e.dataset.v; ui.bar = null; render(true); },
  bar: e => { ui.bar = ui.bar === +e.dataset.v ? null : +e.dataset.v; render(true); },
  tonote: () => { ui.filter = 'noter'; ui.q = ''; location.hash = '#/'; },
  addto: e => { ui.addTo = e.dataset.v; $$('[data-a=addto]').forEach(x => x.setAttribute('aria-pressed', x === e)); $('#when').hidden = ui.addTo !== 'lu'; showResults(); },
  scan, stopscan: stopScan,
  pick: e => { const x = ui.results[e.dataset.v]; placed(newBook({ title: x.title, author: x.author, pages: x.pages, cover: x.cover, isbn: x.isbn, ...(x.sum ? { sum: x.sum } : {}) }, ui.addTo)); },
  peek: async e => { const b = ui.results[e.dataset.v]; b.open = !b.open; showResults(); if (b.open && b.sum === undefined) { b.sumErr = 0; try { b.sum = await summary(b); } catch { b.sumErr = 1; } if (ui.results.includes(b)) showResults(); } },
  aupeek: async e => { const b = found.get(authorName()).list[e.dataset.v]; b.open = !b.open; showAuthor(); if (b.open && b.sum === undefined) { b.sumErr = 0; try { b.sum = await summary(b); } catch { b.sumErr = 1; } showAuthor(); } },
  auadd: e => { const x = found.get(authorName()).list[e.dataset.v], lu = e.dataset.s === 'lu'; ui.addWhen = ''; const b = newBook({ title: x.title, author: x.author, pages: x.pages, cover: x.cover, isbn: x.isbn, ...(x.sum ? { sum: x.sum } : {}) }, lu ? 'lu' : 'lire'); if (!isApple(b.cover)) completeOne(b); render(true); toast(lu ? 'Ajouté à tes lectures' : 'Ajouté à « À lire »', 'Ouvrir', () => { location.hash = '#/livre/' + b.id; }); },
  auretry: () => { const n = authorName(); found.delete(n); findAuthor(n); showAuthor(); },
  left: e => { ui.left = e.dataset.v; ui.gopen = null; render(true); },
  gadd: e => gAdd(e.dataset.v), gnodate: e => gAdd(e.dataset.v, '0000'),
  wmode: e => { const id = e.dataset.r, m = e.dataset.v; if (e.getAttribute('aria-pressed') === 'true') return; hideToast();
    if (id === 'new') { const v = whenTo(id, ui.addWhen || '0000', m); ui.addWhen = v; $('#when').innerHTML = whenBox('new', v); return; }
    const b = book(), r = b.readings.find(r => r.id === id); r.end = whenTo(id, r.end, m); if (r.end.length > 4 && r.start > r.end) r.start = ''; trail = null; touch(b); render(true); },
  gopen: async e => {
    const i = +e.dataset.v; ui.gopen = ui.gopen === i ? null : i; render(true); if (ui.gopen == null) return;
    const x = gItem(i), k = keyOf(x.t, x.a), fake = { id: 'g', title: x.t, author: x.a }, show = () => { const p = $('#gpeek'); if (p && ui.gopen === i) p.innerHTML = gpeek(gItem(i)); };
    if (x.b?.sum || x.b?.cover) guide.set(k, { sum: x.b.sum, cover: x.b.cover }); if (guide.has(k)) return show();
    const z = { wait: 1 }; guide.set(k, z);
    await Promise.all([summary(fake).then(s => { z.sum = s; }, () => { z.err = 1; }).then(() => { z.wait = 0; show(); }), lookup(fake).then(l => { z.cover = l.cover; show(); }, () => { })]);
    if (z.err && !z.sum) guide.delete(k);
  },
  resum: () => fillSummary(book(), true),
  pickmine: e => { const b = S.books[e.dataset.v]; if (parts()[1]) placed(b); else location.hash = '#/livre/' + b.id; },
  status: e => { const b = book(), s = e.dataset.v; if (b.status === s) return; const n = b.readings.length; undoable('…', [['books', b.id, ['status', 'readings', 'page']]], () => setStatus(b, s)); const m = s === 'cours' && b.readings.length > Math.max(1, n) ? 'Nouvelle lecture commencée' : { lire: 'Remis dans À lire', cours: 'En cours', lu: 'Marqué comme lu', stop: 'Marqué comme abandonné' }[s]; $('#toast span').textContent = m; render(true); },
  unrate: () => { const b = book(); undoable('Note effacée', [['books', b.id, ['readings']]], () => { last(b).rating = null; touch(b); }); render(true); },
  reread: () => { const b = book(); trail = null; undoable('Nouvelle lecture commencée', [['books', b.id, ['status', 'readings', 'page']]], () => setStatus(b, 'cours')); trail = null; render(true); },
  delread: e => { const b = book(); undoable('Lecture supprimée', [['books', b.id, ['status', 'readings', 'page']]], () => { b.readings = b.readings.filter(r => r.id !== e.dataset.r); syncStatus(b); touch(b); }); render(true); },
  inlist: e => { const l = S.lists[e.dataset.l], b = book(), on = l.items.includes(b.id); l.items = on ? l.items.filter(i => i !== b.id) : [...l.items, b.id]; touch(l); e.setAttribute('aria-pressed', !on); },
  editq: e => { const b = book(), q = b.quotes.find(x => x.id === e.dataset.q); if (!drafts[b.id] || !draftFull(b.id, drafts[b.id]) || q) drafts[b.id] = { q: q?.id || '', x: q?.text || '', p: q?.page || '' }; $('#qf').innerHTML = qForm(b, drafts[b.id]); $('#qf textarea').focus(); $('#qf').scrollIntoView({ block: 'center' }); },
  cancelq: () => { const id = book().id, d = drafts[id], full = d && draftFull(id, d); delete drafts[id]; saveDrafts(); document.activeElement?.blur(); render(true); if (full) toast('Brouillon effacé', 'Annuler', () => { drafts[id] = d; saveDrafts(); render(true); }); },
  delq: e => { const b = book(); delete drafts[b.id]; saveDrafts(); undoable('Citation supprimée', [['books', b.id, ['quotes']]], () => { b.quotes = b.quotes.filter(q => q.id !== e.dataset.q); touch(b); }); render(true); },
  share: async e => { const b = S.books[e.dataset.b], q = b.quotes.find(x => x.id === e.dataset.q), text = `« ${q.text} »\n${[b.author, b.title, q.page && 'p. ' + q.page].filter(Boolean).join(', ')}`; try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); toast('Citation copiée'); } } catch { } },
  covers: () => coverChoices(book()), closecv: () => { $('#cv').innerHTML = ''; }, redo: () => { if (confirm('Chercher la couverture Apple Books de tous tes livres ? Celles que tu as choisies ou photographiées ne changent pas, et la précédente reste proposée.')) enrich(false, true); },
  setcover: e => { const b = book(); if (b.cover && b.cover !== e.dataset.v) b.old = b.cover; b.cover = e.dataset.v; b.own = 1; b.coverAt = today(); touch(b); ui.openEdit = null; render(); toast('Couverture changée'); },
  photo: async () => { const b = book(), f = await pick('image/*', true); if (!f) return; try { const u = URL.createObjectURL(f), im = new Image(); im.src = u; await im.decode(); const k = Math.min(1, 420 / im.naturalWidth), c = document.createElement('canvas'); c.width = im.naturalWidth * k; c.height = im.naturalHeight * k; c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(u); b.cover = c.toDataURL('image/jpeg', .75); b.own = 1; touch(b); render(); toast('Couverture changée'); } catch { toast('Photo illisible'); } },
  delbook: () => { const b = book(); undoable('Livre supprimé', [['books', b.id]], () => { S.books[b.id] = { ...b, del: true, delAt: Date.now() }; touch(S.books[b.id]); }); leave('#/'); },
  dellist: e => { const l = S.lists[e.dataset.l]; undoable('Liste supprimée', [['lists', l.id]], () => { S.lists[l.id] = { ...l, del: true }; touch(S.lists[l.id]); }); leave('#/listes'); },
  draw: e => { const all = listItems(S.lists[e.dataset.l]), todo = all.filter(b => b.status === 'lire'), it = todo.length ? todo : all, b = it[Math.floor(Math.random() * it.length)]; $('#drawn').innerHTML = `<h2>Ta prochaine lecture</h2>${row(b)}`; $('#drawn').scrollIntoView({ block: 'center' }); },
  export: exportAll, import: importAll, enrich: () => enrich(), sync: () => sync(),
  probe: async e => { e.disabled = true; cache.clear(); await Promise.allSettled(Object.keys(SRC).map(k => ask(k, 'La Peste Camus', 5))); render(true); const d = $$('details').pop(); d.open = true; d.scrollIntoView(); },
  unsync: () => { delete cfg.token; delete cfg.repo; cfg.synced = 0; cfg.syncErr = ''; cfg.dirty = false; saveCfg(); render(true); toast('Synchronisation arrêtée'); }
};
document.addEventListener('click', e => { const t = e.target.closest('[data-a]'); if (t) { e.preventDefault(); A[t.dataset.a](t); } });
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, v = n => f.elements[n].value.trim();
  switch (f.dataset.s) {
    case 'search': clearTimeout(typeT); f.elements.q.blur(); search(v('q')); break;
    case 'manual': placed(newBook({ title: v('t'), author: v('a'), pages: +v('p') || null }, ui.addTo)); break;
    case 'newlist': { if (!v('n')) return; const l = { id: uid(), name: v('n'), items: [], added: Date.now() }; S.lists[l.id] = l; touch(l); leaveForm(f); location.hash = '#/liste/' + l.id; break; }
    case 'quote': { if (!v('x')) return; const b = book(), q = b.quotes.find(q => q.id === f.dataset.q); if (q) { q.text = v('x'); q.page = v('p'); } else b.quotes.push({ id: uid(), text: v('x'), page: v('p'), at: Date.now() }); touch(b); delete drafts[b.id]; saveDrafts(); document.activeElement?.blur(); render(true); toast('Citation enregistrée'); break; }
    case 'page': { const b = S.books[f.dataset.b], p = posInt(v('p')), t = f.elements.t && posInt(v('t')); if (t) b.pages = t; if (!p) { if (t) touch(b); } else if (!setPage(b, p)) return; ui.pageFor = null; document.activeElement?.blur(); render(true); break; }
    case 'link': { const b = book(), u = v('u'); if (!/^https:\/\//.test(u) || !await probe(u)) { toast('Cette adresse ne donne pas d’image'); return; } if (b.cover) b.old = b.cover; b.cover = u; b.own = 1; touch(b); document.activeElement?.blur(); render(); toast('Couverture changée'); break; }
    case 'sync': { const b = $('.btn', f); b.disabled = true; $('#serr').textContent = ''; try { await connect(v('repo'), v('token')); render(true); toast('Synchronisation activée'); } catch (x) { $('#serr').textContent = x.message; b.disabled = false; } }
  }
});
const leaveForm = f => { document.activeElement?.blur(); f.reset(); };
let typeT;
document.addEventListener('focusin', e => { if (e.target.type === 'number') setTimeout(() => { try { e.target.select(); } catch { } }, 0); });
document.addEventListener('input', e => {
  const t = e.target, d = t.dataset;
  if (t.closest('form[data-s=search]')) { clearTimeout(typeT); typeT = setTimeout(() => search(t.value), 350); }
  if (t.closest('form[data-s=quote]')) { const f = t.closest('form'), id = parts()[1]; drafts[id] = { q: f.dataset.q, x: f.elements.x.value, p: f.elements.p.value }; clearTimeout(draftT); draftT = setTimeout(saveDrafts, 300); }
  if (t.classList.contains('grows')) grow(t);
  if (d.live) { ui[d.live] = t.value; $('#res').innerHTML = d.live === 'q' ? V.piles() : V.quotes(); }
  if (d.f) { const b = book(); if (d.f === 'title' && !t.value.trim()) return; b[d.f] = t.type === 'number' ? posInt(t.value) : t.value; touch(b); $$(`[data-f="${d.f}"]`).forEach(x => { if (x !== t) x.value = t.value; }); }
  if (d.ln && t.value.trim()) { const l = S.lists[d.ln]; l.name = t.value; touch(l); }
  if (d.cfg) { cfg[d.cfg] = t.value.trim(); saveCfg(); }
});
document.addEventListener('change', e => {
  const t = e.target, d = t.dataset, k = d.rf;
  if ('gy' in d) { if (t.value) gAdd(d.gy, t.value); return; }
  if (t.closest('[data-when=new]')) { if (t.value && t.value <= today()) ui.addWhen = t.value; return; }
  if (d.f === 'page') { const b = book(); if (b.pages && b.page > b.pages) toast(`Ce livre a ${b.pages} pages. Corrige le total si ton édition en a plus.`); else if (b.page && b.page === b.pages) toast('Dernière page !', 'Marquer comme lu', () => finish(b)); return; }
  if (!('ry' in d) && !k) return;
  hideToast(); const b = book(), r = b.readings.find(r => r.id === (d.ry || t.closest('[data-when]')?.dataset.when || t.closest('[data-r]').dataset.r));
  if (d.ry) { r.end = t.value; if (r.end.length > 4 && r.start > r.end) r.start = ''; touch(b); t.blur(); render(true); return; }
  // date précise : on enregistre si elle tient debout, l'écran se met à jour quand on quitte le champ
  const v = t.value, start = k === 'start' ? v : r.start, end = k === 'end' ? v : r.end.length > 4 ? r.end : '';
  t.dataset.bad = v > today() ? 'Cette date est dans le futur' : start && end && end < start ? 'La fin est avant le début' : ''; if (t.dataset.bad) return;
  if (k === 'end' && !v && b.status !== 'cours') r.end = r.end.slice(0, 4); else r[k] = v;
  if (k === 'end' && v && b.status === 'cours' && r === last(b)) b.status = 'lu'; trail = null; touch(b);
});
document.addEventListener('focusout', e => { const t = e.target; if (!t.dataset?.rf || !('bad' in t.dataset)) return; const m = t.dataset.bad; delete t.dataset.bad; setTimeout(() => { if (parts()[0] === 'livre' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) render(true); if (m) toast(m + '. Date non changée.'); }, 0); });

/* Étoiles : toucher ou glisser à l'horizontale, par demi-étoile, tout à gauche = 0. Rien n'est enregistré avant de relever le doigt, et un défilement ne compte pas. */
function showRating(v) { const s = $('#stars'), t = document.createElement('div'); t.innerHTML = stars(v); s.innerHTML = t.firstChild.innerHTML; s.setAttribute('aria-valuenow', v ?? 0); s.setAttribute('aria-valuetext', v == null ? 'Pas encore noté' : fr(v) + ' sur 5'); $('#rv').textContent = v == null ? '' : fr(v); $('[data-a=unrate]').hidden = v == null; }
function setRating(v) { const b = book(), l = last(b); if (!l || l.rating === v) return showRating(l?.rating ?? null); const had = l.rating != null, put = () => { l.rating = v; touch(b); }; if (had) undoable(`Note changée : ${fr(v)}`, [['books', b.id, ['readings']]], put); else put(); showRating(v); }
let press = null; const fromX = e => { const r = $('#stars').getBoundingClientRect(), x = (e.clientX - r.left) / r.width; return x < .02 ? 0 : Math.min(5, Math.ceil(x * 10) / 2); };
document.addEventListener('pointerdown', e => {
  if (e.target.closest('#stars')) { press = { x: e.clientX, y: e.clientY, id: e.pointerId, slide: false }; $('#stars').setPointerCapture(e.pointerId); }
  const h = e.target.closest('.handle'); if (h) { const li = h.closest('li'), ol = li.parentNode; h.setPointerCapture(e.pointerId); li.classList.add('drag'); h.onpointermove = m => { const p = li.previousElementSibling, n = li.nextElementSibling; if (p && m.clientY < p.getBoundingClientRect().top + p.offsetHeight / 2) ol.insertBefore(p, n); else if (n && m.clientY > n.getBoundingClientRect().top + n.offsetHeight / 2) ol.insertBefore(n, li); }; h.onpointerup = h.onpointercancel = () => { h.onpointermove = h.onpointerup = h.onpointercancel = null; li.classList.remove('drag'); saveOrder(ol); }; }
});
document.addEventListener('pointermove', e => {
  if (!press || e.pointerId !== press.id) return; const dx = Math.abs(e.clientX - press.x), dy = Math.abs(e.clientY - press.y);
  if (!press.slide && dy > 10 && dy > dx) { press = null; return; } if (dx > 8) press.slide = true; if (press.slide) showRating(fromX(e));
});
document.addEventListener('pointerup', e => { if (!press || e.pointerId !== press.id) return; press = null; if ($('#stars')) setRating(fromX(e)); });
document.addEventListener('pointercancel', () => { if (press) { press = null; if ($('#stars')) showRating(last(book())?.rating ?? null); } });
function saveOrder(ol) { const l = ol.dataset.l === 'alire' ? alire() : S.lists[ol.dataset.l]; l.items = $$('li', ol).map(x => x.dataset.id); touch(l); }
document.addEventListener('keydown', e => {
  const d = { ArrowRight: .5, ArrowUp: .5, ArrowLeft: -.5, ArrowDown: -.5 }[e.key]; if (!d) return;
  if (e.target.id === 'stars') { e.preventDefault(); setRating(Math.max(0, Math.min(5, (last(book())?.rating || 0) + d))); }
  if (e.target.classList.contains('handle') && /Up|Down/.test(e.key)) { e.preventDefault(); const li = e.target.closest('li'), o = li.parentNode; if (d > 0 && li.previousElementSibling) o.insertBefore(li, li.previousElementSibling); else if (d < 0 && li.nextElementSibling) o.insertBefore(li.nextElementSibling, li); e.target.focus(); saveOrder(o); }
});

/* ---------- Démarrage ---------- */
(async () => {
  try { db = await openDb(); const st = await idb('readonly', s => s.get('state')); if (st) S = clean(st); cfg = await idb('readonly', s => s.get('cfg')) || {}; drafts = await idb('readonly', s => s.get('drafts')) || {}; }
  catch { app.innerHTML = '<p>Le stockage du navigateur est bloqué. Quitte la navigation privée, puis rouvre l’application.</p>'; return; }
  ui.view = cfg.view === 'etagere' ? 'etagere' : 'affiche'; cur = location.hash; pos = history.state?.i || 0; path_[pos] = location.hash || '#/'; history.replaceState({ i: pos }, '');
  for (const b of Object.values(S.books)) if (b.del && b.title && Date.now() - b.delAt > 30 * 864e5) S.books[b.id] = { id: b.id, del: true, u: b.u }; // corbeille vidée après 30 jours
  render(); if (cfg.token) sync(); if (books().length && Date.now() - (cfg.snapAt || 0) > 7 * 864e5) snapshot('copie de la semaine'); if (standalone) navigator.storage?.persist?.();
  setTimeout(async () => { await enrich(true); await enrich(true, true); }, 1500);
  if ('serviceWorker' in navigator) {
    const had = navigator.serviceWorker.controller; let once = false;
    navigator.serviceWorker.addEventListener('controllerchange', async () => { if (!had || once || busy() || ui.incoming) return; once = true; await saveDrafts(); if (saveT && !await flush()) return; location.reload(); });
    navigator.serviceWorker.register('sw.js').catch(() => { });
  }
})();
