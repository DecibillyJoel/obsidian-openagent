import { beforeEach, vi, type Mock } from "vitest";

export class MockTFile {
	path: string;
	basename: string;
	extension: string;

	constructor(path: string) {
		this.path = path;
		const parts = path.split("/");
		const fileName = parts[parts.length - 1] ?? path;
		const match = fileName.match(/^(.*?)(?:\.([^.]+))?$/);
		this.basename = match?.[1] ?? fileName;
		this.extension = match?.[2] ?? "md";
	}
}

export class MockClassList {
	private readonly values = new Set<string>();

	add(...classes: string[]): void {
		for (const value of classes) {
			for (const name of value.split(/\s+/).filter(Boolean)) this.values.add(name);
		}
	}

	remove(...classes: string[]): void {
		for (const value of classes) {
			for (const name of value.split(/\s+/).filter(Boolean)) this.values.delete(name);
		}
	}

	toggle(name: string, force?: boolean): boolean {
		if (force === true) {
			this.values.add(name);
			return true;
		}
		if (force === false) {
			this.values.delete(name);
			return false;
		}
		if (this.values.has(name)) {
			this.values.delete(name);
			return false;
		}
		this.values.add(name);
		return true;
	}

	contains(name: string): boolean {
		return this.values.has(name);
	}

	toString(): string {
		return [...this.values].join(" ");
	}
}

type MockListener = (event: { preventDefault(): void; target: MockElement }) => void;

export class MockElement {
	tagName: string;
	textContent = "";
	value = "";
	disabled = false;
	checked = false;
	scrollTop = 0;
	scrollHeight = 0;
	clientHeight = 0;
	attrs: Record<string, string> = {};
	parentElement: MockElement | null = null;
	children: MockElement[] = [];
	classList = new MockClassList();
	connected = true;
	private readonly listeners = new Map<string, MockListener[]>();
	readonly listenerOptions = new Map<string, unknown[]>();

	constructor(tagName = "div", options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
		this.tagName = tagName;
		if (options?.cls) this.classList.add(options.cls);
		if (options?.text) this.textContent = options.text;
		if (options?.attr) {
			for (const [name, value] of Object.entries(options.attr)) this.setAttribute(name, value);
		}
	}

	get isConnected(): boolean {
		return this.connected;
	}

	get childNodes(): MockElement[] {
		return this.children;
	}

	get ownerDocument(): { createElement(tag: string): MockElement; activeElement: MockElement | null } {
		return {
			createElement: (tag: string) => new MockElement(tag),
			activeElement: null,
		};
	}

	createDiv(options?: { cls?: string; text?: string; attr?: Record<string, string> }): MockElement {
		return this.createEl("div", options);
	}

	createEl(tagName: string, options?: { cls?: string; text?: string; attr?: Record<string, string> }): MockElement {
		const child = new MockElement(tagName, options);
		child.parentElement = this;
		child.connected = this.connected;
		this.children.push(child);
		return child;
	}

	appendChild(child: MockElement): MockElement {
		child.parentElement = this;
		child.connected = this.connected;
		this.children.push(child);
		return child;
	}

	replaceChildren(...nodes: MockElement[]): void {
		for (const child of this.children) {
			child.parentElement = null;
			child.connected = false;
		}
		this.children = [];
		this.textContent = "";
		for (const node of nodes) this.appendChild(node);
	}

	replaceWith(replacement: MockElement): void {
		const parent = this.parentElement;
		if (!parent) return;
		const index = parent.children.indexOf(this);
		if (index === -1) return;
		replacement.parentElement = parent;
		replacement.connected = parent.connected;
		parent.children[index] = replacement;
		this.parentElement = null;
		this.connected = false;
	}

	remove(): void {
		const parent = this.parentElement;
		if (!parent) return;
		const index = parent.children.indexOf(this);
		if (index !== -1) parent.children.splice(index, 1);
		this.parentElement = null;
		this.connected = false;
	}

	empty(): void {
		for (const child of this.children) {
			child.parentElement = null;
			child.connected = false;
		}
		this.children = [];
		this.textContent = "";
	}

	addClass(name: string): void {
		this.classList.add(name);
	}

