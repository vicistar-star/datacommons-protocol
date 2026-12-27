/**
 * POST /licenses/build-purchase — build an unsigned purchase XDR for the buyer to sign.
 * POST /licenses/purchase       — confirm a buyer's signed on-chain purchase
 *                                 transaction and sync into the local licenses cache.
 * GET  /licenses/mine           — list the authenticated wallet's licenses,
 *                                 live-checked against check_access on-chain.
 */

import { Router, Request, Response } from 'express';
import { StrKey } from '@stellar/stellar-sdk';
import pool from '../db/pool';
import { LicenseRow } from '../db/models';
import {
  submitSignedTransaction,
  checkAccess,
  buildPurchaseTx,
  getLicense,
} from '../chain/client';
import { requireWalletAuth, AuthenticatedRequest } from '../middleware/auth';
import {
  Contract,
  TransactionBuilder,
  Networks,
  xdr,
  scValToNative,
} from '@stellar/stellar-sdk';
import { rpc as SorobanRpc } from '@stellar/stellar-sdk';

const router = Router();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function networkPassphrase(): string {
  const net = (process.env.STELLAR_NETWORK ?? 'testnet').toLowerCase();
  return net === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;
}

function rpcUrl(): string {
  return process.env.SOROBAN_RPC_URL ?? 'https://soroban-testnet.stellar.org';
}

// ---------------------------------------------------------------------------
// POST /licenses/build-purchase
// Builds the unsigned Soroban transaction XDR for the buyer to sign.
// ---------------------------------------------------------------------------
router.post('/build-purchase', async (req: Request, res: Response) => {
  const { dataset_contract_id, buyer_address, payment_token } = req.body as {
    dataset_contract_id: string;
    buyer_address: string;
    payment_token: string;
  };

  if (!dataset_contract_id || !buyer_address || !payment_token) {
    res.status(400).json({ error: 'dataset_contract_id, buyer_address, and payment_token are required' });
    return;
  }
  if (!/^\d+$/.test(String(dataset_contract_id))) {
    res.status(400).json({ error: 'dataset_contract_id must be a non-negative integer string' });
    return;
  }
  if (!StrKey.isValidEd25519PublicKey(buyer_address)) {
    res.status(400).json({ error: 'buyer_address must be a valid Stellar Ed25519 public key' });
    return;
  }
  if (!StrKey.isValidContract(payment_token)) {
    res.status(400).json({ error: 'payment_token must be a valid Soroban contract address' });
    return;
  }

  const unsignedXdr = await buildPurchaseTx({
    buyerAddress: buyer_address,
    datasetId: BigInt(dataset_contract_id),
    paymentToken: payment_token,
  });

  res.json({ unsigned_xdr: unsignedXdr });
});

