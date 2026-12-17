/**
 * OpenRouter sign-in by PKCE. The flow is headless: with no callback_url the
 * OpenRouter page shows the authorization code, and the user pastes it here.
 */
import { requestUrl } from "obsidian";
import { oaCodeChallenge, oaRandomVerifier } from "./pkce";

export const OPENROUTER_AUTH_URL = "https://openrouter.ai/auth";
export const OPENROUTER_TOKEN_URL = "https://openrouter.ai/api/v1/auth/keys";
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** A sign-in that waits for the user to paste the code the page shows. */
export interface OpenRouterSignIn {
	verifier: string;
	url: string;
}

/** Start a PKCE sign-in and keep the verifier for the exchange. */
export function oaStartOpenRouterSignIn(keyLabel = "Obsidian Open Agent"): OpenRouterSignIn {
	const verifier = oaRandomVerifier();
	const query = new URLSearchParams({
		code_challenge: oaCodeChallenge(verifier),
		code_challenge_method: "S256",
		key_label: keyLabel,
	});
	return { verifier, url: `${OPENROUTER_AUTH_URL}?${query.toString()}` };
}

/** Read the authorization code from a bare code or a pasted callback URL. */
export function oaParseOpenRouterCode(input: string): string {
	const trimmed = input.trim();
	if (!trimmed) throw new Error("Paste the authorization code from the OpenRouter page.");
	const match = /[?&]code=([^&#\s]+)/.exec(trimmed);
	if (match?.[1]) return decodeURIComponent(match[1]);
	if (trimmed.includes("://")) {
		throw new Error("That link has no code in it. Copy the code the OpenRouter page shows.");
	}
	return trimmed;
}

/** Show a URL in the system browser. */
export function oaOpenExternal(url: string): void {
	if (typeof window === "undefined") return;
	window.open(url, "_blank", "noopener");
}

/** Exchange an authorization code for an OpenRouter key. */
export async function oaExchangeOpenRouterCode(code: string, verifier: string): Promise<string> {
	const response = await requestUrl({
		url: OPENROUTER_TOKEN_URL,
		method: "POST",
		contentType: "application/json",
		body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
		throw: false,
	});
	const body = parseJson(response.text);
	if (response.status >= 400) throw new Error(oaSignInError(body, response.status));
	const key = isRecord(body) && typeof body.key === "string" ? body.key.trim() : "";
	if (!key) throw new Error("OpenRouter did not return a key.");
	return key;
}

/** Read one usable message out of an error body. */
function oaSignInError(body: unknown, status: number): string {
	const fallback = `OpenRouter sign-in failed with status ${status}. A code expires after ten minutes.`;
	if (!isRecord(body)) return fallback;
	const error = body.error;
	const detail = typeof error === "string"
		? error
		: isRecord(error) && typeof error.message === "string"
			? error.message
			: typeof body.message === "string"
				? body.message
				: "";
	return detail.trim() ? `OpenRouter sign-in failed: ${detail.trim()}` : fallback;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return null;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
