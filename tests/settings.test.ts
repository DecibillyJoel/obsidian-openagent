import { beforeEach, describe, expect, it } from "vitest";
import {
	DEFAULT_SETTINGS,
	OpenAgentSettingsTab,
	isConfigured,
	oaExaSettings,
	oaOpenRouterSearchSettings,
	type PluginSettings,
} from "../src/settings";
import { oaSanitizeModelCategories } from "../src/models/categories";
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

/**
 * Renders the "Image generation model" setting of the settings tab for a stored
 * value, and returns the select the setting painted.
 */
function renderImageModelSetting(stored: string): MockElement {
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
		() => stored,
		async () => undefined,
		() => settings.baseUrl,
		() => settings.apiKey,
		"image",
	);

	const select = settingControls.at(-1)?.select;
	if (!select) throw new Error("the model setting did not render a dropdown");
	return select;
}

/** Answers the endpoint with the image catalog, then clicks the setting's Fetch button. */
async function clickFetch(catalogReply: string = IMAGE_CATALOG_REPLY): Promise<void> {
	requestUrlMock.mockResolvedValue({ status: 200, text: catalogReply });
	const handler = settingControls.at(-1)?.buttonHandlers[0];
	if (!handler) throw new Error("the model setting did not render a fetch button");
	await handler();
}

/** The pseudo options the select owns, above the painted groups. */
function topLevelOptionValuesOf(select: MockElement): string[] {
	return select.children
		.filter((child) => child.tagName === "option")
		.map((option) => option.value);
}

/** Every option the select holds, the pseudo options and the painted groups. */
function allOptionValuesOf(select: MockElement): string[] {
	return select.children.flatMap((child) =>
		child.tagName === "optgroup" ? child.children.map((option) => option.value) : [child.value],
	);
}

/** The options inside the painted groups, without the pseudo options above them. */
function optgroupValuesOf(select: MockElement): string[] {
	return select.children
		.filter((child) => child.tagName === "optgroup")
		.flatMap((group) => group.children.map((option) => option.value));
}

/** A text catalog answer. An id with no architecture carries no known kind. */
function textCatalogReply(ids: string[]): string {
	return JSON.stringify({ data: ids.map((id) => ({ id })) });
}

/**
 * Renders the "Model" setting for a stored value and returns the select it
 * painted. `saved` collects every value the setting persists.
 */
function renderModelSettingWithCatalog(stored: string): { select: MockElement; saved: string[] } {
	const settings: PluginSettings = {
		...DEFAULT_SETTINGS,
		baseUrl: "https://example.test/v1",
		apiKey: "token",
		model: stored,
	};
	const saved: string[] = [];
	const plugin = { settings, saveSettings: async () => undefined, manifest: { dir: "test" } };
	const tab = new OpenAgentSettingsTab(createMockApp() as never, plugin as never);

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
		new MockElement("div"),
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

	const select = settingControls.at(-1)?.select;
	if (!select) throw new Error("the model setting did not render a dropdown");
	return { select, saved };
}

describe("model dropdowns in settings", () => {
	beforeEach(() => {
		settingControls.length = 0;
	});

	it("drops a stored image model the catalog knows cannot serve images", async () => {
		const select = renderImageModelSetting("text-only-id");
		await clickFetch();
		expect(select.value).toBe("");
		expect(optgroupValuesOf(select)).toEqual(["img-only-id"]);
	});

	it("drops a stored batch image model", async () => {
		const select = renderImageModelSetting("img-a:batch");
		await clickFetch();
		expect(select.value).toBe("");
		expect(optgroupValuesOf(select)).toEqual(["img-only-id"]);
	});

	it("keeps a stored image model the catalog missed", async () => {
		const select = renderImageModelSetting("gone-image");
		await clickFetch();
		expect(select.value).toBe("gone-image");
		expect(optgroupValuesOf(select)).toEqual(["gone-image", "img-only-id"]);
	});

	it("offers the stored model before a Fetch fills the catalog", () => {
		const { select } = renderModelSettingWithCatalog("b");
		expect(topLevelOptionValuesOf(select)).toEqual(["b"]);
		expect(allOptionValuesOf(select)).toContain("b");
		expect(select.value).toBe("b");
	});
});

