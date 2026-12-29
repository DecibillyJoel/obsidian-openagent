import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	class MockTFile {
		path: string;
		stat: { size: number; mtime: number };
		content: string;
		bytes: Uint8Array<ArrayBuffer>;
		constructor(path: string, content = "", mtime = 0, bytes: Uint8Array<ArrayBuffer> = new Uint8Array()) {
			this.path = path;
			this.content = content;
			this.bytes = bytes;
			this.stat = { size: content.length, mtime };
		}
	}
	class MockTFolder {
		path: string;
		children: unknown[];
		constructor(path: string, children: unknown[] = []) {
			this.path = path;
			this.children = children;
		}
	}
	return { MockTFile, MockTFolder };
});

vi.mock("obsidian", () => ({
	TFile: mocks.MockTFile,
	TFolder: mocks.MockTFolder,
	normalizePath: (path: string) => path,
	getAllTags: () => [],
	parseYaml: (text: string) => {
		const result: Record<string, unknown> = {};
		for (const raw of text.split(/\r?\n/)) {
			const line = raw.trim();
			if (line === "" || line.startsWith("#")) continue;
			if (/^[ \t]/.test(raw)) continue;
			const match = /^([^:#]+):(?:\s+(.*))?$/.exec(line);
			if (!match) throw new Error(`Invalid frontmatter YAML: ${raw}`);
			result[(match[1] ?? "").trim()] = (match[2] ?? "").trim();
		}
		return result;
	},
	stringifyYaml: (value: unknown): string => {
		const entries = Object.entries(value as Record<string, unknown>);
		return entries.map(([key, item]) => `${key}: ${String(item)}`).join("\n");
	},
}));

import { UndoBuffer } from "../../src/consent/undo";
import { appendTool } from "../../src/tools/vault/append";
import { editTool } from "../../src/tools/vault/edit";
import { openAgentVaultImageTool } from "../../src/tools/vault/image";
import { listTool } from "../../src/tools/vault/list";
import { metadataTool } from "../../src/tools/vault/metadata";
import { readTool } from "../../src/tools/vault/read";
import { writeTool } from "../../src/tools/vault/write";

const MTIME = 1700000000000;
const MTIME_ISO = new Date(MTIME).toISOString();
const WRITE_MTIME = 1700000123456;
const WRITE_ISO = new Date(WRITE_MTIME).toISOString();
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface FileSeed {
	path: string;
	content?: string;
	mtime?: number;
	bytes?: Uint8Array<ArrayBuffer>;
}

interface FolderSeed {
	path: string;
	children: string[];
}

interface AppOptions {
	folders?: FolderSeed[];
	writeMtime?: number;
}

function makeApp(seeds: FileSeed[], options: AppOptions = {}) {
	const writeMtime = options.writeMtime ?? WRITE_MTIME;
	const files = new Map<string, InstanceType<typeof mocks.MockTFile>>();
	for (const seed of seeds) {
		const file = new mocks.MockTFile(seed.path, seed.content ?? "", seed.mtime ?? 0, seed.bytes);
		if (seed.bytes) file.stat.size = seed.bytes.length;
		files.set(seed.path, file);
	}
	const folders = new Map<string, InstanceType<typeof mocks.MockTFolder>>();
	const resolve = (path: string) => files.get(path) ?? folders.get(path) ?? null;
	for (const seed of options.folders ?? []) {
		const children = seed.children.map((child) => resolve(child)).filter((child): child is NonNullable<typeof child> => child !== null);
		folders.set(seed.path, new mocks.MockTFolder(seed.path, children));
	}
	return {
		files,
		vault: {
			getAbstractFileByPath: (path: string) => resolve(path),
			getAllLoadedFiles: () => [...files.values(), ...folders.values()],
			cachedRead: async (file: InstanceType<typeof mocks.MockTFile>) => file.content,
			read: async (file: InstanceType<typeof mocks.MockTFile>) => file.content,
			readBinary: async (file: InstanceType<typeof mocks.MockTFile>) => file.bytes,
			modify: async (file: InstanceType<typeof mocks.MockTFile>, data: string) => {
				file.content = data;
				file.stat.size = data.length;
				file.stat.mtime = writeMtime;
			},
			create: async (path: string, data: string) => {
				const created = new mocks.MockTFile(path, data, writeMtime);
				files.set(path, created);
				return created;
			},
			createFolder: async (path: string) => {
				const created = new mocks.MockTFolder(path, []);
				folders.set(path, created);
				return created;
			},
		},
		metadataCache: {
			getFileCache: () => null,
			getFirstLinkpathDest: () => null,
		},
	};
}

async function valueOf(result: { ok: boolean; value?: unknown; error?: string }): Promise<Record<string, unknown>> {
	expect(result.ok).toBe(true);
	if (!result.ok) throw new Error(result.error);
	return result.value as Record<string, unknown>;
}

describe("vault_read modifiedAt", () => {
	it("reports size and modifiedAt for a text file", async () => {
		const app = makeApp([{ path: "Notes/idea.md", content: "Alpha body", mtime: MTIME }]);
		const value = await valueOf(await readTool(app as never).run({ path: "Notes/idea.md" }, {} as never));
		expect(value).toMatchObject({
			path: "Notes/idea.md",
			type: "file",
			body: "Alpha body",
			size: 10,
			modifiedAt: MTIME_ISO,
		});
	});

	it("reports modifiedAt for an image file", async () => {
		const app = makeApp([{ path: "Assets/pic.png", mtime: MTIME, bytes: PNG_BYTES }]);
		const value = await valueOf(await readTool(app as never).run({ path: "Assets/pic.png" }, {} as never));
		expect(value).toMatchObject({
			path: "Assets/pic.png",
			type: "file",
			mimeType: "image/png",
			size: PNG_BYTES.length,
			modifiedAt: MTIME_ISO,
		});
	});

	it("reports modifiedAt on file entries inside a folder result", async () => {
		const app = makeApp(
			[
				{ path: "Notes/idea.md", content: "Alpha", mtime: MTIME },
				{ path: "Notes/old.md", content: "Beta", mtime: 0 },
			],
			{ folders: [{ path: "Notes/Sub", children: [] }, { path: "Notes", children: ["Notes/idea.md", "Notes/old.md", "Notes/Sub"] }] },
		);
		const value = await valueOf(await readTool(app as never).run({ path: "Notes" }, {} as never));
		expect(value.entries).toEqual([
			{ path: "Notes/idea.md", type: "file", size: 5, modifiedAt: MTIME_ISO },
			{ path: "Notes/old.md", type: "file", size: 4, modifiedAt: null },
			{ path: "Notes/Sub", type: "folder", children: 0 },
		]);
	});

	it("returns null modifiedAt when mtime is missing or not positive", async () => {
		const app = makeApp([{ path: "Notes/zero.md", content: "Alpha", mtime: 0 }]);
		const zero = await valueOf(await readTool(app as never).run({ path: "Notes/zero.md" }, {} as never));
		expect(zero.modifiedAt).toBe(null);

		const missingApp = makeApp([{ path: "Notes/missing.md", content: "Alpha" }]);
		const file = missingApp.files.get("Notes/missing.md");
		if (!file) throw new Error("missing test file");
		delete (file.stat as { mtime?: number }).mtime;
		const missing = await valueOf(await readTool(missingApp as never).run({ path: "Notes/missing.md" }, {} as never));
		expect(missing.modifiedAt).toBe(null);
	});
});

describe("vault_metadata modifiedAt", () => {
	it("reports size and modifiedAt for a text file", async () => {
		const app = makeApp([{ path: "Notes/idea.md", content: "# Heading\n", mtime: MTIME }]);
		const value = await valueOf(await metadataTool(app as never).run({ path: "Notes/idea.md" }, {} as never));
		expect(value).toMatchObject({
			path: "Notes/idea.md",
			type: "file",
			size: 10,
			modifiedAt: MTIME_ISO,
		});
	});

	it("reports modifiedAt for an image file", async () => {
		const app = makeApp([{ path: "Assets/pic.png", mtime: MTIME, bytes: PNG_BYTES }]);
		const value = await valueOf(await metadataTool(app as never).run({ path: "Assets/pic.png" }, {} as never));
		expect(value).toMatchObject({
			path: "Assets/pic.png",
			type: "file",
			mimeType: "image/png",
			size: PNG_BYTES.length,
			modifiedAt: MTIME_ISO,
		});
	});

	it("reports size and modifiedAt on file children", async () => {
		const app = makeApp(
			[
				{ path: "Notes/idea.md", content: "Alpha", mtime: MTIME },
				{ path: "Notes/old.md", content: "Beta", mtime: 0 },
			],
			{ folders: [{ path: "Notes/Sub", children: [] }, { path: "Notes", children: ["Notes/idea.md", "Notes/old.md", "Notes/Sub"] }] },
		);
		const value = await valueOf(await metadataTool(app as never).run({ path: "Notes" }, {} as never));
		expect(value.children).toEqual([
			{ path: "Notes/idea.md", type: "file", size: 5, modifiedAt: MTIME_ISO },
			{ path: "Notes/old.md", type: "file", size: 4, modifiedAt: null },
			{ path: "Notes/Sub", type: "folder" },
		]);
	});
});

describe("vault_list modifiedAt", () => {
	it("reports size and modifiedAt on every file entry", async () => {
		const app = makeApp([
			{ path: "Note.md", content: "Alpha", mtime: MTIME },
			{ path: "Old.md", content: "Beta", mtime: 0 },
		]);
		const result = await listTool(app as never).run({ glob: "**/*.md" }, {} as never);
		const value = await valueOf(result);
		expect(value.entries).toEqual([
			{ path: "Note.md", type: "file", size: 5, modifiedAt: MTIME_ISO },
			{ path: "Old.md", type: "file", size: 4, modifiedAt: null },
		]);
	});
});

describe("vault_image modifiedAt", () => {
	it("reports modifiedAt in the returned file info", async () => {
		const app = makeApp([{ path: "Assets/pic.png", mtime: MTIME, bytes: PNG_BYTES }]);
		const value = await valueOf(await openAgentVaultImageTool(app as never).run({ path: "Assets/pic.png" }, {} as never));
		expect(value).toEqual({
			path: "Assets/pic.png",
			displayInChat: true,
			markdownEmbed: "![[Assets/pic.png]]",
			mimeType: "image/png",
			size: PNG_BYTES.length,
			modifiedAt: MTIME_ISO,
		});
	});
});

describe("vault_write modifiedAt", () => {
	it("reports modifiedAt for a newly created file", async () => {
		const app = makeApp([]);
		const value = await valueOf(
			await writeTool(app as never, new UndoBuffer()).run({ path: "Notes/new.md", body: "Alpha" }, {} as never),
		);
		expect(value).toMatchObject({
			path: "Notes/new.md",
			type: "file",
			created: true,
			size: 5,
			modifiedAt: WRITE_ISO,
		});
	});

	it("reports the updated modifiedAt for an overwritten file", async () => {
		const app = makeApp([{ path: "Notes/idea.md", content: "Old", mtime: MTIME }]);
		const value = await valueOf(
			await writeTool(app as never, new UndoBuffer()).run({ path: "Notes/idea.md", body: "New body" }, {} as never),
		);
		expect(value).toMatchObject({ created: false, modifiedAt: WRITE_ISO });
	});
});

describe("vault_edit modifiedAt", () => {
	it("reports size and modifiedAt after the edit", async () => {
		const app = makeApp([{ path: "Notes/idea.md", content: "Alpha beta", mtime: MTIME }]);
		const value = await valueOf(
			await editTool(app as never, new UndoBuffer()).run(
				{ path: "Notes/idea.md", oldString: "beta", newString: "gamma" },
				{} as never,
			),
		);
		expect(value).toMatchObject({
			path: "Notes/idea.md",
			replaced: 1,
			size: 11,
			modifiedAt: WRITE_ISO,
		});
	});
});

describe("vault_append modifiedAt", () => {
	it("reports size and modifiedAt after the append", async () => {
		const app = makeApp([{ path: "Notes/idea.md", content: "Alpha", mtime: MTIME }]);
		const value = await valueOf(
			await appendTool(app as never, new UndoBuffer()).run(
				{ path: "Notes/idea.md", content: " beta" },
				{} as never,
			),
		);
		expect(value).toMatchObject({
			path: "Notes/idea.md",
			bytesAppended: 6,
			size: 11,
			modifiedAt: WRITE_ISO,
		});
	});
});
