/**
 * Production validation & health-check tests for the backend API.
 */
import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

const KEY_A = Keypair.random().publicKey();
const KEY_B = Keypair.random().publicKey();

vi.mock('../db/pool', () => ({
  default: {
    query: vi.fn(async () => ({ rows: [{ '?column?': 1 }] })),
    connect: vi.fn(),
  },
}));

vi.mock('../chain/client', () => ({
  buildRegisterDatasetTx: vi.fn(async () => 'XDR'),
  getDataset: vi.fn(),
  getProvenanceEvents: vi.fn(async () => []),
  checkAccess: vi.fn(async () => 'Active'),
  consumeQuery: vi.fn(),
  submitSignedTransaction: vi.fn(),
  buildPurchaseTx: vi.fn(),
  licenseContractId: () => 'CLIC',
  registryContractId: () => 'CREG',
  stablecoinContractId: () => 'CUSDC',
}));

const { app } = await import('../index');

describe('GET /health', () => {
  it('returns 200 and security headers when DB is reachable', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'connected' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });
});

describe('Input validation guards', () => {
  it('rejects non-numeric dataset id with 400', async () => {
    const res = await request(app).get('/datasets/abc');
    expect(res.status).toBe(400);
  });

  it('rejects invalid pagination parameters with 400', async () => {
    const res = await request(app).get('/datasets?page=0&limit=500');
    expect(res.status).toBe(400);
  });

  it('rejects negative contributor basis_points even if sum is 10000', async () => {
    const res = await request(app).post('/datasets').send({
      owner_address: KEY_A,
      title: 'Bad Split',
      metadata_uri: 'ipfs://Qm',
      consent_hash: '00'.repeat(32),
      price: '100',
      duration_secs: '3600',
      contributors: [
        { address: KEY_A, basis_points: -5000 },
        { address: KEY_B, basis_points: 15000 },
      ],
    });
    expect(res.status).toBe(400);
  });

  it('rejects invalid Stellar public key in POST /datasets with 400', async () => {
    const res = await request(app).post('/datasets').send({
      owner_address: 'INVALID_KEY',
      title: 'Bad Key',
      metadata_uri: 'ipfs://Qm',
      consent_hash: '00'.repeat(32),
      price: '100',
      duration_secs: '3600',
      contributors: [{ address: KEY_A, basis_points: 10000 }],
    });
    expect(res.status).toBe(400);
  });

  it('rejects non-SHA256 consent_hash in POST /datasets with 400', async () => {
    const res = await request(app).post('/datasets').send({
      owner_address: KEY_A,
      title: 'Bad Hash',
      metadata_uri: 'ipfs://Qm',
      consent_hash: 'not-a-sha256',
      price: '100',
      duration_secs: '3600',
      contributors: [{ address: KEY_A, basis_points: 10000 }],
    });
    expect(res.status).toBe(400);
  });

  it('rejects non-numeric provenance datasetId with 400', async () => {
    const res = await request(app).get('/provenance/not-a-number');
    expect(res.status).toBe(400);
  });

  it('rejects non-numeric query licenseId with 400', async () => {
    const res = await request(app).post('/query/xyz').send({ type: 'count' });
    expect(res.status).toBe(400);
  });

  it('rejects prototype-pollution filter field with 400', async () => {
    const res = await request(app)
      .post('/query/1')
      .send({ type: 'filter', field: '__proto__', value: 'x' });
    expect(res.status).toBe(400);
  });

  it('rejects duplicate contributor addresses in POST /datasets with 400', async () => {
    const res = await request(app).post('/datasets').send({
      owner_address: KEY_A,
      title: 'Duplicate Split',
      metadata_uri: 'ipfs://Qm',
      consent_hash: '00'.repeat(32),
      price: '100',
      duration_secs: '3600',
      contributors: [
        { address: KEY_A, basis_points: 5000 },
        { address: KEY_A, basis_points: 5000 },
      ],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Duplicate/);
  });

  it('allows wallet authentication headers in CORS preflight', async () => {
    const res = await request(app).options('/query/1');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-headers']).toContain('X-Stellar-Signature');
    expect(res.headers['access-control-allow-headers']).toContain('X-Stellar-Address');
    expect(res.headers['access-control-allow-headers']).toContain('X-Stellar-Timestamp');
  });
});
