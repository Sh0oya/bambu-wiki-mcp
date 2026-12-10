#!/usr/bin/env node
// MCP server for Bambu Lab: the wiki (searched through its public GraphQL API, articles read as Markdown) and, from
// studio.mjs, the Bambu Studio installation on this computer.

import { readFileSync } from "node:fs";
import domino from "@mixmark-io/domino";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { z } from "zod";
import { registerStudioTools, STUDIO_INSTRUCTIONS } from "./studio.mjs";

const { version: VERSION } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const BASE_URL = "https://wiki.bambulab.com";
const USER_AGENT = `bambu-lab-mcp/${VERSION}`;
const REQUEST_TIMEOUT_MS = 20_000;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX_ENTRIES = 40;
const DEFAULT_MAX_CHARS = 20_000;

const LOCALE = "[a-z]{2}(?:-[a-z]{2,4})?";
const LOCALE_RE = new RegExp(`^${LOCALE}$`, "i");
const SEARCH_LOCALE_RE = new RegExp(`^(?:all|${LOCALE})$`);
// The wiki search only matches HMS codes written with dashes, as in 0300-0100-0001-0001.
const HMS_CODE_RE = /\b(?:HMS[_\s-]*)?([0-9a-f]{4})[_\s-]([0-9a-f]{4})[_\s-]([0-9a-f]{4})[_\s-]([0-9a-f]{4})\b/gi;
const IMAGE_MD_RE = /!\[([^\]]*)\]\([^)]*\)/g;

