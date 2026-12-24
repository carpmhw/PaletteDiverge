# Tailwind CSS v4 and shadcn/ui

`export --format tailwind-v4|shadcn` writes color variables for one selected palette or pair. It never installs a framework, edits a site, or produces fonts, spacing or radii. The other formats (`css`, `json`, `dtcg`, `design`) are unchanged.

Handle these as separate steps, each with its own confirmation: **select** a candidate, **export** a file, **edit** the site, **re-check** the edited file. Approval for one step does not cover the next.

## 1. Confirm the framework first

Read only files the user authorized: the package manifest for the framework version, and the CSS file with the theme variables. Ask the user when any of these is unclear, and do not guess, search other projects or install packages:

| Needed | Evidence | If missing |
| --- | --- | --- |
| Framework version | `tailwindcss` 4.x in the manifest; `@import "tailwindcss"` or `@theme` in the CSS | Ask. Tailwind 3 (`tailwind.config.js` colors) is not supported. |
| Theme scope | `data-theme` for the Tailwind format; `:root` and `.dark` for shadcn/ui | Ask how the site switches themes. |
| Default side | What the site shows before a theme is chosen | Ask; `:root` alone does not say. |
| Value format | Full colors such as `#…` or `oklch(…)` | Channels such as `--primary: 222.2 47.4% 11.2%` with `hsl(var(--primary))` are not compatible. Say so before exporting. |
| Brand locks | Colors the user says must stay | Ask before choosing `strict`, `brand` or `similar`. See [counterpart](counterpart.md). |

Without a CSS file you can still prepare a draft mapping and export after approval, but say that differences from the site could not be checked.

## 2. Propose a mapping

Start from `assets/tailwind-mapping.json` or `assets/shadcn-mapping.json`, adjust it to the names the site uses, and show it to the user. It is a separate format from the `map.json` used by `--format css`; the two files are not interchangeable.

```json
{
  "schemaVersion": 1,
  "framework": "tailwind-v4",
  "defaultMode": "light",
  "prefix": "pd",
  "modes": {
    "dark": { "variables": [
      { "name": "background", "role": "background" },
      { "name": "foreground", "role": "text" },
      { "name": "tag", "hex": "#f6e27a" }
    ] },
    "light": { "variables": [
      { "name": "background", "role": "background" },
      { "name": "foreground", "role": "text" },
      { "name": "tag", "hex": "#8a6d00" }
    ] }
  }
}
```

- `name` has no leading `--`. Each variable takes one source: a `role` (palette, admin, `accentText` or `inkOn*`) or an opaque `hex`. `accentText` and `inkOn*` need `--integration` settings, as in [integration](integration.md).
- Both modes must list the same names. Otherwise one side would silently inherit the other side's color.
- `defaultMode` is the side shown when the site sets no theme. For shadcn/ui it is always `light`.
- Tailwind: `prefix` (default `pd`) names the semantic variables. Names that collide with built-in utilities, such as `base`, `sm` or `none`, and prefixes that collide with theme variables, such as `color` or `text`, are rejected.
- shadcn/ui: only its own color variables are accepted. `background` to `ring` are required; `destructive-foreground`, `chart-1` to `chart-5` and `sidebar*` are optional and listed when absent. In shadcn/ui, `accent` is the hover surface; the brand color is `primary`.

## 3. Review and export

```sh
node color-explore.mjs export pair.json --format shadcn --map shadcn-mapping.json --baseline site.css --dry-run
node color-explore.mjs export pair.json --format shadcn --map shadcn-mapping.json --baseline site.css --out theme.css --json
```

`--dry-run` prints the CSS and review without writing. Show the user the scopes, sources, fixed values, unmapped roles, unverified pairs and differences, then export after they approve. Also export `DESIGN.md` for the same selection.

| Format | Output |
| --- | --- |
| `tailwind-v4` | `--pd-*` values under `[data-theme="…"]` (the default side also under `:root`) and `--color-*` aliases in `@theme inline`. Place it after `@import "tailwindcss"`. `dark:` utilities need the site's own `data-theme` variant. |
| `shadcn` | Full HEX under `:root` (light) and `.dark` (dark). A dark-only palette writes only `.dark`. |

