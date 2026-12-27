/**
 * Pluggable envelope-encryption KMS layer.
 *
 * Replaces deriving every dataset key directly from a single shared secret
 * with per-dataset Data Encryption Keys (DEKs) wrapped by a Key Encryption
 * Key (KEK) scoped to the dataset owner and provider.
 *
 * Supported providers (via KMS_PROVIDER env var):
 *   - "local" (default): HKDF-derived per-owner KEK from ENCRYPTION_MASTER_KEY.
 *                        Safe for local dev/tests; NOT recommended for Mainnet.
 *   - "http":            External KMS/Vault-compatible HTTP service configured
 *                        via KMS_ENDPOINT and optional KMS_API_TOKEN.
 */

import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';

export interface WrappedDataKey {
  /** Opaque base64/JSON envelope stored in Postgres dataset_keys table. */
  wrappedDek: string;
  /** Provider identifier ("local" | "http"). */
  provider: string;
  /** Key version for rotation tracking. */
  keyVersion: number;
}

export interface GeneratedDataKey extends WrappedDataKey {
  /** Plaintext 32-byte AES-256 DEK for immediate encryption (zero after use). */
  plaintextDek: Buffer;
}

export interface KeyManagementProvider {
  readonly providerId: string;
  generateDataKey(datasetId: bigint, ownerAddress: string): Promise<GeneratedDataKey>;
  unwrapDataKey(wrappedDek: string, datasetId: bigint, ownerAddress: string): Promise<Buffer>;
}

// ---------------------------------------------------------------------------
// Local per-owner HKDF envelope provider (dev / test fallback)
// ---------------------------------------------------------------------------

function readLocalMasterKey(): Buffer {
  const key = process.env.ENCRYPTION_MASTER_KEY;
  if (!key) {
    throw new Error('ENCRYPTION_MASTER_KEY is not set');
  }
  if (/^[0-9a-fA-F]{64}$/.test(key)) {
    return Buffer.from(key, 'hex');
  }
  const buf = Buffer.from(key, 'base64');
  if (buf.length !== 32) {
    throw new Error('ENCRYPTION_MASTER_KEY must be 32 bytes (hex or base64)');
  }
  return buf;
}

export class LocalEnvelopeKmsProvider implements KeyManagementProvider {
  readonly providerId = 'local';

  private deriveOwnerKek(ownerAddress: string, keyVersion: number): Buffer {
    const master = readLocalMasterKey();
    const info = Buffer.from(`datacommons-kek-v${keyVersion}-${ownerAddress}`);
    return Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(32), info, 32));
  }

  async generateDataKey(datasetId: bigint, ownerAddress: string): Promise<GeneratedDataKey> {
    const keyVersion = Number(process.env.KMS_KEY_VERSION || 1);
    const plaintextDek = crypto.randomBytes(32);
    const kek = this.deriveOwnerKek(ownerAddress, keyVersion);

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGORITHM, kek, iv);
    // Bind wrapped DEK to datasetId + ownerAddress via AAD so it cannot be transplanted.
    cipher.setAAD(Buffer.from(`${datasetId}:${ownerAddress}:v${keyVersion}`));
    const ciphertext = Buffer.concat([cipher.update(plaintextDek), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const wrappedDek = Buffer.from(
      JSON.stringify({
        v: keyVersion,
        iv: iv.toString('base64'),
        tag: authTag.toString('base64'),
        ct: ciphertext.toString('base64'),
      }),
      'utf8',
    ).toString('base64');

    return {
      plaintextDek,
      wrappedDek,
      provider: this.providerId,
      keyVersion,
    };
  }

  async unwrapDataKey(wrappedDek: string, datasetId: bigint, ownerAddress: string): Promise<Buffer> {
    const parsed = JSON.parse(Buffer.from(wrappedDek, 'base64').toString('utf8')) as {
      v: number;
      iv: string;
      tag: string;
      ct: string;
    };

    const kek = this.deriveOwnerKek(ownerAddress, parsed.v);
    const decipher = crypto.createDecipheriv(ALGORITHM, kek, Buffer.from(parsed.iv, 'base64'));
    decipher.setAAD(Buffer.from(`${datasetId}:${ownerAddress}:v${parsed.v}`));
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));

    return Buffer.concat([
      decipher.update(Buffer.from(parsed.ct, 'base64')),
      decipher.final(),
    ]);
  }
}

