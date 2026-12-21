import { beforeEach, describe, expect, it } from "vitest";
import {
	DEFAULT_SETTINGS,
	OpenAgentSettingsTab,
	isConfigured,
	oaExaSettings,
	oaOpenRouterSearchSettings,
	type PluginSettings,
} from "../src/settings";
import { oaSanitizeModelCategories, type ModelCategory } from "../src/models/categories";
import { MockElement, createMockApp, requestUrlMock, settingControls } from "./setup";

describe("isConfigured", () => {
	it("does not throw when a stored field is not a string", () => {
		const broken = { ...DEFAULT_SETTINGS, apiKey: 42 as unknown as string };
		expect(() => isConfigured(broken)).not.toThrow();
		expect(isConfigured(broken)).toBe(false);
	});

	it("still reports a complete configuration as configured", () => {
		expect(isConfigured({ ...DEFAULT_SETTINGS, baseUrl: "https://x/v1", apiKey: "k", model: "m" })).toBe(true);
	});
});

describe("model categories in settings", () => {
	it("defaults to an empty list", () => {
		expect(DEFAULT_SETTINGS.modelCategories).toEqual([]);
	});

	it("gives each settings object its own category list", () => {
		const build = (): PluginSettings => ({
			...DEFAULT_SETTINGS,
			modelCategories: oaSanitizeModelCategories(undefined),
		});
		const first = build();
		first.modelCategories.push({ id: "cat-1", name: "Favourites", kind: "text", models: ["a"] });
		const second = build();
		expect(first.modelCategories).not.toBe(second.modelCategories);
		expect(second.modelCategories).toEqual([]);
		expect(DEFAULT_SETTINGS.modelCategories).toEqual([]);
	});
});

const IMAGE_CATALOG_REPLY = JSON.stringify({
	data: [
		{ id: "text-only-id", architecture: { output_modalities: ["text"] } },
		{ id: "img-only-id", architecture: { output_modalities: ["image"] } },
	],
});

function findByClass(root: MockElement, className: string): MockElement[] {
	const out: MockElement[] = [];
	if (root.classList.contains(className)) out.push(root);
	for (const child of root.children) out.push(...findByClass(child, className));
	return out;
}

function pickerRows(container: MockElement): MockElement[] {
	return findByClass(container, "open-agent-model-picker-row");
}

function rowRadio(row: MockElement): MockElement {
	const radio = row.children.find((child) => child.tagName === "input");
	if (!radio) throw new Error("the model row has no radio input");
	return radio;
}

function rowLabel(row: MockElement): string {
	return findByClass(row, "open-agent-category-row-label")[0]?.textContent ?? "";
}

function rowValues(container: MockElement): string[] {
	return pickerRows(container).map((row) => rowLabel(row));
}

function rowFor(container: MockElement, value: string): MockElement | undefined {
	return pickerRows(container).find((row) => rowRadio(row).value === value);
}

function groupLabelsOf(container: MockElement): string[] {
	return findByClass(container, "open-agent-model-picker-group").map((group) => {
		const name = findByClass(group, "open-agent-category-name")[0];
		return name?.textContent ?? "";
	});
}