async function request(url, init = {}) {
  try {
    return await fetch(url, {
      ...init,
      headers: { "User-Agent": USER_AGENT, ...init.headers },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const reason = err.name === "TimeoutError" ? `no answer within ${REQUEST_TIMEOUT_MS / 1000} s` : err.message;
    throw new Error(`Could not reach wiki.bambulab.com (${reason}). Try again in a moment.`);
  }
}

const SEARCH_GQL = `query ($query: String!, $locale: String) {
  pages { search(query: $query, locale: $locale) {
    results { title description path locale }
    suggestions
    totalHits
  } }
}`;

function normalizeHmsCodes(query) {
  return query.replace(HMS_CODE_RE, (_m, a, b, c, d) => [a, b, c, d].join("-").toUpperCase());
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

// Accepts "x1/manual/foo", "/fr/x1/manual/foo" or a full wiki URL, each with an optional #anchor.
function parsePageRef(ref, fallbackLocale) {
  // The leading slash keeps a colon in the first segment from being read as a URL scheme.
  const url = new URL(/^https?:\/\//i.test(ref) ? ref : `/${ref.replace(/^\/+/, "")}`, BASE_URL);
  if (url.hostname !== "wiki.bambulab.com") {
    throw new Error(`"${url.hostname}" is not the Bambu Lab Wiki. Pass a path such as "x1/manual/foo" or a wiki.bambulab.com URL.`);
  }
  const segments = decodeURIComponent(url.pathname).split("/").filter(Boolean);
  let locale = fallbackLocale;
  if (segments.length > 1 && LOCALE_RE.test(segments[0])) locale = segments.shift().toLowerCase();
  if (!segments.length) throw new Error('Empty page path. Pass a path such as "x1/manual/foo" taken from search_bambu_wiki.');
  return { locale, path: segments.join("/"), anchor: decodeURIComponent(url.hash.slice(1)) || undefined };
}

// Records each heading's level, text and anchor id in `headings`, in document order.
function createTurndown(headings) {
  const td = new TurndownService({ codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*" });
  td.use(gfm);
  // The reader is a model, not a Markdown renderer: keep codes like HMS_0300-... unescaped.
  td.escape = (text) => text;
  td.remove(["script", "style", "noscript"]);
  td.addRule("tocAnchor", {
    filter: (node) => node.nodeName === "A" && node.classList.contains("toc-anchor"),
    replacement: () => "",
  });
  td.addRule("heading", {
    filter: ["h1", "h2", "h3", "h4", "h5", "h6"],
    replacement: (content, node) => {
      const text = content.replace(/\s+/g, " ").trim();
      if (!text) return "";
      const level = Number(node.nodeName[1]);
      headings.push({ level, text, id: node.id });
      return `\n\n${"#".repeat(level)} ${text}\n\n`;
    },
  });
  td.addRule("image", {
    filter: "img",
    replacement: (_content, node) => {
      const src = (node.getAttribute("src") ?? "").replace(/\(/g, "%28").replace(/\)/g, "%29");
      const alt = (node.getAttribute("alt") ?? "").replace(/[[\]]/g, "").trim();
      const caption = /\.(png|jpe?g|gif|webp|svg)$/i.test(alt) ? "" : alt;
      return src ? `![${caption}](${src})` : "";
    },
  });
  // The GFM plugin leaves a table without a header row as raw HTML; its rows read fine as Markdown.
  td.addRule("headerlessTable", {
    filter: (node) =>
      node.nodeName === "TABLE" && !node.querySelector("thead") && ![...(node.rows[0]?.cells ?? [])].some((c) => c.nodeName === "TH"),
    replacement: (content) => `\n\n${content.trim()}\n\n`,
  });
  td.addRule("media", {
    filter: ["iframe", "video"],
    replacement: (_content, node) => {
      const src = node.getAttribute("src") || node.querySelector("source")?.getAttribute("src");
      return src ? `\n\n[video: ${src}]\n\n` : "";
    },
  });
  return td;
}

function convertArticle(contentsHtml) {
  const headings = [];
  const html = contentsHtml
    // A template's children are not part of the DOM tree, so the wiki's tab sets would vanish.
    .replace(/<(\/?)template\b[^>]*>/gi, "<$1div>")
    .replace(/(href|src)="\/(?!\/)/gi, `$1="${BASE_URL}/`);
  const markdown = createTurndown(headings)
    .turndown(html)
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Index i of "\n<line>\n" in `padded` is index i of <line> in `markdown`.
  const padded = `\n${markdown}\n`;
  let from = 0;
  for (const heading of headings) {
    heading.start = padded.indexOf(`\n${"#".repeat(heading.level)} ${heading.text}\n`, from);
    if (heading.start >= 0) from = heading.start + 1;
  }
  return { markdown, headings: headings.filter((h) => h.start >= 0) };
}

function parseTags(json) {
  try {
    return JSON.parse(json ?? "[]").map((tag) => tag.title || tag.tag);
  } catch {
    return [];
  }
}

const articleCache = new Map(); // "locale/path" -> { at, article }

async function loadArticle(locale, path) {
  const key = `${locale}/${path}`;
  const cached = articleCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.article;
  articleCache.delete(key);

  const url = pageUrl(locale, path);
  const res = await request(url);
  if (res.status === 404) {
    const hint = locale === "en" ? "" : ', or try locale "en" (the most complete language on the wiki)';
    throw new Error(`No wiki page at "${path}" in locale "${locale}". Find the right path with search_bambu_wiki${hint}.`);
  }
  if (!res.ok) throw new Error(`The wiki answered HTTP ${res.status} for ${url}. Try again in a moment.`);

  const doc = domino.createDocument(await res.text());
  const page = doc.querySelector("page");
  const contents = doc.querySelector('template[slot="contents"]');
  if (!page || !contents) throw new Error(`Could not find the article body on ${url}. The page layout may have changed.`);

  // Copy the strings so the cache does not keep the whole HTML response alive.
  const article = structuredClone({
    url,
    title: page.getAttribute("title")?.trim() || path,
    description: page.getAttribute("description")?.trim() ?? "",
    updatedAt: page.getAttribute("updated-at") ?? "",
    tags: parseTags(page.getAttribute(":tags")),
    ...convertArticle(contents.innerHTML),
  });
  articleCache.set(key, { at: Date.now(), article });
  if (articleCache.size > CACHE_MAX_ENTRIES) articleCache.delete(articleCache.keys().next().value);
  return article;
}

const slug = (text) => text.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();

function findHeading(headings, wanted) {
  const byAnchor = headings.find((h) => h.id === wanted.replace(/^#/, ""));
  if (byAnchor) return byAnchor;
  const target = slug(wanted);
  if (!target) return undefined;
  return headings.find((h) => slug(h.text) === target) ?? headings.find((h) => slug(h.text).includes(target));
}

function sectionText({ markdown, headings }, heading) {
  const next = headings.find((h) => h.start > heading.start && h.level <= heading.level);
  return markdown.slice(heading.start, next?.start).trim();
}

function tableOfContents(headings) {
  return headings
    .filter((h) => h.level <= 3)
    .map((h) => `${"  ".repeat(Math.max(0, h.level - 2))}- ${h.text}`)
    .join("\n");
}

function imagePlaceholders(markdown) {
  return markdown.replace(IMAGE_MD_RE, (_m, alt) => (alt ? `[image: ${alt}]` : "[image]"));
}

// Cuts at a line break near the limit so Markdown structures stay intact.
function cutAt(text, offset, maxChars) {
  if (text.length - offset <= maxChars) return { chunk: text.slice(offset), end: text.length };
  let end = offset + maxChars;
  const lineBreak = text.lastIndexOf("\n", end);
  if (lineBreak > offset + maxChars * 0.6) end = lineBreak;
  return { chunk: text.slice(offset, end), end };
}

function articleHeader(article, heading, offset) {
  const lines = [`# ${article.title}`, `URL: ${article.url}`];
  const details = [];
  if (article.updatedAt) details.push(`Last updated: ${article.updatedAt.slice(0, 10)}`);
  if (article.tags.length) details.push(`Tags: ${article.tags.join(", ")}`);
  if (details.length) lines.push(details.join(" · "));
  if (article.description && article.description !== article.title) lines.push(`Summary: ${article.description}`);
  if (heading) lines.push(`Section: ${heading.text}`);
  if (offset > 0) lines.push(`(continuing from character ${offset})`);
  return lines.join("\n");
}

const server = new McpServer(
  { name: "bambu-lab", version: VERSION },
  {
    instructions:
      "Official Bambu Lab Wiki (wiki.bambulab.com): manuals, maintenance, troubleshooting, HMS error codes, " +
      "AMS, filaments and parts, Bambu Studio and Bambu Handy, for every Bambu Lab printer (X1, P1, A1, A1 mini, " +
      "H2D, H2S, H2C, P2S, X2D, A2L and newer). Whenever the user asks anything about a Bambu Lab printer, " +
      "accessory, error code or Bambu software, use these tools before answering from memory: search_bambu_wiki " +
      "first, then read_bambu_wiki_page on the most relevant results, and cite the page URLs in the answer. " +
      'Search with short English keywords and locale "en" (the most complete language), then answer in the ' +
      'user\'s language; use locale "fr" or another only when the user wants the wiki\'s own text in that language.' +
      STUDIO_INSTRUCTIONS,
  },
);

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const textResult = (text) => ({ content: [{ type: "text", text }] });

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
        .regex(SEARCH_LOCALE_RE, "Use a language code such as 'en', 'fr', 'de', 'zh', or 'all'")
        .default("en")
        .describe("Wiki language: 'en' (default, most complete), 'fr', 'de', 'es', 'it', 'ja', 'zh'... or 'all'"),
      limit: z.number().int().min(1).max(30).default(10).describe("Maximum number of results to return (1-30)"),
    },
    annotations: READ_ONLY,
  },
  async ({ query, locale, limit }) => {
    const searchQuery = normalizeHmsCodes(query);
    const { results, suggestions, totalHits } = await searchWiki(searchQuery, locale === "all" ? null : locale);
    if (!results.length) {
      const wikiTip = suggestions?.length ? ` The wiki suggests: ${suggestions.join(", ")}.` : "";
      const localeTip = locale === "en" ? "" : ' Or search with locale "en", which has the most articles.';
      return textResult(
        `No wiki article found for "${searchQuery}" (locale ${locale}).${wikiTip} Try fewer or different keywords, ` +
          `in English, e.g. a part name plus the symptom.${localeTip}`,
      );
    }
    const shown = results.slice(0, limit).map((r, i) => {
      const title = r.title.trim();
      const description = r.description?.trim();
      const lines = [`${i + 1}. ${title}`, `   path: ${r.path}  (locale ${r.locale})`, `   ${pageUrl(r.locale, r.path)}`];
      if (description && description !== title) lines.push(`   ${description}`);
      return lines.join("\n");
    });
    return textResult(
      `Top ${shown.length} of ${totalHits ?? results.length} matches for "${searchQuery}" (locale ${locale}), best first:\n\n` +
        `${shown.join("\n\n")}\n\nRead an article with read_bambu_wiki_page using its path.`,
    );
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
        .describe(`Maximum characters of article text to return (default ${DEFAULT_MAX_CHARS})`),
      include_images: z.boolean().default(false).describe("Include image URLs as Markdown images"),
    },
    annotations: READ_ONLY,
  },
  async ({ path, locale, section, offset, max_chars, include_images }) => {
    const ref = parsePageRef(path, locale);
    const article = await loadArticle(ref.locale, ref.path);

    const wanted = section || ref.anchor;
    const heading = wanted ? findHeading(article.headings, wanted) : undefined;
    if (section && !heading) {
      const toc = tableOfContents(article.headings) || "(none)";
      throw new Error(`No heading matching "${section}" in this article. Its headings are:\n${toc}`);
    }
    const anchorNote =
      wanted && !heading ? `(The #${ref.anchor} anchor of the URL matched no heading; showing the whole article.)\n\n` : "";

    const selected = heading ? sectionText(article, heading) : article.markdown;
    const body = include_images ? selected : imagePlaceholders(selected);
    if (offset > 0 && offset >= body.length) {
      throw new Error(`offset ${offset} is past the end of the text (${body.length} characters).`);
    }
    const { chunk, end } = cutAt(body, offset, max_chars);

    let footer = "";
    if (end < body.length) {
      const toc = heading ? "" : tableOfContents(article.headings);
      footer =
        `\n\n---\n[Cut: characters ${offset}-${end} of ${body.length}. Call again with offset=${end} to continue` +
        (toc ? `, or pass section with one of these headings:\n${toc}` : ".") +
        "]";
    }
    return textResult(`${articleHeader(article, heading, offset)}\n\n${anchorNote}${chunk || "(This article has no text.)"}${footer}`);
  },
);

registerStudioTools(server);

await server.connect(new StdioServerTransport());
