import { load } from "cheerio/slim";
import { safeFetchText } from "./safe-fetch.js";

export interface WebItem {
  title: string;
  description: string;
  link: string;
  date: Date | null;
  guid: string;
}

function dateOf(value: string): Date | null {
  const raw = value.trim().replace(/^(\d\d)\.(\d\d)\.(\d{4})$/, "$3-$2-$1");
  if (!/\d{4}/.test(raw)) return null;
  const date = new Date(raw);
  return Number.isFinite(+date) ? date : null;
}

export function publisherLink(href: string, base: string): URL | null {
  try {
    const url = new URL(href, base);
    const host = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, "");
    if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
        url.port || host(url) !== host(new URL(base))) return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
    }
    return url;
  } catch {
    return null;
  }
}

// Nuxt serializes the public listing as an array of references, including
// the original publication timestamp. Never evaluate scripts from a site.
function infoqDates(raw: string) {
  const dates = new Map<string, Date>();
  try {
    const data = JSON.parse(raw);
    if (Array.isArray(data)) {
      for (const item of data) {
        if (!item?.article_title || !item.uuid || !item.publish_time) continue;
        const time = data[item.publish_time];
        if (typeof time === "number" && time > 1e12 && Number.isFinite(+new Date(time))) {
          dates.set(data[item.uuid], new Date(time));
        }
      }
    }
  } catch { /* dates can still be resolved on the article page */ }
  return dates;
}

export function parseWebHtml(html: string, base: string) {
  const $ = load(html);
  const isInfoq = /^(www\.)?infoq\.cn$/.test(new URL(base).hostname);
  const dates = isInfoq ? infoqDates($("#__NUXT_DATA__").text()) : new Map<string, Date>();
  const pageTitle = $("title").first().text().trim();
  const feedLinks = $("link[rel~='alternate'][type*='xml'][href]").toArray()
    .filter(el => /(?:rss|atom)\+xml/i.test($(el).attr("type")!) &&
      !/comments|комментар|podcast/i.test($(el).attr("title") || ""))
    .map(el => publisherLink($(el).attr("href")!, base)?.href).filter((u): u is string => !!u);
  $("script,style,nav,footer,aside,form,[role='navigation'],[role='contentinfo'],[hidden]").remove();
  const seen = new Map<string, WebItem>();
  for (const el of $("a[href]").toArray()) {
    const a = $(el);
    const url = publisherLink(a.attr("href")!, base);
    if (!url || seen.has(url.href) || url.href === base || url.pathname === "/") continue;
    const path = url.pathname;
    if (/\/(?:tags?|categories|author|login|about|privacy|contact|search|page|schedule)(?:\/|$)|\.(?:png|pdf|xml|zip|jpg|svg|js|css)$/i.test(path)) continue;
    if (isInfoq && !/^\/article\/[^/]+\/?$/.test(path)) continue;
    const block = a.closest("article,li,[itemtype*='Article'],.post,.news-item,.card");
    const heading = a.closest("h1,h2,h3,h4,h5,h6").length || a.find("h1,h2,h3,h4,h5,h6").length;
    const title = (a.find("h1,h2,h3,h4,h5,h6").first().text() || a.text()).replace(/\s+/g, " ").trim();
    if (title.length < 6 || title.length > 400) continue;
    const time = block.find("time,[itemprop='datePublished'],.date").first();
    const date = dates.get(path.split("/")[2]) ??
      dateOf(time.attr("datetime") || time.attr("content") || time.text());
    if (!heading && !date && !a.is(".com-article-title,[itemprop='url']") &&
        !/\/(?:news|articles?|posts?|blog|archives|20\d\d)\/[^/]+|\/[^/]+-[^/]+-[^/]+|\.html?$/i.test(path)) continue;
    if (!heading && block.find("h1 a,h2 a,h3 a,h4 a,h5 a,h6 a").length) continue;
    const description = block.find("p").first().text().replace(/\s+/g, " ").trim().slice(0, 700);
    seen.set(url.href, { link: url.href, guid: url.href, title, date, description });
    if (seen.size >= 150) break;
  }
  const items = Array.from(seen.values()).sort((a,b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));
  return { items, feedLinks, pageTitle };
}

export async function parseWebPage(url: string) {
  const page = await safeFetchText(url, {
    timeoutMs: 15_000, maxBytes: 5_000_000,
    headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "ru,en;q=0.8" },
  });
  if (!page.response.ok) throw new Error("HTTP " + page.response.status);
  if (!publisherLink(page.url, url)) throw new Error("Переход на другой домен");
  return parseWebHtml(page.text, page.url);
}
