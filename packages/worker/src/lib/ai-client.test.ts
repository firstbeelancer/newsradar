import { afterEach, describe, expect, it, vi } from "vitest";
import { complete } from "./ai-client.js";

afterEach(() => vi.unstubAllGlobals());

describe("AI completion endpoint", () => {
  it("rejects a translation stopped at the output limit, even if the text looks Russian", async () => {
    vi.stubGlobal("fetch", async () => Response.json({
      choices: [{ message: { content: "Первая часть перевода" }, finish_reason: "length" }],
    }));
    await expect(complete({
      provider: "openai", apiKey: "test-key", process: "translation",
      model: "test", messages: [{ role: "user", content: "Test" }],
    })).rejects.toThrow("лимите длины");
  });

  it("uses CoArena's versioned chat endpoint with a previously configured short base URL", async () => {
    const request = vi.fn(async () => Response.json({ choices: [{ message: { content: "Test answer" } }] }));
    vi.stubGlobal("fetch", request);

    await expect(complete({
      provider: "openai",
      baseUrl: "https://coarena.ai/api/",
      apiKey: "test-key",
      model: "claude-fable-5",
      messages: [{ role: "user", content: "Test prompt" }],
    })).resolves.toBe("Test answer");

    expect(request).toHaveBeenCalledWith("https://coarena.ai/api/v1/chat/completions", expect.objectContaining({
      method: "POST",
      body: expect.stringContaining('"model":"claude-fable-5"'),
    }));
  });

  it("sends reasoning effort to OpenRouter and retries without it on 400 reasoning errors", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"reasoning parameter not supported"}}', { status: 400 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '{"relevance":80}' }, finish_reason: "stop" }] }));
    vi.stubGlobal("fetch", request);

    const out = await complete({
      provider: "openrouter",
      apiKey: "test-key",
      process: "scoring",
      model: "meta/muse-ember-1.1:free",
      reasoningEffort: "minimal",
      maxTokens: 1024,
      messages: [{ role: "user", content: "Score" }],
    });

    expect(out).toBe('{"relevance":80}');
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]?.[1]?.body).toContain('"reasoning":{"effort":"minimal"}');
    expect(request.mock.calls[1]?.[1]?.body).not.toContain('"reasoning"');
  });

  it("fails clearly when a reasoning model exhausts max_tokens and returns empty content", async () => {
    vi.stubGlobal("fetch", async () => Response.json({
      choices: [{ message: { content: null }, finish_reason: "length" }],
    }));

    await expect(complete({
      provider: "openrouter",
      apiKey: "test-key",
      process: "scoring",
      model: "meta/muse-ember-1.1:free",
      maxTokens: 80,
      messages: [{ role: "user", content: "Score" }],
    })).rejects.toThrow("лимите токенов");
  });
});
