import { describe, expect, it } from "vitest";
import { oaAssembleToolCallFragments, oaParseArguments, oaStreamChatDeltas } from "../../src/streaming/chat-stream";
import { oaSseResponse } from "../setup";

async function collect(payloads: string[], opts?: { chunkSize?: number }): Promise<unknown[]> {
	const body = (oaSseResponse(payloads, opts) as { body: ReadableStream<Uint8Array> }).body;
	const seen: unknown[] = [];
	for await (const delta of oaStreamChatDeltas(body)) seen.push(delta);
	return seen;
}

describe("oaStreamChatDeltas", () => {
	it("reads content deltas and the finish reason", async () => {
		const seen = await collect([
			'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
			'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
			'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
			'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
			"data: [DONE]\n\n",
		]);
		expect(seen).toEqual([{ content: "Hel" }, { content: "lo" }, { finishReason: "stop" }]);
	});

	it("reads a reasoning delta separately from content", async () => {
		const seen = await collect([
			'data: {"choices":[{"delta":{"reasoning":"17 * 23"}}]}\n\n',
			'data: {"choices":[{"delta":{"content":"391"}}]}\n\n',
			'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
			"data: [DONE]\n\n",
		]);
		expect(seen).toEqual([{ reasoning: "17 * 23" }, { content: "391" }, { finishReason: "stop" }]);
	});

	it("falls back to reasoning_content when reasoning is absent", async () => {
		const seen = await collect([
			'data: {"choices":[{"delta":{"reasoning_content":"step one"}}]}\n\n',
			'data: {"choices":[{"delta":{"reasoning":"step two"}}]}\n\n',
			"data: [DONE]\n\n",
		]);
		expect(seen).toEqual([{ reasoning: "step one" }, { reasoning: "step two" }]);
	});

	it("reads a data line split across chunks, with CRLF endings", async () => {
		const seen = await collect(
			['data: {"choices":[{"delta":{"content":"split"}}]}\r\n\r\n', "data: [DONE]\r\n\r\n"],
			{ chunkSize: 7 },
		);
		expect(seen).toEqual([{ content: "split" }]);
	});

	it("reads a multi-byte character split across chunks", async () => {
		const seen = await collect(
			['data: {"choices":[{"delta":{"content":"caf\\u00e9"}}]}\n\n', "data: [DONE]\n\n"],
			{ chunkSize: 3 },
		);
		expect(seen).toEqual([{ content: "café" }]);
	});

	it("ignores empty lines, comments, and unknown vendor keys", async () => {
		const seen = await collect([
			": ping\n\n",
			'\ndata: {"choices":[{"delta":{},"x_nanogpt_tool_progress":{"status":"preparing"}}]}\n\n',
			'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
			"data: [DONE]\n\n",
		]);
		expect(seen).toEqual([{ content: "ok" }]);
	});

	it("passes reasoning details through unchanged", async () => {
		const seen = await collect([
			'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"let me think"},{"type":"reasoning.encrypted","data":"abc"}]}}]}\n\n',
			"data: [DONE]\n\n",
		]);
		expect(seen).toEqual([
			{
				reasoningDetails: [
					{ type: "reasoning.text", text: "let me think" },
					{ type: "reasoning.encrypted", data: "abc" },
				],
			},
		]);
	});

	it("assembles a tool call split across two argument fragments", async () => {
		const seen = await collect([
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"vault_read","arguments":"{\\"path\\":"}}]}}]}\n\n',
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Notes/test.md\\"}"}}]}}]}\n\n',
			'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
			"data: [DONE]\n\n",
		]);
		expect(seen).toEqual([
			{
				toolCalls: [
					{
						id: "call_1",
						name: "vault_read",
						arguments: { path: "Notes/test.md" },
						rawArguments: '{"path":"Notes/test.md"}',
					},
				],
				finishReason: "tool_calls",
			},
		]);
	});

	it("returns no deltas for an empty body", async () => {
		expect(await collect([])).toEqual([]);
	});

	it("flushes buffered tool calls at [DONE] without a finish reason", async () => {
		const seen = await collect([
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"vault_list","arguments":"{}"}}]}}]}\n\n',
			"data: [DONE]\n\n",
		]);
		expect(seen).toEqual([
			{
				toolCalls: [{ id: "call_1", name: "vault_list", arguments: {}, rawArguments: "{}" }],
			},
		]);
	});

	it("flushes buffered tool calls at stream EOF without finish reason or [DONE]", async () => {
		const seen = await collect([
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"vault_list","arguments":"{\\"limit\\":1}"}}]}}]}\n\n',
		]);
		expect(seen).toEqual([
			{
				toolCalls: [{ id: "call_1", name: "vault_list", arguments: { limit: 1 }, rawArguments: '{"limit":1}' }],
			},
		]);
	});

	it("does not emit duplicate tool calls when finish_reason already emitted them", async () => {
		const seen = await collect([
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"vault_list","arguments":"{}"}}]}}]}\n\n',
			'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
			"data: [DONE]\n\n",
		]);
		const toolCallDeltas = seen.filter((delta) => Array.isArray((delta as { toolCalls?: unknown }).toolCalls));
		expect(toolCallDeltas).toHaveLength(1);
		expect(seen).toEqual([
			{
				toolCalls: [{ id: "call_1", name: "vault_list", arguments: {}, rawArguments: "{}" }],
				finishReason: "tool_calls",
			},
		]);
	});

	it("processes a trailing line that lacks a newline at EOF", async () => {
		const seen = await collect(['data: {"choices":[{"delta":{"content":"tail"}}]}']);
		expect(seen).toEqual([{ content: "tail" }]);
	});

	it("marks invalid tool-call JSON with a parse error sentinel", async () => {
		const seen = await collect([
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"vault_read","arguments":"{\\"path\\":"}}]}}]}\n\n',
			'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
			"data: [DONE]\n\n",
		]);
		expect(seen).toEqual([
			{
				toolCalls: [
					{
						id: "call_1",
						name: "vault_read",
						arguments: { __parse_error: true, raw: '{"path":' },
						rawArguments: '{"path":',
					},
				],
				finishReason: "tool_calls",
			},
		]);
	});
});

describe("oaParseArguments", () => {
	it("returns an empty object for empty and whitespace-only input", () => {
		expect(oaParseArguments("")).toEqual({});
		expect(oaParseArguments("  \n ")).toEqual({});
	});

	it("returns the parsed value for valid JSON", () => {
		expect(oaParseArguments('{"path":"a.md"}')).toEqual({ path: "a.md" });
	});

	it("returns a parse error sentinel for invalid JSON", () => {
		expect(oaParseArguments("{")).toEqual({ __parse_error: true, raw: "{" });
	});
});

describe("oaAssembleToolCallFragments", () => {
	it("keeps a fragment that has no arguments", () => {
		expect(oaAssembleToolCallFragments([{ index: 0, id: "call_9", name: "vault_list" }])).toEqual([
			{ id: "call_9", name: "vault_list", arguments: {}, rawArguments: "" },
		]);
	});
});
