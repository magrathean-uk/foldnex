# Word tables for the local engine

## Decision rule

Switch from potion-base-4M only on a clear gain without a loss on mixed-language windows: the mean held-out F1 over all windows (protocol of local-ablation.mjs, tasked tabs) is higher by more than 0.05, the 95% bootstrap interval of that difference lies above zero, and neither a-household nor b-expat is worse by more than 0.01. The rule is applied on the earlier tau grid and on the wide grid and is met only if it is met on both. Differences under 0.05 were judged unsafe before.

- blink-8M-int8: rule NOT MET. earlier grid NOT MET (+0.032, interval -0.016 to +0.085; a-household -0.033, b-expat +0.038); wide grid NOT MET (+0.074, interval +0.029 to +0.121; a-household -0.016, b-expat -0.004).
- blink-8M-int8@128: rule NOT MET. earlier grid NOT MET (-0.023, interval -0.072 to +0.032; a-household -0.039, b-expat -0.002); wide grid NOT MET (-0.033, interval -0.066 to +0.004; a-household -0.039, b-expat -0.002).
- potion-base-8M: rule NOT MET. earlier grid NOT MET (-0.007, interval -0.021 to +0.008; a-household -0.009, b-expat +0.004); wide grid NOT MET (-0.005, interval -0.019 to +0.010; a-household +0.026, b-expat -0.024).

## Held-out choices on the edge of a grid

With the number of windows that chose that value. A choice on an edge may be cut off by the grid.

| Table | protocol tau, earlier grid | protocol word weight, earlier grid | protocol tau, wide grid | protocol word weight, wide grid | product tau, wide grid | upkeep theta | upkeep word weight | product attach theta |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | none | highest 1 (12 of 12) | none | highest 1 (12 of 12) | none | none | highest 1 (12 of 12) | none |
| blink-8M-int8 | lowest 0.15 (12 of 12) | highest 1 (12 of 12) | none | highest 1 (12 of 12) | none | none | highest 1 (12 of 12) | none |
| blink-8M-int8@128 | lowest 0.15 (12 of 12) | highest 1 (12 of 12) | lowest 0.005 (2 of 12) | highest 1 (12 of 12) | none | none | highest 1 (12 of 12) | none |
| potion-base-8M | none | highest 1 (12 of 12) | none | highest 1 (12 of 12) | none | none | highest 1 (12 of 12) | none |

## Protocol: clusters as groups, earlier grid

Tasked tabs; all settings chosen leave-one-window-out, tau from 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6. This grid is kept for comparison with embedders.md. In-sample: the one best setting over all windows (optimistic).

| Table | all windows | without dev and life | without mixed-language | mixed-language (a-household, b-expat) | in-sample, all | in-sample setting | tau on an edge |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.424 | 0.401 | 0.455 | 0.268 | 0.424 | idf-wl1-t0.2 | none |
| blink-8M-int8 | 0.456 | 0.439 | 0.493 | 0.270 | 0.456 | idf-wl1-t0.15 | lowest 0.15 (12 of 12) |
| blink-8M-int8@128 | 0.401 | 0.394 | 0.431 | 0.247 | 0.401 | idf-wl1-t0.15 | lowest 0.15 (12 of 12) |
| potion-base-8M | 0.417 | 0.394 | 0.448 | 0.265 | 0.417 | raw-wl1-t0.2 | none |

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

## Protocol: clusters as groups, wide grid

Tasked tabs; all settings chosen leave-one-window-out, tau from 0.005, 0.01, 0.02, 0.03, 0.05, 0.075, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6. In-sample: the one best setting over all windows (optimistic).

| Table | all windows | without dev and life | without mixed-language | mixed-language (a-household, b-expat) | in-sample, all | in-sample setting | tau on an edge |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.399 | 0.389 | 0.426 | 0.268 | 0.424 | idf-wl1-t0.2 | none |
| blink-8M-int8 | 0.473 | 0.450 | 0.516 | 0.258 | 0.479 | idf-ctr-wl1-t0.02 | none |
| blink-8M-int8@128 | 0.366 | 0.353 | 0.390 | 0.247 | 0.401 | idf-wl1-t0.15 | lowest 0.005 (2 of 12) |
| potion-base-8M | 0.395 | 0.377 | 0.420 | 0.269 | 0.426 | raw-ctr-wl1-t0.05 | none |

