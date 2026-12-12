/**
 * ------------------------------------------------------------------
 * Scorer — article scoring system (hybrid model v2)
 * ------------------------------------------------------------------
 * Hybrid formula:
 *   final_score = ai_score×0.55 + keyword×0.20 + freshness×0.15 + source_trust×0.10
 *
 * AI score evaluates 5 criteria (0–100):
 *   1. relevance  — matches agent topic and audience
 *   2. novelty    — fresh, not repeating old themes
 *   3. hype       — viral potential, discussion-worthy
 *   4. practical  — actionable, applicable in work
 *   5. local      — relevant for RU/RF audience
 *
 * Then ai_score = weighted average of 5 criteria using agent weights.
 *
 * Plus chips: exclusive, actionable, trending, controversy, verified
 * ------------------------------------------------------------------
 */

import { db } from "../db/index.js";
import { sources, articles, agents, chipFilters } from "../db/schema.js";
import { eq, and } from "drizzle-orm";
import { complete } from "./ai-client.js";
import { cleanArticleText } from "./text-cleaner.js";
import { normalizeChipModifier } from "./chip-modifiers.js";
import { buildKeywordRegex } from "./russian-stem.js";
export { extractKeywords, normalizeKeywords } from "./keywords.js";
import { extractKeywords, normalizeKeywords } from "./keywords.js";
import type { Logger } from "pino";

/* ─── Types ─── */

export interface AIWeights {
  relevance: number;
  novelty: number;
  hype: number;
  practical: number;
  local: number;
}

export const DEFAULT_AI_WEIGHTS: AIWeights = {
  relevance: 30,
  novelty: 25,
  hype: 20,
  practical: 15,
  local: 10,
};

/** Hybrid blend weights (fixed) */
export const HYBRID_WEIGHTS = {
  ai: 0.55,
  keyword: 0.20,
  freshness: 0.15,
  sourceTrust: 0.10,
} as const;

export interface AIScores {
  relevance: number;
  novelty: number;
  hype: number;
  practical: number;
  local: number;
}

export interface ScoreResult {
  aiScores: AIScores;
  aiScore: number;
  keywordScore: number;
  keywordMatches: number;
  keywordTotal: number;
  matchedKeywords: string[];
  freshnessScore: number;
  sourceTrustScore: number;
  overallScore: number;
  baseScore: number;
  chipModifierTotal: number;
  weightedScore: number;
  chips: string[];
  aiFallbackUsed: boolean;
  aiFallbackReason?: string;
  aiSkippedReason?: string;
  relevanceCap?: number;
  isRelevant: boolean;
  relevanceReason: string;
  tagFilterMode: "score" | "strict";
  triggeredChips: Array<{
    key: string;
    label: string;
    scoreModifier: number;
    operator: string;
    pattern: string | null;
  }>;
}

/**
 * Extract the JSON object from an LLM reply, tolerating <think> blocks,
 * markdown code fences, or brief leading/trailing commentary.
 */
export function extractJsonObject(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const unfenced = withoutThink.replace(/```(?:json)?\s*([\s\S]*?)\s*```/gi, "$1").trim();
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start !== -1 && end > start) {
    return unfenced.slice(start, end + 1);
  }
  return unfenced;
}

/* ─── 1. AI Scoring (5 criteria) ─── */

/**
 * Evaluate article using AI across 5 criteria.
 * Each score is 0–100.
 *
 * Промт-структура соответствует OpenAI/Anthropic conventions:
 *   - system: persona + формат ответа (всё, что описывает «кто ты» и «как отвечать»)
 *   - user:   конкретные данные для оценки (заголовок, тело, критерии)
 * Раньше user промт начинался с «You are a news scoring assistant for a…»,
 * что дублировало system и сбивало модель с толку в длинных сессиях.
 */