	removeClass(name: string): void {
		this.classList.remove(name);
	}

	setText(text: string): void {
		this.textContent = text;
	}

	appendText(text: string): void {
		this.textContent += text;
	}

	setAttribute(name: string, value: string): void {
		this.attrs[name] = value;
		if (name === "value") this.value = value;
	}

	addEventListener(type: string, listener: MockListener, options?: unknown): void {
		const listeners = this.listeners.get(type) ?? [];
		listeners.push(listener);
		this.listeners.set(type, listeners);
		const registered = this.listenerOptions.get(type) ?? [];
		registered.push(options);
		this.listenerOptions.set(type, registered);
	}

	fire(type: string): void {
		for (const listener of this.listeners.get(type) ?? []) {
			listener({ preventDefault() {}, target: this });
		}
	}

	click(): void {
		this.fire("click");
	}

	querySelectorAll(selector: string): MockElement[] {
		const results: MockElement[] = [];
		const classSelector = selector.startsWith(".") ? selector.slice(1) : null;
		const matches = (element: MockElement): boolean => {
			if (classSelector !== null) {
				return element.classList.toString().split(/\s+/).includes(classSelector);
			}
			return element.tagName.toLowerCase() === selector.toLowerCase();
		};
		const walk = (element: MockElement): void => {
			for (const child of element.children) {
				if (matches(child)) results.push(child);
				walk(child);
			}
		};
		walk(this);
		return results;
	}

	focus(): void {}

	select(): void {}
}

export interface MockFileCache {
	tags?: Array<{ tag: string }>;
	frontmatter?: { tags?: string | string[] };
}

export interface MockAdapter {
	exists: Mock<(path: string) => Promise<boolean>>;
	mkdir: Mock<(path: string) => Promise<void>>;
	list: Mock<(dir: string) => Promise<{ files: string[] }>>;
	read: Mock<(path: string) => Promise<string>>;
	write: Mock<(path: string, text: string) => Promise<void>>;
	remove: Mock<(path: string) => Promise<void>>;
	rename: Mock<(from: string, to: string) => Promise<void>>;
}

export interface MockVaultState {
	files: Map<string, string>;
	fileCaches: Map<string, MockFileCache>;
	resolvedLinks: Record<string, Record<string, number>>;
}

export function createMockAdapter(initialFiles: Record<string, string> = {}): MockAdapter {
	const files = new Map(Object.entries(initialFiles));
	const hasPath = (path: string) =>
		files.has(path) || [...files.keys()].some((file) => file.startsWith(path.endsWith("/") ? path : `${path}/`));
	return {
		exists: vi.fn<(path: string) => Promise<boolean>>(async (path: string) => hasPath(path)),
		mkdir: vi.fn<(path: string) => Promise<void>>(async () => undefined),
		list: vi.fn<(dir: string) => Promise<{ files: string[] }>>(async (dir: string) => ({
			files: [...files.keys()].filter((file) => file.startsWith(`${dir}/`)).sort(),
		})),
		read: vi.fn<(path: string) => Promise<string>>(async (path: string) => {
			if (!files.has(path)) throw new Error(`Missing file: ${path}`);
			return files.get(path) as string;
		}),
		write: vi.fn<(path: string, text: string) => Promise<void>>(async (path: string, text: string) => {
			files.set(path, text);
		}),
		remove: vi.fn<(path: string) => Promise<void>>(async (path: string) => {
			files.delete(path);
		}),
		rename: vi.fn<(from: string, to: string) => Promise<void>>(async (from: string, to: string) => {
			if (!files.has(from)) throw new Error(`Missing file: ${from}`);
			files.set(to, files.get(from) ?? "");
			files.delete(from);
		}),
	};
}

