'use strict';
/* Marque-page : journal de lecture personnel. Aucune dépendance, sauf zxing.js (code-barres). */
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/œ/g, 'oe').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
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
const idb = (mode, fn) => new Promise((ok, ko) => { const t = db.transaction('kv', mode), r = fn(t.objectStore('kv')); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => ko(t.error); });
const openDb = () => new Promise((ok, ko) => { const r = indexedDB.open('marque-page', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
let saveT, syncT;
function flush() { clearTimeout(saveT); saveT = 0; return idb('readwrite', s => s.put(S, 'state')).catch(() => toast('Enregistrement impossible : espace insuffisant sur le téléphone')); }
function touch(rec) {
  rec.u = Date.now();
  clearTimeout(saveT); saveT = setTimeout(flush, 250);
  if (cfg.token) { cfg.dirty = true; saveCfg(); clearTimeout(syncT); syncT = setTimeout(() => sync(), 4000); }
}
const saveCfg = () => idb('readwrite', s => s.put(cfg, 'cfg'));
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (saveT) flush(); } else if (cfg.token) sync(); });
addEventListener('pagehide', () => { if (saveT) flush(); });

function merge(remote) { // pour chaque fiche, la version la plus récente gagne
  let here = false, there = false;
  for (const k of ['books', 'lists']) {
    const r = remote[k] || {};
    for (const id of new Set([...Object.keys(S[k]), ...Object.keys(r)])) {
      const a = S[k][id], b = r[id];
      if (!a || (b && b.u > a.u)) { S[k][id] = b; here = true; } else if (!b || a.u > b.u) there = true;
    }
  }
  return { here, there };
}
function clean(d) { // valide un fichier importé
  if (!d || typeof d !== 'object' || !d.books || typeof d.books !== 'object') throw Error('Ce fichier n’est pas une sauvegarde Marque-page');
  const out = { books: {}, lists: {} }, safe = id => /^[\w-]{1,60}$/.test(id) && id !== '__proto__';
  for (const [id, b] of Object.entries(d.books)) if (safe(id) && b && (b.del || b.title)) out.books[id] = { ...b, id, u: +b.u || 1, status: STATUS[b.status] ? b.status : 'lire', readings: (b.readings || []).map(r => ({ ...r, id: safe(r.id) ? r.id : uid() })), quotes: (b.quotes || []).map(q => ({ ...q, id: safe(q.id) ? q.id : uid() })) };
  for (const [id, l] of Object.entries(d.lists || {})) if (safe(id) && l) out.lists[id] = { ...l, id, u: +l.u || 1, items: Array.isArray(l.items) ? l.items : [] };
  return out;
}

/* ---------- Modèle ---------- */
const books = () => Object.values(S.books).filter(b => !b.del);
const lists = () => Object.values(S.lists).filter(l => !l.del && l.id !== 'alire').sort((a, b) => a.added - b.added);
const last = b => b.readings[b.readings.length - 1];
const rating = b => { for (let i = b.readings.length; i--;) if (b.readings[i].rating != null) return b.readings[i].rating; return null; };
const yearOf = r => r && r.end ? r.end.slice(0, 4) : '';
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
  S.books[b.id] = b; setStatus(b, status || 'lire'); return b;
}
function setStatus(b, s) {
  const r = last(b), open = r && !r.end && !r.stop;
  if (s === 'cours' && !open) { b.readings.push({ id: uid(), start: today(), end: '', rating: null }); b.page = null; }
  if (s === 'lu') { if (open) r.end = today(); else if (r && r.stop) { r.stop = false; r.end = r.end || today(); } else if (!r) b.readings.push({ id: uid(), start: '', end: today(), rating: null }); }
  if (s === 'stop') { if (open) { r.stop = true; r.end = today(); } else if (!r) b.readings.push({ id: uid(), start: '', end: today(), rating: null, stop: true }); else r.stop = true; }
  b.status = s; touch(b);
}

/* Couleur par auteur : une même plume garde sa couleur dans toutes les piles */
const PAL = [['#1F4FA3', '#fff'], ['#B3202F', '#fff'], ['#E8B023', '#14324A'], ['#1D5C49', '#fff'], ['#EBA3B5', '#14324A'], ['#F6F7F3', '#14324A'], ['#58254D', '#fff'], ['#8FBEDD', '#14324A'], ['#D9622B', '#14324A'], ['#14324A', '#fff'], ['#A9C08A', '#14324A']];
let colorMap = {};
function colors() { colorMap = {}; let i = 0; for (const b of books().sort((a, b) => a.added - b.added)) { const k = surname(b.author) || norm(b.title); if (!(k in colorMap)) colorMap[k] = PAL[i++ % PAL.length]; } }
const col = b => { const [c, t] = colorMap[surname(b.author) || norm(b.title)] || PAL[0]; return `--c:${c};--t:${t}`; };
const hash = s => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

