#!/usr/bin/env node
// Builds /biodata/index.html: a password-locked page whose content is
// encrypted in the file, so the public repo only holds ciphertext.
//
// Usage: node scripts/biodata-build.js <source-dir> <password>
//   <source-dir>/content.json  text (see the source copy in project files)
//   <source-dir>/photos/*      photos named in content.json (resize to ~1200px first)
//
// Link preview: biodata/og.png, rendered from scripts/biodata-og.html (1200x630).
//
// Crypto: PBKDF2-SHA256 (600k rounds) -> AES-256-GCM. The browser decrypts
// with WebCrypto. Never commit the source folder or the password.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const [srcDir, password] = process.argv.slice(2);
if (!srcDir || !password) {
  console.error('usage: node scripts/biodata-build.js <source-dir> <password>');
  process.exit(1);
}

const ITER = 600000;
const content = JSON.parse(fs.readFileSync(path.join(srcDir, 'content.json'), 'utf8'));

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function photoTag(p, i) {
  const cap = p.caption ? `<figcaption>${esc(p.caption)}</figcaption>` : '';
  const cls = p.wide ? 'ph wide' : 'ph';
  if (!p.file) return `<figure class="${cls} empty"><div class="slot">photo ${i + 1}</div>${cap}</figure>`;
  const file = path.join(srcDir, 'photos', p.file);
  const mime = MIME[path.extname(file).toLowerCase()] || 'image/jpeg';
  const data = fs.readFileSync(file).toString('base64');
  return `<figure class="${cls}"><img src="data:${mime};base64,${data}" alt="${esc(p.caption || content.name)}">${cap}</figure>`;
}

// Stats sit two per row on phones. Long values take a full row, and a short
// value that would be left alone on its row is widened so no gap shows.
function statsHtml() {
  const long = content.stats.map(([, v]) => String(v).length > 40);
  let col = 0;
  return content.stats.map(([k, v], i) => {
    let full = long[i];
    if (!full && col === 0 && (i === content.stats.length - 1 || long[i + 1])) full = true;
    col = full ? 0 : 1 - col;
    return `<div${full ? ' class="full"' : ''}><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`;
  }).join('');
}

const body = `
<header class="hero">
  <h1>${esc(content.name)}</h1>
</header>

<section class="photos">${content.photos.map(photoTag).join('')}</section>

<dl class="stats">${statsHtml()}</dl>

<section class="about">
  <h2>About me</h2>
  <ul class="simple">${content.about.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
</section>

<section class="looking">
  <h2>What I'm looking for</h2>
  <ul class="simple">${content.lookingFor.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
</section>

<footer>${esc(content.footer || '')}${content.phone ? ` <a href="tel:${esc(content.phone.replace(/[^0-9+]/g, ''))}">${esc(content.phone)}</a>` : ''}</footer>`;

