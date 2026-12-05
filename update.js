// Auto-updater DarkGPT (exécuté au lancement, AVANT le serveur).
// Compare la version locale à celle publiée sur GitHub ; si une plus récente existe,
// télécharge les fichiers changés et les remplace. Tout échec = on continue sans bloquer.
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const SRC_FILE = path.join(DIR, 'update-source.txt'); // 1 ligne : URL de base brute du dépôt
const VER_FILE = path.join(DIR, 'version.txt');
const LOG = path.join(DIR, 'update.log');
const log = (m) => { try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${m}\n`); } catch {} };

// Fichiers qu'on accepte de mettre à jour (jamais la clé ni le verrou, propres à chaque PC).
const ALLOWED = new Set(['server.js', 'index.html', 'instrlock.js', 'update.js', 'splash.ps1', 'set-logo.ps1', 'icon.ico', 'logo.png', 'user.png', 'instructions.enc', 'temml.min.js', 'temml.css']);

async function get(url, bin) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'Cache-Control': 'no-cache' } });
  if (!r.ok) throw new Error(url + ' -> ' + r.status);
  return bin ? Buffer.from(await r.arrayBuffer()) : r.text();
}

(async () => {
  let base;
  try { base = fs.readFileSync(SRC_FILE, 'utf8').trim().replace(/\/+$/, ''); } catch { return; } // pas configuré
  if (!/^https?:\/\//.test(base)) return;
  const local = (() => { try { return parseInt(fs.readFileSync(VER_FILE, 'utf8'), 10) || 0; } catch { return 0; } })();

  let manifest;
  try { manifest = JSON.parse(await get(base + '/manifest.json')); } catch (e) { log('pas de manifeste: ' + e.message); return; }
  const remote = parseInt(manifest.version, 10) || 0;
  let files = (manifest.files || []).filter((f) => ALLOWED.has(f));
  // Déjà à jour : on récupère quand même un fichier publié qui manque (ex. nouveau fichier qu'un ancien updater ignorait).
  if (remote <= local) files = remote === local ? files.filter((f) => !fs.existsSync(path.join(DIR, f))) : [];
  if (!files.length) return;

  log(`maj ${local} -> ${remote} (${files.length} fichiers)`);
  const staged = [];
  try {
    for (const f of files) {
      const data = await get(base + '/' + f, true);
      const tmp = path.join(DIR, f + '.new');
      fs.writeFileSync(tmp, data);
      staged.push([tmp, path.join(DIR, f)]);
    }
    for (const [tmp, dst] of staged) fs.renameSync(tmp, dst); // remplacement une fois tout téléchargé
    fs.writeFileSync(VER_FILE, String(remote));
    log('maj appliquée: ' + remote);
  } catch (e) {
    log('échec maj, annulation: ' + e.message);
    for (const [tmp] of staged) { try { fs.unlinkSync(tmp); } catch {} } // rien de cassé
  }
})().catch((e) => log('err: ' + e.message));