/* ---------- Fragments ---------- */
const cover = (b, cls = '') => `<span class="cover ${cls}" style="${col(b)}"><span>${esc(b.title)}<em>${esc(b.author)}</em></span>${b.cover ? `<img src="${esc(b.cover)}" alt="" loading="lazy">` : ''}</span>`;
const STAR = 'M12 1.8l3 6.6 7.2.8-5.4 4.8 1.6 7.1L12 17.4l-6.4 3.7 1.6-7.1L1.8 9.2 9 8.4z';
const starRow = [0, 1, 2, 3, 4].map(i => `<path transform="translate(${i * 24.5})" d="${STAR}"/>`).join('');
function stars(v, small) {
  const W = small ? 100 : 210, x = v == null ? 0 : W * (Math.floor(v) * 24.5 + (v % 1 ? 12 : 0)) / 122;
  const svg = `<svg viewBox="0 0 122 24" preserveAspectRatio="none" aria-hidden="true">${starRow}</svg>`;
  const inner = `<span class="off">${svg}</span><span class="on" style="width:${v === 5 ? W : x}px">${svg}</span>`;
  return small ? `<span class="stars s" role="img" aria-label="${fr(v)} sur 5">${inner}</span>` : `<div class="stars" id="stars" role="slider" tabindex="0" aria-label="Note" aria-valuemin="0" aria-valuemax="5" aria-valuenow="${v ?? 0}" aria-valuetext="${v == null ? 'Pas encore noté' : fr(v) + ' sur 5'}">${inner}</div>`;
}
const shortName = a => (a.match(/(?:\b(?:da|de|di|le|la) )?\S+$/i) || [''])[0];
const spine = b => { const h = hash(b.id + b.title), v = rating(b); return `<a class="spine" href="#/livre/${b.id}" style="${col(b)};--w:${88 + h % 9}%;--x:${(h >>> 4) % 4}%;--h:${Math.round(Math.min(82, Math.max(46, 38 + (b.pages || 150) / 17)))}px"><b>${esc(b.title)}</b><i>${esc(shortName(b.author))}</i>${v != null ? `<span class="tag" aria-label="Note : ${fr(v)} sur 5">${fr(v)}</span>` : ''}</a>`; };
const row = (b, extra = '', attr = '') => `<a class="item" href="#/livre/${b.id}" ${attr}>${cover(b, 'mini')}<span class="grow"><b>${esc(b.title)}</b><span class="soft">${esc(b.author)}</span>${extra}</span></a>`;
const backLink = (href, t) => `<a class="back" href="${href}">${icons.back}${t}</a>`;
const quoteHtml = (q, b, big) => `<article class="quote ${big ? 'big' : ''}"><blockquote>${esc(q.text)}</blockquote><footer><a href="#/livre/${b.id}">${esc(b.title)}${b.author ? ', ' + esc(b.author) : ''}${q.page ? `, p. ${esc(q.page)}` : ''}</a><button class="link" data-a="share" data-b="${b.id}" data-q="${q.id}">Partager</button></footer></article>`;
const field = (k, label, v, type = 'text', more = '') => `<label>${label}<input data-f="${k}" type="${type}" value="${esc(v)}" ${more}></label>`;

/* ---------- Écrans ---------- */
let ui = { view: 'pile', filter: 'tout', q: '', year: '', addTo: 'lire', results: [], find: '' };
const isIos = /iPhone|iPad/.test(navigator.userAgent), standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
const V = {};

V.lectures = () => {
  const all = books();
  if (!all.length) return `<div class="head"><h1>Marque-page</h1><a class="icon" href="#/reglages" aria-label="Réglages">${icons.gear}</a></div>
    ${isIos && !standalone ? `<div class="note"><b>Installe d’abord l’application.</b> Dans Safari, touche Partager, puis « Sur l’écran d’accueil ». Ouvre-la ensuite depuis son icône : ce que tu saisis ici, dans Safari, n’y serait pas repris.</div>` : ''}
    <p class="big" style="margin:26px 0 10px">Aucun livre pour l’instant.</p><p>Récupère tes lectures depuis le fichier « mes-lectures.json », ou ajoute un premier livre.</p>
    <div class="row"><button class="btn" data-a="import">Importer mes lectures</button><a class="btn alt" href="#/ajouter">Ajouter un livre</a></div>`;
  const now = all.filter(b => b.status === 'cours').sort((a, b) => b.u - a.u);
  return `<div class="head"><h1>Lectures</h1><a class="icon" href="#/reglages" aria-label="Réglages">${icons.gear}</a></div>
  ${jobHtml()}
  ${now.map(b => `<a class="now" href="#/livre/${b.id}">${cover(b)}<span class="grow"><b>${esc(b.title)}</b><span class="soft">${esc(b.author)}</span>${b.pages && b.page ? `<span class="bar" style="display:block"><i style="width:${Math.min(100, b.page / b.pages * 100)}%"></i></span><span class="small soft">Page ${esc(b.page)} sur ${esc(b.pages)}</span>` : `<br><span class="small soft">En cours${b.page ? `, page ${esc(b.page)}` : ''}</span>`}</span></a>`).join('')}
  <div style="margin-top:14px"><input type="search" data-live="q" placeholder="Chercher un titre ou un auteur" aria-label="Chercher dans mes lectures" value="${esc(ui.q)}"></div>
  <div class="row"><button class="chip" data-a="filter" data-v="noter" aria-pressed="${ui.filter === 'noter'}">À noter</button><button class="chip" data-a="filter" data-v="stop" aria-pressed="${ui.filter === 'stop'}">Abandonnés</button><button class="chip" data-a="view" aria-pressed="${ui.view === 'grid'}">Couvertures</button></div>
  <div id="res">${V.piles()}</div>`;
};
V.piles = () => {
  const by = {}, q = norm(ui.q);
  for (const b of books()) {
    if (q && !norm(b.title + ' ' + b.author).includes(q)) continue;
    if (ui.filter === 'noter' && (rating(b) != null || b.status !== 'lu')) continue;
    const seen = new Set();
    b.readings.forEach((r, i) => {
      if (!r.end || (ui.filter === 'stop') !== !!r.stop) return;
      const y = yearOf(r); if (seen.has(y)) return; seen.add(y);
      (by[y] ||= []).push({ b, k: r.end.length > 4 ? r.end : y + '-00', i });
    });
  }
  const ys = Object.keys(by).sort().reverse();
  if (!ys.length) return `<p class="soft" style="margin-top:28px">${ui.filter === 'noter' && !q ? 'Tous tes livres lus sont notés.' : ui.filter === 'stop' && !q ? 'Aucun livre abandonné.' : 'Aucun livre ne correspond.'}</p>`;
  return ys.map(y => {
    const l = by[y].sort((a, b) => b.k.localeCompare(a.k) || b.b.added - a.b.added).map(x => x.b);
    return `<h2 class="year">${y}<span>${pl(l.length, 'livre')}</span></h2>` + (ui.view === 'grid' ? `<div class="grid">${l.map(b => `<a href="#/livre/${b.id}" aria-label="${esc(b.title)}">${cover(b)}${rating(b) != null ? stars(rating(b), 1) : ''}</a>`).join('')}</div>` : `<div class="pile">${l.map(spine).join('')}</div>`);
  }).join('');
};

