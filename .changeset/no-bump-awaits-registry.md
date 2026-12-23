---
'@fuzdev/fuz_repos': patch
---

fix: a package whose changeset files give it no bump counts as awaiting the registry, or never published, when its current version isn't out, so its dependents aren't rewritten to a missing version