| Window | potion-base-4M | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: | ---: |
| a-designer | 0.522 | 0.516 | 0.398 | 0.522 |
| a-hoarder | 0.333 | 0.445 | 0.313 | 0.332 |
| a-household | 0.267 | 0.251 | 0.229 | 0.294 |
| a-oncall | 0.346 | 0.435 | 0.279 | 0.324 |
| a-student | 0.477 | 0.449 | 0.368 | 0.447 |
| b-academic | 0.376 | 0.593 | 0.494 | 0.344 |
| b-expat | 0.268 | 0.264 | 0.266 | 0.244 |
| b-messy | 0.622 | 0.602 | 0.545 | 0.601 |
| b-move | 0.424 | 0.552 | 0.379 | 0.390 |
| b-shop | 0.255 | 0.398 | 0.256 | 0.272 |
| dev | 0.443 | 0.538 | 0.392 | 0.460 |
| life | 0.457 | 0.634 | 0.476 | 0.506 |

## Protocol: plan upkeep

Held-out F1 by share of tabs hidden, from gold groups (optimistic).

| Table | 10% | 20% | 30% | 50% | 10% mixed | 20% mixed | 30% mixed | 50% mixed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.947 | 0.889 | 0.827 | 0.682 | 0.912 | 0.797 | 0.736 | 0.483 |
| blink-8M-int8 | 0.958 | 0.912 | 0.857 | 0.722 | 0.925 | 0.846 | 0.800 | 0.584 |
| blink-8M-int8@128 | 0.953 | 0.900 | 0.838 | 0.693 | 0.931 | 0.847 | 0.795 | 0.564 |
| potion-base-8M | 0.952 | 0.897 | 0.841 | 0.705 | 0.908 | 0.785 | 0.736 | 0.495 |

## Product as shipped

clusterTabs with its fixed thresholds, vectors from embedWindow on the packaged table. The threshold (tau 0.2) was tuned for potion-base-4M; a new table would ship with its own. "On words" lists windows where the vectors were dropped for title words.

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

## Product, threshold re-chosen

clusterTabs of a temporary copy of src with only LOCAL_SETTINGS.vectors.tau replaced, tau chosen leave-one-window-out on tasked tabs over the wide grid. The rest of the product code is as shipped, so the oversize fallback and the rule for other scripts apply. That rule's scale of title words follows tau, as it would in the product.

Tasked tabs:

| Table | all windows | without dev and life | without mixed-language | mixed-language (a-household, b-expat) | on words | tau on an edge |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.418 | 0.395 | 0.455 | 0.233 | a-household, b-expat | none |
| blink-8M-int8 | 0.456 | 0.438 | 0.493 | 0.268 | none | none |
| blink-8M-int8@128 | 0.399 | 0.392 | 0.430 | 0.241 | none | none |
| potion-base-8M | 0.389 | 0.363 | 0.421 | 0.233 | a-household, b-expat | none |

All tabs:

| Table | all windows | without dev and life | without mixed-language | mixed-language (a-household, b-expat) |
| --- | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.392 | 0.368 | 0.427 | 0.215 |
| blink-8M-int8 | 0.432 | 0.412 | 0.469 | 0.247 |
| blink-8M-int8@128 | 0.376 | 0.367 | 0.407 | 0.223 |
| potion-base-8M | 0.372 | 0.345 | 0.404 | 0.215 |

Per window, tasked tabs:

| Window | potion-base-4M | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: | ---: |
| a-designer | 0.523 | 0.483 | 0.508 | 0.473 |
| a-hoarder | 0.335 | 0.363 | 0.306 | 0.254 |
| a-household | 0.205 | 0.230 | 0.215 | 0.205 |
| a-oncall | 0.345 | 0.501 | 0.411 | 0.372 |
| a-student | 0.477 | 0.435 | 0.364 | 0.429 |
| b-academic | 0.376 | 0.574 | 0.580 | 0.338 |
| b-expat | 0.262 | 0.307 | 0.267 | 0.262 |
| b-messy | 0.622 | 0.605 | 0.549 | 0.575 |
| b-move | 0.424 | 0.597 | 0.461 | 0.470 |
| b-shop | 0.377 | 0.281 | 0.256 | 0.255 |
| dev | 0.444 | 0.458 | 0.389 | 0.422 |
| life | 0.630 | 0.635 | 0.478 | 0.619 |

Per window, all tabs:

| Window | potion-base-4M | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: | ---: |
| a-designer | 0.503 | 0.475 | 0.501 | 0.466 |
| a-hoarder | 0.306 | 0.343 | 0.290 | 0.248 |
| a-household | 0.194 | 0.215 | 0.204 | 0.194 |
| a-oncall | 0.333 | 0.488 | 0.404 | 0.367 |
| a-student | 0.448 | 0.404 | 0.322 | 0.406 |
| b-academic | 0.336 | 0.544 | 0.532 | 0.313 |
| b-expat | 0.235 | 0.279 | 0.242 | 0.235 |
| b-messy | 0.581 | 0.566 | 0.509 | 0.538 |
| b-move | 0.394 | 0.563 | 0.432 | 0.439 |
| b-shop | 0.347 | 0.246 | 0.229 | 0.240 |
| dev | 0.410 | 0.450 | 0.382 | 0.400 |
| life | 0.614 | 0.612 | 0.467 | 0.619 |

Tau chosen for each window held out:

| Window | potion-base-4M | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: | ---: |
| a-designer | 0.2 | 0.15 | 0.15 | 0.2 |
| a-hoarder | 0.2 | 0.15 | 0.15 | 0.25 |
| a-household | 0.2 | 0.15 | 0.15 | 0.2 |
| a-oncall | 0.2 | 0.15 | 0.15 | 0.2 |
| a-student | 0.2 | 0.15 | 0.15 | 0.2 |
| b-academic | 0.2 | 0.15 | 0.15 | 0.2 |
| b-expat | 0.2 | 0.15 | 0.15 | 0.2 |
| b-messy | 0.2 | 0.15 | 0.15 | 0.2 |
| b-move | 0.2 | 0.15 | 0.15 | 0.2 |
| b-shop | 0.2 | 0.15 | 0.15 | 0.25 |
| dev | 0.2 | 0.15 | 0.15 | 0.2 |
| life | 0.2 | 0.15 | 0.15 | 0.2 |

## Product upkeep (attachTabs, tasked tabs)

Shipped: title words only at theta 0.05, so it does not depend on the table. With vectors: an evaluation-only path of attachTabs, theta chosen leave-one-window-out.

| Table | shipped 10% | shipped 20% | shipped 30% | shipped 50% | vectors 10% | vectors 20% | vectors 30% | vectors 50% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 0.936 | 0.864 | 0.794 | 0.628 | 0.939 | 0.873 | 0.813 | 0.667 |
| blink-8M-int8 | 0.936 | 0.864 | 0.794 | 0.628 | 0.950 | 0.895 | 0.833 | 0.699 |
| blink-8M-int8@128 | 0.936 | 0.864 | 0.794 | 0.628 | 0.948 | 0.889 | 0.824 | 0.682 |
| potion-base-8M | 0.936 | 0.864 | 0.794 | 0.628 | 0.942 | 0.880 | 0.821 | 0.681 |

## Paired with potion-base-4M

Candidate minus reference over windows, each table with its own chosen settings. Better and worse: by more than 0.01. Interval: 95% percentile bootstrap over windows, 10000 resamples, seed 20261226.

| Table and measure | mean difference | interval | better | worse | a-household | b-expat |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| blink-8M-int8: Protocol, held-out, earlier grid (decides) | +0.032 | -0.016 to +0.085 | 5 | 5 | -0.033 | +0.038 |
| blink-8M-int8: Protocol, held-out, wide grid (decides) | +0.074 | +0.029 to +0.121 | 7 | 3 | -0.016 | -0.004 |
| blink-8M-int8: Product as shipped, tasked | -0.024 | -0.058 to +0.011 | 4 | 8 | -0.011 | +0.011 |
| blink-8M-int8: Product as shipped, all tabs | -0.008 | -0.041 to +0.026 | 4 | 5 | -0.005 | +0.019 |
| blink-8M-int8: Product, threshold re-chosen, tasked | +0.037 | -0.010 to +0.089 | 7 | 4 | +0.025 | +0.046 |
| blink-8M-int8: Product, threshold re-chosen, all tabs | +0.040 | -0.008 to +0.092 | 7 | 4 | +0.021 | +0.043 |
| blink-8M-int8@128: Protocol, held-out, earlier grid (decides) | -0.023 | -0.072 to +0.032 | 3 | 8 | -0.039 | -0.002 |
| blink-8M-int8@128: Protocol, held-out, wide grid (decides) | -0.033 | -0.066 to +0.004 | 2 | 8 | -0.039 | -0.002 |
| blink-8M-int8@128: Product as shipped, tasked | -0.047 | -0.092 to -0.005 | 3 | 7 | -0.001 | -0.003 |
| blink-8M-int8@128: Product as shipped, all tabs | -0.033 | -0.079 to +0.009 | 4 | 6 | +0.002 | +0.013 |
| blink-8M-int8@128: Product, threshold re-chosen, tasked | -0.020 | -0.069 to +0.036 | 3 | 7 | +0.010 | +0.006 |
| blink-8M-int8@128: Product, threshold re-chosen, all tabs | -0.016 | -0.065 to +0.039 | 4 | 6 | +0.010 | +0.007 |
| potion-base-8M: Protocol, held-out, earlier grid (decides) | -0.007 | -0.021 to +0.008 | 3 | 4 | -0.009 | +0.004 |
| potion-base-8M: Protocol, held-out, wide grid (decides) | -0.005 | -0.019 to +0.010 | 4 | 6 | +0.026 | -0.024 |
| potion-base-8M: Product as shipped, tasked | -0.017 | -0.034 to +0.000 | 2 | 8 | +0.000 | +0.000 |
| potion-base-8M: Product as shipped, all tabs | -0.009 | -0.024 to +0.006 | 2 | 7 | +0.000 | +0.000 |
| potion-base-8M: Product, threshold re-chosen, tasked | -0.029 | -0.054 to -0.004 | 2 | 8 | +0.000 | +0.000 |
| potion-base-8M: Product, threshold re-chosen, all tabs | -0.020 | -0.042 to +0.002 | 2 | 7 | +0.000 | +0.000 |

