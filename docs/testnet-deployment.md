# Testnet Deployment — DataCommons Protocol

Deployed: 2026-12-24T12:32:29Z  
Network: testnet  
Deployer identity: deployer

## Contract IDs

| Contract | ID |
|---|---|
| `DatasetRegistry` | `CBUGIMUW3CBS3MLPQHWZKL5WFK4TSEKOYTF3BE57PENWKPKIJWAKITAM` |
| `LicenseToken`    | `CA2EZRD53DWDVF6BUDLC7ZUMNHJ7YSG7R4HD6QMCDWVUGMNVHUZJ5J4K`  |

## Environment variable snippets

Paste these into `backend/.env` and `frontend/.env`:

```
DATASET_REGISTRY_CONTRACT_ID=CBUGIMUW3CBS3MLPQHWZKL5WFK4TSEKOYTF3BE57PENWKPKIJWAKITAM
LICENSE_TOKEN_CONTRACT_ID=CA2EZRD53DWDVF6BUDLC7ZUMNHJ7YSG7R4HD6QMCDWVUGMNVHUZJ5J4K
```

## Notes

- `RevenueSplit` is a library crate, not a deployed contract.
- Run `scripts/seed_testnet_data.ts` after deployment to populate example datasets.
- Re-run this script to redeploy (new contract IDs will be generated; update .env files accordingly).