// ---------------------------------------------------------------------------
// External HTTP KMS / Vault provider (production)
// ---------------------------------------------------------------------------

export class HttpKmsProvider implements KeyManagementProvider {
  readonly providerId = 'http';

  private getEndpoint(): string {
    const endpoint = process.env.KMS_ENDPOINT;
    if (!endpoint) {
      throw new Error('KMS_ENDPOINT is required when KMS_PROVIDER=http');
    }
    return endpoint.replace(/\/+$/, '');
  }

  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (process.env.KMS_API_TOKEN) {
      headers['Authorization'] = `Bearer ${process.env.KMS_API_TOKEN}`;
    }
    return headers;
  }

  async generateDataKey(datasetId: bigint, ownerAddress: string): Promise<GeneratedDataKey> {
    const plaintextDek = crypto.randomBytes(32);
    const keyVersion = Number(process.env.KMS_KEY_VERSION || 1);

    const res = await fetch(`${this.getEndpoint()}/wrap`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        context: `${datasetId}:${ownerAddress}:v${keyVersion}`,
        owner_address: ownerAddress,
        key_version: keyVersion,
        plaintext_b64: plaintextDek.toString('base64'),
      }),
    });
    if (!res.ok) {
      throw new Error(`KMS wrap failed: ${res.status} ${await res.text()}`);
    }
    const json = (await res.json()) as { wrapped_key: string; key_version?: number };
    return {
      plaintextDek,
      wrappedDek: json.wrapped_key,
      provider: this.providerId,
      keyVersion: json.key_version ?? keyVersion,
    };
  }

  async unwrapDataKey(wrappedDek: string, datasetId: bigint, ownerAddress: string): Promise<Buffer> {
    const res = await fetch(`${this.getEndpoint()}/unwrap`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        context: `${datasetId}:${ownerAddress}`,
        owner_address: ownerAddress,
        wrapped_key: wrappedDek,
      }),
    });
    if (!res.ok) {
      throw new Error(`KMS unwrap failed: ${res.status} ${await res.text()}`);
    }
    const json = (await res.json()) as { plaintext_b64: string };
    return Buffer.from(json.plaintext_b64, 'base64');
  }
}

export function getKmsProvider(): KeyManagementProvider {
  const mode = (process.env.KMS_PROVIDER ?? 'local').toLowerCase();
  if (mode === 'http') {
    return new HttpKmsProvider();
  }
  return new LocalEnvelopeKmsProvider();
}

// ---------------------------------------------------------------------------
// Envelope encryption helpers for dataset blobs
// ---------------------------------------------------------------------------

export interface EnvelopeEncryptedBlob {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  wrappedDek: string;
  kmsProvider: string;
  keyVersion: number;
}

export async function encryptWithEnvelope(
  plaintext: Buffer,
  datasetId: bigint,
  ownerAddress: string,
  provider: KeyManagementProvider = getKmsProvider(),
): Promise<EnvelopeEncryptedBlob> {
  const { plaintextDek, wrappedDek, keyVersion, provider: kmsProvider } =
    await provider.generateDataKey(datasetId, ownerAddress);

  try {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGORITHM, plaintextDek, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return { ciphertext, iv, authTag, wrappedDek, kmsProvider, keyVersion };
  } finally {
    // Best-effort zeroing of plaintext DEK in memory.
    plaintextDek.fill(0);
  }
}

export async function decryptWithEnvelope(
  blob: { ciphertext: Buffer; iv: Buffer; authTag: Buffer },
  wrappedDek: string,
  datasetId: bigint,
  ownerAddress: string,
  provider: KeyManagementProvider = getKmsProvider(),
): Promise<Buffer> {
  const plaintextDek = await provider.unwrapDataKey(wrappedDek, datasetId, ownerAddress);
  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, plaintextDek, blob.iv);
    decipher.setAuthTag(blob.authTag);
    return Buffer.concat([decipher.update(blob.ciphertext), decipher.final()]);
  } finally {
    plaintextDek.fill(0);
  }
}
