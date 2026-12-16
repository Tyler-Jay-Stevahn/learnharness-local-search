/** LearnHarness Local Web Search frontend entrypoint. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { mountSettingsView } from "./settings-ui.ts";
import type { LocalSearchSettings, LocalSearchStatus, TestSearchResponse } from "./shared.ts";

export function activate(ctx: PluginFrontendContext) {
	const statusListeners = new Set<(status: LocalSearchStatus) => void>();

	const notifyStatus = (status: LocalSearchStatus) => {
		for (const listener of statusListeners) listener(status);
	};

	ctx.onNotification((event) => {
		if (event.topic === "status" && event.data && typeof event.data === "object" && "settings" in event.data) {
			notifyStatus(event.data as LocalSearchStatus);
		}
	});

	ctx.onResync(() => {
		void ctx.call<LocalSearchStatus>("getStatus").then(notifyStatus).catch(() => {});
	});

	ctx.registerSettings((container, signal) =>
		mountSettingsView(container, signal, {
			ui: ctx.ui,
			getStatus: () => ctx.call<LocalSearchStatus>("getStatus"),
			saveSettings: (patch: Partial<LocalSearchSettings>) => ctx.call<LocalSearchStatus>("saveSettings", patch),
			installSearxng: () => ctx.call<LocalSearchStatus>("installSearxng"),
			cancelInstall: () => ctx.call<LocalSearchStatus>("cancelInstall"),
			removeSearxng: () => ctx.call<LocalSearchStatus>("removeSearxng"),
			startSearxng: () => ctx.call<LocalSearchStatus>("startSearxng"),
			stopSearxng: () => ctx.call<LocalSearchStatus>("stopSearxng"),
			restartSearxng: () => ctx.call<LocalSearchStatus>("restartSearxng"),
			testSearch: (query: string) => ctx.call<TestSearchResponse>("testSearch", { query, count: 5 }),
			subscribeStatus(listener) {
				statusListeners.add(listener);
				return () => statusListeners.delete(listener);
			},
		}),
	);
}