V.listes = () => `<div class="head"><h1>Listes</h1></div>${[alire(), ...lists()].map(l => { const it = listItems(l); return `<a class="item" href="#/liste/${l.id}"><span class="grow"><b>${esc(l.name)}</b><span class="soft">${it.length ? pl(it.length, 'livre') + ' : ' + esc(it.slice(0, 3).map(b => b.title).join(', ')) + (it.length > 3 ? '…' : '') : 'Vide'}</span></span></a>`; }).join('')}
  <form data-s="newlist"><label>Nouvelle liste<input name="n" required maxlength="80" placeholder="Prix Goncourt, vacances, économie…"></label><div class="row"><button class="btn">Créer la liste</button></div></form>`;

V.liste = id => {
  const l = id === 'alire' ? alire() : S.lists[id]; if (!l || l.del) return gone('#/listes', 'Listes');
  const it = listItems(l);
  return `${backLink('#/listes', 'Listes')}<div class="head"><h1>${esc(l.name)}</h1></div>
  ${it.length ? `<ol id="sort" data-l="${l.id}">${it.map(b => `<li data-id="${b.id}" style="display:flex;align-items:center">${row(b, b.reco ? `<br><span class="small soft">Conseillé par ${esc(b.reco)}</span>` : id !== 'alire' ? `<br><span class="small soft">${STATUS[b.status]}</span>` : '')}<button class="handle" aria-label="Déplacer ${esc(b.title)} (flèches haut et bas)">${icons.grip}</button></li>`).join('')}</ol>` : '<p>Cette liste est vide. Ajoute un livre du catalogue ou de ta bibliothèque.</p>'}
  <div class="row"><a class="btn" href="#/ajouter/${l.id}">Ajouter un livre</a>${it.length > 1 ? `<button class="btn alt" data-a="draw" data-l="${l.id}">Tirer au sort</button>` : ''}</div><div id="drawn" aria-live="polite"></div>
  ${id !== 'alire' ? `<details><summary>Modifier la liste</summary><label>Nom<input data-ln="${l.id}" value="${esc(l.name)}"></label><button class="btn danger" data-a="dellist" data-l="${l.id}">Supprimer la liste</button></details>` : ''}`;
};

const allQuotes = () => books().flatMap(b => b.quotes.map(q => ({ q, b }))).sort((a, b) => b.q.at - a.q.at);
V.citations = () => {
  const all = allQuotes(); if (!all.length) return '<div class="head"><h1>Citations</h1></div><p>Aucune citation pour l’instant. Ouvre un livre et touche « Ajouter une citation ».</p>';
  const d = all[hash(today()) % all.length];
  return `<div class="head"><h1>Citations</h1></div>${all.length > 2 ? quoteHtml(d.q, d.b, 1) : ''}<div style="margin-top:22px"><input type="search" data-live="find" placeholder="Chercher dans ${pl(all.length, 'citation')}" aria-label="Chercher une citation" value="${esc(ui.find)}"></div><div id="res">${V.quotes()}</div>`;
};
V.quotes = () => { const f = norm(ui.find), l = allQuotes().filter(({ q, b }) => !f || norm(q.text + ' ' + b.title + ' ' + b.author).includes(f)); return l.map(x => quoteHtml(x.q, x.b)).join('') || '<p class="soft" style="margin-top:20px">Aucune citation ne correspond.</p>'; };

V.bilan = () => {
  const rs = books().flatMap(b => b.readings.filter(r => r.end && !r.stop).map(r => ({ r, b }))), cnt = {};
  rs.forEach(({ r }) => cnt[yearOf(r)] = (cnt[yearOf(r)] || 0) + 1);
  const ys = Object.keys(cnt).sort().reverse(); if (!ys.length) return '<div class="head"><h1>Bilan</h1></div><p>Termine un premier livre pour voir ton bilan.</p>';
  const y = ys.includes(ui.year) || ui.year === 'tout' ? ui.year : (ui.year = ys[0]);
  const sel = rs.filter(x => y === 'tout' || yearOf(x.r) === y), uniq = [...new Set(sel.map(x => x.b))];
  const withP = sel.filter(x => +x.b.pages), pages = withP.reduce((s, x) => s + +x.b.pages, 0);
  const notes = sel.map(x => x.r.rating).filter(v => v != null), avg = notes.length ? (notes.reduce((a, b) => a + b) / notes.length).toFixed(1) : null;
  const h = Array(11).fill(0); notes.forEach(v => h[v * 2]++); const hm = Math.max(1, ...h);
  const au = {}; uniq.forEach(b => { if (b.author) (au[surname(b.author)] ||= { n: 0, b }).n++; });
  const top = Object.values(au).sort((a, b) => b.n - a.n).slice(0, 6), am = top[0]?.n || 1, ym = Math.max(...Object.values(cnt)), re = sel.length - uniq.length;
  return `<div class="head"><h1>Bilan</h1></div><div class="row" style="margin-top:0">${[...ys, 'tout'].map(v => `<button class="chip" data-a="year" data-v="${v}" aria-pressed="${v === y}">${v === 'tout' ? 'Depuis le début' : v}</button>`).join('')}</div>
  <p class="big" style="margin-top:24px">${pl(sel.length, 'lecture')}${y === 'tout' ? '' : ` en ${y}`}${re ? `, dont ${pl(re, 'relecture')}` : ''}.${top[0]?.n > 1 ? ` Surtout ${esc(top[0].b.author)}.` : ''}</p>
  <p class="soft" style="margin-top:8px">${withP.length ? `${pages.toLocaleString('fr-FR')} pages${withP.length < sel.length ? `, d’après ${withP.length} lectures sur ${sel.length} dont le nombre de pages est connu` : ''}.` : 'Le nombre de pages n’est pas encore renseigné.'}</p>
  <h2>Notes${avg ? `, ${fr(avg)} en moyenne` : ''}</h2>${notes.length ? `<div class="histo">${h.map((n, i) => `<div>${n || ''}<i class="${n ? '' : 'z'}" style="height:${n / hm * 90}px"></i>${fr(i / 2)}</div>`).join('')}</div>` : '<p class="soft">Aucune note sur cette période.</p>'}
  <h2>Auteurs</h2>${top.map(a => `<div class="hb"><span>${esc(a.b.author)}</span><i style="${col(a.b)};width:${a.n / am * 100}%"></i><span>${a.n}</span></div>`).join('')}
  <h2>Année par année</h2>${ys.map(v => `<div class="hb"><span>${v}</span><i style="--c:var(--ink);width:${cnt[v] / ym * 100}%"></i><span>${cnt[v]}</span></div>`).join('')}`;
};

