import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** A string list from a state file; a missing, empty or half-written file reads as empty instead of failing startup. */
export function readList(path: string): string[] {
	try {
		const v = JSON.parse(readFileSync(path, "utf8"));
		return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
	} catch {
		return [];
	}
}

/** Writes through a temp file, so a kill mid-write never leaves a truncated file behind. */
export function writeAtomic(path: string, data: string | Buffer) {
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, data);
	renameSync(tmp, path);
}
