#!/usr/bin/env node
// Builds /biodata/index.html: a password-locked page whose content is
// encrypted in the file, so the public repo only holds ciphertext.
//
// Usage: node scripts/biodata-build.js <source-dir> <password>
//   <source-dir>/content.json  text (see the source copy in project files)
//   <source-dir>/photos/*      photos named in content.json (resize to ~1200px first)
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

const body = `
<header class="hero">
  <p class="eyebrow">Biodata</p>
  <h1>${esc(content.name)}</h1>
  <p class="tag">${esc(content.tagline)}</p>
  <p class="intro">${esc(content.intro)}</p>
</header>

<section class="photos">${content.photos.map(photoTag).join('')}</section>

<section class="basics">
  <h2>The basics</h2>
  <dl>${content.basics.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
</section>

<section class="interests">
  <h2>What I'm into</h2>
  <div class="grid">${content.interests
    .map((x) => `<div class="card"><h3>${esc(x.title)}</h3><p>${esc(x.text)}</p></div>`)
    .join('')}</div>
</section>

<section class="looking">
  <h2>What I'm looking for</h2>
  ${content.lookingFor.map((p) => `<p>${esc(p)}</p>`).join('')}
</section>

${(content.prompts || [])
  .map((x) => `<section class="prompt"><p class="eyebrow">${esc(x.q)}</p><p class="answer">${esc(x.a)}</p></section>`)
  .join('')}

<footer>${esc(content.footer || '')}</footer>`;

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
<title>Biodata</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Ccircle cx='32' cy='32' r='30' fill='%23f4eddf' stroke='%23b0623f' stroke-width='3'/%3E%3C/svg%3E">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;1,500&family=Inter:wght@400;500&display=swap" rel="stylesheet">
<style>
  *,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
  :root{--bg:#f6f0e4;--paper:#fbf7ef;--ink:#2d2822;--dim:#7a6f62;--line:#e3d8c4;--accent:#b0623f}
  html{font-size:17px}
  body{background:var(--bg);color:var(--ink);font-family:Inter,system-ui,sans-serif;line-height:1.6;-webkit-font-smoothing:antialiased}
  h1,h2,h3,.serif{font-family:'Cormorant Garamond',Georgia,serif;font-weight:600}
  main{max-width:880px;margin:0 auto;padding:4.5rem 1.5rem 4rem}
  .eyebrow{font-size:.72rem;letter-spacing:.28em;text-transform:uppercase;color:var(--accent)}
  .hero{text-align:center;margin-bottom:3rem}
  .hero h1{font-size:clamp(2.6rem,8vw,4rem);line-height:1.05;margin:.4rem 0 .5rem}
  .tag{font-family:'Cormorant Garamond',Georgia,serif;font-style:italic;font-size:1.3rem;color:var(--dim)}
  .intro{max-width:34rem;margin:1.4rem auto 0;color:var(--ink)}
  h2{font-size:2rem;margin-bottom:1.1rem;display:flex;align-items:center;gap:1rem}
  h2::after{content:'';flex:1;height:1px;background:var(--line)}
  section{margin-bottom:3.5rem}
  .photos{display:grid;grid-template-columns:repeat(3,1fr);gap:.8rem}
  .ph{margin:0}
  .ph img,.ph .slot{width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:6px;display:block;background:var(--paper)}
  .ph .slot{display:flex;align-items:center;justify-content:center;border:1px dashed var(--line);color:var(--dim);font-size:.85rem;letter-spacing:.1em;text-transform:uppercase}
  .ph:first-child{grid-column:span 2;grid-row:span 2}
  .ph:first-child img,.ph:first-child .slot{aspect-ratio:auto;height:100%}
  .ph.wide{grid-column:1/-1}
  .ph.wide img{aspect-ratio:16/9}
  figcaption{font-size:.8rem;color:var(--dim);margin-top:.35rem}
  dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 2rem}
  dl div{padding:.7rem 0;border-bottom:1px solid var(--line)}
  dt{font-size:.72rem;letter-spacing:.2em;text-transform:uppercase;color:var(--dim)}
  dd{font-size:1.02rem}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:.9rem}
  .card{background:var(--paper);border:1px solid var(--line);border-radius:8px;padding:1.1rem 1.2rem}
  .card h3{font-size:1.35rem;margin-bottom:.2rem;color:var(--accent)}
  .card p{font-size:.95rem;color:var(--ink)}
  .looking p{font-family:'Cormorant Garamond',Georgia,serif;font-size:1.45rem;line-height:1.45;margin-bottom:.8rem}
  .looking p::before{content:'— ';color:var(--accent)}
  .prompt{text-align:center;background:var(--paper);border:1px solid var(--line);border-radius:8px;padding:2rem 1.5rem}
  .prompt .answer{font-family:'Cormorant Garamond',Georgia,serif;font-size:1.7rem;margin-top:.4rem}
  footer{text-align:center;color:var(--dim);font-style:italic;font-family:'Cormorant Garamond',Georgia,serif;font-size:1.2rem;padding-top:1rem;border-top:1px solid var(--line)}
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
    .photos{grid-template-columns:1fr 1fr}
    .ph:first-child{grid-column:span 2;grid-row:auto}
    .ph:first-child img,.ph:first-child .slot{aspect-ratio:4/5;height:auto}
    .ph.wide img{aspect-ratio:4/3}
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