const gone = (h, t) => `${backLink(h, t)}<p style="margin-top:20px">Cet élément n’existe plus.</p>`;
V.livre = id => {
  const b = S.books[id]; if (!b || b.del) return gone('#/', 'Lectures');
  const v = rating(b), rated = b.status !== 'lire' || b.readings.length;
  return `<button class="back" data-a="back">${icons.back}Retour</button>
  <div class="hero">${cover(b)}<div class="grow"><h1>${esc(b.title)}</h1><p style="margin-top:8px">${esc(b.author)}</p>${b.pages ? `<p class="soft small">${esc(b.pages)} pages</p>` : ''}</div></div>
  <div class="seg" role="group" aria-label="Statut">${Object.entries(STATUS).map(([k, t]) => `<button data-a="status" data-v="${k}" aria-pressed="${b.status === k}">${t}</button>`).join('')}</div>
  ${rated ? `<div class="rate" style="margin-top:18px">${stars(v)}<output id="rv">${v == null ? '' : fr(v)}</output><button class="link" data-a="unrate" ${v == null ? 'hidden' : ''}>Effacer</button></div>` : ''}
  ${b.status === 'cours' ? `<div class="two">${field('page', 'Page actuelle', b.page, 'number', 'inputmode="numeric" min="0"')}${field('pages', 'Nombre de pages', b.pages, 'number', 'inputmode="numeric" min="1"')}</div>` : ''}
  <h2>Commentaire</h2><textarea data-f="comment" aria-label="Commentaire" placeholder="Ce que tu en as pensé">${esc(b.comment)}</textarea>
  <h2>Citations</h2>${b.quotes.map(q => `<article class="quote"><blockquote>${esc(q.text)}</blockquote><footer><span>${q.page ? `Page ${esc(q.page)}` : ''}</span><span><button class="link" data-a="share" data-b="${b.id}" data-q="${q.id}">Partager</button>&emsp;<button class="link" data-a="editq" data-q="${q.id}">Modifier</button></span></footer></article>`).join('')}
  <div id="qf"><div class="row"><button class="btn alt" data-a="editq">Ajouter une citation</button></div></div>
  <h2>Listes</h2>${lists().length ? `<div class="row" style="margin-top:0">${lists().map(l => `<button class="chip" data-a="inlist" data-l="${l.id}" aria-pressed="${l.items.includes(b.id)}">${esc(l.name)}</button>`).join('')}</div>` : '<p class="soft">Crée une liste depuis l’onglet Listes pour y ranger ce livre.</p>'}
  ${b.readings.length ? `<h2>${b.readings.length > 1 ? 'Mes lectures de ce livre' : 'Dates de lecture'}</h2>${b.readings.map((r, i) => `<div class="reading" data-r="${r.id}">${b.readings.length > 1 ? `<div class="rate"><b>${i ? (i === 1 ? '2e' : i + 1 + 'e') : '1re'} lecture</b>${r.rating != null ? stars(r.rating, 1) : ''}</div>` : ''}<div class="two"><label>Début<input type="date" data-rf="start" value="${esc(r.start)}"></label><label>Fin<input type="date" data-rf="end" value="${r.end.length > 4 ? esc(r.end) : ''}"></label></div>${r.end.length === 4 ? `<p class="small soft" style="margin-top:6px">Terminé en ${esc(r.end)}, jour non précisé.</p>` : ''}${b.readings.length > 1 ? `<button class="link" data-a="delread" data-r="${r.id}">Supprimer cette lecture</button>` : ''}</div>`).join('')}` : ''}
  ${b.status === 'lu' ? '<div class="row"><button class="btn alt" data-a="reread">Relire ce livre</button></div>' : ''}
  <details ${ui.openEdit === id ? 'open' : ''}><summary>Modifier la fiche</summary>${field('title', 'Titre', b.title)}${field('author', 'Auteur', b.author)}<div class="two">${field('pages', 'Pages', b.pages, 'number', 'inputmode="numeric"')}${field('isbn', 'ISBN', b.isbn, 'text', 'inputmode="numeric"')}</div>${field('reco', 'Conseillé par', b.reco)}
  <div class="row"><button class="btn alt" data-a="covers">Chercher une couverture</button><button class="btn alt" data-a="photo">Photographier la couverture</button></div><div id="cv"></div>
  <button class="btn danger" data-a="delbook" style="margin-top:14px">Supprimer ce livre</button></details>`;
};

V.ajouter = lid => {
  const l = lid && (lid === 'alire' ? alire() : S.lists[lid]);
  return `${l ? backLink('#/liste/' + l.id, esc(l.name)) : ''}<div class="head"><h1>${l ? 'Ajouter à la liste' : 'Ajouter un livre'}</h1></div>
  ${l ? '' : `<div class="seg" role="group" aria-label="Statut du livre ajouté">${['lire', 'cours', 'lu'].map(k => `<button data-a="addto" data-v="${k}" aria-pressed="${ui.addTo === k}">${STATUS[k]}</button>`).join('')}</div>`}
  <form data-s="search" style="margin-top:14px"><input type="search" name="q" enterkeyhint="search" autocomplete="off" placeholder="Titre, auteur ou ISBN" aria-label="Titre, auteur ou ISBN" value="${esc(ui.sq || '')}"></form>
  <div class="row"><button class="btn" data-a="search">Chercher</button><button class="btn alt" data-a="scan">Scanner le code-barres</button></div>
  <div id="scan"></div><div id="out" aria-live="polite"></div>
  <details><summary>Saisir le livre à la main</summary><form data-s="manual"><label>Titre<input name="t" required></label><label>Auteur<input name="a"></label><label>Nombre de pages<input name="p" type="number" inputmode="numeric" min="1"></label><div class="row"><button class="btn">Ajouter</button></div></form></details>`;
};

