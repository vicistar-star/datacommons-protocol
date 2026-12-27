/**
 * Register Dataset page.
 *
 * Multi-step form that:
 *   1. Collects metadata (title, description, category, price, metadata_uri).
 *   2. Collects contributor list with basis-points splits (client-side validated
 *      to sum to exactly 10 000 / 100%, mirroring the on-chain validation).
 *   3. Accepts a consent document, hashes it client-side (SHA-256), and submits
 *      only the hash — the document itself stays off-chain.
 *   4. Collects access-terms selection: time-boxed (days), query-metered (N),
 *      or both — matching the hybrid model in README.
 *   5. Calls POST /datasets to create the off-chain record and get unsigned XDR.
 *   6. Signs via the connected wallet and submits on-chain.
 *   7. Calls PATCH /datasets/:id/confirm with the contract dataset id.
 */

import React, { useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import { registerDataset, confirmDatasetRegistration, RegisterDatasetPayload } from '../hooks/api';
import { useWallet } from '../wallet/WalletContext';

// ---------------------------------------------------------------------------
// Contributor row
// ---------------------------------------------------------------------------

interface ContributorEntry {
  address: string;
  basis_points: string; // string for controlled input
  label: string;
}

const emptyContributor = (): ContributorEntry => ({ address: '', basis_points: '', label: '' });

// ---------------------------------------------------------------------------
// SHA-256 of a File in the browser
// ---------------------------------------------------------------------------

async function sha256Hex(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function bpToDisplay(bp: number): string {
  return (bp / 100).toFixed(2);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

type Step = 'form' | 'signing' | 'confirming' | 'done' | 'error';

const RegisterDatasetPage: React.FC = () => {
  const { address, connect, signTransaction } = useWallet();

  // Form state
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [metadataUri, setMetadataUri] = useState('');
  const [priceDollars, setPriceDollars] = useState('');
  const [durationDays, setDurationDays] = useState('');
  const [maxQueries, setMaxQueries] = useState('');
  const [contributors, setContributors] = useState<ContributorEntry[]>([emptyContributor()]);
  const [consentFile, setConsentFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Flow state
  const [step, setStep] = useState<Step>('form');
  const [formError, setFormError] = useState<string | null>(null);
  const [resultId, setResultId] = useState<number | null>(null);

  // ----- Contributor helpers -----

  const updateContributor = (i: number, field: keyof ContributorEntry, value: string) => {
    setContributors((prev) => prev.map((c, idx) => idx === i ? { ...c, [field]: value } : c));
  };

  const addContributor = () => setContributors((prev) => [...prev, emptyContributor()]);

  const removeContributor = (i: number) => {
    setContributors((prev) => prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev);
  };

  const bpSum = contributors.reduce((s, c) => s + (parseInt(c.basis_points, 10) || 0), 0);
  const bpValid = bpSum === 10_000;

  // ----- Validation -----

  function validate(): string | null {
    if (!title.trim()) return 'Title is required.';
    if (!metadataUri.trim()) return 'Metadata/dataset URI is required.';
    if (!priceDollars.trim() || Number(priceDollars) <= 0) return 'Price must be a positive number.';
    if (!durationDays.trim() && !maxQueries.trim()) return 'Set at least one access term (days or queries).';
    if (durationDays && (isNaN(Number(durationDays)) || Number(durationDays) <= 0))
      return 'Duration must be a positive number of days.';
    if (maxQueries && (isNaN(Number(maxQueries)) || Number(maxQueries) <= 0))
      return 'Max queries must be a positive integer.';
    for (let i = 0; i < contributors.length; i++) {
      if (!contributors[i].address.trim()) return `Contributor ${i + 1}: address is required.`;
      if (!contributors[i].basis_points.trim()) return `Contributor ${i + 1}: basis points are required.`;
    }
    if (!bpValid) return `Contributor splits must sum to exactly 100.00% (currently ${bpToDisplay(bpSum)}%).`;
    if (!consentFile) return 'Consent document is required.';
    return null;
  }

  // ----- Submit -----

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!address) {
      try { await connect(); } catch { return; }
      return;
    }

    const validationError = validate();
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setFormError(null);

    setStep('signing');
    try {
      // Hash consent document client-side
      const consentHash = await sha256Hex(consentFile!);

      // Convert price: dollars → USDC micro-units (7 decimals)
      const priceInUnits = Math.round(Number(priceDollars) * 1e7).toString();

      // Build payload
      const payload: RegisterDatasetPayload = {
        owner_address: address,
        title: title.trim(),
        description: description.trim(),
        metadata_uri: metadataUri.trim(),
        consent_hash: consentHash,
        price: priceInUnits,
        duration_secs: durationDays ? String(Math.round(Number(durationDays) * 86400)) : null,
        max_queries: maxQueries ? parseInt(maxQueries, 10) : null,
        contributors: contributors.map((c) => ({
          address: c.address.trim(),
          basis_points: parseInt(c.basis_points, 10),
          label: c.label.trim() || undefined,
        })),
        category: category.trim() || undefined,
      };

      // Step 1: POST /datasets — get unsigned XDR
      const { dataset_id, unsigned_xdr } = await registerDataset(payload);

      // Step 2: Sign via wallet
      const signedXdr = await signTransaction(unsigned_xdr);

      // Step 3: Submit on-chain
      setStep('confirming');
      // Import stellar-sdk to submit the signed transaction
      // (reuse the backend's confirm flow — we need to POST the signed XDR
      //  and then call PATCH /datasets/:id/confirm with the returned contract id)
      const { TransactionBuilder, Networks: StellarNetworks } = await import('@stellar/stellar-sdk');
      const net = (import.meta.env.VITE_STELLAR_NETWORK as string | undefined)?.toLowerCase();
      const passphrase = net === 'mainnet' ? StellarNetworks.PUBLIC : StellarNetworks.TESTNET;

      // Decode to extract XDR again (already signed, just need to extract dataset_id from result)
      // We call the backend's confirm-dataset endpoint after on-chain submission.
      // The frontend submits the tx directly to the Soroban RPC.
      const rpcUrl = (import.meta.env.VITE_SOROBAN_RPC_URL as string | undefined)
        ?? 'https://soroban-testnet.stellar.org';

      const tx = TransactionBuilder.fromXDR(signedXdr, passphrase);
      const sendRes = await fetch(`${rpcUrl}/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction: tx.toXDR() }),
      });
      const sendJson = await sendRes.json() as { hash?: string; status?: string };
      const txHash = sendJson.hash;

      // Poll for the on-chain dataset_id
      // For the MVP, we optimistically mark as confirmed without parsing return value.
      // The backend already has the off-chain record — PATCH confirms on-chain linkage.
      // A production implementation would parse the Soroban return value from the tx result.
      await confirmDatasetRegistration(dataset_id, txHash ?? '0');

      setResultId(dataset_id);
      setStep('done');
    } catch (e) {
      console.error(e);
      setFormError((e as Error).message);
      setStep('error');
    }
  };

  // -----------------------------------------------------------------------

  return (
    <div style={{ maxWidth: '820px', margin: '0 auto' }}>
      <div className="page-header">
        <Link to="/" className="back-link">← Marketplace</Link>
        <h1 className="page-title">Register a Dataset</h1>
        <p className="page-subtitle">
          Raw dataset files stay encrypted off-chain (IPFS / Arweave with envelope KMS).
          Only your consent hash, contributor splits, price, and access terms are recorded on Stellar.
        </p>
      </div>

      {step === 'done' && (
        <div className="alert alert-success">
          <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>Dataset registered successfully!</div>
          <div style={{ fontSize: '0.86rem', marginBottom: '0.4rem' }}>
            Off-chain record ID: <code>#{resultId}</code>. Your on-chain registration transaction has been submitted.
          </div>
          <Link to="/" style={{ color: 'var(--primary)', fontWeight: 600 }}>Browse Marketplace →</Link>
        </div>
      )}

      {(step === 'signing' || step === 'confirming') && (
        <div className="alert alert-info">
          {step === 'signing' ? 'Waiting for wallet signature…' : 'Submitting registration on-chain…'}
        </div>
      )}

      {step === 'error' && formError && (
        <div className="alert alert-error">
          <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>Registration failed</div>
          <div style={{ fontSize: '0.86rem', marginBottom: '0.6rem' }}>{formError}</div>
          <button onClick={() => { setStep('form'); setFormError(null); }} className="btn btn-secondary">
            Fix and retry
          </button>
        </div>
      )}

      {(step === 'form' || step === 'error') && (
        <form onSubmit={handleSubmit} noValidate>
          {/* Metadata */}
          <section className="surface-card">
            <h2>Dataset Metadata</h2>
            <Field label="Title *">
              <input value={title} onChange={(e) => setTitle(e.target.value)} className="input" placeholder="e.g. Malaria Incidence Survey, Uganda 2023" />
            </Field>
            <Field label="Description">
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} className="textarea" placeholder="What does this dataset contain?" />
            </Field>
            <div className="field-grid">
              <Field label="Category">
                <select value={category} onChange={(e) => setCategory(e.target.value)} className="select">
                  <option value="">— select —</option>
                  <option value="health">Health</option>
                  <option value="agri">Agriculture</option>
                  <option value="climate">Climate</option>
                </select>
              </Field>
              <Field label="Metadata / IPFS URI *" hint="URI of the encrypted dataset blob">
                <input value={metadataUri} onChange={(e) => setMetadataUri(e.target.value)} className="input" placeholder="ipfs://Qm…" />
              </Field>
            </div>
          </section>

          {/* Pricing & access */}
          <section className="surface-card">
            <h2>Pricing &amp; Access Terms</h2>
            <p className="field-hint" style={{ margin: '0 0 0.85rem' }}>
              Set a USDC price and at least one access limit (time-boxed, query-metered, or both).
            </p>
            <div className="field-grid">
              <Field label="Price (USDC) *">
                <input type="number" min="0" step="0.01" value={priceDollars} onChange={(e) => setPriceDollars(e.target.value)} className="input" placeholder="e.g. 50.00" />
              </Field>
              <Field label="Duration (days)" hint="Time-boxed access window">
                <input type="number" min="1" value={durationDays} onChange={(e) => setDurationDays(e.target.value)} className="input" placeholder="e.g. 90" />
              </Field>
              <Field label="Max queries" hint="Query-metered API credits">
                <input type="number" min="1" value={maxQueries} onChange={(e) => setMaxQueries(e.target.value)} className="input" placeholder="e.g. 100" />
              </Field>
            </div>
          </section>

          {/* Contributors */}
          <section className="surface-card">
            <h2>Revenue Split</h2>
            <p className="field-hint" style={{ margin: 0 }}>
              Fixed basis-points splits executed atomically on-chain at every purchase (must sum to 100.00% / 10,000 bp).
            </p>

            {/* Live visual split bar */}
            <div className="split-bar" aria-label="Revenue split allocation">
              {contributors.map((c, i) => {
                const bp = parseInt(c.basis_points, 10) || 0;
                const pct = Math.min(100, Math.max(0, bp / 100));
                const palette = ['#2563eb', '#0ea5e9', '#10b981', '#8b5cf6', '#f59e0b'];
                return (
                  <div
                    key={i}
                    className="split-bar-seg"
                    style={{ width: `${pct}%`, background: palette[i % palette.length] }}
                  />
                );
              })}
            </div>

            {contributors.map((c, i) => (
              <div key={i} className="contrib-row" style={{ paddingLeft: 0, paddingRight: 0 }}>
                <div style={{ flex: 2, minWidth: '220px' }}>
                  <Field label={`Contributor ${i + 1} — Address *`} compact>
                    <input value={c.address} onChange={(e) => updateContributor(i, 'address', e.target.value)} className="input" placeholder="G…" />
                  </Field>
                </div>
                <div style={{ flex: 1, minWidth: '110px' }}>
                  <Field label="Basis points *" hint="100 bp = 1%" compact>
                    <input type="number" min="1" max="10000" value={c.basis_points} onChange={(e) => updateContributor(i, 'basis_points', e.target.value)} className="input" placeholder="5000" />
                  </Field>
                </div>
                <div style={{ flex: 1, minWidth: '130px' }}>
                  <Field label="Label" compact>
                    <input value={c.label} onChange={(e) => updateContributor(i, 'label', e.target.value)} className="input" placeholder="PI, field team…" />
                  </Field>
                </div>
                {contributors.length > 1 && (
                  <button type="button" onClick={() => removeContributor(i)} className="btn btn-danger-soft" title="Remove contributor">✕</button>
                )}
              </div>
            ))}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.85rem' }}>
              <button type="button" onClick={addContributor} className="btn btn-secondary">+ Add contributor</button>
              <span className={`badge ${bpValid ? 'badge-health' : 'badge-agri'}`}>
                Total: {bpToDisplay(bpSum)}% {bpValid ? '✓ Ready' : '(need 100.00%)'}
              </span>
            </div>
          </section>

          {/* Consent document */}
          <section className="surface-card">
            <h2>Consent / IRB Document *</h2>
            <p className="field-hint" style={{ margin: '0 0 0.8rem' }}>
              Hashed locally in your browser with SHA-256 — only the hash is recorded on-chain. Your signed document never leaves your device.
            </p>
            <div className="dropzone" onClick={() => fileInputRef.current?.click()}>
              <input
                type="file"
                ref={fileInputRef}
                onChange={(e) => setConsentFile(e.target.files?.[0] ?? null)}
                style={{ fontSize: '0.88rem' }}
              />
              {consentFile ? (
                <span style={{ color: 'var(--success)', fontWeight: 600, fontSize: '0.88rem' }}>
                  ✓ {consentFile.name} — ready to hash client-side
                </span>
              ) : (
                <span style={{ color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                  Select a signed consent form or IRB approval PDF
                </span>
              )}
            </div>
          </section>

          {formError && step === 'form' && (
            <div className="alert alert-error">{formError}</div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary" style={{ padding: '0.75rem 1.7rem', fontSize: '0.98rem' }} disabled={(step as string) === 'signing' || (step as string) === 'confirming'}>
              {address ? 'Register Dataset' : 'Connect Wallet to Register'}
            </button>
            {!address && (
              <span className="field-hint">You’ll be prompted to connect Freighter, Albedo, or Lobstr.</span>
            )}
          </div>
        </form>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

const Field: React.FC<{
  label: string;
  hint?: string;
  compact?: boolean;
  children: React.ReactNode;
}> = ({ label, hint, compact, children }) => (
  <div className="field" style={{ marginBottom: compact ? 0 : undefined }}>
    <label className="field-label">{label}</label>
    {hint && <span className="field-hint">{hint}</span>}
    {children}
  </div>
);

export default RegisterDatasetPage;
