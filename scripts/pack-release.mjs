import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const distDir = path.join(root, "dist");
const releaseDir = path.join(root, "release");

const manifest = JSON.parse(fs.readFileSync(path.join(distDir, "manifest.json"), "utf8"));
const pluginId = manifest.id;
const version = manifest.version;

/** Collect regular files under dist/ with portable slash-separated paths. */
function collectFiles(dir, prefix = "") {
	const out = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		if (entry.name.toLowerCase() === "data") {
			throw new Error(`Refusing to package data directory: ${prefix}${entry.name}`);
		}
		const full = path.join(dir, entry.name);
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			out.push(...collectFiles(full, rel));
		} else if (entry.isFile()) {
			out.push({ name: rel, data: fs.readFileSync(full) });
		}
	}
	return out;
}

/** Build a deterministic, non-ZIP64, deflated ZIP compatible with LearnHarness's community catalog verifier. */
function buildZip(files) {
	const localChunks = [];
	const centralChunks = [];
	let offset = 0;

	for (const file of files) {
		const nameBytes = Buffer.from(file.name, "utf8");
		const uncompressed = file.data;
		const deflated = deflateRawSync(uncompressed, { level: 9 });
		const useDeflate = deflated.length < uncompressed.length;
		const payload = useDeflate ? deflated : uncompressed;
		const method = useDeflate ? 8 : 0;
		const crc = crc32(uncompressed) >>> 0;

		const local = Buffer.alloc(30 + nameBytes.length);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4); // version needed
		local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
		local.writeUInt16LE(method, 8);
		local.writeUInt16LE(0, 10); // mod time
		local.writeUInt16LE(0x21, 12); // mod date (1980-01-01)
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(payload.length, 18);
		local.writeUInt32LE(uncompressed.length, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		local.writeUInt16LE(0, 28); // extra len
		nameBytes.copy(local, 30);

		const central = Buffer.alloc(46 + nameBytes.length);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE((3 << 8) | 20, 4); // Unix + version 2.0
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0x0800, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt16LE(0, 12);
		central.writeUInt16LE(0x21, 14);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(payload.length, 20);
		central.writeUInt32LE(uncompressed.length, 24);
		central.writeUInt16LE(nameBytes.length, 28);
		central.writeUInt16LE(0, 30);
		central.writeUInt16LE(0, 32);
		central.writeUInt16LE(0, 34);
		central.writeUInt16LE(0, 36);
		central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file external attrs
		central.writeUInt32LE(offset, 42);
		nameBytes.copy(central, 46);

		localChunks.push(local, payload);
		centralChunks.push(central);
		offset += local.length + payload.length;
	}

	const centralDir = Buffer.concat(centralChunks);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(files.length, 8);
	eocd.writeUInt16LE(files.length, 10);
	eocd.writeUInt32LE(centralDir.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20);

	return Buffer.concat([...localChunks, centralDir, eocd]);
}

const files = collectFiles(distDir, `${pluginId}/dist`);
const zipBuffer = buildZip(files);
fs.mkdirSync(releaseDir, { recursive: true });
const outFile = path.join(releaseDir, `${pluginId}-${version}.zip`);
fs.writeFileSync(outFile, zipBuffer);
const sha256 = crypto.createHash("sha256").update(zipBuffer).digest("hex");
console.log(`Packed ${outFile} (${zipBuffer.length} bytes, sha256: ${sha256})`);
