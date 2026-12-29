import { type App, TFile, TFolder } from "obsidian";
import { defineTool, fail, ok } from "../define";
import { oaFileSize, oaModifiedAt } from "./timestamps";

interface Args {
	glob: string;
	type?: string;
	limit?: number;
}

interface Entry {
	path: string;
	type: "file" | "folder";
	size?: number;
	modifiedAt?: string | null;
	children?: number;
}

export function listTool(app: App) {
	return defineTool<Args>({
		name: "vault_list",
		description:
			"List FILES AND FOLDERS whose complete vault-relative paths match a glob. `*` matches within one path segment; `**` matches recursively across folders. A leading `**/` matches zero or more folders, so `**/*` and `**/*.md` include files in the vault root as well as nested folders. When completeness matters, explicitly verify that the chosen glob covers root-level files. Use `type` to return all entries, files only, or folders only. Every file entry includes `size` and `modifiedAt`, the last-modified time in UTC ISO-8601 format (null when unavailable). Every returned image-file entry includes exact dimensions, exact reduced aspectRatio, nearestSupportedAspectRatio, and resolution tier.",
		category: "vault_read",
		mutates: false,
		schema: {
			type: "object",
			properties: {
				glob: {
					type: "string",
					description:
						"Glob matched against complete vault-relative paths. Examples: `*` for root-level entries, `*.md` for root-level Markdown files, `Daily/*` for immediate children, `Daily/**` for all descendants, and `**/*.md` for Markdown files at every depth INCLUDING THE VAULT ROOT. Do not use a folder-only pattern when the search must include top-level files. Include file extensions when filtering files.",
				},
				type: {
					type: "string",
					enum: ["all", "file", "folder"],
					description: "Return `all`, `file`, or `folder` entries. Default: `all`.",
				},
				limit: {
					type: "integer",
					description: "Maximum returned entries. Default: 200; maximum: 2000.",
					minimum: 1,
					maximum: 2000,
				},
			},
			required: ["glob"],
		},
		run(args) {
			const limit = args.limit ?? 200;
			const type = args.type ?? "all";
			if (type !== "all" && type !== "file" && type !== "folder") {
				return Promise.resolve(fail(`InvalidType: ${type}`));
			}
			const re = globToRegex(args.glob);
			const entries: Entry[] = [];
			for (const item of app.vault.getAllLoadedFiles()) {
				if (!re.test(item.path)) continue;
				if (item instanceof TFolder) {
					if (type === "file") continue;
					entries.push({ path: item.path, type: "folder", children: item.children.length });
				} else if (item instanceof TFile) {
					if (type === "folder") continue;
					entries.push({
						path: item.path,
						type: "file",
						size: oaFileSize(item),
						modifiedAt: oaModifiedAt(item),
					});
				} else {
					continue;
				}
				if (entries.length >= limit) break;
			}
			return Promise.resolve(ok({ entries, count: entries.length, truncated: entries.length >= limit }));
		},
	});
}

type GlobToken =
	| { type: "globstarDir" }
	| { type: "globstar" }
	| { type: "star" }
	| { type: "question" }
	| { type: "literal"; value: string };

function tokenizeGlob(glob: string): GlobToken[] {
	const tokens: GlobToken[] = [];
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		const next = glob[i + 1];
		if (c === "*" && next === "*" && glob[i + 2] === "/") {
			tokens.push({ type: "globstarDir" });
			i += 2;
		} else if (c === "*" && next === "*") {
			tokens.push({ type: "globstar" });
			i++;
		} else if (c === "*") {
			tokens.push({ type: "star" });
		} else if (c === "?") {
			tokens.push({ type: "question" });
		} else {
			tokens.push({ type: "literal", value: c });
		}
	}
	return tokens;
}

function globToRegex(glob: string): { test(path: string): boolean } {
	const tokens = tokenizeGlob(glob);
	return {
		test(path: string): boolean {
			const memo = new Map<number, boolean>();
			const width = path.length + 1;
			const match = (ti: number, pi: number): boolean => {
				const key = ti * width + pi;
				const cached = memo.get(key);
				if (cached !== undefined) return cached;
				let result = false;
				if (ti === tokens.length) {
					result = pi === path.length;
				} else {
					const token = tokens[ti];
					if (token.type === "globstarDir") {
						if (match(ti + 1, pi)) {
							result = true;
						} else {
							for (let k = pi; k < path.length; k++) {
								if (path[k] === "/" && match(ti + 1, k + 1)) {
									result = true;
									break;
								}
							}
						}
					} else if (token.type === "globstar") {
						result = match(ti + 1, pi) || (pi < path.length && match(ti, pi + 1));
					} else if (token.type === "star") {
						result = match(ti + 1, pi) || (pi < path.length && path[pi] !== "/" && match(ti, pi + 1));
					} else if (token.type === "question") {
						result = pi < path.length && path[pi] !== "/" && match(ti + 1, pi + 1);
					} else {
						result = pi < path.length && path[pi] === token.value && match(ti + 1, pi + 1);
					}
				}
				memo.set(key, result);
				return result;
			};
			return match(0, 0);
		},
	};
}

export { globToRegex };
