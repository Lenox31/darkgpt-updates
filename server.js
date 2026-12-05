// Serveur local minimal + ouverture de la fenêtre de chat (Edge en mode app).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// Filet anti-plantage : on journalise au lieu de laisser le serveur mourir en silence.
const CRASH_LOG = require('path').join(__dirname, 'server-error.log');
const logErr = (tag, e) => { try { fs.appendFileSync(CRASH_LOG, `${new Date().toISOString()} ${tag} ${e && e.stack || e}\n`); } catch {} };
process.on('uncaughtException', (e) => logErr('EXC', e));
process.on('unhandledRejection', (e) => logErr('REJ', e));

const PORT = Number(process.env.DARKGPT_PORT) || 11500; // autre port = instance de test isolée
const DIR = __dirname;
// Moteur embarqué (invisible, installé par setup) en priorité ; sinon un Ollama déjà présent sur le PC.
const OLLAMA_EXE = [path.join(DIR, '..', 'engine', 'ollama.exe'), path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'), path.join(process.env.ProgramFiles || '', 'Ollama', 'ollama.exe')]
  .find((p) => fs.existsSync(p)) || path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe');
const EDGE = [
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  path.join(process.env.ProgramFiles || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
].find((p) => fs.existsSync(p));

const TYPES = { '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon', '.png': 'image/png', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const PUBLIC_JS = new Set(['temml.min.js']); // seul JS servi (jamais server.js & co)

function ollamaUp() {
  return new Promise((res) => {
    const r = http.get('http://127.0.0.1:11434/api/version', (x) => { x.resume(); res(true); });
    r.on('error', () => res(false));
    r.setTimeout(1500, () => { r.destroy(); res(false); });
  });
}

async function ensureOllama() {
  if (await ollamaUp()) return true;
  // Pas de "detached" : Ollama hérite de la console SANS fenêtre de ce serveur, et ses
  // sous-programmes (détection de la carte graphique...) aussi -> plus aucun clignotement.
  if (fs.existsSync(OLLAMA_EXE)) spawn(OLLAMA_EXE, ['serve'], { windowsHide: true, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { if (await ollamaUp()) return true; await new Promise((r) => setTimeout(r, 500)); }
  return false;
}

// Mêmes réglages pour le préchargement et le chat : sinon Ollama recharge le modèle au 1er message.
const CTX = 8192, KEEP = '30m';
const OLL = 'http://127.0.0.1:11434';
// Routage : l'interface demande un RÔLE ('text' | 'vision'), jamais un nom de modèle.
// text = modèle installé (model.txt, écrit par l'installeur) ; vision = VLM du contrôle du PC.
const MODELS = {
  text: (() => { try { return fs.readFileSync(path.join(DIR, 'model.txt'), 'utf8').trim(); } catch { return ''; } })() || 'huihui_ai/qwen3-abliterated:32b',
  vision: 'huihui_ai/qwen2.5-vl-abliterated:7b',
};
// Un seul modèle en VRAM : décharge les autres (unloadLLMs) puis charge celui demandé.
// Le VLM est téléchargé à la première utilisation s'il manque (installations existantes).
let modelBusy = Promise.resolve();
function ensureModel(name) {
  const run = modelBusy.then(async () => {
    const { models = [] } = await (await fetch(OLL + '/api/ps')).json();
    if (models.length === 1 && models[0].name === name) return;
    const { models: tags = [] } = await (await fetch(OLL + '/api/tags')).json();
    if (!tags.some((m) => m.name === name)) {
      const r = await fetch(OLL + '/api/pull', { method: 'POST', body: JSON.stringify({ model: name, stream: false }) });
      if (!r.ok) throw new Error('téléchargement du modèle impossible : ' + (await r.text()));
    }
    if (models.length) await unloadLLMs();
    const r = await fetch(OLL + '/api/generate', { method: 'POST', body: JSON.stringify({ model: name, keep_alive: KEEP, options: { num_ctx: CTX } }) });
    if (!r.ok) throw new Error(await r.text());
  });
  modelBusy = run.catch(() => {});
  return run;
}
// Charge le modèle en mémoire PENDANT l'animation, pour que le premier message soit immédiat.
async function preloadModel() {
  try { await ensureModel(MODELS.text); } catch (e) { logErr('PRELOAD', e); }
}

const W = 1100, H = 800;
function screenCenter() {
  try {
    const out = require('child_process').execSync(
      'powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms;$a=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea;\\"$($a.Width) $($a.Height)\\""',
      { timeout: 4000, windowsHide: true }).toString().trim().split(/\s+/).map(Number);
    if (out.length >= 2 && out[0] > 0) return [Math.max(0, (out[0] - W) / 2 | 0), Math.max(0, (out[1] - H) / 2 | 0)];
  } catch {}
  return null;
}

// Signal lu par l'animation de lancement : un fichier-drapeau, vérifié instantanément (sans réseau).
let appShown = false;
const SHOWN_FLAG = path.join(DIR, '.app-ready');
try { fs.unlinkSync(SHOWN_FLAG); } catch {} // repart propre à chaque démarrage
// Durée de vie : le serveur tourne tant qu'une fenêtre DarkGPT est connectée à /live.
// On ne se fie PAS à la fin du processus Edge lancé : Edge se relance parfois lui-même
// (mise à jour, transfert à une instance existante). L'ancien code arrêtait alors le serveur
// alors que la fenêtre s'ouvrait quand même -> « échec de connexion » + animation bloquée.
const liveClients = new Set();
let everLive = false, edgeExited = false, idleTimer = null;
function scheduleIdleExit() {
  clearTimeout(idleTimer);
  if (liveClients.size) return;
  // Fenêtre fermée : 15 s de grâce (rechargement, sortie de veille). Jamais connectée alors
  // qu'Edge est terminé : 120 s (page lente à s'ouvrir), puis arrêt pour ne pas rester orphelin.
  const wait = everLive ? 15000 : edgeExited ? 120000 : 0;
  if (wait) idleTimer = setTimeout(() => { if (!liveClients.size) process.exit(0); }, wait);
}
setInterval(() => { for (const r of liveClients) r.write(': ping\n\n'); }, 25000).unref();

let windowOpened = false;
function openWindow() {
  if (windowOpened) return; windowOpened = true; // jamais deux fois
  const url = `http://127.0.0.1:${PORT}/`;
  if (!EDGE) { spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); return; }
  const profile = path.join(DIR, '.edge-profile');
  // Purge la session restaurable d'Edge : il ne rouvrira jamais un ancien onglet (ex. page d'erreur).
  for (const f of ['Current Session', 'Current Tabs', 'Last Session', 'Last Tabs']) {
    try { fs.unlinkSync(path.join(profile, 'Default', f)); } catch {}
  }
  const pos = screenCenter();
  const args = [`--app=${url}`, `--user-data-dir=${profile}`, `--window-size=${W},${H}`, '--no-first-run'];
  if (pos) args.push(`--window-position=${pos[0]},${pos[1]}`);
  const p = spawn(EDGE, args, { stdio: 'ignore' });
  const t0 = Date.now();
  p.on('exit', (code) => {
    edgeExited = true;
    logErr('EDGE', `processus Edge terminé après ${Date.now() - t0} ms (code ${code}), fenêtres connectées : ${liveClients.size}`);
    scheduleIdleExit();
  });
}

// Instructions système verrouillées (modifiables seulement avec la clé maîtresse).
const KEY_OUT = path.join(require('os').homedir(), 'Desktop', 'DarkGPT - CLE INSTRUCTIONS.txt');
const instr = require('./instrlock')(DIR, KEY_OUT);

const HISTORY = path.join(DIR, 'history.json');
function readBody(req, max) {
  return new Promise((ok, ko) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > max) { req.destroy(); ko(new Error('trop gros')); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', ko);
  });
}

// ---------- Exécuteur de code Python local (outil d'agent) ----------
// Donne au modèle un vrai interpréteur : il écrit du code, on l'exécute, il lit le résultat.
// Isolé dans un dossier temporaire, avec limite de temps. Tourne sur la machine locale de l'utilisateur.
const { execFile } = require('child_process');
function pythonExe() {
  const cands = [
    path.join(DIR, '..', 'python', 'python.exe'),                      // python embarqué (installeur)
    path.join(DIR, '..', 'searxng', 'venv', 'Scripts', 'python.exe'), // venv (poste de dev)
    'python',
  ];
  return cands.find((p) => p === 'python' || fs.existsSync(p)) || 'python';
}
function runPython(code, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let dir;
    try { dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'dgpy-')); }
    catch (e) { return resolve({ stdout: '', stderr: 'tmp: ' + e.message, timedout: false }); }
    const file = path.join(dir, 'main.py');
    try { fs.writeFileSync(file, String(code)); } catch (e) { return resolve({ stdout: '', stderr: 'write: ' + e.message, timedout: false }); }
    execFile(pythonExe(), ['-I', '-X', 'utf8', file], { cwd: dir, timeout: timeoutMs, maxBuffer: 2e6, windowsHide: true },
      (err, stdout, stderr) => {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
        const timedout = !!(err && err.killed);
        resolve({ stdout: (stdout || '').slice(0, 12000), stderr: (stderr || '').slice(0, 4000), timedout });
      });
  });
}

