import { describe, expect, it, vi } from "vitest";
import { fetchPublicProvider } from "@newsradar/provider-http";
import { getProviderEndpoint, listProviderModels } from "../../src/modules/ai-providers/catalog.js";

describe("AI provider catalog", () => {
  it("uses CoArena's inference API for the short base URL and leaves other hosts alone", async () => {
    const baseUrl = "https://coarena.ai/api/v1";
    for (const url of ["https://coarena.ai/api", "https://coarena.ai/api/", `${baseUrl}/models`, `${baseUrl}/chat/completions`]) {
      expect(getProviderEndpoint(url)).toMatchObject({ provider: "openai", baseUrl });
    }
    expect(getProviderEndpoint("https://gateway.example/api").baseUrl).toBe("https://gateway.example/api");
    const fetchImpl = vi.fn(async (url: URL) => {
      expect(url.href).toBe(`${baseUrl}/models`);
      return Response.json({ object: "list", data: [{ id: "claude-fable-5" }], has_more: false });
    });
    await expect(listProviderModels("openai", "https://coarena.ai/api", "test-key", fetchImpl)).resolves.toEqual([
      { id: "claude-fable-5", label: "claude-fable-5" },
    ]);
  });

  it("takes a custom chat endpoint and keeps the exact model IDs from the provider", async () => {
    const { provider, baseUrl } = getProviderEndpoint(" https://gateway.example/api/v1/chat/completions/ ");
    expect(provider).toBe("openai");
    expect(baseUrl).toBe("https://gateway.example/api/v1");
    const fetchImpl = vi.fn(async () => Response.json({ data: [
      { id: "team/model-a:free", name: "Model A" },
      { id: "other/model-a:free", name: "Other Model A" },
      { id: "team/model-a:free", name: "Duplicate" },
    ] }));
    await expect(listProviderModels(provider, baseUrl, "test-key", fetchImpl)).resolves.toEqual([
      { id: "team/model-a:free", label: "Model A" },
      { id: "other/model-a:free", label: "Other Model A" },
    ]);
    expect(fetchImpl).toHaveBeenCalledWith(new URL(`${baseUrl}/models`), expect.objectContaining({
      headers: { Accept: "application/json", Authorization: "Bearer test-key" },
    }));
  });

  it("collects additional model pages using the same provider URL and key", async () => {
    const paths: string[] = [];
    const fetchImpl = vi.fn(async (url: URL) => {
      paths.push(url.href);
      return url.searchParams.has("after_id")
        ? Response.json({ data: [{ id: "claude-next" }], has_more: false })
        : Response.json({ data: [{ id: "claude-first" }], has_more: true, last_id: "claude-first" });
    });
    await expect(listProviderModels("anthropic", "https://api.anthropic.com/v1", "test-key", fetchImpl)).resolves.toEqual([
      { id: "claude-first", label: "claude-first" },
      { id: "claude-next", label: "claude-next" },
    ]);
    expect(paths).toEqual([
      "https://api.anthropic.com/v1/models",
      "https://api.anthropic.com/v1/models?after_id=claude-first",
    ]);
    expect(fetchImpl).toHaveBeenLastCalledWith(expect.any(URL), expect.objectContaining({
      headers: { Accept: "application/json", "x-api-key": "test-key", "anthropic-version": "2023-06-01" },
    }));
  });

  it("shows a safe message when the catalog rejects the key or is unavailable", async () => {
    const baseUrl = "https://gateway.example/v1";
    await expect(listProviderModels("openai", baseUrl, "test-key", async () =>
      new Response("upstream details", { status: 401 }),
    )).rejects.toThrow(/отклонил API-ключ/);
    await expect(listProviderModels("openai", baseUrl, "test-key", async () =>
      new Response("upstream details", { status: 404 }),
    )).rejects.toThrow(/ввести ID вручную/);
  });

  it("works with OpenRouter and rejects private or credential-bearing targets", async () => {
    expect(getProviderEndpoint("https://openrouter.ai")).toMatchObject({
      provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1",
    });
    for (const url of ["https://127.0.0.1", "https://[::1]", "https://[::ffff:10.0.0.1]", "https://user:pass@gateway.example"]) {
      expect(() => getProviderEndpoint(url)).toThrow(/публичный HTTPS-адрес/);
      await expect(fetchPublicProvider(url)).rejects.toThrow(/публичный HTTPS-адрес/);
    }
  });
});
