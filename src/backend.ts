/** LearnHarness Local Web Search backend entrypoint. */
import type { PluginBackendContext } from "learnharness-plugin-api";
import { createBuiltinSearchEngine } from "./builtin-search.ts";
import { createSearxngManager, querySearxng } from "./searxng-manager.ts";
import { createSettingsStore } from "./settings-store.ts";
import {
	modeLabel,
	type LocalSearchSettings,
	type LocalSearchStatus,
	type SearchHit,
	type TestSearchResponse,
} from "./shared.ts";

export function activate(ctx: PluginBackendContext) {
	const settingsStore = createSettingsStore(ctx.dataDirectory);
	const builtin = createBuiltinSearchEngine();
	const hostSupported = typeof ctx.registerSearchProvider === "function";

	let unregisterProvider: (() => void) | null = null;

	const searxng = createSearxngManager({
		dataDirectory: ctx.dataDirectory,
		initialPort: settingsStore.read().searxngPort,
		onStatusChange: () => {
			if (!ctx.signal.aborted) {
				ctx.events.emit("status", buildStatus());
			}
		},
	});

	const executeSearch = async (
		query: string,
		count: number,
		signal?: AbortSignal,
	): Promise<{ hits: SearchHit[]; backend: string }> => {
		const settings = settingsStore.read();
		if (settings.mode === "searxng-external") {
			try {
				const hits = await querySearxng(settings.externalSearxngUrl, query, count, signal);
				return { hits, backend: `External SearXNG (${settings.externalSearxngUrl})` };
			} catch (err) {
				if (!settings.fallbackToBuiltin) throw err;
				const fb = await builtin.search(query, count, settings.builtinEngines, signal);
				return { hits: fb.hits, backend: `Built-in fallback (${fb.sources.join(", ") || "none"})` };
			}
		}

		if (settings.mode === "searxng-managed") {
			if (searxng.isInstalled() && !searxng.isRunning()) {
				// Auto-boot on demand if installed and user enabled it
				await searxng.start(settings.searxngPort);
			}
			if (searxng.isRunning()) {
				try {
					const hits = await querySearxng(searxng.status().url, query, count, signal);
					return { hits, backend: `Managed SearXNG (${searxng.status().url})` };
				} catch (err) {
					if (!settings.fallbackToBuiltin) throw err;
				}
			} else if (!settings.fallbackToBuiltin) {
				throw new Error(
					searxng.status().error ??
						"Managed SearXNG is not running. Install/start it in Settings → Local Web Search, or enable Built-in fallback.",
				);
			}
			const fb = await builtin.search(query, count, settings.builtinEngines, signal);
			return { hits: fb.hits, backend: `Built-in fallback (${fb.sources.join(", ") || "none"})` };
		}

		const res = await builtin.search(query, count, settings.builtinEngines, signal);
		return { hits: res.hits, backend: `Built-in (${res.sources.join(", ") || "none"})` };
	};

	const syncRegistration = (settings: LocalSearchSettings) => {
		if (!hostSupported) return;
		if (unregisterProvider) {
			unregisterProvider();
			unregisterProvider = null;
		}
		if (settings.enabled && !ctx.signal.aborted) {
			unregisterProvider = ctx.registerSearchProvider({
				id: "local-search",
				label: `Local Search (${modeLabel(settings.mode)})`,
				async search(query, count, signal) {
					const { hits } = await executeSearch(query, count, signal);
					return hits;
				},
			});
		}
	};

	const buildStatus = (): LocalSearchStatus => {
		const settings = settingsStore.read();
		return {
			settings,
			hostSupported,
			providerRegistered: unregisterProvider !== null,
			activeLabel: modeLabel(settings.mode),
			searxng: searxng.status(),
		};
	};

	const initial = settingsStore.read();
	syncRegistration(initial);

	// Autostart managed SearXNG with the LearnHarness webapp when configured & installed
	if (initial.enabled && initial.mode === "searxng-managed" && initial.autostartSearxng && searxng.isInstalled()) {
		void searxng.start(initial.searxngPort).catch(() => {});
	}

	ctx.cleanup(async () => {
		if (unregisterProvider) {
			unregisterProvider();
			unregisterProvider = null;
		}
		await searxng.cancelInstall().catch(() => {});
		await searxng.stop().catch(() => {});
	});

	ctx.handle("getStatus", () => buildStatus());

	ctx.handle("saveSettings", async (input) => {
		const prev = settingsStore.read();
		const next = settingsStore.patch(input);
		builtin.clearCache();
		syncRegistration(next);

		// Manage SearXNG lifecycle smoothly on settings changes
		if (next.mode === "searxng-managed" && next.enabled) {
			if (prev.searxngPort !== next.searxngPort && searxng.isRunning()) {
				void searxng.restart(next.searxngPort).catch(() => {});
			} else if (next.autostartSearxng && searxng.isInstalled() && !searxng.isRunning()) {
				void searxng.start(next.searxngPort).catch(() => {});
			}
		} else if ((!next.enabled || next.mode !== "searxng-managed") && searxng.isRunning()) {
			await searxng.stop();
		}

		const status = buildStatus();
		ctx.events.emit("status", status);
		return status;
	});

	ctx.handle("installSearxng", () => {
		const port = settingsStore.read().searxngPort;
		void searxng.install(port).catch(() => {});
		return buildStatus();
	});

	ctx.handle("cancelInstall", async () => {
		await searxng.cancelInstall();
		return buildStatus();
	});

	ctx.handle("removeSearxng", async () => {
		await searxng.remove();
		return buildStatus();
	});

	ctx.handle("startSearxng", async () => {
		await searxng.start(settingsStore.read().searxngPort);
		return buildStatus();
	});

	ctx.handle("stopSearxng", async () => {
		await searxng.stop();
		return buildStatus();
	});

	ctx.handle("restartSearxng", async () => {
		await searxng.restart(settingsStore.read().searxngPort);
		return buildStatus();
	});

	ctx.handle("testSearch", async (input): Promise<TestSearchResponse> => {
		const rec = input && typeof input === "object" ? (input as { query?: unknown; count?: unknown }) : {};
		const query = typeof rec.query === "string" ? rec.query.trim() : "";
		const count = typeof rec.count === "number" ? rec.count : 5;
		if (!query) {
			return { ok: false, backend: "none", durationMs: 0, hits: [], error: "Enter a query to test." };
		}
		const start = Date.now();
		try {
			const { hits, backend } = await executeSearch(query, count, ctx.signal);
			return { ok: true, backend, durationMs: Date.now() - start, hits };
		} catch (err) {
			return {
				ok: false,
				backend: modeLabel(settingsStore.read().mode),
				durationMs: Date.now() - start,
				hits: [],
				error: err instanceof Error ? err.message : String(err),
			};
		}
	});
}
