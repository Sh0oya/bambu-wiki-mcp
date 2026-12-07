# Bambu Lab Wiki MCP server

An [MCP](https://modelcontextprotocol.io) server that lets Claude (or any MCP client) search and read the
[Bambu Lab Wiki](https://wiki.bambulab.com): manuals, maintenance guides, troubleshooting, HMS error codes,
AMS, filaments, Bambu Studio and Bambu Handy.

Once it is connected, Claude looks things up on the wiki by itself whenever you ask about a Bambu Lab printer,
then answers with links to the pages it used.

Unofficial project, not affiliated with Bambu Lab. It only reads public pages and needs no account or API key.

## Tools

| Tool | What it does |
| --- | --- |
| `search_bambu_wiki` | Searches the wiki and returns titles, summaries, paths and URLs. Works in every wiki language (`en` by default, `fr`, `de`, `zh`... or `all`) and accepts HMS codes in any form (`0300-0100-0001-0001`, `HMS_0300_0100_0001_0001`). |
| `read_bambu_wiki_page` | Reads an article as Markdown from its path or URL: steps, warnings, tables and links. Can return a single section, continues long articles with `offset`, and includes image links on request. |

## Install

Requires Node.js 18 or later.

```bash
git clone https://github.com/<your-account>/bambu-wiki-mcp.git
cd bambu-wiki-mcp
npm install
```

### Claude Code

```bash
claude mcp add --scope user bambu-wiki -- node /absolute/path/to/bambu-wiki-mcp/server.mjs
```

### Claude Desktop

Add this to `claude_desktop_config.json` (Settings > Developer > Edit Config), then restart the app:

```json
{
  "mcpServers": {
    "bambu-wiki": {
      "command": "node",
      "args": ["/absolute/path/to/bambu-wiki-mcp/server.mjs"]
    }
  }
}
```

On Windows, if Claude Desktop cannot find `node`, put the full path to `node.exe` in `command`.

## Test

```bash
npm test
```

The test starts the server the way Claude does and calls both tools against the live wiki, so it needs an
internet connection.

## How it works

- Search goes through the wiki's public GraphQL endpoint (`https://wiki.bambulab.com/graphql`).
- Articles are read from their public HTML page, then converted to Markdown with
  [Turndown](https://github.com/mixmark-io/turndown). Pages stay cached in memory for 10 minutes so that
  reading a long article in several parts fetches it only once.

## Limits

These come from the wiki itself:

- Many HMS error-code pages only contain the error message, without causes or fixes.
- Embedded videos are not part of the page content, so they cannot be read.
- English has the most articles; other languages are translations and some pages are missing.
