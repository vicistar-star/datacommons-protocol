/**
 * POST /query/:licenseId — metered query proxy
 *
 * Per README "Smart Contract Design":
 *   1. Calls check_access on-chain — license must be Active.
 *   2. Calls consume_query on-chain (decrements counter, emits QueryConsumed).
 *   3. Executes the requested query server-side against the dataset.
 *   4. Returns only the query result — never the raw file.
 *
 * Per README "Security Considerations":
 *   - Expiry is re-checked on every access attempt (not only at first download).
 *   - For time-boxed licenses, a decryption key is only released after on-chain
 *     license verification; for query-based licenses the raw file is never
 *     returned.
 */

import { Router, Response } from 'express';
import pool from '../db/pool';
import { LicenseRow, DatasetRow } from '../db/models';
import { checkAccess, consumeQuery } from '../chain/client';
import { downloadAndDecrypt } from '../storage/index';
import { requireWalletAuth, AuthenticatedRequest } from '../middleware/auth';

const router = Router();

// ---------------------------------------------------------------------------
// Query executor
// ---------------------------------------------------------------------------

/**
 * Supported query types.
 * Supports:
 *   - count
 *   - sample (N random rows)
 *   - filter (equality match on field)
 *   - aggregate (privacy-preserving numeric summary: sum | avg | min | max)
 *
 * The raw dataset file is expected to be newline-delimited JSON (NDJSON).
 * If the file is not NDJSON, count returns the byte length and other queries
 * return an informational response.
 */
type QueryRequest =
  | { type: 'count' }
  | { type: 'sample'; n: number }
  | { type: 'filter'; field: string; value: string | number }
  | { type: 'aggregate'; field: string; op: 'sum' | 'avg' | 'min' | 'max' };

const FORBIDDEN_FIELDS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_AGG_OPS = new Set(['sum', 'avg', 'min', 'max']);

function executeQuery(plaintext: Buffer, query: QueryRequest): unknown {
  // Attempt to parse as NDJSON.
  const text = plaintext.toString('utf8');
  const lines = text.split('\n').filter((l) => l.trim());

  let records: unknown[] = [];
  let parseOk = true;
  for (const line of lines) {
    try {
      records.push(JSON.parse(line));
    } catch {
      parseOk = false;
      break;
    }
  }

  if (!parseOk) {
    // Fall back to raw stats — never return the file content.
    return {
      type: 'stats',
      byte_count: plaintext.length,
      note: 'Dataset is not NDJSON; only byte-level stats available.',
    };
  }

  switch (query.type) {
    case 'count':
      return { count: records.length };

    case 'sample': {
      const n = Math.min(query.n, records.length);
      const shuffled = [...records].sort(() => Math.random() - 0.5);
      return { sample: shuffled.slice(0, n), total: records.length };
    }

    case 'filter': {
      const matched = records.filter((r) => {
        const obj = r as Record<string, unknown>;
        return String(obj[query.field]) === String(query.value);
      });
      return { results: matched, matched: matched.length, total: records.length };
    }

    case 'aggregate': {
      const values: number[] = [];
      for (const r of records) {
        const obj = r as Record<string, unknown>;
        const raw = obj[query.field];
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          values.push(raw);
        }
      }
      if (values.length === 0) {
        return { field: query.field, op: query.op, value: null, matched: 0, total: records.length };
      }
      let value: number;
      switch (query.op) {
        case 'sum':
          value = values.reduce((a, b) => a + b, 0);
          break;
        case 'avg':
          value = values.reduce((a, b) => a + b, 0) / values.length;
          break;
        case 'min':
          value = Math.min(...values);
          break;
        case 'max':
          value = Math.max(...values);
          break;
      }
      return { field: query.field, op: query.op, value, matched: values.length, total: records.length };
    }
  }
}

