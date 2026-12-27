/**
 * GET /datasets        — list / search datasets (metadata + price + access terms)
 * GET /datasets/:id    — dataset detail (schema, sample, contributors, consent hash)
 * POST /datasets       — register dataset: write off-chain metadata AND call
 *                        on-chain register_dataset in the same flow
 * GET /provenance/:datasetId — full on-chain event history
 */

import { Router, Request, Response } from 'express';
import { StrKey } from '@stellar/stellar-sdk';
import pool from '../db/pool';
import { DatasetRow, ContributorRow } from '../db/models';
import {
  buildRegisterDatasetTx,
  getDataset,
  getProvenanceEvents,
} from '../chain/client';
import { requireWalletAuth, AuthenticatedRequest } from '../middleware/auth';

const router = Router();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function datasetView(row: DatasetRow, contributors: ContributorRow[]) {
  return {
    id: row.id,
    contract_dataset_id: row.contract_dataset_id,
    owner_address: row.owner_address,
    title: row.title,
    description: row.description,
    metadata_uri: row.metadata_uri,
    consent_hash: row.consent_hash,
    price: row.price,
    duration_secs: row.duration_secs,
    max_queries: row.max_queries,
    schema_preview: row.schema_preview,
    category: row.category,
    created_at: row.created_at,
    contributors: contributors.map((c) => ({
      address: c.address,
      basis_points: c.basis_points,
      label: c.label,
    })),
  };
}

