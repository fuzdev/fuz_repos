---
'@fuzdev/fuz_repos': minor
---

**breaking** feat: each `gitops_release --wetrun` rewrite commits its dependent's `package-lock.json` too, brought in line by `npm install --package-lock-only` (no install scripts, `node_modules` untouched), since a lockfile trailing its `package.json` fails `npm ci` and `gro publish`; a failed lockfile update restores `package.json` and fails that rewrite. `NpmOperations` takes `update_lockfile`, so an implementation of it must add one
