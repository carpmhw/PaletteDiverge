---
name: color-exploration
description: Use when a website needs reproducible dark or light palette proposals, paired or independent themes, or repeatable alternatives to hand-picked colors with contrast evidence.
compatibility: Requires Node.js 24 LTS and permission to run local scripts. Works offline after installation.
---

# Color exploration

1. Read the target's authorized tokens, layout and brand locks. Read a history/exclusion file only if the user gave its path; state when there is no history. Do not inspect unrelated projects. When project-specific checks are needed, show the proposed local integration settings and get confirmation before generating with them.
2. Use the requested mode. Default to `dark` when no mode is named. Use `--mode light` for light-only, `--mode both --pairing paired` for a shared brand direction, and `--mode both --pairing independent` for separate explorations. Find this installed Skill's directory and check its bundled entry with `--version`. For example:

   ```sh
   node "/actual/skill/path/scripts/color-explore.mjs" generate --mode both --pairing paired --seed 20261205 --out ./palette-output
   node "/actual/skill/path/scripts/color-explore.mjs" preview ./palette-output --out ./comparison.html
   ```

   Use the requested seed if given; record any seed chosen for this exploration. Output paths resolve from the user's working directory. See [CLI usage](references/cli-usage.md) for locks and exclusions.
3. Present candidates and the fixed-layout preview. For review, run `preview <output-dir> --layout review --out review.html` (candidate list, pin for two-up comparison); to review candidates in the project's own page, add `--template page.html` (a script-free HTML file using CSS variables; start from `assets/template-example.html`; rendered at `--template-width` (default 1280) and scaled to fit, with `Open at full size` showing it at 100%). Once a mapping is proposed, add `--map map.json`, and use `export <output-dir> --format css --map map.json --out <css-dir>` for CSS of every candidate for comparison. Pass the same `--integration` file to both when project settings apply. Use `--summary` and distinguish required preview contrast from the project checks that were actually run. For each candidate, quote its preview accent usage line and say whether accent text is a reference value or a checked pair; with the admin layout, state the admin role status in the preview header. For a dual request, report complete pairs returned versus requested, with diagnostics per mode. Describe the leading rejection rules on shortfall; present the valid partial results and get approval before changing any constraint. Do not invent HEX candidates, lower required contrast or claim verification if execution is unavailable.
4. Wait for selection before exporting `DESIGN.md`, scoped tokens and the selected validation report. Export `DESIGN.md` with `export <selected> --format design`, adding the same approved `--integration` file when project settings apply. Deliver its usage notes as written and keep three kinds of evidence apart: base preview checks, the project checks it lists, and uses marked `Not verified`. Describe `accentText`, `inkOn*` or admin roles only for a mode whose `Project checks` lists them, on the surfaces listed there; for any other mode say they are not verified. Do not recommend a fill for ordinary text without a passing text check, and do not infer fonts, spacing or other uses the document does not cover. If project variables are needed, show the proposed mapping, fixed values and unmapped roles for review before exporting. Then wait for explicit permission to edit the site. Apply only the selected modes and preserve other themes, layout, functionality, framework and existing manual theme preference. Use [integration guidance](references/integration.md) for project settings (hue limits, fixed colors, accent and on-fill text), mapping and checking actual project states.

See [algorithm](references/algorithm.md), [token contract](references/token-contract.md) and [accessibility](references/accessibility.md) when the task needs those details.
