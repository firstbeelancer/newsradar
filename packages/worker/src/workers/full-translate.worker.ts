import { and, eq } from "drizzle-orm";
import type { Job } from "bullmq";
import type { Logger } from "pino";
import { db } from "../db/index.js";
import { articleFullTranslations, articles, operationLogs } from "../db/schema.js";
import { fetchFullArticle } from "../lib/article-extractor.js";
import { detectLanguage, splitForTranslation, translateToRussian, translationChunkSize } from "../lib/translator.js";
import { cleanArticleText, releaseHeadline, stripEditorialTitlePrefix } from "../lib/text-cleaner.js";
import { parseTelegramChannel } from "../lib/telegram-parser.js";

export interface FullTranslateJob {
  translationId: string;
  articleId: string;
  workspaceId: string;
}

async function originalBody(link: string) {
  const post = /^https:\/\/t\.me\/(\w+)\/(\d+)$/.exec(link);
  if (post) {
    const { items } = await parseTelegramChannel(post[1]);
    const body = items.find(item => item.messageId === post[2])?.content;
    if (!body) throw new Error("Публикация недоступна в открытой ленте Telegram");
    return body;
  }
  if (link.startsWith("https://news.google.com/")) {
    throw new Error("Google Новости предоставили только заголовок. Открой оригинал по ссылке.");
  }
  return fetchFullArticle(link);
}

export async function processFullTranslate(job: Job<FullTranslateJob>, logger: Logger) {
  const { translationId, articleId, workspaceId } = job.data;
  const target = and(eq(articleFullTranslations.id, translationId),
    eq(articleFullTranslations.workspaceId, workspaceId), eq(articleFullTranslations.articleId, articleId));
  const [row] = await db.select().from(articleFullTranslations).where(target).limit(1);
  if (!row || row.status === "completed") return { translationId, status: row?.status ?? "deleted" };

  const logTarget = and(eq(operationLogs.id, translationId), eq(operationLogs.workspaceId, workspaceId));
  const progress = (stage: string) => db.update(operationLogs)
    .set({ status: "running", metadata: { articleId, stage } }).where(logTarget);
  const save = (values: Partial<typeof articleFullTranslations.$inferInsert>, stage: string) =>
    db.transaction(async (tx) => {
      await tx.update(articleFullTranslations).set({ ...values, updatedAt: new Date() }).where(target);
      await tx.update(operationLogs).set({
        status: values.status === "completed" ? "success" : values.status,
        message: "Полный перевод · " + (values.title || row.originalTitle || row.title || "Статья"),
        metadata: { articleId, stage, error: values.error, chars: values.content?.length },
        finishedAt: values.completedAt,
      }).where(logTarget);
    });

  try {
    await save({ status: "running", error: null, completedAt: null }, "Открываю оригинал");
    const [article] = await db.select().from(articles)
      .where(and(eq(articles.id, articleId), eq(articles.workspaceId, workspaceId))).limit(1);
    if (!article) throw new Error("Статья больше недоступна");

    const sourceTitle = stripEditorialTitlePrefix(cleanArticleText(article.originalTitle || article.title));
    const sourceBody = await originalBody(article.link);
    if (sourceBody.trim() === sourceTitle.trim()) throw new Error("Источник отдал только заголовок");
    const detectedLang = detectLanguage(sourceBody);
    const chunks = splitForTranslation(sourceBody, translationChunkSize(detectedLang));
    await progress("Перевожу заголовок");
    const title = releaseHeadline(sourceTitle, article.link) ?? await translateToRussian(sourceTitle, "auto", workspaceId);
    const translated: string[] = [];
    for (const [index, part] of chunks.entries()) {
      await progress(`Перевожу часть ${index + 1} из ${chunks.length}`);
      translated.push(await translateToRussian(part, detectedLang, workspaceId));
    }
    const content = translated.join("\n\n").trim();
    if (!content || content === title) throw new Error("Переводчик вернул только заголовок");
    await save({
      status: "completed", title, content, sourceLang: detectedLang, originalTitle: sourceTitle,
      originalUrl: article.link, error: null, completedAt: new Date(),
    }, "Перевод готов");
    logger.info({ translationId, articleId, detectedLang, chars: content.length }, "Full translation completed");
    return { translationId, status: "completed" };
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    const safeMessage = /^(Источник|Статья|Переводчик|Публикация|Google Новости|Основной перевод|Модель не вернула)/.test(message)
      ? message.slice(0, 500) : "Не удалось загрузить или перевести полный текст";
    const retry = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
    await save({
      status: retry ? "pending" : "failed",
      error: safeMessage,
      completedAt: retry ? null : new Date(),
    }, retry ? "Ожидаю повторной попытки" : "Не удалось перевести");
    logger.warn({ translationId, articleId, retry, reason: safeMessage }, "Full translation attempt failed");
    throw new Error(safeMessage);
  }
}
