/**
 * ------------------------------------------------------------------
 * Worker: translate
 * ------------------------------------------------------------------
 * Detects article language and translates to Russian if needed.
 * After translation, queues for ingest-analysis.
 * ------------------------------------------------------------------
 */

import { db } from "../db/index.js";
import { articles } from "../db/schema.js";
import { eq } from "drizzle-orm";
import {
  detectLanguage,
  translateArticle,
} from "../lib/translator.js";
import { fetchArticleText } from "../lib/article-extractor.js";
import { isLinkLabel } from "../lib/text-cleaner.js";
import { setAiTelemetryError } from "../lib/ai-client.js";
import { ingestAnalysisQueue } from "../connection/redis.js";
import type { Job } from "bullmq";
import type { Logger } from "pino";

export interface TranslateJob {
  articleId: string;
  force?: boolean;
}

/**
 * After this many failed attempts the article stops being re-queued.
 *
 * Without a ceiling, a permanently untranslatable article (dead provider,
 * paywalled body, unsupported language) was reset to needs_translation=true on
 * every failure and picked up again by the heartbeat requeue a minute later —
 * forever. It never reached the feed, and the status bar showed a translation
 * backlog that could never drain.
 */
export const MAX_TRANSLATION_ATTEMPTS = 5;

/**
 * Process a translate job.
 */
