---
'@fuzdev/fuz_repos': patch
---

fix: `gitops_release --wetrun` updates a dependent's lockfile with `--ignore-scripts`, so npm no longer runs the dependent's own install and `prepare` scripts