Per window, Protocol, held-out, earlier grid (decides):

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

Per window, Protocol, held-out, wide grid (decides):

| Window | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: |
| a-designer | -0.006 | -0.125 | -0.000 |
| a-hoarder | +0.111 | -0.021 | -0.002 |
| a-household | -0.016 | -0.039 | +0.026 |
| a-oncall | +0.089 | -0.067 | -0.023 |
| a-student | -0.028 | -0.109 | -0.030 |
| b-academic | +0.216 | +0.117 | -0.032 |
| b-expat | -0.004 | -0.002 | -0.024 |
| b-messy | -0.020 | -0.078 | -0.022 |
| b-move | +0.127 | -0.045 | -0.034 |
| b-shop | +0.142 | +0.001 | +0.016 |
| dev | +0.095 | -0.051 | +0.017 |
| life | +0.178 | +0.020 | +0.049 |

Per window, Product as shipped, tasked:

| Window | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: |
| a-designer | -0.048 | -0.077 | -0.050 |
| a-hoarder | -0.028 | -0.074 | -0.046 |
| a-household | -0.011 | -0.001 | +0.000 |
| a-oncall | +0.063 | +0.070 | +0.028 |
| a-student | -0.075 | -0.175 | -0.048 |
| b-academic | +0.069 | +0.025 | -0.038 |
| b-expat | +0.011 | -0.003 | +0.000 |
| b-messy | -0.104 | -0.171 | -0.047 |
| b-move | +0.056 | +0.049 | +0.046 |
| b-shop | -0.093 | -0.081 | -0.020 |
| dev | -0.025 | -0.030 | -0.022 |
| life | -0.105 | -0.101 | -0.011 |

Per window, Product as shipped, all tabs:

| Window | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: |
| a-designer | -0.036 | -0.062 | -0.037 |
| a-hoarder | -0.007 | -0.054 | -0.026 |
| a-household | -0.005 | +0.002 | +0.000 |
| a-oncall | +0.074 | +0.075 | +0.034 |
| a-student | -0.059 | -0.170 | -0.041 |
| b-academic | +0.097 | +0.056 | -0.023 |
| b-expat | +0.019 | +0.013 | +0.000 |
| b-messy | -0.078 | -0.158 | -0.043 |
| b-move | +0.057 | +0.055 | +0.045 |
| b-shop | -0.076 | -0.068 | -0.016 |
| dev | +0.007 | +0.004 | -0.010 |
| life | -0.089 | -0.091 | +0.005 |

Per window, Product, threshold re-chosen, tasked:

| Window | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: |
| a-designer | -0.040 | -0.015 | -0.050 |
| a-hoarder | +0.029 | -0.029 | -0.081 |
| a-household | +0.025 | +0.010 | +0.000 |
| a-oncall | +0.157 | +0.066 | +0.028 |
| a-student | -0.042 | -0.113 | -0.048 |
| b-academic | +0.198 | +0.204 | -0.038 |
| b-expat | +0.046 | +0.006 | +0.000 |
| b-messy | -0.017 | -0.074 | -0.047 |
| b-move | +0.173 | +0.037 | +0.046 |
| b-shop | -0.096 | -0.120 | -0.122 |
| dev | +0.014 | -0.055 | -0.022 |
| life | +0.005 | -0.152 | -0.011 |