export function createMockApp(options?: {
	files?: Record<string, string>;
	fileCaches?: Record<string, MockFileCache>;
	resolvedLinks?: Record<string, Record<string, number>>;
}) {
	const fileMap = new Map(Object.entries(options?.files ?? {}));
	const fileCaches = new Map(Object.entries(options?.fileCaches ?? {}));
	const resolvedLinks = options?.resolvedLinks ?? {};
	const markdownFiles = () => [...fileMap.keys()].filter((path) => path.endsWith(".md")).map((path) => new MockTFile(path));

	return {
		vault: {
			adapter: createMockAdapter(options?.files),
			getMarkdownFiles: vi.fn(() => markdownFiles()),
			getAbstractFileByPath: vi.fn((path: string) => (fileMap.has(path) ? new MockTFile(path) : null)),
			cachedRead: vi.fn(async (file: { path: string }) => {
				if (!fileMap.has(file.path)) throw new Error(`Missing file: ${file.path}`);
				return fileMap.get(file.path) ?? "";
			}),
		},
		metadataCache: {
			resolvedLinks,
			getFirstLinkpathDest: vi.fn((linkpath: string) => {
				const direct = [...fileMap.keys()].find((path) => path === linkpath || path === `${linkpath}.md` || path.endsWith(`/${linkpath}.md`));
				return direct ? new MockTFile(direct) : null;
			}),
			getFileCache: vi.fn((file: { path: string }) => fileCaches.get(file.path) ?? null),
		},
		workspace: {
			getActiveFile: vi.fn(() => null),
			getLeaf: vi.fn(() => ({ openFile: vi.fn(async () => undefined) })),
		},
	};
}

/** The reply `requestUrl` gives when a test installs no value of its own. */
const defaultRequestUrl = async (): Promise<unknown> => ({ status: 200, json: { data: [] } });

export const requestUrlMock = vi.fn(defaultRequestUrl);

export const fetchMock = vi.fn();

/** Build a Response-like object whose body is an SSE stream. */
export function oaSseResponse(
	payloads: string[],
	opts: { contentType?: string; chunkSize?: number; error?: Error } = {},
): unknown {
	const contentType = opts.contentType ?? "text/event-stream";
	const chunkSize = opts.chunkSize ?? 1024;
	const encoder = new TextEncoder();
	const all = encoder.encode(payloads.join(""));
	let position = 0;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (opts.error && position >= all.length / 2) {
				controller.error(opts.error);
				return;
			}
			if (position >= all.length) {
				controller.close();
				return;
			}
			controller.enqueue(all.slice(position, position + chunkSize));
			position += chunkSize;
		},
	});
	return {
		ok: true,
		status: 200,
		headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? contentType : null) },
		body: stream,
		text: async () => new TextDecoder().decode(all),
	};
}

export const NoticeMock = vi.fn(function Notice(this: { message: string }, message: string) {
	this.message = message;
});

export const Platform = {
	isMobileApp: false,
	isDesktopApp: true,
	isMobile: false,
};

export class MockWorkspaceLeaf {
	app: unknown;

	constructor(app?: unknown) {
		this.app = app ?? null;
	}

	openFile = vi.fn(async () => undefined);
}

export class MockItemView {
	app: unknown;
	contentEl: MockElement;

	constructor(leaf: { app?: unknown }) {
		this.app = leaf?.app ?? null;
		this.contentEl = new MockElement("div");
	}
}

export class MockModal {
	app: unknown;
	contentEl: MockElement;

	constructor(app: unknown) {
		this.app = app;
		this.contentEl = new MockElement("div");
	}

	open(): void {}

	close(): void {}
}

export class MockComponent {
	loaded = false;
	unloaded = false;
	children: MockComponent[] = [];

	load(): void {
		this.loaded = true;
	}

	onload(): void {}

	unload(): void {
		this.unloaded = true;
		this.loaded = false;
	}

	onunload(): void {}

	addChild(child: MockComponent): MockComponent {
		this.children.push(child);
		child.load();
		return child;
	}

	removeChild(child: MockComponent): MockComponent {
		this.children = this.children.filter((entry) => entry !== child);
		child.unload();
		return child;
	}
}

export const MarkdownRendererMock = {
	render: vi.fn(async (_app: unknown, markdown: string, el: MockElement, _src: string, _component: MockComponent) => {
		if (typeof el.appendText === "function") {
			el.appendText(markdown);
			return;
		}
		if (typeof el.createEl === "function") {
			el.createEl("span", { text: markdown });
		}
	}),
};

