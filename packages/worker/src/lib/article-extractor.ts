import { load } from "cheerio/slim";
import { cleanArticleText, stripHtml } from "./text-cleaner.js";
import { safeFetchText } from "./safe-fetch.js";

const MAX_HTML_BYTES = 1_500_000;
const MAX_EXTRACTED_CHARS = 8_000;

function decodeAttribute(text: string): string {
  return stripHtml(text.replace(/\\"/g, '"').replace(/\\'/g, "'"));
}

function extractMeta(html: string, name: string): string {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escapedName}["'][^>]+content=["']([^"']+)["'][^>]*>`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escapedName}["'][^>]*>`, "i"),
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1]) return cleanArticleText(decodeAttribute(match[1]));
  }

  return "";
}

export function extractArticleTextFromHtml(html: string): string {
  if (!html.trim()) return "";

  const metaDescription =
    extractMeta(html, "og:description") ||
    extractMeta(html, "twitter:description") ||
    extractMeta(html, "description");

  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  const scope = articleMatch?.[1] ?? html;
  const paragraphMatches = [...scope.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)];
  const paragraphs = paragraphMatches
    .map((match) => cleanArticleText(match[1] ?? ""))
    .filter((paragraph) => paragraph.length >= 60)
    .slice(0, 8);

  const extracted = [metaDescription, ...paragraphs]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  return extracted.slice(0, MAX_EXTRACTED_CHARS);
}

export async function fetchArticleText(url: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) return "";

  try {
    const { response, text } = await safeFetchText(url, {
      timeoutMs: 12_000,
      maxBytes: MAX_HTML_BYTES,
      maxRedirects: 3,
      userAgent: "Mozilla/5.0 NewsRadar/1.0 article summary fetcher",
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });

    if (!response.ok) return "";

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      return "";
    }

    return extractArticleTextFromHtml(text.slice(0, MAX_HTML_BYTES));
  } catch {
    return "";
  }
}

/** A manual request must never turn the feed preview or meta description into a full text. */
export function extractFullArticle(html: string): string {
  const $ = load(html);
  const candidates: string[] = [];
  for (const script of $('script[type="application/ld+json"]').toArray()) {
    try {
      const data = JSON.parse($(script).text());
      for (const node of Array.isArray(data) ? data : [data, ...(Array.isArray(data?.["@graph"]) ? data["@graph"] : [])]) {
        if (typeof node?.articleBody === "string") candidates.push(cleanArticleText(node.articleBody));
      }
    } catch { /* malformed structured data, try visible text */ }
  }
  $("script,style,nav,aside,footer,form,header,button,.related,.comments,.advertisement,[hidden]").remove();
  const bodies = $("[itemprop='articleBody'],.article-content,.entry-content,.post-content,.article-body,.articleBody,#article-text,.article_display");
  const blocks = bodies.length ? bodies : $("article").length ? $("article") : $("main,[role='main']");
  for (const block of blocks.toArray()) {
    const scope = $(block);
    scope.find("br").replaceWith("\n");
    const parts = scope.find("p,h2,h3,pre,blockquote,li").toArray()
      .filter(el => !$(el).parents("li,blockquote,pre").length)
      .map(el => $(el).text().trim()).filter(Boolean);
    const text = parts.join("\n\n");
    if (parts.length >= 2 || bodies.length || scope.is("article")) {
      candidates.push(!text && bodies.length ? scope.text().trim() : text);
    }
  }
  return candidates.sort((a,b) => b.length - a.length)[0] || "";
}

export async function fetchFullArticle(url: string): Promise<string> {
  const { response, text } = await safeFetchText(url, {
    timeoutMs: 20_000, maxBytes: 5_000_000,
    headers: { Accept: "text/html,application/xhtml+xml" },
  });
  if (!response.ok) throw new Error(`Источник не отдал полный текст (HTTP ${response.status})`);
  const body = extractFullArticle(text);
  if (body.length < 120 || /(?:…|\.\.\.)$/.test(body.trim())) {
    throw new Error("Источник отдал только анонс или не открыл текст статьи");
  }
  if (body.length > 80_000) throw new Error("Статья превышает лимит полного перевода в 80 000 символов");
  return body;
}
