import { describe, expect, it, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  select: vi.fn(), saved: [] as Record<string, unknown>[], queue: vi.fn(), translate: vi.fn(), load: vi.fn(), fetchPreview: vi.fn(), complete: vi.fn()
}));
vi.mock("../db/index.js", () => {
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: state.select }) }) }),
    update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => { state.saved.push(values); } }) }),
    transaction: (fn: (tx: unknown) => unknown) => fn(db),
  };
  return { db };
});
vi.mock("../connection/redis.js", () => ({ ingestAnalysisQueue: { add: state.queue } }));
vi.mock("../lib/ai-client.js", () => ({ setAiTelemetryError: vi.fn(), complete: state.complete }));
vi.mock("../lib/article-extractor.js", () => ({ fetchFullArticle: state.load, fetchArticleText: state.fetchPreview }));
vi.mock("../lib/translator.js", async (original) => ({
  ...await original<typeof import("../lib/translator.js")>(), translateArticle: state.translate,
}));

import { processTranslate } from "./translate.worker.js";
import { processFullTranslate } from "./full-translate.worker.js";
const log = { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() } as any;
const job = { id: "job", data: { articleId: "a", translationId: "b", workspaceId: "w" }, opts: { attempts: 3 }, attemptsMade: 0 } as any;
const article = { id: "a", workspaceId: "w", link: "https://example.org/story", title: "Original headline", description: "This is English", needsTranslation: true };
beforeEach(() => {
  vi.resetAllMocks();
  state.saved.length = 0;
  state.translate.mockResolvedValue({ degraded: true, degradedReason: "HTTP 429", title: "Новость: Original headline" });
});

describe("translation recovery", () => {
  it("leaves a degraded response pending and never scores the placeholder", async () => {
    state.select.mockResolvedValue([article]);
    await expect(processTranslate(job, log)).rejects.toThrow("429");
    expect(state.saved[0]).toMatchObject({ translationAttempts: 1, needsTranslation: true, translationError: "HTTP 429" });
    expect(state.saved[0]).not.toHaveProperty("title");
    expect(state.queue).not.toHaveBeenCalled();
  });

  it("ends retries after five failures with the original language and no fake summary", async () => {
    state.select.mockResolvedValue([{ ...article, translationAttempts: 4 }]);
    await processTranslate(job, log);
    expect(state.saved[0]).toMatchObject({ translationAttempts: 5, language: "en", needsTranslation: false, title: article.title, aiSummary: null });
  });

  it("recovers the original fields even if a previous build marked the preview ru", async () => {
    state.select.mockResolvedValue([{ ...article, language: "ru", originalTitle: article.title, originalDescription: article.description,
      title: "Новость: Original headline", description: "Короткая новость", translationError: "429" }]);
    state.translate.mockResolvedValue({ title: "Перевод", description: "Описание", content: "Текст", degraded: false });
    await processTranslate(job, log);
    expect(state.translate).toHaveBeenCalledWith(article.title, article.description, "", "w", article.link);
    expect(state.saved[0]).toMatchObject({ translationError: null, title: "Перевод", needsTranslation: false });
  });

  it.each(["点击查看原文>", "Comments"])("loads the original for the RSS link label %s", async (label) => {
    state.select.mockResolvedValue([{ ...article, description: label, content: label }]);
    state.fetchPreview.mockResolvedValue("Real article text");
    state.translate.mockResolvedValue({ title: "Заголовок", description: "Анонс", content: "Текст", degraded: false });
    await processTranslate(job, log);
    expect(state.fetchPreview).toHaveBeenCalledWith(article.link);
    expect(state.translate).toHaveBeenCalledWith(article.title, "", "Real article text", "w", article.link);
    expect(state.saved[0]).toMatchObject({ originalDescription: label, needsTranslation: false });
  });

  it("keeps a GitHub release number and translates the release notes only", async () => {
    const { translateArticle } = await vi.importActual<typeof import("../lib/translator.js")>("../lib/translator.js");
    state.complete.mockResolvedValue("Добавлена поддержка настройки времени ожидания.");
    const result = await translateArticle("v2.1.346", "", "Added support for a timeout.", "w",
      "https://github.com/anthropics/claude-code/releases/tag/v2.1.346");
    expect(result).toMatchObject({ title: "Новая версия Claude Code · v2.1.346", degraded: false });
    expect(result.content).toContain("времени ожидания");
    expect(state.complete.mock.calls.filter(([request]) => request.process === "translation")).toHaveLength(1);
  });

  it("updates the manual job and history on retries, without marking missing text complete", async () => {
    state.select.mockResolvedValueOnce([{ status: "pending" }]).mockResolvedValueOnce([article]);
    state.load.mockRejectedValue(new Error("Источник отдал только анонс"));
    await expect(processFullTranslate(job, log)).rejects.toThrow("анонс");
    expect(state.saved.slice(-2).map(row => row.status)).toEqual(["pending", "pending"]);
    expect(state.saved.at(-1)?.finishedAt).toBeNull();
  });

  it("translates all long article chunks and updates both records on success", async () => {
    state.select.mockResolvedValueOnce([{ status: "pending" }]).mockResolvedValueOnce([article]);
    state.load.mockResolvedValue("This is a test sentence. ".repeat(410) + "The final line.");
    state.complete.mockImplementation(async ({ messages }) =>
      "Строка перевода. ".repeat(210) + (messages[1].content.includes("final line") ? "Конец статьи." : ""));
    await processFullTranslate(job, log);
    expect(state.saved.at(-2)?.content).toContain("Конец статьи.");
    expect(state.saved.slice(-2).map(row => row.status)).toEqual(["completed", "success"]);
    expect(state.saved.some(row => (row.metadata as {stage?:string})?.stage === "Перевожу часть 3 из 3")).toBe(true);
  });
});
