import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export const administratorUsernameMaxLength = 128;
export const administratorPasswordMaxLength = 256;
const saltLength = 16;
const hashLength = 64;

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, hashLength, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(saltLength);
  const key = await deriveKey(password, salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string | undefined): Promise<boolean> {
  const encoded = storedHash?.match(/^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/);
  const salt = encoded ? Buffer.from(encoded[1], 'hex') : Buffer.alloc(saltLength);
  const expected = encoded ? Buffer.from(encoded[2], 'hex') : Buffer.alloc(hashLength);
  const actual = await deriveKey(password, salt);
  return timingSafeEqual(actual, expected) && encoded !== undefined && encoded !== null;
}
