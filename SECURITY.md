# Security Policy

## Supported versions

| Version | Status | Security fixes |
|---|---|---|
| 0.1.x | Release candidate | Applied to the latest patch release |
| Earlier snapshots | Not supported | Please upgrade to the latest version |

The project has not published a stable `1.0` compatibility commitment yet. See [release notes](docs/releases/v0.1.3.md) for the current verification status.

## Reporting a vulnerability

**Do not open a public issue for a security vulnerability.** Instead:

1. Use GitHub's private vulnerability reporting for this repository if it is enabled, or contact the repository owner privately through GitHub.
2. Include the affected version, platform, a minimal reproduction, the impact you observed and any suggested fix.
3. Do not attach real books, API keys, credentials or private data.

We will acknowledge the report as soon as possible, work with you on a fix and coordinate disclosure. Please give us a reasonable opportunity to address the issue before public disclosure.

## Data handling notes

- Books and reading data are stored locally. Provider credentials use the desktop OS credential store or Android Keystore-backed storage.
- Reading works offline. When you use an online AI provider, translation and Q&A requests can include selected text, your question, and relevant context retrieved from books or notes. Desktop CLI tools follow their own data handling settings.
- Never commit API keys, signing material, real book corpora or model weights. Evaluation inputs and local configuration are documented under "仓外输入" in the [development guide](docs/DEVELOPMENT.md#仓外输入).
- Third-party plugins are independent modules. Review their permissions and origin before installing them; the sandbox and permission model are described in the [plugin architecture](docs/PLUGIN_ARCHITECTURE.md).
