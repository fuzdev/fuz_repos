---
'@fuzdev/fuz_repos': patch
---

fix: drop from the saved fetch cache the entries a run neither read nor wrote, so a new token or a removed repo leaves none behind
