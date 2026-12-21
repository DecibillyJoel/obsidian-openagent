import { requestUrl } from "obsidian";
import { oaGeminiSettings, oaExaSettings, oaOpenRouterSearchSettings, type PluginSettings } from "../../settings";
import type { ToolDef } from "../../types";
import { defineTool, fail, ok } from "../define";

interface WebResearchArgs {
	query: string;
}

interface GeminiPart {
	text?: string;
}

interface GeminiChunk {
	web?: { title?: string; uri?: string } | null;
}

interface GeminiCandidate {
	content?: { parts?: GeminiPart[] };
	groundingMetadata?: { groundingChunks?: GeminiChunk[] };
}

interface GeminiAnswer {
	candidates?: GeminiCandidate[];
}

/** Parse a response body, and return `null` unless it is a JSON object that is not an array. */
function oaParseJsonObject(body: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(body);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
		return parsed as Record<string, unknown>;
	} catch {
		return null;
	}
}

/** Read the text of a transport rejection, and hide the API key when the text holds it. */
function oaCauseText(error: unknown, apiKey: string): string {
	const text = error instanceof Error ? error.message : String(error);
	return apiKey.length === 0 ? text : text.split(apiKey).join("[redacted]");
}

const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const EXA_API_ENDPOINT = "https://api.exa.ai/search";
const EXA_MCP_URL = "https://mcp.exa.ai/mcp";
const OPENROUTER_SEARCH_MODEL = "google/gemma-4-31b-it";
const OPENROUTER_SEARCH_PROMPT =
	"Search the web for the query below. Answer it in at most 60 words.\n\nQuery: ";

const REQUEST_REJECTED = "GeminiRequestRejected";
const RATE_LIMITED = "GeminiRateLimited";
const NO_ANSWER = "GeminiNoAnswer";
const NETWORK_ERROR = "GeminiNetworkError: the request to Gemini did not complete";

export interface ResearchSource {
	title: string;
	uri: string;
}

export interface ResearchAnswer {
	text: string;
	sources: ResearchSource[];
	model: string;
}

interface ResearchFailure {
	error: string;
	details?: unknown;
}

/** An expected provider failure with an optional structured detail value. */
class ResearchError extends Error {
	readonly details?: unknown;

	constructor(message: string, details?: unknown) {
		super(message);
		this.name = "ResearchError";
		this.details = details;
	}
}

function failureFrom(error: unknown, apiKey: string): ResearchFailure {
	if (error instanceof ResearchError) {
		return error.details === undefined
			? { error: error.message }
			: { error: error.message, details: error.details };
	}
	return { error: oaCauseText(error, apiKey) };
}

function responseText(response: { text?: string; json?: unknown }): string {
	if (typeof response.text === "string") return response.text;
	if (response.json !== undefined) {
		try {
			return JSON.stringify(response.json);
		} catch {
			return "";
		}
	}
	return "";
}

function stringField(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function sourceTitle(url: string, title: string, index: number): string {
	const trimmed = title.trim();
	if (trimmed) return trimmed;
	try {
		const host = new URL(url).hostname;
		if (host) return host;
	} catch {
		// An invalid URL uses the generic label.
	}
	return `Source ${index + 1}`;
}

async function geminiResearch(query: string, apiKey: string, model: string): Promise<ResearchAnswer> {
	let transportError: unknown = null;
	const response = await requestUrl({
		url: `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`,
		method: "POST",
		headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
		body: JSON.stringify({
			contents: [{ role: "user", parts: [{ text: query }] }],
			tools: [{ googleSearch: {} }],
		}),
		throw: false,
	}).catch((error: unknown) => {
		transportError = error;
		return null;
	});
	if (!response) {
		throw new ResearchError(NETWORK_ERROR, { cause: oaCauseText(transportError, apiKey) });
	}

	if (response.status === 400 || response.status === 403) {
		throw new ResearchError(`${REQUEST_REJECTED}: Gemini refused the request with HTTP ${response.status}`);
	}
	if (response.status === 429) {
		throw new ResearchError(`${RATE_LIMITED}: Gemini returned HTTP 429, retry later`);
	}
	if (response.status < 200 || response.status >= 300) {
		throw new ResearchError(`${REQUEST_REJECTED}: Gemini returned HTTP ${response.status}`);
	}

	const body = responseText(response);
	const answer = oaParseJsonObject(body) as GeminiAnswer | null;
	if (!answer) {
		throw new ResearchError(`${REQUEST_REJECTED}: Gemini returned HTTP ${response.status} with a body that is not JSON`);
	}

	const candidate = answer.candidates?.[0];
	if (!candidate) {
		throw new ResearchError(`${NO_ANSWER}: Gemini returned no answer candidate, HTTP ${response.status}`);
	}

	const text = (candidate.content?.parts ?? []).map((part) => part.text ?? "").join("");
	const sources: ResearchSource[] = (candidate.groundingMetadata?.groundingChunks ?? [])
		.map((chunk) => chunk.web)
		.filter((web): web is { title?: string; uri?: string } => web != null)
		.map((web) => ({ title: web.title ?? "", uri: web.uri ?? "" }));
	if (!text.trim() && sources.length === 0) {
		throw new ResearchError(`${NO_ANSWER}: Gemini returned an empty answer, HTTP ${response.status}`);
	}
	return { text, sources, model };
}

interface WebCitation {
	title?: unknown;
	url?: unknown;
	content?: unknown;
}

function citationOf(value: unknown): WebCitation | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	const citation = raw.url_citation;
	if (typeof citation !== "object" || citation === null || Array.isArray(citation)) return null;
	return citation as WebCitation;
}

