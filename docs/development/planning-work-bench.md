# Planning and placement work in large windows (issue #18)

Measured in December 2026 with `node --expose-gc eval/planning-bench.mjs --runs 5` (not shipped). The figures were not renewed since. A cloud click that is answered in time no longer reads the word table at all, and `placeGroups` now stands in `src/strip.js`. Synthetic tabs only; Chrome is the test mock, so the strip calls cost almost nothing and "apply" is mostly Foldnex's own work plus the mock's linear lookups. Node on a shared development machine: times are medians of five runs and moved by up to 2x between runs, so read the **typed MiB** columns (bytes of typed arrays created, deterministic) as the firm result and the times as indicative.

Columns: `snapshot` = tabs.query plus getGroupableTabs; `planning` = groupByPlan with a valid provider answer (the successful path); `fallback` = groupByPlan with a failed provider; `offline` = clusterTabs on title words; `click` = executeTabGrouping end to end; `apply` = click − planning − snapshot. Cold = table cache reset and read through a stub fetch; warm = already loaded.

## Finding

On a valid plan, groupByPlan still built the whole local result (clustering over a dense similarity matrix, and a words-only second pass when the vectors gave one oversized cluster) before reading the answer, then discarded it. Average linkage also copied the matrix it was given, though the caller never read it again.

## Changes kept

1. `src/grouper.js` groupByPlan: the local result is built only when the outcome needs it (no request, failed, unusable, review-only, late). A valid plan skips it.
2. `src/local-engine.js` averageLinkage: merges in the matrix it is given instead of copying it (halves the matrix memory, 16 n² to 8 n² bytes per pass).

## Change measured and dropped

Caching the group ordering keys in placeGroups: groups are capped at ten, so the comparator's repeated minimum costs nothing measurable. Not kept. Strip calls stay sequential.

## Before

| tabs | table | table ms | snapshot ms | planning ms | planning typed MiB | fallback ms | fallback MiB | offline ms | offline MiB | click ms | click MiB | apply ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | cold | 12.1 | 0.1 | 28.7 | 0.4 | 26.2 | 0.4 | 1.7 | 0.2 | 54.0 | 0.4 | 11.7 |
| 100 | warm | 0.0 | 0.1 | 26.2 | 0.4 | 27.4 | 0.4 | 1.0 | 0.2 | 51.3 | 0.4 | 22.0 |
| 500 | cold | 59.9 | 0.4 | 462.3 | 7.9 | 403.2 | 7.9 | 48.1 | 3.8 | 754.4 | 8.0 | -58.3 |
| 500 | warm | 0.0 | 0.4 | 567.5 | 7.9 | 462.2 | 7.9 | 46.8 | 3.8 | 654.7 | 8.0 | -62.7 |
| 1000 | cold | 23.7 | 2.3 | 1715.1 | 31.1 | 1860.9 | 31.1 | 342.2 | 15.3 | 2232.2 | 31.2 | 513.7 |
| 1000 | warm | 0.0 | 1.0 | 1113.3 | 31.1 | 827.6 | 31.1 | 190.7 | 15.3 | 764.0 | 31.2 | 36.4 |
| 2000 | cold | 7.6 | 1.5 | 1088.1 | 123.2 | 1057.1 | 123.2 | 464.8 | 61.1 | 1024.3 | 123.4 | -72.9 |
| 2000 | warm | 0.0 | 0.6 | 947.2 | 123.2 | 858.1 | 123.2 | 399.8 | 61.1 | 1145.7 | 123.4 | 109.3 |

## After

| tabs | table | table ms | snapshot ms | planning ms | planning typed MiB | fallback ms | fallback MiB | offline ms | offline MiB | click ms | click MiB | apply ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | cold | 11.3 | 0.1 | 9.7 | 0.0 | 44.9 | 0.2 | 3.7 | 0.1 | 16.3 | 0.0 | 5.6 |
| 100 | warm | 0.0 | 0.1 | 6.4 | 0.0 | 50.6 | 0.2 | 2.2 | 0.1 | 10.5 | 0.0 | 4.1 |
| 500 | cold | 10.0 | 0.4 | 13.7 | 0.0 | 90.6 | 4.1 | 14.1 | 1.9 | 48.5 | 0.1 | 39.4 |
| 500 | warm | 0.0 | 0.2 | 14.0 | 0.0 | 67.5 | 4.1 | 9.5 | 1.9 | 44.1 | 0.1 | 29.1 |
| 1000 | cold | 7.1 | 0.3 | 20.8 | 0.0 | 172.1 | 15.8 | 45.8 | 7.7 | 54.7 | 0.1 | 34.0 |
| 1000 | warm | 0.0 | 0.3 | 18.2 | 0.0 | 167.4 | 15.8 | 46.2 | 7.7 | 47.9 | 0.1 | 30.5 |
| 2000 | cold | 5.9 | 0.6 | 35.1 | 0.1 | 700.0 | 62.2 | 306.7 | 30.6 | 103.7 | 0.2 | 68.9 |
| 2000 | warm | 0.0 | 0.6 | 36.9 | 0.1 | 684.1 | 62.2 | 304.0 | 30.6 | 106.7 | 0.2 | 68.4 |

Reading the result: on the successful path planning falls from 1113 ms and 31.1 MiB to 18 ms and 0 MiB at 1,000 tabs warm (947 ms / 123 MiB to 37 ms / 0.1 MiB at 2,000); a 100-tab window goes from 26 ms / 0.4 MiB to 6 ms / 0 MiB, so ordinary windows are not slower. Where the local result is still needed (fallback, offline, late, review-only), the matrix bytes halve (1,000 tabs: 31.1 to 15.8 MiB; 2,000: 123.2 to 62.2 MiB) and the output is identical (checked tab for tab against HEAD on offline, site, valid, failed and review-only clicks, and in test/planning-work.test.js). The fallback and offline paths still cost O(n²) time; their time columns above are dominated by machine noise, not a change.
