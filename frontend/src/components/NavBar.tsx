/**
 * NavBar — responsive top navigation shared across all pages.
 */

import React, { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import WalletButton from '../wallet/WalletButton';

const links = [
  { to: '/', label: 'Marketplace' },
  { to: '/licenses', label: 'My Licenses' },
  { to: '/register', label: 'Register Dataset' },
];

const networkLabel =
  (import.meta.env.VITE_STELLAR_NETWORK as string | undefined)?.toLowerCase() === 'mainnet'
    ? 'Mainnet'
    : 'Testnet';

const NavBar: React.FC = () => {
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  // Close mobile menu when navigating
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  return (
    <header className="navbar">
      <div className="navbar-inner">
        <div className="navbar-brand-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <Link to="/" className="navbar-brand">
              <span className="navbar-brand-mark" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="5" r="3" />
                  <circle cx="5" cy="19" r="3" />
                  <circle cx="19" cy="19" r="3" />
                  <line x1="10.5" y1="7.5" x2="6.5" y2="16.5" />
                  <line x1="13.5" y1="7.5" x2="17.5" y2="16.5" />
                  <line x1="8" y1="19" x2="16" y2="19" />
                </svg>
              </span>
              <span>DataCommons Protocol</span>
            </Link>
            <span className="network-pill">{networkLabel}</span>
          </div>

          <button
            type="button"
            className="nav-toggle"
            aria-label="Toggle navigation menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            {menuOpen ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <line x1="4" y1="7" x2="20" y2="7" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="17" x2="20" y2="17" />
              </svg>
            )}
          </button>
        </div>

        <nav className={`navbar-links${menuOpen ? ' open' : ''}`} aria-label="Primary navigation">
          {links.map((l) => (
            <Link
              key={l.to}
              to={l.to}
              className={`nav-link${pathname === l.to ? ' active' : ''}`}
            >
              {l.label}
            </Link>
          ))}
          <div className="navbar-wallet-wrap">
            <WalletButton />
          </div>
        </nav>
      </div>
    </header>
  );
};

export default NavBar;
