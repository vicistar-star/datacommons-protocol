/**
 * Dataset Detail page.
 *
 * Shows full metadata, contributor list, consent-hash indicator, price and
 * access terms.  Includes a purchase flow that:
 *   1. Calls POST /licenses/build-purchase to get the unsigned XDR.
 *   2. Signs it via the connected wallet.
 *   3. Confirms via POST /licenses/purchase.
 *
 * Supports both time-boxed and query-based licenses (per README hybrid model).
 */

import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  fetchDataset,
  fetchProvenance,
  DatasetDTO,
  ProvenanceEventDTO,
  buildPurchaseTx,
  confirmPurchase,
} from '../hooks/api';
import { useWallet } from '../wallet/WalletContext';

function formatPrice(price: string): string {
  const units = Number(price) / 1e7;
  return `${units.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`;
}

function accessDescription(ds: DatasetDTO): string {
  const parts: string[] = [];
  if (ds.duration_secs) {
    const days = Math.round(Number(ds.duration_secs) / 86400);
    parts.push(`Time-boxed: ${days} day${days !== 1 ? 's' : ''} from purchase`);
  }
  if (ds.max_queries) {
    parts.push(`Query-metered: up to ${ds.max_queries} queries`);
  }
  return parts.join(' · ') || 'No access terms specified.';
}

type PurchaseState = 'idle' | 'building' | 'signing' | 'confirming' | 'done' | 'error';

const DatasetDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { address, connect, signTransaction } = useWallet();

  const [dataset, setDataset] = useState<DatasetDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [provenance, setProvenance] = useState<ProvenanceEventDTO[]>([]);
  const [provenanceLoading, setProvenanceLoading] = useState(false);

  const [purchaseState, setPurchaseState] = useState<PurchaseState>('idle');
  const [purchaseError, setPurchaseError] = useState<string | null>(null);
  const [licenseId, setLicenseId] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    fetchDataset(id)
      .then((ds) => {
        setDataset(ds);
        if (ds.contract_dataset_id) {
          setProvenanceLoading(true);
          fetchProvenance(ds.contract_dataset_id)
            .then((res) => setProvenance(res.events))
            .catch(() => setProvenance([]))
            .finally(() => setProvenanceLoading(false));
        }
      })
      .catch((e) => setFetchError((e as Error).message))
      .finally(() => setLoading(false));
  }, [id]);

  const handlePurchase = async () => {
    if (!dataset?.contract_dataset_id) {
      setPurchaseError('Dataset is not yet registered on-chain.');
      return;
    }
    if (!address) {
      try { await connect(); } catch { return; }
      return;
    }

    setPurchaseState('building');
    setPurchaseError(null);
    try {
      // Step 1: build unsigned XDR
      const unsignedXdr = await buildPurchaseTx(dataset.contract_dataset_id, address);

      // Step 2: sign via wallet
      setPurchaseState('signing');
      const signedXdr = await signTransaction(unsignedXdr);

      // Step 3: confirm on-chain
      setPurchaseState('confirming');
      const { contract_license_id } = await confirmPurchase(signedXdr, address, dataset.id);

      setLicenseId(contract_license_id);
      setPurchaseState('done');
    } catch (e) {
      setPurchaseError((e as Error).message);
      setPurchaseState('error');
    }
  };

  if (loading) return <p>Loading…</p>;
  if (fetchError) return <p style={{ color: '#ef4444' }}>Error: {fetchError}</p>;
  if (!dataset) return <p>Dataset not found.</p>;

  const bpSum = dataset.contributors.reduce((s, c) => s + c.basis_points, 0);

  return (
    <div style={{ maxWidth: '880px', margin: '0 auto' }}>
      <Link to="/" className="back-link">← Marketplace</Link>

      <div className="surface-card">
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
          {dataset.category && <span className={`badge badge-${dataset.category === 'health' || dataset.category === 'agri' || dataset.category === 'climate' ? dataset.category : 'default'}`}>{dataset.category}</span>}
          {dataset.active === false && (
            <span className="badge" style={{ background: '#fee2e2', color: '#b91c1c' }}>Paused</span>
          )}
        </div>

        <h1 className="page-title">{dataset.title}</h1>
        <p className="page-subtitle" style={{ marginTop: '0.4rem' }}>
          {dataset.description || 'No description provided.'}
        </p>
      </div>

      {/* Metadata grid */}
      <div className="stat-grid">
        <InfoCard label="Price" value={formatPrice(dataset.price)} />
        <InfoCard label="Access Terms" value={accessDescription(dataset)} />
        <InfoCard label="Owner" value={<MonoSpan>{dataset.owner_address}</MonoSpan>} />
        <InfoCard
          label="Consent hash"
          value={
            <span title={dataset.consent_hash} style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              {dataset.consent_hash.slice(0, 14)}…
              <span style={{ marginLeft: '0.45rem', color: 'var(--success)', fontWeight: 700, fontSize: '0.78rem' }}>✓ on-chain</span>
            </span>
          }
        />
      </div>

      {/* Contributors */}
      <section className="surface-card">
        <h2>Contributors ({dataset.contributors.length})</h2>
        <p className="field-hint" style={{ margin: '0 0 0.85rem' }}>
          Atomic revenue split total: <strong>{(bpSum / 100).toFixed(2)}%</strong>
        </p>
        <div className="contrib-list">
          {dataset.contributors.map((c, i) => (
            <div key={i} className="contrib-row">
              <span style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: '0.82rem', flex: 1, wordBreak: 'break-all' }}>
                {c.address}
              </span>
              {c.label && <span className="badge badge-default">{c.label}</span>}
              <div className="contrib-bar-wrap" aria-hidden="true">
                <div className="contrib-bar-fill" style={{ width: `${Math.min(100, c.basis_points / 100)}%` }} />
              </div>
              <span style={{ fontWeight: 700, fontSize: '0.86rem', minWidth: '58px', textAlign: 'right' }}>
                {(c.basis_points / 100).toFixed(2)}%
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Purchase panel */}
      <section className="surface-card" style={{ background: 'linear-gradient(135deg, #ffffff 0%, #f8fafc 100%)' }}>
        <h2>Purchase License</h2>

        {!dataset.contract_dataset_id && (
          <div className="alert alert-warning" style={{ marginBottom: 0 }}>
            This dataset has not been confirmed on-chain yet. Purchase is unavailable.
          </div>
        )}

        {dataset.contract_dataset_id && dataset.active === false && (
          <div className="alert alert-error" style={{ marginBottom: 0 }}>
            This dataset has been paused by its owner. New license purchases are disabled.
          </div>
        )}

        {dataset.contract_dataset_id && dataset.active !== false && purchaseState === 'idle' && (
          <>
            <p className="field-hint" style={{ margin: '0 0 1rem', fontSize: '0.9rem' }}>
              Purchasing grants {accessDescription(dataset)}. Payment splits atomically across all contributors on Stellar.
            </p>
            <button onClick={handlePurchase} className="btn btn-primary" style={{ padding: '0.7rem 1.5rem', fontSize: '0.98rem' }}>
              {address ? `Buy for ${formatPrice(dataset.price)}` : 'Connect Wallet to Buy'}
            </button>
          </>
        )}

        {(purchaseState === 'building' || purchaseState === 'signing' || purchaseState === 'confirming') && (
          <div className="alert alert-info" style={{ marginBottom: 0 }}>
            {purchaseState === 'building' && 'Building transaction…'}
            {purchaseState === 'signing' && 'Waiting for wallet signature…'}
            {purchaseState === 'confirming' && 'Confirming on-chain…'}
          </div>
        )}

        {purchaseState === 'done' && (
          <div className="alert alert-success" style={{ marginBottom: 0 }}>
            <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>License purchased successfully!</div>
            {licenseId && (
              <div style={{ fontSize: '0.86rem', marginBottom: '0.4rem' }}>
                License ID: <code>{licenseId}</code>
              </div>
            )}
            <Link to="/licenses" style={{ color: 'var(--primary)', fontWeight: 600 }}>
              View in My Licenses →
            </Link>
          </div>
        )}

        {purchaseState === 'error' && purchaseError && (
          <div className="alert alert-error" style={{ marginBottom: 0 }}>
            <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>Purchase failed</div>
            <div style={{ fontSize: '0.86rem', marginBottom: '0.6rem' }}>{purchaseError}</div>
            <button onClick={() => { setPurchaseState('idle'); setPurchaseError(null); }} className="btn btn-secondary">
              Try again
            </button>
          </div>
        )}
      </section>

      {/* Provenance & Audit Trail */}
      <section className="surface-card">
        <h2>Provenance &amp; Audit Trail</h2>
        {!dataset.contract_dataset_id && (
          <p className="field-hint" style={{ margin: 0 }}>
            Available once the dataset is confirmed on-chain.
          </p>
        )}
        {dataset.contract_dataset_id && provenanceLoading && (
          <p className="field-hint" style={{ margin: 0 }}>Loading provenance events…</p>
        )}
        {dataset.contract_dataset_id && !provenanceLoading && provenance.length === 0 && (
          <p className="field-hint" style={{ margin: 0 }}>
            No provenance events recorded yet.
          </p>
        )}
        {provenance.length > 0 && (
          <div className="timeline">
            {provenance.map((ev, idx) => (
              <div key={`${ev.topic}-${ev.ledger}-${idx}`} className="timeline-row">
                <span style={{ fontWeight: 700, fontSize: '0.86rem', color: 'var(--text)' }}>{ev.topic}</span>
                <span className={`source-pill ${ev.source === 'rpc' ? 'source-rpc' : 'source-db'}`}>
                  {ev.source ?? 'chain'}
                </span>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginLeft: 'auto' }}>
                  {ev.ledger > 0 ? `Ledger ${ev.ledger}` : ''}
                  {ev.timestamp > 0 ? ` · ${new Date(ev.timestamp * 1000).toLocaleString()}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

// Sub-components

const InfoCard: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <div className="stat-card">
    <div className="stat-label">{label}</div>
    <div className="stat-value">{value}</div>
  </div>
);

const MonoSpan: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: '0.8rem', wordBreak: 'break-all' }}>{children}</span>
);

export default DatasetDetailPage;
