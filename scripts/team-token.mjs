#!/usr/bin/env node
// Local classroom issuer; only public JWKS is installed into Kubernetes.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const directory = resolve(process.env.TEAM_KEYS_DIR || resolve(root, '.build/team-limits'));
const keyPath = resolve(directory, 'private.pem');
const identity = JSON.parse(readFileSync(resolve(root, 'deploy/team-limits/identity.json'), 'utf8'));
const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
function loadKey() {
  return createPrivateKey(readFileSync(keyPath));
}
function publicJWK(key) {
  const jwk = createPublicKey(key).export({ format: 'jwk' });
  return { ...jwk, kid: createHash('sha256').update(JSON.stringify(jwk)).digest('hex').slice(0, 16), use: 'sig', alg: 'RS256' };
}
function init() {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!existsSync(keyPath)) {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  }
  writeFileSync(resolve(directory, 'jwks.json'), JSON.stringify({ keys: [publicJWK(loadKey())] }) + '\n', { mode: 0o600 });
}
function token(team, scenario) {
  if (!identity.teams.includes(team)) throw new Error('TEAM must be team-a or team-b');
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: identity.issuer, aud: identity.audience, sub: `classroom:${team}`, team, iat: now, exp: now + identity.lifetimeSeconds };
  if (scenario === 'missing-team') delete claims.team;
  else if (scenario === 'unknown-team') claims.team = 'unknown-team';
  else if (scenario === 'wrong-issuer') claims.iss = 'https://wrong-issuer.invalid';
  else if (scenario === 'wrong-audience') claims.aud = 'wrong-audience';
  else if (scenario === 'expired') claims.exp = now - 3600;
  else if (scenario && scenario !== 'bad-signature') throw new Error('Unknown test-token case');
  const key = loadKey();
  const input = `${b64({ alg: 'RS256', typ: 'JWT', kid: publicJWK(key).kid })}.${b64(claims)}`;
  const signature = sign('RSA-SHA256', Buffer.from(input), key);
  if (scenario === 'bad-signature') signature[0] ^= 1;
  return `${input}.${signature.toString('base64url')}`;
}
try {
  const [action, value] = process.argv.slice(2);
  if (action === 'init') init();
  else if (action === 'token') process.stdout.write(token(value) + '\n');
  else if (action === 'test-token') process.stdout.write(token('team-a', value) + '\n');
  else throw new Error('Usage: team-token.mjs init | token team-a|team-b | test-token CASE');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
