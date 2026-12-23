---
'@fuzdev/fuz_repos': patch
---

fix: `view_version` reads a published package's missing version as `unlisted`, not `unknown`, so a failed or propagating publish holds the release step instead of reading as done
