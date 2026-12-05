---
name: color-exploration
description: Explore reproducible dark website palettes, compare fixed-layout previews, validate color contrast, and export semantic theme tokens. Use for dark mode proposals or when repeatable alternatives to hand-picked colors are needed.
compatibility: Requires Node.js 24 LTS and permission to run local scripts. Works offline after installation.
---

# Color exploration

1. Read the target's existing tokens, layout and brand locks. Read a history/exclusion file only if the user gave its path; state when there is no history. Do not inspect unrelated projects.
2. Find this installed Skill's directory. Run its bundled entry using `node "/actual/skill/path/scripts/color-explore.mjs" --version`, then:

   ```sh
   node "/actual/skill/path/scripts/color-explore.mjs" generate --mode dark --seed 20261205 --candidates 512 --count 12 --out ./palette-output
   node "/actual/skill/path/scripts/color-explore.mjs" preview ./palette-output --out ./comparison.html
   ```

   Use the requested seed if given; record any seed chosen for this exploration. Output paths resolve from the user's working directory. See [CLI usage](references/cli-usage.md) for locks and exclusions.
3. Present generated alternatives and the fixed-layout preview; use diagnostics and the report to explain tradeoffs. Do not invent replacement HEX candidates. If execution is unavailable, report the blocker. If candidates are insufficient, offer a larger candidate budget or narrower constraints revised by the user; never lower necessary WCAG thresholds.
4. Wait for selection before exporting `DESIGN.md`, scoped tokens and the selected validation report. Approval to choose a palette is not approval to edit the site. Only on an explicit integration request, apply the selected theme while preserving light mode, layout, functionality and framework. Use [integration guidance](references/integration.md) to check actual project states.

See [algorithm](references/algorithm.md), [token contract](references/token-contract.md) and [accessibility](references/accessibility.md) when the task needs those details.
