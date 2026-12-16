/** Settings UI for Local Web Search plugin using native LearnHarness ctx.ui controls. */
import type {
	PluginBadgeProps,
	PluginButtonProps,
	PluginInputProps,
	PluginSelectProps,
	PluginToggleProps,
	PluginUi,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
	clampPort,
	isSearchBackendMode,
	modeLabel,
	normalizeBaseUrl,
	SEARXNG_PORT_MAX,
	SEARXNG_PORT_MIN,
	type LocalSearchSettings,
	type LocalSearchStatus,
	type SearchBackendMode,
	type TestSearchResponse,
} from "./shared.ts";

export interface SettingsViewDeps {
	ui: PluginUi;
	getStatus: () => Promise<LocalSearchStatus>;
	saveSettings: (patch: Partial<LocalSearchSettings>) => Promise<LocalSearchStatus>;
	installSearxng: () => Promise<LocalSearchStatus>;
	cancelInstall: () => Promise<LocalSearchStatus>;
	removeSearxng: () => Promise<LocalSearchStatus>;
	startSearxng: () => Promise<LocalSearchStatus>;
	stopSearxng: () => Promise<LocalSearchStatus>;
	restartSearxng: () => Promise<LocalSearchStatus>;
	testSearch: (query: string) => Promise<TestSearchResponse>;
	subscribeStatus: (listener: (status: LocalSearchStatus) => void) => () => void;
}

function createRow(title: string, hint = ""): {
	row: HTMLDivElement;
	hintEl: HTMLSpanElement;
	controls: HTMLDivElement;
} {
	const row = document.createElement("div");
	row.className = "lh-lsearch-row";
	const labelWrap = document.createElement("div");
	labelWrap.className = "lh-lsearch-row-label";
	const titleEl = document.createElement("span");
	titleEl.className = "lh-lsearch-row-title";
	titleEl.textContent = title;
	const hintEl = document.createElement("span");
	hintEl.className = "lh-lsearch-hint";
	hintEl.textContent = hint;
	labelWrap.append(titleEl, hintEl);

	const controls = document.createElement("div");
	controls.className = "lh-lsearch-row-controls";
	row.append(labelWrap, controls);
	return { row, hintEl, controls };
}

function createSection(heading: string): HTMLDivElement {
	const section = document.createElement("div");
	section.className = "lh-lsearch-section";
	const title = document.createElement("div");
	title.className = "lh-lsearch-section-title";
	title.textContent = heading;
	section.appendChild(title);
	return section;
}

function searxBadgeProps(status: LocalSearchStatus): PluginBadgeProps {
	switch (status.searxng.phase) {
		case "running":
			return { text: "Running", color: "#22c55e" };
		case "starting":
			return { text: "Starting…", color: "#eab308" };
		case "installing":
			return { text: "Installing…", color: "#3b82f6" };
		case "stopped":
			return { text: "Stopped" };
		case "error":
			return { text: "Error", color: "#ef4444" };
		default:
			return { text: "Not installed" };
	}
}