// ---------------------------------------------------------------------------
// GET /datasets
// ---------------------------------------------------------------------------
router.get('/', async (req: Request, res: Response) => {
  const { q, category, page = '1', limit = '20' } = req.query as Record<string, string>;
  const pageNum = Number(page);
  const limitNum = Number(limit);

  if (!Number.isInteger(pageNum) || pageNum < 1 || !Number.isInteger(limitNum) || limitNum < 1 || limitNum > 100) {
    res.status(400).json({ error: 'Invalid pagination parameters: page >= 1 and 1 <= limit <= 100 required' });
    return;
  }

  const offset = (pageNum - 1) * limitNum;

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (q) {
    params.push(`%${q}%`);
    conditions.push(`(d.title ILIKE $${params.length} OR d.description ILIKE $${params.length})`);
  }
  if (category) {
    params.push(category);
    conditions.push(`d.category = $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limitNum, offset);

  const { rows } = await pool.query<DatasetRow>(
    `SELECT * FROM datasets d ${where}
     ORDER BY d.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  res.json({ datasets: rows, page: pageNum, limit: limitNum });
});

// ---------------------------------------------------------------------------
// GET /datasets/:id
// ---------------------------------------------------------------------------
router.get('/:id', async (req: Request, res: Response) => {
  const id = String(req.params.id);
  if (!/^\d+$/.test(id)) {
    res.status(400).json({ error: 'Dataset id must be a positive integer' });
    return;
  }

  const { rows: datasetRows } = await pool.query<DatasetRow>(
    'SELECT * FROM datasets WHERE id = $1',
    [id],
  );
  if (!datasetRows.length) {
    res.status(404).json({ error: 'Dataset not found' });
    return;
  }
  const dataset = datasetRows[0];

  const { rows: contribRows } = await pool.query<ContributorRow>(
    'SELECT * FROM contributors WHERE dataset_id = $1 ORDER BY id',
    [dataset.id],
  );

  res.json(datasetView(dataset, contribRows));
});

// ---------------------------------------------------------------------------
// POST /datasets
// ---------------------------------------------------------------------------
router.post('/', async (req: Request, res: Response) => {
  const {
    owner_address,
    title,
    description = '',
    metadata_uri,
    consent_hash,
    price,
    duration_secs = null,
    max_queries = null,
    contributors,
    schema_preview = null,
    category = null,
  } = req.body as {
    owner_address: string;
    title: string;
    description?: string;
    metadata_uri: string;
    consent_hash: string;
    price: string;
    duration_secs?: string | null;
    max_queries?: number | null;
    contributors: Array<{ address: string; basis_points: number; label?: string }>;
    schema_preview?: unknown;
    category?: string | null;
  };

  // Basic validation.
  if (!owner_address || !title || !metadata_uri || !consent_hash || !price || !contributors?.length) {
    res.status(400).json({ error: 'Missing required fields' });
    return;
  }
  if (!StrKey.isValidEd25519PublicKey(owner_address)) {
    res.status(400).json({ error: 'owner_address must be a valid Stellar Ed25519 public key' });
    return;
  }
  if (!/^[0-9a-fA-F]{64}$/.test(consent_hash)) {
    res.status(400).json({ error: 'consent_hash must be a 64-character SHA-256 hex string' });
    return;
  }
  if (!/^\d+$/.test(String(price))) {
    res.status(400).json({ error: 'price must be a non-negative integer string' });
    return;
  }
  const seenAddresses = new Set<string>();
  for (const c of contributors) {
    if (!c.address || !StrKey.isValidEd25519PublicKey(c.address) || !Number.isInteger(c.basis_points) || c.basis_points <= 0) {
      res.status(400).json({ error: 'Each contributor must have a valid Stellar public key and positive integer basis_points' });
      return;
    }
    if (seenAddresses.has(c.address)) {
      res.status(400).json({ error: 'Duplicate contributor addresses are not allowed' });
      return;
    }
    seenAddresses.add(c.address);
  }
  const bpSum = contributors.reduce((s, c) => s + c.basis_points, 0);
  if (bpSum !== 10_000) {
    res.status(400).json({ error: 'Contributor basis_points must sum to 10000' });
    return;
  }
  if (!duration_secs && !max_queries) {
    res.status(400).json({ error: 'At least one of duration_secs or max_queries must be set' });
    return;
  }

  // Build the unsigned Soroban transaction for the owner to sign.
  const unsignedXdr = await buildRegisterDatasetTx({
    ownerAddress: owner_address,
    metadataUri: metadata_uri,
    consentHash: consent_hash,
    contributors,
    price: BigInt(price),
    accessTerms: {
      duration_secs: duration_secs ? BigInt(duration_secs) : null,
      max_queries: max_queries ?? null,
    },
  });

  // Persist off-chain metadata immediately.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: dsRows } = await client.query<DatasetRow>(
      `INSERT INTO datasets
         (owner_address, title, description, metadata_uri, consent_hash,
          price, duration_secs, max_queries, schema_preview, category)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        owner_address, title, description, metadata_uri, consent_hash,
        price, duration_secs, max_queries,
        schema_preview ? JSON.stringify(schema_preview) : null,
        category,
      ],
    );
    const dataset = dsRows[0];

    for (const c of contributors) {
      await client.query(
        `INSERT INTO contributors (dataset_id, address, basis_points, label)
         VALUES ($1,$2,$3,$4)`,
        [dataset.id, c.address, c.basis_points, c.label ?? null],
      );
    }

    await client.query('COMMIT');

    res.status(201).json({
      dataset_id: dataset.id,
      // Return unsigned XDR for owner's wallet to sign and submit on-chain.
      unsigned_xdr: unsignedXdr,
      message: 'Off-chain metadata saved. Sign and submit unsigned_xdr to complete on-chain registration.',
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

/**
 * PATCH /datasets/:id/confirm — called after the owner's wallet signs and
 * submits the register_dataset transaction, to store the on-chain dataset id.
 */
router.patch('/:id/confirm', requireWalletAuth, async (req: AuthenticatedRequest, res: Response) => {
  const id = String(req.params.id);
  if (!/^\d+$/.test(id)) {
    res.status(400).json({ error: 'Dataset id must be a positive integer' });
    return;
  }

  const { contract_dataset_id } = req.body as { contract_dataset_id: string };

  if (!contract_dataset_id || !/^\d+$/.test(String(contract_dataset_id))) {
    res.status(400).json({ error: 'contract_dataset_id must be a positive integer string' });
    return;
  }

  if (req.walletAddress) {
    const { rows } = await pool.query<DatasetRow>('SELECT owner_address FROM datasets WHERE id = $1', [id]);
    if (!rows.length) {
      res.status(404).json({ error: 'Dataset not found' });
      return;
    }
    if (rows[0].owner_address !== req.walletAddress) {
      res.status(403).json({ error: 'Only the dataset owner can confirm registration' });
      return;
    }
  }

  await pool.query(
    'UPDATE datasets SET contract_dataset_id = $1 WHERE id = $2',
    [contract_dataset_id, id],
  );

  // Record persistent provenance entry for dataset registration.
  pool.query(
    `INSERT INTO provenance_events (dataset_id, topic, actor_address, payload)
     VALUES ($1, 'REGISTRY/Register', $2, $3)`,
    [contract_dataset_id, req.walletAddress ?? null, JSON.stringify({ local_dataset_id: Number(id) })],
  ).catch(() => {});

  res.json({ success: true });
});

// ---------------------------------------------------------------------------
// GET /provenance/:datasetId
// ---------------------------------------------------------------------------
export const provenanceRouter = Router();

provenanceRouter.get('/:datasetId', async (req: Request, res: Response) => {
  const datasetId = String(req.params.datasetId);
  if (!/^\d+$/.test(datasetId)) {
    res.status(400).json({ error: 'datasetId must be a non-negative integer' });
    return;
  }

  const startLedgerRaw = req.query.startLedger as string | undefined;
  const startLedger = startLedgerRaw && /^\d+$/.test(startLedgerRaw) ? Number(startLedgerRaw) : undefined;

  const [rpcEvents, dbResult] = await Promise.all([
    getProvenanceEvents(BigInt(datasetId), startLedger ? { startLedger } : undefined),
    pool
      .query(
        `SELECT topic, payload, ledger, tx_hash, actor_address, license_id, created_at
         FROM provenance_events
         WHERE dataset_id = $1
         ORDER BY created_at DESC
         LIMIT 200`,
        [datasetId],
      )
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
  ]);

  const dbEvents = dbResult.rows.map((r) => ({
    topic: String(r.topic),
    data: {
      ...(typeof r.payload === 'object' && r.payload !== null ? r.payload : {}),
      actor_address: r.actor_address ?? undefined,
      license_id: r.license_id != null ? String(r.license_id) : undefined,
    },
    ledger: r.ledger != null ? Number(r.ledger) : 0,
    timestamp: r.created_at ? Math.floor(new Date(String(r.created_at)).getTime() / 1000) : 0,
    txHash: r.tx_hash ? String(r.tx_hash) : undefined,
    source: 'db' as const,
  }));

  const events = [...rpcEvents, ...dbEvents];
  // Stringify BigInt values so JSON.stringify doesn't throw.
  const serializable = JSON.parse(
    JSON.stringify(events, (_key, value) =>
      typeof value === 'bigint' ? value.toString() : value,
    ),
  );
  res.json({ dataset_id: datasetId, events: serializable });
});

export default router;
