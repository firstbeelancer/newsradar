/**
 * ------------------------------------------------------------------
 * Russian inflection-tolerant keyword matching
 * ------------------------------------------------------------------
 * Agent tags are typed in the nominative singular («атака», «уязвимость»),
 * but articles use every other case and number. Exact word matching therefore
 * missed the overwhelming majority of genuine hits on a Russian-language feed:
 * measured on production, the tag «атака» matched 3 articles while 65 contained
 * some form of it, and «вредонос» matched 1 against 29.
 *
 * Those misses were not cosmetic — an article that matches no tag at all is
 * clamped by the relevance cap, so 165 of 238 articles in the infosec agent sat
 * at exactly 20 points regardless of what the AI thought of them.
 *
 * The approach is deliberately conservative: strip one common inflectional
 * ending, then allow a few trailing Cyrillic letters. Latin and short tags keep
 * exact matching so abbreviations like cve, rce, pam, dlp, sdn stay precise.
 * ------------------------------------------------------------------
 */

/** Common Russian inflectional endings, longest first so the greedy cut wins. */
const RUSSIAN_ENDINGS = [
  "иями",
  "ость",
  "ение",
  "ями",
  "ами",
  "ия",
  "ий",
  "ой",
  "ые",
  "ый",
  "ая",
  "ое",
  "ов",
  "ам",
  "ах",
  "ем",
  "ом",
  "а",
  "я",
  "ы",
  "и",
  "у",
  "ю",
  "е",
  "ь",
  "о",
];

/** Shortest stem we are willing to produce — below this, false positives spike. */
const MIN_STEM_LENGTH = 4;

/** Below this length a tag is treated as an abbreviation and matched exactly. */
const MIN_INFLECTED_LENGTH = 5;

const CYRILLIC_RE = /^[Ѐ-ӿ\s-]+$/;

export function isCyrillicKeyword(keyword: string): boolean {
  return CYRILLIC_RE.test(keyword);
}

/**
 * Cut one inflectional ending off a Russian word.
 * Returns the word unchanged when no ending applies or the stem would be too short.
 */
export function russianStem(word: string): string {
  const lower = word.toLowerCase();

  for (const ending of RUSSIAN_ENDINGS) {
    if (lower.length > ending.length && lower.endsWith(ending)) {
      const stem = lower.slice(0, -ending.length);
      if (stem.length >= MIN_STEM_LENGTH) {
        return stem;
      }
    }
  }

  return lower;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildCyrillicWordPattern(word: string): string {
  if (word.length < MIN_INFLECTED_LENGTH) {
    return escapeRegex(word);
  }
  const stem = russianStem(word);
  // Fleeting vowel genitive plural on -чка/-шка/-жка nouns («утечка» → «утечек»).
  if (/[чшж]ка$/.test(word) && word.length >= 5) {
    const base = word.slice(0, -2);
    return `(?:кибер)?(?:${escapeRegex(stem)}[\\u0400-\\u04FF]{0,5}|${escapeRegex(base)}ек)`;
  }
  return `(?:кибер)?${escapeRegex(stem)}[\\u0400-\\u04FF]{0,5}`;
}

// Keep aliases directional: one configured tag contributes at most once.
// Do not treat generic "BSD", "access" or the substring "pam" as topic signals.
function topicPattern(tag: string): string | undefined {
  switch (tag) {
    case "проксмокс":
    case "proxmox":
      return "proxmox|проксмокс(?:а|е|ом)?";
    case "pam":
      return "pam|smartpam|privileged[\\s-]+access[\\s-]+management|управлен[а-яё]{1,3} привилегированн[а-яё]{1,3} доступ[а-яё]{0,3}";
    case "виртуализация":
    case "virtualization":
    case "virtualisation":
      return "виртуализаци[а-яё]{1,3}|virtuali[sz]ation|bhyve(?:mgr)?";
    case "bsd виртуализация":
    case "bsd-виртуализация":
    case "виртуализация bsd":
    case "bsd virtualization":
      return "bhyve(?:mgr)?|(?:free|net|open)?bsd[\\s-]+(?:виртуализаци[а-яё]{1,3}|virtuali[sz]ation)|(?:виртуализаци[а-яё]{1,3}|virtuali[sz]ation)[\\s-]+(?:(?:на|в|on|in)[\\s-]+)?(?:free|net|open)?bsd";
  }
  return undefined;
}

/**
 * Build the matcher for one agent tag.
 *
 * - Cyrillic tags of at least {@link MIN_INFLECTED_LENGTH} characters (including
 *   multi-word phrases like «резервное копирование») stem each long Cyrillic word
 *   and allow up to five trailing Cyrillic letters, plus optional fused «кибер»
 *   prefix («атака» → «кибератаки») and fleeting-vowel genitive plural («утечек»).
 * - Regular Latin words of 5+ letters allow common English inflections
 *   (s/es/ed/ing) so «backup» matches «backups» and «exploit» matches «exploits».
 * - Short abbreviations (cve, rce, pam, dlp, sdn, бпла, кии) keep strict
 *   word-boundary matching.
 */
export function buildKeywordRegex(keyword: string): RegExp {
  const lower = keyword.toLowerCase().trim();

  const topic = topicPattern(lower);
  if (topic) return new RegExp(`(?<![\\p{L}\\p{N}])(?:${topic})(?![\\p{L}\\p{N}])`, "gu");

  if (lower === "zero-day" || lower === "zero day" || lower === "0-day") {
    return new RegExp(`(?<![\\p{L}\\p{N}])(?:zero|0)[\\s-]+day(?![\\p{L}\\p{N}])`, "gu");
  }

  if (isCyrillicKeyword(lower) && lower.length >= MIN_INFLECTED_LENGTH) {
    const words = lower.split(/\s+/).filter(Boolean);
    if (words.length > 1) {
      const phrasePattern = words.map(buildCyrillicWordPattern).join("\\s+");
      return new RegExp(`(?<![\\p{L}\\p{N}])${phrasePattern}(?![\\p{L}\\p{N}])`, "gu");
    }
    return new RegExp(
      `(?<![\\p{L}\\p{N}])${buildCyrillicWordPattern(lower)}(?![\\p{L}\\p{N}])`,
      "gu"
    );
  }

  if (/^[a-z]{5,}$/.test(lower)) {
    return new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegex(lower)}(?:s|es|ed|ing)?(?![\\p{L}\\p{N}])`,
      "gu"
    );
  }

  if (/[\s-]/.test(lower)) {
    const parts = lower.split(/[\s-]+/).filter(Boolean).map(escapeRegex);
    return new RegExp(`(?<![\\p{L}\\p{N}])${parts.join("[\\s-]+")}(?![\\p{L}\\p{N}])`, "gu");
  }

  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(lower)}(?![\\p{L}\\p{N}])`, "gu");
}
