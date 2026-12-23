---
'@fuzdev/fuz_repos': patch
---

fix: read a range with a space around its operator, so `^ 2.0.0` no longer moves back to `1.0.0`, a breaking version it skipped is counted, and ` ~1.0.0` keeps its `~`, and refuse to bump a version that isn't `x.y.z`, such as `1.2.`
