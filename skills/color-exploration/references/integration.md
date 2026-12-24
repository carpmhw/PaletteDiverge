# Integration

After selection, use `export --format design --out ./DESIGN.md` (add `--integration project.json` when project settings apply), `export --format css --out ./theme.css`, and `validate --json` for the selected palette or pair. A pair report contains separate dark and light validation; a pair stylesheet scopes each mode under its own `[data-theme]` selector. To integrate separate files, export the individual palettes. Map semantic roles rather than replacing arbitrary website colors. Apply changes only with explicit user permission, and recheck actual default, hover, active, selected and focus pairs across relevant components. Keep an explicit user theme selection ahead of any `prefers-color-scheme` fallback.

## Explaining DESIGN.md

`DESIGN.md` keeps the header, the role table and the closing scope sentence, and adds `Color usage`: each role's purpose and the pairs it was checked on, for example ``Text on `surface`: 8.49 (needs 4.5) Pass``. Read the evidence as three kinds and report them separately:

- **Base checks** come from the palette itself and hold for every project. A fill role (`accent`, status fills, charts) is checked only as a fill or graphic: `Text use: not verified` means no text check exists, and `Not for ordinary text: below 4.5 on …` means the ratio is too low for text.
- **Project checks** appear only when `export --format design` was run with `--integration`. They are recomputed from the current HEX values, so they never describe an older version of the palette. They list derived roles (`accentText`, `inkOn*`, admin roles) with the surfaces and states they were checked on, and rule results such as `avoidHues` or `fixedColors`. With `accentUsage: "split"`, the accent line reads `Project: fill only …` and recommends `accentText` only on the surfaces where its text check passes; a surface where it fails reads `No verified text color on …`, and a surface outside `textUsage` reads `not verified`. The `accentText` line repeats the same scope and gives each checked ratio.
- **Not verified** covers everything else: a mode the profile has no rules for, an export without `--integration`, and the `Not covered` list (typography, spacing, images, unlisted component states and combinations).

Explain `accentText` and other derived roles only for the mode and surfaces where `Project checks` lists them. If a dual export covers one mode only, say the other mode's project roles are not verified rather than reusing values across modes. An `integration-report.json` from `generate` applies only to the palette whose `id`, `mode` and `tokenHash` match and whose request profile matches its `profileHash`; once the colors are edited, export again with `--integration` instead of quoting the old report. The document is a hand-off artifact: selecting a palette does not authorize editing the site.

## Project checks and mapped CSS

Supply a local, explicitly approved `project.json`. With two themes, each entry under `modes` affects only that mode; a single-mode command requires a matching entry.

```json
{
  "schemaVersion": 1,
  "modes": {
    "dark": {
      "roleSet": "admin",
      "textUsage": { "accent": ["surface"] },
      "avoidHues": [{ "id": "avoid-tag", "roles": ["link"], "from": 50, "to": 105 }],
      "maxChroma": { "background": 0.05 },
      "fixedColors": [{ "id": "address-tag", "hex": "#f6e27a", "on": ["surface"], "minContrast": 3 }]
    }
  }
}
```

Use `link` for ordinary links; an accent fill is not automatically approved for text. `over` selects the actual surface for a hue rule or a `{ "limit": 0.05, "over": "background" }` chroma rule when the role is transparent. Review `integration-report.json` separately from required base contrast. The preview's accent usage line reports accent text as `(reference, not checked)` unless the project profile checks accent as text, and with `accentUsage: "split"` as `fill only, text uses accentText (lowest …)` when `accentText` differs from the accent, or `text checked on …` when the accent already passes on every declared surface; the admin layout header reads `N admin roles applied (project profile)`, `N admin roles derived on demand` or `N admin roles applied (project profile for X of Y palettes, derived for the rest)`, followed by `· K checks failed: <check ids>` when derived admin role checks fail. Report these states as shown.

### Rules

Each mode needs at least one rule; unknown keys are rejected. Surfaces are `background`, `surface`, `surfaceRaised` and `surfaceHover`.

| Key | Effect |
| --- | --- |
| `textUsage` | `accent`, `accentSecondary`, `success`, `warning`, `danger` or `info` must reach 4.5:1 as text on the listed surfaces. |
| `accentUsage` | `strict` (same as omitted) or `split`. |
| `avoidHues` | `id`, `roles`, `from`, `to` (OKLCH degrees, 0 to below 360, inclusive, may wrap), optional `over`. Colors with chroma below 0.02 pass. |
| `maxChroma` | Per-role OKLCH chroma limit. |
| `fixedColors` | `id`, opaque `hex`, `on`, `minContrast` (3 or 4.5); optional `textOn`, and `awayFrom` with `minHueDistance` (only together). |
| `roleSet` | `admin` derives and checks the admin roles. |
| `onText` | `tinted` or an opaque HEX for text on fills. |

