/**
 * Configurable SEP-10 / SEP-24 Stellar Anchor client.
 *
 * Enables Global South researchers and contributors to off-ramp stablecoin
 * payouts (e.g. USDC) to local currencies/mobile money through any compliant
 * SEP-24 anchor without hardcoding a vendor or ever sending secret keys to
 * the backend.
 *
 * Configuration env vars:
 *   - ANCHOR_HOME_DOMAIN             (e.g. "testanchor.stellar.org")
 *   - ANCHOR_TRANSFER_SERVER_SEP24   (optional override skipping stellar.toml lookup)
 *   - ANCHOR_WEB_AUTH_ENDPOINT       (optional override skipping stellar.toml lookup)
 *   - ANCHOR_DEFAULT_ASSET_CODE      (default: "USDC")
 */

export interface AnchorEndpoints {
  homeDomain?: string;
  transferServerSep24: string;
  webAuthEndpoint: string;
}

function parseTomlValue(toml: string, key: string): string | undefined {
  const regex = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, 'm');
  const match = toml.match(regex);
  return match?.[1];
}

export async function discoverAnchorEndpoints(): Promise<AnchorEndpoints> {
  const explicitSep24 = process.env.ANCHOR_TRANSFER_SERVER_SEP24;
  const explicitWebAuth = process.env.ANCHOR_WEB_AUTH_ENDPOINT;
  const homeDomain = process.env.ANCHOR_HOME_DOMAIN;

  if (explicitSep24 && explicitWebAuth) {
    return {
      homeDomain,
      transferServerSep24: explicitSep24.replace(/\/+$/, ''),
      webAuthEndpoint: explicitWebAuth.replace(/\/+$/, ''),
    };
  }

  if (!homeDomain) {
    throw new Error(
      'Configure ANCHOR_HOME_DOMAIN or both ANCHOR_TRANSFER_SERVER_SEP24 and ANCHOR_WEB_AUTH_ENDPOINT',
    );
  }

  const tomlRes = await fetch(`https://${homeDomain}/.well-known/stellar.toml`);
  if (!tomlRes.ok) {
    throw new Error(`Failed to fetch stellar.toml from ${homeDomain}: ${tomlRes.status}`);
  }
  const tomlText = await tomlRes.text();

  const sep24 = explicitSep24 ?? parseTomlValue(tomlText, 'TRANSFER_SERVER_SEP24');
  const webAuth = explicitWebAuth ?? parseTomlValue(tomlText, 'WEB_AUTH_ENDPOINT');

  if (!sep24 || !webAuth) {
    throw new Error(
      `Anchor ${homeDomain} stellar.toml is missing TRANSFER_SERVER_SEP24 or WEB_AUTH_ENDPOINT`,
    );
  }

  return {
    homeDomain,
    transferServerSep24: sep24.replace(/\/+$/, ''),
    webAuthEndpoint: webAuth.replace(/\/+$/, ''),
  };
}

export async function fetchAnchorInfo(): Promise<Record<string, unknown>> {
  const { transferServerSep24 } = await discoverAnchorEndpoints();
  const res = await fetch(`${transferServerSep24}/info`);
  if (!res.ok) {
    throw new Error(`Anchor /info failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

export async function requestSep10Challenge(account: string): Promise<{
  transaction: string;
  network_passphrase?: string;
}> {
  const { webAuthEndpoint } = await discoverAnchorEndpoints();
  const url = `${webAuthEndpoint}?account=${encodeURIComponent(account)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`SEP-10 challenge request failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as { transaction: string; network_passphrase?: string };
}

export async function submitSep10Challenge(signedTransaction: string): Promise<{ token: string }> {
  const { webAuthEndpoint } = await discoverAnchorEndpoints();
  const res = await fetch(webAuthEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transaction: signedTransaction }),
  });
  if (!res.ok) {
    throw new Error(`SEP-10 token exchange failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as { token: string };
}

export async function initiateSep24Withdraw(params: {
  jwt: string;
  assetCode?: string;
  amount?: string;
  account?: string;
  lang?: string;
}): Promise<{ type: string; url: string; id: string }> {
  const { transferServerSep24 } = await discoverAnchorEndpoints();
  const assetCode = params.assetCode ?? process.env.ANCHOR_DEFAULT_ASSET_CODE ?? 'USDC';

  const body: Record<string, string> = { asset_code: assetCode };
  if (params.amount) body.amount = params.amount;
  if (params.account) body.account = params.account;
  if (params.lang) body.lang = params.lang;

  const res = await fetch(`${transferServerSep24}/transactions/withdraw/interactive`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.jwt}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`SEP-24 withdraw initiation failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as { type: string; url: string; id: string };
}

export async function getSep24Transaction(params: {
  jwt: string;
  id: string;
}): Promise<Record<string, unknown>> {
  const { transferServerSep24 } = await discoverAnchorEndpoints();
  const url = `${transferServerSep24}/transaction?id=${encodeURIComponent(params.id)}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${params.jwt}` },
  });
  if (!res.ok) {
    throw new Error(`SEP-24 transaction lookup failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as Record<string, unknown>;
}
