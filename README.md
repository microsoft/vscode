# Javenly Velocity

<p align="center">
  <img alt="Javenly Velocity Logo" src="VELOCITY%20LOGO.png" width="160">
</p>

**Javenly Velocity** is a modern, fast, extensible code editor built on Code - OSS and licensed under the [MIT License](LICENSE.txt).

## Getting Started

### Prerequisites

- **Node.js** matching the version in [.nvmrc](.nvmrc)
- **pnpm** matching `packageManager` in [package.json](package.json)
- **Python 3** and platform C/C++ build tools (on Windows: Visual Studio Build Tools with ARM64/x64 Spectre-mitigated MSVC libraries)

### Build & Run

```bash
pnpm install
pnpm run compile
```

Launch in development mode:

- **Windows:** `.\scripts\code.bat`
- **macOS / Linux:** `./scripts/code.sh`

## Issues & Feedback

* [Report bugs and feature requests](https://github.com/javenly/velocity/issues/new)

## Bundled Extensions

Javenly Velocity includes a set of built-in extensions located in the [extensions](extensions) folder, including grammars, snippets, and language features.

## License

Licensed under the [MIT License](LICENSE.txt).
