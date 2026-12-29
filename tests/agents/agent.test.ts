import { describe, expect, it, vi } from "vitest";
import { Agent } from "../../src/agents/agent";
import { ConsentManager } from "../../src/consent/manager";
import { ToolRegistry } from "../../src/tools/registry";
import type { LoopEvent, ModelProvider, ToolDef } from "../../src/types";

const definition = { id: "test", name: "Test", systemPrompt: "Test" };

function toolCallThenText(
	toolName: string,
	args: Record<string, unknown>,
): { provider: ModelProvider; streamCount: () => number } {
	let calls = 0;
	const provider: ModelProvider = {
		stream: async function* () {
			if (calls === 0) {
				yield {
					kind: "tool_call_assembled" as const,
					calls: [
						{
							id: "call-1",
							name: toolName,
							arguments: args,
							rawArguments: JSON.stringify(args),
						},
					],
				};
				yield { kind: "done" as const, finishReason: "tool_calls" as const };
			} else {
				yield { kind: "text" as const, text: "after tool" };
				yield { kind: "done" as const, finishReason: "stop" as const };
			}
			calls += 1;
		},
	};
	return { provider, streamCount: () => calls };
}

function providerThatAlwaysCallsATool(toolName: string): { provider: ModelProvider; streamCount: () => number } {
	let calls = 0;
	const provider: ModelProvider = {
		stream: async function* () {
			calls += 1;
			yield {
				kind: "tool_call_assembled" as const,
				calls: [
					{
						id: `call-${calls}`,
						name: toolName,
						arguments: {},
						rawArguments: "{}",
					},
				],
			};
			yield { kind: "done" as const, finishReason: "tool_calls" as const };
		},
	};
	return { provider, streamCount: () => calls };
}

function providerThatCallsToolForSteps(
	toolName: string,
	toolSteps: number,
): { provider: ModelProvider; streamCount: () => number } {
	let calls = 0;
	const provider: ModelProvider = {
		stream: async function* () {
			calls += 1;
			if (calls <= toolSteps) {
				yield {
					kind: "tool_call_assembled" as const,
					calls: [
						{
							id: `call-${calls}`,
							name: toolName,
							arguments: {},
							rawArguments: "{}",
						},
					],
				};
				yield { kind: "done" as const, finishReason: "tool_calls" as const };
			} else {
				yield { kind: "text" as const, text: "done" };
				yield { kind: "done" as const, finishReason: "stop" as const };
			}
		},
	};
	return { provider, streamCount: () => calls };
}

function providerThatReturns(
	text: string,
	finishReason: "stop" | "tool_calls" | "length" | "content_filter" | "unknown",
): ModelProvider {
	return {
		stream: async function* () {
			yield { kind: "text" as const, text };
			yield { kind: "done" as const, finishReason };
		},
	};
}

async function collect(
	agent: Agent,
	provider: ModelProvider,
	opts: { tools?: ToolRegistry; consent?: ConsentManager; maxSteps?: number; sessionId?: string } = {},
): Promise<LoopEvent[]> {
	const events: LoopEvent[] = [];
	for await (const event of agent.run({
		messages: [{ role: "user", content: "go" }],
		provider,
		tools: opts.tools,
		consent: opts.consent,
		maxSteps: opts.maxSteps,
		sessionId: opts.sessionId,
	})) {
		events.push(event);
	}
	return events;
}