Per window, Product, threshold re-chosen, all tabs:

| Window | blink-8M-int8 | blink-8M-int8@128 | potion-base-8M |
| --- | ---: | ---: | ---: |
| a-designer | -0.029 | -0.002 | -0.037 |
| a-hoarder | +0.037 | -0.016 | -0.058 |
| a-household | +0.021 | +0.010 | +0.000 |
| a-oncall | +0.154 | +0.070 | +0.034 |
| a-student | -0.044 | -0.125 | -0.041 |
| b-academic | +0.208 | +0.196 | -0.023 |
| b-expat | +0.043 | +0.007 | +0.000 |
| b-messy | -0.015 | -0.072 | -0.043 |
| b-move | +0.169 | +0.039 | +0.045 |
| b-shop | -0.101 | -0.118 | -0.107 |
| dev | +0.040 | -0.029 | -0.010 |
| life | -0.002 | -0.147 | +0.005 |

## Cost

Times are medians of 9 on the measuring computer; they are disturbed when other processes run beside them. Heap and array buffers: what the worker holds once the table is parsed (needs --expose-gc).

| Table | dimension | packaged | deflated | parse | embed 100 tabs | embed 500 tabs | heap | array buffers |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| potion-base-4M | 128 | 4.12 MB | 3.72 MB | 9.7 ms | 6.8 ms | 29.0 ms | 0.92 MB | 4.12 MB |
| blink-8M-int8 | 256 | 8.02 MB | 6.14 MB | 16.3 ms | 6.2 ms | 36.7 ms | 0.92 MB | 8.02 MB |
| blink-8M-int8@128 | 128 | 4.18 MB | 3.75 MB | 9.8 ms | 6.1 ms | 26.7 ms | 0.92 MB | 4.18 MB |
| potion-base-8M | 256 | 7.90 MB | 6.88 MB | 10.3 ms | 7.3 ms | 38.3 ms | 0.92 MB | 7.90 MB |

## Controls

- potion-base-4M: distance from results/ablation.json (held-out clusters on the earlier grid, and upkeep): largest of the means 0.0030, largest of a single window 0.0261. The code before this change gives the same values, so the record is older than the present windows and word rules.
- potion-base-4M: packaged bytes equal models/potion-base-4M.int8.bin (sha256).
- potion-base-4M: the copy of src at tau 0.2 scores as the product.
- blink-8M-int8: the copy of src at tau 0.2 scores as the product.
- blink-8M-int8@128: the copy of src at tau 0.2 scores as the product.
- potion-base-8M: distance from results/ablation.json (held-out clusters on the earlier grid, and upkeep): largest of the means 0.0214, largest of a single window 0.0664. The code before this change gives the same values, so the record is older than the present windows and word rules.
- potion-base-8M: the copy of src at tau 0.2 scores as the product.

## Model files

sha256 of the files each table was measured from. Code and fixtures of every result equal those here.

| Table | model.safetensors | tokenizer.json | config.json |
| --- | ---: | ---: | ---: |
| potion-base-4M | 8a7140edd17ffab30ddcff1135eda127df57abfae856203dbd7b3d061295c31a | e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50 | 90a28f209637bea10a440b69c1b41b72a24c4cb7d378030172f89c671c254c80 |
| blink-8M-int8 | 3d6747b061a4997f761821afeb3557432d4427bd7905390ebf2da58a1d31af36 | 37cd76732f3877bd1863b9dbc209984ebd70f8361e4e322f8d06426848e0ced1 | 62ab74f172a3f39c4810a3baa0c82513b68fa5fa4efdc53fa94a8285b28447f7 |
| blink-8M-int8@128 | 3d6747b061a4997f761821afeb3557432d4427bd7905390ebf2da58a1d31af36 | 37cd76732f3877bd1863b9dbc209984ebd70f8361e4e322f8d06426848e0ced1 | 62ab74f172a3f39c4810a3baa0c82513b68fa5fa4efdc53fa94a8285b28447f7 |
| potion-base-8M | f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2 | e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50 | 2a6ac0e9aaa356a68a5688070db78fc3a464fefe85d2f06a1905ce3718687553 |