export async function processTranslate(
  job: Job<TranslateJob>,
  logger: Logger
): Promise<{
  translated: boolean;
  originalLanguage: string;
}> {
  const { articleId } = job.data;
  const force = job.data.force === true;

  logger.debug({ articleId, jobId: job.id }, "Processing translation");

  // Load article
  const result = await db
    .select({
      id: articles.id,
      title: articles.title,
      description: articles.description,
      content: articles.content,
      aiSummary: articles.aiSummary,
      link: articles.link,
      workspaceId: articles.workspaceId,
      originalTitle: articles.originalTitle,
      originalDescription: articles.originalDescription,
      language: articles.language,
      translationAttempts: articles.translationAttempts,
      needsTranslation: articles.needsTranslation,
      translationError: articles.translationError,
    })
    .from(articles)
    .where(eq(articles.id, articleId))
    .limit(1);

  const article = result[0];
  if (!article) {
    throw new Error(`Article not found: ${articleId}`);
  }

  // A heartbeat job can outlive a successful queue retry. Do not overwrite it.
  if (!article.needsTranslation) return { translated: false, originalLanguage: article.language };
  const retry = force || !!article.translationError || !!article.translationAttempts;
  const sourceTitle = article.originalTitle || article.title;
  const rawDescription = article.originalDescription ?? (retry && article.originalTitle ? "" : article.description);
  const linkLabel = isLinkLabel(rawDescription);
  const sourceDescription = linkLabel ? "" : rawDescription;
  let sourceContent = retry && article.language === "ru" && article.originalTitle
    ? "" : article.content || "";
  const contentLabel = isLinkLabel(sourceContent);
  if (contentLabel) sourceContent = "";
  if ((retry || linkLabel || contentLabel) && !sourceDescription && !sourceContent && !article.link.startsWith("https://news.google.com/")) {
    sourceContent = await fetchArticleText(article.link);
  }
  const titleLang = detectLanguage(sourceTitle);
  const sourceBody = sourceDescription || sourceContent;
  const bodyLang = sourceBody ? detectLanguage(sourceBody) : "ru";
  const detectedLang = titleLang === "ru"
    ? bodyLang
    : titleLang === "unknown" && bodyLang !== "ru"
      ? bodyLang
      : titleLang;

  // Skip only when both visible fields are already Russian. Stored language
  // metadata is not trusted here because older pipeline versions marked some
  // untranslated rows as language=ru.
  if (!force && !linkLabel && !contentLabel && titleLang === "ru" && bodyLang === "ru") {
    await db
      .update(articles)
      .set({
        language: "ru",
        detectedLang: "ru",
        translationError: null,
        translationAttempts: 0,
        needsTranslation: false,
        status: "translated",
        updatedAt: new Date(),
      })
      .where(eq(articles.id, articleId));

    await ingestAnalysisQueue.add(
      `ingest-analysis-${articleId}`,
      { articleId },
      { jobId: `ingest-analysis-${articleId}-${job.id}` }
    );

    logger.debug({ articleId }, "Article is already Russian, skipping translation");
    return { translated: false, originalLanguage: "ru" };
  }

  // Save original fields before translation
  const originalTitle = article.originalTitle ?? article.title;
  const originalDescription = rawDescription || null;

  // Translate to Russian
  logger.info({ articleId, from: detectedLang }, "Translating article to Russian");

  let translated: Awaited<ReturnType<typeof translateArticle>>;
  try {
    translated = await translateArticle(
      sourceTitle,
      sourceDescription ?? undefined,
      sourceContent ?? undefined,
      article.workspaceId,
      article.link
    );

    if (translated.degraded) throw new Error(translated.degradedReason || "Неполный перевод");
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const attempts = (article.translationAttempts ?? 0) + 1;
    setAiTelemetryError(`Translation pipeline failure: ${errorMessage}`);

    if (attempts >= MAX_TRANSLATION_ATTEMPTS) {
      // Preserve the source for the next explicit retry. The downstream stage
      // can still score the article, but language and translationError stay honest.
      await db
        .update(articles)
        .set({
          title: originalTitle,
          description: originalDescription,
          aiSummary: null,
          originalTitle: originalTitle,
          originalDescription: originalDescription,
          language: detectedLang,
          detectedLang: detectedLang,
          needsTranslation: false,
          status: "translated",
          translationAttempts: attempts,
          translationError: errorMessage.slice(0, 1_000),
          updatedAt: new Date(),
        })
        .where(eq(articles.id, articleId));

      // Still push it through scoring so it is ranked like any other article.
      await ingestAnalysisQueue.add(
        `ingest-analysis-${articleId}`,
        { articleId },
        { jobId: `ingest-analysis-${articleId}-${job.id}` }
      );

      logger.error(
        { articleId, err: errorMessage, attempts },
        "Translation attempts exhausted — preserving original"
      );

      // Resolved, not thrown: the article is in a terminal state now, and a
      // BullMQ failure here would only add noise to the queue health view.
      return { translated: false, originalLanguage: detectedLang };
    }

    logger.error(
      { articleId, err: errorMessage, attempts },
      "Translation failed — keeping article pending and retrying"
    );

    // Keep article in pre-translation state so the feed can show "Перевод…"
    // and BullMQ can retry. Do NOT mark status=translated on failure —
    // that previously leaked Chinese/English titles into the ready feed.
    await db
      .update(articles)
      .set({
        originalTitle: originalTitle,
        originalDescription: originalDescription,
        language: detectedLang,
        detectedLang: detectedLang,
        needsTranslation: true,
        status: "fetched",
        translationAttempts: attempts,
        translationError: errorMessage.slice(0, 1_000),
        updatedAt: new Date(),
      })
      .where(eq(articles.id, articleId));

    // Rethrow so BullMQ applies attempts/backoff instead of silently "succeeding".
    throw err instanceof Error ? err : new Error(errorMessage);
  }

  await db
    .update(articles)
    .set({
      title: translated.title,
      description: translated.description,
      content: translated.content || null,
      aiSummary: translated.aiSummary || translated.description || null,
      originalTitle: originalTitle,
      originalDescription: originalDescription,
      language: "ru",
      detectedLang: detectedLang,
      needsTranslation: false,
      status: "translated",
      translationAttempts: 0,
      translationError: null,
      updatedAt: new Date(),
    })
    .where(eq(articles.id, articleId));

  await ingestAnalysisQueue.add(
    `ingest-analysis-${articleId}`,
    { articleId },
    { jobId: `ingest-analysis-${articleId}-${job.id}` }
  );

  logger.info({ articleId, from: detectedLang }, "Article translated successfully");
  return { translated: true, originalLanguage: detectedLang };
}