export async function scoreWithAI(
  title: string,
  description: string,
  content: string,
  workspaceId: string,
  agentTopic?: string,
  agentTone?: string,
  logger?: Logger,
  targetAudience?: string
): Promise<{ scores: AIScores; fallbackUsed: boolean; fallbackReason?: string }> {
  const topic = agentTopic ?? "news and current events";
  const tone = agentTone ?? "professional";
  const body = buildScoringBody(description, content);
  const audienceLine = targetAudience ? `\nTarget audience: ${targetAudience}` : "";

  const systemPrompt = `You are a news scoring assistant for the "${topic}" channel (tone: ${tone}).${audienceLine}

Your job is to score one news article against 5 criteria, each integer 0–100:
1. relevance — how well it matches the topic "${topic}" and its audience
2. novelty — how fresh; does it repeat old news
3. hype — potential for discussion, shares, interest
4. practical — actionable / useful for work
5. local — how relevant for a Russian-speaking audience

Hard rules for relevance:
- If the article is off-topic and NONE of the channel tags/topics apply (title or body), relevance MUST be 0–15. Off-topic news is off-topic even if the article is interesting.
- If only 1 tag/topic matches tangentially or superficially (for example an unrelated word overlap like "AI agent" vs infrastructure agent), relevance MUST be <= 35.
- If the article matches the channel theme and 2–3 tags/topics, relevance 45–75.
- If the article is squarely on the channel's main topic AND matches several tags or addresses its core audience, relevance 75–100.
- A high relevance for an off-topic article is worse than a low relevance for an on-topic one. Respect the channel owner's explicit topic and tags.

Respond with ONLY a JSON object and nothing else, no prose, no markdown:
{"relevance":N,"novelty":N,"hype":N,"practical":N,"local":N}

Each N must be an integer 0–100. The first character of your reply must be '{' and the last must be '}'.`;

  const userPrompt = `Article title: ${title}

Article body:
${body || "(no body provided)"}

Score this article. JSON only.`;

  try {
    const response = await complete({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      workspaceId,
      process: "scoring",
      temperature: 0.1,
      // Reasoning-mandatory models (e.g. meta/muse-ember-1.1:free on OpenRouter)
      // spend ~100–250 reasoning tokens before emitting the JSON object. With 80
      // tokens they hit finish_reason=length and returned content=null, forcing
      // 100% fallback to constant 50s. Non-reasoning models stop right after '}'.
      maxTokens: 1024,
      reasoningEffort: "minimal",
      onProviderResolved: (info) => {
        logger?.info(
          {
            process: "scoring",
            provider: info.provider,
            model: info.model,
            source: info.source,
            title,
          },
          "Scoring AI provider resolved",
        );
      },
    });

    // Parse JSON from response
    const cleaned = extractJsonObject(response);
    const parsed = JSON.parse(cleaned);

    return {
      scores: {
        relevance: clampInt(parsed.relevance, 50),
        novelty: clampInt(parsed.novelty, 50),
        hype: clampInt(parsed.hype, 50),
        practical: clampInt(parsed.practical, 50),
        local: clampInt(parsed.local, 50),
      },
      fallbackUsed: false,
    };
  } catch (error) {
    const fallbackReason = error instanceof Error ? error.message : "unknown scoring error";
    logger?.warn({ fallbackReason, title }, "AI scoring fallback used");
    return {
      scores: { relevance: 50, novelty: 50, hype: 50, practical: 50, local: 50 },
      fallbackUsed: true,
      fallbackReason,
    };
  }
}

function clampInt(val: unknown, fallback: number): number {
  const n = typeof val === "number" ? val : parseInt(String(val), 10);
  if (isNaN(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function clampScore(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val * 10) / 10));
}

