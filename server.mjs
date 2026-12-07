#!/usr/bin/env node
// MCP server for the Bambu Lab Wiki (https://wiki.bambulab.com).
// Search goes through the wiki's public GraphQL endpoint; pages are read from
// their public HTML and converted to Markdown.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

const BASE_URL = "https://wiki.bambulab.com";
const USER_AGENT = "bambu-wiki-mcp/1.0";
const REQUEST_TIMEOUT_MS = 20_000;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX_ENTRIES = 40;
const DEFAULT_MAX_CHARS = 20_000;

const LOCALE_RE = /^[a-z]{2}(?:-[a-z]{2,4})?$/i;
const HMS_CODE_RE = /\b(?:HMS[_\s-]*)?([0-9a-f]{4})[_\s-]([0-9a-f]{4})[_\s-]([0-9a-f]{4})[_\s-]([0-9a-f]{4})\b/gi;

// ---------- HTTP ----------

async function request(url, init = {}) {
  try {
    return await fetch(url, {
      ...init,
      headers: { "User-Agent": USER_AGENT, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const reason =
      err?.name === "TimeoutError" ? `no answer within ${REQUEST_TIMEOUT_MS / 1000} s` : err?.message ?? String(err);
    throw new Error(`Could not reach wiki.bambulab.com (${reason}). Try again in a moment.`);
  }
}

// ---------- Search ----------

const SEARCH_GQL = `query ($query: String!, $locale: String) {
  pages { search(query: $query, locale: $locale) {
    results { title description path locale }
    suggestions
    totalHits
  } }
}`;

// HMS codes appear in titles as 0300-0100-0001-0001; users often type them with
// underscores or spaces, which the wiki search does not match.
function normalizeQuery(query) {
  return query
    .trim()
    .replace(HMS_CODE_RE, (_m, a, b, c, d) => [a, b, c, d].join("-").toUpperCase());
}

async function searchWiki(query, locale) {
  const res = await request(`${BASE_URL}/graphql`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: SEARCH_GQL, variables: { query, locale } }),
  });
  if (!res.ok) throw new Error(`The wiki search answered HTTP ${res.status}. Try again in a moment.`);
  const body = await res.json();
  if (body.errors?.length) throw new Error(`The wiki search returned an error: ${body.errors[0].message}`);
  return body.data.pages.search;
}

