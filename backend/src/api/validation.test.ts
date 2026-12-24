/**
 * Production validation & health-check tests for the backend API.
 */
import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';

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
      owner_address: 'GOWNER',
      title: 'Bad Split',
      metadata_uri: 'ipfs://Qm',
      consent_hash: '00'.repeat(32),
      price: '100',
      duration_secs: '3600',
      contributors: [
        { address: 'GA', basis_points: -5000 },
        { address: 'GB', basis_points: 15000 },
      ],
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
});
