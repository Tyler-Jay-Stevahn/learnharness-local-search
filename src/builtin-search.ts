/**
 * Zero-dependency built-in multi-engine web search (Node fetch only).
 * Combines Bing RSS, DuckDuckGo (HTML/Lite), and Wikipedia JSON API with
 * per-engine cooldowns, URL normalization/deduplication, and a short TTL cache.
 */
import type { BuiltinEnginesConfig, SearchHit } from "./shared.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const USER_AGENT =
	"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const REQUEST_TIMEOUT_MS = 12_000;
const COOLDOWN_MS = 60_000;
const CACHE_TTL_MS = 180_000;
const CACHE_MAX_ENTRIES = 64;

export function decodeHtmlEntities(input: string): string {
	return input
		.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&nbsp;/g, " ");
}

export function cleanText(input: string, maxLen = 500): string {
	return decodeHtmlEntities(String(input ?? ""))
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, maxLen);
}

function isValidHttpUrl(raw: string): boolean {
	try {
		const u = new URL(raw);
		return u.protocol === "http:" || u.protocol === "https:";
	} catch {
		return false;
	}
}

export function resolveDdgUrl(href: string): string {
	if (!href) return "";
	let candidate = decodeHtmlEntities(href.trim());
	if (candidate.startsWith("//")) candidate = `https:${candidate}`;
	try {
		const u = new URL(candidate, "https://duckduckgo.com");
		const uddg = u.searchParams.get("uddg");
		if (uddg) return decodeURIComponent(uddg);
		return u.href;
	} catch {
		return candidate;
	}
}

export function resolveBingUrl(href: string): string {
	if (!href) return "";
	const candidate = decodeHtmlEntities(href.trim());
	try {
		const u = new URL(candidate);
		// Bing occasionally wraps links as bing.com/ck/a?...&u=a1<base64url>
		if (u.hostname.endsWith("bing.com") && u.pathname.startsWith("/ck/a")) {
			const encoded = u.searchParams.get("u");
			if (encoded && encoded.startsWith("a1")) {
				const b64 = encoded.slice(2).replace(/-/g, "+").replace(/_/g, "/");
				const decoded = Buffer.from(b64, "base64").toString("utf8");
				if (isValidHttpUrl(decoded)) return decoded;
			}
		}
		return u.href;
	} catch {
		return candidate;
	}
}

export function parseDdgHtml(html: string): SearchHit[] {
	const hits: SearchHit[] = [];
	const blocks = html.split(/class="result results_links/);
	for (const block of blocks.slice(1)) {
		const linkMatch = block.match(/class="result__a"[^>]*href="([^"]+)"/);
		if (!linkMatch) continue;
		const url = resolveDdgUrl(linkMatch[1]);
		if (!isValidHttpUrl(url)) continue;

		const titleMatch = block.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/);
		const title = cleanText(titleMatch ? titleMatch[1] : url, 240) || url;

		const snippetMatch = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|span|div)>/);
		const snippet = cleanText(snippetMatch ? snippetMatch[1] : "", 500);
		hits.push({ title, url, snippet });
	}
	return hits;
}

