---
'@fuzdev/fuz_repos': patch
---

fix: `gitops_release --wait` polls until `--max_wait`, where it gave up after 30 attempts, about 22 minutes