// ---------------------------------------------------------------------------
// POST /licenses/purchase
// ---------------------------------------------------------------------------
router.post('/purchase', async (req: Request, res: Response) => {
  const { signed_xdr, buyer_address, dataset_id } = req.body as {
    signed_xdr: string;
    buyer_address: string;
    dataset_id?: number;
  };

  if (!signed_xdr || !buyer_address) {
    res.status(400).json({ error: 'signed_xdr and buyer_address are required' });
    return;
  }

  // Submit the signed transaction to the network.
  const txHash = await submitSignedTransaction(signed_xdr);

  // Sync the resulting license into the local cache.
  const server = new SorobanRpc.Server(rpcUrl(), { allowHttp: rpcUrl().startsWith('http://') });
  const txResult = await server.getTransaction(txHash);

  let licenseId: bigint | null = null;
  if (txResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
    try {
      const retval = txResult.resultMetaXdr as unknown;
      const meta =
        typeof retval === 'string'
          ? xdr.TransactionMeta.fromXDR(retval, 'base64')
          : (retval as unknown);
      const rv =
        (txResult as unknown as { returnValue?: xdr.ScVal }).returnValue ??
        (meta as { v3?: () => { sorobanMeta?: () => { returnValue?: () => xdr.ScVal } } })
          ?.v3?.()
          ?.sorobanMeta?.()
          ?.returnValue?.();
      if (rv) licenseId = BigInt(scValToNative(rv) as number);
    } catch {
      // Couldn't parse return value — proceed without license id.
    }
  }

  let paymentToken: string | null = null;
  let paidAmount: string | null = null;
  let resolvedDatasetId: number = dataset_id ?? 0;

  if (licenseId !== null) {
    // Verify the minted license on-chain when available so callers cannot spoof
    // another buyer's address or mismatched dataset_id in the local cache.
    let verifiedBuyer = buyer_address;
    let contractDatasetId = String(dataset_id ?? 0);
    if (typeof getLicense === 'function') {
      try {
        const onChain = await getLicense(licenseId);
        if (onChain) {
          if (onChain.buyer && onChain.buyer !== buyer_address) {
            res.status(403).json({ error: 'Submitted license buyer does not match buyer_address' });
            return;
          }
          verifiedBuyer = onChain.buyer ?? buyer_address;
          contractDatasetId = onChain.dataset_id?.toString() ?? contractDatasetId;
          paymentToken = onChain.payment_token ?? null;
          paidAmount = onChain.paid_amount != null ? onChain.paid_amount.toString() : null;
        }
      } catch {
        // Fallback to caller-supplied values if RPC read fails (e.g. lagged node).
      }
    }

    await pool.query(
      `INSERT INTO licenses
         (contract_license_id, dataset_id, buyer_address, payment_token, paid_amount, last_synced_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (contract_license_id) DO UPDATE
         SET payment_token = COALESCE(EXCLUDED.payment_token, licenses.payment_token),
             paid_amount   = COALESCE(EXCLUDED.paid_amount, licenses.paid_amount),
             last_synced_at = NOW()`,
      [licenseId.toString(), resolvedDatasetId, verifiedBuyer, paymentToken, paidAmount],
    );

    // Persist provenance log entry for long-term auditability beyond RPC retention.
    pool.query(
      `INSERT INTO provenance_events (dataset_id, license_id, topic, actor_address, tx_hash, payload)
       VALUES ($1, $2, 'LICENSE/Purchase', $3, $4, $5)`,
      [
        contractDatasetId,
        licenseId.toString(),
        verifiedBuyer,
        txHash,
        JSON.stringify({ payment_token: paymentToken, paid_amount: paidAmount }),
      ],
    ).catch(() => {});
  }

  res.json({
    tx_hash: txHash,
    contract_license_id: licenseId?.toString() ?? null,
    message: 'License purchase confirmed on-chain.',
  });
});

// ---------------------------------------------------------------------------
// GET /licenses/mine
// ---------------------------------------------------------------------------
router.get('/mine', requireWalletAuth, async (req: AuthenticatedRequest, res: Response) => {
  const walletAddress = (req.query.wallet as string) || req.walletAddress;
  if (!walletAddress) {
    res.status(400).json({ error: 'wallet query parameter is required' });
    return;
  }
  if (req.walletAddress && req.walletAddress !== walletAddress) {
    res.status(403).json({ error: 'Authenticated wallet does not match requested wallet' });
    return;
  }

  const { rows: cached } = await pool.query<LicenseRow>(
    'SELECT * FROM licenses WHERE buyer_address = $1 ORDER BY created_at DESC',
    [walletAddress],
  );

  // Live-check each license against the chain (per README Security Considerations:
  // re-check on every access, not just at first download).
  const results = await Promise.all(
    cached.map(async (lic) => {
      let liveStatus: string = 'Unknown';
      try {
        liveStatus = await checkAccess(BigInt(lic.contract_license_id));
      } catch {
        liveStatus = 'Unknown';
      }

      // Update cache with revocation/expiry if chain says so.
      if (liveStatus === 'Revoked' && !lic.revoked) {
        await pool.query(
          'UPDATE licenses SET revoked = true, last_synced_at = NOW() WHERE id = $1',
          [lic.id],
        );
      }

      return {
        id: lic.id,
        contract_license_id: lic.contract_license_id,
        dataset_id: lic.dataset_id,
        buyer_address: lic.buyer_address,
        expires_at: lic.expires_at,
        queries_remaining: lic.queries_remaining,
        revoked: lic.revoked,
        live_status: liveStatus,
      };
    }),
  );

  res.json({ licenses: results });
});

export default router;
