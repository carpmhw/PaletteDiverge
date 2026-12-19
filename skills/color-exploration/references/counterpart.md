# Counterpart recommendation

`counterpart` keeps one palette the user already chose and recommends palettes for the opposite mode. The kept side is never regenerated or adjusted; only the new side is sampled, checked, ranked and de-duplicated.

## Request v1

`manifest.json` stores the parsed request under `request`, with every default written out, so rerunning it reproduces the same results.

```json
{ "schemaVersion": 1, "source": { "...": "palette or theme pair JSON" }, "keep": "dark", "strategy": "brand", "seed": "20261205", "candidates": 512, "count": 6, "minDistance": 0.06 }
```

| Field | Meaning |
| --- | --- |
| `source` | A palette (`palettes/NNN.json`) or a theme pair (`pairs/NNN.json`). Its token HEX values are the only truth: identity and contrast are rebuilt from them, and stored pass flags are ignored. The source engine version is kept. |
| `keep` | The side to keep. Required for a pair; for a palette it defaults to the palette's mode and must match it. The other mode is recommended. |
| `strategy` | `brand` (default) guides the new accent's hue and chroma from the kept accent; `strict` locks the kept accent HEX; `similar` keeps the style (background temperature, layering, accent relation, contrast) and samples the accent freely. |
| `seed` | Defaults to the kept palette's seed. |
| `candidates`, `count`, `minDistance` | 1–4096 (default 512), 1–32 (default 6) and ≥ 0 (default 0.06). Distance applies only between new-side candidates. |
| `integration` | Optional project profile. Each side is checked only if the profile covers its mode; an uncovered side is `not-applicable`, never reported as passing. |
| `exclude` | Optional fingerprint array; only entries of the new side's mode apply. |

A pair without `keep`, a `keep` that contradicts a palette's mode, an unknown strategy, an unknown field or an out-of-range value is invalid input (exit 2). A source that fails a required contrast pair or an applicable project rule stops the request (exit 3) and lists the failing pairs; nothing is written.

## Results

Each result is a complete theme pair (`pairs/NNN.json`, `strategy: "paired"`) holding the kept palette unchanged and one new palette. `anchors` is the kept accent for `brand` and empty otherwise. The kept side's diagnostics record one source validation with a warning that it was not regenerated; the new side's diagnostics are the real candidate statistics. The pair file is accepted by `validate`, `compare`, `export`, `preview` and `history` like any other pair.

## Report v1 (`counterpart-report.json`)

The ranking evidence is stored separately and never enters palette or pair hashes or history fingerprints. Each result is bound to its pair by `pairId`, both side IDs and both token hashes; if any of them differ (for example after editing a colour), the evidence no longer applies.

| Field | Meaning |
| --- | --- |
| `strategy`, `keep`, `target`, `engineVersion` | How the results were produced. |
| `weights` | The feature weights used for this strategy. |
| `source` | Kept palette `id`, `mode`, `tokenHash`, `seed` and its own `engineVersion`. |
| `settings` | `seed`, `candidates`, `count`, `minDistance`, `profileHash` (when a profile was used) and the number of applicable exclusions. |
| `results[]` | `rank`, `pairId`, `dark`/`light` `{ id, tokenHash }`, `score`, `evaluated`, `features`, `skipped`. |
| `diagnostics` | The new side's candidate statistics and shortfall warnings. |

`score` is `100 × (1 − weighted mean deviation)` over the comparable features, unrounded; it measures similarity to the kept side, not a pass rate. With no comparable feature it is `null` and ranks after scored results. Each `features` entry has `source`, `target`, `deviation` (0–1), `weight` and `unit`:

| Feature | brand / strict | similar | Deviation |
| --- | ---: | ---: | --- |
| `accentHue` | 30 | 10 | Shortest hue arc ÷ 180 (`degrees`); if either accent has chroma below 0.02, the chroma difference ÷ 0.4 (`chroma`) |
| `backgroundTemperature` | 20 | 25 | Background hue arc ÷ 180; near-neutral as above |
| `surfaceLayering` | 15 | 20 | Difference of the absolute surface-to-background lightness step ÷ 1 (`lightness`); a darker or lighter step direction is allowed |
| `accentRelation` | 15 | 20 | Difference of the accent-to-secondary hue arcs ÷ 180; skipped as `neutral` if any of the four colours is near-neutral |
| `textContrast` | 10 | 15 | Difference of `text` on `background` ratios ÷ 20 (`ratio`) |
| `borderStrength` | 10 | 10 | Difference of `borderSubtle` on `surface` ratios ÷ 20 (`ratio`) |

Translucent colours are composited on their actual surfaces before comparison (`strict` still locks the original HEX). Deviations are capped at 1. Equal scores keep sampling order; each round drops candidates closer than `minDistance` to a chosen new side. Shortfalls are never filled by relaxing contrast, project rules or the strategy: `strict` may return fewer results, or none, with the leading failures.