export interface MockHtmlElement {
	textContent: string;
	getAttribute(name: string): string | null;
	setAttribute(name: string, value: string): void;
	removeAttribute(name: string): void;
}

export interface MockHtmlFragment {
	textContent: string;
	innerHTML: string;
	querySelectorAll(selector: string): MockHtmlElement[];
}

export interface MockHtmlFragmentOptions {
	textContent?: string;
	markdown?: string;
	anchors?: MockHtmlElement[];
}

/** Every value handed to `htmlToMarkdown`. */
export const htmlToMarkdownCalls: unknown[] = [];

/** Every `setAttribute` call the code under test makes on a mock element. */
export const setAttributeCalls: Array<{ element: MockHtmlElement; name: string; value: string }> = [];

export function createMockAnchor(href: string, text: string): MockHtmlElement {
	const attributes = new Map<string, string>([["href", href]]);
	const element: MockHtmlElement = {
		textContent: text,
		getAttribute(name: string): string | null {
			return attributes.get(name) ?? null;
		},
		setAttribute(name: string, value: string): void {
			attributes.set(name, value);
			setAttributeCalls.push({ element, name, value });
		},
		removeAttribute(name: string): void {
			attributes.delete(name);
		},
	};
	return element;
}

export function createMockHtmlFragment(options: MockHtmlFragmentOptions = {}): MockHtmlFragment {
	return {
		textContent: options.textContent ?? "",
		innerHTML: options.markdown ?? "",
		querySelectorAll: () => options.anchors ?? [],
	};
}

export interface MockHtmlDocument {
	head: { querySelector(selector: string): MockHtmlElement | null };
	querySelector(selector: string): MockHtmlElement | null;
}

interface MockTag {
	name: string;
	closing: boolean;
	attributes: Map<string, string>;
	/** Index just past the closing `>`. */
	end: number;
}

/** Read the tag that starts at `start`. Return null when the markup is broken. */
function readMockTag(html: string, start: number): MockTag | null {
	let index = start + 1;
	const closing = html[index] === "/";
	if (closing) index += 1;
	const nameStart = index;
	while (index < html.length && /[A-Za-z0-9-]/.test(html[index])) index += 1;
	const name = html.slice(nameStart, index).toLowerCase();
	const attributes = new Map<string, string>();
	while (index < html.length) {
		const char = html[index];
		if (char === ">") return { name, closing, attributes, end: index + 1 };
		if (char === "/" || /\s/.test(char)) {
			index += 1;
			continue;
		}
		const attributeStart = index;
		while (index < html.length && !/[\s=/>]/.test(html[index])) index += 1;
		const attributeName = html.slice(attributeStart, index).toLowerCase();
		while (index < html.length && /\s/.test(html[index])) index += 1;
		if (html[index] !== "=") {
			attributes.set(attributeName, "");
			continue;
		}
		index += 1;
		while (index < html.length && /\s/.test(html[index])) index += 1;
		const quote = html[index];
		if (quote === '"' || quote === "'") {
			const valueEnd = html.indexOf(quote, index + 1);
			if (valueEnd === -1) return null;
			attributes.set(attributeName, html.slice(index + 1, valueEnd));
			index = valueEnd + 1;
			continue;
		}
		const valueStart = index;
		while (index < html.length && !/[\s>]/.test(html[index])) index += 1;
		attributes.set(attributeName, html.slice(valueStart, index));
	}
	return null;
}

function createMockDocumentElement(textContent: string, attributes: Map<string, string> = new Map()): MockHtmlElement {
	return {
		textContent,
		getAttribute: (name: string) => attributes.get(name) ?? null,
		setAttribute: (name: string, value: string) => {
			attributes.set(name, value);
		},
		removeAttribute: (name: string) => {
			attributes.delete(name);
		},
	};
}

/**
 * Walk the html the way a browser does: skip comments, quoted attribute values
 * and the raw text of script elements, then take the head title and any base.
 */