async function openRouterResearch(
	query: string,
	apiKey: string,
	baseUrl: string,
): Promise<ResearchAnswer> {
	let transportError: unknown = null;
	const response = await requestUrl({
		url: `${baseUrl}/chat/completions`,
		method: "POST",
		headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			model: OPENROUTER_SEARCH_MODEL,
			messages: [
				{
					role: "user",
					content: `${OPENROUTER_SEARCH_PROMPT}${query}`,
				},
			],
			plugins: [{ id: "web" }],
			max_tokens: 300,
		}),
		throw: false,
	}).catch((error: unknown) => {
		transportError = error;
		return null;
	});
	if (!response) {
		throw new ResearchError("OpenRouterNetworkError: the request to OpenRouter did not complete", {
			cause: oaCauseText(transportError, apiKey),
		});
	}
	if (response.status === 400 || response.status === 401 || response.status === 403) {
		throw new ResearchError(`OpenRouterRequestRejected: OpenRouter refused the request with HTTP ${response.status}`);
	}
	if (response.status === 429) {
		throw new ResearchError("OpenRouterRateLimited: OpenRouter returned HTTP 429, retry later");
	}
	if (response.status < 200 || response.status >= 300) {
		throw new ResearchError(`OpenRouterRequestRejected: OpenRouter returned HTTP ${response.status}`);
	}

	const body = responseText(response);
	const parsed = oaParseJsonObject(body);
	if (!parsed) {
		throw new ResearchError(
			`OpenRouterRequestRejected: OpenRouter returned HTTP ${response.status} with a body that is not JSON`,
		);
	}
	const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
	const first = typeof choices[0] === "object" && choices[0] !== null && !Array.isArray(choices[0])
		? (choices[0] as Record<string, unknown>)
		: undefined;
	const message = typeof first?.message === "object" && first.message !== null && !Array.isArray(first.message)
		? (first.message as Record<string, unknown>)
		: undefined;
	if (!message) {
		throw new ResearchError(`OpenRouterNoAnswer: OpenRouter returned no answer message, HTTP ${response.status}`);
	}

	const rawContent = message.content;
	let text =
		typeof rawContent === "string"
			? rawContent
			: Array.isArray(rawContent)
				? rawContent
						.map((part) =>
							typeof part === "object" && part !== null && typeof (part as { text?: unknown }).text === "string"
								? (part as { text: string }).text
								: "",
						)
						.join("")
				: "";
	const annotations = Array.isArray(message.annotations) ? message.annotations : [];
	const entries = annotations
		.map(citationOf)
		.filter((citation): citation is WebCitation => citation !== null);
	const sources: ResearchSource[] = [];
	const snippets: string[] = [];
	for (let index = 0; index < entries.length; index++) {
		const entry = entries[index];
		const url = stringField(entry.url).trim();
		if (!url) continue;
		const title = sourceTitle(url, stringField(entry.title), index);
		sources.push({ title, uri: url });
		const snippet = stringField(entry.content).replace(/\s+/g, " ").trim().slice(0, 500);
		if (snippet) snippets.push(`${snippet}\nSource: ${title} (${url})`);
	}
	if (!text.trim()) text = snippets.join("\n\n");
	if (!text.trim() && sources.length === 0) {
		throw new ResearchError(`OpenRouterNoAnswer: OpenRouter returned an empty answer, HTTP ${response.status}`);
	}
	return { text, sources, model: OPENROUTER_SEARCH_MODEL };
}

interface ExaResult {
	title?: unknown;
	url?: unknown;
	text?: unknown;
	highlights?: unknown;
}

