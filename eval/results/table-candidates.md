# Word tables for the local engine

## Decision rule

Switch from potion-base-4M only on a clear gain without a loss on mixed-language windows: the mean held-out F1 over all windows (protocol of local-ablation.mjs, tasked tabs) is higher by more than 0.05, the 95% bootstrap interval of that difference lies above zero, and neither a-household nor b-expat is worse by more than 0.01. Differences under 0.05 were judged unsafe before.

- blink-8M-int8: rule NOT MET (+0.032, interval -0.016 to +0.085; a-household -0.033, b-expat +0.038).
- blink-8M-int8@128: rule NOT MET (-0.023, interval -0.072 to +0.032; a-household -0.039, b-expat -0.002).
- potion-base-8M: rule NOT MET (-0.007, interval -0.021 to +0.008; a-household -0.009, b-expat +0.004).

## Protocol: clusters as groups

Tasked tabs; all settings chosen leave-one-window-out. In-sample: the one best setting over all windows (optimistic).

| Table | all windows | without dev and life | without mixed-language | mixed-language (a-household, b-expat) | in-sample, all | in-sample setting |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.424 | 0.401 | 0.455 | 0.268 | 0.424 | idf-wl1-t0.2 |
| blink-8M-int8 | 0.456 | 0.439 | 0.493 | 0.270 | 0.456 | idf-wl1-t0.15 |
| blink-8M-int8@128 | 0.401 | 0.394 | 0.431 | 0.247 | 0.401 | idf-wl1-t0.15 |
| potion-base-8M | 0.417 | 0.394 | 0.448 | 0.265 | 0.417 | raw-wl1-t0.2 |

| Window | potion-base-4M | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: | ---: |
| a-designer | 0.522 | 0.485 | 0.508 | 0.519 |
| a-hoarder | 0.333 | 0.370 | 0.313 | 0.329 |
| a-household | 0.267 | 0.234 | 0.229 | 0.259 |
| a-oncall | 0.346 | 0.501 | 0.409 | 0.322 |
| a-student | 0.477 | 0.434 | 0.368 | 0.454 |
| b-academic | 0.376 | 0.574 | 0.580 | 0.404 |
| b-expat | 0.268 | 0.306 | 0.266 | 0.272 |
| b-messy | 0.622 | 0.608 | 0.545 | 0.638 |
| b-move | 0.424 | 0.597 | 0.467 | 0.424 |
| b-shop | 0.377 | 0.281 | 0.256 | 0.316 |
| dev | 0.443 | 0.451 | 0.392 | 0.480 |
| life | 0.630 | 0.632 | 0.476 | 0.592 |

## Protocol: plan upkeep

Held-out F1 by share of tabs hidden, from gold groups (optimistic).

| Table | 10% | 20% | 30% | 50% | 10% mixed | 20% mixed | 30% mixed | 50% mixed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.947 | 0.889 | 0.827 | 0.682 | 0.912 | 0.797 | 0.736 | 0.483 |
| blink-8M-int8 | 0.958 | 0.912 | 0.857 | 0.722 | 0.925 | 0.846 | 0.800 | 0.584 |
| blink-8M-int8@128 | 0.953 | 0.900 | 0.838 | 0.693 | 0.931 | 0.847 | 0.795 | 0.564 |
| potion-base-8M | 0.952 | 0.897 | 0.841 | 0.705 | 0.908 | 0.785 | 0.736 | 0.495 |

## Product as shipped

clusterTabs with its fixed thresholds (tau 0.2, tuned for potion-base-4M), vectors from embedWindow on the packaged table. "On words" lists windows where the vectors were dropped for title words.

Tasked tabs:

| Table | all windows | without dev and life | without mixed-language | mixed-language (a-household, b-expat) | on words |
| --- | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.418 | 0.395 | 0.455 | 0.233 | a-household, b-expat |
| blink-8M-int8 | 0.394 | 0.379 | 0.426 | 0.233 | none |
| blink-8M-int8@128 | 0.371 | 0.351 | 0.399 | 0.231 | none |
| potion-base-8M | 0.401 | 0.377 | 0.434 | 0.233 | a-household, b-expat |

All tabs:

| Table | all windows | without dev and life | without mixed-language | mixed-language (a-household, b-expat) |
| --- | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.392 | 0.368 | 0.427 | 0.215 |
| blink-8M-int8 | 0.384 | 0.366 | 0.416 | 0.221 |
| blink-8M-int8@128 | 0.359 | 0.337 | 0.386 | 0.222 |
| potion-base-8M | 0.382 | 0.357 | 0.416 | 0.215 |

| Window | potion-base-4M | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: | ---: |
| a-designer | 0.523 | 0.475 | 0.447 | 0.473 |
| a-hoarder | 0.335 | 0.307 | 0.261 | 0.289 |
| a-household | 0.205 | 0.194 | 0.204 | 0.205 |
| a-oncall | 0.345 | 0.408 | 0.415 | 0.372 |
| a-student | 0.477 | 0.403 | 0.302 | 0.429 |
| b-academic | 0.376 | 0.445 | 0.401 | 0.338 |
| b-expat | 0.262 | 0.273 | 0.259 | 0.262 |
| b-messy | 0.622 | 0.518 | 0.452 | 0.575 |
| b-move | 0.424 | 0.480 | 0.473 | 0.470 |
| b-shop | 0.377 | 0.284 | 0.296 | 0.357 |
| dev | 0.444 | 0.419 | 0.414 | 0.422 |
| life | 0.630 | 0.525 | 0.529 | 0.619 |

planLocally gives the groups of clusterTabs: yes on every window.

## Product form, threshold re-chosen