function parseMockDocument(html: string): MockHtmlDocument {
	const lower = html.toLowerCase();
	let title: MockHtmlElement | null = null;
	let base: MockHtmlElement | null = null;
	let inHead = false;
	let index = html.indexOf("<");
	while (index !== -1) {
		if (html.startsWith("<!--", index)) {
			const commentEnd = html.indexOf("-->", index + 4);
			if (commentEnd === -1) break;
			index = html.indexOf("<", commentEnd + 3);
			continue;
		}
		if (html.startsWith("<!", index)) {
			const declarationEnd = html.indexOf(">", index);
			if (declarationEnd === -1) break;
			index = html.indexOf("<", declarationEnd + 1);
			continue;
		}
		const tag = readMockTag(html, index);
		if (tag === null) break;
		if (!tag.closing && (tag.name === "script" || tag.name === "style")) {
			const rawEnd = lower.indexOf(`</${tag.name}`, tag.end);
			if (rawEnd === -1) break;
			const rawTag = readMockTag(html, rawEnd);
			index = html.indexOf("<", rawTag === null ? rawEnd + 1 : rawTag.end);
			continue;
		}
		if (tag.name === "head") inHead = !tag.closing;
		if (tag.name === "base" && !tag.closing && base === null) {
			base = createMockDocumentElement("", new Map([["href", tag.attributes.get("href") ?? ""]]));
		}
		if (tag.name === "title" && !tag.closing && inHead && title === null) {
			// The content of a title is text: it holds no elements.
			const contentEnd = lower.indexOf("</title", tag.end);
			if (contentEnd === -1) break;
			title = createMockDocumentElement(decodeMockEntities(html.slice(tag.end, contentEnd)));
			index = html.indexOf("<", contentEnd);
			continue;
		}
		index = html.indexOf("<", tag.end);
	}
	return {
		head: {
			querySelector: (selector: string) => (selector === "title" ? title : null),
		},
		querySelector: (selector: string) => (selector === "base[href]" && base !== null ? base : null),
	};
}

/** Stand in for the browser parser that the module reads the title and base from. */
export class MockDOMParser {
	parseFromString(html: string): MockHtmlDocument {
		return parseMockDocument(html);
	}
}

// Node ships no DOMParser, so the module under test gets this one.
(globalThis as { DOMParser?: unknown }).DOMParser = MockDOMParser;

const MOCK_ENTITIES: Record<string, string> = {
	amp: "&",
	apos: "'",
	bull: "\u2022",
	cent: "\u00a2",
	copy: "\u00a9",
	deg: "\u00b0",
	divide: "\u00f7",
	euro: "\u20ac",
	frac12: "\u00bd",
	frac14: "\u00bc",
	frac34: "\u00be",
	gt: ">",
	hellip: "\u2026",
	laquo: "\u00ab",
	ldquo: "\u201c",
	lsquo: "\u2018",
	lt: "<",
	mdash: "\u2014",
	middot: "\u00b7",
	nbsp: " ",
	ndash: "\u2013",
	para: "\u00b6",
	plusmn: "\u00b1",
	pound: "\u00a3",
	quot: '"',
	raquo: "\u00bb",
	rdquo: "\u201d",
	reg: "\u00ae",
	rsquo: "\u2019",
	sect: "\u00a7",
	shy: "\u00ad",
	sup2: "\u00b2",
	times: "\u00d7",
	trade: "\u2122",
	yen: "\u00a5",
};

/** Mirror the entity decode that a native `textContent` read performs. */
function decodeMockEntities(value: string): string {
	return value.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
		if (!body.startsWith("#")) return MOCK_ENTITIES[body] ?? match;
		const hex = body[1] === "x" || body[1] === "X";
		const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
		if (!Number.isFinite(code) || code < 1 || code > 0x10ffff) return match;
		return String.fromCodePoint(code);
	});
}

export function defaultSanitizeHTMLToDom(html: string): MockHtmlFragment {
	return createMockHtmlFragment({ textContent: decodeMockEntities(html) });
}

export const sanitizeHTMLToDomMock = vi.fn(defaultSanitizeHTMLToDom);

export const htmlToMarkdownMock = (html: string | { innerHTML?: string }): string => {
	htmlToMarkdownCalls.push(html);
	return typeof html === "string" ? html : html.innerHTML ?? "";
};

class MockPluginSettingTab {
	app: unknown;
	plugin: unknown;
	containerEl: MockElement;

