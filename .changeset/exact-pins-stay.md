---
'@fuzdev/fuz_repos': minor
---

break: a release never moves an exact pin, a range that is one whole version with no operator like `0.6.0`. It took the default `--range_strategy`'s prefix before, so `0.6.0` became `^0.7.0`. The plan names each pin the release leaves behind, with the version the release leaves its dependency at, and the dependent gets no bump for it. `--range_strategy` now applies only to a partial version like `1.x`. `is_exact_pin` and `describe_exact_pins` are new
