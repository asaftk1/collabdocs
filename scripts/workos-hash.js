// P2-E7: converts a password hash stored by the custom auth (P2-D2) into the PHC string format that
// WorkOS accepts for password_hash_type "scrypt".
//   ours:   scrypt$<N>$<r>$<p>$<salt base64>$<key base64>
//   WorkOS: $scrypt$v=1$n=<N>,r=<r>,p=<p>,kl=<key length in bytes>$<salt>$<key>   (base64, "=" trimmed)
// Used by the opt-in staging test (2e-1) and by the one-shot user import (2e-3).

const trimPadding = (b64) => b64.replace(/=+$/, '');

function toWorkosPhc(stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    throw new Error('not a custom-auth scrypt hash');
  }
  const [, n, r, p, salt, key] = parts;
  if (![n, r, p].every((v) => /^[1-9][0-9]*$/.test(v))) {
    throw new Error('scrypt parameters are not positive integers');
  }
  const keyLength = Buffer.from(key, 'base64').length;
  return `$scrypt$v=1$n=${n},r=${r},p=${p},kl=${keyLength}$${trimPadding(salt)}$${trimPadding(key)}`;
}

module.exports = { toWorkosPhc };
