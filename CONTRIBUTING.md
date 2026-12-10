# Contributing to Glossa

Thanks for helping make Glossa better. Bug reports, fixes, translations, plugins, documentation and test cases are all useful contributions.

Please also read [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [SECURITY.md](SECURITY.md). For vulnerability reports, do not open a public issue.

## Ways to contribute

| Contribution | Where to start |
|---|---|
| Report a bug or request a feature | Open a GitHub issue with reproduction steps, expected vs. actual behavior, version, platform and UI language |
| Fix the reader, library or settings | `apps/desktop/src/components/`, `packages/reader/`, `packages/text-flow/` |
| Work on knowledge, learning or the assistant | `packages/knowledge/`, `packages/learning/`, `packages/assistant/` and `apps/desktop/src/services/` |
| Change native storage, import or platform capabilities | `apps/desktop/src-tauri/`, `apps/desktop/platform-profiles.json` |
| Write or improve a plugin | [Plugin developer guide](docs/PLUGIN_DEVELOPER_GUIDE.md), [samples](extensions/plugins/hello-frame/README.md) |
| Translate the interface or add a language | [Internationalization guide](docs/INTERNATIONALIZATION.md) |
| Improve documentation | [Documentation index](docs/README.md) |

## Development setup

Node.js 24+ and Python 3 are required for the demo and checks. Rust 1.85+, Tauri system dependencies and platform SDKs are needed for a native build.

```bash
npm ci
npm run demo     # browser demo with a test library and mocked Tauri bridge
```

The demo runs at <http://127.0.0.1:4173> and needs no API key. For the real desktop app use `npm run dev`. See the [development guide](docs/DEVELOPMENT.md#1-环境与启动) for Android, packaging and the environment variables used by evaluations.

Two desktop checkouts running under the same operating-system account use the same application data directory. Use the browser demo or a separate test account to keep test data isolated.

## Before you open a pull request

Run all of these locally; there is no CI configured yet:

```bash
npm run check
npm run check:rust-format
npm run test:rust
```

`npm run check` covers repository version/link consistency, package boundaries, contrast, design tokens, formatting, typechecking, unit tests, tooling tests and browser regression checks. `npm run test:rust` runs the native tests and requires the Rust toolchain.

Useful targeted commands:

```bash
npm run test --workspaces --if-present
npm run check:repository
npm run check:boundaries
npm run test:ui
```

## Coding conventions

- Put tests in `src/**/*.test.ts` next to the code; they are discovered automatically. Cover behavior, failure paths and races rather than implementation text.
- Keep pure computation in `packages/`, system capabilities in Rust/adapters, and pages focused on interaction. Import local packages only through their public exports; do not reach across package internals.
- Add a behavior-level UI mock for every new `invoke` call. Unknown or unsupported operations must be rejected explicitly, not swallowed as a generic success.
- Changing the plugin protocol means updating the owner file in `packages/plugin-api/`, its compatibility tests, the host implementation and the plugin guide together.
- Changing the database schema means covering both a fresh install and an upgrade, preserving user data, and updating the version baseline.
- Use the source language (Simplified Chinese) as the message key and add translations in `apps/desktop/src/lib/i18n/`. See the [internationalization guide](docs/INTERNATIONALIZATION.md).
- Format with `npm run format`. Do not reformat vendored upstream code.
- Update the relevant maintained document in the same change when you add a command, migration, permission, public interface or platform capability. Historical documents stay frozen.

## Commit and pull request notes

Describe what entry point changed, the visible behavior, data compatibility, the checks you actually ran and any platform you could not verify. Keep changes focused; if you are intentionally changing a public contract, say so explicitly and explain the migration path.

Application versions are set when preparing a release. Bug fixes and compatible improvements within an existing feature use the patch number. Use the [release versioning rules](docs/releases/README.md#版本号) when choosing a version.

Plugins that use only the public `plugin-api` boundary may be distributed under terms of your choice under the [AGPL section 7 exception](LICENSE-EXCEPTION). Glossa kernel modifications remain AGPL-3.0-only; third-party components and dictionary data are listed in [NOTICE](NOTICE).