function exaResultFields(result: ExaResult, index: number): { title: string; url: string; snippet: string } | null {
	const url = stringField(result.url).trim();
	if (!url) return null;
	const title = sourceTitle(url, stringField(result.title), index);
	const highlights = Array.isArray(result.highlights)
		? result.highlights.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
		: [];
	const content = highlights.length > 0
		? highlights.join(" ")
		: stringField(result.text).trim().slice(0, 1000);
	return { title, url, snippet: content.replace(/\s+/g, " ").trim() };
}

function exaAnswerFromResults(results: ExaResult[], model: string): ResearchAnswer {
	const sources: ResearchSource[] = [];
	const answerParts: string[] = [];
	for (let index = 0; index < results.length; index++) {
		const fields = exaResultFields(results[index], index);
		if (!fields) continue;
		sources.push({ title: fields.title, uri: fields.url });
		if (fields.snippet) answerParts.push(`${fields.snippet}\nSource: ${fields.title} (${fields.url})`);
	}
	if (sources.length === 0) {
		throw new ResearchError("ExaNoResults: Exa returned no usable search results");
	}
	return { text: answerParts.join("\n\n"), sources, model };
}

function parseExaJsonResults(text: string): ExaResult[] | null {
	const parsed = oaParseJsonObject(text);
	const results = parsed?.results;
	if (!Array.isArray(results)) return null;
	return results as ExaResult[];
}

function parseExaTextResults(text: string): ExaResult[] | null {
	const blocks = text.split(/(?=^Title: )/m).filter((block) => block.trim().length > 0);
	const results: ExaResult[] = [];
	for (const block of blocks) {
		const title = block.match(/^Title: (.+)/m)?.[1]?.trim() ?? "";
		const url = block.match(/^URL: (.+)/m)?.[1]?.trim() ?? "";
		let content = "";
		const textStart = block.indexOf("\nText: ");
		if (textStart >= 0) {
			content = block.slice(textStart + 7).trim();
		} else {
			const highlightMatch = block.match(/\nHighlights:\s*\n/);
			if (highlightMatch?.index != null) {
				content = block.slice(highlightMatch.index + highlightMatch[0].length).trim();
			}
		}
		content = content.replace(/\n---\s*$/, "").trim();
		if (!url) continue;
		results.push({ title, url, text: content });
	}
	return results.length > 0 ? results : null;
}

function parseExaMcpBody(body: string): Record<string, unknown> {
	let parsed: Record<string, unknown> | null = null;
	const dataLines = body.split("\n").filter((line) => line.startsWith("data:"));
	for (const line of dataLines) {
		const payload = line.slice(5).trim();
		if (!payload) continue;
		const candidate = oaParseJsonObject(payload);
		if (candidate?.result || candidate?.error) {
			parsed = candidate;
			break;
		}
	}
	if (!parsed) parsed = oaParseJsonObject(body);
	if (!parsed) throw new ResearchError("ExaRequestRejected: Exa MCP returned an unparseable response");
	if (parsed.error) {
		const error = parsed.error as { code?: unknown; message?: unknown };
		const code = typeof error.code === "number" ? ` ${error.code}` : "";
		const message = stringField(error.message) || "Unknown error";
		throw new ResearchError(`ExaRequestRejected: Exa MCP error${code}: ${message}`);
	}
	return parsed;
}