// ---------- Recherche web gratuite : SearXNG installé sur ce PC ----------
const SEARX_DIR = path.join(DIR, '..', 'searxng');
const SEARX = 'http://127.0.0.1:18888'; // port peu courant (8888 = Jupyter & co)
const SEARX_LOG = path.join(SEARX_DIR, 'searx.log');
// Python embarqué livré par l'installeur (aucun pip chez l'utilisateur) ; venv en repli (dev).
const SEARX_PY = [path.join(DIR, '..', 'python', 'python.exe'), path.join(SEARX_DIR, 'venv', 'Scripts', 'python.exe')]
  .find((p) => fs.existsSync(p)) || path.join(DIR, '..', 'python', 'python.exe');
let searxProc = null;

function searxUp() {
  return new Promise((res) => {
    // Exige la vraie réponse de SearXNG (« OK ») : un autre logiciel sur le port ne compte pas.
    const r = http.get(SEARX + '/healthz', (x) => { let b = ''; x.on('data', (c) => (b += c)); x.on('end', () => res(x.statusCode === 200 && b.trim() === 'OK')); });
    r.on('error', () => res(false));
    r.setTimeout(2500, () => { r.destroy(); res(false); });
  });
}

// Démarre le processus SearXNG. Sa sortie est journalisée (diagnostic) et une sortie
// prématurée est détectée pour pouvoir le relancer proprement au prochain appel.
function spawnSearx() {
  let out = 'ignore';
  try { out = fs.openSync(SEARX_LOG, 'a'); } catch {}
  const p = spawn(SEARX_PY, ['-m', 'searx.webapp'], {
    cwd: path.join(SEARX_DIR, 'app'), windowsHide: true,
    stdio: out === 'ignore' ? 'ignore' : ['ignore', out, out],
    env: { ...process.env, SEARXNG_SETTINGS_PATH: path.join(SEARX_DIR, 'settings.yml'), SEARXNG_PORT: '18888', PYTHONPATH: path.join(SEARX_DIR, 'winshim') },
  });
  p.on('exit', (code) => { searxCrashes++; logErr('SEARX', new Error('searx arrêté (code=' + code + ')')); if (searxProc === p) searxProc = null; });
  p.on('error', (e) => { searxCrashes++; logErr('SEARX', e); if (searxProc === p) searxProc = null; });
  return p;
}