async function flush(): Promise<void> {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function chooseRow(container: MockElement, value: string): Promise<void> {
	const row = rowFor(container, value);
	if (!row) throw new Error(`no model row for ${value}`);
	const radio = rowRadio(row);
	radio.checked = true;
	radio.fire("change");
	await flush();
}

/**
 * Renders the "Image generation model" setting of the settings tab for a stored
 * value, and returns the container the picker painted into.
 */
function renderImageModelSetting(stored: string): { container: MockElement; settings: PluginSettings } {
	const settings: PluginSettings = {
		...DEFAULT_SETTINGS,
		baseUrl: "https://example.test/v1",
		apiKey: "token",
		imageModel: stored,
	};
	const plugin = { settings, saveSettings: async () => undefined, manifest: { dir: "test" } };
	const tab = new OpenAgentSettingsTab(createMockApp() as never, plugin as never);
	const container = new MockElement("div");

	const call = tab as unknown as {
		renderModelSetting(
			container: MockElement,
			name: string,
			desc: string,
			getValue: () => string,
			onSave: (value: string) => Promise<void>,
			getBaseUrl: () => string,
			getApiKey: () => string,
			kind: "text" | "image",
		): void;
	};
	call.renderModelSetting(
		container,
		"Image generation model",
		"",
		() => settings.imageModel,
		async (value) => {
			settings.imageModel = value;
		},
		() => settings.baseUrl,
		() => settings.apiKey,
		"image",
	);

	return { container, settings };
}

/** Answers the endpoint with the image catalog, then clicks the setting's Fetch button. */
async function clickFetch(catalogReply: string = IMAGE_CATALOG_REPLY): Promise<void> {
	requestUrlMock.mockResolvedValue({ status: 200, text: catalogReply });
	const handler = settingControls.at(-1)?.buttonHandlers[0];
	if (!handler) throw new Error("the model setting did not render a fetch button");
	await handler();
}

/** A text catalog answer. An id with no architecture carries no known kind. */
function textCatalogReply(ids: string[]): string {
	return JSON.stringify({ data: ids.map((id) => ({ id })) });
}

/**
 * Renders the "Model" setting for a stored value and returns the container the
 * picker painted into. `saved` collects every value the setting persists.
 */
function renderModelSettingWithCatalog(
	stored: string,
	categories: ModelCategory[] = [],
): { container: MockElement; saved: string[] } {
	const settings: PluginSettings = {
		...DEFAULT_SETTINGS,
		baseUrl: "https://example.test/v1",
		apiKey: "token",
		model: stored,
		modelCategories: categories,
	};
	const saved: string[] = [];
	const plugin = { settings, saveSettings: async () => undefined, manifest: { dir: "test" } };
	const tab = new OpenAgentSettingsTab(createMockApp() as never, plugin as never);
	const container = new MockElement("div");

	const call = tab as unknown as {
		renderModelSetting(
			container: MockElement,
			name: string,
			desc: string,
			getValue: () => string,
			onSave: (value: string) => Promise<void>,
			getBaseUrl: () => string,
			getApiKey: () => string,
			kind: "text" | "image",
		): void;
	};
	call.renderModelSetting(
		container,
		"Model",
		"",
		() => settings.model,
		async (value) => {
			saved.push(value);
			settings.model = value;
		},
		() => settings.baseUrl,
		() => settings.apiKey,
		"text",
	);

	return { container, saved };
}

describe("model radio lists in settings", () => {
	beforeEach(() => {
		settingControls.length = 0;
	});

	it("offers the stored model before a Fetch fills the catalog", () => {
		const { container } = renderModelSettingWithCatalog("b");
		expect(rowValues(container)).toEqual(["b"]);
		const row = rowFor(container, "b");
		if (!row) throw new Error("the stored model row is missing");
		expect(rowRadio(row).checked).toBe(true);
		expect(row.classList.contains("open-agent-model-option-unavailable")).toBe(false);
	});

	it("groups options by category and then the full list", async () => {
		const categories: ModelCategory[] = [
			{ id: "c1", name: "Favourites", kind: "text", models: ["a", "gone"] },
			{ id: "c2", name: "Pictures", kind: "image", models: ["a"] },
		];
		const { container, saved } = renderModelSettingWithCatalog("a", categories);
		await clickFetch(textCatalogReply(["a", "b"]));
		expect(groupLabelsOf(container)).toEqual(["Favourites", "All models"]);
		expect(rowValues(container)).toEqual(["a", "gone", "a", "b"]);
		const gone = rowFor(container, "gone");
		if (!gone) throw new Error("the unavailable category row is missing");
		expect(gone.classList.contains("open-agent-model-option-unavailable")).toBe(true);
		expect(rowRadio(gone).disabled).toBe(true);
		expect(saved).toEqual([]);
	});

	it("saves the chosen radio model and keeps it selected", async () => {
		const { container, saved } = renderModelSettingWithCatalog("a");
		await clickFetch(textCatalogReply(["a", "b"]));
		await chooseRow(container, "b");
		expect(saved).toEqual(["b"]);
		const selected = rowFor(container, "b");
		const old = rowFor(container, "a");
		if (!selected || !old) throw new Error("a model row is missing");
		expect(rowRadio(selected).checked).toBe(true);
		expect(rowRadio(old).checked).toBe(false);
	});

	it("filters the model rows", async () => {
		const { container } = renderModelSettingWithCatalog("a");
		await clickFetch(textCatalogReply(["a", "b"]));
		const filter = findByClass(container, "open-agent-category-filter")[0];
		filter.value = "a";
		filter.fire("change");
		const hidden = pickerRows(container).filter((row) =>
			row.classList.contains("open-agent-category-row-hidden"),
		);
		expect(hidden.map(rowLabel)).toEqual(["b"]);
	});

	it("keeps a stored model the catalog missed visible and unavailable", async () => {
		const { container, saved } = renderModelSettingWithCatalog("gone");
		await clickFetch(textCatalogReply(["a", "b"]));
		const row = rowFor(container, "gone");
		if (!row) throw new Error("the stale model row is missing");
		expect(row.classList.contains("open-agent-model-option-unavailable")).toBe(true);
		expect(rowRadio(row).checked).toBe(true);
		expect(rowRadio(row).disabled).toBe(true);
		expect(saved).toEqual([]);
	});

	it("does not choose a model when the stored value is empty", async () => {
		const { container, saved } = renderModelSettingWithCatalog("");
		await clickFetch(textCatalogReply(["a", "b"]));
		const placeholder = rowFor(container, "");
		if (!placeholder) throw new Error("the placeholder row is missing");
		expect(rowRadio(placeholder).checked).toBe(true);
		expect(rowRadio(placeholder).disabled).toBe(true);
		const a = rowFor(container, "a");
		if (!a) throw new Error("a model row is missing");
		expect(rowRadio(a).checked).toBe(false);
		expect(saved).toEqual([]);
	});

	it("keeps a stored model the catalog missed and does not persist it", async () => {
		const { container, saved } = renderModelSettingWithCatalog("gone");
		await clickFetch(textCatalogReply(["a", "b"]));
		const row = rowFor(container, "gone");
		if (!row) throw new Error("the stale model row is missing");
		expect(rowRadio(row).checked).toBe(true);
		expect(saved).toEqual([]);
	});

	it("does not persist the stored model when Fetch returns a different catalog", async () => {
		const { container, saved } = renderModelSettingWithCatalog("b");
		await clickFetch(textCatalogReply(["x", "y"]));
		const row = rowFor(container, "b");
		if (!row) throw new Error("the stale model row is missing");
		expect(rowRadio(row).checked).toBe(true);
		expect(row.classList.contains("open-agent-model-option-unavailable")).toBe(true);
		expect(saved).toEqual([]);
	});

	it("falls back to a text input and notice when the fetch returns no models", async () => {
		const { container, saved } = renderModelSettingWithCatalog("b");
		await clickFetch(textCatalogReply([]));
		expect(pickerRows(container)).toEqual([]);
		const notice = container.children.find((child) => child.tagName === "p");
		expect(notice?.textContent).toBe("Could not fetch models — check URL and API key.");
		expect(settingControls.at(-1)?.textInputs).toBe(1);
		expect(saved).toEqual([]);
	});

	it("keeps a stored image model the catalog cannot serve visible and unavailable", async () => {
		const { container, settings } = renderImageModelSetting("text-only-id");
		await clickFetch();
		const row = rowFor(container, "text-only-id");
		if (!row) throw new Error("the stale image model row is missing");
		expect(row.classList.contains("open-agent-model-option-unavailable")).toBe(true);
		expect(rowRadio(row).checked).toBe(true);
		expect(rowRadio(row).disabled).toBe(true);
		expect(settings.imageModel).toBe("text-only-id");
	});

	it("keeps a stored batch image model visible and unavailable", async () => {
		const { container, settings } = renderImageModelSetting("img-a:batch");
		await clickFetch();
		const row = rowFor(container, "img-a:batch");
		if (!row) throw new Error("the stale batch row is missing");
		expect(row.classList.contains("open-agent-model-option-unavailable")).toBe(true);
		expect(rowRadio(row).checked).toBe(true);
		expect(settings.imageModel).toBe("img-a:batch");
	});

	it("keeps a stored image model the catalog missed", async () => {
		const { container, settings } = renderImageModelSetting("gone-image");
		await clickFetch();
		const row = rowFor(container, "gone-image");
		if (!row) throw new Error("the stale image row is missing");
		expect(rowRadio(row).checked).toBe(true);
		expect(row.classList.contains("open-agent-model-option-unavailable")).toBe(true);
		expect(settings.imageModel).toBe("gone-image");
	});
});

/**
 * Renders the Gemini model row for a stored model and key, and returns what the
 * row painted. `notice` reads the container again after a fetch, because the row
 * creates the failure notice only when a fetch fails.
 */
function renderGeminiModelSetting(
	stored: string,
	key: string,
): {
	container: MockElement;
	textInputs: number;
	notice(): MockElement | undefined;
	settings: PluginSettings;
} {
	const settings: PluginSettings = { ...DEFAULT_SETTINGS, geminiApiKey: key, geminiModel: stored };
	const plugin = { settings, saveSettings: async () => undefined, manifest: { dir: "test" } };
	const tab = new OpenAgentSettingsTab(createMockApp() as never, plugin as never);
	const container = new MockElement("div");
	const call = tab as unknown as { renderGeminiModelSetting(container: MockElement): void };
	call.renderGeminiModelSetting(container);
	const controls = settingControls.at(-1);
	return {
		container,
		textInputs: controls?.textInputs ?? 0,
		notice: () => container.children.find((child) => child.tagName === "p"),
		settings,
	};
}

/** Clicks the row's Fetch button and waits for it. */
async function clickGeminiFetch(): Promise<void> {
	const handler = settingControls.at(-1)?.buttonHandlers[0];
	if (!handler) throw new Error("the Gemini model row did not render a fetch button");
	await handler();
}

/** A Gemini model list answer, in the shape the endpoint sends. */
function geminiModelsReply(ids: string[]): string {
	return JSON.stringify({
		models: ids.map((id) => ({ name: `models/${id}`, supportedGenerationMethods: ["generateContent"] })),
	});
}

describe("Gemini model radio list in settings", () => {
	beforeEach(() => {
		settingControls.length = 0;
	});

	it("shows a text field while no Gemini key is set", () => {
		const row = renderGeminiModelSetting("gemini-2.5-flash", "");
		expect(row.textInputs).toBe(1);
		expect(pickerRows(row.container)).toEqual([]);
	});

	it("shows the radio list once a Gemini key is set", () => {
		const row = renderGeminiModelSetting("gemini-3.8-flash", "gem-key");
		expect(row.textInputs).toBe(0);
		expect(rowValues(row.container)).toEqual(["gemini-3.8-flash"]);
		const stored = rowFor(row.container, "gemini-3.8-flash");
		if (!stored) throw new Error("the stored Gemini row is missing");
		expect(rowRadio(stored).checked).toBe(true);
	});

	it("offers the default model when the stored model is blank", () => {
		const row = renderGeminiModelSetting("", "gem-key");
		const stored = rowFor(row.container, DEFAULT_SETTINGS.geminiModel);
		if (!stored) throw new Error("the default Gemini row is missing");
		expect(rowRadio(stored).checked).toBe(true);
		expect(DEFAULT_SETTINGS.geminiModel).toBe("gemini-flash-latest");
	});

	it("keeps the stored model selected when the list holds it", async () => {
		const row = renderGeminiModelSetting("gemini-2.5-pro", "gem-key");
		requestUrlMock.mockResolvedValue({
			status: 200,
			text: geminiModelsReply(["gemini-2.5-pro", "gemini-3.8-flash"]),
		});
		await clickGeminiFetch();
		const stored = rowFor(row.container, "gemini-2.5-pro");
		if (!stored) throw new Error("the stored Gemini row is missing");
		expect(rowRadio(stored).checked).toBe(true);
		expect(rowValues(row.container)).toEqual(["gemini-2.5-pro", "gemini-3.8-flash"]);
	});

	it("keeps a stored model the list missed and does not save it", async () => {
		const row = renderGeminiModelSetting("gemini-9.9-gone", "gem-key");
		requestUrlMock.mockResolvedValue({ status: 200, text: geminiModelsReply(["gemini-3.8-flash"]) });
		await clickGeminiFetch();
		const stored = rowFor(row.container, "gemini-9.9-gone");
		if (!stored) throw new Error("the stale Gemini row is missing");
		expect(rowRadio(stored).checked).toBe(true);
		expect(stored.classList.contains("open-agent-model-option-unavailable")).toBe(true);
		expect(rowRadio(stored).disabled).toBe(true);
		expect(rowValues(row.container)).toEqual(["gemini-9.9-gone", "gemini-3.8-flash"]);
		expect(row.settings.geminiModel).toBe("gemini-9.9-gone");
	});

	it("shows the fixed notice when the fetch returns nothing", async () => {
		const row = renderGeminiModelSetting("gemini-2.5-flash", "gem-key");
		requestUrlMock.mockResolvedValue({ status: 401, text: "{}" });
		await clickGeminiFetch();
		expect(row.notice()?.textContent).toBe("Could not fetch Gemini models — check the API key.");
		const stored = rowFor(row.container, "gemini-2.5-flash");
		if (!stored) throw new Error("the stored Gemini row is missing");
		expect(rowRadio(stored).checked).toBe(true);
	});

	it("creates the notice only after a failed fetch", async () => {
		const row = renderGeminiModelSetting("gemini-2.5-flash", "gem-key");
		expect(row.notice()).toBeUndefined();

		requestUrlMock.mockResolvedValue({ status: 200, text: geminiModelsReply(["gemini-3.8-flash"]) });
		await clickGeminiFetch();
		expect(row.notice()).toBeUndefined();

		requestUrlMock.mockResolvedValue({ status: 401, text: "{}" });
		await clickGeminiFetch();
		expect(row.notice()?.textContent).toBe("Could not fetch Gemini models — check the API key.");
	});

	it("keeps the picked model selected when a later fetch runs", async () => {
		const row = renderGeminiModelSetting("gemini-2.5-flash", "gem-key");
		requestUrlMock.mockResolvedValue({
			status: 200,
			text: geminiModelsReply(["gemini-2.5-flash", "gemini-3.8-flash"]),
		});
		await clickGeminiFetch();

		await chooseRow(row.container, "gemini-3.8-flash");
		expect(row.settings.geminiModel).toBe("gemini-3.8-flash");

		await clickGeminiFetch();
		const picked = rowFor(row.container, "gemini-3.8-flash");
		if (!picked) throw new Error("the picked Gemini row is missing");
		expect(rowRadio(picked).checked).toBe(true);
	});

	it("clears the notice on a later success", async () => {
		const row = renderGeminiModelSetting("gemini-2.5-flash", "gem-key");
		requestUrlMock.mockResolvedValue({ status: 401, text: "{}" });
		await clickGeminiFetch();
		requestUrlMock.mockResolvedValue({ status: 200, text: geminiModelsReply(["gemini-3.8-flash"]) });
		await clickGeminiFetch();
		expect(row.notice()?.textContent).toBe("");
		expect(rowValues(row.container)).toEqual(["gemini-2.5-flash", "gemini-3.8-flash"]);
		const stale = rowFor(row.container, "gemini-2.5-flash");
		if (!stale) throw new Error("the stale Gemini row is missing");
		expect(stale.classList.contains("open-agent-model-option-unavailable")).toBe(true);
	});
});

describe("web research provider settings", () => {
	it("defaults the Exa key to an empty string", () => {
		expect(DEFAULT_SETTINGS.exaApiKey).toBe("");
	});

	it("defaults the OpenRouter search model and reads a stored value", () => {
		expect(DEFAULT_SETTINGS.openRouterSearchModel).toBe("google/gemma-4-31b-it");
		expect(
			oaOpenRouterSearchSettings({
				...DEFAULT_SETTINGS,
				baseUrl: "https://openrouter.ai/api/v1",
				apiKey: "or-key",
				openRouterSearchModel: "  vendor/search-model  ",
			})?.model,
		).toBe("vendor/search-model");
		expect(
			oaOpenRouterSearchSettings({
				...DEFAULT_SETTINGS,
				baseUrl: "https://openrouter.ai/api/v1",
				apiKey: "or-key",
				openRouterSearchModel: "   ",
			})?.model,
		).toBe(DEFAULT_SETTINGS.openRouterSearchModel);
	});

	it("trims the Exa key and ignores a non-string value", () => {
		expect(oaExaSettings({ ...DEFAULT_SETTINGS, exaApiKey: "  exa-key  " })).toEqual({ apiKey: "exa-key" });
		expect(oaExaSettings({ ...DEFAULT_SETTINGS, exaApiKey: 42 as unknown as string })).toEqual({ apiKey: "" });
	});

	it("returns OpenRouter search settings when the base URL is OpenRouter", () => {
		expect(
			oaOpenRouterSearchSettings({
				...DEFAULT_SETTINGS,
				baseUrl: "https://openrouter.ai/api/v1/",
				apiKey: "  or-key  ",
			}),
		).toEqual({
			apiKey: "or-key",
			baseUrl: "https://openrouter.ai/api/v1",
			model: DEFAULT_SETTINGS.openRouterSearchModel,
		});
	});

	it("does not use OpenRouter search for another host or a missing key", () => {
		expect(
			oaOpenRouterSearchSettings({
				...DEFAULT_SETTINGS,
				baseUrl: "https://api.openai.com/v1",
				apiKey: "or-key",
			}),
		).toBeNull();
		expect(
			oaOpenRouterSearchSettings({
				...DEFAULT_SETTINGS,
				baseUrl: "https://openrouter.ai/api/v1",
				apiKey: "   ",
			}),
		).toBeNull();
		expect(
			oaOpenRouterSearchSettings({
				...DEFAULT_SETTINGS,
				baseUrl: "not a url",
				apiKey: "or-key",
			}),
		).toBeNull();
	});
});
