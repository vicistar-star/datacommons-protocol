import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { WalletProvider } from './wallet/WalletContext';
import ErrorBoundary from './components/ErrorBoundary';
import NavBar from './components/NavBar';
import MarketplacePage from './pages/MarketplacePage';
import DatasetDetailPage from './pages/DatasetDetailPage';
import MyLicensesPage from './pages/MyLicensesPage';
import RegisterDatasetPage from './pages/RegisterDatasetPage';
import './styles.css';

const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <WalletProvider>
        <BrowserRouter>
          <div className="app-shell">
            <NavBar />
            <main className="app-main">
              <Routes>
                <Route path="/" element={<MarketplacePage />} />
                <Route path="/dataset/:id" element={<DatasetDetailPage />} />
                <Route path="/licenses" element={<MyLicensesPage />} />
                <Route path="/register" element={<RegisterDatasetPage />} />
              </Routes>
            </main>
            <footer className="app-footer">
              <div className="app-footer-inner">
                <span>DataCommons Protocol · Built on Stellar / Soroban</span>
                <span>Atomic revenue splits · On-chain consent provenance · SEP-24 off-ramps</span>
              </div>
            </footer>
          </div>
        </BrowserRouter>
      </WalletProvider>
    </ErrorBoundary>
  );
};

const container = document.getElementById('root');
if (!container) throw new Error('Root element not found');
createRoot(container).render(<App />);
