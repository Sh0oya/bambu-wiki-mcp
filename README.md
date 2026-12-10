# Bambu Lab MCP Server

[![CI](https://github.com/Sh0oya/bambu-lab-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/Sh0oya/bambu-lab-mcp/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/bambu-lab-mcp.svg)](https://www.npmjs.com/package/bambu-lab-mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 18+](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)
[![GitHub stars](https://img.shields.io/github/stars/Sh0oya/bambu-lab-mcp?style=social)](https://github.com/Sh0oya/bambu-lab-mcp)

**Ask Claude, Cursor or any other AI assistant about your Bambu Lab printer.** `bambu-lab-mcp` is an open-source
[MCP](https://modelcontextprotocol.io) server that reads the official [Bambu Lab Wiki](https://wiki.bambulab.com) and
your own Bambu Studio presets, projects and AMS setup, so the answer fits your settings and links to its source.

![Asking why PETG is stringing on an A1: the assistant finds that the preset prints 15 °C hotter than the one it is based on, then confirms the cause in the Bambu Lab Wiki](https://raw.githubusercontent.com/Sh0oya/bambu-lab-mcp/main/assets/demo.gif)

<sub>A demo preset with real tool results.</sub>

In Claude Code, one command installs it:

```bash
claude mcp add --scope user bambu-lab -- npx -y bambu-lab-mcp
```

[![Install in Cursor](https://img.shields.io/badge/Install_in-Cursor-000000?style=for-the-badge)](https://cursor.com/en/install-mcp?name=bambu-lab&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImJhbWJ1LWxhYi1tY3AiXX0%3D)
[![Install in VS Code](https://img.shields.io/badge/Install_in-VS_Code-0098FF?style=for-the-badge)](https://insiders.vscode.dev/redirect/mcp/install?name=bambu-lab&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22bambu-lab-mcp%22%5D%7D)

It is free, read-only, and needs no account, API key or printer connection. For Claude Desktop and other apps, see
[Install](#install). This is an unofficial project, not affiliated with Bambu Lab.

## What can you ask?

| You ask | The assistant reads |
| --- | --- |
| "My PETG is stringing. Is it my profile?" | Your preset next to the one it is based on, and the wiki's stringing guide |
| "What does HMS 0300-0100-0001-0001 mean?" | The error message for each printer model, and the wiki |
| "Which settings did I change in this project?" | The `.3mf` file, compared with the default presets |
| "How long will plate 2 take, and how much filament?" | The slicing result saved in the project |
| "What is loaded in my AMS?" | The slots as Bambu Studio last synced them |
| "Which filaments work in the P3C with a 0.2 mm nozzle?" | The wiki's compatibility table |
| "Comment désobstruer la buse de mon A1 mini ?" | The wiki, in any language it is published in |

## Install

You need [Node.js](https://nodejs.org) 18 or later. Without Bambu Studio on the computer, the wiki tools still work.

<details open>
<summary><b>Claude Desktop</b></summary>

Open Settings > Developer > Edit Config, add the server to `claude_desktop_config.json`, then restart Claude Desktop.

```json
{
  "mcpServers": {
    "bambu-lab": {
      "command": "npx",
      "args": ["-y", "bambu-lab-mcp"]
    }
  }
}
```

On Windows, if Claude Desktop cannot start `npx`, use `"command": "cmd"` with
`"args": ["/c", "npx", "-y", "bambu-lab-mcp"]`.

</details>

<details>
<summary><b>Claude Code</b></summary>

```bash
claude mcp add --scope user bambu-lab -- npx -y bambu-lab-mcp
```

`claude mcp get bambu-lab` should then show `Connected`.

</details>

<details>
<summary><b>Cursor</b></summary>

[Install with one click](https://cursor.com/en/install-mcp?name=bambu-lab&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImJhbWJ1LWxhYi1tY3AiXX0%3D), or add the Claude Desktop block above to `~/.cursor/mcp.json`.

</details>

<details>
<summary><b>VS Code (GitHub Copilot)</b></summary>

[Install with one click](https://insiders.vscode.dev/redirect/mcp/install?name=bambu-lab&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22bambu-lab-mcp%22%5D%7D), or add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "bambu-lab": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "bambu-lab-mcp"]
    }
  }
}
```

</details>

<details>
<summary><b>Any other MCP client, or from a clone</b></summary>

Run `npx -y bambu-lab-mcp` as a stdio server. The [official MCP Registry](https://registry.modelcontextprotocol.io)
lists it as `io.github.Sh0oya/bambu-lab-mcp`. Or clone the repository:

```bash
git clone https://github.com/Sh0oya/bambu-lab-mcp.git
cd bambu-lab-mcp
npm install
```

Then point your client at `node /absolute/path/to/bambu-lab-mcp/server.mjs`.

</details>

This project used to be called `bambu-wiki-mcp`. The npm package of that name only has the two wiki tools.

## Tools

| Tool | What it returns |
| --- | --- |
| `search_bambu_wiki` | The best matching wiki articles, in any language of the wiki. HMS codes work in every format |
| `read_bambu_wiki_page` | An article as Markdown, whole or one section at a time |
| `get_bambu_studio_setup` | Your printers, nozzles, AMS slots, flow-rate calibrations, selected presets and recent projects |
| `list_bambu_presets` | Your filament, process and printer presets, or a search in Bambu Studio's built-in ones |
| `read_bambu_preset` | A preset's settings, and your changes side by side with the preset it is based on |
| `list_bambu_projects` | Your recent `.3mf` projects, or those of a folder |
| `read_bambu_project` | A project's plates, objects, presets and changed settings, plus print time and filament once sliced |
| `lookup_bambu_error_code` | The message of an HMS or print error code for each printer model, offline |

The tools are annotated as read-only, so assistants that support it can run them without asking each time.

## What leaves your computer?

- **The server contacts one website**, `wiki.bambulab.com`, and sends it your search keywords and the pages to read.
  There is no telemetry.
- **It never writes a file and never connects to a printer.**
- **It hides** your printer's LAN access code, saved print-server passwords and most of the serial number.
- Your assistant sees what the tools return, including preset and folder names, as it sees anything you type in the chat.

## How does it compare with other Bambu Lab MCP servers?

Several good servers control the printer itself. This one explains what to do, from the documentation and your own
settings, and works well next to them.

| Project | What it does (from its own description, December 2026) | Works on |
| --- | --- | --- |
| **bambu-lab-mcp** (this one) | Reads the Bambu Lab Wiki and your Bambu Studio presets and projects | Documentation and settings |
| [griches/bambu-mcp](https://github.com/griches/bambu-mcp) | Controls printers: multi-printer fleets, print control, files, AMS, camera | Your printers |
| [schwarztim/bambu-mcp](https://github.com/schwarztim/bambu-mcp) | MQTT control, FTP upload, camera, AMS | Your printers |
| [danielefinocchiaro/unofficial-bambu-mcp](https://github.com/danielefinocchiaro/unofficial-bambu-mcp) | Builds, edits, slices and previews Bambu Studio projects | `.3mf` files |
| [subhashdasyam/bambustudio-mcp](https://github.com/subhashdasyam/bambustudio-mcp) | Inspects geometry, configures saved projects, compares slices | `.3mf` files |

## FAQ

### Which Bambu Lab printers does it support?

All of them. The wiki tools cover every printer and accessory documented on the Bambu Lab Wiki, including the X1, P1,
P2S, A1, A1 mini, A2L, H2D, H2S, H2C and X2D series and every AMS. The Bambu Studio tools read whatever printers you
set up there.

### Can it start a print or change my settings?

No. It only reads. To control a printer from an AI assistant, use one of the printer servers in the table above.

### How do I look up an HMS error code with Claude?

Ask in any format, for example "What does HMS_0300_0100_0001_0001 mean?". The assistant gets the message your
printer shows, then looks for a fix on the wiki. Many HMS pages there only repeat the message, so it may also read a
troubleshooting guide. The offline lookup needs a printer to have been connected to Bambu Studio once.

### Why not let the assistant browse the wiki by itself?

It can, but a wiki page is mostly layout: the A1 mini unclogging guide is 113 KB of HTML for about 8 KB of text. The
server returns only the text, uses the wiki's own search, and understands HMS codes.

### Does it work with OrcaSlicer?

Not yet: the Studio tools read Bambu Studio's folder only. Pull requests are welcome.

### Where does it look for my Bambu Studio data?

In `%APPDATA%\BambuStudio` on Windows, `~/Library/Application Support/BambuStudio` on macOS, and `~/.config/BambuStudio`
or the Flatpak folder on Linux. Set `BAMBU_STUDIO_DIR` to use another folder.

Real installations have only been tried on Windows so far, so reports from macOS and Linux are very welcome.

### Is this an official Bambu Lab tool?

No. It is an independent open-source project, not affiliated with or endorsed by Bambu Lab.

## Contributing

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

If it saved you a print, [a star on GitHub](https://github.com/Sh0oya/bambu-lab-mcp) helps other Bambu Lab owners find it.

## License

[MIT](LICENSE) © 2026 Sh0oya

Bambu Lab, Bambu Studio and Bambu Handy are trademarks of their owner, and the wiki content belongs to Bambu Lab.
