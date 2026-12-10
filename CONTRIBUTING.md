# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Report a bug

[Open an issue](https://github.com/Sh0oya/bambu-lab-mcp/issues/new/choose) with what you asked, what you got and what
you expected. Before pasting a tool result, remove anything you would rather keep private, such as folder names.

## Change the code

You need Node.js 18 or later.

```bash
git clone https://github.com/Sh0oya/bambu-lab-mcp.git
cd bambu-lab-mcp
npm install
npm test
```

| Command | What it checks |
| --- | --- |
| `npm test` | The Bambu Studio tools, offline, against made-up data. GitHub runs it on every pull request |
| `npm run test:wiki` | The wiki tools, against the live Bambu Lab Wiki |
| `npm run test:local` | The Bambu Studio tools, against the Bambu Studio on your computer |

- `server.mjs` starts the server and holds the wiki tools.
- `studio.mjs` holds the Bambu Studio tools, and `zip.mjs` reads `.3mf` files.
- The tools stay read-only: no file written, no printer contacted, and no password or access code returned.

## Ideas that would help

- Support for OrcaSlicer's folder, which is close to Bambu Studio's.
- Reports from macOS and Linux: real Bambu Studio installations have only been tried on Windows so far.
