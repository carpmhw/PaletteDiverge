# Algorithm

An explicit seed determines the FNV-1a / Mulberry32 stream. Background and accent hue bins are independently shuffled. Candidate colors use OKLCH, with chroma reduced for sRGB; contrast and weighted OKLab distance use the final quantized HEX. The engine filters failed candidates and then uses deterministic max-min selection. A shortfall is returned as such; it is not filled with similar palettes.

Project rules (`--integration`) are evaluated on each candidate's final HEX: a failing candidate is rejected, never adjusted. Derived roles (admin roles, `accentText`, `inkOn*`) are computed from the palette; those enabled by project settings are recorded in the project report. They do not change palette JSON, `tokenHash` or fingerprints. Summary labels are assigned after selection and do not affect it.
