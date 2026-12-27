/**
 * /anchor routes — SEP-10 authentication & SEP-24 interactive off-ramp proxy.
 *
 * Lets contributors convert USDC payouts to local currencies/mobile money via
 * any configured SEP-24 Stellar Anchor.
 */

import { Router, Request, Response } from 'express';
import { StrKey } from '@stellar/stellar-sdk';
import { requireWalletAuth, AuthenticatedRequest } from '../middleware/auth';
import {
  fetchAnchorInfo,
  requestSep10Challenge,
  submitSep10Challenge,
  initiateSep24Withdraw,
  getSep24Transaction,
} from '../anchor/sep24';

const router = Router();

// GET /anchor/info — list anchor capabilities and supported assets.
router.get('/info', async (_req: Request, res: Response) => {
  const info = await fetchAnchorInfo();
  res.json(info);
});

// GET /anchor/auth/challenge?account=G... — fetch SEP-10 challenge XDR to sign in wallet.
router.get('/auth/challenge', async (req: Request, res: Response) => {
  const account = String(req.query.account ?? '');
  if (!StrKey.isValidEd25519PublicKey(account)) {
    res.status(400).json({ error: 'account query param must be a valid Stellar Ed25519 public key' });
    return;
  }
  const challenge = await requestSep10Challenge(account);
  res.json(challenge);
});

// POST /anchor/auth/token — exchange wallet-signed SEP-10 XDR for anchor JWT.
router.post('/auth/token', async (req: Request, res: Response) => {
  const { transaction } = req.body as { transaction?: string };
  if (!transaction || typeof transaction !== 'string') {
    res.status(400).json({ error: 'Signed SEP-10 transaction XDR is required' });
    return;
  }
  const token = await submitSep10Challenge(transaction);
  res.json(token);
});

// POST /anchor/withdraw/interactive — initiate SEP-24 local-currency off-ramp.
router.post(
  '/withdraw/interactive',
  requireWalletAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const anchorJwt = req.header('x-anchor-token');
    if (!anchorJwt) {
      res.status(401).json({ error: 'Missing X-Anchor-Token header (SEP-10 JWT)' });
      return;
    }

    const { asset_code, amount, lang } = req.body as {
      asset_code?: string;
      amount?: string;
      lang?: string;
    };

    if (amount !== undefined && !/^\d+(\.\d+)?$/.test(String(amount))) {
      res.status(400).json({ error: 'amount must be a positive decimal string' });
      return;
    }

    const result = await initiateSep24Withdraw({
      jwt: anchorJwt,
      assetCode: asset_code,
      amount,
      account: req.walletAddress,
      lang,
    });
    res.json(result);
  },
);

// GET /anchor/transactions/:id — poll SEP-24 withdrawal status.
router.get('/transactions/:id', async (req: Request, res: Response) => {
  const anchorJwt = req.header('x-anchor-token');
  if (!anchorJwt) {
    res.status(401).json({ error: 'Missing X-Anchor-Token header (SEP-10 JWT)' });
    return;
  }
  const id = String(req.params.id ?? '');
  if (!id) {
    res.status(400).json({ error: 'Transaction id is required' });
    return;
  }
  const tx = await getSep24Transaction({ jwt: anchorJwt, id });
  res.json(tx);
});

export default router;
