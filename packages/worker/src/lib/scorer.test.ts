import { describe, expect, it } from "vitest";
import {
  analyzeKeywordMatch,
  calculateAIScore,
  calculateHybridScore,
  computeRelevanceCap,
  DEFAULT_AI_WEIGHTS,
  extractJsonObject,
  HYBRID_WEIGHTS,
  matchesChipFilter,
} from "./scorer.js";

describe("analyzeKeywordMatch", () => {
  it.each([
    ["виртуализация", "Server virtualisation and virtualization"],
    ["Virtualization", "Новости виртуализации"],
    ["Proxmox", "Кластер Проксмокса"],
    ["PAM", "Avanpost SmartPAM"],
    ["PAM", "Privileged Access Management"],
    ["PAM", "Управление привилегированным доступом"],
    ["BSD-виртуализация", "Поддержка виртуализации в FreeBSD"],
    ["BSD-виртуализация", "bhyvemgr release"],
  ])("matches tag %s against %s only once", (tag, text) => {
    const result = analyzeKeywordMatch("", text, "", [tag], null, text);
    expect(result.matchedKeywords).toEqual([tag.toLowerCase()]);
  });

  it("keeps unrelated words, unqualified BSD and cross-field phrases out", () => {
    expect(analyzeKeywordMatch("FreeBSD documentation", "spam, Pampers, PAMELA, proxmoxlike", "",
      ["pam", "proxmox", "BSD-виртуализация"]).matchedKeywords).toEqual([]);
    expect(analyzeKeywordMatch("Proxmox", "VE", "", ["Proxmox VE"]).matchedKeywords).toEqual([]);
  });

  it("matches body text beyond the AI prompt and ignores stale cached tags", () => {
    expect(analyzeKeywordMatch("", "", "x ".repeat(2200) + "PAM", ["pam", "linux"], null, null,
      ["proxmox"]).matchedKeywords).toEqual(["pam"]);
  });

  it("does not match short tags inside unrelated words", () => {
    const result = analyzeKeywordMatch(
      "HSE готовит руководство по использованию роботов совместно с людьми",
      "",
      "",
      ["пол", "сп"]
    );

    expect(result.matchedKeywords).toEqual([]);
    expect(result.matchedCount).toBe(0);
    expect(result.score).toBe(0);
  });

  it("matches short tags as standalone terms", () => {
    const result = analyzeKeywordMatch(
      "Обновлены требования СП: пол и монтаж",
      "",
      "",
      ["пол", "сп"]
    );

    expect(result.matchedKeywords).toEqual(["пол", "сп"]);
    expect(result.matchedCount).toBe(2);
  });

  it("matches English tags against originalTitle/originalDescription after translation", () => {
    const result = analyzeKeywordMatch(
      "Новая угроза нулевого дня поражает серверы",
      "Эксперты описывают новую программу-вымогатель.",
      "",
      ["zero-day", "malware", "backup"],
      "New zero-day malware targets enterprise backups",
      "Researchers found a backdoor wiping backups."
    );

    expect(result.matchedKeywords).toEqual(["zero-day", "malware", "backup"]);
    expect(result.matchedCount).toBe(3);
    expect(result.score).toBeGreaterThanOrEqual(90);
  });

  it("does not dilute keywordScore when an agent has 40+ tags", () => {
    const fortyThreeTags = Array.from({ length: 40 }, (_, i) => `tag${i}`).concat([
      "уязвимость",
      "cve",
      "rce",
      "атака",
    ]);
    const result = analyzeKeywordMatch(
      "Критическая RCE-уязвимость CVE-2026-1234 используется в атаках",
      "",
      "",
      fortyThreeTags
    );

    expect(result.matchedCount).toBe(4);
    expect(result.score).toBe(100);
  });
});

describe("extractJsonObject", () => {
  it("extracts JSON from <think> blocks and markdown fences", () => {
    const raw = `<think>Reasoning about article...</think>\n\`\`\`json\n{"relevance":85,"novelty":70,"hype":60,"practical":80,"local":50}\n\`\`\``;
    expect(JSON.parse(extractJsonObject(raw))).toEqual({
      relevance: 85,
      novelty: 70,
      hype: 60,
      practical: 80,
      local: 50,
    });
  });
});

