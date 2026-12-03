// Verrou des instructions système de DarkGPT.
// - instructions.enc : instructions chiffrées (AES-256-GCM).
// - .app.key         : clé de chiffrement, elle-même protégée par Windows (DPAPI) :
//                      inutilisable sur un autre PC ou un autre compte Windows.
// - lock.json        : empreinte (scrypt) de la CLÉ MAÎTRESSE (la clé elle-même n'est stockée nulle part).
// L'app utilise les instructions automatiquement ; les lire ou les modifier exige la clé maîtresse.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

// Protection Windows DPAPI (compte utilisateur courant) via PowerShell, sans fenêtre.
function dpapi(op, b64) {
  const ps = `Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}([Convert]::FromBase64String($env:DG_IN), $null, 'CurrentUser'))`;
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
    { env: { ...process.env, DG_IN: b64 }, windowsHide: true, encoding: 'utf8' }).trim();
}

module.exports = function instrLock(dir, keyOutFile) {
  const APP_KEY = path.join(dir, '.app.key');
  const INSTR = path.join(dir, 'instructions.enc');
  const LOCK = path.join(dir, 'lock.json');
  const FALLBACK = 'Tu es DarkGPT. Tu réponds en français.';

  let appKey;
  try {
    const raw = fs.readFileSync(APP_KEY, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) { // ancienne clé en clair -> on la protège
      appKey = Buffer.from(raw, 'hex');
      fs.writeFileSync(APP_KEY, 'DPAPI:' + dpapi('Protect', appKey.toString('base64')));
    } else if (raw.startsWith('DPAPI:')) appKey = Buffer.from(dpapi('Unprotect', raw.slice(6)), 'base64');
  } catch {}
  if (!appKey || appKey.length !== 32) {
    if (fs.existsSync(INSTR)) throw new Error('Clé interne illisible : instructions inaccessibles.');
    appKey = crypto.randomBytes(32);
    fs.writeFileSync(APP_KEY, 'DPAPI:' + dpapi('Protect', appKey.toString('base64')));
  }

  const encrypt = (text) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', appKey, iv);
    const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return JSON.stringify({ iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), ct: ct.toString('hex') });
  };
  const decrypt = (raw) => {
    const o = JSON.parse(raw);
    const d = crypto.createDecipheriv('aes-256-gcm', appKey, Buffer.from(o.iv, 'hex'));
    d.setAuthTag(Buffer.from(o.tag, 'hex'));
    return Buffer.concat([d.update(Buffer.from(o.ct, 'hex')), d.final()]).toString('utf8');
  };
  const hashKey = (key, salt) => crypto.scryptSync(String(key).trim().toUpperCase(), salt, 32);

  // Première fois : crée la clé maîtresse, n'en garde que l'empreinte, et la remet au propriétaire.
  if (!fs.existsSync(LOCK)) {
    const raw = crypto.randomBytes(15).toString('hex').toUpperCase();
    const master = 'DGPT-' + raw.match(/.{5}/g).join('-');
    const salt = crypto.randomBytes(16);
    fs.writeFileSync(LOCK, JSON.stringify({ salt: salt.toString('hex'), hash: hashKey(master, salt).toString('hex') }));
    fs.writeFileSync(keyOutFile, `Clé maîtresse DarkGPT (instructions système)\r\n\r\n${master}\r\n\r\nGarde-la en lieu sûr puis supprime ce fichier.\r\n`);
  }

  let cache = null;
  function read() { // usage interne du serveur uniquement (jamais envoyé à l'interface sans clé)
    if (cache) return cache;
    try { return (cache = decrypt(fs.readFileSync(INSTR, 'utf8'))); } catch { return FALLBACK; }
  }
  function keyOk(key) {
    try {
      const { salt, hash } = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
      return crypto.timingSafeEqual(hashKey(key, Buffer.from(salt, 'hex')), Buffer.from(hash, 'hex'));
    } catch { return false; }
  }
  function write(text) { fs.writeFileSync(INSTR, encrypt(text)); cache = text; }
  return { read, keyOk, write };
};
