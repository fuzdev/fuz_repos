---
'@fuzdev/fuz_repos': patch
---

fix: a release step no longer commits or overwrites an edit made to a dependent while it runs. It reads the dependent's state again just before the rewrite, and holds it when it's no longer ready. When `package.json` changes during the lockfile update, the rewrite fails and leaves the file as it is