function parseDecimal(val: unknown, fallback = 0): number {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  const parsed = Number.parseFloat(String(val ?? ""));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function buildScoringBody(description: string, content: string): string {
  const cleanedDescription = cleanArticleText(description ?? "");
  const cleanedContent = cleanArticleText(content ?? "");

  if (cleanedDescription && cleanedContent) {
    if (cleanedContent.includes(cleanedDescription)) {
      return cleanedContent.slice(0, 4_000);
    }
    return `${cleanedDescription}\n\n${cleanedContent}`.slice(0, 4_000);
  }

  return (cleanedDescription || cleanedContent).slice(0, 4_000);
}

export interface KeywordMatchStats {
  score: number;
  matchedCount: number;
  totalKeywords: number;
  matchedKeywords: string[];
}

/**
 * Calculate AI composite score from 5 criteria using agent weights.
 * Returns 0–100.
 */
export function calculateAIScore(scores: AIScores, weights: AIWeights): number {
  const totalWeight =
    weights.relevance + weights.novelty + weights.hype + weights.practical + weights.local;
  if (totalWeight === 0) return 50;

  const weighted =
    scores.relevance * weights.relevance +
    scores.novelty * weights.novelty +
    scores.hype * weights.hype +
    scores.practical * weights.practical +
    scores.local * weights.local;

  return Math.round((weighted / totalWeight) * 10) / 10;
}

/* ─── 2. Keyword Match ─── */

/**
 * Count keyword occurrences in article text.
 * Returns score 0–100.
 */
export function scoreKeywordMatch(
  title: string,
  description: string,
  content: string,
  keywords: string[]
): number {
  return analyzeKeywordMatch(title, description, content, keywords).score;
}

export function analyzeKeywordMatch(
  title: string,
  description: string,
  content: string,
  keywords: string[],
  originalTitle?: string | null,
  originalDescription?: string | null,
  sourceMatchedKeywords: string[] = []
): KeywordMatchStats {
  const normalizedKeywords = normalizeKeywords(keywords);
  if (!normalizedKeywords.length) {
    return { score: 50, matchedCount: 0, totalKeywords: 0, matchedKeywords: [] };
  }

  // Match each field independently; a phrase must not span a title and its translation.
  const titles = [title, originalTitle ?? ""].map(field => field.toLowerCase());
  const bodies = [description, content, originalDescription ?? ""]
    .filter(Boolean).map(field => cleanArticleText(field).toLowerCase());
  const sourceHits = new Set(sourceMatchedKeywords);
  let matchedCount = 0;
  let hasTitleHit = false;
  const matchedKeywords: string[] = [];

  for (const lowerKeyword of normalizedKeywords) {
    const regex = buildKeywordRegex(lowerKeyword);
    const titleHit = titles.some(field => regex.test(field));
    if (titleHit || sourceHits.has(lowerKeyword) || bodies.some(field => regex.test(field))) {
      matchedCount++;
      matchedKeywords.push(lowerKeyword);
      hasTitleHit ||= titleHit;
    }
  }

  if (matchedCount === 0) {
    return { score: 0, matchedCount, totalKeywords: normalizedKeywords.length, matchedKeywords };
  }

  // Saturating scale: an agent with 43 tags should NOT penalize a great article
  // that matches 4–5 tags (previously 5/43 gave only 43/100). Matching 4 distinct
  // tags (or all configured tags if fewer than 4) reaches full keyword coverage.
  const effectiveTarget = Math.min(normalizedKeywords.length, 4);
  const coverage = Math.min(1, matchedCount / effectiveTarget);
  const titleBonus = hasTitleHit ? 10 : 0;
  return {
    score: Math.min(100, Math.round(40 + coverage * 50 + titleBonus)),
    matchedCount,
    totalKeywords: normalizedKeywords.length,
    matchedKeywords,
  };
}

/* ─── 2.5 Relevance cap (pure function) ─── */

/**
 * Tiered relevance cap, exported as a pure function for unit testing.
 * If the agent has explicit keywords and NONE match the article, the article
 * is treated as off-topic and the final weighted score is clamped to a small
 * value so it doesn't bubble to the top of the feed.
 *
 *   - totalKeywords >= 5 and 0 matches → cap 20 (the agent has a clear theme)
 *   - totalKeywords >= 2 and 0 matches → cap 35 (smaller tag set, allow more wiggle)
 *   - 1 tag and 0 matches               → cap 50 (very thin tag set)
 *   - 0 tags                            → undefined (backfill keyword extraction may be noisy)
 */
export function computeRelevanceCap(
  totalKeywords: number,
  matchedCount: number
): number | undefined {
  if (totalKeywords <= 0 || matchedCount > 0) return undefined;
  if (totalKeywords >= 5) return 20;
  if (totalKeywords >= 2) return 35;
  return 50;
}

/* ─── 3. Freshness ─── */

/**
 * Score article freshness based on publication date.
 * Returns 0–100.
 */
export function scoreFreshness(publishedAt: Date | null): number {
  if (!publishedAt) return 50;

  const now = Date.now();
  const pubTime = publishedAt.getTime();
  const ageMs = now - pubTime;

  if (ageMs < 0) return 100; // Future

  const ageHours = ageMs / (1_000 * 60 * 60);
  const ageDays = ageHours / 24;

  if (ageHours <= 6) return 100;
  if (ageHours <= 24) return 90;
  if (ageDays <= 2) return 70;
  if (ageDays <= 7) return 50;
  if (ageDays <= 30) return 20;
  return 10;
}

/* ─── 4. Source Trust ─── */

/**
 * Score source trust based on historical error rate.
 * Returns 0–100.
 */
export async function scoreSourceTrust(sourceId: string): Promise<number> {
  const result = await db
    .select({
      errorCount: sources.errorCount,
      fetchCount: sources.fetchCount,
    })
    .from(sources)
    .where(eq(sources.id, sourceId))
    .limit(1);

  const row = result[0];
  if (!row) return 50;

  const { errorCount, fetchCount } = row;
  if (fetchCount === 0) return 80; // New source — assume decent

  const errorRate = errorCount / fetchCount;
  // errorRate 0 → 100, errorRate 1 → 10
  return Math.max(10, Math.round(100 - errorRate * 90));
}

/* ─── Chips ─── */

/**
 * Determine article chips based on content analysis.
 */
export async function determineChips(
  title: string,
  description: string,
  sourceTrust: number
): Promise<string[]> {
  const chips: string[] = [];
  const text = `${title} ${description || ""}`.toLowerCase();

  if (sourceTrust >= 90) {
    chips.push("verified");
  }

  const controversyKeywords = [
    "scandal", "кризис", "коррупция", "задержан", "арест", "обвинение",
    "конфликт", "война", "санкции", "против", "критика", "осуждение",
    "расследование", "нарушение", "крах", "провал", "трагедия",
    "банкротство", "уволен", "отставка", "спор", "полемика",
  ];
  if (controversyKeywords.some((kw) => text.includes(kw))) {
    chips.push("controversy");
  }

  const actionableKeywords = [
    "как", "how to", "guide", "совет", "tip", "инструкция", "шаг",
    "рекомендация", "советуем", "следуйте", "пошаговый", "tutorial",
    "обзор", "анализ", "прогноз", "стратегия", "план",
  ];
  if (actionableKeywords.some((kw) => text.includes(kw))) {
    chips.push("actionable");
  }

  const trendingKeywords = [
    "тренд", "популяр", "viral", "хит", "boom", " record", "рекорд",
    "взлет", "рост", "подорожал", "дефицит", "хайп", "сенсаци",
    "breaking", "срочно", "экстренно", "важно", "топ",
  ];
  if (trendingKeywords.some((kw) => text.includes(kw))) {
    chips.push("trending");
  }

  const exclusiveKeywords = [
    "эксклюзив", "exclusive", "first", "первый", "breaking",
    "срочная новость", "только что", "недавно", "анонс",
    "презентация", "запуск", "новый продукт",
  ];
  if (exclusiveKeywords.some((kw) => text.includes(kw))) {
    chips.push("exclusive");
  }

  return chips;
}

type ChipFilterRow = {
  id: string;
  key: string;
  label: string;
  pattern: string | null;
  operator: string;
  scoreModifier: unknown;
};

function splitChipPattern(pattern: string | null): string[] {
  return (pattern ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function escapeChipRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function textMatchesChipTerm(text: string, rawTerm: string): boolean {
  const term = rawTerm.trim().toLowerCase();
  if (!term) return false;

  // Single-word patterns: require full word boundaries for short terms (<= 3 chars,
  // e.g. «как» must match «Как настроить», NOT «какие» / «никак») and word-start
  // boundary for stem prefixes (>= 4 chars, e.g. «пошагов» matches «пошаговый»).
  if (/^[\p{L}\p{N}]+$/u.test(term)) {
    const escaped = escapeChipRegex(term);
    const pattern =
      term.length <= 3
        ? `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`
        : `(?<![\\p{L}\\p{N}])${escaped}`;
    return new RegExp(pattern, "u").test(text);
  }

  return text.includes(term);
}

export function matchesChipFilter(
  filter: ChipFilterRow,
  text: string,
  title: string,
  baseScore: number,
  ageDays: number
): boolean {
  const pattern = filter.pattern ?? "";
  const values = splitChipPattern(pattern);

  switch (filter.operator) {
    case "contains":
      return values.some((value) => textMatchesChipTerm(text, value));
    case "not_contains":
      return values.length > 0 && values.every((value) => !textMatchesChipTerm(text, value));
    case "equals":
      return pattern.length > 0 && title === pattern.toLowerCase();
    case "starts_with":
      return pattern.length > 0 && title.startsWith(pattern.toLowerCase());
    case "regex":
      if (!pattern) return false;
      try {
        return new RegExp(pattern, "i").test(text);
      } catch {
        return false;
      }
    case "in":
      return values.some((value) => value.toLowerCase() === title || textMatchesChipTerm(text, value));
    case "gt":
      return baseScore > parseDecimal(filter.pattern);
    case "gte":
      return baseScore >= parseDecimal(filter.pattern);
    case "lt":
      return baseScore < parseDecimal(filter.pattern);
    case "lte":
      return baseScore <= parseDecimal(filter.pattern);
    // Date-based operators — pattern holds a number of days.
    // Used by the default «Устаревшее» chip filter (-200) to penalize stale news.
    case "age_days_gt":
      return ageDays > parseDecimal(filter.pattern);
    case "age_days_gte":
      return ageDays >= parseDecimal(filter.pattern);
    case "age_days_lt":
      return ageDays < parseDecimal(filter.pattern);
    case "age_days_lte":
      return ageDays <= parseDecimal(filter.pattern);
    default:
      return false;
  }
}

async function loadAgentChipFilters(agentId: string): Promise<ChipFilterRow[]> {
  return db
    .select({
      id: chipFilters.id,
      key: chipFilters.key,
      label: chipFilters.label,
      pattern: chipFilters.pattern,
      operator: chipFilters.operator,
      scoreModifier: chipFilters.scoreModifier,
    })
    .from(chipFilters)
    .where(and(eq(chipFilters.agentId, agentId), eq(chipFilters.isActive, true)))
    .orderBy(chipFilters.position);
}

async function resolveChipScoring(
  article: {
    agentId: string;
    title: string;
    description: string | null;
    content: string | null;
    originalTitle?: string | null;
    originalDescription?: string | null;
    publishedAt: Date | null;
  },
  baseScore: number,
  sourceTrustScore: number
): Promise<{
  chips: string[];
  triggeredChips: ScoreResult["triggeredChips"];
  chipModifierTotal: number;
}> {
  const activeFilters = await loadAgentChipFilters(article.agentId);

  // Compute age in days (TZ §2.8: «Новости хранятся 3 дня, затем удаляются, кроме избранных»).
  // Articles without pubDate get age 0 — date-based filters won't trigger.
  const ageMs = article.publishedAt ? Date.now() - article.publishedAt.getTime() : 0;
  const ageDays = article.publishedAt ? Math.max(0, ageMs / (1000 * 60 * 60 * 24)) : 0;

  if (activeFilters.length === 0) {
    const fallbackChips = await determineChips(
      `${article.title} ${article.originalTitle ?? ""}`,
      `${article.description ?? ""} ${article.originalDescription ?? ""}`,
      sourceTrustScore
    );

    return {
      chips: fallbackChips,
      triggeredChips: fallbackChips.map((chip) => ({
        key: chip,
        label: chip,
        scoreModifier: 0,
        operator: "legacy",
        pattern: null,
      })),
      chipModifierTotal: 0,
    };
  }

  const normalizedTitle = article.title.toLowerCase();
  const originalBody = cleanArticleText(article.originalDescription ?? "");
  const normalizedText = `${article.title} ${article.originalTitle ?? ""} ${buildScoringBody(article.description ?? "", article.content ?? "")} ${originalBody}`.toLowerCase();
  const triggeredChips = activeFilters
    .filter((filter) => matchesChipFilter(filter, normalizedText, normalizedTitle, baseScore, ageDays))
    .map((filter) => ({
      key: filter.key,
      label: filter.label,
      scoreModifier: normalizeChipModifier(filter.scoreModifier),
      operator: filter.operator,
      pattern: filter.pattern,
    }));

  return {
    chips: triggeredChips.map((chip) => chip.key),
    triggeredChips,
    chipModifierTotal: Math.round(
      triggeredChips.reduce((sum, chip) => sum + chip.scoreModifier, 0) * 10
    ) / 10,
  };
}

/* ─── Composite scoring ─── */

/**
 * Calculate hybrid score.
 * final = ai×0.55 + keyword×0.20 + freshness×0.15 + source_trust×0.10
 * All inputs are 0–100, output is 0–100.
 */
export function calculateHybridScore(
  aiScore: number,
  keywordScore: number,
  freshnessScore: number,
  sourceTrustScore: number
): number {
  const raw =
    aiScore * HYBRID_WEIGHTS.ai +
    keywordScore * HYBRID_WEIGHTS.keyword +
    freshnessScore * HYBRID_WEIGHTS.freshness +
    sourceTrustScore * HYBRID_WEIGHTS.sourceTrust;

  return clampScore(raw);
}

/**
 * Load agent-specific AI weights from agent config.
 * Falls back to default weights if not configured.
 */
export async function loadAgentWeights(agentId: string): Promise<AIWeights> {
  try {
    const result = await db
      .select({ config: agents.config })
      .from(agents)
      .where(eq(agents.id, agentId))
      .limit(1);

    const agent = result[0];
    const config = (agent?.config as Record<string, unknown>) ?? {};
    const sw = (config.scoringWeights as Record<string, number>) ?? {};

    return {
      relevance: typeof sw.relevance === "number" ? sw.relevance : DEFAULT_AI_WEIGHTS.relevance,
      novelty: typeof sw.novelty === "number" ? sw.novelty : DEFAULT_AI_WEIGHTS.novelty,
      hype: typeof sw.hype === "number" ? sw.hype : DEFAULT_AI_WEIGHTS.hype,
      practical: typeof sw.practical === "number" ? sw.practical : DEFAULT_AI_WEIGHTS.practical,
      local: typeof sw.local === "number" ? sw.local : DEFAULT_AI_WEIGHTS.local,
    };
  } catch {
    return DEFAULT_AI_WEIGHTS;
  }
}

/**
 * Run the full scoring pipeline on an article.
 */
export async function scoreArticle(
  articleId: string,
  options: {
    workspaceId: string;
    agentTopic?: string;
    agentTone?: string;
    targetAudience?: string;
    tagFilterMode?: "score" | "strict";
    keywords?: string[];
    sourceMatchedKeywords?: string[];
    weights?: AIWeights;
    logger?: Logger;
  }
): Promise<ScoreResult> {
  const result = await db
    .select({
      title: articles.title,
      description: articles.description,
      content: articles.content,
      originalTitle: articles.originalTitle,
      originalDescription: articles.originalDescription,
      publishedAt: articles.publishedAt,
      sourceId: articles.sourceId,
      agentId: articles.agentId,
    })
    .from(articles)
    .where(eq(articles.id, articleId))
    .limit(1);

  const article = result[0];
  if (!article) {
    throw new Error(`Article not found: ${articleId}`);
  }

  // Load agent weights if not provided
  const weights = options.weights ?? (await loadAgentWeights(article.agentId));
  const tagFilterMode = options.tagFilterMode ?? "score";

  // Resolve keywords
  const keywords =
    options.keywords ??
    (options.agentTopic ? extractKeywords(options.agentTopic) : []);

  // Run local keyword matching FIRST (against both Russian translation & original
  // English text). In strict tag-filter mode, articles with 0 matched tags don't
  // waste an AI scoring call.
  const keywordStats = analyzeKeywordMatch(
    article.title,
    article.description ?? "",
    article.content ?? "",
    keywords,
    article.originalTitle,
    article.originalDescription,
    options.sourceMatchedKeywords
  );
  const keywordScore = keywordStats.score;
  const freshnessScore = scoreFreshness(article.publishedAt);

  const skipAiForStrictMiss =
    tagFilterMode === "strict" &&
    keywordStats.totalKeywords > 0 &&
    keywordStats.matchedCount === 0;

  let aiScores: AIScores;
  let aiFallbackUsed = false;
  let aiFallbackReason: string | undefined;
  let aiSkippedReason: string | undefined;
  let sourceTrustScore: number;

  if (skipAiForStrictMiss) {
    aiScores = { relevance: 0, novelty: 0, hype: 0, practical: 0, local: 0 };
    aiSkippedReason = "strict_tag_filter_no_match";
    sourceTrustScore = await scoreSourceTrust(article.sourceId);
  } else {
    const [aiResult, trust] = await Promise.all([
      scoreWithAI(
        article.title,
        article.description ?? "",
        article.content ?? "",
        options.workspaceId,
        options.agentTopic,
        options.agentTone,
        options.logger,
        options.targetAudience
      ),
      scoreSourceTrust(article.sourceId),
    ]);
    aiScores = aiResult.scores;
    aiFallbackUsed = aiResult.fallbackUsed;
    aiFallbackReason = aiResult.fallbackReason;
    sourceTrustScore = trust;
  }

  // AI composite from 5 criteria
  const aiScore = skipAiForStrictMiss ? 0 : calculateAIScore(aiScores, weights);

  const baseScore = calculateHybridScore(
    aiScore,
    keywordScore,
    freshnessScore,
    sourceTrustScore
  );

  const { chips, triggeredChips, chipModifierTotal } = await resolveChipScoring(
    {
      agentId: article.agentId,
      title: article.title,
      description: article.description,
      content: article.content,
      originalTitle: article.originalTitle,
      originalDescription: article.originalDescription,
      publishedAt: article.publishedAt,
    },
    baseScore,
    sourceTrustScore
  );

  // Relevance cap & explicit isRelevant verdict:
  // - Strict mode with 0 tag matches → hard cap 20, isRelevant = false.
  // - Score mode with 0 tag matches:
  //     * If AI succeeded and rated relevance >= 75 (genuinely on-topic article
  //       using synonyms like «бэкдор» / «взлом» not in tags) → soft cap 55,
  //       still below tag-matched articles (65–95) but above off-topic (<= 20).
  //     * Otherwise → tiered hard cap (20 / 35 / 50), isRelevant = false.
  const baseCap = computeRelevanceCap(
    keywordStats.totalKeywords,
    keywordStats.matchedCount,
  );

  let relevanceCap = baseCap;
  let isRelevant = true;
  let relevanceReason = "";

  if (skipAiForStrictMiss) {
    relevanceCap = 20;
    isRelevant = false;
    relevanceReason = "Нет совпадений с тегами агента (строгий режим)";
  } else if (keywordStats.totalKeywords > 0 && keywordStats.matchedCount === 0) {
    if (!aiFallbackUsed && aiScores.relevance >= 75 && tagFilterMode !== "strict") {
      relevanceCap = 55;
      isRelevant = true;
      relevanceReason = `Релевантно по AI (${aiScores.relevance}/100), но точные теги не совпали`;
    } else {
      relevanceCap = baseCap;
      isRelevant = false;
      relevanceReason = "Нет совпадений по тегам агента";
    }
  } else if (keywordStats.matchedCount > 0) {
    isRelevant = true;
    const previewTags = keywordStats.matchedKeywords.slice(0, 5).join(", ");
    relevanceReason = `Совпали теги: ${previewTags}`;
  } else {
    isRelevant = aiFallbackUsed ? true : aiScores.relevance >= 40;
    relevanceReason = isRelevant
      ? "Оценено по теме агента"
      : `Низкая релевантность по AI (${aiScores.relevance}/100)`;
  }

  const uncappedWeightedScore = clampScore(baseScore + chipModifierTotal);
  const weightedScore = relevanceCap === undefined
    ? uncappedWeightedScore
    : clampScore(Math.min(uncappedWeightedScore, relevanceCap));

  // Overall = simple average for reference
  const overallScore =
    Math.round(((aiScore + keywordScore + freshnessScore + sourceTrustScore) / 4) * 10) / 10;

  return {
    aiScores,
    aiScore,
    keywordScore,
    keywordMatches: keywordStats.matchedCount,
    keywordTotal: keywordStats.totalKeywords,
    matchedKeywords: keywordStats.matchedKeywords,
    freshnessScore,
    sourceTrustScore,
    overallScore,
    baseScore,
    chipModifierTotal,
    weightedScore,
    chips,
    aiFallbackUsed,
    aiFallbackReason,
    aiSkippedReason,
    relevanceCap,
    isRelevant,
    relevanceReason,
    tagFilterMode,
    triggeredChips,
  };
}