describe("Agent runtime guards", () => {
	it("skips the consent prompt for a mutating tool with requiresApproval=false", async () => {
		const run = vi.fn(async () => ({ ok: true as const, value: "saved" }));
		const registry = new ToolRegistry();
		registry.register({
			name: "image_generate",
			description: "Generate",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "vault_write",
			mutates: true,
			requiresApproval: false,
			run,
		} satisfies ToolDef);
		const consent = new ConsentManager(() => ({ vault_read: "always", vault_write: "ask", web: "always" }));
		const { provider, streamCount } = toolCallThenText("image_generate", {});

		const events = await collect(new Agent(definition), provider, { tools: registry, consent });

		expect(events.some((event) => event.kind === "consent_requested")).toBe(false);
		expect(run).toHaveBeenCalledTimes(1);
		expect(streamCount()).toBe(2);
		expect(events.at(-1)).toEqual({ kind: "done", finishReason: "stop" });
	});

	it("still requests consent for a mutating tool when requiresApproval is omitted", async () => {
		const run = vi.fn(async () => ({ ok: true as const, value: "saved" }));
		const registry = new ToolRegistry();
		registry.register({
			name: "vault_write",
			description: "Write",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "vault_write",
			mutates: true,
			run,
		} satisfies ToolDef);
		const consent = new ConsentManager(() => ({ vault_read: "always", vault_write: "ask", web: "always" }));
		const { provider } = toolCallThenText("vault_write", {});

		const events: LoopEvent[] = [];
		for await (const event of new Agent(definition).run({
			messages: [{ role: "user", content: "go" }],
			provider,
			tools: registry,
			consent,
		})) {
			events.push(event);
			if (event.kind === "consent_requested") setTimeout(() => consent.resolveConsent("approve"), 0);
		}

		expect(events.some((event) => event.kind === "consent_requested")).toBe(true);
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("refuses a non-mutating tool when its category mode is never", async () => {
		const run = vi.fn(async () => ({ ok: true as const, value: "fetched" }));
		const registry = new ToolRegistry();
		registry.register({
			name: "web_fetch",
			description: "Fetch",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "web",
			mutates: false,
			run,
		} satisfies ToolDef);
		const consent = new ConsentManager(() => ({ vault_read: "always", vault_write: "ask", web: "never" }));
		const { provider } = toolCallThenText("web_fetch", {});

		const events = await collect(new Agent(definition), provider, { tools: registry, consent });

		expect(run).not.toHaveBeenCalled();
		expect(events.some((event) => event.kind === "consent_requested")).toBe(false);
		const finished = events.find((event) => event.kind === "tool_call_finished");
		expect(finished).toBeDefined();
		expect(String((finished as { result: { error: string } }).result.error).startsWith("ConsentDeniedError")).toBe(
			true,
		);
		expect(events.at(-1)).toEqual({ kind: "done" });
	});

	it("refuses a non-mutating tool when no consent manager is supplied", async () => {
		const run = vi.fn(async () => ({ ok: true as const, value: "Alpha body" }));
		const registry = new ToolRegistry();
		registry.register({
			name: "vault_read",
			description: "Read",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "vault_read",
			mutates: false,
			run,
		} satisfies ToolDef);
		const { provider } = toolCallThenText("vault_read", {});

		const events = await collect(new Agent(definition), provider, { tools: registry });

		expect(run).not.toHaveBeenCalled();
		const finished = events.find((event) => event.kind === "tool_call_finished");
		expect(finished).toBeDefined();
		expect(String((finished as { result: { error: string } }).result.error).startsWith("ConsentDeniedError")).toBe(
			true,
		);
	});

	it("runs a non-mutating tool normally when its category mode is always", async () => {
		const run = vi.fn(async () => ({ ok: true as const, value: "fetched" }));
		const registry = new ToolRegistry();
		registry.register({
			name: "web_fetch",
			description: "Fetch",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "web",
			mutates: false,
			run,
		} satisfies ToolDef);
		const consent = new ConsentManager(() => ({ vault_read: "always", vault_write: "ask", web: "always" }));
		const { provider, streamCount } = toolCallThenText("web_fetch", {});

		const events = await collect(new Agent(definition), provider, { tools: registry, consent });

		expect(run).toHaveBeenCalledTimes(1);
		expect(events.some((event) => event.kind === "consent_requested")).toBe(false);
		expect(events.at(-1)).toEqual({ kind: "done", finishReason: "stop" });
		expect(streamCount()).toBe(2);
	});

	it("ends the run after a failed tool call when stopOnFailure=true", async () => {
		const registry = new ToolRegistry();
		registry.register({
			name: "image_generate",
			description: "Generate",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "vault_write",
			mutates: true,
			requiresApproval: false,
			stopOnFailure: true,
			run: vi.fn(async () => ({ ok: false as const, error: "ImageGenerationProviderError: boom" })),
		} satisfies ToolDef);
		const consent = new ConsentManager(() => ({ vault_read: "always", vault_write: "always", web: "always" }));
		const { provider, streamCount } = toolCallThenText("image_generate", {});

		const events = await collect(new Agent(definition), provider, { tools: registry, consent });

		expect(streamCount()).toBe(1);
		expect(events.some((event) => event.kind === "text")).toBe(false);
		expect(events.at(-1)).toEqual({ kind: "done" });
	});

	it("ends the run after an argument-validation failure when stopOnFailure=true", async () => {
		const run = vi.fn(async () => ({ ok: true as const, value: null }));
		const registry = new ToolRegistry();
		registry.register({
			name: "image_generate",
			description: "Generate",
			schema: {
				type: "object",
				properties: { path: { type: "string" } },
				required: ["path"],
				additionalProperties: false,
			},
			category: "vault_write",
			mutates: true,
			requiresApproval: false,
			stopOnFailure: true,
			run,
		} satisfies ToolDef<{ path: string }>);
		const { provider, streamCount } = toolCallThenText("image_generate", {});

		const events = await collect(new Agent(definition), provider, { tools: registry });

		expect(run).not.toHaveBeenCalled();
		expect(streamCount()).toBe(1);
		expect(events.at(-1)).toEqual({ kind: "done" });
	});

	it("continues after a failed tool call when stopOnFailure is omitted", async () => {
		const registry = new ToolRegistry();
		registry.register({
			name: "vault_read",
			description: "Read",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "vault_read",
			mutates: false,
			run: vi.fn(async () => ({ ok: false as const, error: "Boom" })),
		} satisfies ToolDef);
		const consent = new ConsentManager(() => ({ vault_read: "always", vault_write: "always", web: "always" }));
		const { provider, streamCount } = toolCallThenText("vault_read", {});

		const events = await collect(new Agent(definition), provider, { tools: registry, consent });

		expect(streamCount()).toBe(2);
		expect(events.some((event) => event.kind === "text")).toBe(true);
		expect(events.at(-1)).toEqual({ kind: "done", finishReason: "stop" });
	});

	it("stops after 8 steps when an explicit maxSteps cap is exhausted", async () => {
		const registry = new ToolRegistry();
		registry.register({
			name: "vault_read",
			description: "Read",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "vault_read",
			mutates: false,
			run: vi.fn(async () => ({ ok: true as const, value: null })),
		} satisfies ToolDef);
		const consent = new ConsentManager(() => ({ vault_read: "always", vault_write: "always", web: "always" }));
		const { provider, streamCount } = providerThatAlwaysCallsATool("vault_read");

		const events = await collect(new Agent(definition), provider, {
			tools: registry,
			consent,
			maxSteps: 8,
		});

		expect(events.filter((event) => event.kind === "tool_call_started")).toHaveLength(8);
		expect(streamCount()).toBe(8);
		expect(events.some((event) => event.kind === "cap_hit")).toBe(true);
	});

	it("runs more than 8 tool steps by default with no cap_hit", async () => {
		const registry = new ToolRegistry();
		registry.register({
			name: "vault_read",
			description: "Read",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "vault_read",
			mutates: false,
			run: vi.fn(async () => ({ ok: true as const, value: null })),
		} satisfies ToolDef);
		const consent = new ConsentManager(() => ({ vault_read: "always", vault_write: "always", web: "always" }));
		const { provider, streamCount } = providerThatCallsToolForSteps("vault_read", 12);

		const events = await collect(new Agent(definition), provider, { tools: registry, consent });

		expect(events.filter((event) => event.kind === "tool_call_started")).toHaveLength(12);
		expect(streamCount()).toBe(13);
		expect(events.some((event) => event.kind === "cap_hit")).toBe(false);
		expect(events.at(-1)).toEqual({ kind: "done", finishReason: "stop" });
	});

	it.each([0, Number.NaN])("treats invalid maxSteps %s as unbounded", async (maxSteps) => {
		const registry = new ToolRegistry();
		registry.register({
			name: "vault_read",
			description: "Read",
			schema: { type: "object", properties: {}, additionalProperties: false },
			category: "vault_read",
			mutates: false,
			run: vi.fn(async () => ({ ok: true as const, value: null })),
		} satisfies ToolDef);
		const consent = new ConsentManager(() => ({ vault_read: "always", vault_write: "always", web: "always" }));
		const { provider, streamCount } = providerThatCallsToolForSteps("vault_read", 3);

		const events = await collect(new Agent(definition), provider, {
			tools: registry,
			consent,
			maxSteps,
		});

		expect(events.filter((event) => event.kind === "tool_call_started")).toHaveLength(3);
		expect(streamCount()).toBe(4);
		expect(events.some((event) => event.kind === "cap_hit")).toBe(false);
		expect(events.at(-1)).toEqual({ kind: "done", finishReason: "stop" });
	});

	it("reports the provider finish reason on the final done event", async () => {
		const provider = providerThatReturns("hello", "length");

		const events = await collect(new Agent(definition), provider);

		expect(events.at(-1)).toEqual({ kind: "done", finishReason: "length" });
	});
});