	constructor(app: unknown, plugin: unknown) {
		this.app = app;
		this.plugin = plugin;
		this.containerEl = new MockElement("div");
	}
}

export interface MockSettingControls {
	select: MockElement;
	buttonHandlers: Array<() => Promise<void>>;
	dropdownHandlers: Array<(value: string) => Promise<void> | void>;
	textInputs: number;
}

/** One record per constructed Setting, in construction order. */
export const settingControls: MockSettingControls[] = [];

class MockSetting {
	private readonly controls: MockSettingControls = {
		select: new MockElement("select"),
		buttonHandlers: [],
		dropdownHandlers: [],
		textInputs: 0,
	};

	constructor(_containerEl: unknown) {
		settingControls.push(this.controls);
	}

	setName(_value: string): this {
		return this;
	}

	setDesc(_value: string): this {
		return this;
	}

	setHeading(): this {
		return this;
	}

	addDropdown(cb: (drop: { selectEl: MockElement; addOption(value: string, label: string): typeof drop; setValue(value: string): typeof drop; onChange(handler: (value: string) => void): typeof drop }) => void): this {
		const controls = this.controls;
		const drop = {
			selectEl: this.controls.select,
			addOption() {
				return drop;
			},
			setValue() {
				return drop;
			},
			onChange(handler: (value: string) => void) {
				controls.dropdownHandlers.push(handler);
				return drop;
			},
		};
		cb(drop);
		return this;
	}

	addButton(cb: (btn: { setButtonText(value: string): typeof btn; setDisabled(value: boolean): typeof btn; onClick(handler: () => Promise<void>): typeof btn }) => void): this {
		const controls = this.controls;
		const btn = {
			setButtonText() {
				return btn;
			},
			setDisabled() {
				return btn;
			},
			onClick(handler: () => Promise<void>) {
				controls.buttonHandlers.push(handler);
				return btn;
			},
		};
		cb(btn);
		return this;
	}

	addText(cb: (txt: {
		setPlaceholder(value: string): typeof txt;
		setValue(value: string): typeof txt;
		onChange(handler: (value: string) => void): typeof txt;
		inputEl: { type: string; autocomplete: string };
	}) => void): this {
		this.controls.textInputs += 1;
		const txt = {
			setPlaceholder() {
				return txt;
			},
			setValue() {
				return txt;
			},
			onChange() {
				return txt;
			},
			inputEl: { type: "text", autocomplete: "" },
		};
		cb(txt);
		return this;
	}

	addTextArea(cb: (txt: {
		setPlaceholder(value: string): typeof txt;
		setValue(value: string): typeof txt;
		onChange(handler: (value: string) => void): typeof txt;
	}) => void): this {
		const txt = {
			setPlaceholder() {
				return txt;
			},
			setValue() {
				return txt;
			},
			onChange() {
				return txt;
			},
		};
		cb(txt);
		return this;
	}
}

vi.mock("obsidian", () => ({
	App: class App {},
	Platform,
	Plugin: class Plugin {},
	PluginSettingTab: MockPluginSettingTab,
	Setting: MockSetting,
	ItemView: MockItemView,
	Modal: MockModal,
	Component: MockComponent,
	MarkdownRenderer: MarkdownRendererMock,
	htmlToMarkdown: htmlToMarkdownMock,
	sanitizeHTMLToDom: sanitizeHTMLToDomMock,
	Notice: NoticeMock,
	TFile: MockTFile,
	WorkspaceLeaf: MockWorkspaceLeaf,
	requestUrl: requestUrlMock,
}));

export function setMobileMode(isMobile: boolean): void {
	Platform.isMobileApp = isMobile;
	Platform.isDesktopApp = !isMobile;
	Platform.isMobile = isMobile;
}

beforeEach(() => {
	setMobileMode(false);
	requestUrlMock.mockReset();
	requestUrlMock.mockImplementation(defaultRequestUrl);
	NoticeMock.mockClear();
	sanitizeHTMLToDomMock.mockReset();
	sanitizeHTMLToDomMock.mockImplementation(defaultSanitizeHTMLToDom);
	htmlToMarkdownCalls.length = 0;
	setAttributeCalls.length = 0;
});
