# Changelog

## [0.2.0] - 2026-12-02

### Added

- Row 1 as blocks joined by powerline separators (`piPrism.style: "blocks"`, the default), tinted from the theme except the model block, which sits on a fixed slate (`#283447`; `#d0d8e5` under light themes) and anchors the row. Rows 2 and 3 start one cell in, so every icon lines up with the model's. `"plain"` keeps text-only rows flush left; `ascii` icons are always plain.
- The model's highest supported thinking level is drawn as a bold rainbow. `xhigh` and `max` count only when the model maps them, like pi's own level picker.
- A git branch icon.
- CI: type-check and tests on Node 22 and 24.

### Changed

- Model icon `nf-oct-cpu` replaces `fa-venus` (a wrong code point); the session-tokens icon `nf-md-sigma` replaces `md-format_text`.
- Row 2 always lists running tools; only finished groups fold into `+N`.
- The `/prism` card shows the row style and says "any key to close".

### Fixed

- Models without reasoning no longer show `(off)`.
- The context bar shows one filled cell for any non-zero usage.
- Zero-width segments no longer leave stray separators.
- A failing host read degrades the footer to one line instead of throwing on every frame.
- Tool and model names are stripped of bidi overrides and zero-width characters.
- `/prism` card lines truncate instead of breaking the frame.

### Internal

- Icons are written as named code points with a range test, so they are reviewable on GitHub.
- The test theme mirrors pi's (`fg()` closes with SGR 39), and an integration test renders row 1 under pi's real themes.
- The event wiring is under test: timers are injectable and a fake `ExtensionAPI` drives a run end to end.
- Drop priorities live in one table; every setting is covered by a validation test; the version is checked against `package.json`.
- `package.json` now lists the published files; p95 is cached between renders.

## [0.1.0] - 2026-12-01

- Initial release: three-row footer (identity / tools / runtime), ten-tier tps meter with live gauge and sparkline, `/prism` info card, scalar settings under `piPrism`.
