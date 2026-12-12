const ARTICLE_META_LINE_PATTERNS = [
  /^Article URL:/i,
  /^Comments URL:/i,
  /^Points:/i,
  /^# Comments:/i,
];

const INLINE_META_MARKERS = /\s+(Article URL:|Comments URL:|Points:|# Comments:)/gi;

export function stripHtml(text: string): string {
  if (!text) return "";

  return text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&mdash;/g, "-")
    .replace(/&ndash;/g, "-")
    .replace(/&laquo;/g, '"')
    .replace(/&raquo;/g, '"')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Habr and others prefix already-Russian posts with editorial tags. */
const EDITORIAL_TITLE_PREFIX_RE =
  /^\s*[\[(]?\s*(?:перевод|переведено|translation|translated|перевод\s+статьи)\s*[\])]?\s*[:\-–—]?\s*/i;

export function stripEditorialTitlePrefix(title: string): string {
  if (!title) return "";
  let cleaned = title.trim();
  // Repeat in case of nested tags like "[Перевод] [Update] ..."
  for (let i = 0; i < 3; i += 1) {
    const next = cleaned.replace(EDITORIAL_TITLE_PREFIX_RE, "").trim();
    if (next === cleaned) break;
    cleaned = next;
  }
  return cleaned;
}

export function cleanArticleText(text: string): string {
  const stripped = stripHtml(text);
  if (!stripped) return "";

  const normalized = stripped.replace(INLINE_META_MARKERS, "\n$1");

  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const meaningfulLines = lines.filter(
    (line) => !ARTICLE_META_LINE_PATTERNS.some((pattern) => pattern.test(line))
  );

  if (meaningfulLines.length === 0) {
    return "";
  }

  return meaningfulLines.join(" ").replace(/\s+/g, " ").trim();
}

/** Link labels from InfoQ and Lobsters are not article summaries. */
export function isLinkLabel(text?: string | null): boolean {
  return /^(?:点击查看原文|查看原文|comments?|read more|continue reading|view original|читать далее|читать полностью|подробнее)[\s.>»›→…]*$/iu.test(text?.trim() || "");
}

/** A version tag is an identifier. Give it context from the release URL. */
export function releaseHeadline(title: string, url: string): string | null {
  if (!/^v?\d+(?:\.\d+){1,3}(?:[-+][a-z\d.\-]+)?$/i.test(title)) return null;
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/releases\/tag\/([^/?#]+)(?:[?#].*)?$/i.exec(url);
  if (!match || match[3] !== title) return null;
  const names: Record<string, string> = {
    "modelcontextprotocol/inspector": "MCP Inspector",
    "anthropics/claude-code": "Claude Code",
    "microsoft/playwright": "Playwright",
    "ollama/ollama": "Ollama",
  };
  const project = names[(match[1] + "/" + match[2]).toLowerCase()] || match[2];
  return `Новая версия ${project} · ${title}`;
}

/** LWN advisories have a fixed introduction followed by literal package names.
 * Don't let a model localize identifiers or reject the result for low Cyrillic density. */
export function renderPackageBulletin(text: string, url: string): string | null {
  const prefix = "Security updates have been issued by ";
  if (!/^https:\/\/lwn\.net\/Articles\/\d+\/?$/.test(url) || !text.startsWith(prefix)) return null;
  const groups = text.slice(prefix.length).replace(/\.$/, "").split(/(?<=\)), (?:and )?/);
  if (!groups.every(group => /^[\w .+-]+ \([^()]+\)$/.test(group))) return null;
  return "Обновления безопасности выпустили " + groups.map(group =>
    group.replace(/,? and /g, " и ")).join(", ") + ".";
}
