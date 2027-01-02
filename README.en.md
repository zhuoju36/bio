# BiO —— AI-Driven, Open-Source Composable Engineering Design Platform

> **Break down closed silos — let AI truly plug into engineering design** — built on Cordis, composing **3D NURBS/B-Rep modeling, 2D CAD drafting, Rust/WASM structural FEA, and a 341-tool native AI assistant** into one hot-pluggable workbench. Building in One gives every engineering professional their own dedicated AI partner.

[中文](README.md) | **English** · [Official Website](https://building-in-one.com/en/) · [User Guide](https://building-in-one.com/en/guide/getting-started) · [Plugin Marketplace](https://building-in-one.com/en/plugins)

[![npm](https://img.shields.io/npm/v/@building-in-one/bio?color=cb3837&label=npm)](https://www.npmjs.com/package/@building-in-one/bio)
[![license](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D24%20LTS-brightgreen)]()
[![ai-tools](https://img.shields.io/badge/AI%20tools-341%20registered-informational)](docs/ai-tools/index.md)
[![coverage](https://img.shields.io/badge/coverage-90.3%25-yellowgreen)](docs/coverage.md)

<p align="center">
  <img src="https://raw.githubusercontent.com/zhuoju36/bio/main/docs/images/readme/struct-workbench.png" alt="BiO Structural Engineering Workbench" width="100%" />
</p>

---

## ⚡ Try in 10 Seconds (Node.js ≥ 24 LTS)

No repo cloning or complex build setup — launch the full local workbench in one command:

```bash
# Try immediately via npx (defaults to 3D modeling workbench, opens browser automatically)
npx @building-in-one/bio

# Choose a workbench Profile: struct | cad-only | arch-scheme | modeling (default)
npx @building-in-one/bio --profile struct
```

Or install globally for daily use and external plugin management:

```bash
npm install -g @building-in-one/bio

bio --profile struct              # Start local workbench → http://127.0.0.1:5199
bio plugin list                   # List installed external user plugins
bio plugin install <npm-package>  # Install an external plugin from npm
```

> ⚠️ **Engineering Disclaimer**: Design-aid software only — **NOT certified for permit review, engineering sign-off, or as-built acceptance**. All calculations, code checks, and AI outputs must be independently verified by a licensed engineer (see **[DISCLAIMER.md](DISCLAIMER.md)**).

---

## Why BiO?

| Dimension | Traditional AEC Software | BiO (Building in One) |
|---|---|---|
| **License & Ecosystem** | Proprietary, expensive seats, closed APIs | **MIT OR Apache-2.0** dual-licensed open source on npm |
| **Multi-Workflow** | Different specialty tools with brittle file hand-offs | **Composable plugin architecture** (Cordis + `bio-sdk`), hot-swappable per workflow, fast workbench switching |
| **AI Integration** | Bolted-on chat sidebar, hallucination-prone | **341 registered tools** sharing the exact same `Ctrl+Z` undo stack + one-click turn undo |
| **Trust & Reliability** | Black-box solvers or ad-hoc scripts | **100% open source** — audit or modify the source whenever you need to |
| **Delivery & Updates** | Multi-GB platform-locked installers | **10-second `npx` launch**, cross-platform web workbench, self-update & snapshot rollback |

---

## Official Workbench Profiles

<table>
  <tr>
    <td width="50%">
      <img src="https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/images/draft-viewport.png" alt="2D Drafting Workbench" />
      <br /><strong>2D Drafting (<code>--profile cad-only</code>)</strong><br />
      Powered by <code>draft-rs</code> WASM: Osnap, inline layer editing, dockable <code>CommandDock</code>, DXF round-trip, and structural member extraction.
    </td>
    <td width="50%">
      <img src="https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/images/profile-modeling.png" alt="3D Modeling Workbench" />
      <br /><strong>3D Modeling (<code>--profile modeling</code>)</strong><br />
      NURBS surfaces, B-Rep solids (OCCT WASM + optional native sidecar), Manifold mesh booleans, libfive SDF, with <code>STEP / .3dm / glTF</code> exchange.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/images/profile-arch-scheme.png" alt="Architectural Scheme Workbench" />
      <br /><strong>Architectural Scheme (<code>--profile arch-scheme</code>)</strong><br />
      Lightweight conceptual design workbench uniting massing geometry, spatial inspection, and conversational AI assistance.
    </td>
    <td width="50%">
      <img src="https://raw.githubusercontent.com/zhuoju36/bio/main/docs/images/readme/struct-rsa-envelope.png" alt="Structural Design Workbench: response spectrum and envelope" />
      <br /><strong>Structural Design (<code>--profile struct</code>)</strong><br />
      Static, modal, buckling, response-spectrum/envelope, time-history, and nonlinear staged FEA (<code>fem-rs</code>), plus GB 50017 steel &amp; GB 50010 concrete 3D D/C contours.
    </td>
  </tr>
</table>

---

## Core Capabilities

| Area | Highlights |
|---|---|
| **Native AI Assistant** | **341 tools across 23 manual topics**; profile-scoped rule packs; DeepSeek / Kimi streaming; KV-Cache prefix freezing, `<untrusted_context>` fencing, `/compact` summarization, `/plan` review & one-click turn undo |
| **Plugins & Self-Update** | Built-in version checks, one-click upgrade & snapshot rollback, external user plugin install/update/remove, `bio plugin` CLI & on-demand catalog discovery UI |
| **2D CAD Drafting** | `bio-draft` + `draft-rs` (WASM): curves, circles, arcs, polylines, hatches, Osnap, intersection splitting, window/crossing selection, inline layers, DXF I/O |
| **3D CAD / Mesh / SDF** | OCCT WASM (+ optional native OCCT 7.9.1 sidecar), NURBS/B-Rep booleans, shell/blend/offset, Gumball, `manifold-3d` booleans & QuadRemesh, `libfive` SDF, `STEP / IGES / .3dm / glTF` exchange |
| **3D Viewports** | CAD3D / structural / BIM share a user-level background color setting (default/custom, presets, picker, hex, live apply); light backgrounds automatically switch legend and HUD contrast while grid/axes keep their colors; stored locally, not in project documents; current viewport PNG screenshot (legend/overlays included; see [docs](docs/viewport-screenshot.md)) |
| **Structural Modeling & FEA** | Linear static, gravity, modal, buckling, response spectra, time-history, geometric nonlinear, arc-length, P-Δ, linear/nonlinear staged construction; truss/frame (incl. tapered)/shell/cable/solid elements; live unit switching, analytical force diagrams & result persistence |
| **Structural Code Design Plugins** | **Steel** (`bio-plugin-steel-design`, GB 50017 / JGJ 99), **Concrete** (`bio-plugin-concrete-design`, GB 50010 / GB 55008 / GB/T 50011 / JGJ 3), **Aluminum** (`bio-plugin-aluminum-design`, GB 50429), and **Timber** (`bio-plugin-timber-design`, GB 50005): design groups, member overrides, 3D D/C utilization contours, and CSV/Markdown/HTML reports |

---

## Architecture at a Glance

Dependencies stay strictly unidirectional (`sdk → host → core`), keeping AI and discipline plugins cleanly decoupled:

```mermaid
flowchart TB
  UI["Workbench UI (@building-in-one/bio-ui)"] --> Host
  AI["Native AI Copilot (341 Tools · Undo Audit)"] --> SDK
  Plugins["Discipline & External Plugins (CAD / 3D / Struct / Steel / Concrete / Community)"] --> SDK["@building-in-one/bio-sdk"]
  SDK --> Host["Cordis Host & Runtime (bio-host · bio-settings · bio-updater)"]
  Host --> Core["Zero-Dep Contracts (bio-core · bio-geo · bio-draft · bio-struct-analysis)"]
  Plugins --> Kernels["Deterministic Kernels (fem-rs WASM · draft-rs WASM · OCCT · Manifold · libfive)"]
```

---

## Develop from Source

```bash
git clone https://github.com/zhuoju36/bio.git && cd bio
pnpm install            # Requires Node.js ≥ 24 LTS and pnpm ≥ 11

pnpm run build          # Build all TypeScript packages & demo server bundle
pnpm run typecheck      # Strict tsc + brand/wording/token/packaging checks
pnpm test               # Run all unit tests
pnpm run check:ai-tools # Validate AI tool manual parity (341 tools / 23 topics)
pnpm run check:legal    # Verify dual-license, NOTICE, DISCLAIMER & publish boundaries

pnpm run demo:web       # Start interactive web workbench → http://127.0.0.1:5199
```

<details>
<summary><strong>📦 Repository Structure (37 Packages under packages/)</strong></summary>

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
    │   ├── bio-bundle / bio-bundle-{cad,modeling,arch-scheme,struct,bim} ← Bundle validator, composition & official Base Bundles
    │   ├── bio-bundle-addon-*     ← Official Addon Bundles (optional capabilities extending a Base Bundle)
    │   ├── bio-cli                ← @building-in-one/bio CLI launcher, supervisor & plugin commands
    │   ├── bio-updater            ← Update checker, snapshot rollback & external plugin manager
    │   ├── bio-settings / bio-i18n / bio-ui ← 3-tier settings, localization & workbench UI kit
    ├── 2D, 3D Geometry & Physics Kernels
    │   ├── bio-draft              ← 2D drafting contracts & backend SPI
    │   ├── bio-geo / bio-geo-model← 3D ArchDocument v2 contracts & transactional geometry store
    │   ├── bio-solid / bio-occt-native ← B-Rep SolidKernel SPI, OCCT WASM & native sidecar
    │   ├── bio-mesh / bio-mesh-manifold ← Mesh IO & Manifold booleans
    │   ├── bio-sdf                ← libfive WASM implicit SDF & Dual Contouring mesher
    │   └── bio-3dm / bio-gltf     ← Rhino OpenNURBS (.3dm) & glTF/GLB exchange
    ├── Structural Modeling & Solvers
    │   ├── bio-struct-analysis / bio-struct-model ← Analysis IR, derivation & undo stack
    │   ├── bio-struct-from-draft  ← 2D drafting → structural member extractor
    │   ├── bio-struct-orchestrator← Case dependency orchestration (static / nonlinear / staged)
    │   └── bio-struct-solver-femrs← fem-rs Rust/WASM solver adapter with provenance tracking
    └── Discipline & Feature Plugins
        ├── bio-plugin-cad / bio-plugin-cad3d         ← 2D CAD & 3D CAD viewport plugins
        ├── bio-plugin-struct / workbench / tools     ← Structural 3D viewport, panels & AI tools
        ├── bio-plugin-struct-multistory              ← Storey grouping & inter-storey drift checks
        ├── bio-plugin-steel-design / concrete-design / aluminum-design / timber-design ← Steel, concrete, aluminum & timber code checks + 3D D/C contours
        ├── bio-plugin-library-cn / norm-cn           ← Material/section libraries & seismic checks
        ├── bio-plugin-files                          ← Read-only workspace directory explorer
        └── bio-plugin-ai                             ← Native AI assistant (341 tools & KV-Cache harness)
```

</details>

<details>
<summary><strong>🗺️ Roadmap & Verification Milestones (P0–P10+)</strong></summary>

| Phase | Scope | Status |
|---|---|---|
| **P0** | Monorepo skeleton & zero-dep contracts (identity, spatial, model, coordination, profiles, events) | ✅ |
| **P1** | Cordis host adapter, plugin loader/hot-reload, event bridge, and SDK boundary | ✅ |
| **P2 / P2.5** | Structural model derivation/undo, `femrs` WASM solver, 3D UI, linear/nonlinear staged construction | ✅ |
| **P3** | IFC exchange framework: profiles, IDS declarations, projectors, and CI validation | ⬜ |
| **P4** | Coordination layer: spatial index and cross-discipline consistency checkers | ⬜ |
| **P5** | Drawing production, AI calculation reports & E2E workflows | 🟡 In Progress |
| **P6–P10+** | DXF / `.s2k` / `.3dm` / glTF / STEP exchange, steel & concrete plugins, 3D CAD (OCCT WASM + sidecar), `bio-ui`, 341 AI tools, self-update & plugin ecosystem | ✅ Delivered |

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/ui-mockups/real/`](docs/ui-mockups/real/) for detailed delivery specs and Chromium verification logs.

</details>

---

## Companion Projects

- [`fem-rs`](https://github.com/zhuoju36/fem-rs) ([`@building-in-one/fem-wasm`](https://www.npmjs.com/package/@building-in-one/fem-wasm)) — Rust structural finite element solver compiled to WASM / Native
- [`draft-rs`](https://github.com/zhuoju36/draft-rs) ([`@building-in-one/draft-wasm`](https://www.npmjs.com/package/@building-in-one/draft-wasm)) — Rust 2D DXF/DWG I/O and geometry kernel compiled to WASM
- [`bio-site`](https://github.com/zhuoju36/bio-site) ([building-in-one.com](https://building-in-one.com/en/)) — Official website, bilingual documentation & static plugin catalog

---

## License & Legal Governance

**BiO** is dual-licensed under **MIT OR Apache-2.0** (`MIT OR Apache-2.0`); choose either license:

- [LICENSE](LICENSE) · [LICENSE-MIT](LICENSE-MIT) · [LICENSE-APACHE](LICENSE-APACHE) · [NOTICE](NOTICE) · [DISCLAIMER.md](DISCLAIMER.md) · [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)

Third-party obligations (including LGPL-2.1 OCCT / opencascade.js, Apache-2.0 `manifold-3d`, MPL-2.0 `libfive`, etc.) are documented in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) and [`packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md`](packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md). This repository contains no verbatim building code standards (see [docs/legal/standards-data.md](docs/legal/standards-data.md)).
