/**
 * Marketplace page — lists datasets fetched from GET /datasets with text
 * search and category filtering.
 */

import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { fetchDatasets, DatasetDTO } from '../hooks/api';

const CATEGORIES = ['health', 'agri', 'climate'];

function formatPrice(price: string): string {
  // price is in stablecoin micro-units (USDC has 7 decimals on Stellar)
  const units = Number(price) / 1e7;
  return `${units.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`;
}

function accessLabel(ds: DatasetDTO): string {
  const parts: string[] = [];
  if (ds.duration_secs) parts.push(`${Math.round(Number(ds.duration_secs) / 86400)}d time-boxed`);
  if (ds.max_queries) parts.push(`${ds.max_queries} queries`);
  return parts.join(' + ') || '—';
}

function badgeClass(category: string | null): string {
  if (category === 'health') return 'badge badge-health';
  if (category === 'agri') return 'badge badge-agri';
  if (category === 'climate') return 'badge badge-climate';
  return 'badge badge-default';
}

const MarketplacePage: React.FC = () => {
  const [datasets, setDatasets] = useState<DatasetDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);

  const load = useCallback(async (q: string, cat: string, pg: number) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchDatasets({ q: q || undefined, category: cat || undefined, page: pg });
      setDatasets(data.datasets);
      setHasMore(data.datasets.length === 20);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => load(search, category, page), 250);
    return () => clearTimeout(t);
  }, [search, category, page, load]);

  return (
    <div>
      {/* Hero */}
      <section className="hero">
        <div className="hero-eyebrow">Stellar / Soroban · Verified Research Licensing</div>
        <h1>Research Data Marketplace</h1>
        <p className="hero-sub">
          Licensed access to health, agricultural, and climate research datasets from the Global South —
          with atomic contributor revenue splits, on-chain consent provenance, and SEP-24 local-currency off-ramps.
        </p>
        <div className="hero-actions">
          <Link to="/register" className="btn btn-primary">Register a Dataset</Link>
          <Link to="/licenses" className="btn btn-ghost-dark">My Licenses &amp; Off-Ramp</Link>
        </div>
      </section>

      {/* Value pillars */}
      <section className="pillars" aria-label="Protocol features">
        <div className="pillar-card">
          <div className="pillar-title">Atomic Stablecoin Splits</div>
          <p className="pillar-desc">USDC payments split automatically across every contributor in one transaction.</p>
        </div>
        <div className="pillar-card">
          <div className="pillar-title">Hybrid Access Control</div>
          <p className="pillar-desc">Time-boxed licenses, query-metered APIs, and privacy-preserving aggregates.</p>
        </div>
        <div className="pillar-card">
          <div className="pillar-title">Immutable Consent Trail</div>
          <p className="pillar-desc">On-chain IRB consent hashes merged with a persistent audit event log.</p>
        </div>
      </section>

      {/* Search + category pills */}
      <div className="filter-bar">
        <input
          type="text"
          className="search-input"
          placeholder="Search datasets by title or description…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
        />
        <div className="pill-group" role="group" aria-label="Category filter">
          <button
            type="button"
            className={`filter-pill${category === '' ? ' active' : ''}`}
            onClick={() => { setCategory(''); setPage(1); }}
          >
            All
          </button>
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              className={`filter-pill${category === c ? ' active' : ''}`}
              onClick={() => { setCategory(c); setPage(1); }}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      {/* Results */}
      {loading && (
        <div className="state-card">
          <h3>Loading datasets…</h3>
          <p>Fetching verified research listings from the DataCommons registry.</p>
        </div>
      )}

      {!loading && error && (
        <div className="state-card error">
          <h3>Could not reach the backend API</h3>
          <p>
            Error: {error}. Make sure the backend server and PostgreSQL are running, then retry.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => load(search, category, page)}>
            Retry
          </button>
        </div>
      )}

      {!loading && !error && datasets.length === 0 && (
        <div className="state-card">
          <h3>No datasets found</h3>
          <p>Try adjusting your search filter or register the first dataset on this network.</p>
          <Link to="/register" className="btn btn-primary">Register Dataset</Link>
        </div>
      )}

      {!loading && !error && datasets.length > 0 && (
        <div className="dataset-grid">
          {datasets.map((ds) => (
            <Link key={ds.id} to={`/dataset/${ds.id}`} className="dataset-card">
              <div className="dataset-card-top">
                <span className="dataset-card-title">{ds.title}</span>
                {ds.category && <span className={badgeClass(ds.category)}>{ds.category}</span>}
              </div>
              <p className="dataset-card-desc">{ds.description || 'No description provided.'}</p>
              <div className="dataset-card-meta">
                <span className="price-tag">{formatPrice(ds.price)}</span>
                <span className="access-tag">{accessLabel(ds)}</span>
              </div>
              <div className="dataset-card-foot">
                <span>{ds.contributors.length} contributor{ds.contributors.length !== 1 ? 's' : ''}</span>
                <code>consent: {ds.consent_hash.slice(0, 8)}…</code>
              </div>
            </Link>
          ))}
        </div>
      )}

      {/* Pagination */}
      {!loading && !error && (page > 1 || hasMore) && (
        <div className="pagination">
          {page > 1 && (
            <button className="page-btn" onClick={() => setPage((p) => p - 1)}>← Prev</button>
          )}
          <span style={{ padding: '0.4rem 0.75rem', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
            Page {page}
          </span>
          {hasMore && (
            <button className="page-btn" onClick={() => setPage((p) => p + 1)}>Next →</button>
          )}
        </div>
      )}
    </div>
  );
};

export default MarketplacePage;