describe("matchesChipFilter", () => {
  it("does not trigger short «как» on unrelated Russian words like «какие» or «никак»", () => {
    const filter = {
      id: "1",
      key: "actionable",
      label: "Actionable",
      pattern: "как,пошагов,руководство",
      operator: "contains",
      scoreModifier: 6,
    };

    expect(matchesChipFilter(filter, "какие уязвимости разбирали чаще других", "какие уязвимости", 60, 0)).toBe(false);
    expect(matchesChipFilter(filter, "это никак не влияет на систему", "это никак", 60, 0)).toBe(false);
    expect(matchesChipFilter(filter, "как настроить wireguard за 5 минут", "как настроить", 60, 0)).toBe(true);
    expect(matchesChipFilter(filter, "пошаговое руководство по защите linux", "пошаговое", 60, 0)).toBe(true);
  });
});

describe("computeRelevanceCap", () => {
  // Tiered cap: чем больше тегов у агента и чем меньше совпадений,
  // тем жёстче ограничение. Это держит оффтоп-статьи подальше от топа ленты.

  it("не применяется, если keywords нет вообще (0 totalKeywords)", () => {
    expect(computeRelevanceCap(0, 0)).toBeUndefined();
  });

  it("не применяется, если есть хотя бы одно совпадение", () => {
    expect(computeRelevanceCap(10, 1)).toBeUndefined();
    expect(computeRelevanceCap(1, 1)).toBeUndefined();
  });

  it("жёсткий cap 20 для агентов с 5+ тегами и 0 совпадений", () => {
    expect(computeRelevanceCap(5, 0)).toBe(20);
    expect(computeRelevanceCap(20, 0)).toBe(20);
  });

  it("средний cap 35 для агентов с 2-4 тегами и 0 совпадений", () => {
    expect(computeRelevanceCap(2, 0)).toBe(35);
    expect(computeRelevanceCap(4, 0)).toBe(35);
  });

  it("мягкий cap 50 для агентов с 1 тегом и 0 совпадений", () => {
    expect(computeRelevanceCap(1, 0)).toBe(50);
  });
});

describe("calculateAIScore (матрица весов агента)", () => {
  const scores = { relevance: 100, novelty: 0, hype: 0, practical: 0, local: 0 };

  it("применяет веса агента, а не равное усреднение", () => {
    const relevanceHeavy = calculateAIScore(scores, {
      relevance: 80,
      novelty: 5,
      hype: 5,
      practical: 5,
      local: 5,
    });
    const relevanceLight = calculateAIScore(scores, {
      relevance: 5,
      novelty: 80,
      hype: 5,
      practical: 5,
      local: 5,
    });

    expect(relevanceHeavy).toBe(80);
    expect(relevanceLight).toBe(5);
  });

  it("нормализует по сумме весов, даже если она не равна 100", () => {
    expect(
      calculateAIScore(scores, {
        relevance: 8,
        novelty: 1,
        hype: 1,
        practical: 0,
        local: 0,
      })
    ).toBe(80);
  });

  it("возвращает нейтральные 50 при нулевой сумме весов", () => {
    expect(
      calculateAIScore(scores, { relevance: 0, novelty: 0, hype: 0, practical: 0, local: 0 })
    ).toBe(50);
  });

  it("дефолтная матрица весов суммируется в 100%", () => {
    const total =
      DEFAULT_AI_WEIGHTS.relevance +
      DEFAULT_AI_WEIGHTS.novelty +
      DEFAULT_AI_WEIGHTS.hype +
      DEFAULT_AI_WEIGHTS.practical +
      DEFAULT_AI_WEIGHTS.local;

    expect(total).toBe(100);
  });
});

describe("calculateHybridScore", () => {
  it("соблюдает гибридную формулу ai×0.55 + keyword×0.20 + freshness×0.15 + trust×0.10", () => {
    expect(HYBRID_WEIGHTS.ai + HYBRID_WEIGHTS.keyword + HYBRID_WEIGHTS.freshness + HYBRID_WEIGHTS.sourceTrust).toBeCloseTo(1);
    expect(calculateHybridScore(100, 0, 0, 0)).toBe(55);
    expect(calculateHybridScore(0, 100, 0, 0)).toBe(20);
    expect(calculateHybridScore(0, 0, 100, 0)).toBe(15);
    expect(calculateHybridScore(0, 0, 0, 100)).toBe(10);
    expect(calculateHybridScore(100, 100, 100, 100)).toBe(100);
  });
});
