import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

vi.mock('../anchor/sep24', () => ({
  fetchAnchorInfo: vi.fn(async () => ({ withdraw: { USDC: { enabled: true } } })),
  requestSep10Challenge: vi.fn(async (account: string) => ({
    transaction: `CHALLENGE_XDR_${account}`,
    network_passphrase: 'Test SDF Network ; September 2015',
  })),
  submitSep10Challenge: vi.fn(async () => ({ token: 'sep10.jwt.token' })),
  initiateSep24Withdraw: vi.fn(async () => ({
    type: 'interactive_customer_info_needed',
    url: 'https://anchor.example/withdraw/123',
    id: 'tx-123',
  })),
  getSep24Transaction: vi.fn(async ({ id }: { id: string }) => ({
    transaction: { id, status: 'pending_user_transfer_start' },
  })),
}));

vi.mock('../db/pool', () => ({
  default: {
    query: vi.fn(async () => ({ rows: [] })),
    connect: vi.fn(),
  },
}));

const { app } = await import('../index');

describe('/anchor SEP-24 routes', () => {
  const wallet = Keypair.random().publicKey();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns anchor /info', async () => {
    const res = await request(app).get('/anchor/info');
    expect(res.status).toBe(200);
    expect(res.body.withdraw.USDC.enabled).toBe(true);
  });

  it('rejects invalid account on /anchor/auth/challenge', async () => {
    const res = await request(app).get('/anchor/auth/challenge?account=NOT_A_KEY');
    expect(res.status).toBe(400);
  });

  it('returns SEP-10 challenge XDR for valid account', async () => {
    const res = await request(app).get(`/anchor/auth/challenge?account=${wallet}`);
    expect(res.status).toBe(200);
    expect(res.body.transaction).toContain(wallet);
  });

  it('exchanges signed SEP-10 XDR for JWT', async () => {
    const res = await request(app)
      .post('/anchor/auth/token')
      .send({ transaction: 'SIGNED_XDR==' });
    expect(res.status).toBe(200);
    expect(res.body.token).toBe('sep10.jwt.token');
  });

  it('requires X-Anchor-Token to initiate SEP-24 withdraw', async () => {
    const res = await request(app)
      .post('/anchor/withdraw/interactive')
      .send({ asset_code: 'USDC', amount: '50' });
    expect(res.status).toBe(401);
  });

  it('rejects invalid amount on SEP-24 withdraw', async () => {
    const res = await request(app)
      .post('/anchor/withdraw/interactive')
      .set('X-Anchor-Token', 'sep10.jwt.token')
      .send({ asset_code: 'USDC', amount: '-10' });
    expect(res.status).toBe(400);
  });

  it('initiates interactive SEP-24 withdraw', async () => {
    const res = await request(app)
      .post('/anchor/withdraw/interactive')
      .set('X-Anchor-Token', 'sep10.jwt.token')
      .send({ asset_code: 'USDC', amount: '50.00' });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('tx-123');
    expect(res.body.url).toContain('https://anchor.example');
  });

  it('polls SEP-24 transaction status', async () => {
    const res = await request(app)
      .get('/anchor/transactions/tx-123')
      .set('X-Anchor-Token', 'sep10.jwt.token');
    expect(res.status).toBe(200);
    expect(res.body.transaction.status).toBe('pending_user_transfer_start');
  });
});