clusterTabs takes no threshold, so this is NOT the product code: the protocol restricted to idf, no centring, words at 1, with tau chosen leave-one-window-out. It lacks the oversize fallback and the rule for other scripts.

| Table | all windows | without dev and life | without mixed-language | mixed-language (a-household, b-expat) |
| --- | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.424 | 0.401 | 0.455 | 0.268 |
| blink-8M-int8 | 0.456 | 0.439 | 0.493 | 0.270 |
| blink-8M-int8@128 | 0.401 | 0.394 | 0.431 | 0.247 |
| potion-base-8M | 0.396 | 0.371 | 0.422 | 0.264 |

## Product upkeep (attachTabs, tasked tabs)

Shipped: title words only at theta 0.05, so it does not depend on the table. With vectors: an evaluation-only path of attachTabs, theta chosen leave-one-window-out.

| Table | shipped 10% | shipped 20% | shipped 30% | shipped 50% | vectors 10% | vectors 20% | vectors 30% | vectors 50% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.936 | 0.864 | 0.794 | 0.628 | 0.939 | 0.873 | 0.813 | 0.667 |
| blink-8M-int8 | 0.936 | 0.864 | 0.794 | 0.628 | 0.950 | 0.895 | 0.833 | 0.699 |
| blink-8M-int8@128 | 0.936 | 0.864 | 0.794 | 0.628 | 0.948 | 0.889 | 0.824 | 0.682 |
| potion-base-8M | 0.936 | 0.864 | 0.794 | 0.628 | 0.942 | 0.880 | 0.821 | 0.681 |

## Paired with potion-base-4M

Candidate minus reference over windows. Better and worse: by more than 0.01. Interval: 95% percentile bootstrap over windows, 10000 resamples, seed 20261226.

| Table and measure | mean difference | interval | better | worse | a-household | b-expat |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| blink-8M-int8: Protocol, held-out (decides) | +0.032 | -0.016 to +0.085 | 5 | 5 | -0.033 | +0.038 |
| blink-8M-int8: Product as shipped, tasked | -0.024 | -0.058 to +0.011 | 4 | 8 | -0.011 | +0.011 |
| blink-8M-int8: Product as shipped, all tabs | -0.008 | -0.041 to +0.026 | 4 | 5 | -0.005 | +0.019 |
| blink-8M-int8: Product form, threshold re-chosen | +0.032 | -0.016 to +0.085 | 5 | 5 | -0.033 | +0.038 |
| blink-8M-int8@128: Protocol, held-out (decides) | -0.023 | -0.072 to +0.032 | 3 | 8 | -0.039 | -0.002 |
| blink-8M-int8@128: Product as shipped, tasked | -0.047 | -0.092 to -0.005 | 3 | 7 | -0.001 | -0.003 |
| blink-8M-int8@128: Product as shipped, all tabs | -0.033 | -0.079 to +0.009 | 4 | 6 | +0.002 | +0.013 |
| blink-8M-int8@128: Product form, threshold re-chosen | -0.023 | -0.072 to +0.032 | 3 | 8 | -0.039 | -0.002 |
| potion-base-8M: Protocol, held-out (decides) | -0.007 | -0.021 to +0.008 | 3 | 4 | -0.009 | +0.004 |
| potion-base-8M: Product as shipped, tasked | -0.017 | -0.034 to +0.000 | 2 | 8 | +0.000 | +0.000 |
| potion-base-8M: Product as shipped, all tabs | -0.009 | -0.024 to +0.006 | 2 | 7 | +0.000 | +0.000 |
| potion-base-8M: Product form, threshold re-chosen | -0.028 | -0.052 to -0.004 | 2 | 9 | +0.004 | -0.011 |

Per window, protocol held-out:

| Window | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: |
| a-designer | -0.037 | -0.014 | -0.003 |
| a-hoarder | +0.037 | -0.021 | -0.004 |
| a-household | -0.033 | -0.039 | -0.009 |
| a-oncall | +0.155 | +0.063 | -0.024 |
| a-student | -0.043 | -0.109 | -0.023 |
| b-academic | +0.198 | +0.204 | +0.028 |
| b-expat | +0.038 | -0.002 | +0.004 |
| b-messy | -0.015 | -0.078 | +0.015 |
| b-move | +0.173 | +0.043 | +0.000 |
| b-shop | -0.096 | -0.120 | -0.061 |
| dev | +0.008 | -0.051 | +0.037 |
| life | +0.002 | -0.154 | -0.038 |

## Cost

Times are medians of 9 on the measuring computer; they are disturbed when other processes run beside them. Memory needs --expose-gc.

| Table | dimension | packaged | deflated | parse | embed 100 tabs | embed 500 tabs | heap | array buffers |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 128 | 4.12 MB | 3.72 MB | 15.3 ms | 8.7 ms | 40.6 ms | 0.92 MB | 8.24 MB |
| blink-8M-int8 | 256 | 8.02 MB | 6.14 MB | 10.8 ms | 7.5 ms | 38.9 ms | 0.92 MB | 16.04 MB |
| blink-8M-int8@128 | 128 | 4.18 MB | 3.75 MB | 15.8 ms | 6.9 ms | 37.6 ms | 0.92 MB | 8.36 MB |
| potion-base-8M | 256 | 7.90 MB | 6.88 MB | 13.5 ms | 10.4 ms | 49.2 ms | 0.92 MB | 15.79 MB |

## Controls

- potion-base-4M: largest difference from results/ablation.json (held-out clusters and upkeep) 0.0030.
- potion-base-4M: packaged bytes equal models/potion-base-4M.int8.bin (sha256).
- potion-base-8M: largest difference from results/ablation.json (held-out clusters and upkeep) 0.0214.
