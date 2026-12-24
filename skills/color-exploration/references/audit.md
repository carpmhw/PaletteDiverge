# Auditing an existing site's colors

`audit` reads one local CSS file, lists its color variables, and, after the user confirms a map, reports measured evidence per mode. It never edits the CSS, merges colors, loads `@import` or `url()`, or connects to the network.

```sh
node color-explore.mjs audit site.css --json
node color-explore.mjs audit site.css --map site-review.json --json
```

## 1. List and review

The first command returns `source.sha256`, `entries`, `skipped` and a draft `review` object. Save only the `review` object as `site-review.json`, then go through it with the user:

```json
{
  "schemaVersion": 1,
  "source": { "sha256": "…", "origin": "brand/site.css", "license": "MIT" },
  "canvas": { "dark": "#000000" },
  "entries": [
    { "line": 3, "column": 3, "scope": ":root", "name": "--background", "mode": "light", "role": "background" },
    { "line": 9, "column": 3, "scope": ":root", "name": "--panel", "mode": "both", "role": "surface", "over": "background" },
    { "line": 12, "column": 3, "scope": ":root", "name": "--legacy", "mode": "ignore" }
  ]
}
```

- `mode` is `dark`, `light`, `both` or `ignore`. Variables under `:root` arrive as `null` because CSS alone does not say which theme uses them; ask instead of guessing. The audit refuses to run while any mode is `null`.
- `role` is a suggestion from the variable name. Correct it or remove it. Within one mode a role takes one value, so set the others to `ignore` or drop their role.
- `over` is the surface directly beneath a translucent color. Without it, surfaces and fills use the preview's usual layers. For a translucent `accent`, `accentHover` or `accentActive`, `over` also decides which surface the fill itself is measured against (3:1), and each state keeps its own setting. For example, with `--background:#ffffff; --surface:#000000; --accent:#ffffff80; --on-accent:#000000` and `{ "name": "--accent", "role": "accent", "over": "background", … }`, the report lists `accent / background` as 1:1 (failed) while `onAccent / accent` is 21:1, and the command exits 3. `canvas` is the opaque page color beneath a translucent `background`; no default is assumed.
- `origin` and `license` are optional and copied to the report; `null` means not stated.
- Entries you remove are reported as `unreviewed`. If the CSS changes by even one byte, list and review it again.

Supported: UTF-8 up to 256 KiB; custom properties in top-level `:root`, `.dark`, `:root.dark`, `[data-theme="dark|light"]` and `:root[data-theme="dark|light"]`; values that are 6 or 8 digit HEX, or a plain `var(--name)` defined in the same scope. Everything else is listed in `skipped` with a reason (`selector`, `at-rule`, `property`, `format`, `function`, `external`, `value`, `syntax`, `undefined`, `cross-scope`, `ambiguous`, `cycle`, `unresolved`). The cascade is not evaluated.

A browser drops a whole rule when any selector in its list is invalid, so the audit does too:

| Selector list | Result |
| --- | --- |
| `:root, .card { … }` | `:root` is kept; `.card` is listed as `selector` |
| `.dark, { … }` or `.dark, :unknown { … }` | The rule is dropped; the selector and its variables are listed as `syntax`, and references to them count as undefined |
| `.dark, :is(.a, .b) { … }` and other forms it cannot judge reliably | The rule is skipped as `selector` |

If a reviewed map still names a variable from a dropped rule, the audit exits 2 and asks for a new listing.

## 2. Read the report

- `sides.<mode>.checks`: measured pairs with composited layers, ratio, threshold and result, covering default, hover, active, selected and focus. `enhanced` separately says whether text reaches 7:1, or 4.5:1 for explicitly large text; it does not change `pass`.
- `unverified`: pairs that lack a color, layer or canvas. These are neither passes nor failures.
- `duplicates`: identical normalized HEX. `shared: true` means every name resolves to the same declaration through `var()`. One declaration under a selector list counts once. `similar`: OKLab distance below 0.02 over the same layer, closest 200 per mode, with the rest counted in `similarOmitted`. Treat both as candidates for the user to judge.
- `unmapped`, `missingCounterparts`, `unreviewed`, `withoutBackdrop` and `skipped`: gaps to resolve.
- `suggestions`: kept apart from the original colors.
- `summary.outcome` is `failed`, `no-known-failures` or `nothing-checked`; `summary.complete` says whether any gaps remain. Neither certifies the site.

Exit codes: 0 finished without a known failure (check `summary.unverified` and `complete`), 3 a required pair failed (the report is still printed), 2 invalid input, 1 file error. When reporting back, give known failures, unverified pairs and skipped sources separately, and wait for explicit permission before changing the site.