- `avoidHues[].roles` and `awayFrom` accept the groups `@accents` (`accent`, `accentHover`, `accentActive`, `accentSecondary`, `link`, `focusRing`) and `@charts` (`chart1`–`chart4`).
- When an `avoidHues` rule lists chart roles, `generate` moves an offending chart color instead of rejecting the candidate: it keeps the color's OKLCH L and C and sets the hue 5° outside the nearer edge of the range. The candidate is kept only if every check still passes (all ranges, chart on `surfaceRaised` ≥ 3, and the chromatic charts at least 30° apart); otherwise it is rejected as before and counted under the original `avoidHues.<id>`. Locked chart roles (`--locks`) are never moved. Moved colors appear in the generated report as `avoidHues.<id>.adjusted` rows (`pass: true`, `Hue moved out of <from>–<to>.`). `validate` and `preview --integration` only check the final colors, so they do not list these rows. Other roles and `fixedColors.awayFrom` are not adjusted.
- Compatibility: with such a rule, the same seed returns a different candidate set and different chart colors than v4.5.x. Profiles whose `avoidHues` do not list chart roles, and runs without a profile, are unchanged.
- `accentUsage: "split"` keeps `accent` as a fill and derives `accentText` for text. It requires `textUsage.accent`: those surfaces are checked for `accentText` (`textUsage.accentText.<surface>`), while the `accent` ratios are recorded as fill only and do not reject candidates. When the accent already reaches 4.5:1 on every declared surface, `accentText` equals the accent HEX and the `textUsage.accent.<surface>` rows are ordinary text checks.
- `textOn: { "color": <role or opaque HEX>, "minContrast": 3 | 4.5 }` checks text printed on the fixed color (`fixedColors.<id>.textOn`). It is checked per candidate, not when the file is read: a HEX that fails rejects every candidate, so `generate` returns 4 and names the rule on stderr, and `validate` returns 3.
- `onText` derives `inkOnAccent`, `inkOnAccentSecondary`, `inkOnSuccess`, `inkOnWarning`, `inkOnDanger` and `inkOnInfo`; `tinted` is a near-black with the background hue. A role whose ink fails any state falls back to the palette's `on*` color (`onText.<inkRole>`, `Fell back to ...`). Palette `on*` values are unchanged.

`accentText` and `inkOn*` are never written to palette JSON, and the preview sample does not paint with them.

### From a constraints spec

A spec written as a `--constraints` file maps onto `--integration` as follows. The spec form itself is not accepted.

- Wrap the rules in `schemaVersion` and `modes.<mode>`.
- Every `avoidHues` and `fixedColors` rule requires an `id`, unique within its list and mode; a fixed color's `name` becomes `id`.
- A fixed color's `from` list becomes `awayFrom`. (`from` in `avoidHues` stays the start of the hue range.)
- There is no `reserveHues`. Write each entry as an `avoidHues` rule: `roles` = `excludeRoles`, `from`/`to` = `hue` ∓ `width`/2, wrapped into 0 to below 360. For success at 145 and danger at 25, both 30 wide:

```json
"avoidHues": [
  { "id": "reserve-success", "roles": ["accent", "background", "surface"], "from": 130, "to": 160 },
  { "id": "reserve-danger", "roles": ["accent", "background", "surface"], "from": 10, "to": 40 }
]
```

## Mapped CSS

The `map.json` below assigns each CSS variable of a mode to its source.

```json
{
  "schemaVersion": 1,
  "selector": "root-data-theme",
  "modes": {
    "dark": { "variables": [
      { "name": "--paper", "role": "background" },
      { "name": "--sidebar", "role": "navBackground" },
      { "name": "--tag", "hex": "#f6e27a" }
    ] },
    "light": { "variables": [
      { "name": "--paper", "role": "background" }
    ] }
  }
}
```

For Tailwind CSS v4 or shadcn/ui, use the separate mapping in [frameworks](frameworks.md) instead.

Each variable takes exactly one source: `role` (palette, admin, `accentText` or `inkOn*`) or an opaque `hex`. `selector` is `data-theme` (default) or `root-data-theme`.

Show the mapping for each selected mode before export. Admin roles come from `--integration` settings with `roleSet: "admin"` when given; otherwise mapped export derives them on demand and refuses to export if a derived check fails. `accentText` and `inkOn*` are not derived on demand: mapping them without `accentUsage: "split"` or `onText` in the `--integration` settings returns 2, also for a directory export. The CLI rechecks the selected HEX values and prints the unmapped roles; in the CSS, each mode block is followed by `/* Unmapped <mode>: ... */` when roles are left unmapped. A fixed value is not automatically validated by mapping it. The generated CSS is a review artifact, not a website edit.
