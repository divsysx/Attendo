import type { IsoDate } from '../model/date';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export type AtidDecodeResult =
  | { readonly kind: 'decoded'; readonly transferCode: string; readonly createdAtMs: number }
  | { readonly kind: 'not_an_atid_file' }
  | { readonly kind: 'unsupported_version'; readonly version: number }
  | { readonly kind: 'wrong_passphrase' }
  | { readonly kind: 'corrupt' };

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> | null {
  try {
    // Mime-tolerant like Android's Base64.getMimeDecoder(): strip ASCII whitespace
    const cleaned = b64.replace(/[\r\n\t ]+/g, '');
    const binary = atob(cleaned);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const passBytes = textEncoder.encode(passphrase);
  const baseKey = await crypto.subtle.importKey('raw', passBytes, 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt,
      iterations,
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `.atid` (Attendo Reporting Identity) encrypted transfer codec mirroring
 * `ReportingIdentityTransfer.kt` byte-for-byte via WebCrypto PBKDF2-HMAC-SHA256 + AES-256-GCM.
 */
export const AtidCodec = {
  FORMAT: 'attendo-reporting-identity' as const,
  VERSION: 1 as const,
  KDF_ALGORITHM: 'pbkdf2-hmac-sha256' as const,
  CIPHER_ALGORITHM: 'aes-256-gcm' as const,
  KDF_ITERATIONS: 600_000,
  MAX_ITERATIONS: 10_000_000,
  SALT_BYTES: 16,
  NONCE_BYTES: 12,
  KEY_BITS: 256,
  GCM_TAG_BITS: 128,
  /** Matches `AtidFileStore.readFrom` maxBytes (`64 * 1024`) verbatim. */
  MAX_ATID_BYTES: 64 * 1024,
  FILE_EXTENSION: 'atid' as const,
  MIME_TYPE: 'application/octet-stream' as const,

  suggestedFileName(on: IsoDate): string {
    return `attendo-identity-${on}.${AtidCodec.FILE_EXTENSION}`;
  },

  async encode(
    transferCode: string,
    passphrase: string,
    createdAtIso: string,
  ): Promise<string> {
    const salt = new Uint8Array(new ArrayBuffer(AtidCodec.SALT_BYTES));
    const nonce = new Uint8Array(new ArrayBuffer(AtidCodec.NONCE_BYTES));
    crypto.getRandomValues(salt);
    crypto.getRandomValues(nonce);

    const key = await deriveAesKey(passphrase, salt, AtidCodec.KDF_ITERATIONS, 'encrypt');
    const plaintext = textEncoder.encode(
      JSON.stringify({
        transfer_code: transferCode,
        created_at: createdAtIso,
      }),
    );
    const ciphertextBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: AtidCodec.GCM_TAG_BITS },
      key,
      plaintext,
    );

    return JSON.stringify({
      format: AtidCodec.FORMAT,
      version: AtidCodec.VERSION,
      kdf: {
        algorithm: AtidCodec.KDF_ALGORITHM,
        iterations: AtidCodec.KDF_ITERATIONS,
        salt: bytesToBase64(salt),
      },
      cipher: {
        algorithm: AtidCodec.CIPHER_ALGORITHM,
        nonce: bytesToBase64(nonce),
        ciphertext: bytesToBase64(new Uint8Array(ciphertextBuf)),
      },
    });
  },

  async decode(text: string, passphrase: string): Promise<AtidDecodeResult> {
    if (textEncoder.encode(text).byteLength > AtidCodec.MAX_ATID_BYTES) {
      return { kind: 'corrupt' };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { kind: 'not_an_atid_file' };
    }
    if (!isRecord(parsed) || parsed.format !== AtidCodec.FORMAT) {
      return { kind: 'not_an_atid_file' };
    }

    const version = parsed.version;
    const kdf = parsed.kdf;
    const cipher = parsed.cipher;
    if (
      typeof version !== 'number' ||
      !Number.isInteger(version) ||
      !isRecord(kdf) ||
      !isRecord(cipher) ||
      typeof kdf.algorithm !== 'string' ||
      typeof kdf.iterations !== 'number' ||
      !Number.isInteger(kdf.iterations) ||
      typeof kdf.salt !== 'string' ||
      typeof cipher.algorithm !== 'string' ||
      typeof cipher.nonce !== 'string' ||
      typeof cipher.ciphertext !== 'string'
    ) {
      return { kind: 'not_an_atid_file' };
    }

    if (version !== AtidCodec.VERSION) {
      return { kind: 'unsupported_version', version };
    }
    if (
      kdf.algorithm !== AtidCodec.KDF_ALGORITHM ||
      cipher.algorithm !== AtidCodec.CIPHER_ALGORITHM
    ) {
      return { kind: 'corrupt' };
    }

    if (kdf.iterations < 1 || kdf.iterations > AtidCodec.MAX_ITERATIONS) {
      return { kind: 'corrupt' };
    }
    const salt = base64ToBytes(kdf.salt);
    if (salt === null || salt.byteLength < 8 || salt.byteLength > 64) {
      return { kind: 'corrupt' };
    }
    const nonce = base64ToBytes(cipher.nonce);
    if (nonce === null || nonce.byteLength !== AtidCodec.NONCE_BYTES) {
      return { kind: 'corrupt' };
    }
    const ciphertext = base64ToBytes(cipher.ciphertext);
    if (ciphertext === null || ciphertext.byteLength === 0) {
      return { kind: 'corrupt' };
    }

    let plainBuf: ArrayBuffer;
    try {
      const key = await deriveAesKey(passphrase, salt, kdf.iterations, 'decrypt');
      plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: nonce, tagLength: AtidCodec.GCM_TAG_BITS },
        key,
        ciphertext,
      );
    } catch {
      return { kind: 'wrong_passphrase' };
    }

    let inner: unknown;
    try {
      inner = JSON.parse(textDecoder.decode(new Uint8Array(plainBuf)));
    } catch {
      return { kind: 'corrupt' };
    }
    if (!isRecord(inner) || typeof inner.transfer_code !== 'string') {
      return { kind: 'corrupt' };
    }
    if (inner.transfer_code.length === 0 || inner.transfer_code.length > 128) {
      return { kind: 'corrupt' };
    }

    let createdAtMs = 0;
    if (typeof inner.created_at === 'string') {
      const parsedTs = Date.parse(inner.created_at);
      if (Number.isFinite(parsedTs)) {
        createdAtMs = parsedTs;
      }
    }

    return {
      kind: 'decoded',
      transferCode: inner.transfer_code,
      createdAtMs,
    };
  },
} as const;
