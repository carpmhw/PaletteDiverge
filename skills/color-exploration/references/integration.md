# Integration

After selection, use `export --format design --out ./DESIGN.md`, `export --format css --out ./theme.css`, and `validate --json` for the selected palette or pair. A pair report contains separate dark and light validation; a pair stylesheet scopes each mode under its own `[data-theme]` selector. To integrate separate files, export the individual palettes. Map semantic roles rather than replacing arbitrary website colors. Apply changes only with explicit user permission, and recheck actual default, hover, active, selected and focus pairs across relevant components. Keep an explicit user theme selection ahead of any `prefers-color-scheme` fallback.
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

Use `link` for ordinary links; an accent fill is not automatically approved for text. `over` selects the actual surface for a hue rule or a `{ "limit": 0.05, "over": "background" }` chroma rule when the role is transparent. Fixed color hue separation requires `awayFrom` and `minHueDistance` together. Review `integration-report.json` separately from required base contrast. The preview's accent usage line reports accent text as `(reference, not checked)` unless the project profile checks accent as text; the admin layout header reads `N admin roles applied (project profile)`, `N admin roles derived on demand` or `N admin roles applied (project profile for X of Y palettes, derived for the rest)`, followed by `· K checks failed: <check ids>` when derived admin role checks fail. Report these states as shown.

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

Show the mapping for each selected mode before export. Admin roles come from `--integration` settings with `roleSet: "admin"` when given; otherwise mapped export derives them on demand and refuses to export if a derived check fails. The CLI rechecks the selected HEX values and prints the unmapped roles; a fixed value is not automatically validated by mapping it. The generated CSS is a review artifact, not a website edit.
