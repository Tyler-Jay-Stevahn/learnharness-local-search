/**
 * Self-contained native SearXNG manager (no Docker, no sudo, lives in ctx.dataDirectory/searxng).
 * Uses `uv` (preferred) or `python3` + `git` on Linux/macOS to install and supervise SearXNG via granian.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SearchHit, SearxngPhase, SearxngRuntimeStatus } from "./shared.ts";
import { cleanText, type FetchLike } from "./builtin-search.ts";

const SEARXNG_REPO_URL = "https://github.com/searxng/searxng.git";
const HEALTH_POLL_MS = 350;
const STARTUP_TIMEOUT_MS = 35_000;

function findExecutable(candidates: string[]): string | null {
	for (const candidate of candidates) {
		if (!candidate) continue;
		if (candidate.includes(path.sep)) {
			try {
				fs.accessSync(candidate, fs.constants.X_OK);
				return candidate;
			} catch {
				continue;
			}
		}
		const which = spawnSync(process.platform === "win32" ? "where" : "which", [candidate], { encoding: "utf8" });
		if (which.status === 0 && which.stdout.trim()) {
			return which.stdout.trim().split(/\r?\n/)[0]!;
		}
	}
	return null;
}

function detectEnvironment(): { supported: boolean; supportNote?: string; uvBin: string | null; pythonBin: string | null; gitBin: string | null } {
	if (process.platform === "win32") {
		return {
			supported: false,
			supportNote: "Managed native SearXNG supports Linux and macOS. Use Built-in Multi-Engine or External SearXNG URL on Windows.",
			uvBin: null,
			pythonBin: null,
			gitBin: null,
		};
	}
	const home = os.homedir();
	const uvBin = findExecutable(["uv", path.join(home, ".local/bin/uv"), path.join(home, ".cargo/bin/uv")]);
	const pythonBin = findExecutable(["python3.12", "python3.11", "python3.10", "python3"]);
	const gitBin = findExecutable(["git"]);
	if (!gitBin) {
		return { supported: false, supportNote: "git is required to install managed SearXNG.", uvBin, pythonBin, gitBin };
	}
	if (!uvBin && !pythonBin) {
		return { supported: false, supportNote: "uv or python3 (3.10+) is required to install managed SearXNG.", uvBin, pythonBin, gitBin };
	}
	return { supported: true, uvBin, pythonBin, gitBin };
}

function runCommand(
	bin: string,
	args: string[],
	opts: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; onOutput?: (line: string) => void },
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, {
			cwd: opts.cwd,
			env: opts.env ?? process.env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stderrTail = "";
		const handleChunk = (chunk: Buffer) => {
			const text = chunk.toString("utf8");
			stderrTail = (stderrTail + text).slice(-2000);
			const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
			if (lines.length && opts.onOutput) opts.onOutput(lines[lines.length - 1]!);
		};
		child.stdout?.on("data", handleChunk);
		child.stderr?.on("data", handleChunk);

		const onAbort = () => {
			child.kill("SIGTERM");
			reject(new Error("Operation cancelled"));
		};
		if (opts.signal) {
			if (opts.signal.aborted) {
				onAbort();
				return;
			}
			opts.signal.addEventListener("abort", onAbort, { once: true });
		}

		child.on("error", (err) => {
			opts.signal?.removeEventListener("abort", onAbort);
			reject(err);
		});
		child.on("exit", (code) => {
			opts.signal?.removeEventListener("abort", onAbort);
			if (code === 0) resolve();
			else reject(new Error(`${path.basename(bin)} exited with code ${code}: ${stderrTail.trim().slice(-240)}`));
		});
	});
}

export async function querySearxng(
	baseUrl: string,
	query: string,
	count: number,
	signal?: AbortSignal,
	fetchFn: FetchLike = fetch,
): Promise<SearchHit[]> {
	const cleaned = baseUrl.trim().replace(/\/+$/, "");
	const url = new URL(`${cleaned}/search`);
	url.searchParams.set("q", query);
	url.searchParams.set("format", "json");
	url.searchParams.set("language", "en");

	const timeout = AbortSignal.timeout(20_000);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
	const resp = await fetchFn(url.toString(), {
		headers: { Accept: "application/json" },
		signal: combined,
	});
	if (!resp.ok) {
		throw new Error(`SearXNG HTTP ${resp.status}`);
	}
	const data = (await resp.json()) as { results?: unknown };
	if (!data || !Array.isArray(data.results)) {
		throw new Error("SearXNG returned an invalid JSON response (ensure search.formats includes json)");
	}
	const limit = Math.min(20, Math.max(1, Math.floor(count || 5)));
	const out: SearchHit[] = [];
	for (const row of data.results) {
		if (!row || typeof row !== "object") continue;
		const rec = row as { url?: unknown; title?: unknown; content?: unknown };
		if (typeof rec.url !== "string" || !rec.url.trim()) continue;
		try {
			const protocol = new URL(rec.url).protocol;
			if (protocol !== "http:" && protocol !== "https:") continue;
		} catch {
			continue;
		}
		out.push({
			title: cleanText(typeof rec.title === "string" && rec.title ? rec.title : rec.url, 240) || rec.url,
			url: rec.url,
			snippet: cleanText(typeof rec.content === "string" ? rec.content : "", 500),
		});
		if (out.length >= limit) break;
	}
	return out;
}

export interface SearxngManager {
	status(): SearxngRuntimeStatus;
	isInstalled(): boolean;
	isRunning(): boolean;
	install(port: number): Promise<SearxngRuntimeStatus>;
	cancelInstall(): Promise<void>;
	start(port: number): Promise<SearxngRuntimeStatus>;
	stop(): Promise<SearxngRuntimeStatus>;
	restart(port: number): Promise<SearxngRuntimeStatus>;
	remove(): Promise<SearxngRuntimeStatus>;
}

export function createSearxngManager(opts: {
	dataDirectory: string;
	initialPort: number;
	onStatusChange: (status: SearxngRuntimeStatus) => void;
}): SearxngManager {
	const rootDir = path.join(opts.dataDirectory, "searxng");
	const srcDir = path.join(rootDir, "src");
	const venvDir = path.join(rootDir, ".venv");
	const granianBin = path.join(venvDir, "bin", "granian");
	const settingsFile = path.join(rootDir, "settings.yml");
	const secretFile = path.join(rootDir, "secret.key");

	const envInfo = detectEnvironment();
	let port = opts.initialPort;
	let phase: SearxngPhase = "not-installed";
	let message: string | undefined;
	let error: string | undefined;
	let child: ChildProcess | null = null;
	let installController: AbortController | null = null;

	const checkInstalled = (): boolean => fs.existsSync(granianBin) && fs.existsSync(path.join(srcDir, "searx", "webapp.py"));

	if (checkInstalled()) {
		phase = "stopped";
	}

	const getStatus = (): SearxngRuntimeStatus => ({
		phase,
		supported: envInfo.supported,
		...(envInfo.supportNote ? { supportNote: envInfo.supportNote } : {}),
		installed: checkInstalled(),
		url: `http://127.0.0.1:${port}`,
		...(message ? { message } : {}),
		...(error ? { error } : {}),
		...(child?.pid ? { pid: child.pid } : {}),
		pythonTool: envInfo.uvBin ? "uv" : envInfo.pythonBin ? "python3" : null,
	});

	const emit = () => opts.onStatusChange(getStatus());

	const ensureSettingsFile = (targetPort: number) => {
		fs.mkdirSync(rootDir, { recursive: true });
		let secret = "";
		try {
			secret = fs.readFileSync(secretFile, "utf8").trim();
		} catch {
			// generate fresh key
		}
		if (!secret) {
			secret = crypto.randomBytes(32).toString("hex");
			fs.writeFileSync(secretFile, secret + "\n", { mode: 0o600 });
		}
		const yaml = [
			"# Managed by LearnHarness Local Web Search plugin",
			"use_default_settings: true",
			"server:",
			`  secret_key: "${secret}"`,
			'  bind_address: "127.0.0.1"',
			`  port: ${targetPort}`,
			"  limiter: false",
			"  image_proxy: false",
			"  public_instance: false",
			"search:",
			"  safe_search: 0",
			"  formats:",
			"    - html",
			"    - json",
			"",
		].join("\n");
		fs.writeFileSync(settingsFile, yaml, "utf8");
	};

	const waitForReady = async (targetPort: number, proc: ChildProcess): Promise<void> => {
		const deadline = Date.now() + STARTUP_TIMEOUT_MS;
		while (Date.now() < deadline) {
			if (proc.exitCode !== null || proc.killed) {
				throw new Error(`SearXNG exited during startup (code ${proc.exitCode ?? "signal"})`);
			}
			try {
				const resp = await fetch(`http://127.0.0.1:${targetPort}/healthz`, { signal: AbortSignal.timeout(1500) });
				if (resp.ok || resp.status === 200 || resp.status === 404) {
					// Verify / responds too
					const rootResp = await fetch(`http://127.0.0.1:${targetPort}/`, { signal: AbortSignal.timeout(1500) });
					if (rootResp.ok) return;
				}
			} catch {
				// still booting
			}
			await new Promise((r) => setTimeout(r, HEALTH_POLL_MS));
		}
		throw new Error(`SearXNG did not become ready on 127.0.0.1:${targetPort} within ${Math.round(STARTUP_TIMEOUT_MS / 1000)}s`);
	};

	const stop = async (): Promise<SearxngRuntimeStatus> => {
		const proc = child;
		child = null;
		if (proc && proc.exitCode === null) {
			await new Promise<void>((resolve) => {
				const killTimer = setTimeout(() => {
					try {
						proc.kill("SIGKILL");
					} catch {
						// already exited
					}
					resolve();
				}, 4000);
				proc.once("exit", () => {
					clearTimeout(killTimer);
					resolve();
				});
				try {
					proc.kill("SIGTERM");
				} catch {
					clearTimeout(killTimer);
					resolve();
				}
			});
		}
		phase = checkInstalled() ? "stopped" : "not-installed";
		message = undefined;
		error = undefined;
		emit();
		return getStatus();
	};

	const start = async (targetPort: number): Promise<SearxngRuntimeStatus> => {
		port = targetPort;
		if (!envInfo.supported) {
			phase = "error";
			error = envInfo.supportNote ?? "Managed SearXNG is unsupported on this platform.";
			emit();
			return getStatus();
		}
		if (!checkInstalled()) {
			phase = "not-installed";
			error = "SearXNG is not installed yet.";
			emit();
			return getStatus();
		}
		if (child && child.exitCode === null && phase === "running") {
			return getStatus();
		}
		if (child) await stop();

		ensureSettingsFile(targetPort);
		phase = "starting";
		message = `Starting SearXNG on 127.0.0.1:${targetPort}…`;
		error = undefined;
		emit();

		const proc = spawn(
			granianBin,
			[
				"--interface",
				"wsgi",
				"--host",
				"127.0.0.1",
				"--port",
				String(targetPort),
				"--workers",
				"1",
				"--blocking-threads",
				"4",
				"searx.webapp:app",
			],
			{
				cwd: srcDir,
				env: {
					...process.env,
					SEARXNG_SETTINGS_PATH: settingsFile,
					PYTHONPATH: srcDir,
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		child = proc;

		let stderrTail = "";
		proc.stderr?.on("data", (chunk: Buffer) => {
			stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1500);
		});

		proc.on("exit", (code, sig) => {
			if (child !== proc) return;
			child = null;
			if (phase === "running" || phase === "starting") {
				phase = "error";
				error = `SearXNG stopped unexpectedly (${sig ?? `code ${code}`}): ${stderrTail.trim().slice(-200)}`;
				message = undefined;
				emit();
			}
		});

		try {
			await waitForReady(targetPort, proc);
			if (child === proc) {
				phase = "running";
				message = `Listening on 127.0.0.1:${targetPort}`;
				error = undefined;
				emit();
			}
		} catch (err) {
			if (child === proc) {
				await stop();
				phase = "error";
				error = err instanceof Error ? err.message : String(err);
				if (stderrTail.trim()) error += ` — ${stderrTail.trim().slice(-160)}`;
				message = undefined;
				emit();
			}
		}
		return getStatus();
	};

	const install = async (targetPort: number): Promise<SearxngRuntimeStatus> => {
		port = targetPort;
		if (!envInfo.supported) {
			phase = "error";
			error = envInfo.supportNote ?? "Unsupported platform";
			emit();
			return getStatus();
		}
		if (phase === "installing") return getStatus();
		await stop();

		installController = new AbortController();
		const { signal } = installController;
		phase = "installing";
		error = undefined;
		message = "Cloning SearXNG source…";
		emit();

		try {
			fs.mkdirSync(rootDir, { recursive: true });
			if (!fs.existsSync(path.join(srcDir, ".git"))) {
				fs.rmSync(srcDir, { recursive: true, force: true });
				await runCommand(envInfo.gitBin!, ["clone", "--depth", "1", SEARXNG_REPO_URL, srcDir], {
					signal,
					onOutput: (line) => {
						message = `Cloning SearXNG: ${line.slice(0, 80)}`;
						emit();
					},
				});
			}

			message = "Creating Python virtual environment…";
			emit();
			if (envInfo.uvBin) {
				const venvArgs = envInfo.pythonBin ? ["venv", "--python", envInfo.pythonBin, venvDir] : ["venv", venvDir];
				await runCommand(envInfo.uvBin, venvArgs, { cwd: srcDir, signal });

				const venvPy = path.join(venvDir, "bin", "python");
				message = "Installing SearXNG dependencies via uv…";
				emit();
				await runCommand(
					envInfo.uvBin,
					["pip", "install", "--python", venvPy, "-r", "requirements.txt", "-r", "requirements-server.txt"],
					{
						cwd: srcDir,
						signal,
						onOutput: (line) => {
							message = `Installing packages: ${line.slice(0, 80)}`;
							emit();
						},
					},
				);
				await runCommand(envInfo.uvBin, ["pip", "install", "--python", venvPy, "--no-build-isolation", "--no-deps", "-e", "."], {
					cwd: srcDir,
					signal,
				});
			} else {
				await runCommand(envInfo.pythonBin!, ["-m", "venv", venvDir], { cwd: srcDir, signal });
				const venvPip = path.join(venvDir, "bin", "pip");
				message = "Installing SearXNG dependencies via pip…";
				emit();
				await runCommand(venvPip, ["install", "-r", "requirements.txt", "-r", "requirements-server.txt"], {
					cwd: srcDir,
					signal,
					onOutput: (line) => {
						message = `Installing packages: ${line.slice(0, 80)}`;
						emit();
					},
				});
				await runCommand(venvPip, ["install", "--no-build-isolation", "--no-deps", "-e", "."], { cwd: srcDir, signal });
			}

			ensureSettingsFile(targetPort);
			installController = null;
			phase = "stopped";
			message = "Installed cleanly.";
			emit();
			return await start(targetPort);
		} catch (err) {
			installController = null;
			phase = checkInstalled() ? "stopped" : "error";
			error = err instanceof Error ? err.message : String(err);
			message = undefined;
			emit();
			return getStatus();
		}
	};

	const cancelInstall = async (): Promise<void> => {
		installController?.abort();
		installController = null;
	};

	const restart = async (targetPort: number): Promise<SearxngRuntimeStatus> => {
		await stop();
		return start(targetPort);
	};

	const remove = async (): Promise<SearxngRuntimeStatus> => {
		await cancelInstall();
		await stop();
		fs.rmSync(rootDir, { recursive: true, force: true });
		phase = "not-installed";
		message = undefined;
		error = undefined;
		emit();
		return getStatus();
	};

	return {
		status: getStatus,
		isInstalled: checkInstalled,
		isRunning: () => phase === "running" && child !== null && child.exitCode === null,
		install,
		cancelInstall,
		start,
		stop,
		restart,
		remove,
	};
}
