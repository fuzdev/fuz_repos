---
'@fuzdev/fuz_repos': patch
---

fix: load a Rust repo whose `package.json` is a private, versionless dev root as a dashboard-only `cargo` repo, instead of failing the whole load
