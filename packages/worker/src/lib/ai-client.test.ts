import { afterEach, describe, expect, it, vi } from "vitest";
import { complete } from "./ai-client.js";

afterEach(() => vi.unstubAllGlobals());

describe("AI completion endpoint", () => {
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
});