A single palette writes only its own side and names the side it does not include. With Tailwind, a side that is not included has no value of its own for these utilities.

Foregrounds are checked against the surface they are named for (`card-foreground` on `card`), `muted-foreground` and `ring` against the page, card and popover, and Tailwind names also through the roles they use. Variables with no such pair, such as `border`, `input` and most fixed colors, are listed under `unpaired`; their contrast is not checked. Pairs on a translucent surface are `unverified`. Component code that uses other combinations, such as white text on `destructive`, is not covered.

`--baseline` lists the differences per mode:

| JSON field | Meaning |
| --- | --- |
| `same`, `changed` | Declared, with an equal or different color |
| `missing` | Not declared in that scope; it would be added |
| `extra` | Only in the file. Kept; never propose deleting it because of this list |
| `unresolved` | Declared, but the value cannot be confirmed: a color function, `@layer` or `@media`, repeated values, color channels (`channels`), a `:root` rule that wins by order or `!important` (`overridden`), or a `var()` reference with any of these problems |
| `elsewhere` | The same name also appears where it could change the result: another scope or selector (including `:root, body`), a block, `@property`, `@apply [--name:…]`, a property-specific alias (below), or a use such as `hsl(var(--primary))` |
| `aliases` | `@theme` aliases. Tailwind lists same, changed and missing; for shadcn/ui, only aliases found in the file are checked. An alias in `@theme` without `inline` counts as changed because nested theme scopes would not switch |
| `checks`, `unverified` | Contrast recalculated from the file, and pairs without a verdict |

- **Property-specific aliases.** Tailwind looks up `--background-color-*`, `--text-color-*`, `--border-color-*`, `--fill-*` and similar names before `--color-*`. One that replaces an exported color must be in `@theme inline` and point to the same variable. Without `inline`, `--background-color-accent: var(--pd-accent)` takes its value at the root, so a nested dark section keeps the light accent.
- **Escaped names.** Names are compared as the browser reads them: `\2d -primary` is `--primary`. Case still matters, and text inside comments or strings is ignored. A name that cannot be a plain variable after decoding is reported as a syntax problem.
- **Unverified pairs.** When a color is `unresolved` or `missing`, its variable or property-specific alias is under `elsewhere`, or its alias is changed or missing, every pair that uses it moves to `unverified` and counts as neither passed nor failed. Other pairs keep their measured result. If the other declaration clearly applies to one mode only, such as `@layer base { .dark { … } }`, the other mode is not affected. A descendant rule such as `.dark .card { … }` also stays within dark for shadcn/ui. For Tailwind, `[data-theme="dark"] .card { … }` affects both modes, because a light section can sit inside a dark page. A pair on a translucent background is also `unverified`, as in the export review.

The command returns 2 for an invalid mapping, 3 when a check fails (naming the mode and reason), and 1 for file errors or an existing output without `--force`. A failure writes nothing. `--out` may not be one of the input files.

## 4. Re-check applied files

Edit the site only after separate permission, within the approved modes and files, and keep other variables. Then, if the user also authorizes reading the edited file:

```sh
node color-explore.mjs compare-css app/globals.css --theme pair.json --map shadcn-mapping.json --json
```

It rereads this one file, compares every expected variable and the aliases in it, and recalculates contrast from the values found. It works from static declarations and reports known ways a value can be replaced as `unresolved` or `elsewhere` instead of matching, but it does not run the browser's cascade or Tailwind; confirm the result in the browser as well. It does not read `@import`ed files, inline styles or scripts, and does not check how components use the variables. If theme variables or aliases live in several files, say which ones were not checked. Exit 0 means `summary.matched` is true and no recalculated pair failed; exit 3 means something differs, is missing, is unresolved, may be replaced elsewhere or fails, and the full report is still printed. Report deviations, failed pairs and unknowns separately. Do not say a theme has been applied without reading the file, and do not treat a successful export as this check. Neither result certifies the whole site.
