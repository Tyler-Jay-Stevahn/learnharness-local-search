# Local Web Search for LearnHarness (Proof-of-Concept Plugin + Host API Proposal)

> **NOT FOR PUBLIC CATALOG DISCOVERY:** This plugin depends on a minimal local LearnHarness host patch ([`patches/learnharness-search-provider-api.patch`](patches/learnharness-search-provider-api.patch)) that adds `ctx.registerSearchProvider(...)` to Plugin API v1. Do **not** tag this repository with `learnharness-plugin` or distribute it for unpatched LearnHarness installs unless upstream LearnHarness adopts a native search-provider plugin hook.

---

## Purpose

LearnHarness already has a clean, pluggable `SearchProvider` port (`src/core/search.ts`) for the native `research` sub-agent, but today only the six hardcoded cloud API-key engines (`tavily`, `brave`, `exa`, `firecrawl`, `ollama`, `deepseek-search`) can satisfy it. Plugins cannot register a local or custom search backend for `research` without either duplicating the entire researcher sub-agent or monkey-patching host internals.

This repository demonstrates a working, zero-key, no-Docker local search plugin (`local-search`) backed by the smallest possible host patch (`+109 / -19` lines across 8 files) so LearnHarness's native `research` sub-agent and Settings UI can use plugin-contributed search engines cleanly.

### What the plugin provides
1. **Built-in Multi-Engine (Default — zero setup, all OSes):** Pure Node.js `fetch` metasearch combining DuckDuckGo (HTML + Lite fallback with throttling cooldown), Bing RSS, and Wikipedia API with URL deduplication and a short in-memory cache.
2. **Managed Native SearXNG (Optional — Linux & macOS, no Docker):** One-click install inside `data/searxng/` via `uv`/`python3` + `granian`, auto-generated `settings.yml` (`formats: [html, json]`, `limiter: false`, bound to `127.0.0.1:<port>`), autostart with LearnHarness in `activate()`, and clean shutdown in `cleanup()`.
3. **External SearXNG URL (All OSes):** Connect to any existing local or LAN SearXNG instance with JSON output enabled.
4. **Live Settings toggle:** Enable/disable search live in **Settings → Local Web Search** without uninstalling, plus a live test-search panel.

---

## Line-by-Line Justification of the LearnHarness Host Patch