function pageUrl(locale, path) {
  return `${BASE_URL}/${locale}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

// ---------- Page reading ----------

const pageCache = new Map(); // "locale/path" -> { at, page }

function decodeEntities(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return named[code.toLowerCase()] ?? m;
  });
}

// Returns the inner HTML of the <template> starting at `marker`, honouring nested templates (tab sets).
function extractTemplate(html, marker) {
  const start = html.indexOf(marker);
  if (start < 0) return null;
  const tagRe = /<template\b|<\/template>/gi;
  tagRe.lastIndex = start + marker.length;
  let depth = 1;
  for (let m; (m = tagRe.exec(html)); ) {
    if (m[0][1] === "/") {
      if (--depth === 0) return html.slice(start + marker.length, m.index);
    } else depth++;
  }
  return null;
}

function parsePageAttributes(html) {
  const tag = html.match(/<page\s([^>]*)>/);
  const attrs = {};
  if (!tag) return attrs;
  for (const [, name, value] of tag[1].matchAll(/([:\w-]+)="([^"]*)"/g)) attrs[name] = decodeEntities(value);
  return attrs;
}

// Accepts "x1/manual/foo", "/fr/x1/manual/foo" or a full wiki URL (with an optional #anchor).
function parsePageRef(ref, fallbackLocale) {
  let raw = ref.trim();
  let anchor;
  if (/^https?:\/\//i.test(raw)) {
    const url = new URL(raw);
    if (!/(^|\.)wiki\.bambulab\.com$/i.test(url.hostname)) {
      throw new Error(`"${url.hostname}" is not the Bambu Lab Wiki. Pass a path such as "x1/manual/foo" or a wiki.bambulab.com URL.`);
    }
    raw = decodeURIComponent(url.pathname);
    anchor = url.hash ? decodeURIComponent(url.hash.slice(1)) : undefined;
  } else {
    const hashAt = raw.indexOf("#");
    if (hashAt >= 0) {
      anchor = raw.slice(hashAt + 1);
      raw = raw.slice(0, hashAt);
    }
    raw = raw.replace(/\?.*$/, "");
  }
  const segments = raw.split("/").filter(Boolean);
  let locale = fallbackLocale;
  if (segments.length > 1 && LOCALE_RE.test(segments[0])) locale = segments.shift().toLowerCase();
  if (!segments.length) throw new Error('Empty page path. Pass a path such as "x1/manual/foo" taken from search_bambu_wiki.');
  return { locale, path: segments.join("/"), anchor };
}

async function loadPage(locale, path) {
  const key = `${locale}/${path}`;
  const cached = pageCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.page;

  const url = pageUrl(locale, path);
  const res = await request(url);
  if (res.status === 404) {
    const hint = locale === "en" ? "" : ', or try locale "en" (the most complete language on the wiki)';
    throw new Error(`No wiki page at "${path}" in locale "${locale}". Find the right path with search_bambu_wiki${hint}.`);
  }
  if (!res.ok) throw new Error(`The wiki answered HTTP ${res.status} for ${url}. Try again in a moment.`);
  const html = await res.text();
  const contents = extractTemplate(html, '<template slot="contents">');
  if (contents == null) throw new Error(`Could not find the article body on ${url}. The page layout may have changed.`);

  const attrs = parsePageAttributes(html);
  let tags = [];
  try {
    tags = JSON.parse(attrs[":tags"] ?? "[]").map((t) => t.title || t.tag);
  } catch {
    /* tags are optional */
  }
  const page = {
    url,
    locale: attrs.locale || locale,
    path: attrs.path || path,
    title: attrs.title || path,
    description: attrs.description || "",
    updatedAt: attrs["updated-at"] || "",
    tags,
    contentsHtml: contents,
  };

  pageCache.set(key, { at: Date.now(), page });
  if (pageCache.size > CACHE_MAX_ENTRIES) pageCache.delete(pageCache.keys().next().value);
  return page;
}

function htmlToMarkdown(html, includeImages) {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
  });
  td.use(gfm);
  // The reader is a model, not a Markdown renderer: keep codes like HMS_0300-... unescaped.
  td.escape = (text) => text;
  td.remove(["script", "style", "noscript"]);
  td.addRule("tocAnchor", {
    filter: (node) => node.nodeName === "A" && /\btoc-anchor\b/.test(node.getAttribute("class") ?? ""),
    replacement: () => "",
  });
  td.addRule("image", {
    filter: "img",
    replacement: (_content, node) => {
      const src = node.getAttribute("src") ?? "";
      let alt = (node.getAttribute("alt") ?? "").trim();
      if (/\.(png|jpe?g|gif|webp|svg)$/i.test(alt)) alt = "";
      if (includeImages && src) return `![${alt}](${src})`;
      return alt ? `[image: ${alt}]` : "[image]";
    },
  });
  td.addRule("media", {
    filter: ["iframe", "video"],
    replacement: (_content, node) => {
      const src = node.getAttribute("src") || node.querySelector?.("source")?.getAttribute("src") || "";
      return src ? `\n\n[video: ${src}]\n\n` : "";
    },
  });

  const prepared = html
    .replace(/<\/?template\b[^>]*>/gi, (tag) => (tag[1] === "/" ? "</div>" : "<div>"))
    .replace(/(href|src)="\/(?!\/)/gi, `$1="${BASE_URL}/`);

  return td
    .turndown(prepared)
    .replace(/[ \t]+$/gm, "")
    .replace(/^(#{1,6})[ \t]+/gm, "$1 ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Headings outside fenced code blocks, with their line index.
function listHeadings(lines) {
  const headings = [];
  let inFence = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = !inFence && line.match(/^(#{1,6})\s+(.*)$/);
    if (m) headings.push({ line: i, level: m[1].length, text: m[2].trim() });
  });
  return headings;
}

const slug = (s) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9À-￿]+/g, "");

function selectSection(markdown, wanted) {
  const lines = markdown.split("\n");
  const headings = listHeadings(lines);
  // Anchors look like "#h-2-unclog-with-a-pin-tool"; drop the "h-" prefix the wiki adds before numbers.
  const target = slug(wanted.replace(/^#?h-(?=\d)/i, ""));
  if (!target) return null;
  const hit =
    headings.find((h) => slug(h.text) === target) ?? headings.find((h) => slug(h.text).includes(target));
  if (!hit) return null;
  const next = headings.find((h) => h.line > hit.line && h.level <= hit.level);
  return lines.slice(hit.line, next ? next.line : lines.length).join("\n").trim();
}

function tableOfContents(markdown) {
  return listHeadings(markdown.split("\n"))
    .filter((h) => h.level <= 3)
    .map((h) => `${"  ".repeat(Math.max(0, h.level - 2))}- ${h.text}`)
    .join("\n");
}

// Cuts at a line break near the limit so Markdown structures stay intact.
function cutAt(text, offset, maxChars) {
  if (text.length - offset <= maxChars) return { chunk: text.slice(offset), end: text.length };
  let end = offset + maxChars;
  const lineBreak = text.lastIndexOf("\n", end);
  if (lineBreak > offset + maxChars * 0.6) end = lineBreak;
  return { chunk: text.slice(offset, end), end };
}

// ---------- MCP server ----------

const server = new McpServer(
  { name: "bambu-wiki", version: "1.0.0" },
  {
    instructions:
      "Official Bambu Lab Wiki (wiki.bambulab.com): manuals, maintenance, troubleshooting, HMS error codes, " +
      "AMS, filaments and parts, Bambu Studio and Bambu Handy, for every Bambu Lab printer (X1, P1, A1, A1 mini, " +
      "H2D, H2S, H2C, P2S, X2D, A2L and newer). Whenever the user asks anything about a Bambu Lab printer, " +
      "accessory, error code or Bambu software, use these tools before answering from memory: search_bambu_wiki " +
      "first, then read_bambu_wiki_page on the most relevant results, and cite the page URLs in the answer. " +
      'Search with short English keywords and locale "en" (the most complete language), then answer in the ' +
      'user\'s language; use locale "fr" or another only when the user wants the wiki\'s own text in that language.',
  },
);

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const textResult = (text) => ({ content: [{ type: "text", text }] });
const errorResult = (err) => ({ content: [{ type: "text", text: `Error: ${err.message ?? err}` }], isError: true });

server.registerTool(
  "search_bambu_wiki",
  {
    title: "Search the Bambu Lab Wiki",
    description:
      "Search the official Bambu Lab Wiki (wiki.bambulab.com) and return matching articles with their title, " +
      "description, path and URL. Use it for any question about Bambu Lab printers, the AMS, HMS error codes, " +
      "maintenance, calibration, print-quality problems, filaments, spare parts, Bambu Studio or Bambu Handy.\n\n" +
      "Tips: use 2-5 English keywords and include the printer model when it matters (e.g. 'A1 mini nozzle clog', " +
      "'H2D AMS filament jam', 'flow dynamics calibration'). For an HMS error, search the code itself " +
      "(e.g. '0300-0100-0001-0001'; underscores and spaces are accepted). If nothing comes back, try synonyms " +
      "or fewer words. Then read the best hits with read_bambu_wiki_page, passing their path.",
    inputSchema: {
      query: z
        .string()
        .trim()
        .min(2)
        .max(200)
        .describe("Keywords to search for, e.g. 'X1C lidar calibration' or '0700-2000-0002-0001'"),
      locale: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^(all|[a-z]{2}(-[a-z]{2,4})?)$/, "Use a language code such as 'en', 'fr', 'de', 'zh', or 'all'")
        .default("en")
        .describe("Wiki language: 'en' (default, most complete), 'fr', 'de', 'es', 'it', 'ja', 'zh'... or 'all'"),
      limit: z.number().int().min(1).max(30).default(10).describe("Maximum number of results to return (1-30)"),
    },
    annotations: READ_ONLY,
  },
  async ({ query, locale, limit }) => {
    try {
      const searchQuery = normalizeQuery(query);
      const { results, suggestions, totalHits } = await searchWiki(searchQuery, locale === "all" ? null : locale);
      if (!results.length) {
        const tips = suggestions?.length ? ` The wiki suggests: ${suggestions.join(", ")}.` : "";
        const langTip = locale === "en" ? "" : ' Or search with locale "en", which has the most articles.';
        return textResult(
          `No wiki article found for "${searchQuery}" (locale ${locale}).${tips} Try fewer or different keywords, ` +
            `in English, e.g. a part name plus the symptom.${langTip}`,
        );
      }
      const shown = results.slice(0, limit);
      const lines = shown.map((r, i) => {
        const out = [`${i + 1}. ${r.title.trim()}`, `   path: ${r.path}  (locale ${r.locale})`, `   ${pageUrl(r.locale, r.path)}`];
        const desc = (r.description ?? "").trim();
        if (desc && desc !== r.title.trim()) out.push(`   ${desc}`);
        return out.join("\n");
      });
      const total = totalHits ?? results.length;
      const header = `Top ${shown.length} of ${total} matches for "${searchQuery}" (locale ${locale}), best first:`;
      return textResult(`${header}\n\n${lines.join("\n\n")}\n\nRead an article with read_bambu_wiki_page using its path.`);
    } catch (err) {
      return errorResult(err);
    }
  },
);

server.registerTool(
  "read_bambu_wiki_page",
  {
    title: "Read a Bambu Lab Wiki article",
    description:
      "Read an article of the official Bambu Lab Wiki as Markdown: title, URL, last update date, tags and the " +
      "full text with its steps, warnings, tables and links to related articles. Pass the path returned by " +
      "search_bambu_wiki (e.g. 'a1-mini/troubleshooting/nozzle-clog') or a full wiki.bambulab.com URL; links " +
      "inside an article can be read the same way.\n\n" +
      "Long articles are cut at max_chars: the reply then says which offset to pass to continue, and lists the " +
      "headings so you can ask for one part with section. Images are shown as [image] placeholders unless " +
      "include_images is true (then as Markdown image links to give the user).",
    inputSchema: {
      path: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .describe("Article path such as 'x1/troubleshooting/hmscode/0300_0100_0001_0001', or a full wiki URL"),
      locale: z
        .string()
        .trim()
        .toLowerCase()
        .regex(LOCALE_RE, "Use a language code such as 'en', 'fr', 'de' or 'zh'")
        .default("en")
        .describe("Language of the article: 'en' (default), 'fr', 'de'... Ignored when the path or URL already starts with one"),
      section: z
        .string()
        .trim()
        .max(200)
        .optional()
        .describe("Return only the part under this heading (heading text or #anchor), e.g. 'Tools needed'"),
      offset: z.number().int().min(0).default(0).describe("Character offset to continue a truncated article"),
      max_chars: z
        .number()
        .int()
        .min(1000)
        .max(100_000)
        .default(DEFAULT_MAX_CHARS)
        .describe("Maximum characters of article text to return (default 20000)"),
      include_images: z.boolean().default(false).describe("Include image URLs as Markdown images"),
    },
    annotations: READ_ONLY,
  },
  async ({ path, locale, section, offset, max_chars, include_images }) => {
    try {
      const ref = parsePageRef(path, locale);
      const page = await loadPage(ref.locale, ref.path);
      const full = htmlToMarkdown(page.contentsHtml, include_images);
      const wantedSection = section || ref.anchor;

      let body = full;
      let note = "";
      if (wantedSection) {
        const part = selectSection(full, wantedSection);
        if (part) body = part;
        else if (section) {
          return errorResult(
            new Error(`No heading matching "${section}" in this article. Its headings are:\n${tableOfContents(full) || "(none)"}`),
          );
        } else note = `(The #${ref.anchor} anchor of the URL matched no heading; showing the whole article.)\n\n`;
      }

      if (offset >= body.length && body.length > 0) {
        return errorResult(new Error(`offset ${offset} is past the end of the text (${body.length} characters).`));
      }
      const { chunk, end } = cutAt(body, offset, max_chars);

      const meta = [`# ${page.title.trim()}`, `URL: ${page.url}`];
      const details = [];
      if (page.updatedAt) details.push(`Last updated: ${page.updatedAt.slice(0, 10)}`);
      if (page.tags.length) details.push(`Tags: ${page.tags.join(", ")}`);
      if (details.length) meta.push(details.join(" · "));
      if (page.description && page.description !== page.title) meta.push(`Summary: ${page.description.trim()}`);
      if (wantedSection && body !== full) meta.push(`Section: ${wantedSection}`);

      let footer = "";
      if (end < body.length) {
        const toc = !wantedSection ? tableOfContents(full) : "";
        footer =
          `\n\n---\n[Cut: characters ${offset}-${end} of ${body.length}. Call again with offset=${end} to continue` +
          (toc ? `, or pass section with one of these headings:\n${toc}` : ".") +
          "]";
      }
      const header = offset > 0 ? `${meta.join("\n")}\n(continuing from character ${offset})` : meta.join("\n");
      return textResult(`${header}\n\n${note}${chunk || "(This article has no text.)"}${footer}`);
    } catch (err) {
      return errorResult(err);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
