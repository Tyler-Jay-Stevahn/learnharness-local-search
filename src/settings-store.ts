/** Atomic JSON settings persistence inside ctx.dataDirectory. */
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_LOCAL_SEARCH_SETTINGS, normalizeSettings, type LocalSearchSettings } from "./shared.ts";

export interface SettingsStore {
	read(): LocalSearchSettings;
	patch(update: unknown): LocalSearchSettings;
}

export function createSettingsStore(dataDirectory: string): SettingsStore {
	const filePath = path.join(dataDirectory, "settings.json");

	const read = (): LocalSearchSettings => {
		try {
			const raw = fs.readFileSync(filePath, "utf8");
			return normalizeSettings(JSON.parse(raw));
		} catch {
			return { ...DEFAULT_LOCAL_SEARCH_SETTINGS, builtinEngines: { ...DEFAULT_LOCAL_SEARCH_SETTINGS.builtinEngines } };
		}
	};

	const write = (next: LocalSearchSettings): LocalSearchSettings => {
		fs.mkdirSync(dataDirectory, { recursive: true });
		const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(next, null, "\t") + "\n", "utf8");
		fs.renameSync(tmp, filePath);
		return next;
	};

	const patch = (update: unknown): LocalSearchSettings => {
		const current = read();
		const rec = update && typeof update === "object" ? (update as Record<string, unknown>) : {};
		const merged: Record<string, unknown> = { ...current, ...rec };
		if (rec.builtinEngines && typeof rec.builtinEngines === "object") {
			merged.builtinEngines = { ...current.builtinEngines, ...(rec.builtinEngines as Record<string, unknown>) };
		}
		return write(normalizeSettings(merged));
	};

	return { read, patch };
}
