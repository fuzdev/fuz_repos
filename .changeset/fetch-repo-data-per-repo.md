---
'@fuzdev/fuz_repos': patch
---

fix: log a network failure or unexpected response in `fetch_repo_data` and fetch the rest, instead of throwing

When every request failed it throws, error statuses included, so an outage leaves `repos.json` alone. When only some did, it ends with a warning that counts them.
