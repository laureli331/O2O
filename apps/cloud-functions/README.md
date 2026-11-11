# Cloud function workspace

This workspace is reserved for SP08 implementation work. It currently contains a local Node.js SHA-256 adapter used by the shared idempotency ID contract and its strict TypeScript check. This adapter is not a callable CloudBase function and does not connect to a cloud environment.

`@cloudbase/node-sdk` is pinned to 3.18.7 for local adapter compatibility checks. This workspace still has no environment identifier, secret, deployable function entrypoint, deployment script, or production configuration. Local tests use a stubbed request transport; they do not call or prove behavior in a CloudBase environment. Validate server-side enforcement against the actual CloudBase environment in SP08 before enabling executable functions. `npm run check --workspace @xianglin/cloud-functions` performs only local strict TypeScript checking.

The `miniprogram/` QuickStart directory remains separate and is not a workspace or product implementation source.