V.reglages = () => {
  const all = books(), miss = all.filter(b => !b.cover);
  return `${backLink('#/', 'Lectures')}<div class="head"><h1>Réglages</h1></div>
  <h2 style="margin-top:8px">Couvertures</h2>${jobHtml() || `<p>${all.length - miss.length} sur ${all.length} trouvées.</p>${miss.length ? `<p class="soft small" style="margin-top:6px">Sans couverture : ${esc(miss.map(b => b.title).join(', '))}.</p><div class="row"><button class="btn alt" data-a="enrich">Chercher les couvertures manquantes</button></div>` : ''}`}
  <h2>Sauvegarde</h2><p>Tes données sont sur ce téléphone. Exporte-les de temps en temps dans Fichiers ou iCloud Drive.</p><p class="soft small" style="margin-top:6px">${cfg.exported ? 'Dernier export le ' + new Date(cfg.exported).toLocaleDateString('fr-FR') + '.' : 'Aucun export pour l’instant.'}</p>
  <div class="row"><button class="btn" data-a="export">Exporter</button><button class="btn alt" data-a="import">Importer</button></div>
  <h2>Synchronisation automatique</h2>${cfg.token ? `<p>Reliée à ${esc(cfg.repo)}.</p><p class="soft small" id="syncs">${esc(syncMsg())}</p><div class="row"><button class="btn alt" data-a="sync">Synchroniser maintenant</button><button class="link" data-a="unsync">Déconnecter</button></div>`
    : `<p>Facultatif : enregistre une copie à chaque modification dans un dépôt GitHub privé. Le guide d’installation explique comment créer le jeton.</p><form data-s="sync"><label>Dépôt privé<input name="repo" required placeholder="ton-nom/mes-lectures" autocapitalize="off" autocorrect="off" spellcheck="false" pattern="[^\\/\\s]+\\/[^\\/\\s]+"></label><label>Jeton d’accès<input name="token" type="password" required autocomplete="off"></label><div class="row"><button class="btn">Activer</button></div><p id="serr" role="alert" style="color:var(--red);margin-top:8px"></p></form>`}
  <details><summary>Catalogue Google Books</summary><p class="soft small">Open Library est utilisé en premier, Google Books en complément. Si Google refuse souvent les recherches, colle ici une clé d’API gratuite.</p><label>Clé d’API<input data-cfg="gkey" value="${esc(cfg.gkey)}" autocapitalize="off" autocorrect="off"></label></details>`;
};

/* ---------- Navigation ---------- */
let cur = '', scrolls = {};
const parts = () => location.hash.replace(/^#\/?/, '').split('/');
function render(keep) {
  const [p, id] = parts(), name = V[p] && !['piles', 'quotes'].includes(p) ? p : 'lectures', y = scrollY;
  stopScan(); colors(); app.innerHTML = V[name](id);
  $$('#nav [data-t]').forEach(a => (a.dataset.t === name || (a.dataset.t === 'listes' && name === 'liste')) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (keep) scrollTo(0, y); else { scrollTo(0, scrolls[location.hash] || 0); app.focus({ preventScroll: true }); }
  if (name === 'ajouter') { showResults(); }
}
addEventListener('scroll', () => { if (cur === location.hash) scrolls[cur] = scrollY; }, { passive: true });
addEventListener('hashchange', () => { cur = location.hash; if (/livre|ajouter|liste\//.test(cur)) scrolls[cur] = 0; ui.openEdit = null; render(); });
history.scrollRestoration = 'manual';
const refresh = () => { if (!/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName) && !scanner) render(true); };
let toastT; function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3200); }
// image absente : on garde la couverture typographique
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.remove(); }, true);

/* ---------- Catalogue ---------- */
const getJson = async (url, opt) => { const c = new AbortController(), t = setTimeout(() => c.abort(), 15000); try { const r = await fetch(url, { ...opt, signal: c.signal }); if (!r.ok) throw Error('HTTP ' + r.status); return await r.json(); } finally { clearTimeout(t); } };
const olCover = i => i > 0 ? `https://covers.openlibrary.org/b/id/${i}-L.jpg` : '';
const FIELDS = 'key,title,author_name,author_alternative_name,cover_i,number_of_pages_median,editions,editions.key,editions.title,editions.cover_i,editions.number_of_pages,editions.isbn';
async function olSearch(q, n = 12) {
  const d = await getJson(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&lang=fr&limit=${n}&fields=${FIELDS}`);
  return (d.docs || []).map(x => { const e = x.editions?.docs?.[0] || {}; return { title: e.title || x.title, alt: x.title, author: x.author_name?.[0] || '', names: [...(x.author_name || []), ...(x.author_alternative_name || [])], pages: e.number_of_pages || x.number_of_pages_median || null, cover: olCover(e.cover_i > 0 ? e.cover_i : x.cover_i), isbn: e.isbn?.find(i => i.length === 13) || '', ol: x.key }; });
}
async function gbSearch(q, n = 12) {
  const d = await getJson(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&langRestrict=fr&maxResults=${n}${cfg.gkey ? '&key=' + encodeURIComponent(cfg.gkey) : ''}`);
  return (d.items || []).map(({ volumeInfo: v }) => ({ title: v.title || '', alt: '', author: v.authors?.[0] || '', names: v.authors || [], pages: v.pageCount || null, cover: (v.imageLinks?.thumbnail || '').replace('http:', 'https:').replace('&edge=curl', ''), isbn: v.industryIdentifiers?.find(i => i.type === 'ISBN_13')?.identifier || '' })).filter(x => x.title);
}
const isIsbn = s => /^(97[89])?\d{9}[\dXx]$/.test(s.replace(/[\s-]/g, ''));
let searchN = 0;
async function search(q) {
  q = q.trim(); if (!q) return; ui.sq = q; const n = ++searchN, out = $('#out'); if (out) out.innerHTML = '<p style="margin-top:20px">Recherche…</p>';
  const isbn = isIsbn(q) ? q.replace(/[\s-]/g, '') : '';
  const [a, b] = await Promise.allSettled([olSearch(isbn ? 'isbn:' + isbn : q), gbSearch(isbn ? 'isbn:' + isbn : q)]);
  if (n !== searchN) return;
  const seen = new Set(), res = [];
  for (const x of [...(a.value || []), ...(b.value || [])]) { const k = norm(x.title) + surname(x.author); if (!seen.has(k)) { seen.add(k); if (isbn) x.isbn = isbn; res.push(x); } }
  ui.results = res; ui.serr = !res.length && (a.reason && b.reason ? 'Les catalogues ne répondent pas. Vérifie ta connexion, ou saisis le livre à la main ci-dessous.' : 'Rien trouvé. Essaie avec le nom de l’auteur, ou saisis le livre à la main ci-dessous.');
  showResults();
}
function showResults() {
  const out = $('#out'); if (!out || !ui.sq) return; const q = norm(ui.sq), mine = q.length > 1 ? books().filter(b => norm(b.title + ' ' + b.author).includes(q)) : [];
  out.innerHTML = (mine.length ? `<h2>Dans ta bibliothèque</h2>${mine.map(b => `<button class="item" data-a="pickmine" data-v="${b.id}">${cover(b, 'mini')}<span class="grow"><b>${esc(b.title)}</b><span class="soft">${esc(b.author)}</span></span></button>`).join('')}` : '')
    + (ui.results.length ? `<h2>Catalogue</h2>${ui.results.map((b, i) => `<button class="item" data-a="pick" data-v="${i}">${cover(b, 'mini')}<span class="grow"><b>${esc(b.title)}</b><span class="soft">${esc(b.author)}${b.pages ? `, ${b.pages} pages` : ''}</span></span></button>`).join('')}` : ui.serr ? `<p style="margin-top:20px">${ui.serr}</p>` : '');
}
function placed(b) { // après ajout : rejoint la liste demandée
  const l = parts()[1]; ui.sq = ''; ui.results = []; ui.serr = '';
  if (l && l !== 'alire' && S.lists[l]) { const L = S.lists[l]; if (!L.items.includes(b.id)) { L.items.push(b.id); touch(L); } toast('Ajouté à ' + L.name); location.hash = '#/liste/' + l; }
  else if (l) { if (b.status !== 'lire') setStatus(b, 'lire'); toast('Ajouté à « À lire »'); location.hash = '#/liste/alire'; }
  else location.hash = '#/livre/' + b.id;
}

