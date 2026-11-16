# Cloud function workspace

This workspace is reserved for SP08 implementation work. It contains local Node.js adapters for SHA-256 idempotency digests, UUID v4 F09 address IDs, and CloudBase document operations, plus strict TypeScript checks. These adapters do not connect to a cloud environment.

`src/entrypoints/f09-test-function-url.ts` is a local SCF event Function URL handler factory candidate. Its JSON body accepts only `requestId`, `operationKey`, and `command`; it binds requests to a fixed synthetic F09 owner and rejects caller-supplied owner fields. It does not authenticate CAM callers. Any future deployment must be protected by a verified platform-side CAM policy and must use synthetic data only. This file is not a complete platform entrypoint: there is no `main` composition, target environment configuration, deployment script, or production configuration.

`@cloudbase/node-sdk` is pinned to 3.18.7 for local adapter compatibility checks. The target environment is `cloud1-d2gjahlq39bf141c7` in `ap-shanghai`, as supplied by the user from the DescribeEnvs response; this source workspace does not initialize or connect to it. Local tests use in-memory stores or stubbed request transports; they do not call or prove behavior in a CloudBase/SCF environment. Validate server-side enforcement against the actual environment in SP08 before enabling executable functions. `npm run check --workspace @xianglin/cloud-functions` performs only local strict TypeScript checking.

The `miniprogram/` QuickStart directory remains separate and is not a workspace or product implementation source.
