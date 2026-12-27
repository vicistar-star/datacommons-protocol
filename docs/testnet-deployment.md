# Testnet Deployment — DataCommons Protocol

Deployed: 2026-12-27T21:59:31Z  
Network: testnet  
Deployer identity: deployer

## Contract IDs

| Contract | ID |
|---|---|
| `DatasetRegistry` | `CCQYBYEIB6MJBODQ4MMUN7ZDC5BZ5DW4XEICT7I32XUXCP3FZEAMWUMS` |
| `LicenseToken`    | `CBTUKANURZYGREYACLTUEAH6PYRGF2WGAYSLXVTLQK6XGSZZYQ3RMML6`  |

## Environment variable snippets

Paste these into `backend/.env` and `frontend/.env`:

```
DATASET_REGISTRY_CONTRACT_ID=CCQYBYEIB6MJBODQ4MMUN7ZDC5BZ5DW4XEICT7I32XUXCP3FZEAMWUMS
LICENSE_TOKEN_CONTRACT_ID=CBTUKANURZYGREYACLTUEAH6PYRGF2WGAYSLXVTLQK6XGSZZYQ3RMML6

```

## Notes

- `RevenueSplit` is a library crate, not a deployed contract.
- `LicenseToken.purchase()` requires an allowlisted payment token (set via `add_payment_token`).
- Run `scripts/seed_testnet_data.ts` after deployment to populate example datasets (testnet only).
- Re-run this script to redeploy (new contract IDs will be generated; update .env files accordingly).