export function mountSettingsView(container: HTMLElement, signal: AbortSignal, deps: SettingsViewDeps): () => void {
	const { ui } = deps;
	let status: LocalSearchStatus | null = null;
	let busy = false;
	let portDraft = "";
	let portDirty = false;
	let urlDraft = "";
	let urlDirty = false;
	let testQuery = "TypeScript generics";
	let testing = false;
	let lastError: string | null = null;

	const root = document.createElement("div");
	root.className = "lh-lsearch-settings";
	container.appendChild(root);

	// ─── Patch warning banner (only shown on unpatched LearnHarness) ───
	const patchBanner = document.createElement("div");
	patchBanner.className = "lh-lsearch-banner";
	patchBanner.hidden = true;
	patchBanner.textContent =
		"This LearnHarness host does not expose registerSearchProvider. Apply patches/learnharness-search-provider-api.patch to LearnHarness and restart the server so native research can use this plugin.";
	root.appendChild(patchBanner);

	// ─── General section ───
	const generalSection = createSection("Local Web Search");
	root.appendChild(generalSection);

	const enabledRow = createRow("Enable local search", "Registers a keyless local web search engine for LearnHarness research.");
	const statusBadgeSlot = document.createElement("span");
	const enabledToggleSlot = document.createElement("span");
	enabledRow.controls.append(statusBadgeSlot, enabledToggleSlot);
	generalSection.appendChild(enabledRow.row);

	const modeRow = createRow("Search backend", "Built-in works immediately on all OSes; Managed SearXNG runs natively without Docker.");
	const modeSelectSlot = document.createElement("span");
	modeRow.controls.appendChild(modeSelectSlot);
	generalSection.appendChild(modeRow.row);

	// ─── Managed SearXNG section ───
	const managedSection = createSection("Managed Native SearXNG (No Docker)");
	root.appendChild(managedSection);

	const searxStatusRow = createRow("SearXNG runtime", "Self-contained Python/granian instance inside this plugin's data folder.");
	const searxBadgeSlot = document.createElement("span");
	const searxPrimaryBtnSlot = document.createElement("span");
	const searxSecondaryBtnSlot = document.createElement("span");
	const searxRemoveBtnSlot = document.createElement("span");
	searxStatusRow.controls.append(searxBadgeSlot, searxPrimaryBtnSlot, searxSecondaryBtnSlot, searxRemoveBtnSlot);
	managedSection.appendChild(searxStatusRow.row);

	const autostartRow = createRow("Autostart with LearnHarness", "Automatically start SearXNG when the LearnHarness webapp boots.");
	const autostartSlot = document.createElement("span");
	autostartRow.controls.appendChild(autostartSlot);
	managedSection.appendChild(autostartRow.row);

	const portRow = createRow("Local port", `Bound to 127.0.0.1 (${SEARXNG_PORT_MIN}–${SEARXNG_PORT_MAX}).`);
	const portInputSlot = document.createElement("span");
	portInputSlot.className = "lh-lsearch-port-input";
	const portApplySlot = document.createElement("span");
	portRow.controls.append(portInputSlot, portApplySlot);
	managedSection.appendChild(portRow.row);

	// ─── External SearXNG section ───
	const externalSection = createSection("External SearXNG Instance");
	root.appendChild(externalSection);

	const urlRow = createRow("SearXNG base URL", "Must have JSON format enabled in SearXNG settings.yml.");
	const urlInputSlot = document.createElement("span");
	urlInputSlot.className = "lh-lsearch-url-input";
	const urlSaveSlot = document.createElement("span");
	urlRow.controls.append(urlInputSlot, urlSaveSlot);
	externalSection.appendChild(urlRow.row);

	// ─── Fallback toggle (shown for both SearXNG modes) ───
	const fallbackWrap = document.createElement("div");
	const fallbackRow = createRow("Fallback to Built-in", "If SearXNG is unreachable or stopped, fall back to built-in multi-engine search.");
	const fallbackSlot = document.createElement("span");
	fallbackRow.controls.appendChild(fallbackSlot);
	fallbackWrap.appendChild(fallbackRow.row);
	root.appendChild(fallbackWrap);

	// ─── Built-in Engines section ───
	const builtinSection = createSection("Built-in Engines");
	root.appendChild(builtinSection);

	const ddgRow = createRow("DuckDuckGo", "Keyless web search (HTML + Lite fallback with cooldown).");
	const ddgSlot = document.createElement("span");
	ddgRow.controls.appendChild(ddgSlot);
	builtinSection.appendChild(ddgRow.row);

	const bingRow = createRow("Bing RSS", "Keyless XML web search feed.");
	const bingSlot = document.createElement("span");
	bingRow.controls.appendChild(bingSlot);
	builtinSection.appendChild(bingRow.row);

	const wikiRow = createRow("Wikipedia API", "Fast structured knowledge results for concepts and definitions.");
	const wikiSlot = document.createElement("span");
	wikiRow.controls.appendChild(wikiSlot);
	builtinSection.appendChild(wikiRow.row);

	// ─── Test search section ───
	const testSection = createSection("Test Live Search");
	root.appendChild(testSection);

	const testRow = document.createElement("div");
	testRow.className = "lh-lsearch-test-bar";
	const testInputSlot = document.createElement("div");
	testInputSlot.className = "lh-lsearch-test-input";
	const testBtnSlot = document.createElement("span");
	testRow.append(testInputSlot, testBtnSlot);
	testSection.appendChild(testRow);

	const testMeta = document.createElement("div");
	testMeta.className = "lh-lsearch-hint";
	testSection.appendChild(testMeta);

	const testResultsEl = document.createElement("div");
	testResultsEl.className = "lh-lsearch-results";
	testSection.appendChild(testResultsEl);

	const errorEl = document.createElement("div");
	errorEl.className = "lh-lsearch-error";
	errorEl.hidden = true;
	root.appendChild(errorEl);

	// ─── Mount native widgets ───
	const opts = { signal };
	const statusBadge: PluginWidgetHandle<PluginBadgeProps> = ui.mountBadge(statusBadgeSlot, { text: "Loading…" }, opts);
	const enabledToggle: PluginWidgetHandle<PluginToggleProps> = ui.mountToggle(
		enabledToggleSlot,
		{ label: "Enable local search", checked: true, disabled: true, onChange: () => {} },
		opts,
	);
	const modeSelect: PluginWidgetHandle<PluginSelectProps> = ui.mountSelect(
		modeSelectSlot,
		{
			label: "Search backend",
			value: "builtin",
			disabled: true,
			options: [
				{ value: "builtin", label: "Built-in Multi-Engine (Zero setup)" },
				{ value: "searxng-managed", label: "Managed Local SearXNG" },
				{ value: "searxng-external", label: "External SearXNG URL" },
			],
			onChange: () => {},
		},
		opts,
	);

	const searxBadge: PluginWidgetHandle<PluginBadgeProps> = ui.mountBadge(searxBadgeSlot, { text: "Not installed" }, opts);
	const searxPrimaryBtn: PluginWidgetHandle<PluginButtonProps> = ui.mountButton(
		searxPrimaryBtnSlot,
		{ label: "Install & Start", size: "sm", variant: "default", disabled: true, onClick: () => {} },
		opts,
	);
	const searxSecondaryBtn: PluginWidgetHandle<PluginButtonProps> = ui.mountButton(
		searxSecondaryBtnSlot,
		{ label: "Restart", size: "sm", variant: "outline", disabled: true, onClick: () => {} },
		opts,
	);
	const searxRemoveBtn: PluginWidgetHandle<PluginButtonProps> = ui.mountButton(
		searxRemoveBtnSlot,
		{ label: "Remove", size: "sm", variant: "ghost", disabled: true, onClick: () => {} },
		opts,
	);

	const autostartToggle: PluginWidgetHandle<PluginToggleProps> = ui.mountToggle(
		autostartSlot,
		{ label: "Autostart SearXNG with LearnHarness", checked: true, disabled: true, onChange: () => {} },
		opts,
	);
	const portInput: PluginWidgetHandle<PluginInputProps> = ui.mountInput(
		portInputSlot,
		{
			label: "SearXNG port",
			type: "number",
			min: SEARXNG_PORT_MIN,
			max: SEARXNG_PORT_MAX,
			value: "8890",
			disabled: true,
			onChange: (val) => {
				portDraft = val;
				portDirty = true;
				render();
			},
		},
		opts,
	);
	const portApplyBtn: PluginWidgetHandle<PluginButtonProps> = ui.mountButton(
		portApplySlot,
		{ label: "Apply", size: "sm", variant: "outline", disabled: true, onClick: () => {} },
		opts,
	);

	const urlInput: PluginWidgetHandle<PluginInputProps> = ui.mountInput(
		urlInputSlot,
		{
			label: "External SearXNG URL",
			type: "text",
			placeholder: "http://127.0.0.1:8080",
			value: "",
			disabled: true,
			onChange: (val) => {
				urlDraft = val;
				urlDirty = true;
				render();
			},
		},
		opts,
	);
	const urlSaveBtn: PluginWidgetHandle<PluginButtonProps> = ui.mountButton(
		urlSaveSlot,
		{ label: "Save", size: "sm", variant: "outline", disabled: true, onClick: () => {} },
		opts,
	);

	const fallbackToggle: PluginWidgetHandle<PluginToggleProps> = ui.mountToggle(
		fallbackSlot,
		{ label: "Fallback to Built-in", checked: true, disabled: true, onChange: () => {} },
		opts,
	);

	const ddgToggle: PluginWidgetHandle<PluginToggleProps> = ui.mountToggle(
		ddgSlot,
		{ label: "Enable DuckDuckGo", checked: true, disabled: true, onChange: () => {} },
		opts,
	);
	const bingToggle: PluginWidgetHandle<PluginToggleProps> = ui.mountToggle(
		bingSlot,
		{ label: "Enable Bing RSS", checked: true, disabled: true, onChange: () => {} },
		opts,
	);
	const wikiToggle: PluginWidgetHandle<PluginToggleProps> = ui.mountToggle(
		wikiSlot,
		{ label: "Enable Wikipedia API", checked: true, disabled: true, onChange: () => {} },
		opts,
	);

	const testInput: PluginWidgetHandle<PluginInputProps> = ui.mountInput(
		testInputSlot,
		{
			label: "Test search query",
			type: "text",
			placeholder: "Enter a query to test local search…",
			value: testQuery,
			onChange: (val) => {
				testQuery = val;
				render();
			},
		},
		opts,
	);
	const testBtn: PluginWidgetHandle<PluginButtonProps> = ui.mountButton(
		testBtnSlot,
		{ label: "Test search", size: "sm", variant: "outline", onClick: () => void runTest() },
		opts,
	);

	const runAction = async (fn: () => Promise<LocalSearchStatus>) => {
		if (busy) return;
		busy = true;
		lastError = null;
		render();
		try {
			status = await fn();
		} catch (err) {
			lastError = err instanceof Error ? err.message : String(err);
		} finally {
			busy = false;
			render();
		}
	};

	const savePatch = (patch: Partial<LocalSearchSettings>) => runAction(() => deps.saveSettings(patch));

	const runTest = async () => {
		if (testing || !testQuery.trim()) return;
		testing = true;
		testMeta.textContent = "Searching…";
		testResultsEl.replaceChildren();
		render();
		try {
			const res = await deps.testSearch(testQuery.trim());
			if (!res.ok) {
				testMeta.textContent = `Failed (${res.durationMs} ms): ${res.error ?? "Unknown error"}`;
			} else {
				testMeta.textContent = `${res.hits.length} result(s) via ${res.backend} in ${res.durationMs} ms`;
				for (const hit of res.hits) {
					const item = document.createElement("div");
					item.className = "lh-lsearch-result-item";
					const link = document.createElement("a");
					link.className = "lh-lsearch-result-title";
					link.href = hit.url;
					link.target = "_blank";
					link.rel = "noopener noreferrer";
					link.textContent = hit.title;
					const urlLine = document.createElement("div");
					urlLine.className = "lh-lsearch-result-url";
					urlLine.textContent = hit.url;
					const snip = document.createElement("div");
					snip.className = "lh-lsearch-result-snippet";
					snip.textContent = hit.snippet;
					item.append(link, urlLine, snip);
					testResultsEl.appendChild(item);
				}
			}
		} catch (err) {
			testMeta.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
		} finally {
			testing = false;
			render();
		}
	};

	const render = () => {
		if (!status) return;
		const s = status.settings;
		if (!portDirty) portDraft = String(s.searxngPort);
		if (!urlDirty) urlDraft = s.externalSearxngUrl;

		patchBanner.hidden = status.hostSupported;

		if (!status.hostSupported) {
			statusBadge.update({ text: "Patch required", color: "#ef4444" });
			enabledRow.hintEl.textContent = "Host patch missing — see README.md in learnharness-local-search.";
		} else if (status.providerRegistered) {
			statusBadge.update({ text: "Active", color: "#22c55e" });
			enabledRow.hintEl.textContent = `Registered with LearnHarness as "${modeLabel(s.mode)}" (used automatically when no cloud search key is set).`;
		} else {
			statusBadge.update({ text: "Off" });
			enabledRow.hintEl.textContent = "Disabled — LearnHarness native research will not use this plugin.";
		}

		enabledToggle.update({
			checked: s.enabled,
			disabled: busy,
			onChange: (checked) => void savePatch({ enabled: checked }),
		});

		modeSelect.update({
			value: s.mode,
			disabled: busy,
			onChange: (val) => {
				if (isSearchBackendMode(val)) {
					void savePatch({ mode: val as SearchBackendMode });
				}
			},
		});

		managedSection.hidden = s.mode !== "searxng-managed";
		externalSection.hidden = s.mode !== "searxng-external";
		fallbackWrap.hidden = s.mode === "builtin";
		builtinSection.hidden = s.mode !== "builtin" && !s.fallbackToBuiltin;

		// Managed SearXNG details
		const sx = status.searxng;
		searxBadge.update(searxBadgeProps(status));
		searxStatusRow.hintEl.textContent =
			sx.error ??
			sx.message ??
			sx.supportNote ??
			(sx.installed ? `Installed in plugin data (${sx.url}) — uses ${sx.pythonTool ?? "python3"}.` : `One-click native install via ${sx.pythonTool ?? "python3"} (no Docker).`);

		const installing = sx.phase === "installing";
		const starting = sx.phase === "starting";
		const running = sx.phase === "running";

		if (installing) {
			searxPrimaryBtn.update({
				label: "Cancel",
				variant: "destructive",
				disabled: busy,
				onClick: () => void runAction(() => deps.cancelInstall()),
			});
			searxSecondaryBtnSlot.hidden = true;
			searxRemoveBtnSlot.hidden = true;
		} else if (!sx.installed) {
			searxPrimaryBtn.update({
				label: "Install & Start",
				variant: "default",
				disabled: busy || !sx.supported,
				onClick: () => void runAction(() => deps.installSearxng()),
			});
			searxSecondaryBtnSlot.hidden = true;
			searxRemoveBtnSlot.hidden = true;
		} else if (running) {
			searxPrimaryBtn.update({
				label: "Stop",
				variant: "outline",
				disabled: busy,
				onClick: () => void runAction(() => deps.stopSearxng()),
			});
			searxSecondaryBtnSlot.hidden = false;
			searxSecondaryBtn.update({
				label: "Restart",
				variant: "outline",
				disabled: busy,
				onClick: () => void runAction(() => deps.restartSearxng()),
			});
			searxRemoveBtnSlot.hidden = false;
			searxRemoveBtn.update({
				label: "Remove",
				variant: "ghost",
				disabled: busy,
				onClick: () => void runAction(() => deps.removeSearxng()),
			});
		} else {
			searxPrimaryBtn.update({
				label: starting ? "Starting…" : "Start",
				variant: "default",
				disabled: busy || starting,
				onClick: () => void runAction(() => deps.startSearxng()),
			});
			searxSecondaryBtnSlot.hidden = true;
			searxRemoveBtnSlot.hidden = false;
			searxRemoveBtn.update({
				label: "Remove",
				variant: "ghost",
				disabled: busy || starting,
				onClick: () => void runAction(() => deps.removeSearxng()),
			});
		}

		autostartToggle.update({
			checked: s.autostartSearxng,
			disabled: busy,
			onChange: (checked) => void savePatch({ autostartSearxng: checked }),
		});

		portInput.update({ value: portDraft, disabled: busy || installing });
		const parsedPort = clampPort(portDraft, s.searxngPort);
		portApplyBtn.update({
			disabled: busy || installing || parsedPort === s.searxngPort,
			onClick: () => {
				portDirty = false;
				void savePatch({ searxngPort: parsedPort });
			},
		});

		urlInput.update({ value: urlDraft, disabled: busy });
		const normalizedUrl = normalizeBaseUrl(urlDraft, s.externalSearxngUrl);
		urlSaveBtn.update({
			disabled: busy || normalizedUrl === s.externalSearxngUrl,
			onClick: () => {
				urlDirty = false;
				void savePatch({ externalSearxngUrl: normalizedUrl });
			},
		});

		fallbackToggle.update({
			checked: s.fallbackToBuiltin,
			disabled: busy,
			onChange: (checked) => void savePatch({ fallbackToBuiltin: checked }),
		});

		ddgToggle.update({
			checked: s.builtinEngines.ddg,
			disabled: busy,
			onChange: (checked) => void savePatch({ builtinEngines: { ...s.builtinEngines, ddg: checked } }),
		});
		bingToggle.update({
			checked: s.builtinEngines.bing,
			disabled: busy,
			onChange: (checked) => void savePatch({ builtinEngines: { ...s.builtinEngines, bing: checked } }),
		});
		wikiToggle.update({
			checked: s.builtinEngines.wikipedia,
			disabled: busy,
			onChange: (checked) => void savePatch({ builtinEngines: { ...s.builtinEngines, wikipedia: checked } }),
		});

		testInput.update({ value: testQuery, disabled: testing });
		testBtn.update({
			label: testing ? "Searching…" : "Test search",
			disabled: testing || !testQuery.trim(),
		});

		errorEl.hidden = !lastError;
		errorEl.textContent = lastError ?? "";
	};

	const unsubscribe = deps.subscribeStatus((next) => {
		status = next;
		render();
	});

	void deps
		.getStatus()
		.then((initial) => {
			if (signal.aborted) return;
			status = initial;
			render();
		})
		.catch((err) => {
			if (signal.aborted) return;
			lastError = err instanceof Error ? err.message : String(err);
			render();
		});

	return () => {
		unsubscribe();
		root.remove();
	};
}