/* Complète couvertures et nombres de pages, une requête par seconde */
let job = null;
const jobHtml = () => job ? `<div class="note" id="job">Recherche des couvertures : ${job.i} sur ${job.n}</div>` : '';
const words = s => norm(s).split(' ').filter(w => w.length > 2 && !['les', 'des', 'une', 'dans', 'sur', 'the'].includes(w));
const titleOk = (a, b) => { const x = words(a), y = words(b); if (!x.length || !y.length) return norm(a) === norm(b); const c = x.filter(w => y.includes(w)).length; return c / Math.max(x.length, Math.min(y.length, x.length + 3)) >= .6; };
const match = (b, x) => (titleOk(b.title, x.title) || titleOk(b.title, x.alt)) && (!b.author || x.names.some(n => norm(n).split(' ').includes(surname(b.author))));
async function enrich() {
  if (job) return; const todo = books().filter(b => !b.cover || !b.pages); if (!todo.length) return;
  job = { i: 0, n: todo.length }; let found = 0, fails = 0; refresh();
  for (const b of todo) {
    const q = (b.title + ' ' + b.author).trim(); let hit = null, down = 0;
    for (const f of [olSearch, gbSearch]) { try { const r = (await f(q, 6)).filter(x => match(b, x)); hit = r.find(x => x.cover) || hit || r[0]; if (hit?.cover) break; } catch { down++; } }
    if (hit && S.books[b.id] && !b.del) { if (!b.cover && hit.cover) { b.cover = hit.cover; found++; } if (!b.pages && hit.pages) b.pages = hit.pages; if (!b.isbn && hit.isbn) b.isbn = hit.isbn; touch(b); }
    fails = down === 2 ? fails + 1 : 0; job.i++; const j = $('#job'); if (j) j.textContent = `Recherche des couvertures : ${job.i} sur ${job.n}`;
    if (fails >= 4) break; await new Promise(r => setTimeout(r, 1000));
  }
  job = null; toast(fails >= 4 ? 'Les catalogues ne répondent pas. Relance plus tard depuis les réglages.' : `${pl(found, 'couverture')} ajoutée${found > 1 ? 's' : ''}`); refresh();
}
async function coverChoices(b) {
  const out = $('#cv'); out.innerHTML = '<p style="margin-top:12px">Recherche…</p>'; const urls = new Set(), q = (b.title + ' ' + b.author).trim();
  const [a, g] = await Promise.allSettled([olSearch(q, 8), gbSearch(q, 12)]);
  const works = (a.value || []).filter(x => match(b, x));
  for (const x of [...works, ...(g.value || []).filter(x => titleOk(b.title, x.title))]) if (x.cover) urls.add(x.cover);
  if (works[0]?.ol) try { const e = await getJson(`https://openlibrary.org${works[0].ol}/editions.json?limit=200`); const f = (e.entries || []).filter(x => x.covers?.[0] > 0).sort((x, y) => (y.languages?.[0]?.key === '/languages/fre') - (x.languages?.[0]?.key === '/languages/fre')); f.slice(0, 24).forEach(x => urls.add(olCover(x.covers[0]))); } catch { }
  if (!out.isConnected) return;
  out.innerHTML = urls.size ? `<div class="grid" style="margin-top:14px">${[...urls].map(u => `<button data-a="setcover" data-v="${esc(u)}" aria-label="Choisir cette couverture">${cover({ ...b, cover: u })}</button>`).join('')}</div>` : '<p style="margin-top:12px">Aucune couverture trouvée. Tu peux photographier celle de ton exemplaire.</p>';
}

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
  try { if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f] }); else { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1e4); } cfg.exported = Date.now(); saveCfg(); render(true); }
  catch (e) { if (e.name !== 'AbortError') toast('Export impossible'); }
}
const pick = (accept, capture) => new Promise(ok => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; if (capture) i.capture = 'environment'; i.style.display = 'none'; document.body.append(i); i.onchange = () => { ok(i.files[0]); i.remove(); }; i.oncancel = () => { ok(null); i.remove(); }; i.click(); });
async function importAll() {
  const f = await pick('.json,application/json'); if (!f) return;
  try { const d = clean(JSON.parse(await f.text())), n = books().length; merge(d); await flush(); if (cfg.token) sync(); navigator.storage?.persist?.(); toast(`${pl(books().length - n, 'livre')} importé${books().length - n > 1 ? 's' : ''}`); if (parts()[0]) location.hash = '#/'; else render(); enrich(); }
  catch (e) { toast(e instanceof SyntaxError ? 'Ce fichier n’est pas une sauvegarde Marque-page' : e.message); }
}
let syncing = false, syncErr = '';
const syncMsg = () => syncing ? 'Synchronisation…' : syncErr || (cfg.synced ? 'Dernière copie le ' + new Date(cfg.synced).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' }) + '.' : '');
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
      const at = Date.now(), p = await gh(F, { method: 'PUT', body: JSON.stringify({ message: 'Lectures du ' + today(), content: b64(dump()), sha }) });
      if ((p.status === 409 || p.status === 422) && !retry) return await sync(true);
      if (!p.ok) throw Error(p.status === 403 || p.status === 404 ? 'Le jeton n’a pas le droit d’écrire dans ce dépôt.' : 'Copie refusée par GitHub.');
      if (!Object.values({ ...S.books, ...S.lists }).some(x => x.u > at)) cfg.dirty = false;
    }
    cfg.synced = Date.now(); syncErr = ''; saveCfg(); if (state.here) refresh();
  } catch (e) { syncErr = e instanceof TypeError ? 'Hors connexion. La copie se fera plus tard.' : e.message; }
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
const A = {
  back: () => history.length > 1 ? history.back() : location.hash = '#/',
  filter: e => { ui.filter = ui.filter === e.dataset.v ? 'tout' : e.dataset.v; render(true); },
  view: () => { ui.view = ui.view === 'pile' ? 'grid' : 'pile'; cfg.view = ui.view; saveCfg(); render(true); },
  year: e => { ui.year = e.dataset.v; render(true); },
  addto: e => { ui.addTo = e.dataset.v; $$('[data-a=addto]').forEach(x => x.setAttribute('aria-pressed', x === e)); },
  search: () => search($('form[data-s=search] input').value), scan, stopscan: stopScan,
  pick: e => { const x = ui.results[e.dataset.v]; placed(newBook({ title: x.title, author: x.author, pages: x.pages, cover: x.cover, isbn: x.isbn }, parts()[1] ? 'lire' : ui.addTo)); },
  pickmine: e => { const b = S.books[e.dataset.v]; if (parts()[1]) placed(b); else location.hash = '#/livre/' + b.id; },
  status: e => { setStatus(book(), e.dataset.v); render(true); },
  unrate: () => { const b = book(); const r = b.readings.findLast(r => r.rating != null); if (r) r.rating = null; touch(b); render(true); },
  reread: () => { setStatus(book(), 'cours'); render(true); toast('Nouvelle lecture commencée'); },
  delread: e => { const b = book(); if (!confirm('Supprimer cette lecture, avec ses dates et sa note ?')) return; b.readings = b.readings.filter(r => r.id !== e.dataset.r); if (b.status === 'cours' && last(b).end) b.status = 'lu'; touch(b); render(true); },
  inlist: e => { const l = S.lists[e.dataset.l], b = book(), on = l.items.includes(b.id); l.items = on ? l.items.filter(i => i !== b.id) : [...l.items, b.id]; touch(l); e.setAttribute('aria-pressed', !on); },
  editq: e => {
    const q = book().quotes.find(x => x.id === e.dataset.q); $('#qf').innerHTML = `<form data-s="quote" data-q="${q ? q.id : ''}"><label>Citation<textarea name="x" required>${esc(q?.text)}</textarea></label><p class="small soft" style="margin-top:6px">Pour la copier depuis le livre : touche le champ, puis « Scanner le texte » dans le menu de l’iPhone.</p><label>Page<input name="p" inputmode="numeric" value="${esc(q?.page)}"></label><div class="row"><button class="btn">Enregistrer</button><button type="button" class="link" data-a="cancelq">Annuler</button>${q ? `<button type="button" class="btn danger" data-a="delq" data-q="${q.id}">Supprimer</button>` : ''}</div></form>`;
    $('#qf textarea').focus(); $('#qf').scrollIntoView({ block: 'center' });
  },
  cancelq: () => render(true),
  delq: e => { if (!confirm('Supprimer cette citation ?')) return; const b = book(); b.quotes = b.quotes.filter(q => q.id !== e.dataset.q); touch(b); render(true); },
  share: async e => { const b = S.books[e.dataset.b], q = b.quotes.find(x => x.id === e.dataset.q), text = `« ${q.text} »\n${[b.author, b.title, q.page && 'p. ' + q.page].filter(Boolean).join(', ')}`; try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); toast('Citation copiée'); } } catch { } },
  covers: () => coverChoices(book()),
  setcover: e => { const b = book(); b.cover = e.dataset.v; touch(b); ui.openEdit = null; render(); toast('Couverture changée'); },
  photo: async () => { const b = book(), f = await pick('image/*', true); if (!f) return; try { const u = URL.createObjectURL(f), im = new Image(); im.src = u; await im.decode(); const k = Math.min(1, 420 / im.naturalWidth), c = document.createElement('canvas'); c.width = im.naturalWidth * k; c.height = im.naturalHeight * k; c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(u); b.cover = c.toDataURL('image/jpeg', .75); touch(b); render(); toast('Couverture changée'); } catch { toast('Photo illisible'); } },
  delbook: () => { const b = book(); if (!confirm(`Supprimer « ${b.title} », avec ses notes et ses citations ?`)) return; S.books[b.id] = { id: b.id, del: true }; touch(S.books[b.id]); location.hash = '#/'; toast('Livre supprimé'); },
  dellist: e => { const l = S.lists[e.dataset.l]; if (!confirm(`Supprimer la liste « ${l.name} » ? Les livres restent dans ta bibliothèque.`)) return; S.lists[l.id] = { id: l.id, del: true, items: [] }; touch(S.lists[l.id]); location.hash = '#/listes'; toast('Liste supprimée'); },
  draw: e => { const it = listItems(S.lists[e.dataset.l]), b = it[Math.floor(Math.random() * it.length)]; $('#drawn').innerHTML = `<h2>Ta prochaine lecture</h2>${row(b)}`; $('#drawn').scrollIntoView({ block: 'center' }); },
  export: exportAll, import: importAll, enrich, sync: () => sync(),
  unsync: () => { delete cfg.token; delete cfg.repo; cfg.synced = 0; syncErr = ''; saveCfg(); render(true); toast('Synchronisation arrêtée'); }
};
document.addEventListener('click', e => { const t = e.target.closest('[data-a]'); if (t) { e.preventDefault(); A[t.dataset.a](t); } });
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, v = n => f.elements[n].value.trim();
  switch (f.dataset.s) {
    case 'search': f.elements.q.blur(); search(v('q')); break;
    case 'manual': placed(newBook({ title: v('t'), author: v('a'), pages: +v('p') || null }, parts()[1] ? 'lire' : ui.addTo)); break;
    case 'newlist': { if (!v('n')) return; const l = { id: uid(), name: v('n'), items: [], added: Date.now() }; S.lists[l.id] = l; touch(l); location.hash = '#/liste/' + l.id; break; }
    case 'quote': { if (!v('x')) return; const b = book(), q = b.quotes.find(q => q.id === f.dataset.q); if (q) { q.text = v('x'); q.page = v('p'); } else b.quotes.push({ id: uid(), text: v('x'), page: v('p'), at: Date.now() }); touch(b); document.activeElement?.blur(); render(true); toast('Citation enregistrée'); break; }
    case 'sync': { const b = $('.btn', f); b.disabled = true; $('#serr').textContent = ''; try { await connect(v('repo'), v('token')); render(true); toast('Synchronisation activée'); } catch (x) { $('#serr').textContent = x.message; b.disabled = false; } }
  }
});
document.addEventListener('input', e => {
  const t = e.target, d = t.dataset;
  if (d.live) { ui[d.live] = t.value; $('#res').innerHTML = d.live === 'q' ? V.piles() : V.quotes(); }
  if (d.f) { const b = book(); if (d.f === 'title' && !t.value.trim()) return; b[d.f] = t.type === 'number' ? (t.value ? +t.value : null) : t.value; touch(b); $$(`[data-f="${d.f}"]`).forEach(x => { if (x !== t) x.value = t.value; }); }
  if (d.ln && t.value.trim()) { const l = S.lists[d.ln]; l.name = t.value; touch(l); }
  if (d.cfg) { cfg[d.cfg] = t.value.trim(); saveCfg(); }
});
document.addEventListener('change', e => { const t = e.target, k = t.dataset.rf; if (!k) return; const b = book(), r = b.readings.find(r => r.id === t.closest('[data-r]').dataset.r); if (k === 'end' && !t.value && b.status !== 'cours') r.end = r.end.slice(0, 4); else r[k] = t.value; if (k === 'end' && t.value && b.status === 'cours' && r === last(b)) b.status = 'lu'; touch(b); });

