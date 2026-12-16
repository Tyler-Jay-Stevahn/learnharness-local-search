/** Shared types, defaults, and validators for Local Web Search plugin. */

export interface SearchHit {
	title: string;
	url: string;
	snippet: string;
}

export type SearchBackendMode = "builtin" | "searxng-managed" | "searxng-external";

export interface BuiltinEnginesConfig {
	ddg: boolean;
	bing: boolean;
	wikipedia: boolean;
}

export interface LocalSearchSettings {
	enabled: boolean;
	mode: SearchBackendMode;
	autostartSearxng: boolean;
	searxngPort: number;
	externalSearxngUrl: string;
	fallbackToBuiltin: boolean;
	builtinEngines: BuiltinEnginesConfig;
}

export type SearxngPhase = "not-installed" | "installing" | "stopped" | "starting" | "running" | "error";

export interface SearxngRuntimeStatus {
	phase: SearxngPhase;
	supported: boolean;
	supportNote?: string;
	installed: boolean;
	url: string;
	message?: string;
	error?: string;
	pid?: number;
	pythonTool?: string | null;
}

export interface LocalSearchStatus {
	settings: LocalSearchSettings;
	hostSupported: boolean;
	providerRegistered: boolean;
	activeLabel: string;
	searxng: SearxngRuntimeStatus;
}

export interface TestSearchResponse {
	ok: boolean;
	backend: string;
	durationMs: number;
	hits: SearchHit[];
	error?: string;
}

export const SEARXNG_PORT_MIN = 1024;
export const SEARXNG_PORT_MAX = 65535;
export const DEFAULT_SEARXNG_PORT = 8890;
export const DEFAULT_EXTERNAL_SEARXNG_URL = "http://127.0.0.1:8080";

export const DEFAULT_LOCAL_SEARCH_SETTINGS: LocalSearchSettings = {
	enabled: true,
	mode: "builtin",
	autostartSearxng: true,
	searxngPort: DEFAULT_SEARXNG_PORT,
	externalSearxngUrl: DEFAULT_EXTERNAL_SEARXNG_URL,
	fallbackToBuiltin: true,
	builtinEngines: {
		ddg: true,
		bing: true,
		wikipedia: true,
	},
};

export function isSearchBackendMode(value: unknown): value is SearchBackendMode {
	return value === "builtin" || value === "searxng-managed" || value === "searxng-external";
}

export function clampPort(value: unknown, fallback = DEFAULT_SEARXNG_PORT): number {
	const n = typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value, 10) : NaN;
	if (!Number.isFinite(n)) return fallback;
	return Math.min(SEARXNG_PORT_MAX, Math.max(SEARXNG_PORT_MIN, Math.floor(n)));
}

export function normalizeBaseUrl(raw: unknown, fallback = DEFAULT_EXTERNAL_SEARXNG_URL): string {
	if (typeof raw !== "string") return fallback;
	const trimmed = raw.trim().replace(/\/+$/, "");
	if (!trimmed) return fallback;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fallback;
		return parsed.toString().replace(/\/+$/, "");
	} catch {
		return fallback;
	}
}

export function normalizeSettings(raw: unknown): LocalSearchSettings {
	const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const eng = obj.builtinEngines && typeof obj.builtinEngines === "object" ? (obj.builtinEngines as Record<string, unknown>) : {};
	const ddg = typeof eng.ddg === "boolean" ? eng.ddg : DEFAULT_LOCAL_SEARCH_SETTINGS.builtinEngines.ddg;
	const bing = typeof eng.bing === "boolean" ? eng.bing : DEFAULT_LOCAL_SEARCH_SETTINGS.builtinEngines.bing;
	const wikipedia = typeof eng.wikipedia === "boolean" ? eng.wikipedia : DEFAULT_LOCAL_SEARCH_SETTINGS.builtinEngines.wikipedia;

	return {
		enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_LOCAL_SEARCH_SETTINGS.enabled,
		mode: isSearchBackendMode(obj.mode) ? obj.mode : DEFAULT_LOCAL_SEARCH_SETTINGS.mode,
		autostartSearxng: typeof obj.autostartSearxng === "boolean" ? obj.autostartSearxng : DEFAULT_LOCAL_SEARCH_SETTINGS.autostartSearxng,
		searxngPort: clampPort(obj.searxngPort, DEFAULT_LOCAL_SEARCH_SETTINGS.searxngPort),
		externalSearxngUrl: normalizeBaseUrl(obj.externalSearxngUrl, DEFAULT_LOCAL_SEARCH_SETTINGS.externalSearxngUrl),
		fallbackToBuiltin: typeof obj.fallbackToBuiltin === "boolean" ? obj.fallbackToBuiltin : DEFAULT_LOCAL_SEARCH_SETTINGS.fallbackToBuiltin,
		builtinEngines: { ddg, bing, wikipedia },
	};
}

export function modeLabel(mode: SearchBackendMode): string {
	switch (mode) {
		case "builtin":
			return "Built-in Multi-Engine";
		case "searxng-managed":
			return "Managed Local SearXNG";
		case "searxng-external":
			return "External SearXNG";
	}
}
