import { describe, expect, it, vi } from "vitest";
import { oaBase64Url, oaCodeChallenge, oaRandomVerifier, oaSha256 } from "../src/oauth/pkce";
import {
	OPENROUTER_AUTH_URL,
	OPENROUTER_BASE_URL,
	OPENROUTER_TOKEN_URL,
	oaExchangeOpenRouterCode,
	oaParseOpenRouterCode,
	oaStartOpenRouterSignIn,
} from "../src/oauth/openrouter";
import { DEFAULT_SETTINGS, OpenAgentSettingsTab, type PluginSettings } from "../src/settings";
import { NoticeMock, createMockApp, requestUrlMock } from "./setup";

function hex(bytes: Uint8Array): string {
	return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function queryOf(url: string): URLSearchParams {
	return new URLSearchParams(url.slice(url.indexOf("?") + 1));
}

describe("pkce", () => {
	it("hashes empty input to the known SHA-256 digest", () => {
		expect(hex(oaSha256(""))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
	});

	it("hashes one short string to the known SHA-256 digest", () => {
		expect(hex(oaSha256("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	});

	it("hashes a multi-block string to the known SHA-256 digest", () => {
		expect(hex(oaSha256("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))).toBe(
			"248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
		);
	});

	it("derives the RFC 7636 code challenge", () => {
		expect(oaCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
			"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
		);
	});

	it("encodes unpadded base64url for every remainder length", () => {
		expect(oaBase64Url(new Uint8Array([0x66]))).toBe("Zg");
		expect(oaBase64Url(new Uint8Array([0x66, 0x6f]))).toBe("Zm8");
		expect(oaBase64Url(new Uint8Array([0x66, 0x6f, 0x6f]))).toBe("Zm9v");
		expect(oaBase64Url(new Uint8Array([0xfb, 0xff]))).toBe("-_8");
	});

	it("makes a 43-character verifier that changes on every call", () => {
		const first = oaRandomVerifier();
		expect(first).toHaveLength(43);
		expect(first).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(oaRandomVerifier()).not.toBe(first);
	});
});

describe("OpenRouter sign-in URL", () => {
	it("asks for S256 with no callback URL, so the page shows the code", () => {
		const signIn = oaStartOpenRouterSignIn();
		expect(signIn.url.startsWith(`${OPENROUTER_AUTH_URL}?`)).toBe(true);
		const query = queryOf(signIn.url);
		expect(query.get("code_challenge_method")).toBe("S256");
		expect(query.get("code_challenge")).toBe(oaCodeChallenge(signIn.verifier));
		expect(query.get("key_label")).toBe("Obsidian Open Agent");
		expect(query.has("callback_url")).toBe(false);
	});

	it("labels the issued key when asked", () => {
		expect(queryOf(oaStartOpenRouterSignIn("Notes").url).get("key_label")).toBe("Notes");
	});
});

describe("oaParseOpenRouterCode", () => {
	it("accepts a bare code", () => {
		expect(oaParseOpenRouterCode("  abc123  ")).toBe("abc123");
	});

	it("reads the code out of a pasted callback URL", () => {
		expect(oaParseOpenRouterCode("obsidian://open-agent-auth?code=abc123&state=xyz")).toBe("abc123");
		expect(oaParseOpenRouterCode("https://example.test/cb?state=xyz&code=abc123")).toBe("abc123");
	});

	it("decodes a percent-encoded code", () => {
		expect(oaParseOpenRouterCode("https://example.test/cb?code=a%2Fb")).toBe("a/b");
	});

	it("rejects empty input", () => {
		expect(() => oaParseOpenRouterCode("   ")).toThrow(/Paste the authorization code/);
	});

	it("rejects a link with no code in it", () => {
		expect(() => oaParseOpenRouterCode("obsidian://open-agent-auth?state=xyz")).toThrow(/no code/);
	});
});

describe("oaExchangeOpenRouterCode", () => {
	it("posts the verifier and returns the issued key", async () => {
		requestUrlMock.mockResolvedValueOnce({ status: 200, text: JSON.stringify({ key: "sk-or-v1-abc" }) });

		await expect(oaExchangeOpenRouterCode("code-1", "verifier-1")).resolves.toBe("sk-or-v1-abc");

		expect(requestUrlMock).toHaveBeenCalledWith(expect.objectContaining({
			url: OPENROUTER_TOKEN_URL,
			method: "POST",
			throw: false,
		}));
		const calls = requestUrlMock.mock.calls as unknown as Array<[{ body: string }]>;
		expect(JSON.parse(calls[0][0].body)).toEqual({
			code: "code-1",
			code_verifier: "verifier-1",
			code_challenge_method: "S256",
		});
	});

	it("reports the reason from a failed exchange", async () => {
		requestUrlMock.mockResolvedValueOnce({
			status: 403,
			text: JSON.stringify({ error: { message: "Invalid code challenge" } }),
		});

		await expect(oaExchangeOpenRouterCode("code-1", "verifier-1")).rejects.toThrow(
			"OpenRouter sign-in failed: Invalid code challenge",
		);
	});

	it("falls back to the status when a failure carries no reason", async () => {
		requestUrlMock.mockResolvedValueOnce({ status: 500, text: "not json" });

		await expect(oaExchangeOpenRouterCode("code-1", "verifier-1")).rejects.toThrow(/status 500/);
	});

	it("rejects a reply with no key", async () => {
		requestUrlMock.mockResolvedValueOnce({ status: 200, text: JSON.stringify({ ok: true }) });

		await expect(oaExchangeOpenRouterCode("code-1", "verifier-1")).rejects.toThrow(/did not return a key/);
	});
});

interface SignInApi {
	openRouterCode: string;
	startOpenRouterSignIn(): void;
	finishOpenRouterSignIn(): Promise<void>;
}

/** Build a settings tab whose plugin records saves, with the repaint stubbed out. */
function buildTab(settings: PluginSettings): { api: SignInApi; saved: PluginSettings[]; plugin: { pendingOpenRouterSignIn: unknown } } {
	const saved: PluginSettings[] = [];
	const plugin = {
		settings,
		saveSettings: async () => {
			saved.push({ ...settings });
		},
		pendingOpenRouterSignIn: null,
		manifest: { dir: "test" },
	};
	const tab = new OpenAgentSettingsTab(createMockApp() as never, plugin as never);
	vi.spyOn(tab, "display").mockImplementation(() => undefined);
	return { api: tab as unknown as SignInApi, saved, plugin };
}

describe("OpenRouter sign-in in the settings tab", () => {
	it("stores the issued key and the OpenRouter base URL", async () => {
		const settings: PluginSettings = { ...DEFAULT_SETTINGS, baseUrl: "https://api.example.test/v1", apiKey: "old", model: "m" };
		const { api, saved, plugin } = buildTab(settings);
		requestUrlMock.mockResolvedValueOnce({ status: 200, text: JSON.stringify({ key: "sk-or-v1-new" }) });

		api.startOpenRouterSignIn();
		expect(plugin.pendingOpenRouterSignIn).not.toBeNull();

		api.openRouterCode = "pasted-code";
		await api.finishOpenRouterSignIn();

		expect(settings.apiKey).toBe("sk-or-v1-new");
		expect(settings.baseUrl).toBe(OPENROUTER_BASE_URL);
		expect(saved).toHaveLength(1);
		expect(plugin.pendingOpenRouterSignIn).toBeNull();
		expect(NoticeMock).toHaveBeenCalledWith("Signed in to OpenRouter.");
	});

	it("keeps the old key and warns when the exchange fails", async () => {
		const settings: PluginSettings = { ...DEFAULT_SETTINGS, baseUrl: "https://api.example.test/v1", apiKey: "old", model: "m" };
		const { api, saved, plugin } = buildTab(settings);
		requestUrlMock.mockResolvedValueOnce({
			status: 403,
			text: JSON.stringify({ error: "code expired" }),
		});

		api.startOpenRouterSignIn();
		api.openRouterCode = "stale-code";
		await api.finishOpenRouterSignIn();

		expect(settings.apiKey).toBe("old");
		expect(settings.baseUrl).toBe("https://api.example.test/v1");
		expect(saved).toHaveLength(0);
		expect(plugin.pendingOpenRouterSignIn).not.toBeNull();
		expect(NoticeMock).toHaveBeenCalledWith("OpenRouter sign-in failed: code expired");
	});
});
