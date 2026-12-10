# Reading Room for VS Code

Zero-config doc browser for your codebase — now one click away, right from the status bar.

Reading Room shows _only_ the files you care about: every `.md`, `.txt`, image and PDF in your workspace in a clean tree-and-preview UI, plus a dashboard for agent instructions (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`…), skills, custom commands, and your repo's AI-authored commit share.

## Usage

- Click **Reading Room** in the status bar (bottom left), or run **Reading Room: Open** from the command palette.
- **Reading Room: Open Current File** deep-links straight to the document you have open.
- Right-click any markdown, text, image or PDF file in the Explorer → **Open in Reading Room**.
- **Reading Room: Stop Server** shuts the background server down. It also stops when you close the window.

The first open starts a local server for your workspace (loopback only, nothing leaves your machine); later opens reuse it. Reading Room opens in VS Code's Simple Browser by default — set `readingroom.openIn` to `externalBrowser` to use your system browser instead, which also enables phone sharing via QR code.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `readingroom.openIn` | `simpleBrowser` | `simpleBrowser` or `externalBrowser` |
| `readingroom.port` | `9345` | Preferred port; the next free port is used if it's taken |

## Notes

- The extension bundles the Reading Room server and runs it on VS Code's own runtime — no separate Node.js install needed.
- The file browser is read-only; your repo is never modified.

More: [github.com/saif71/readingroom](https://github.com/saif71/readingroom)