describe("fetching a model catalog in settings", () => {
	beforeEach(() => {
		settingControls.length = 0;
	});

	it("does not choose a model when the stored value is empty", async () => {
		const { select, saved } = renderModelSettingWithCatalog("");
		await clickFetch(textCatalogReply(["a", "b"]));
		expect(select.value).toBe("");
		expect(saved).toEqual([]);
	});

	it("keeps the stored model when the catalog holds it", async () => {
		const { select, saved } = renderModelSettingWithCatalog("b");
		await clickFetch(textCatalogReply(["a", "b"]));
		expect(select.value).toBe("b");
		expect(saved).toEqual([]);
	});

	it("keeps a stored model the catalog missed and does not persist it", async () => {
		const { select, saved } = renderModelSettingWithCatalog("gone");
		await clickFetch(textCatalogReply(["a", "b"]));
		expect(select.value).toBe("gone");
		expect(saved).toEqual([]);
	});

	it("does not persist the stored model when Fetch returns a different catalog", async () => {
		const { select, saved } = renderModelSettingWithCatalog("b");
		await clickFetch(textCatalogReply(["x", "y"]));
		expect(select.value).toBe("b");
		expect(saved).toEqual([]);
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
): { select: MockElement; textInputs: number; notice(): MockElement | undefined; settings: PluginSettings } {
	const settings: PluginSettings = { ...DEFAULT_SETTINGS, geminiApiKey: key, geminiModel: stored };
	const plugin = { settings, saveSettings: async () => undefined, manifest: { dir: "test" } };
	const tab = new OpenAgentSettingsTab(createMockApp() as never, plugin as never);
	const container = new MockElement("div");
	const call = tab as unknown as { renderGeminiModelSetting(container: MockElement): void };
	call.renderGeminiModelSetting(container);
	const controls = settingControls.at(-1);
	return {
		select: controls?.select ?? new MockElement("select"),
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

describe("Gemini model dropdown in settings", () => {
	beforeEach(() => {
		settingControls.length = 0;
	});

	it("shows a text field while no Gemini key is set", () => {
		const row = renderGeminiModelSetting("gemini-2.5-flash", "");
		expect(row.textInputs).toBe(1);
		expect(row.select.children).toEqual([]);
	});

	it("shows a dropdown once a Gemini key is set", () => {
		const row = renderGeminiModelSetting("gemini-3.8-flash", "gem-key");
		expect(row.textInputs).toBe(0);
		expect(topLevelOptionValuesOf(row.select)).toEqual(["gemini-3.8-flash"]);
	});

	it("offers the default model when the stored model is blank", () => {
		const row = renderGeminiModelSetting("", "gem-key");
		expect(row.select.value).toBe(DEFAULT_SETTINGS.geminiModel);
		expect(DEFAULT_SETTINGS.geminiModel).toBe("gemini-flash-latest");
	});

	it("keeps the stored model selected when the list holds it", async () => {
		const row = renderGeminiModelSetting("gemini-2.5-pro", "gem-key");
		requestUrlMock.mockResolvedValue({
			status: 200,
			text: geminiModelsReply(["gemini-2.5-pro", "gemini-3.8-flash"]),
		});
		await clickGeminiFetch();
		expect(row.select.value).toBe("gemini-2.5-pro");
		expect(optgroupValuesOf(row.select)).toEqual(["gemini-2.5-pro", "gemini-3.8-flash"]);
	});

	it("keeps a stored model the list missed and does not save it", async () => {
		const row = renderGeminiModelSetting("gemini-9.9-gone", "gem-key");
		requestUrlMock.mockResolvedValue({ status: 200, text: geminiModelsReply(["gemini-3.8-flash"]) });
		await clickGeminiFetch();
		expect(row.select.value).toBe("gemini-9.9-gone");
		expect(optgroupValuesOf(row.select)).toEqual(["gemini-9.9-gone", "gemini-3.8-flash"]);
		expect(row.settings.geminiModel).toBe("gemini-9.9-gone");
	});

	it("shows the fixed notice when the fetch returns nothing", async () => {
		const row = renderGeminiModelSetting("gemini-2.5-flash", "gem-key");
		requestUrlMock.mockResolvedValue({ status: 401, text: "{}" });
		await clickGeminiFetch();
		expect(row.notice()?.textContent).toBe("Could not fetch Gemini models — check the API key.");
		expect(row.select.value).toBe("gemini-2.5-flash");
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

		const pick = settingControls.at(-1)?.dropdownHandlers[0];
		if (!pick) throw new Error("the Gemini model row did not render a dropdown");
		await pick("gemini-3.8-flash");
		expect(row.settings.geminiModel).toBe("gemini-3.8-flash");

		await clickGeminiFetch();
		expect(row.select.value).toBe("gemini-3.8-flash");
	});

	it("clears the notice on a later success", async () => {
		const row = renderGeminiModelSetting("gemini-2.5-flash", "gem-key");
		requestUrlMock.mockResolvedValue({ status: 401, text: "{}" });
		await clickGeminiFetch();
		requestUrlMock.mockResolvedValue({ status: 200, text: geminiModelsReply(["gemini-3.8-flash"]) });
		await clickGeminiFetch();
		expect(row.notice()?.textContent).toBe("");
		expect(optgroupValuesOf(row.select)).toEqual(["gemini-2.5-flash", "gemini-3.8-flash"]);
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
