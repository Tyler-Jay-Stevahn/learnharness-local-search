import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	createBuiltinSearchEngine,
	parseBingRss,
	parseDdgHtml,
	parseDdgLite,
	parseWikipediaJson,
	resolveBingUrl,
	resolveDdgUrl,
} from "../src/builtin-search.ts";
import { querySearxng } from "../src/searxng-manager.ts";
import { createSettingsStore } from "../src/settings-store.ts";

describe("built-in search parsers", () => {
	it("resolves DuckDuckGo redirect URLs", () => {
		const url = resolveDdgUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Fen&rut=abc");
		assert.equal(url, "https://nodejs.org/en");
	});

	it("decodes Bing ck/a base64 redirect URLs", () => {
		const encoded = "a1" + Buffer.from("https://www.typescriptlang.org/docs/").toString("base64url");
		const url = resolveBingUrl(`https://www.bing.com/ck/a?u=${encoded}&ntb=1`);
		assert.equal(url, "https://www.typescriptlang.org/docs/");
	});

	it("parses DuckDuckGo HTML results", () => {
		const html = `
			<div class="result results_links results_links_deep">
				<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs">Example &amp; Docs</a>
				<a class="result__snippet">Learn <b>TypeScript</b> quickly.</a>
			</div>
		`;
		const hits = parseDdgHtml(html);
		assert.equal(hits.length, 1);
		assert.equal(hits[0]!.url, "https://example.com/docs");
		assert.equal(hits[0]!.title, "Example & Docs");
		assert.equal(hits[0]!.snippet, "Learn TypeScript quickly.");
	});

	it("parses DuckDuckGo Lite results", () => {
		const html = `
			<tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa" class='result-link'>Lite Title</a></td></tr>
			<tr><td class='result-snippet'>Lite <b>snippet</b> text</td></tr>
		`;
		const hits = parseDdgLite(html);
		assert.equal(hits.length, 1);
		assert.equal(hits[0]!.url, "https://example.org/a");
		assert.equal(hits[0]!.title, "Lite Title");
		assert.equal(hits[0]!.snippet, "Lite snippet text");
	});

	it("parses Bing RSS items", () => {
		const xml = `<?xml version="1.0"?><rss><channel>
			<item>
				<title>TypeScript Handbook</title>
				<link>https://www.typescriptlang.org/docs/handbook/</link>
				<description>Official &amp; complete handbook.</description>
			</item>
		</channel></rss>`;
		const hits = parseBingRss(xml);
		assert.equal(hits.length, 1);
		assert.equal(hits[0]!.title, "TypeScript Handbook");
		assert.equal(hits[0]!.url, "https://www.typescriptlang.org/docs/handbook/");
		assert.equal(hits[0]!.snippet, "Official & complete handbook.");
	});

	it("parses Wikipedia API JSON", () => {
		const hits = parseWikipediaJson({
			query: {
				search: [{ title: "TypeScript", snippet: "<span class=\"searchmatch\">TypeScript</span> is a typed superset." }],
			},
		});
		assert.equal(hits.length, 1);
		assert.equal(hits[0]!.url, "https://en.wikipedia.org/wiki/TypeScript");
		assert.equal(hits[0]!.snippet, "TypeScript is a typed superset.");
	});
});

describe("multi-engine merging & SearXNG client", () => {
	it("merges and deduplicates across engines and survives single-engine failure", async () => {
		const stubFetch = async (url: string) => {
			if (url.includes("duckduckgo.com")) {
				return new Response("throttled", { status: 202 });
			}
			if (url.includes("bing.com")) {
				return new Response(
					`<rss><channel>
						<item><title>Node Docs</title><link>https://nodejs.org/?utm_source=bing</link><description>Runtime</description></item>
						<item><title>Duplicate</title><link>https://www.nodejs.org/</link><description>Dup</description></item>
					</channel></rss>`,
					{ status: 200 },
				);
			}
			if (url.includes("wikipedia.org")) {
				return new Response(JSON.stringify({ query: { search: [{ title: "Node.js", snippet: "JS runtime" }] } }), { status: 200 });
			}
			throw new Error(`Unexpected URL ${url}`);
		};

		const engine = createBuiltinSearchEngine(stubFetch);
		const res = await engine.search("nodejs", 5, { ddg: true, bing: true, wikipedia: true });
		assert.equal(res.hits.length, 2);
		assert.equal(res.hits[0]!.url, "https://nodejs.org/?utm_source=bing");
		assert.equal(res.hits[1]!.url, "https://en.wikipedia.org/wiki/Node.js");
		assert.deepEqual(res.sources.sort(), ["bing", "wikipedia"]);
	});

	it("parses SearXNG JSON responses and drops unsafe schemes", async () => {
		const stubFetch = async () =>
			new Response(
				JSON.stringify({
					results: [
						{ title: "Good", url: "https://example.com/1", content: "Clean <b>result</b>" },
						{ title: "Bad", url: "javascript:alert(1)", content: "Nope" },
					],
				}),
				{ status: 200 },
			);
		const hits = await querySearxng("http://127.0.0.1:8890", "test", 5, undefined, stubFetch);
		assert.equal(hits.length, 1);
		assert.equal(hits[0]!.url, "https://example.com/1");
		assert.equal(hits[0]!.snippet, "Clean result");
	});
});

describe("settings store", () => {
	it("persists and clamps settings atomically", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lsearch-test-"));
		try {
			const store = createSettingsStore(tmp);
			assert.equal(store.read().enabled, true);
			assert.equal(store.read().mode, "builtin");

			const updated = store.patch({ mode: "searxng-managed", searxngPort: 99999, enabled: false });
			assert.equal(updated.enabled, false);
			assert.equal(updated.mode, "searxng-managed");
			assert.equal(updated.searxngPort, 65535);
			assert.equal(store.read().searxngPort, 65535);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
