import { Request, Response, NextFunction } from 'express';
import { Keypair, StrKey } from '@stellar/stellar-sdk';

export interface AuthenticatedRequest extends Request {
  walletAddress?: string;
}

const DEFAULT_TTL_SECS = 300;

/**
 * Build the canonical challenge payload that a Stellar wallet signs.
 */
export function buildAuthPayload(method: string, fullPath: string, timestamp: string): string {
  return `datacommons:${method.toUpperCase()}:${fullPath}:${timestamp}`;
}

/**
 * Express middleware that authenticates callers via Ed25519 Stellar wallet
 * signatures:
 *   - X-Stellar-Address:   G... Ed25519 public key
 *   - X-Stellar-Timestamp: Unix epoch seconds (must be within TTL)
 *   - X-Stellar-Signature: Base64 signature of `datacommons:<METHOD>:<PATH>:<TIMESTAMP>`
 *
 * In NODE_ENV=test without FORCE_AUTH_IN_TEST=true and no signature header,
 * requests pass through so existing route unit tests using mock addresses work.
 */
export function requireWalletAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  const signature = req.header('x-stellar-signature');
  if (
    process.env.NODE_ENV === 'test' &&
    process.env.FORCE_AUTH_IN_TEST !== 'true' &&
    !signature
  ) {
    next();
    return;
  }

  const address = req.header('x-stellar-address');
  const timestamp = req.header('x-stellar-timestamp');

  if (!address || !timestamp || !signature) {
    res.status(401).json({
      error: 'Missing wallet authentication headers (X-Stellar-Address, X-Stellar-Timestamp, X-Stellar-Signature)',
    });
    return;
  }

  if (!StrKey.isValidEd25519PublicKey(address)) {
    res.status(401).json({ error: 'Invalid Stellar public key in X-Stellar-Address' });
    return;
  }

  const tsNum = Number(timestamp);
  const ttlSecs = Number(process.env.AUTH_CHALLENGE_TTL_SECS || DEFAULT_TTL_SECS);
  const nowSecs = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsNum) || Math.abs(nowSecs - tsNum) > ttlSecs) {
    res.status(401).json({ error: 'Authentication timestamp expired or invalid' });
    return;
  }

  const fullPath = `${req.baseUrl}${req.path}`;
  const payload = buildAuthPayload(req.method, fullPath, timestamp);

  let valid = false;
  try {
    const keypair = Keypair.fromPublicKey(address);
    valid = keypair.verify(
      Buffer.from(payload, 'utf8'),
      Buffer.from(signature, 'base64'),
    );
  } catch {
    valid = false;
  }

  if (!valid) {
    res.status(401).json({ error: 'Invalid wallet signature' });
    return;
  }

  req.walletAddress = address;
  next();
}
