# CLI usage

Run `node "/actual/skill/path/scripts/color-explore.mjs" --help`. Use `generate`, `validate`, `compare`, `export`, and `preview` through that entrypoint. `--exclude` reads an explicitly given JSON array of fingerprints; `--locks` reads a role-to-HEX object. `generate --force` replaces only recognized PaletteDiverge output directories without custom files. If an interrupted replacement leaves `.palette-backup`, the next `generate` restores the prior output before proceeding.

Exit codes: 0 satisfied, 1 execution error, 2 invalid input, 3 validation failed, 4 insufficient candidates (with partial output). `--json` keeps stdout machine readable; check stderr for execution and input failures.
