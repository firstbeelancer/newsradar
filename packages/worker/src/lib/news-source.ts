import { load } from "cheerio/slim";
import { parseRssFeed, type RssItem } from "./rss-parser.js";
import { parseWebPage, publisherLink, type WebItem } from "./web-parser.js";
import { safeFetchText } from "./safe-fetch.js";

export type NewsMethod = "rss" | "discovered" | "web" | "google_news";
interface NewsResult {
  items: RssItem[];
  method: NewsMethod;
  reason?: string;
}

function fromWeb(item: WebItem): RssItem {
  return { ...item, pubDate: item.date, content: "", author: null };
}

// Only map recognizable feed paths. Never send query parameters, credentials,
// tokens or arbitrary private paths to the search service.
export function listingUrl(input: string) {
  const url = new URL(input);
  url.search = url.hash = "";
  url.pathname = url.pathname
    .replace(/\/(?:rss|feeds?)\/[^/]+\.(?:rss|xml)\/?$/i, "/")
    .replace(/\/(?:\.rss|rss|feed|atom|index\.xml|(?:rss|feed|atom)\.xml)\/?$/i, "/")
    .replace(/\.rss$/i, "/");
  return url;
}

export function searchUrl(input: string): URL | null {
  const url = new URL(input);
  const domain = url.hostname.replace(/^www\./, "");
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(domain) || url.username || url.password || url.port) return null;
  let path = listingUrl(input).pathname.replace(/\/$/, "");
  if (domain === "reddit.com" && !/^\/r\/[\w]+$/.test(path)) return null;
  if (path && !/^\/(?:r\/[a-z0-9_]{2,32}|[a-z][a-z0-9-]{0,23})$/i.test(path)) return null;
  if (path === "/articles" || path === "/news") path = "";
  const google = new URL("https://news.google.com/rss/search");
  const ru = domain.endsWith(".ru");
  google.searchParams.set("q", "site:" + domain + path + " when:3d");
  google.searchParams.set("hl", ru ? "ru" : domain.endsWith(".cn") ? "zh-CN" : "en-US");
  google.searchParams.set("gl", ru ? "RU" : domain.endsWith(".cn") ? "CN" : "US");
  google.searchParams.set("ceid", ru ? "RU:ru" : domain.endsWith(".cn") ? "CN:zh-Hans" : "US:en");
  return google;
}

export function parseNewsSearch(xml: string, original: string): RssItem[] {
  const $ = load(xml, { xml: true });
  const items: RssItem[] = [];
  for (const el of $("item").toArray().slice(0, 60)) {
    const source = $(el).find("source").attr("url");
    if (!source || !/^https?:\/\//i.test(source) || !publisherLink(source, original)) continue;
    const link = $(el).find("link").text().trim();
    const pubDate = new Date($(el).find("pubDate").text());
    if (!Number.isFinite(+pubDate) || !/^https:\/\/news\.google\.com\/rss\/articles\//.test(link)) continue;
    const item: RssItem = {
      title: $(el).find("title").text().trim(), link, pubDate,
      guid: link.split("?")[0], description: "", content: "", author: null,
    };
    const byline = " - " + $(el).find("source").text().trim();
    if (item.title.endsWith(byline)) item.title = item.title.slice(0, -byline.length);
    if (!item.title || /^(browse articles|latest news|home|all articles|.+ archives)$/i.test(item.title)) continue;
    // The RSS description is a duplicate link, never the article body.
    items.push(item);
  }
  return items;
}

function reasonOf(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/^(?:Blocked |Invalid URL|Only http|DNS lookup|Response too large|Too many redirects|Redirect without)/.test(message)) throw error;
  if (/^HTTP \d{3}/.test(message)) return message.slice(0, 8);
  if (/RSS|XML/.test(message)) return "Нет корректной RSS-ленты";
  return "Страница недоступна";
}

export async function collectNews(url: string, type: "web" | "rss"): Promise<NewsResult> {
  let reason = "";
  if (type === "rss") {
    try {
      const feed = await parseRssFeed(url);
      if (feed.items.length) return { items: feed.items, method: "rss" };
      reason = "В RSS нет публикаций";
    } catch (err) {
      reason = reasonOf(err);
    }
  }
  const listing = type === "rss" ? listingUrl(url).href : url;
  if (reason !== "HTTP 429" && !(type === "rss" && listing === url && /^HTTP /.test(reason))) {
    try {
      const page = await parseWebPage(listing);
      if (type === "rss") {
        for (const candidate of page.feedLinks.filter(link => link !== url).slice(0, 2)) {
          try {
            const feed = await parseRssFeed(candidate);
            if (feed.items.length) return { items: feed.items, method: "discovered", reason };
          } catch (err) {
            if (reasonOf(err) === "HTTP 429") break;
          }
        }
      }
      if (page.items.length) return { items: page.items.map(fromWeb), method: "web", reason };
      reason ||= "В HTML нет статей";
    } catch (err) {
      const pageError = reasonOf(err);
      reason ||= pageError;
    }
  }
  const search = searchUrl(url);
  if (!search) throw new Error(reason + ". Для этого URL нет безопасного резервного поиска");
  const result = await safeFetchText(search.href, { timeoutMs: 12_000, maxBytes: 2_000_000, maxRedirects: 0 });
  if (!result.response.ok || !/<rss\b/i.test(result.text)) {
    throw new Error(reason + ". Google Новости недоступны (HTTP " + result.response.status + ")");
  }
  const items = parseNewsSearch(result.text, url);
  if (!items.length) throw new Error(reason + ". В Google Новостях нет публикаций этого домена за 3 дня");
  return { items, method: "google_news", reason };
}