export function parseDdgLite(html: string): SearchHit[] {
	const hits: SearchHit[] = [];
	const anchorRegex = /<a\b([^>]*class=['"][^'"]*result-link[^'"]*['"][^>]*)>([\s\S]*?)<\/a>/gi;
	const matches = [...html.matchAll(anchorRegex)];
	for (let i = 0; i < matches.length; i++) {
		const m = matches[i];
		const hrefMatch = m[1].match(/\bhref=['"]([^'"]+)['"]/i);
		if (!hrefMatch) continue;
		const url = resolveDdgUrl(hrefMatch[1]);
		if (!isValidHttpUrl(url)) continue;
		const title = cleanText(m[2], 240) || url;
		const nextIdx = i + 1 < matches.length ? (matches[i + 1].index ?? html.length) : html.length;
		const slice = html.slice((m.index ?? 0) + m[0].length, nextIdx);
		const snipMatch = slice.match(/class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i);
		const snippet = cleanText(snipMatch ? snipMatch[1] : "", 500);
		hits.push({ title, url, snippet });
	}
	return hits;
}

export function parseBingRss(xml: string): SearchHit[] {
	const hits: SearchHit[] = [];
	const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
	for (const m of xml.matchAll(itemRegex)) {
		const body = m[1];
		const titleMatch = body.match(/<title>([\s\S]*?)<\/title>/i);
		const linkMatch = body.match(/<link>([\s\S]*?)<\/link>/i);
		const descMatch = body.match(/<description>([\s\S]*?)<\/description>/i);
		if (!linkMatch) continue;
		const url = resolveBingUrl(linkMatch[1]);
		if (!isValidHttpUrl(url)) continue;
		const title = cleanText(titleMatch ? titleMatch[1] : url, 240) || url;
		const snippet = cleanText(descMatch ? descMatch[1] : "", 500);
		hits.push({ title, url, snippet });
	}
	return hits;
}

export function parseWikipediaJson(data: unknown): SearchHit[] {
	if (!data || typeof data !== "object") return [];
	const rows = (data as { query?: { search?: unknown } }).query?.search;
	if (!Array.isArray(rows)) return [];
	const hits: SearchHit[] = [];
	for (const row of rows) {
		if (!row || typeof row !== "object") continue;
		const title = typeof (row as { title?: unknown }).title === "string" ? (row as { title: string }).title.trim() : "";
		if (!title) continue;
		const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
		const snippet = cleanText(typeof (row as { snippet?: unknown }).snippet === "string" ? (row as { snippet: string }).snippet : "", 500);
		hits.push({ title: `${title} — Wikipedia`, url, snippet });
	}
	return hits;
}

function dedupeKey(url: string): string {
	try {
		const u = new URL(url);
		u.hash = "";
		for (const key of [...u.searchParams.keys()]) {
			if (key.startsWith("utm_") || key === "ref" || key === "fbclid" || key === "gclid") {
				u.searchParams.delete(key);
			}
		}
		return `${u.hostname.replace(/^www\./, "").toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.search}`;
	} catch {
		return url.toLowerCase();
	}
}

function buildSignal(parent?: AbortSignal): AbortSignal {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

export interface BuiltinSearchEngine {
	search(query: string, count: number, engines: BuiltinEnginesConfig, signal?: AbortSignal): Promise<{ hits: SearchHit[]; sources: string[] }>;
	clearCache(): void;
}

export function createBuiltinSearchEngine(fetchFn: FetchLike = fetch): BuiltinSearchEngine {
	const cooldownUntil = new Map<string, number>();
	const cache = new Map<string, { expiresAt: number; hits: SearchHit[]; sources: string[] }>();

	const isCoolingDown = (name: string) => (cooldownUntil.get(name) ?? 0) > Date.now();
	const markCooldown = (name: string) => cooldownUntil.set(name, Date.now() + COOLDOWN_MS);

	async function fetchBing(query: string, count: number, signal?: AbortSignal): Promise<SearchHit[]> {
		const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&count=${Math.min(20, Math.max(5, count * 2))}`;
		const resp = await fetchFn(url, {
			headers: { "User-Agent": USER_AGENT, Accept: "application/rss+xml, application/xml, text/xml" },
			signal: buildSignal(signal),
		});
		if (resp.status === 429 || resp.status === 403) {
			markCooldown("bing");
			throw new Error(`Bing RSS HTTP ${resp.status}`);
		}
		if (!resp.ok) throw new Error(`Bing RSS HTTP ${resp.status}`);
		const xml = await resp.text();
		return parseBingRss(xml);
	}

	async function fetchDdg(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
		const headers = {
			"User-Agent": USER_AGENT,
			Accept: "text/html,application/xhtml+xml",
			"Accept-Language": "en-US,en;q=0.9",
		};
		const resp = await fetchFn(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
			headers,
			signal: buildSignal(signal),
		});
		if (resp.status === 202 || resp.status === 429 || resp.status === 403) {
			// Try lite endpoint before marking cooldown
			const liteResp = await fetchFn(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`, {
				headers,
				signal: buildSignal(signal),
			});
			if (!liteResp.ok || liteResp.status === 202) {
				markCooldown("ddg");
				throw new Error(`DuckDuckGo throttled (${resp.status})`);
			}
			const liteHits = parseDdgLite(await liteResp.text());
			if (!liteHits.length) markCooldown("ddg");
			return liteHits;
		}
		if (!resp.ok) throw new Error(`DuckDuckGo HTTP ${resp.status}`);
		const html = await resp.text();
		const hits = parseDdgHtml(html);
		if (!hits.length) {
			const liteResp = await fetchFn(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`, {
				headers,
				signal: buildSignal(signal),
			});
			if (liteResp.ok && liteResp.status !== 202) {
				const liteHits = parseDdgLite(await liteResp.text());
				if (liteHits.length) return liteHits;
			}
			markCooldown("ddg");
		}
		return hits;
	}

	async function fetchWikipedia(query: string, count: number, signal?: AbortSignal): Promise<SearchHit[]> {
		const limit = Math.min(5, Math.max(2, Math.ceil(count / 2)));
		const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${limit}&utf8=1&format=json`;
		const resp = await fetchFn(url, {
			headers: { "User-Agent": "LearnHarnessLocalSearch/0.1 (local educational research)", Accept: "application/json" },
			signal: buildSignal(signal),
		});
		if (!resp.ok) throw new Error(`Wikipedia API HTTP ${resp.status}`);
		return parseWikipediaJson(await resp.json());
	}

	return {
		clearCache() {
			cache.clear();
			cooldownUntil.clear();
		},

		async search(rawQuery: string, rawCount: number, engines: BuiltinEnginesConfig, signal?: AbortSignal) {
			const query = rawQuery.trim();
			const count = Math.min(20, Math.max(1, Math.floor(rawCount || 5)));
			if (!query) return { hits: [], sources: [] };

			const cacheKey = `${query.toLowerCase()}|${count}|${Number(engines.bing)}${Number(engines.ddg)}${Number(engines.wikipedia)}`;
			const cached = cache.get(cacheKey);
			if (cached && cached.expiresAt > Date.now()) {
				return { hits: cached.hits.slice(0, count), sources: [...cached.sources] };
			}

			const tasks: Array<{ name: string; run: () => Promise<SearchHit[]> }> = [];
			if (engines.bing && !isCoolingDown("bing")) tasks.push({ name: "bing", run: () => fetchBing(query, count, signal) });
			if (engines.ddg && !isCoolingDown("ddg")) tasks.push({ name: "ddg", run: () => fetchDdg(query, signal) });
			if (engines.wikipedia) tasks.push({ name: "wikipedia", run: () => fetchWikipedia(query, count, signal) });

			// If all web engines were cooling down, still try them rather than returning nothing
			if (!tasks.length) {
				if (engines.bing) tasks.push({ name: "bing", run: () => fetchBing(query, count, signal) });
				if (engines.ddg) tasks.push({ name: "ddg", run: () => fetchDdg(query, signal) });
			}

			if (!tasks.length) {
				throw new Error("No built-in search engines are enabled in Local Web Search settings.");
			}

			const settled = await Promise.allSettled(tasks.map((t) => t.run()));
			const bySource = new Map<string, SearchHit[]>();
			const errors: string[] = [];

			for (let i = 0; i < settled.length; i++) {
				const res = settled[i];
				const name = tasks[i].name;
				if (res.status === "fulfilled" && res.value.length > 0) {
					bySource.set(name, res.value);
				} else if (res.status === "rejected") {
					errors.push(`${name}: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`);
				}
			}

			// Interleave general web results first (bing + ddg), then supplement with wikipedia
			const merged: SearchHit[] = [];
			const seen = new Set<string>();
			const pushUnique = (hit: SearchHit) => {
				const key = dedupeKey(hit.url);
				if (seen.has(key)) return;
				seen.add(key);
				merged.push(hit);
			};

			const bingHits = bySource.get("bing") ?? [];
			const ddgHits = bySource.get("ddg") ?? [];
			const wikiHits = bySource.get("wikipedia") ?? [];
			const maxWeb = Math.max(bingHits.length, ddgHits.length);
			for (let i = 0; i < maxWeb && merged.length < count; i++) {
				if (i < ddgHits.length && merged.length < count) pushUnique(ddgHits[i]);
				if (i < bingHits.length && merged.length < count) pushUnique(bingHits[i]);
			}
			// Include at least 1 Wikipedia hit if space remains (or if web engines yielded few results)
			for (const hit of wikiHits) {
				if (merged.length >= count) break;
				pushUnique(hit);
			}

			const sources = [...bySource.keys()];
			if (!merged.length && errors.length) {
				throw new Error(`Built-in local search failed (${errors.join("; ")})`);
			}

			if (merged.length) {
				if (cache.size >= CACHE_MAX_ENTRIES) {
					const oldest = cache.keys().next().value;
					if (oldest !== undefined) cache.delete(oldest);
				}
				cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, hits: merged, sources });
			}

			return { hits: merged.slice(0, count), sources };
		},
	};
}