Every line changed in [`patches/learnharness-search-provider-api.patch`](patches/learnharness-search-provider-api.patch) (verified cleanly against [`amosblomqvist/learnharness`](https://github.com/amosblomqvist/learnharness) **v0.9.3**, commit [`721c1c04`](https://github.com/amosblomqvist/learnharness/commit/721c1c04)) is justified below. The goal of this patch was **minimal invasive footprint** while preserving 100% of LearnHarness's existing search semantics (existing six-engine preference order, explicit pin precedence, honest unavailability when disabled, zero regressions across existing search, settings, and plugin-host test suites).

---

### 1. `src/core/plugins.ts` (+9 lines) — Public Plugin API Contract

```ts
+import type { SearchHit } from "./search.ts";
```
* **Why:** Reuses LearnHarness's existing browser-safe `SearchHit` contract (`{ title, url, snippet }`) instead of inventing a duplicate result shape. Type-only import keeps `core/` side-effect free.

```ts
+/** Local/custom web-search engine contributed by a plugin for the native researcher. */
+export interface PluginSearchProvider {
+	id: string;
+	label: string;
+	search(query: string, count: number, signal?: AbortSignal): Promise<SearchHit[]>;
+}
```
* **Why:** Defines the minimal contract a plugin needs to satisfy the existing `SearchProvider` port:
  * `id`: stable identifier used for Settings pinning and deduplication within an activation.
  * `label`: human-readable name shown in **Settings → Providers → Search**, **Settings → Agent → Search engine**, and the `/api/search` reason line.
  * `search(query, count, signal?)`: matches `SearchProvider.search` including its optional `AbortSignal` so in-flight plugin searches abort cleanly when a research job cancels.

```ts
+	/** Register a web-search provider for the native researcher when no built-in key is configured. */
+	registerSearchProvider(provider: PluginSearchProvider): () => void;
```
* **Why:** Exposes the registration method on `PluginBackendContext` using the exact same `registerX(...) => unregister` convention as `registerTools`, `registerInstructions`, `registerQuestionType`, and `registerProblemType`. Returning an unregister callback allows plugins to toggle search on/off live from their own Settings page without requiring a server restart.

---

### 2. `src/core/search.ts` (+4 / -2 lines) — Search Port Types

```ts
 export interface SearchProvider {
-	id: SearchEngineId;
+	id: SearchEngineId | (string & {});
 	search(query: string, count: number, signal?: AbortSignal): Promise<SearchHit[]>;
 }
```
* **Why:** `SearchEngineId` is derived from the static `SEARCH_ENGINES` tuple (`"tavily" | "brave" | "exa" | "firecrawl" | "ollama" | "deepseek-search"`). Widening `id` to `SearchEngineId | (string & {})` preserves IDE autocomplete for built-in IDs while allowing runtime plugin provider IDs (like `"local-search"`) to satisfy `SearchProvider` cleanly.

```ts
 export interface SearchStatus {
 	available: boolean;
 	/** The active engine (null when unavailable). */
-	engine: SearchEngineId | null;
+	engine: SearchEngineId | (string & {}) | null;
 	/** The one-line reason for the state (status text for the UI). */
 	reason: string;
+	/** Active plugin-contributed search engines, if any. */
+	plugins?: Array<{ id: string; label: string }>;
 }
```
* **Why:**
  * Widening `engine` lets `/api/search` honestly report the active plugin engine ID when a plugin provider is selected or auto-activated.
  * Adding optional `plugins?: Array<{ id, label }>` lets the browser Settings UI discover active plugin search providers through the existing `/api/search` endpoint without adding a new HTTP route. Because it is optional and omitted when no plugin providers are registered, existing `/api/search` payloads and tests remain byte-for-byte unchanged.

---

### 3. `src/server/plugin-host.ts` (+29 / -2 lines) — Activation-Scoped Lifecycle & Host Registry

```ts
-import type { ..., PluginNotification, PluginToolContext, PluginTools } from "../core/plugins.ts";
+import type { ..., PluginNotification, PluginSearchProvider, PluginToolContext, PluginTools } from "../core/plugins.ts";
```
* **Why:** Type-only import for the new `PluginSearchProvider` interface.

```ts
 interface Activation {
 	...
 	tools: Set<Tools>;
+	searchProviders: Map<string, PluginSearchProvider>;
```
```ts
-const activation: Activation = { ..., tools: new Set(), questions: new Map(), ... };
+const activation: Activation = { ..., tools: new Set(), searchProviders: new Map(), questions: new Map(), ... };
```
* **Why:** Anchors registered search providers to the plugin's `Activation` object (the same lifecycle boundary used by `handlers`, `tools`, `questions`, and `problems`). When a plugin is disabled, reloaded, crashes during activation, or enters Restricted mode, its activation is discarded and its search providers immediately vanish — no stale provider leaks.

```ts
+registerSearchProvider(provider: PluginSearchProvider) {
+	requireLive();
+	if (!provider || typeof provider.id !== "string" || !provider.id.trim() || typeof provider.label !== "string" || !provider.label.trim() || typeof provider.search !== "function") {
+		throw new Error("Plugin search provider requires id, label, and search function");
+	}
+	const id = provider.id.trim();
+	if (activation.searchProviders.has(id)) throw new Error(`Duplicate plugin search provider: ${id}`);
+	const registered: PluginSearchProvider = { id, label: provider.label.trim(), search: provider.search.bind(provider) };
+	activation.searchProviders.set(id, registered);
+	if (activation.ready) change();
+	return () => {
+		if (activation.searchProviders.get(id) !== registered) return;
+		activation.searchProviders.delete(id);
+		if (activation.ready && live(pkg, activation)) change();
+	};
+},
```
* **Why (line by line):**
  * `requireLive()`: matches every other registration method — refuses late registration after deactivation/abort.
  * Shape validation (`id`, `label`, `search`): fails fast on malformed plugin registrations instead of throwing mid-research turn.
  * Duplicate ID guard (`activation.searchProviders.has(id)`): matches `registerQuestionType` / `registerProblemType` semantics.
  * `provider.search.bind(provider)` and trimmed copies: isolates host state from later mutation of the caller's object.
  * `if (activation.ready) change()`: emits `plugins-changed` when a plugin toggles search registration mid-session.
  * Identity-checked unregister (`activation.searchProviders.get(id) !== registered`): ensures an old/stale unregister callback cannot remove a newer registration.

```ts
+searchProviders(): PluginSearchProvider[] {
+	if (disposed) return [];
+	const out: PluginSearchProvider[] = [];
+	for (const pkg of packages.values()) {
+		const a = pkg.activation;
+		if (!pkg.info.enabled || !a?.ready || !live(pkg, a)) continue;
+		for (const provider of a.searchProviders.values()) out.push(provider);
+	}
+	return out;
+},
```
* **Why:** Provides a synchronous, read-only snapshot of currently live plugin search providers. Checking `disposed`, `pkg.info.enabled`, `a?.ready`, and `live(pkg, a)` guarantees disabled, errored, or half-initialized plugins never serve search requests.

---

### 4. `src/server/search.ts` (+34 / -7 lines) — Live Resolution & Adapter Composition

```ts
+import type { PluginSearchProvider } from "../core/plugins.ts";
```
```ts
+function pluginSearchProviders(): PluginSearchProvider[] {
+	const g = globalThis as typeof globalThis & { __lhPlugins?: { host: { searchProviders(): PluginSearchProvider[] } } };
+	return g.__lhPlugins?.host.searchProviders() ?? [];
+}
```
* **Why:** LearnHarness's `searchStatus()`, `searchAvailable()`, and `searchProvider()` are synchronous functions called directly by routes, tool registries, and the job runner. Reading the existing process-global `__lhPlugins` registry (already used by `src/server/plugins.ts` to share the host across Next.js route bundles) avoids converting every caller to `async` and avoids importing `src/server/plugins.ts` directly (which would pull heavy store/runtime dependencies into isolated unit tests like `tests/search.test.ts`). When no plugin host is booted (e.g., in unit tests), it cleanly returns `[]`.

```ts
 export function searchStatus(): SearchStatus {
-	const { available, engine, reason } = resolveSearchEngineFor(
-		effectiveSettings().agent.search?.engine,
-		engineKeys(),
-	);
-	return { available, engine, reason };
+	const pinned = effectiveSettings().agent.search?.engine as string | undefined;
+	const plugins = pluginSearchProviders();
+	const pluginList = plugins.length ? plugins.map(({ id, label }) => ({ id, label })) : undefined;
+	if (pinned) {
+		const pinnedPlugin = plugins.find((p) => p.id === pinned);
+		if (pinnedPlugin) {
+			return { available: true, engine: pinnedPlugin.id, reason: `search engine: ${pinnedPlugin.label} (plugin)`, plugins: pluginList };
+		}
+	}
+	const { available, engine, reason } = resolveSearchEngineFor(pinned as SearchEngineId | undefined, engineKeys());
+	if (!available && !pinned && plugins[0]) {
+		return { available: true, engine: plugins[0].id, reason: `search engine: ${plugins[0].label} (plugin)`, plugins: pluginList };
+	}
+	return pluginList ? { available, engine, reason, plugins: pluginList } : { available, engine, reason };
 }
```
* **Why:** Preserves every existing owner decision in `resolveSearchEngineFor`:
  1. **Explicit pin to a plugin engine:** If the user pinned a plugin engine and it is currently live, report it as available with `(plugin)` in the reason line.
  2. **Explicit pin to a built-in engine (e.g., `"tavily"`):** Falls through to `resolveSearchEngineFor` — if its key is missing, it **still refuses to silently fall back** to a plugin engine, honoring LearnHarness's no-silent-fallback contract.
  3. **Automatic (unpinned):** Built-in keyed engines retain their exact existing priority (`Tavily → Brave → Exa → Firecrawl → Ollama → DeepSeek Search`). If no cloud key is configured and a plugin search provider is registered, the plugin activates automatically.
  4. **Plugin metadata (`plugins`):** Attached whenever at least one plugin provider is active so Settings UI can list it even if a cloud key is also configured.

```ts
 export function searchProvider(): SearchProvider | null {
-	const resolved = resolveSearchEngineFor(effectiveSettings().agent.search?.engine, engineKeys());
-	if (!resolved.available || !resolved.key) return null;
+	const pinned = effectiveSettings().agent.search?.engine as string | undefined;
+	const plugins = pluginSearchProviders();
+	if (pinned) {
+		const pinnedPlugin = plugins.find((p) => p.id === pinned);
+		if (pinnedPlugin) return { id: pinnedPlugin.id, search: (query, count, signal) => pinnedPlugin.search(query, count, signal) };
+	}
+	const resolved = resolveSearchEngineFor(pinned as SearchEngineId | undefined, engineKeys());
+	if (!resolved.available || !resolved.key) {
+		if (!pinned && plugins[0]) {
+			const plugin = plugins[0];
+			return { id: plugin.id, search: (query, count, signal) => plugin.search(query, count, signal) };
+		}
+		return null;
+	}
```
* **Why:** Mirrors `searchStatus()` identically so the availability signal and the live `web_search` execution adapter can never diverge. Wrapping `plugin.search` inside `{ id, search }` returns a clean `SearchProvider` instance per call, so toggling the plugin off in Settings immediately takes effect on the next researcher tool call without restarting LearnHarness.

---

### 5. `src/core/settings.ts` (+5 / -1 lines) — Preserving Pinned Plugin Engine on Read

```ts
 	if (raw.search !== null && typeof raw.search === "object" && !Array.isArray(raw.search)) {
 		const engine = (raw.search as Record<string, unknown>).engine;
-		if (isSearchEngineId(engine)) out.search = { engine };
+		const g = globalThis as typeof globalThis & { __lhPlugins?: { host: { searchProviders(): Array<{ id: string }> } } };
+		const pluginIds = g.__lhPlugins?.host.searchProviders().map((p) => p.id) ?? [];
+		if (isSearchEngineId(engine) || (typeof engine === "string" && pluginIds.includes(engine))) {
+			out.search = { engine: engine as SearchEngineId };
+		}
 	}
```
* **Why:** `sanitizeAgent` strips unknown `agent.search.engine` values on read. Without accepting registered plugin IDs here, explicitly selecting a plugin engine in **Settings → Agent → Search engine** would be dropped when `settings.json` is read back. If the plugin is later uninstalled/disabled, `sanitizeAgent`'s existing lenient-read behavior automatically drops the stale pin and returns to Automatic. *(See "Suggested Upstream Refinements" below for a cleaner, `core/`-pure alternative.)*

---

### 6. `src/server/settings-body.ts` (+5 / -3 lines) — Accepting Pinned Plugin Engine on `PUT /api/settings`

```ts
-import { isSearchEngineId, SEARCH_ENGINES } from "../core/search.ts";
+import { isSearchEngineId, SEARCH_ENGINES, type SearchEngineId } from "../core/search.ts";
```
```ts
 		if (search.engine !== undefined) {
-			if (!isSearchEngineId(search.engine)) {
+			const g = globalThis as typeof globalThis & { __lhPlugins?: { host: { searchProviders(): Array<{ id: string }> } } };
+			const pluginIds = g.__lhPlugins?.host.searchProviders().map((p) => p.id) ?? [];
+			if (!isSearchEngineId(search.engine) && !(typeof search.engine === "string" && pluginIds.includes(search.engine))) {
 				return { ok: false, error: `search.engine must be ${SEARCH_ENGINES.map((engine) => `"${engine.id}"`).join(", ")}` };
 			}
-			settings.search = { engine: search.engine };
+			settings.search = { engine: search.engine as SearchEngineId };
 		}
```
* **Why:** `parseAgentSettingsBody` is the strict write-side validator for `PUT /api/settings`. Without permitting currently registered plugin search engine IDs, clicking a plugin option in **Settings → Agent → Search engine** would fail with HTTP 400. Arbitrary invalid strings are still strictly rejected.

---

### 7. `components/settings/agent-section.tsx` (+10 / -4 lines) — Search Engine Dropdown UI

```tsx
-	const [search, setSearch] = useState<{ available: boolean; engine: string | null; reason: string } | null>(null);
+	const [search, setSearch] = useState<{ available: boolean; engine: string | null; reason: string; plugins?: Array<{ id: string; label: string }> } | null>(null);
```
```tsx
-			.then((body: { available: boolean; engine: string | null; reason: string }) => setSearch(body))
+			.then((body: { available: boolean; engine: string | null; reason: string; plugins?: Array<{ id: string; label: string }> }) => setSearch(body))
```
* **Why:** Extends the local `/api/search` response state to keep the optional `plugins` array returned by the server.

```tsx
-					const anyKey = SEARCH_ENGINES.some(({ id }) => engineKeys[id] === true);
+					const anyKey = SEARCH_ENGINES.some(({ id }) => engineKeys[id] === true) || Boolean(search?.available);
```
* **Why:** Previously the **Search engine** row and trigger were dimmed/disabled whenever none of the six cloud API keys were set. Adding `|| Boolean(search?.available)` activates the row when a keyless plugin search provider is live (while keeping it dimmed when neither keys nor plugin providers exist, so `tests/research-settings.test.tsx` continues passing unchanged).

```tsx
-									value={SEARCH_ENGINES.find(({ id }) => id === engine)?.label ?? ""}
+									value={SEARCH_ENGINES.find(({ id }) => id === engine)?.label ?? search?.plugins?.find(({ id }) => id === engine)?.label ?? ""}
```
* **Why:** Displays the plugin's human-readable label on the dropdown trigger when the user pins a plugin search engine.

```tsx
+										{(search?.plugins ?? []).map(({ id, label }) =>
+											engineOption(id as SearchEngineId, label, engine === id, true, () => {
+												onSectionChange(composeSearchEngine(agent, id as SearchEngineId));
+												setOpenMenu(null);
+											}),
+										)}
```
* **Why:** Appends active plugin search providers into the **Search engine** dropdown using the exact same `engineOption` helper (marked available/`true`), allowing users to switch between Automatic, cloud engines, and plugin search engines from one menu.

---

### 8. `components/settings/keys-section.tsx` (+13 lines) — Providers → Search Visibility

```tsx
+	const [pluginSearch, setPluginSearch] = useState<Array<{ id: string; label: string }>>([]);
```
```tsx
+	useEffect(() => {
+		fetch("/api/search")
+			.then((r) => (r.ok ? r.json() : null))
+			.then((body: { plugins?: Array<{ id: string; label: string }> } | null) => setPluginSearch(body?.plugins ?? []))
+			.catch(() => setPluginSearch([]));
+	}, []);
```
```tsx
 			<SettingsGroup label="Search" testid="group-search">
+				{pluginSearch.map((p) => (
+					<div key={`plugin-${p.id}`} data-testid={`key-plugin-${p.id}`} className="flex items-center justify-between gap-2 rounded-sm px-1 py-1.5">
+						<span className="truncate font-ui text-xs text-foreground">{p.label}</span>
+						<span className="shrink-0 font-ui text-[11px] text-emerald-600 dark:text-emerald-400">Active (plugin)</span>
+					</div>
+				))}
```
* **Why:** Users naturally check **Settings → Providers → Search** to see which search providers are configured. Because plugin search providers don't have API keys in `auth.json`, they previously didn't appear there at all. Reading `/api/search` on mount and rendering active plugin providers at the top of `<SettingsGroup label="Search">` gives immediate visual confirmation without adding a fake API-key row to `auth.json`.

---

## Suggested Upstream Refinements (For Official Adoption)

To keep this PoC diff tiny and easy to review, a few shortcuts were taken that an official LearnHarness implementation would likely want to polish:

1. **Preserve `src/core/settings.ts` purity:** Instead of reading `globalThis.__lhPlugins` inside `src/core/settings.ts`, `sanitizeAgent` could accept a bounded plugin engine ID format (e.g., `plugin:<pluginId>:<providerId>`) or receive known plugin IDs via an optional parameter, keeping `src/core/` 100% free of server globals.
2. **Namespace provider IDs by owning plugin:** Prefixing registered IDs with the plugin's manifest ID (e.g., `${manifest.id}:${provider.id}`) prevents two different community plugins from colliding on the same provider ID.
3. **Host-side hit normalization:** Wrapping `provider.search(query, count, signal)` results in `src/server/search.ts` through the existing `searchHit()` helper guarantees every plugin respects LearnHarness's `http(s)`-only URL check and 500-char snippet cap (cancellation via `signal` is already forwarded).
4. **First-class `AgentSettings.search.engine` type:** Widen `AgentSettings["search"]["engine"]` to `SearchEngineId | (string & {})` instead of casting `as SearchEngineId`, and include active plugin IDs in `settings-body.ts`'s error message.
5. **Live SSE refresh in Settings:** Re-fetching `/api/search` on `plugins-changed` events in `AgentSection` and `KeysSection` would reflect plugin enable/disable toggles live even while those Settings tabs stay open.

---

## Local Build & Installation (For Testing With the Patch)

1. Apply the host patch to LearnHarness:
   ```bash
   cd ~/learnharness
   git apply ~/learnharness-local-search/patches/learnharness-search-provider-api.patch
   ```
2. Build and install the plugin into LearnHarness's plugins directory:
   ```bash
   cd ~/learnharness-local-search
   npm ci
   npm run install:local -- "$HOME/learnharness/data/plugins"
   ```
3. Restart LearnHarness, open **Settings → Community plugins**, click **Refresh**, and enable **Local Web Search**.
4. Open **Settings → Local Web Search** to test live queries, toggle search on/off, or switch to **Managed Local SearXNG** (one-click native install + autostart, no Docker).
