import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import {
  LocalEnvelopeKmsProvider,
  HttpKmsProvider,
  encryptWithEnvelope,
  decryptWithEnvelope,
  getKmsProvider,
} from './kms';

describe('Envelope KMS encryption', () => {
  const originalKey = process.env.ENCRYPTION_MASTER_KEY;
  const originalProvider = process.env.KMS_PROVIDER;
  const originalEndpoint = process.env.KMS_ENDPOINT;

  beforeEach(() => {
    process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
    process.env.KMS_PROVIDER = 'local';
    delete process.env.KMS_ENDPOINT;
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.ENCRYPTION_MASTER_KEY;
    else process.env.ENCRYPTION_MASTER_KEY = originalKey;
    if (originalProvider === undefined) delete process.env.KMS_PROVIDER;
    else process.env.KMS_PROVIDER = originalProvider;
    if (originalEndpoint === undefined) delete process.env.KMS_ENDPOINT;
    else process.env.KMS_ENDPOINT = originalEndpoint;
  });

  it('round-trips plaintext using per-dataset envelope encryption', async () => {
    const provider = new LocalEnvelopeKmsProvider();
    const plaintext = Buffer.from('{"district":"kampala","cases":42}\n');
    const owner = 'GOWNERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

    const envelope = await encryptWithEnvelope(plaintext, 7n, owner, provider);
    expect(envelope.kmsProvider).toBe('local');
    expect(envelope.keyVersion).toBe(1);
    expect(envelope.ciphertext.equals(plaintext)).toBe(false);

    const decrypted = await decryptWithEnvelope(
      { ciphertext: envelope.ciphertext, iv: envelope.iv, authTag: envelope.authTag },
      envelope.wrappedDek,
      7n,
      owner,
      provider,
    );
    expect(decrypted.equals(plaintext)).toBe(true);
  });

  it('prevents unwrapping a DEK with a different owner address', async () => {
    const provider = new LocalEnvelopeKmsProvider();
    const ownerA = 'GOWNERA';
    const ownerB = 'GOWNERB';
    const generated = await provider.generateDataKey(1n, ownerA);

    await expect(provider.unwrapDataKey(generated.wrappedDek, 1n, ownerB)).rejects.toThrow();
  });

  it('prevents unwrapping a DEK bound to a different dataset id', async () => {
    const provider = new LocalEnvelopeKmsProvider();
    const owner = 'GOWNERA';
    const generated = await provider.generateDataKey(1n, owner);

    await expect(provider.unwrapDataKey(generated.wrappedDek, 2n, owner)).rejects.toThrow();
  });

  it('selects HttpKmsProvider when KMS_PROVIDER=http and requires KMS_ENDPOINT', async () => {
    process.env.KMS_PROVIDER = 'http';
    const provider = getKmsProvider();
    expect(provider).toBeInstanceOf(HttpKmsProvider);
    await expect(provider.generateDataKey(1n, 'GOWNERA')).rejects.toThrow('KMS_ENDPOINT');
  });
});