/* Étoiles : toucher ou glisser, par demi-étoile, tout à gauche = 0 */
function setRating(v) { const b = book(); if (!b.readings.length) return; last(b).rating = v; touch(b); const s = $('#stars'), t = document.createElement('div'); t.innerHTML = stars(v); s.innerHTML = t.firstChild.innerHTML; s.setAttribute('aria-valuenow', v); s.setAttribute('aria-valuetext', fr(v) + ' sur 5'); $('#rv').textContent = fr(v); $('[data-a=unrate]').hidden = false; }
let rating_ = false; const fromX = e => { const r = $('#stars').getBoundingClientRect(), x = (e.clientX - r.left) / r.width; return x < .02 ? 0 : Math.min(5, Math.ceil(x * 10) / 2); };
document.addEventListener('pointerdown', e => {
  if (e.target.closest('#stars')) { rating_ = true; $('#stars').setPointerCapture(e.pointerId); setRating(fromX(e)); }
  const h = e.target.closest('.handle'); if (h) { const li = h.closest('li'), ol = li.parentNode; h.setPointerCapture(e.pointerId); li.classList.add('drag'); h.onpointermove = m => { const p = li.previousElementSibling, n = li.nextElementSibling; if (p && m.clientY < p.getBoundingClientRect().top + p.offsetHeight / 2) ol.insertBefore(p, n); else if (n && m.clientY > n.getBoundingClientRect().top + n.offsetHeight / 2) ol.insertBefore(n, li); }; h.onpointerup = h.onpointercancel = () => { h.onpointermove = h.onpointerup = h.onpointercancel = null; li.classList.remove('drag'); saveOrder(ol); }; }
});
document.addEventListener('pointermove', e => { if (rating_) setRating(fromX(e)); });
for (const n of ['pointerup', 'pointercancel']) document.addEventListener(n, () => rating_ = false);
function saveOrder(ol) { const l = ol.dataset.l === 'alire' ? alire() : S.lists[ol.dataset.l]; l.items = $$('li', ol).map(x => x.dataset.id); touch(l); }
document.addEventListener('keydown', e => {
  const d = { ArrowRight: .5, ArrowUp: .5, ArrowLeft: -.5, ArrowDown: -.5 }[e.key]; if (!d) return;
  if (e.target.id === 'stars') { e.preventDefault(); setRating(Math.max(0, Math.min(5, (rating(book()) || 0) + d))); }
  if (e.target.classList.contains('handle') && /Up|Down/.test(e.key)) { e.preventDefault(); const li = e.target.closest('li'), o = li.parentNode; if (d > 0 && li.previousElementSibling) o.insertBefore(li, li.previousElementSibling); else if (d < 0 && li.nextElementSibling) o.insertBefore(li.nextElementSibling, li); e.target.focus(); saveOrder(o); }
});

/* ---------- Démarrage ---------- */
(async () => {
  try { db = await openDb(); S = await idb('readonly', s => s.get('state')) || S; cfg = await idb('readonly', s => s.get('cfg')) || {}; }
  catch { app.innerHTML = '<p>Le stockage du navigateur est bloqué. Quitte la navigation privée, puis rouvre l’application.</p>'; return; }
  ui.view = cfg.view || 'pile'; cur = location.hash; render(); if (cfg.token) sync();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
})();
