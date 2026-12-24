import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { requireWalletAuth, buildAuthPayload, AuthenticatedRequest } from './auth';

const app = express();
app.get('/licenses/mine', requireWalletAuth, (req: AuthenticatedRequest, res) => {
  res.json({ wallet: req.walletAddress });
});

describe('requireWalletAuth middleware', () => {
  const prevForce = process.env.FORCE_AUTH_IN_TEST;

  beforeEach(() => {
    process.env.FORCE_AUTH_IN_TEST = 'true';
  });

  afterEach(() => {
    if (prevForce === undefined) delete process.env.FORCE_AUTH_IN_TEST;
    else process.env.FORCE_AUTH_IN_TEST = prevForce;
  });

  it('rejects requests without auth headers with 401', async () => {
    const res = await request(app).get('/licenses/mine');
    expect(res.status).toBe(401);
  });

  it('rejects invalid Stellar public key with 401', async () => {
    const res = await request(app)
      .get('/licenses/mine')
      .set('x-stellar-address', 'NOT_A_KEY')
      .set('x-stellar-timestamp', String(Math.floor(Date.now() / 1000)))
      .set('x-stellar-signature', 'AAAA');
    expect(res.status).toBe(401);
  });

  it('rejects expired timestamp with 401', async () => {
    const kp = Keypair.random();
    const expiredTs = String(Math.floor(Date.now() / 1000) - 600);
    const payload = buildAuthPayload('GET', '/licenses/mine', expiredTs);
    const sig = Buffer.from(kp.sign(Buffer.from(payload, 'utf8'))).toString('base64');

    const res = await request(app)
      .get('/licenses/mine')
      .set('x-stellar-address', kp.publicKey())
      .set('x-stellar-timestamp', expiredTs)
      .set('x-stellar-signature', sig);
    expect(res.status).toBe(401);
  });

  it('rejects tampered signature with 401', async () => {
    const kp = Keypair.random();
    const otherKp = Keypair.random();
    const ts = String(Math.floor(Date.now() / 1000));
    const payload = buildAuthPayload('GET', '/licenses/mine', ts);
    const sig = otherKp.sign(Buffer.from(payload, 'utf8')).toString('base64');

    const res = await request(app)
      .get('/licenses/mine')
      .set('x-stellar-address', kp.publicKey())
      .set('x-stellar-timestamp', ts)
      .set('x-stellar-signature', sig);
    expect(res.status).toBe(401);
  });

  it('accepts valid Ed25519 signature and attaches walletAddress', async () => {
    const kp = Keypair.random();
    const ts = String(Math.floor(Date.now() / 1000));
    const payload = buildAuthPayload('GET', '/licenses/mine', ts);
    const sig = Buffer.from(kp.sign(Buffer.from(payload, 'utf8'))).toString('base64');

    const res = await request(app)
      .get('/licenses/mine')
      .set('x-stellar-address', kp.publicKey())
      .set('x-stellar-timestamp', ts)
      .set('x-stellar-signature', sig);
    expect(res.status).toBe(200);
    expect(res.body.wallet).toBe(kp.publicKey());
  });
});