// Après 3 plantages, SearXNG est considéré hors service pour cette session :
// la recherche passe directement par le secours, sans faire attendre l'utilisateur.
let searxCrashes = 0;
let searxStarting = null;
async function ensureSearx() {
  if (await searxUp()) return true;
  if (!fs.existsSync(SEARX_PY) || searxCrashes >= 3) return false;
  // Un seul démarrage à la fois : les appels concurrents attendent le même.
  if (!searxStarting) {
    searxStarting = (async () => {
      if (!searxProc) searxProc = spawnSearx();
      // Démarrage à froid parfois long sous charge (le modèle de 20 Go se charge en parallèle).
      // On patiente jusqu'à ~90 s et on relance si le processus est mort entre-temps.
      for (let i = 0; i < 180; i++) {
        if (await searxUp()) return true;
        if (searxCrashes >= 3) return false;
        if (!searxProc) searxProc = spawnSearx();
        await new Promise((r) => setTimeout(r, 500));
      }
      return false;
    })().finally(() => { searxStarting = null; });
  }
  return searxStarting;
}
process.on('exit', () => { if (searxProc && searxProc.exitCode === null) searxProc.kill(); });

// Recherche de secours directe (sans SearXNG) : utilisée si le moteur local est indisponible ou vide.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const strip = (h) => decodeEnt(String(h).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
async function bingSearch(query) {
  const r = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=fr&cc=FR`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8' }, signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error('bing ' + r.status);
  const out = [];
  for (const b of (await r.text()).split('<li class="b_algo"').slice(1)) {
    const a = b.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/); if (!a) continue;
    let url = decodeEnt(a[1]); const m = url.match(/[?&]u=a1([^&]+)/);
    if (/bing\.com\/ck\//.test(url) && m) { try { url = Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(); } catch {} }
    if (!/^https?:\/\//.test(url)) continue;
    const p = b.match(/<p[^>]*>([\s\S]*?)<\/p>/);
    out.push({ title: strip(a[2]), url, content: strip(p ? p[1] : '') });
    if (out.length >= 6) break;
  }
  return out;
}
async function searxSearch(query) {
  if (!(await ensureSearx())) throw new Error('SearXNG indisponible');
  const r = await fetch(`${SEARX}/search?format=json&language=fr&q=${encodeURIComponent(query)}`, {
    headers: { 'X-Real-IP': '127.0.0.1' }, signal: AbortSignal.timeout(25000),
  });
  if (!r.ok) throw new Error('SearXNG ' + r.status);
  const d = await r.json();
  return (d.results || []).slice(0, 6).map((x) => ({ title: x.title, url: x.url, content: x.content || '' }));
}
async function webSearch(query) {
  let results = [], why = '';
  try { results = await searxSearch(query); } catch (e) { why = e.message; logErr('SEARCH', e); }
  if (!results.length) {
    try { results = await bingSearch(query); } catch (e) { why += ' / ' + e.message; logErr('SEARCH-FB', e); }
  }
  if (!results.length && why) return { status: 502, body: { error: 'Recherche Internet impossible (connexion ?) : ' + why } };
  return { status: 200, body: { results } };
}

// ---------- Lecture de page, protégée contre l'accès au réseau local ----------
const dns = require('dns');
const net = require('net');
const https = require('https');

function isPrivateIp(ip) {
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
    return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v);
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
}
// Vérifie l'adresse IP au moment même de la connexion (bloque aussi le DNS rebinding).
function safeLookup(host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(host, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || list.some((a) => isPrivateIp(a.address))) return cb(new Error('adresse du réseau local interdite'));
    if (opts.all) cb(null, list); else cb(null, list[0].address, list[0].family);
  });
}

function getPage(url, hops = 0) {
  return new Promise((ok, ko) => {
    let u; try { u = new URL(url); } catch { return ko(new Error('URL invalide')); }
    if (!/^https?:$/.test(u.protocol)) return ko(new Error('seuls http et https sont autorisés'));
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && isPrivateIp(u.hostname.replace(/^\[|\]$/g, ''))) return ko(new Error('adresse du réseau local interdite'));
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, {
      lookup: safeLookup, timeout: 15000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8', Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (hops >= 5) return ko(new Error('trop de redirections'));
        return getPage(new URL(res.headers.location, u).href, hops + 1).then(ok, ko);
      }
      if (res.statusCode >= 400) { res.resume(); return ko(new Error(`la page répond ${res.statusCode}`)); }
      const type = String(res.headers['content-type'] || '');
      if (type && !/text\/|html|xml|json/.test(type)) { res.resume(); return ko(new Error(`pas une page texte (${type.split(';')[0]})`)); }
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 3e6) res.destroy(); else chunks.push(c); });
      res.on('close', () => ok({ buf: Buffer.concat(chunks), type, url: u.href }));
      res.on('error', ko);
    });
    req.on('timeout', () => req.destroy(new Error('la page ne répond pas')));
    req.on('error', ko);
  });
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê', ocirc: 'ô', rsquo: '’', lsquo: '‘', laquo: '«', raquo: '»', hellip: '…', mdash: '—', ndash: '–' };
const decodeEnt = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
  return ENT[e.toLowerCase()] ?? m;
});

function htmlToText(html) {
  const title = decodeEnt((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').trim();
  let body = (html.match(/<(main|article)[\s>][\s\S]*<\/\1>/i) || [html.replace(/<head[\s\S]*?<\/head>/i, ' ')])[0];
  body = body.replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/section|\/article)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeEnt(body).replace(/[ \t\f\v\r]+/g, ' ').replace(/ *\n */g, '\n').replace(/^(- ?)?$\n/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return { title, content: text };
}

async function webFetch(url) {
  const { buf, type, url: finalUrl } = await getPage(url);
  let charset = (type.match(/charset=([\w-]+)/i) || [])[1];
  if (!charset) charset = (buf.subarray(0, 2000).toString('latin1').match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
  let text; try { text = new TextDecoder(charset).decode(buf); } catch { text = buf.toString('utf8'); }
  const page = /html|xml/.test(type) || /<html/i.test(text.slice(0, 500)) ? htmlToText(text) : { title: '', content: text.trim() };
  return { status: 200, body: { ...page, url: finalUrl } };
}

// ---------- Génération d'image : FLUX.1-schnell via stable-diffusion.cpp ({app}\imagegen) ----------
const IMG = { root: path.join(DIR, '..', 'imagegen') };
const sdBin = () => ['sd-cli.exe', 'sd.exe'].map((n) => path.join(IMG.root, 'bin', n)).find((p) => fs.existsSync(p));
IMG.models = path.join(IMG.root, 'models');
IMG.out = path.join(IMG.root, 'out');
let imgBusy = Promise.resolve();

// Installation du générateur d'images s'il manque (mise à jour obligatoire proposée par l'interface).
const SD_REL = 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1195-f036d77/';
const HF = 'https://huggingface.co/';
const IMG_MODELS = [
  ['clip_l.safetensors', HF + 'comfyanonymous/flux_text_encoders/resolve/main/clip_l.safetensors'],
  ['ae.safetensors', HF + 'Comfy-Org/Lumina-Image-2/resolve/main/split_files/vae/ae.safetensors'],
  ['t5xxl-Q8_0.gguf', HF + 'city96/t5-v1_1-xxl-encoder-gguf/resolve/main/t5-v1_1-xxl-encoder-Q8_0.gguf'],
  ['flux1-schnell-Q8_0.gguf', HF + 'city96/FLUX.1-schnell-gguf/resolve/main/flux1-schnell-Q8_0.gguf'],
];
const imgInstalled = () => !!sdBin() && IMG_MODELS.every(([f]) => fs.existsSync(path.join(IMG.models, f)));
const imgSetup = { running: false, pct: 0, msg: '', error: '' };

const psRun = (cmd, timeout) => new Promise((ok, ko) => require('child_process').execFile('powershell.exe',
  ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout }, (e, out) => (e ? ko(e) : ok(String(out).trim()))));

// Téléchargement avec reprise (.part + Range), relances et détection de blocage.
async function download(url, dst, onBytes) {
  const part = dst + '.part';
  for (let tryN = 1; ; tryN++) {
    try {
      const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
      onBytes(have, true);
      const ctrl = new AbortController(); let stall = setTimeout(() => ctrl.abort(), 90000);
      const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'DarkGPT', ...(have ? { Range: `bytes=${have}-` } : {}) } });
      if (r.status === 416) { clearTimeout(stall); break; } // déjà complet
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const append = have && r.status === 206;
      if (!append) onBytes(0, true);
      const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
      try {
        for await (const chunk of r.body) {
          clearTimeout(stall); stall = setTimeout(() => ctrl.abort(), 90000);
          if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
          onBytes(chunk.length);
        }
      } finally { clearTimeout(stall); await new Promise((res) => out.end(res)); }
      break;
    } catch (e) {
      logErr('IMGDL', `${url} essai ${tryN} : ${e.message}`);
      if (tryN >= 6) throw new Error('téléchargement impossible, vérifiez votre connexion Internet');
      await new Promise((res) => setTimeout(res, 3000 * tryN));
    }
  }
  fs.renameSync(part, dst);
}

async function installImageGen() {
  Object.assign(imgSetup, { running: true, pct: 0, msg: 'Préparation…', error: '' });
  try {
    const bin = path.join(IMG.root, 'bin');
    fs.mkdirSync(bin, { recursive: true }); fs.mkdirSync(IMG.models, { recursive: true });
    const jobs = [];
    if (!sdBin()) {
      let nv = false;
      try { nv = /NVIDIA/i.test(await psRun('(Get-CimInstance Win32_VideoController).Name -join ";"', 20000)); } catch {}
      const zips = nv ? ['sd-master-f036d77-bin-win-cuda12-x64.zip', 'cudart-sd-bin-win-cu12-x64.zip'] : ['sd-master-f036d77-bin-win-vulkan-x64.zip'];
      for (const z of zips) jobs.push({ label: 'moteur d’images', url: SD_REL + z, dst: path.join(IMG.root, z), zip: true });
    }
    for (const [f, url] of IMG_MODELS) if (!fs.existsSync(path.join(IMG.models, f))) jobs.push({ label: 'générateur d’images', url, dst: path.join(IMG.models, f) });
    // Tailles réelles pour une progression globale juste.
    for (const j of jobs) {
      try { j.size = Number((await fetch(j.url, { method: 'HEAD', headers: { 'User-Agent': 'DarkGPT' } })).headers.get('content-length')) || 0; } catch { j.size = 0; }
    }
    const total = jobs.reduce((s, j) => s + (j.size || 1e8), 0) || 1;
    let doneBefore = 0;
    for (const j of jobs) {
      let cur = 0;
      await download(j.url, j.dst, (n, reset) => {
        cur = reset ? n : cur + n;
        imgSetup.pct = Math.min(99, Math.floor((100 * (doneBefore + cur)) / total));
        imgSetup.msg = `Téléchargement du ${j.label} · ${(((doneBefore + cur)) / 1e9).toFixed(1)} / ${(total / 1e9).toFixed(1)} Go`;
      });
      doneBefore += j.size || cur;
      if (j.zip) {
        imgSetup.msg = 'Installation du moteur d’images…';
        await psRun(`Expand-Archive -LiteralPath '${j.dst.replace(/'/g, "''")}' -DestinationPath '${bin.replace(/'/g, "''")}' -Force`, 300000);
        fs.unlinkSync(j.dst);
      }
    }
    if (!imgInstalled()) throw new Error('fichiers manquants après l’installation');
    Object.assign(imgSetup, { pct: 100, msg: 'Terminé' });
  } catch (e) {
    logErr('IMGSETUP', e);
    imgSetup.error = e.message || String(e);
  } finally { imgSetup.running = false; }
}

// Installation du contrôle du PC (modèle vision) : même écran de mise à jour que le générateur d'images.
const visionSetup = { running: false, pct: 0, msg: '', error: '' };
async function visionInstalled() {
  try { const { models = [] } = await (await fetch(OLL + '/api/tags')).json(); return models.some((m) => m.name === MODELS.vision); }
  catch { return true; } // moteur injoignable : on ne bloque pas l'app pour ça
}
async function installVision() {
  Object.assign(visionSetup, { running: true, pct: 0, msg: 'Préparation…', error: '' });
  try {
    const r = await fetch(OLL + '/api/pull', { method: 'POST', body: JSON.stringify({ model: MODELS.vision, stream: true }) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const layers = {}; let buf = '';
    for await (const chunk of r.body) {
      buf += Buffer.from(chunk).toString('utf8');
      const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) {
        if (!l.trim()) continue;
        const j = JSON.parse(l);
        if (j.error) throw new Error(j.error);
        if (j.digest && j.total) layers[j.digest] = [j.total, j.completed || 0];
        let t = 0, d = 0; for (const [a, b] of Object.values(layers)) { t += a; d += b; }
        if (t) { visionSetup.pct = Math.min(99, Math.floor((100 * d) / t)); visionSetup.msg = `Téléchargement du contrôle du PC · ${(d / 1e9).toFixed(1)} / ${(t / 1e9).toFixed(1)} Go`; }
      }
    }
    if (!(await visionInstalled())) throw new Error('fichiers manquants après l’installation');
    Object.assign(visionSetup, { pct: 100, msg: 'Terminé' });
  } catch (e) {
    logErr('VISIONSETUP', e);
    visionSetup.error = /fetch|network|ECONN|socket/i.test(e.message) ? 'téléchargement impossible, vérifiez votre connexion Internet' : e.message;
  } finally { visionSetup.running = false; }
}

// Ferme la fenêtre DarkGPT et arrête le serveur (« Plus tard » sur la mise à jour obligatoire).
function quitApp() {
  psRun(`Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*--app=http://127.0.0.1:${PORT}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`, 8000)
    .catch(() => {}).finally(() => process.exit(0));
}

// Libère la VRAM : décharge les modèles Ollama (ils se rechargent seuls au prochain message).
async function unloadLLMs() {
  try {
    const { models = [] } = await (await fetch('http://127.0.0.1:11434/api/ps')).json();
    await Promise.all(models.map((m) => fetch('http://127.0.0.1:11434/api/generate', { method: 'POST',
      body: JSON.stringify({ model: m.name, keep_alive: 0 }) }).then((r) => r.text())));
    // Le déchargement est asynchrone : on attend que la VRAM soit vraiment rendue (sinon sd bascule sur CPU, ~10x plus lent).
    for (let i = 0; models.length && i < 60; i++) {
      const ps = await (await fetch('http://127.0.0.1:11434/api/ps')).json();
      if (!ps.models?.length) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  } catch {}
}

function genImage(a) {
  const run = imgBusy.then(async () => {
    const prompt = String(a.prompt || '').trim().slice(0, 2000);
    if (!prompt) throw new Error('prompt vide');
    const bin = sdBin();
    if (!bin || !imgInstalled()) throw new Error('générateur d’images non installé : relancez DarkGPT pour faire la mise à jour');
    const snap = (v, d) => Math.min(1536, Math.max(256, Math.round((Number(v) || d) / 64) * 64));
    const W = snap(a.width, 1024), H = snap(a.height, 1024);
    const steps = Math.min(8, Math.max(1, Math.round(Number(a.steps) || 4)));
    const seed = Number.isInteger(a.seed) ? a.seed : Math.floor(Math.random() * 2 ** 31);
    fs.mkdirSync(IMG.out, { recursive: true });
    const name = `${Date.now()}-${seed}.png`;
    await unloadLLMs();
    const m = (f) => path.join(IMG.models, f);
    const args = ['--diffusion-model', m('flux1-schnell-Q8_0.gguf'), '--vae', m('ae.safetensors'),
      '--clip_l', m('clip_l.safetensors'), '--t5xxl', m('t5xxl-Q8_0.gguf'),
      '-p', prompt, '--cfg-scale', '1.0', '--sampling-method', 'euler', '--steps', String(steps),
      '-W', String(W), '-H', String(H), '-s', String(seed), '--backend', 'te=cpu', '--flash-attn', 'off,diffusion=on',
      '-o', path.join(IMG.out, name)];
    const t0 = Date.now();
    await new Promise((ok, ko) => {
      let err = '';
      const p = spawn(bin, args, { cwd: path.dirname(bin), windowsHide: true });
      p.stdout.on('data', () => {}); p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
      const kill = setTimeout(() => p.kill(), 600000);
      p.on('error', ko);
      p.on('close', (code) => { clearTimeout(kill); code === 0 && fs.existsSync(path.join(IMG.out, name)) ? ok() : ko(new Error(`sd a échoué (code ${code}) ${err.trim().split('\n').pop() || ''}`)); });
    });
    return { url: '/img/' + name, width: W, height: H, steps, seed, seconds: Math.round((Date.now() - t0) / 1000) };
  });
  imgBusy = run.catch(() => {});
  return run;
}

// ---------- Contrôle du PC (computer use) : PowerShell + user32, 100 % local ----------
// Un seul appel PowerShell par tour : exécute l'action, attend, puis renvoie une nouvelle capture
// (réduite, dimensions multiples de 28 pour le VLM). Les coordonnées arrivent en fraction de l'image.
const CU_CS = `using System;using System.Text;using System.Threading;using System.Runtime.InteropServices;
public static class DG {
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
 [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] static extern void mouse_event(uint f,int x,int y,int d,UIntPtr e);
 [DllImport("user32.dll")] static extern void keybd_event(byte vk,byte sc,uint f,UIntPtr e);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk; public ushort sc; public uint fl; public uint t; public IntPtr ex; }
 [StructLayout(LayoutKind.Explicit,Size=40)] struct IN { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KI ki; }
 [DllImport("user32.dll")] static extern uint SendInput(uint n,IN[] i,int sz);
 public static string Title(IntPtr h){ var s=new StringBuilder(256); GetWindowText(h,s,256); return s.ToString(); }
 public static void Focus(IntPtr h){ keybd_event(0x12,0,0,UIntPtr.Zero); keybd_event(0x12,0,2,UIntPtr.Zero); SetForegroundWindow(h); }
 public static void Click(int x,int y,int n,bool right){ SetCursorPos(x,y); Thread.Sleep(60); uint d=right?8u:2u,u=right?16u:4u;
  for(int i=0;i<n;i++){ mouse_event(d,0,0,0,UIntPtr.Zero); mouse_event(u,0,0,0,UIntPtr.Zero); Thread.Sleep(70);} }
 public static void Scroll(int x,int y,int c){ SetCursorPos(x,y); Thread.Sleep(60); mouse_event(0x800,0,0,c*120,UIntPtr.Zero); }
 static uint Ext(byte k){ return (k>=0x21&&k<=0x28)||k==0x2D||k==0x2E||k==0x5B?1u:0u; }
 public static void Keys(byte[] v){ foreach(var k in v) keybd_event(k,0,Ext(k),UIntPtr.Zero); Thread.Sleep(30);
  for(int i=v.Length-1;i>=0;i--) keybd_event(v[i],0,Ext(v[i])|2,UIntPtr.Zero); }
 public static void Type(string s){ int sz=Marshal.SizeOf(typeof(IN));
  foreach(char c in s.Replace("\\r","")){ if(c=='\\n'){ Keys(new byte[]{0x0D}); continue; }
   var a=new IN[2]; a[0].type=1; a[0].ki.sc=c; a[0].ki.fl=4; a[1].type=1; a[1].ki.sc=c; a[1].ki.fl=6; SendInput(2,a,sz); Thread.Sleep(6);} }
}`;
const cuScript = (p) => `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(CU_CS).toString('base64')}')))
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(JSON.stringify(p)).toString('base64')}')) | ConvertFrom-Json
[void][DG]::SetProcessDPIAware()
$sw=[DG]::GetSystemMetrics(0); $sh=[DG]::GetSystemMetrics(1)
$t=[IntPtr][int64]$p.target
if ($p.act -match 'type|key|scroll' -and $p.target -ne 0 -and [DG]::IsWindow($t) -and ([DG]::Title([DG]::GetForegroundWindow()) -like 'DarkGPT*')) { [DG]::Focus($t); Start-Sleep -Milliseconds 250 }
if ($p.act -eq 'type' -and ([DG]::Title([DG]::GetForegroundWindow()) -like 'DarkGPT*')) { throw 'aucun champ cible actif : clique d''abord dans le champ où taper' }
$x=[int]($p.fx*$sw); $y=[int]($p.fy*$sh)
switch ($p.act) {
 'click' { [DG]::Click($x,$y,1,$false) }
 'double_click' { [DG]::Click($x,$y,2,$false) }
 'right_click' { [DG]::Click($x,$y,1,$true) }
 'scroll' { [DG]::Scroll($x,$y,[int]$p.clicks) }
 'type' { [DG]::Type([string]$p.text) }
 'key' { [DG]::Keys([byte[]]@($p.vks)) }
}
if ($p.wait) { Start-Sleep -Milliseconds $p.wait }
$s=[Math]::Min(1.0,1260.0/$sw); $w=[Math]::Max(28,[int]([Math]::Round($sw*$s/28)*28)); $h=[Math]::Max(28,[int]([Math]::Round($sh*$s/28)*28))
$b=New-Object Drawing.Bitmap $sw,$sh; $g=[Drawing.Graphics]::FromImage($b); $g.CopyFromScreen(0,0,0,0,$b.Size)
$o=New-Object Drawing.Bitmap $w,$h; $g2=[Drawing.Graphics]::FromImage($o); $g2.InterpolationMode='HighQualityBicubic'; $g2.DrawImage($b,0,0,$w,$h)
$ms=New-Object IO.MemoryStream; $o.Save($ms,[Drawing.Imaging.ImageFormat]::Png)
$fg=[DG]::GetForegroundWindow(); $dark=0; if ([DG]::Title($fg) -like 'DarkGPT*') { $dark=1 }
[Console]::Out.Write("$([int64]$fg) $dark $sw $sh $w $h " + [Convert]::ToBase64String($ms.ToArray()))`;
const VK = { enter: 13, return: 13, tab: 9, esc: 27, escape: 27, space: 32, backspace: 8, delete: 46, del: 46, insert: 45, home: 36, end: 35,
  pageup: 33, pagedown: 34, up: 38, down: 40, left: 37, right: 39, win: 91, windows: 91, super: 91, cmd: 91, ctrl: 17, control: 17, alt: 18, shift: 16 };
function vkList(s) {
  const ks = String(s || '').toLowerCase().replace(/[\s_]/g, '').split('+').filter(Boolean);
  if (!ks.length || ks.length > 4) throw new Error('touche invalide');
  return ks.map((k) => {
    if (VK[k]) return VK[k];
    if (/^f([1-9]|1[0-2])$/.test(k)) return 111 + Number(k.slice(1));
    if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
    throw new Error('touche inconnue : ' + k);
  });
}
const CU_ACTS = new Set(['screenshot', 'click', 'double_click', 'right_click', 'type', 'key', 'scroll', 'wait']);
let cuTarget = 0, cuBusy = Promise.resolve(); // cuTarget = dernière fenêtre active hors DarkGPT (pour taper au bon endroit)
function computer(a) {
  const run = cuBusy.then(async () => {
    const act = String(a.action || 'screenshot');
    if (!CU_ACTS.has(act)) throw new Error('action inconnue : ' + act);
    const p = { act, target: cuTarget, fx: 0, fy: 0, wait: act === 'screenshot' ? 0 : act === 'wait' ? 2000 : 1000 };
    if (/click|scroll/.test(act)) {
      const iw = Number(a.iw), ih = Number(a.ih), x = Number(a.x), y = Number(a.y);
      if (!(iw > 0 && ih > 0 && x >= 0 && y >= 0 && x <= iw && y <= ih)) throw new Error('coordonnées hors de l’écran');
      p.fx = x / iw; p.fy = y / ih;
    }
    if (act === 'type') { p.text = String(a.text || '').slice(0, 2000); if (!p.text) throw new Error('texte vide'); }
    if (act === 'key') p.vks = vkList(a.text);
    if (act === 'scroll') p.clicks = /up|haut/i.test(String(a.text)) ? 5 : -5;
    const out = await new Promise((ok, ko) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(cuScript(p), 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 60000, maxBuffer: 50e6 }, (e, o, se) => (e ? ko(new Error(String(se || e.message).trim().split('\n')[0])) : ok(String(o)))));
    const [fg, dark, sw, sh, w, h, img] = out.trim().split(' ');
    if (!img) throw new Error('capture d’écran impossible');
    if (dark === '0' && fg !== '0') cuTarget = Number(fg);
    return { img, w: Number(w), h: Number(h), sw: Number(sw), sh: Number(sh) };
  });
  cuBusy = run.catch(() => {});
  return run;
}

const json = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };

const server = http.createServer(async (req, res) => {
  // Seule la fenêtre Qwen Chat peut utiliser le serveur (bloque les autres sites et le DNS rebinding).
  if (req.headers.host !== `127.0.0.1:${PORT}`) { res.writeHead(403); return res.end(); }
  if (req.method === 'POST' && req.headers['x-qwen-chat'] !== '1') { res.writeHead(403); return res.end(); }

  if (req.url === '/splash-status') return json(res, 200, { shown: appShown });
  if (req.url === '/live' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write('retry: 2000\n\n');
    liveClients.add(res); everLive = true; clearTimeout(idleTimer);
    req.on('close', () => { liveClients.delete(res); scheduleIdleExit(); });
    return;
  }
  if (req.url === '/shown' && req.method === 'POST') { appShown = true; try { fs.writeFileSync(SHOWN_FLAG, '1'); } catch {} res.writeHead(204); return res.end(); }

  // Instructions : lecture ET modification exigent la clé maîtresse.
  if (req.url === '/instructions' && req.method === 'POST') {
    try {
      const a = JSON.parse(await readBody(req, 50000));
      if (!instr.keyOk(a.key)) return json(res, 403, { ok: false, error: 'Clé invalide.' });
      if (typeof a.text !== 'string') return json(res, 200, { ok: true, text: instr.read() });
      if (!a.text.trim()) return json(res, 400, { ok: false, error: 'Instructions vides.' });
      instr.write(a.text); return json(res, 200, { ok: true });
    } catch { return json(res, 400, { ok: false, error: 'Requête invalide.' }); }
  }

  // Chat : relais vers Ollama ; les instructions secrètes sont ajoutées ici, jamais vues par l'interface.
  if (req.url === '/chat' && req.method === 'POST') {
    let a;
    try { a = JSON.parse(await readBody(req, 20e6)); } catch { return json(res, 400, { error: 'Requête invalide.' }); }
    const msgs = (Array.isArray(a.messages) ? a.messages : []).filter((m) => m && m.role !== 'system');
    const sys = instr.read() + (a.extra ? '\n\n' + String(a.extra).slice(0, 8000) : '');
    const vision = a.model === 'vision', model = vision ? MODELS.vision : MODELS.text;
    try { await ensureModel(model); } catch (e) { logErr('MODEL', e); return json(res, 502, { error: e.message }); }
    const body = JSON.stringify({ model, messages: [{ role: 'system', content: sys }, ...msgs], stream: true,
      think: !vision && !!a.think, tools: vision ? undefined : a.tools, format: a.format, keep_alive: KEEP, options: { num_ctx: CTX } });
    const up = http.request({ host: '127.0.0.1', port: 11434, path: '/api/chat', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (r) => {
      res.writeHead(r.statusCode, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
      r.pipe(res);
    });
    up.on('error', (e) => { if (!res.headersSent) json(res, 502, { error: e.message }); else res.end(); });
    res.on('close', () => up.destroy()); // bouton Stop -> on coupe aussi la génération
    return up.end(body);
  }

  // Exécution de code Python (outil d'agent).
  if (req.url === '/tools/python' && req.method === 'POST') {
    try {
      const a = JSON.parse(await readBody(req, 200000));
      const out = await runPython(String(a.code || ''), 20000);
      return json(res, 200, out);
    } catch (e) { return json(res, 400, { stdout: '', stderr: e.message, timedout: false }); }
  }

  // Contrôle du PC (outil d'agent) : action éventuelle + nouvelle capture d'écran.
  if (req.url === '/tools/computer' && req.method === 'POST') {
    try { return json(res, 200, await computer(JSON.parse(await readBody(req, 20000)))); }
    catch (e) { return json(res, 500, { error: e.message }); }
  }

  if (req.url.startsWith('/web/')) {
    try {
      if (req.method === 'POST' && (req.url === '/web/search' || req.url === '/web/fetch')) {
        const a = JSON.parse(await readBody(req, 10000));
        const r = req.url === '/web/search'
          ? await webSearch(String(a.query || '').slice(0, 300))
          : await webFetch(String(a.url || '').slice(0, 2000));
        return json(res, r.status, r.body);
      }
    } catch (e) { return json(res, 502, { error: e.message }); }
    res.writeHead(404); return res.end();
  }

  // Générateur d'images : état / installation / fermeture si l'utilisateur reporte.
  if (req.url === '/imagegen/status' && req.method === 'GET') return json(res, 200, { installed: imgInstalled(), ...imgSetup });
  if (req.url === '/imagegen/install' && req.method === 'POST') {
    if (!imgSetup.running && !imgInstalled()) installImageGen();
    return json(res, 200, { ok: true });
  }
  if (req.url === '/vision/status' && req.method === 'GET') return json(res, 200, { installed: visionSetup.running ? false : await visionInstalled(), ...visionSetup });
  if (req.url === '/vision/install' && req.method === 'POST') {
    if (!visionSetup.running && !(await visionInstalled())) installVision();
    return json(res, 200, { ok: true });
  }
  if (req.url === '/quit' && req.method === 'POST') { json(res, 200, { ok: true }); return setTimeout(quitApp, 200); }

  // Génération d'image FLUX.1-schnell (outil d'agent).
  if (req.url === '/tools/image' && req.method === 'POST') {
    try {
      const a = JSON.parse(await readBody(req, 20000));
      return json(res, 200, await genImage(a));
    } catch (e) { return json(res, 500, { error: e.message }); }
  }
  if (req.url.startsWith('/img/') && req.method === 'GET') {
    const f = path.join(IMG.out, path.basename(req.url.split('?')[0]));
    if (!f.endsWith('.png') || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=31536000, immutable' });
    return fs.createReadStream(f).pipe(res);
  }

  if (req.url === '/history') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(fs.existsSync(HISTORY) ? fs.readFileSync(HISTORY) : '[]');
    }
    if (req.method === 'POST') {
      const chunks = []; let size = 0;
      req.on('data', (c) => { size += c.length; if (size > 200e6) req.destroy(); else chunks.push(c); });
      req.on('end', () => {
        try {
          const body = Buffer.concat(chunks).toString('utf8');
          if (!Array.isArray(JSON.parse(body))) throw new Error('format');
          fs.writeFileSync(HISTORY + '.tmp', body);
          fs.renameSync(HISTORY + '.tmp', HISTORY); // écriture atomique
          res.writeHead(204); res.end();
        } catch { res.writeHead(400); res.end(); }
      });
      return;
    }
  }
  const name = req.url === '/' ? 'index.html' : path.basename(req.url.split('?')[0]);
  const file = path.join(DIR, name);
  if (!TYPES[path.extname(file)] || (path.extname(file) === '.js' && !PUBLIC_JS.has(name)) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  // Jamais de cache : chaque ouverture charge la dernière version (pas besoin de F5).
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-store, must-revalidate' });
  fs.createReadStream(file).pipe(res);
});

// Ferme l'ancienne instance (serveur node + sa fenêtre Edge) pour que la nouvelle prenne la place.
function takeOver() {
  const ps = `
$me=${process.pid};
# Tuer le node qui occupe le port ${PORT} (l'ancienne instance), sauf nous-mêmes.
Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue |
  ForEach-Object { if ($_.OwningProcess -ne $me) { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } };
# Fermer l'ancienne fenêtre Edge de DarkGPT (identifiée par l'URL de l'app).
Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*--app=http://127.0.0.1:${PORT}*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };
`;
  try { require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 8000 }); } catch {}
}