const salt = crypto.randomBytes(16);
const iv = crypto.randomBytes(12);
const key = crypto.pbkdf2Sync(password, salt, ITER, 32, 'sha256');
const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
const ct = Buffer.concat([cipher.update(body, 'utf8'), cipher.final(), cipher.getAuthTag()]);
const payload = { s: salt.toString('base64'), i: iv.toString('base64'), n: ITER, c: ct.toString('base64') };

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">
<meta name="referrer" content="no-referrer">
<title>Sam Finegold · Biodata</title>
<meta name="description" content="A little about me. Password required.">
<meta property="og:type" content="profile">
<meta property="og:site_name" content="samfinegold.me">
<meta property="og:url" content="https://samfinegold.me/biodata">
<meta property="og:title" content="Sam Finegold · Biodata">
<meta property="og:description" content="A little about me. Password required.">
<meta property="og:image" content="https://samfinegold.me/biodata/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Sam Finegold, Biodata">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://samfinegold.me/biodata/og.png">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Ccircle cx='32' cy='32' r='30' fill='%23f4eddf' stroke='%23b0623f' stroke-width='3'/%3E%3C/svg%3E">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;1,500&family=Inter:wght@400;500&display=swap" rel="stylesheet">
<style>
  *,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
  :root{--bg:#f6f0e4;--paper:#fbf7ef;--ink:#2d2822;--dim:#7a6f62;--line:#e3d8c4;--accent:#b0623f}
  html{font-size:17px}
  body{background:var(--bg);color:var(--ink);font-family:Inter,system-ui,sans-serif;line-height:1.6;-webkit-font-smoothing:antialiased}
  h1,h2,h3{font-family:'Cormorant Garamond',Georgia,serif;font-weight:600}
  main{max-width:820px;margin:0 auto;padding:4rem 1.5rem 4rem}
  .eyebrow{font-size:.72rem;letter-spacing:.28em;text-transform:uppercase;color:var(--accent)}
  .hero{margin-bottom:1.6rem}
  .hero h1{font-size:clamp(2.6rem,8vw,3.8rem);line-height:1.05;text-align:center}
  .stats{display:grid;grid-template-columns:1fr 1fr;gap:0 2rem;border-top:1px solid var(--line);margin-bottom:3rem}
  .stats div{display:grid;grid-template-columns:6.5rem 1fr;gap:.8rem;padding:.55rem 0;border-bottom:1px solid var(--line)}
  .stats div:nth-last-child(-n+2){grid-column:1/-1}
  dt{font-size:.68rem;letter-spacing:.18em;text-transform:uppercase;color:var(--dim);padding-top:.2rem}
  dd{font-size:.95rem}
  h2{font-size:1.9rem;margin-bottom:1rem;display:flex;align-items:center;gap:1rem}
  h2::after{content:'';flex:1;height:1px;background:var(--line)}
  section{margin-bottom:3rem}
  .photos{display:grid;grid-template-columns:repeat(5,1fr);gap:.45rem;margin-bottom:1.8rem}
  .ph{margin:0}
  .ph img,.ph .slot{width:100%;aspect-ratio:1;object-fit:cover;border-radius:5px;display:block;background:var(--paper)}
  .ph img{cursor:zoom-in;transition:opacity .15s}
  .ph img:hover{opacity:.85}
  .ph .slot{display:flex;align-items:center;justify-content:center;border:1px dashed var(--line);color:var(--dim);font-size:.75rem}
  figcaption{font-size:.8rem;color:var(--dim);margin-top:.35rem}
  .about p{margin-bottom:.9rem;font-size:1.02rem}
  .lf{padding:.9rem 0;border-bottom:1px solid var(--line)}
  .lf:last-child{border-bottom:none}
  .lf h3{font-size:1.3rem;color:var(--accent);margin-bottom:.15rem}
  .lf p{font-size:1.02rem}
  .simple{list-style:none}
  .simple li{padding:.45rem 0 .45rem 1.2rem;position:relative;font-size:1.02rem}
  .simple li::before{content:'';position:absolute;left:0;top:1.05rem;width:6px;height:6px;border-radius:50%;background:var(--accent)}
  footer a{color:var(--accent);text-decoration:none;white-space:nowrap}
  footer{text-align:center;color:var(--dim);font-style:italic;font-family:'Cormorant Garamond',Georgia,serif;font-size:1.2rem;padding-top:1rem;border-top:1px solid var(--line)}
  /* lightbox */
  .lb{position:fixed;inset:0;background:rgba(30,26,22,.92);display:flex;align-items:center;justify-content:center;z-index:10}
  .lb[hidden]{display:none}
  .lb img{max-width:92vw;max-height:88vh;border-radius:4px;box-shadow:0 10px 40px rgba(0,0,0,.4)}
  .lb button{position:absolute;background:none;border:none;color:#f6f0e4;font-size:2.2rem;cursor:pointer;padding:1rem;line-height:1}
  .lb .x{top:.5rem;right:.8rem}
  .lb .prev{left:.3rem;top:50%;transform:translateY(-50%)}
  .lb .next{right:.3rem;top:50%;transform:translateY(-50%)}
  /* lock screen */
  .lock{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1.5rem}
  .lock form{width:100%;max-width:340px;text-align:center}
  .lock h1{font-size:2.6rem;margin:.4rem 0 1.4rem}
  .lock input{width:100%;padding:.75em 1em;font:inherit;text-align:center;background:var(--paper);border:1px solid var(--line);border-radius:8px;color:var(--ink)}
  .lock input:focus{outline:none;border-color:var(--accent)}
  .lock button{margin-top:.8rem;width:100%;padding:.75em;font:inherit;font-weight:500;letter-spacing:.06em;background:var(--ink);color:var(--bg);border:none;border-radius:8px;cursor:pointer}
  .lock button:disabled{opacity:.6;cursor:wait}
  .err{margin-top:.9rem;color:var(--accent);font-size:.9rem;min-height:1.2em}
  @media (max-width:600px){
    .photos{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;gap:.45rem;margin:0 -1.5rem 1.6rem;padding:0 1.5rem;scrollbar-width:none}
    .photos::-webkit-scrollbar{display:none}
    .photos .ph{flex:0 0 42%;scroll-snap-align:start;scroll-margin-left:1.5rem}
    .photos .ph img{aspect-ratio:4/5}
    main{padding-top:2.5rem}
    .stats{gap:0 1.1rem}
    .stats div{display:block;padding:.45rem 0}
    .stats div.full{grid-column:1/-1}
    .stats div:nth-last-child(-n+2):not(.full){grid-column:auto}
    .stats dt{font-size:.6rem;padding-top:0;margin-bottom:.1rem}
    .stats dd{font-size:.88rem;line-height:1.35}
  }
</style>
</head>
<body>
<div class="lock" id="lock">
  <form id="f">
    <p class="eyebrow">Private</p>
    <h1>Biodata</h1>
    <input id="pw" type="password" placeholder="Password" autocomplete="current-password" autofocus>
    <button id="go" type="submit">Open</button>
    <p class="err" id="err"></p>
  </form>
</div>
<main id="page" hidden></main>
<div class="lb" id="lb" hidden>
  <button class="x" aria-label="Close">&times;</button>
  <button class="prev" aria-label="Previous">&#8249;</button>
  <img alt="">
  <button class="next" aria-label="Next">&#8250;</button>
</div>
<script>
const P = ${JSON.stringify(payload)};
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function open(pw) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(P.s), iterations: P.n, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(P.i) }, key, b64(P.c));
  return new TextDecoder().decode(pt);
}
async function tryOpen(pw, quiet) {
  const btn = document.getElementById('go'), err = document.getElementById('err');
  btn.disabled = true; err.textContent = '';
  try {
    document.getElementById('page').innerHTML = await open(pw);
    document.getElementById('lock').remove();
    document.getElementById('page').hidden = false;
    try { localStorage.setItem('biodata-pw', pw); } catch (e) {}
  } catch (e) {
    try { localStorage.removeItem('biodata-pw'); } catch (e2) {}
    if (!quiet) err.textContent = 'That is not it. Try again.';
    btn.disabled = false;
  }
}
// lightbox
const lb = document.getElementById('lb'), lbImg = lb.querySelector('img');
let lbIdx = 0;
const imgs = () => [...document.querySelectorAll('.photos img')];
function show(i) { const a = imgs(); lbIdx = (i + a.length) % a.length; lbImg.src = a[lbIdx].src; lb.hidden = false; }
document.getElementById('page').addEventListener('click', (e) => {
  if (e.target.matches('.photos img')) show(imgs().indexOf(e.target));
});
lb.addEventListener('click', (e) => {
  if (e.target.matches('.prev')) show(lbIdx - 1);
  else if (e.target.matches('.next')) show(lbIdx + 1);
  else if (e.target !== lbImg) lb.hidden = true;
});
document.addEventListener('keydown', (e) => {
  if (lb.hidden) return;
  if (e.key === 'Escape') lb.hidden = true;
  if (e.key === 'ArrowLeft') show(lbIdx - 1);
  if (e.key === 'ArrowRight') show(lbIdx + 1);
});
let tx = null;
lb.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; });
lb.addEventListener('touchend', (e) => {
  if (tx === null) return;
  const dx = e.changedTouches[0].clientX - tx; tx = null;
  if (Math.abs(dx) > 40) show(lbIdx + (dx < 0 ? 1 : -1));
});
document.getElementById('f').addEventListener('submit', (e) => {
  e.preventDefault();
  tryOpen(document.getElementById('pw').value.trim().toLowerCase());
});
try { const saved = localStorage.getItem('biodata-pw'); if (saved) tryOpen(saved, true); } catch (e) {}
</script>
</body>
</html>
`;

const out = path.join(__dirname, '..', 'biodata', 'index.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log('wrote', out, (html.length / 1024).toFixed(0) + ' KB');
