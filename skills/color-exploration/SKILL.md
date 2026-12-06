---
name: color-exploration
description: Use when a website needs reproducible dark or light palette proposals, paired or independent themes, or repeatable alternatives to hand-picked colors with contrast evidence.
compatibility: Requires Node.js 24 LTS and permission to run local scripts. Works offline after installation.
---

# Color exploration

1. Read the target's existing tokens, layout and brand locks. Read a history/exclusion file only if the user gave its path; state when there is no history. Do not inspect unrelated projects.
2. Use the requested mode. Default to `dark` when no mode is named. Use `--mode light` for light-only, `--mode both --pairing paired` for a shared brand direction, and `--mode both --pairing independent` for separate explorations. Find this installed Skill's directory and check its bundled entry with `--version`. For example:

   ```sh
   node "/actual/skill/path/scripts/color-explore.mjs" generate --mode both --pairing paired --seed 20261205 --out ./palette-output
   node "/actual/skill/path/scripts/color-explore.mjs" preview ./palette-output --out ./comparison.html
   ```

   Use the requested seed if given; record any seed chosen for this exploration. Output paths resolve from the user's working directory. See [CLI usage](references/cli-usage.md) for locks and exclusions.
3. Present candidates and the fixed-layout preview. For a dual request, report complete pairs returned versus requested, and contrast and shortfall diagnostics separately for dark and light. Show paired versus independent strategy and point to the corresponding files in `pairs/`. Do not invent HEX candidates. If execution is unavailable, report the blocker. For a shortfall, present the valid partial results and ask before relaxing any nonessential constraint; keep required contrast thresholds.
4. Wait for selection before exporting `DESIGN.md`, scoped tokens and the selected validation report. Then wait for explicit permission to edit the site. Apply only the selected modes and preserve other themes, layout, functionality, framework and existing manual theme preference. Use [integration guidance](references/integration.md) to check actual project states.

See [algorithm](references/algorithm.md), [token contract](references/token-contract.md) and [accessibility](references/accessibility.md) when the task needs those details.
