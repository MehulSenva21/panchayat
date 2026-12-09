/**
 * Authenticated encryption of cookie values (AES-256-GCM, WebCrypto; no dependency). The key is
 * derived per purpose (cookie name) from SESSION_COOKIE_SECRET with HKDF, and the purpose is also
 * bound as additional data, so a value sealed for one cookie cannot be replayed as another.
 * Sealing is defence in depth: the cookies are HttpOnly anyway, but sealed values reveal nothing
 * if they end up in a proxy log, a crash report or a copied header.
 */
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const VERSION = 'v1.';
const IV_BYTES = 12;

const keys = new Map<string, Promise<CryptoKey>>();

function key(secret: string, purpose: string): Promise<CryptoKey> {
  const id = `${purpose}\n${secret}`;
  let derived = keys.get(id);
  if (!derived) {
    derived = crypto.subtle
      .importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey'])
      .then((base) =>
        crypto.subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: encoder.encode('gp-session-cookie-v1'),
            info: encoder.encode(purpose),
          },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        ),
      );
    keys.set(id, derived);
  }
  return derived;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function seal(secret: string, purpose: string, payload: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(purpose) },
    await key(secret, purpose),
    encoder.encode(JSON.stringify(payload)),
  );
  const sealed = new Uint8Array(IV_BYTES + cipher.byteLength);
  sealed.set(iv);
  sealed.set(new Uint8Array(cipher), IV_BYTES);
  return VERSION + toBase64Url(sealed);
}

/** The payload, or null if the value was not sealed by us for this purpose (or was altered). */
export async function unseal(secret: string, purpose: string, value: string): Promise<unknown> {
  if (!value.startsWith(VERSION)) return null;
  const bytes = fromBase64Url(value.slice(VERSION.length));
  if (!bytes || bytes.length <= IV_BYTES) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.subarray(0, IV_BYTES), additionalData: encoder.encode(purpose) },
      await key(secret, purpose),
      bytes.subarray(IV_BYTES),
    );
    return JSON.parse(decoder.decode(plain)) as unknown;
  } catch {
    return null;
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
