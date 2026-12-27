/**
 * api.ts — thin fetch wrappers around the backend REST API.
 *
 * All functions throw on non-2xx responses. BigInt fields come back as
 * strings from the backend (JSON.stringify can't serialise BigInt natively).
 */

const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:4000';
const REQUEST_TIMEOUT_MS = 15_000;

async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(input, { ...init, signal: controller.signal });
    if (!res.ok) {
      const text = await res.text();
      let message = text;
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (parsed?.error) message = parsed.error;
      } catch {
        // Use raw text when response is not JSON.
      }
      throw new Error(message || `Request failed with status ${res.status}`);
    }
    return res;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new Error('Request timed out. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Types matching backend response shapes
// ---------------------------------------------------------------------------

export interface ContributorDTO {
  address: string;
  basis_points: number;
  label: string | null;
}

export interface DatasetDTO {
  id: number;
  contract_dataset_id: string | null;
  owner_address: string;
  title: string;
  description: string;
  metadata_uri: string;
  consent_hash: string;
  price: string;
  duration_secs: string | null;
  max_queries: number | null;
  schema_preview: unknown;
  category: string | null;
  active?: boolean;
  created_at: string;
  contributors: ContributorDTO[];
}

export interface DatasetListResponse {
  datasets: DatasetDTO[];
  page: number;
  limit: number;
}

export interface LicenseDTO {
  id: number;
  contract_license_id: string;
  dataset_id: number;
  buyer_address: string;
  expires_at: string | null;
  queries_remaining: number | null;
  payment_token?: string | null;
  paid_amount?: string | null;
  revoked: boolean;
  live_status: string;
}

export interface WalletAuthHeaders {
  'X-Stellar-Address': string;
  'X-Stellar-Timestamp': string;
  'X-Stellar-Signature': string;
}

export type QueryPayload =
  | { type: 'count' }
  | { type: 'sample'; n: number }
  | { type: 'filter'; field: string; value: string }
  | { type: 'aggregate'; field: string; op: 'sum' | 'avg' | 'min' | 'max' };

export interface ProvenanceEventDTO {
  topic: string;
  data: unknown;
  ledger: number;
  timestamp: number;
  contractId?: string;
  txHash?: string;
  source?: 'rpc' | 'db';
}

export interface QueryResult {
  license_id: string;
  dataset_id: string | null;
  query: unknown;
  result: unknown;
}

// ---------------------------------------------------------------------------
// Dataset endpoints
// ---------------------------------------------------------------------------

export async function fetchDatasets(
  params: { q?: string; category?: string; page?: number } = {},
): Promise<DatasetListResponse> {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.category) qs.set('category', params.category);
  if (params.page) qs.set('page', String(params.page));
  const res = await apiFetch(`${API_URL}/datasets?${qs}`);
  return res.json();
}

export async function fetchDataset(id: string | number): Promise<DatasetDTO> {
  const res = await apiFetch(`${API_URL}/datasets/${id}`);
  return res.json();
}

export interface RegisterDatasetPayload {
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
  category?: string;
}

export async function registerDataset(
  payload: RegisterDatasetPayload,
): Promise<{ dataset_id: number; unsigned_xdr: string; message: string }> {
  const res = await apiFetch(`${API_URL}/datasets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

export async function confirmDatasetRegistration(
  dbId: number,
  contractDatasetId: string,
  authHeaders?: WalletAuthHeaders,
): Promise<void> {
  await apiFetch(`${API_URL}/datasets/${dbId}/confirm`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ contract_dataset_id: contractDatasetId }),
  });
}

// ---------------------------------------------------------------------------
// License endpoints
// ---------------------------------------------------------------------------

export async function buildPurchaseTx(
  datasetContractId: string,
  buyerAddress: string,
): Promise<string> {
  const stablecoin =
    (import.meta.env.VITE_STABLECOIN_CONTRACT_ID as string | undefined) ?? '';
  const res = await apiFetch(`${API_URL}/licenses/build-purchase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      dataset_contract_id: datasetContractId,
      buyer_address: buyerAddress,
      payment_token: stablecoin,
    }),
  });
  const data = await res.json() as { unsigned_xdr: string };
  return data.unsigned_xdr;
}

export async function confirmPurchase(
  signedXdr: string,
  buyerAddress: string,
  datasetId?: number,
): Promise<{ tx_hash: string; contract_license_id: string | null }> {
  const res = await apiFetch(`${API_URL}/licenses/purchase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ signed_xdr: signedXdr, buyer_address: buyerAddress, dataset_id: datasetId }),
  });
  return res.json();
}

export async function fetchMyLicenses(
  walletAddress: string,
  authHeaders?: WalletAuthHeaders,
): Promise<LicenseDTO[]> {
  const res = await apiFetch(
    `${API_URL}/licenses/mine?wallet=${encodeURIComponent(walletAddress)}`,
    authHeaders ? { headers: { ...authHeaders } } : undefined,
  );
  const data = await res.json() as { licenses: LicenseDTO[] };
  return data.licenses;
}

// ---------------------------------------------------------------------------
// Query proxy endpoint
// ---------------------------------------------------------------------------

export async function submitQuery(
  licenseId: string,
  query: QueryPayload,
  authHeaders?: WalletAuthHeaders,
): Promise<QueryResult> {
  const res = await apiFetch(`${API_URL}/query/${encodeURIComponent(licenseId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify(query),
  });
  return res.json();
}

// ---------------------------------------------------------------------------
// Provenance endpoint
// ---------------------------------------------------------------------------

export async function fetchProvenance(
  datasetId: string | number,
  startLedger?: number,
): Promise<{ dataset_id: string; events: ProvenanceEventDTO[] }> {
  const qs = startLedger ? `?startLedger=${encodeURIComponent(String(startLedger))}` : '';
  const res = await apiFetch(`${API_URL}/provenance/${encodeURIComponent(String(datasetId))}${qs}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// SEP-10 / SEP-24 Anchor endpoints
// ---------------------------------------------------------------------------

export async function fetchAnchorInfo(): Promise<Record<string, unknown>> {
  const res = await apiFetch(`${API_URL}/anchor/info`);
  return res.json();
}

export async function fetchSep10Challenge(
  account: string,
): Promise<{ transaction: string; network_passphrase?: string }> {
  const res = await apiFetch(`${API_URL}/anchor/auth/challenge?account=${encodeURIComponent(account)}`);
  return res.json();
}

export async function exchangeSep10Token(signedTransaction: string): Promise<{ token: string }> {
  const res = await apiFetch(`${API_URL}/anchor/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transaction: signedTransaction }),
  });
  return res.json();
}

export async function initiateAnchorWithdraw(
  anchorToken: string,
  payload: { asset_code?: string; amount?: string; lang?: string },
  authHeaders?: WalletAuthHeaders,
): Promise<{ type: string; url: string; id: string }> {
  const res = await apiFetch(`${API_URL}/anchor/withdraw/interactive`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Anchor-Token': anchorToken,
      ...authHeaders,
    },
    body: JSON.stringify(payload),
  });
  return res.json();
}

export async function fetchAnchorTransaction(
  anchorToken: string,
  id: string,
): Promise<Record<string, unknown>> {
  const res = await apiFetch(`${API_URL}/anchor/transactions/${encodeURIComponent(id)}`, {
    headers: { 'X-Anchor-Token': anchorToken },
  });
  return res.json();
}