async function exaMcpResearch(query: string): Promise<ResearchAnswer> {
	let transportError: unknown = null;
	const response = await requestUrl({
		url: `${EXA_MCP_URL}?tools=web_search_exa`,
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			"x-exa-source": "obsidian-openagent",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: {
				name: "web_search_exa",
				arguments: { query, numResults: 5 },
			},
		}),
		throw: false,
	}).catch((error: unknown) => {
		transportError = error;
		return null;
	});
	if (!response) {
		throw new ResearchError("ExaNetworkError: the request to Exa did not complete", {
			cause: oaCauseText(transportError, ""),
		});
	}
	if (response.status === 429) {
		throw new ResearchError("ExaRateLimited: Exa returned HTTP 429, retry later");
	}
	if (response.status < 200 || response.status >= 300) {
		throw new ResearchError(`ExaRequestRejected: Exa returned HTTP ${response.status}`);
	}
	const body = responseText(response);
	if (!body.trim()) throw new ResearchError("ExaRequestRejected: Exa MCP returned an empty response");
	const parsed = parseExaMcpBody(body);
	const result = parsed.result as Record<string, unknown> | undefined;
	if (typeof result !== "object" || result === null) {
		throw new ResearchError("ExaRequestRejected: Exa MCP returned no result");
	}
	const meta = typeof result._meta === "object" && result._meta !== null
		? (result._meta as Record<string, unknown>)
		: {};
	if (meta["ai.exa/rateLimited"] === true) {
		throw new ResearchError("ExaRateLimited: the free Exa MCP search hit its rate limit, retry later");
	}
	const content = Array.isArray(result.content) ? result.content : [];
	const textEntry = content.find(
		(item): item is { type?: unknown; text?: unknown } =>
			typeof item === "object" &&
			item !== null &&
			(item as { type?: unknown }).type === "text" &&
			typeof (item as { text?: unknown }).text === "string" &&
			(item as { text: string }).text.trim().length > 0,
	) as { text: string } | undefined;
	if (result.isError) {
		throw new ResearchError(
			`ExaRequestRejected: ${textEntry?.text.trim() || "Exa MCP returned an error"}`,
		);
	}
	if (!textEntry) throw new ResearchError("ExaNoResults: Exa MCP returned empty content");
	const results = parseExaJsonResults(textEntry.text) ?? parseExaTextResults(textEntry.text);
	if (!results) {
		throw new ResearchError(`ExaRequestRejected: Exa MCP returned no parseable results`);
	}
	return exaAnswerFromResults(results, "exa-mcp");
}

async function exaApiResearch(query: string, apiKey: string): Promise<ResearchAnswer> {
	let transportError: unknown = null;
	const response = await requestUrl({
		url: EXA_API_ENDPOINT,
		method: "POST",
		headers: {
			"x-api-key": apiKey,
			"Content-Type": "application/json",
			"x-exa-integration": "obsidian-openagent",
		},
		body: JSON.stringify({
			query,
			type: "auto",
			numResults: 5,
			contents: { highlights: true },
		}),
		throw: false,
	}).catch((error: unknown) => {
		transportError = error;
		return null;
	});
	if (!response) {
		throw new ResearchError("ExaNetworkError: the request to Exa did not complete", {
			cause: oaCauseText(transportError, apiKey),
		});
	}
	if (response.status === 429) {
		throw new ResearchError("ExaRateLimited: Exa returned HTTP 429, retry later");
	}
	if (response.status < 200 || response.status >= 300) {
		throw new ResearchError(`ExaRequestRejected: Exa returned HTTP ${response.status}`);
	}
	const parsed = oaParseJsonObject(responseText(response));
	const results = parsed?.results;
	if (!Array.isArray(results)) {
		throw new ResearchError("ExaRequestRejected: Exa returned a body that is not a results object");
	}
	return exaAnswerFromResults(results as ExaResult[], "exa");
}

export function webResearchTool(getSettings: () => PluginSettings): ToolDef<WebResearchArgs> {
	return defineTool<WebResearchArgs>({
		name: "research",
		description:
			"Answer one research question with web search and return the answer text with its source links. It uses Gemini when a key is set, then OpenRouter, then Exa. Use short, self-contained queries.",
		category: "web",
		mutates: false,
		timeoutMs: 60_000,
		isAvailable: () => true,
		schema: {
			type: "object",
			properties: {
				query: { type: "string", description: "Research question to answer." },
			},
			required: ["query"],
		},
		async run(args) {
			const settings = getSettings();
			const gemini = oaGeminiSettings(settings);
			const openRouter = oaOpenRouterSearchSettings(settings);
			const exa = oaExaSettings(settings);
			const attempts: Array<{ apiKey: string; run: () => Promise<ResearchAnswer> }> = [];
			if (gemini.apiKey.length > 0) {
				attempts.push({
					apiKey: gemini.apiKey,
					run: () => geminiResearch(args.query, gemini.apiKey, gemini.model),
				});
			}
			if (openRouter) {
				attempts.push({
					apiKey: openRouter.apiKey,
					run: () => openRouterResearch(args.query, openRouter.apiKey, openRouter.baseUrl),
				});
			}
			attempts.push({
				apiKey: exa.apiKey,
				run: () => (exa.apiKey.length > 0 ? exaApiResearch(args.query, exa.apiKey) : exaMcpResearch(args.query)),
			});

			let firstFailure: ResearchFailure | undefined;
			for (const attempt of attempts) {
				try {
					const value = await attempt.run();
					return ok(value);
				} catch (error) {
					firstFailure ??= failureFrom(error, attempt.apiKey);
				}
			}
			if (!firstFailure) return fail(`${REQUEST_REJECTED}: no research provider is available`);
			return firstFailure.details === undefined
				? fail(firstFailure.error)
				: fail(firstFailure.error, firstFailure.details);
		},
	});
}
