# Contributing / update rule

Owner's standing rule: **every update to Stranger Anywhere gets committed and pushed to this repository** (`lakshaybaskotra/stranger-anywhere`) after tests pass and the live deploy is verified.

Before every push:

1. Run the test suites (Node, security, Cloudflare) and confirm they pass.
2. Deploy to production and verify the live site.
3. Secret-scan the snapshot: no `.env`, keys, tokens, passwords, keystores, or Worker secrets (Turnstile secret, MOD_SECRET) — ever. Public site keys only.
4. Exclude build junk: `node_modules`, `.wrangler`, build outputs, APKs, screenshots/videos unless deliberately chosen.
5. Commit with a message describing what changed and why.
