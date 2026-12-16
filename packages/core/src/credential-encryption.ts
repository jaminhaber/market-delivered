import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

type Purpose = 'network-email' | 'storefront-proxy';

// Preserve the existing network-email key derivation and ciphertext format.
function key(purpose: Purpose, secret: string) {
  if (secret.length < 32) throw new Error('Missing credential encryption key');
  return createHash('sha256')
    .update(`market-delivered:${purpose}:v1\0`)
    .update(secret)
    .digest();
}
export function encrypt(
  purpose: Purpose,
  secret: string,
  networkId: string,
  value: string,
) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(purpose, secret), iv);
  cipher.setAAD(Buffer.from(networkId));
  return Buffer.concat([
    iv,
    cipher.update(value),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
}
export function decrypt(
  purpose: Purpose,
  secret: string,
  networkId: string,
  value: string,
) {
  const data = Buffer.from(value, 'base64'),
    decipher = createDecipheriv(
      'aes-256-gcm',
      key(purpose, secret),
      data.subarray(0, 12),
    );
  decipher.setAAD(Buffer.from(networkId));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([
    decipher.update(data.subarray(12, -16)),
    decipher.final(),
  ]).toString();
}
