import { type App, TFile } from "obsidian";

interface StatLike {
	stat?: { mtime?: number; size?: number };
}

/** Format a TFile's mtime as UTC ISO-8601 with milliseconds, or null when unavailable. */
export function oaModifiedAt(file: StatLike | null | undefined): string | null {
	const mtime = file?.stat?.mtime;
	if (typeof mtime !== "number" || !Number.isFinite(mtime) || mtime <= 0) return null;
	return new Date(mtime).toISOString();
}

/** Read a TFile's byte size, or 0 when unavailable. */
export function oaFileSize(file: StatLike | null | undefined): number {
	const size = file?.stat?.size;
	if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return 0;
	return size;
}

/**
 * Read size and modifiedAt for the file at `path` after a mutation.
 * The refreshed vault entry wins because Obsidian updates its stat after the write.
 * `fallbackSize` is used when no TFile is found, so the result still reports the written length.
 */
export function oaFileStatsAfterWrite(
	app: App,
	path: string,
	fallbackFile?: TFile | null,
	fallbackSize?: number,
): { size: number; modifiedAt: string | null } {
	const current = app.vault.getAbstractFileByPath(path);
	const file = current instanceof TFile ? current : fallbackFile ?? null;
	return {
		size: file ? oaFileSize(file) : fallbackSize ?? 0,
		modifiedAt: oaModifiedAt(file),
	};
}
