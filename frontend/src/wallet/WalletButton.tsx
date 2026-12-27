/**
 * WalletButton — connect/disconnect button shown in the nav bar.
 */

import React from 'react';
import { useWallet } from './WalletContext';

function truncate(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

const WalletButton: React.FC = () => {
  const { address, connecting, connect, disconnect } = useWallet();

  if (address) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
        <span className="wallet-chip" title={address}>
          <span className="status-dot" aria-hidden="true" />
          {truncate(address)}
        </span>
        <button onClick={disconnect} className="wallet-btn wallet-btn-ghost">
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <button onClick={connect} disabled={connecting} className="wallet-btn">
      {connecting ? 'Connecting…' : 'Connect Wallet'}
    </button>
  );
};

export default WalletButton;