let tookOver = false;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && !tookOver) {
    // Une instance tourne déjà : on la ferme et on reprend sa place (l'animation est déjà à l'écran).
    tookOver = true; takeOver();
    setTimeout(() => server.listen(PORT, '127.0.0.1', onListen), 1000);
    return;
  }
  logErr('LISTEN', e); try { fs.writeFileSync(SHOWN_FLAG, '1'); } catch {} process.exit(1);
});

// Si la page n'a pas pu prévenir (ex. erreur), l'animation se ferme quand même.
setTimeout(() => { appShown = true; try { fs.writeFileSync(SHOWN_FLAG, '1'); } catch {} }, 90000);

// Le serveur écoute d'abord, PUIS on ouvre la fenêtre : impossible d'avoir « connexion refusée ».
// L'animation flottante (topmost) couvre l'app pendant qu'Ollama et le modèle se chargent derrière,
// et se ferme quand la page signale qu'elle est prête (/shown).
function onListen() {
  ensureSearx().catch((e) => logErr('SEARX', e));
  // On ouvre la fenêtre quand le moteur est prêt (ou au pire après l'attente), pas avant :
  // l'animation reste seule à l'écran pendant le vrai chargement.
  ensureOllama()
    .then((ok) => (ok ? preloadModel() : null)) // on attend que le modèle soit en mémoire
    .catch((e) => logErr('OLLAMA', e))
    .finally(() => openWindow());
  // Filet : si quelque chose bloque, on ouvre quand même au bout de 85 s.
  setTimeout(openWindow, 85000);
}
server.listen(PORT, '127.0.0.1', onListen);
