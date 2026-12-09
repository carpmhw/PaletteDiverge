# CLI usage

Run `node "/actual/skill/path/scripts/color-explore.mjs" --help`. Use `generate`, `validate`, `compare`, `export`, and `preview` through that entrypoint. `--exclude` reads an explicitly given JSON array of fingerprints; `--locks` reads a role-to-HEX object. `generate --force` replaces only recognized PaletteDiverge output directories without custom files. If an interrupted replacement leaves `.palette-backup`, the next `generate` restores the prior output before proceeding.

`generate` defaults to `--mode dark`; use `--mode light` for a single light palette or `--mode both --pairing paired|independent` for dual themes. `--anchors` supplies a JSON array of brand HEX values for paired exploration. For `both`, `--count` counts complete pairs, `pairs/001.json` is the round-trip document, and `palettes/001-dark.json` and `palettes/001-light.json` are individual modes. A pair file is accepted by `validate`, `compare`, `export`, and `preview`. `preview` also accepts the generation directory.

History is opt-in. `history add <theme.json> --file <history.json> --status rejected` records an explicitly chosen rejected palette or pair. `history list`, `delete <id>`, `clear --yes`, `import <file>`, and `export --out <file>` all require `--file <history.json>`. `generate --history <history.json>` applies rejected fingerprints only to their respective modes. `--ignore-history` skips that file but does not disable an explicit `--exclude`.

`extract <image> --seed <seed> --count <groups> --out anchors.json` reads a local PNG, JPEG or WebP without uploading it. Use the array with `generate --anchors anchors.json`. Generated artifacts with anchors include `anchor-report.json` showing the final accent’s distance from the closest reference.

Exit codes: 0 satisfied, 1 execution error, 2 invalid input, 3 validation failed, 4 insufficient candidates (with partial output). `--json` keeps stdout machine readable; check stderr for execution and input failures.

## Project settings, summary, and CSS mapping

Use the installed bundle path in place of `color-explore.mjs`. See [integration](integration.md) for `project.json` and `map.json`.

```sh
node color-explore.mjs generate --mode dark --seed 20261205 --integration project.json --summary --lang en --out palette-output
node color-explore.mjs validate palette-output/palettes/001.json --integration project.json --json
node color-explore.mjs preview palette-output --template admin --out review.html
node color-explore.mjs export palette-output/palettes/001.json --format css --map map.json --integration project.json --out tokens.css --json
node color-explore.mjs preview palette-output --layout review --map map.json --out review.html
node color-explore.mjs export palette-output --format css --map map.json --out css-output --json
```

`preview --layout grid` (default) shows all candidates. `--layout review` shows one at a time beside a candidate list, with Previous/Next and `Pin for comparison` for a two-up view; the `preview.html` written by `generate` is always `grid`. `--template dashboard|admin|content` selects the sample page. Any other `--template` value is read as a custom HTML file and requires `--layout review` (otherwise exit 2: `A custom template requires --layout review.`): each candidate (each side of a pair) shows the file in a sandboxed, script-free `iframe` with that candidate's role variables, plus the mapped project variables when `--map` is given, and fixed colours appear as swatches under the heading. The file may use only CSS variables for colour; scripts, event attributes, `<link>`, `<iframe>`/`<object>`/`<embed>`, `@import` and external `http:`/`https:`/`//` URLs are rejected with exit 2 and the offending line number, and the limit is 512 KB. Images and fonts load only from `data:` URLs: relative paths (e.g. `logo.png`, `url(bg.png)`) pass the template check but are blocked by the preview's CSP, so they will not appear. Links in the template are not followed (same-page `#` anchors still scroll). Start from `assets/template-example.html`.

`preview --map` adds a collapsed `Mapped variables` section per candidate with variables, sources (role or `fixed`) and unmapped roles; a candidate that cannot be exported shows `Cannot export:` with the reason. `export <generation-directory>` needs `--format css --map` and writes one `NNN.css` per candidate (a pair file holds both modes). If any candidate fails validation, it writes nothing, returns 3 and names the failing file numbers; a mapping that does not cover a candidate's mode, or uses `accentText` without `accentUsage split`, is a configuration error and returns 2 (also writing nothing). `--force` replaces only a directory holding nothing but `NNN.css` files. A generation's own `tokens/` directory qualifies: `--out <generation-directory>/tokens --force` replaces the original token CSS, so use a separate directory. Both commands accept `--integration` only with `--map`; pass the same value to both so the reviewed values match the export.

`generate` writes `integration-report.json` and, with `--summary`, `candidate-summary.json`, independently from palette JSON. Labels repeated within a mode gain a background lightness word (`deep`, `dim`, `muted`; `深`, `暗`, `灰` with `--lang zh-TW`), then a number if still repeated. An invalid profile or mapping returns 2 (so does a zero-candidate directory), validation failure returns 3, and generation shortfall returns 4 with partial results and the leading rejection reasons when available. `--json` keeps stdout machine-readable. Omit `--integration` to use ordinary exploration.
