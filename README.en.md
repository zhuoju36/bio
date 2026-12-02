# BiO —— Building in One

> An AI-driven, **composable plugin-based engineering design platform**.
> The core provides only the runtime, shared contracts, and coordination layer; each discipline supplies its own models and capabilities via hot-pluggable plugins, using BIM (IFC) strictly as an exchange view.

[中文](README.md) | **English**

[![npm](https://img.shields.io/npm/v/@building-in-one/bio?color=cb3837&label=npm)](https://www.npmjs.com/package/@building-in-one/bio)
[![status](https://img.shields.io/badge/status-v0.2%20alpha-orange)]()
[![license](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D24%20LTS-brightgreen)]()
[![ai-tools](https://img.shields.io/badge/AI%20tools-266%20registered-informational)](docs/ai-tools/index.md)
[![coverage](https://img.shields.io/badge/coverage-90.3%25-yellowgreen)](docs/coverage.md)

---

> ⚠️ **Engineering Disclaimer: Design-aid software only — NOT certified for permit review, engineering stamp/sign-off, or as-built acceptance.**
> Structural calculations, code checks, AI outputs, and exported files **must be independently verified by a licensed professional engineer**. Provided "as is" without warranty of any kind; AI may hallucinate or err, and high-risk actions remain gated behind deterministic checks and explicit human triggers.
> Full text: **[DISCLAIMER.md](DISCLAIMER.md)** ([English summary](DISCLAIMER.md#english-summary-non-binding)).

---

## Overview

**BiO (Building in One)** brings open-source collaboration, modern web UI engineering, and a first-class AI harness to AEC and engineering design tools:

- **AI-Native with Hard Engineering Boundaries**: AI operates as a first-class caller over **266 registered tools (16 manual topics)** and discipline-scoped rule packs. Document writes are audited against the real undo stack (`+1` per call), protected by `read` / `write` / `reject` policies, KV-Cache `tail` prefix freezing, `<untrusted_context>` isolation, safe Markdown rendering, `/compact` semantic summarization, `/plan` 3-role DAG review, and one-click turn-level compound undo.
- **Human-AI Collaborative Editing**: Direct manipulation via 3D viewport tools, snaps, Gumball, and desktop-grade inspectors stays fast for fine edits. Both UI commands and AI writes share the same `Ctrl+Z` / `Ctrl+Y` command history.
- **Composable Plugin Architecture**: Built on **Cordis** and the strict unidirectional `@building-in-one/bio-sdk` boundary (`sdk → host → core`). Hot-swap workbenches between 2D Drafting, 3D Modeling, Architectural Scheme, and Structural Design without modifying platform core.
- **Deterministic Numerical Discipline**: Finite element analysis (`femrs` Rust/WASM) and geometry kernels (OCCT WASM / optional native sidecar, Manifold, libfive) are verified against analytical solutions and independent paths. Missing inputs or unsupported capabilities fail explicitly — never silent zeros.
- **Modern Workbench UX**: Powered by `@building-in-one/bio-ui` primitives and patterns (`DialogShell`, `Tree`, `Table`, `CommandDock`, `PropertyInspector`), with dark/light themes, dockable 3-pane layout, wireframe/solid displays, and virtualized inspection.

---

## Current Status

**v0.2 alpha.** Structural modeling/FEA, steel & concrete code design checks with 3D D/C contours, 2D DXF drafting, 3D NURBS/B-Rep/Mesh/SDF modeling, and the AI assistant harness run end-to-end with headless Chromium acceptance suites; P3 (IFC exchange) and P4 (spatial coordination checkers) are planned next.

| Phase | Scope | Status |
|---|---|---|
| **P0** | Monorepo skeleton & zero-dep contracts (identity, spatial, model, coordination, profiles, events, manifests) | ✅ |
| **P1** | Cordis host adapter, plugin loader/hot-reload, event bridge, and SDK boundary | ✅ |
| **P2 / P2.5** | Structural model derivation/undo, `femrs` WASM solver, 3D UI, and linear/nonlinear staged construction | ✅ |
| **P3** | IFC exchange framework: profiles, IDS declarations, projectors, and CI validation | ⬜ |
| **P4** | Coordination layer: spatial index and cross-discipline consistency checkers | ⬜ |
| **P5** | Drawing production, AI calculation reports & E2E workflows | 🟡 Partial (AI workbench, KV-Cache harness, safe Markdown & compound undo landed; report drafting ongoing) |
| **P6–P10+** | DXF / `.s2k` / `.3dm` / glTF / STEP exchange, steel & concrete design plugins (3D D/C contours), 3D CAD (OCCT WASM + native sidecar), `bio-ui` primitives & patterns, 266 AI tools | ✅ Delivered (see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) & [`docs/ui-mockups/real/`](docs/ui-mockups/real/)) |

### Delivered Capabilities

| Area | Highlights |
|---|---|
| **Structural Modeling & FEA** | Linear static, gravity, modal, buckling, time-history, geometric nonlinear, arc-length, P-Δ, and linear/nonlinear staged construction; truss, frame (with tapered sections), shell, cable, and solid elements; response spectrum library, unit switching, analytical span moment/shear diagrams, and gzip-backed result persistence |
| **Code Design Plugins** | **Steel Design** (`bio-plugin-steel-design`, GB 50017 / JGJ 99) and **Concrete Design** (`bio-plugin-concrete-design`, GB 50010 / GB 55008 / GB/T 50011 / JGJ 3): preferences, design groups, member overrides, 3D D/C utilization contours, and CSV/Markdown/HTML reports |
| **2D Drafting** | `bio-draft` + `bio-plugin-cad` + `draft-rs` (WASM): curves, circles, arcs, polylines, hatches, Osnap, intersection splitting, window/crossing selection, inline layer editing, dockable `CommandDock`, DXF round-trip |
| **3D CAD / Mesh / SDF** | `bio-geo` / `bio-geo-model` + OCCT WASM (+ optional native OCCT 7.9.1 sidecar): NURBS surfaces, B-Rep polysurface split/extract/offset/shell/rebuild/blend/match/untrim, Gumball, `manifold-3d` mesh booleans & QuadRemesh, `libfive` SDF modeling, `STEP/IGES/BREP/.3dm/glTF` exchange |
| **AI Assistant & Harness** | **266 tools across 16 manual topics**; profile-scoped rule packs; DeepSeek & Kimi streaming adapters; KV-Cache `tail` ordering; `<untrusted_context>` injection fencing; undo-depth auditing & turn-level compound undo; safe Markdown renderer & `/compact` semantic compression |
| **Workbench UI Kit** | `@building-in-one/bio-ui`: design tokens, dark/light theme service, dockable shell, `DialogShell`, `Tree`, `Table` (resizable/toggleable/multi-level columns), `CommandDock`, and `PropertyInspector` |

### Recent Verification Milestones

| Milestone | Highlights | Result |
|---|---|---|
| [P332](docs/ui-mockups/real/p332-acceptance.mjs) | Safe Markdown renderer in AI bubbles (zero `innerHTML`, fenced code blocks, link sanitization, streaming updates) | 64/64 (0 pageerror) |
| [P331](docs/p331-result-color-3d-cloud.md) | 3D D/C utilization contours for steel & concrete design with result-view switching & stale detection | 80/80 (`p331-acceptance.mjs`) |
| [P328–P330](docs/ui-mockups/real/p329-acceptance.mjs) | Rich `CommandDock` completion & CAD3D migration, `Table` column resize/visibility/multi-headers, editable `PropertyInspector` | 84/84 · 75/75 · 84/84 |
| [P327](docs/p327-concrete-design.md) | Standalone concrete design plugin (`bio-plugin-concrete-design`) | 121/121 |
| [P318–P319](docs/design-system-p319-patterns.md) | Unified `DialogShell` primitives and 4 core UI patterns (`Tree` / `Table` / `CommandDock` / `PropertyInspector`) | 50/50 · 60/60 |
| [P315](docs/ui-mockups/real/p315-acceptance.mjs) | Response spectra CRUD, live display-unit switching (`inputHash` invariant), category visibility, and 266-tool AI manual sync | 72/72 |
| [P296](docs/p296-steel-design.md) | Standalone steel design plugin (`bio-plugin-steel-design`) with GB 50017 checks, 3D D/C contours & reports | 111/111 |

> See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/ui-mockups/real/`](docs/ui-mockups/real/) for detailed delivery specs and Chromium verification logs.

---

## Quick Start

### Try in One Command (Recommended, Node.js ≥ 24 LTS)

Published on npm ([`@building-in-one/bio`](https://www.npmjs.com/package/@building-in-one/bio)) — launch the local workbench without cloning the repo:

```bash
# Try immediately with npx (defaults to 3D modeling suite)
npx @building-in-one/bio

# Launch a specific discipline suite: structural | cad | arch | modeling
npx @building-in-one/bio --profile structural
```

Or install globally for daily use and external plugin management:

```bash
npm install -g @building-in-one/bio

bio --profile structural          # Start structural workbench → http://127.0.0.1:5199
bio plugin list                   # List installed external user plugins
bio plugin install <npm-package>  # Install an external plugin
```

> Companion Rust/WASM engines are also published on npm as [`@building-in-one/fem-wasm`](https://www.npmjs.com/package/@building-in-one/fem-wasm) and [`@building-in-one/draft-wasm`](https://www.npmjs.com/package/@building-in-one/draft-wasm).

### Develop from Source

- **Node.js ≥ 24 LTS**
- **pnpm ≥ 11** (`pnpm-workspace.yaml`)

```bash
git clone https://github.com/zhuoju36/bio.git && cd bio
pnpm install

pnpm run build          # Build all TypeScript packages & demo server bundle
pnpm run typecheck      # Strict tsc + brand/wording/token/packaging checks
pnpm test               # Run all unit tests (contracts + host + AI + struct + CAD + UI)
pnpm run check:ai-tools # Validate AI tool manual parity (266 tools / 16 topics)
pnpm run check:legal    # Verify dual-license, NOTICE, DISCLAIMER & publish boundaries
```

### Launch Workbench from Source

```bash
pnpm run demo:plugin    # Minimal SDK plugin example
pnpm run demo:web       # Start interactive web workbench → http://127.0.0.1:5199

# Or launch via CLI (defaults to 3D modeling; supports --profile structural|cad|arch|modeling)
node packages/bio-cli/dist/cli.js --profile structural
```

> Zero runtime dependencies in core contracts (`bio-core`, `bio-geo`, `bio-draft`, `bio-solid`, `bio-mesh`). Structural FEM WASM and 2D drafting WASM live in companion repositories [`fem-rs`](https://github.com/zhuoju36/fem-rs) and [`draft-rs`](https://github.com/zhuoju36/draft-rs).

---

## Repository Structure (37 Packages under `packages/`)

```text
bio/
├── LICENSE / LICENSE-MIT / LICENSE-APACHE  ← Dual license: MIT OR Apache-2.0
├── NOTICE / DISCLAIMER.md / THIRD_PARTY_LICENSES.md
├── SECURITY.md / PRIVACY.md / CONTRIBUTING.md / CODE_OF_CONDUCT.md
├── docs/                          ← Architecture, UI design spec, ADRs, AI manuals & verification logs
├── native/occt-sidecar/           ← Optional native OCCT 7.9.1 C++ sidecar (source only)
├── scripts/                       ← Brand, terminology, design-token, legal, AI manual & publish checks
├── examples/
│   ├── bio-example-hello-plugin/  ← Minimal @building-in-one/bio-sdk plugin example
│   └── bio-demo-web/              ← Interactive workbench host & local server (@building-in-one/bio-server)
└── packages/
    ├── Platform Core & Distribution
    │   ├── bio-core               ← @building-in-one/bio-core: pure shared contracts (zero deps)
    │   ├── bio-host               ← Cordis host adapter, manifest loader & lifecycle manager
    │   ├── bio-sdk                ← @building-in-one/bio-sdk: sole dependency surface for plugins
    │   ├── bio-bundle             ← Bundle manifest validator, base+addon composition & lockfile
    │   ├── bio-bundle-arch-scheme ← Official architectural scheme bundle manifest
    │   ├── bio-cli                ← @building-in-one/bio CLI launcher & graceful restart supervisor
    │   ├── bio-updater            ← Controlled update checker & snapshot rollback service
    │   ├── bio-settings           ← Schema-driven settings store with 3-tier merge
    │   ├── bio-i18n               ← Localization catalogs, safe formatters & missing-key audit
    │   └── bio-ui                 ← Workbench shell, design tokens, primitives & patterns
    ├── 2D, 3D Geometry & Physics Kernels
    │   ├── bio-draft              ← 2D drafting contracts & backend SPI
    │   ├── bio-geo                ← 3D ArchDocument v2 contracts, validation & geometry helpers
    │   ├── bio-geo-model          ← Geometry document store: atomic transactions & undo snapshots
    │   ├── bio-solid              ← 3D B-Rep SolidKernel SPI & OCCT WASM adapter
    │   ├── bio-occt-native        ← Native OCCT sidecar client, line protocol & kernel adapter
    │   ├── bio-mesh / bio-mesh-manifold ← Triangle mesh SPI, OBJ/STL/PLY IO & Manifold booleans
    │   ├── bio-sdf                ← libfive WASM implicit SDF tree & Dual Contouring mesher
    │   └── bio-3dm / bio-gltf     ← Rhino OpenNURBS (.3dm) & glTF/GLB exchange
    ├── Structural Modeling & Solvers
    │   ├── bio-struct-analysis    ← Analysis IR contracts, cross-sections & element registry
    │   ├── bio-struct-model       ← Structural engineering model, derivation, dependency graph & undo
    │   ├── bio-struct-from-draft  ← 2D drafting → structural member extractor
    │   ├── bio-struct-orchestrator← Case dependency graph execution & staged orchestration
    │   └── bio-struct-solver-femrs← femrs Rust/WASM solver adapter with provenance tracking
    └── Discipline & Feature Plugins
        ├── bio-plugin-cad / bio-plugin-cad3d       ← 2D CAD & 3D CAD viewport/command plugins
        ├── bio-plugin-struct / workbench / tools   ← Structural 3D viewport, panels & AI tools
        ├── bio-plugin-struct-multistory            ← Storey grouping & inter-storey drift checks
        ├── bio-plugin-steel-design / concrete-design ← Steel & concrete code checks + 3D D/C contours
        ├── bio-plugin-library-cn / norm-cn         ← Material/section libraries & code check rules
        ├── bio-plugin-files                        ← Read-only workspace directory explorer
        └── bio-plugin-ai                           ← Native AI assistant (266 tools, rules, KV-Cache harness)
```

Dependencies remain strictly unidirectional (`sdk → host → core` and `struct-analysis → core`), keeping `bio-plugin-ai` cleanly decoupled as a contract consumer.

---

## Architecture Principles

Every principle carries an explicit rejection rule — a principle that cannot reject a design is merely a slogan:

1. **Composition over Unification** — Reject a single universal domain model trying to serve every discipline.
2. **Share Services, Not Models** — Unify identity, spatial placement, units, and materials; keep discipline semantics independent.
3. **Exchange Views, Not Truth** — IFC and display meshes are regenerable projections, not the source of truth.
4. **Contracts over Implementations** — Commit to stable interfaces and semantics rather than binding callers to a specific library.
5. **Determinism over Heuristics** — Every engineering number in reports or design checks must come from deterministic solvers with `inputHash` provenance.
6. **Explicit Failure over Silent Degradation** — Surface missing data, version mismatches, or unsupported kernel features explicitly rather than falling back silently to zeros.

---

## Companion Projects

- [`fem-rs`](https://github.com/zhuoju36/fem-rs) — Rust structural finite element solver compiled to WASM/TS
- [`draft-rs`](https://github.com/zhuoju36/draft-rs) — Rust 2D DXF/DWG I/O and geometry kernel compiled to WASM
- [`bio-site`](https://github.com/zhuoju36/bio-site) — Official website and bilingual documentation site for BiO

---

## License & Legal Governance

**BiO** is dual-licensed under **MIT OR Apache-2.0** (`MIT OR Apache-2.0`); choose either license:

| File | Purpose |
|---|---|
| [LICENSE](LICENSE) | Dual-license terms & MIT full text |
| [LICENSE-MIT](LICENSE-MIT) | Verbatim MIT copy |
| [LICENSE-APACHE](LICENSE-APACHE) | Verbatim Apache License 2.0 text |
| [NOTICE](NOTICE) | Copyright holders, third-party notices, standards & trademark statements |

Choose **MIT** (preserve copyright & permission notice) or **Apache-2.0** (include full license, preserve `NOTICE` attributions, and mark modified files). Neither grants any warranty (see [DISCLAIMER.md](DISCLAIMER.md)).

Third-party obligations (including **LGPL-2.1** OCCT / opencascade.js wasm, Apache-2.0 `manifold-3d`, and MIT `three` / `rhino3dm` / `meshoptimizer` / `cordis`) are documented in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md), with contributor DCO & release policies in [docs/legal/license-decision.md](docs/legal/license-decision.md).

[`packages/bio-sdf`](packages/bio-sdf) bundles prebuilt libfive / Eigen (**MPL-2.0**) WASM and Boost headers (BSL-1.0); source retrieval, single-thread patches, SHA-256 digests, and rebuild instructions live in [THIRD_PARTY_LICENSES.md §8](THIRD_PARTY_LICENSES.md) and [`packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md`](packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md). This repository contains **no verbatim building code standards** (see [docs/legal/standards-data.md](docs/legal/standards-data.md)).

Additional governance docs: [DISCLAIMER.md](DISCLAIMER.md), [PRIVACY.md](PRIVACY.md) (local-first, zero telemetry), [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md) (DCO required), and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

> Legal check: `pnpm run check:legal` (`node scripts/check-legal.mjs`)