// ---------------------------------------------------------------------------
// POST /query/:licenseId
// ---------------------------------------------------------------------------
router.post('/:licenseId', requireWalletAuth, async (req: AuthenticatedRequest, res: Response) => {
  const rawLicenseId = String(req.params.licenseId);
  if (!/^\d+$/.test(rawLicenseId)) {
    res.status(400).json({ error: 'licenseId must be a non-negative integer' });
    return;
  }
  const licenseId = BigInt(rawLicenseId);
  const query = req.body as QueryRequest;

  if (!query?.type || !['count', 'sample', 'filter', 'aggregate'].includes(query.type)) {
    res.status(400).json({ error: 'query.type is required (count | sample | filter | aggregate)' });
    return;
  }
  if (query.type === 'sample') {
    if (!Number.isInteger(query.n) || query.n < 1 || query.n > 1000) {
      res.status(400).json({ error: 'sample query requires integer n between 1 and 1000' });
      return;
    }
  }
  if (query.type === 'filter') {
    if (!query.field || typeof query.field !== 'string' || FORBIDDEN_FIELDS.has(query.field) || query.value === undefined) {
      res.status(400).json({ error: 'filter query requires a valid field and value' });
      return;
    }
  }
  if (query.type === 'aggregate') {
    if (
      !query.field ||
      typeof query.field !== 'string' ||
      FORBIDDEN_FIELDS.has(query.field) ||
      !VALID_AGG_OPS.has(query.op)
    ) {
      res.status(400).json({ error: 'aggregate query requires a valid field and op (sum | avg | min | max)' });
      return;
    }
  }

  // ------------------------------------------------------------------
  // Step 1: Re-check access on-chain (every request — not just first).
  // ------------------------------------------------------------------
  const status = await checkAccess(licenseId);
  if (status !== 'Active') {
    res.status(403).json({ error: `Access denied: license status is ${status}` });
    return;
  }

  // ------------------------------------------------------------------
  // Step 2: Verify local license + dataset metadata exist BEFORE burning
  //         an on-chain query credit.
  // ------------------------------------------------------------------
  const { rows: licenseRows } = await pool.query<LicenseRow>(
    'SELECT * FROM licenses WHERE contract_license_id = $1',
    [licenseId.toString()],
  );

  if (!licenseRows.length) {
    res.status(404).json({ error: 'License not found in local cache' });
    return;
  }

  const license = licenseRows[0];

  // When authenticated via Stellar wallet signature, verify caller owns this license.
  if (req.walletAddress && license.buyer_address !== req.walletAddress) {
    res.status(403).json({ error: 'Authenticated wallet does not own this license' });
    return;
  }

  const { rows: datasetRows } = await pool.query<DatasetRow>(
    'SELECT * FROM datasets WHERE id = $1',
    [license.dataset_id],
  );

  if (!datasetRows.length) {
    res.status(404).json({ error: 'Dataset not found' });
    return;
  }

  // ------------------------------------------------------------------
  // Step 3: Consume one query credit on-chain, then execute server-side.
  //         The raw decrypted file is never sent to the buyer.
  // ------------------------------------------------------------------
  await consumeQuery(licenseId);

  const dataset = datasetRows[0];
  const contractDatasetId = BigInt(dataset.contract_dataset_id ?? '0');

  // Record persistent provenance entry (best-effort; never fail query on audit log error).
  pool.query(
    `INSERT INTO provenance_events (dataset_id, license_id, topic, actor_address, payload)
     VALUES ($1, $2, 'LICENSE/Query', $3, $4)`,
    [
      contractDatasetId.toString(),
      licenseId.toString(),
      req.walletAddress ?? license.buyer_address,
      JSON.stringify({ query_type: query.type }),
    ],
  ).catch(() => {});

  // Download and decrypt the file — key released only after license verified above.
  const plaintext = await downloadAndDecrypt(dataset.metadata_uri, contractDatasetId);

  // Execute the query and return only the result.
  const result = executeQuery(plaintext, query);

  res.json({
    license_id: licenseId.toString(),
    dataset_id: dataset.contract_dataset_id,
    query,
    result,
  });
});

export default router;
