# Bambu Lab Wiki MCP Server

[![npm](https://img.shields.io/npm/v/bambu-wiki-mcp.svg)](https://www.npmjs.com/package/bambu-wiki-mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 18+](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)
[![Model Context Protocol](https://img.shields.io/badge/MCP-server-8A2BE2.svg)](https://modelcontextprotocol.io)

**Bambu Lab Wiki MCP Server** (`bambu-wiki-mcp`) is an open-source [Model Context Protocol](https://modelcontextprotocol.io)
server that lets Claude, Cursor, VS Code and other AI assistants search and read the official
[Bambu Lab Wiki](https://wiki.bambulab.com). Ask about a clogged nozzle, an HMS error code or an AMS setup, and the
assistant answers from Bambu Lab's own guides, with links to the pages it used.

It only reads public pages: no Bambu Lab account, API key or printer connection is needed. This is an unofficial
project, not affiliated with Bambu Lab.

## What can you ask?

Once the server is connected, ask your assistant in plain language. For example:

- "My A1 mini nozzle is clogged. How do I clear it?"
- "What does HMS error 0300-0100-0001-0001 mean on my X1 Carbon?"
- "How do I connect several AMS units to my printer with the AMS Hub?"
- "How do I run the flow dynamics calibration in Bambu Studio?"
- "Which filaments does the P3C support with a 0.2 mm nozzle?"
- "Comment désobstruer la buse de mon A1 mini ?" (questions in other languages work too)

The assistant searches the wiki, reads the most relevant articles and cites them in its answer.

## Features

- **Searches the whole Bambu Lab Wiki**: troubleshooting, maintenance, manuals, HMS error codes, AMS, filaments,
  spare parts, Bambu Studio and Bambu Handy.
- **Every wiki language**: English by default (the most complete), plus French, German, Spanish, Chinese, Japanese
  and the other languages the wiki is published in.
- **HMS error codes in any format**: `0300-0100-0001-0001`, `0300_0100_0001_0001` or `HMS_0300_0100_0001_0001`
  all find the same page.
- **Clean Markdown instead of raw HTML**: steps, warnings, tables and links to related articles. The A1 mini
  unclogging guide weighs 113 KB as HTML and about 8 KB as Markdown, so the assistant reads more and spends fewer
  tokens.
- **One section at a time**: read a single part of an article by its heading ("Tools needed") or by a URL anchor
  (`#tools-needed`).
- **Long articles in parts**: 20,000 characters per call by default, with an `offset` to continue.
- **Read-only and private**: only your search keywords and the page paths are sent, to `wiki.bambulab.com`. No
  telemetry.

## Which printers are covered?

Every printer and accessory documented on the Bambu Lab Wiki, in every language the wiki offers. That includes the
X1, P1, P2S, A1, A1 mini, H2D, H2S and H2C series, the AMS, AMS lite, AMS 2 Pro and AMS HT, and Bambu Studio and
Bambu Handy. When Bambu Lab adds a printer to the wiki, the server finds its pages without any update.

## Quick start

You need [Node.js](https://nodejs.org) 18 or later. The server is published on npm as
[`bambu-wiki-mcp`](https://www.npmjs.com/package/bambu-wiki-mcp), so your assistant can start it with `npx`: there is
nothing to clone or install by hand.

### 1. Connect it to your AI assistant

**Claude Code**

```bash
claude mcp add --scope user bambu-wiki -- npx -y bambu-wiki-mcp
```

**Claude Desktop**: open Settings > Developer > Edit Config, add the server to `claude_desktop_config.json`, then
restart Claude Desktop.

```json
{
  "mcpServers": {
    "bambu-wiki": {
      "command": "npx",
      "args": ["-y", "bambu-wiki-mcp"]
    }
  }
}
```

On Windows, if Claude Desktop cannot start `npx`, use `"command": "cmd"` with
`"args": ["/c", "npx", "-y", "bambu-wiki-mcp"]`.

**Cursor**: add the same `mcpServers` block to `~/.cursor/mcp.json`.

**VS Code (GitHub Copilot)**: add this to `.vscode/mcp.json` in your workspace.

```json
{
  "servers": {
    "bambu-wiki": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "bambu-wiki-mcp"]
    }
  }
}
```

**Any other MCP client**: run `npx -y bambu-wiki-mcp` as a stdio server. The server is also listed in the
[official MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.Sh0oya/bambu-wiki-mcp`.

### 2. Or run it from a clone

```bash
git clone https://github.com/Sh0oya/bambu-wiki-mcp.git
cd bambu-wiki-mcp
npm install
```

Then point your client at `node /absolute/path/to/bambu-wiki-mcp/server.mjs` instead of `npx -y bambu-wiki-mcp`.

### 3. Check that it works

In Claude Code, `claude mcp get bambu-wiki` should show `Status: ✔ Connected`. Then ask your assistant a Bambu Lab
question: it should call `search_bambu_wiki` on its own.

## Tools

### `search_bambu_wiki`

Searches the wiki and returns the best matching articles with their title, summary, path and URL.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `query` | string | required | 2 to 5 keywords, e.g. `A1 mini nozzle clog` or an HMS code |
| `locale` | string | `en` | Wiki language (`en`, `fr`, `de`, `es`, `zh`...) or `all` |
| `limit` | number | `10` | Number of results, from 1 to 30 |

Example result for `A1 mini nozzle clog`:

```text
Top 2 of 970 matches for "A1 mini nozzle clog" (locale en), best first:

1. A1/A1 mini Nozzle/Hotend Unclogging Procedure
   path: a1-mini/troubleshooting/nozzle-clog  (locale en)
   https://wiki.bambulab.com/en/a1-mini/troubleshooting/nozzle-clog
   This guide shows a few examples of how to remove a clog on the A1/A1 mini nozzle/hotend.

2. Nozzle Wiper Replacement Guide - A1 mini
   path: a1-mini/maintenance/nozle-wiper-replacement  (locale en)
   https://wiki.bambulab.com/en/a1-mini/maintenance/nozle-wiper-replacement
   This guide shows how to replace the nozzle wiper attachments on the A1 mini
```

### `read_bambu_wiki_page`

Reads a wiki article as Markdown, from the path returned by the search or from a full `wiki.bambulab.com` URL.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `path` | string | required | Article path such as `a1-mini/troubleshooting/nozzle-clog`, or a full wiki URL |
| `locale` | string | `en` | Article language, ignored when the path or URL already contains one |
| `section` | string | none | Return only the part under this heading, by name or `#anchor` |
| `offset` | number | `0` | Where to continue a long article that was cut |
| `max_chars` | number | `20000` | Maximum characters returned, from 1,000 to 100,000 |
| `include_images` | boolean | `false` | Return image links instead of `[image]` placeholders |

Example result for the `Tools needed` section of the same guide:

```text
# A1/A1 mini Nozzle/Hotend Unclogging Procedure
URL: https://wiki.bambulab.com/en/a1-mini/troubleshooting/nozzle-clog
Last updated: 2026-12-07 · Tags: a1 mini, a1
Summary: This guide shows a few examples of how to remove a clog on the A1/A1 mini nozzle/hotend.
Section: Tools needed

### Tools needed

-   Unclogging Pin Tool
-   Plier
-   Oven glove
-   Filament

[image]
```

## Bambu Studio tools (local)

These tools read the Bambu Studio installation on your computer. They never write a file, never contact a printer,
and never return the printer's LAN access code or its full serial number.

| Tool | What it returns |
| --- | --- |
| `get_bambu_studio_setup` | Studio version, the printer, process and filaments currently selected, your printers and nozzles, the linked printer's AMS slots and flow-rate calibrations, and your recent projects |
| `list_bambu_presets` | Your filament, process and printer presets with their parent preset and number of changes, or a search in the built-in profiles (`source: "system"`) |
| `read_bambu_preset` | A preset's inheritance chain, your changes side by side with the parent's values, and its key or requested settings |
| `list_bambu_projects` | Recent projects, or the `.3mf` files of a folder, with printer, process, filaments and plates |
| `read_bambu_project` | A project's MakerWorld credits, saved presets, settings changed from the system presets, plates, objects, and for sliced projects the print time and filament used; plate previews on request |
| `lookup_bambu_error_code` | The message of an HMS or print error code for each printer model, from the HMS data Bambu Studio downloads, in any of its languages |

Bambu Studio's data folder is found automatically (`%APPDATA%\BambuStudio` on Windows, `~/Library/Application
Support/BambuStudio` on macOS, `~/.config/BambuStudio` on Linux). Set `BAMBU_STUDIO_DIR` to use another one, and
`BAMBU_STUDIO_PROFILES` for the folder of the installed profiles.

## How does it compare with other Bambu Lab MCP servers?

Most Bambu Lab MCP servers control the printer itself, over the local network or the Bambu cloud. This server
answers questions from the documentation instead, so the two kinds work well side by side: one to check the
printer's state, this one to find the fix.

| Project | What it does (from each project's description, December 2026) | Works on |
| --- | --- | --- |
| **bambu-wiki-mcp** (this one) | Searches and reads the official Bambu Lab Wiki | Wiki pages |
| [griches/bambu-mcp](https://github.com/griches/bambu-mcp) | Controls printers: print jobs, files, AMS, camera, multi-printer fleets | Your printers |
| [schwarztim/bambu-mcp](https://github.com/schwarztim/bambu-mcp) | MQTT control, FTP upload, camera and AMS | Your printers |
| [danielefinocchiaro/unofficial-bambu-mcp](https://github.com/danielefinocchiaro/unofficial-bambu-mcp) | Builds, edits, slices and previews Bambu Studio projects | `.3mf` project files |

## FAQ

### Is this an official Bambu Lab tool?

No. It is an independent open-source project, not affiliated with or endorsed by Bambu Lab. It reads the same public
wiki pages anyone can open in a browser.

### Do I need a Bambu Lab account or an API key?

No. Search goes through the wiki's public GraphQL endpoint and articles are read from their public pages, so nothing
needs to be configured.

### Can it control my printer or start a print?

No. The server is read-only and never connects to a printer. To control a printer from an AI assistant, use one of
the printer MCP servers listed in the comparison above.

### How do I look up an HMS error code with Claude?

Ask about the code in any format, for example "What does HMS_0300_0100_0001_0001 mean?". The server converts it to
the `0300-0100-0001-0001` form the wiki search expects. Many HMS pages on the wiki only state the error message,
so the assistant may also read the related troubleshooting guides.

### Which languages are supported?

Every language the Bambu Lab Wiki is published in. English is the default because it has the most articles; set
`locale` to `fr`, `de`, `es`, `zh` or another code to read the translated pages. The assistant can answer in your
language either way.

### Which AI assistants does it work with?

Any client that supports the Model Context Protocol and can start a local stdio server, including Claude Code,
Claude Desktop, Cursor and VS Code with GitHub Copilot.

### Why not just let the assistant browse the wiki?

A wiki page is mostly layout: the A1 mini unclogging guide is 113 KB of HTML for about 8 KB of actual content. The
server returns only that content as Markdown, uses the wiki's own search instead of a general web search, can return
a single section, and understands HMS codes in every format.

### Is it free?

Yes. It is released under the MIT license.

## How it works

1. `search_bambu_wiki` sends your keywords to the wiki's public GraphQL search (`https://wiki.bambulab.com/graphql`).
2. `read_bambu_wiki_page` downloads the article's public page, extracts the article body with
   [domino](https://github.com/mixmark-io/domino) and converts it to Markdown with
   [Turndown](https://github.com/mixmark-io/turndown), including tables.
3. Converted articles stay in memory for 10 minutes (40 articles at most), so reading a long article in several
   parts downloads it once.
4. Errors tell the assistant what to try next, for example another keyword or the English version of a page.

## Limitations

- Many HMS error-code pages on the wiki only contain the error message, without causes or fixes.
- Embedded videos are not part of the page content, so they cannot be read.
- English has the most articles. Some pages have no translation, so search in English when a language returns
  nothing.
- Page reading depends on the wiki's current layout. If Bambu Lab changes it, `npm test` will show what broke.

## Development

```bash
npm test
```

The test starts the server the way an MCP client does and calls both tools against the live wiki, so it needs an
internet connection.

Issues and pull requests are welcome. Please run `npm test` before opening a pull request.

## License

[MIT](LICENSE) © 2026 Sh0oya

Bambu Lab, Bambu Studio and Bambu Handy are trademarks of their owner. This project is not affiliated with or
endorsed by Bambu Lab, and the wiki content belongs to Bambu Lab.
