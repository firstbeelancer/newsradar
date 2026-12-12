import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseTelegramHtml, telegramUsername } from "./telegram-parser.js";
import { parseWebHtml } from "./web-parser.js";
import { collectNews, listingUrl, parseNewsSearch, searchUrl } from "./news-source.js";
import { safeFetchText } from "./safe-fetch.js";
import { extractFullArticle } from "./article-extractor.js";
import { releaseHeadline } from "./text-cleaner.js";

vi.mock("./safe-fetch.js", () => ({ safeFetchText: vi.fn() }));
const fetchText = vi.mocked(safeFetchText);
const base = "https://example.org/";
const page = (text: string, status = 200, url = base) => ({ response: new Response(text, { status }), text, url });
const news = (host: string) => '<item><title>Research &#x2014; today - Journal</title><link>https://news.google.com/rss/articles/abc?oc=5</link><pubDate>Tue, 08 Dec 2026 14:00:00 GMT</pubDate><source url="https://' + host + '">Journal</source></item>';
beforeEach(() => fetchText.mockReset());

describe("public news collection", () => {
  it("recognizes only release tags matching the original GitHub title", () => {
    const url = "https://github.com/modelcontextprotocol/inspector/releases/tag/1.0.9";
    expect(releaseHeadline("1.0.9", url)).toBe("Новая версия MCP Inspector · 1.0.9");
    expect(releaseHeadline("1.0.9", url.replace("github.com", "example.com"))).toBeNull();
    expect(releaseHeadline("1.0.8", url)).toBeNull();
  });

  it("omits archive indexes returned by the search fallback", () => {
    expect(parseNewsSearch(news("example.org").replace("Research &#x2014; today", "Retailer Archives"), base)).toEqual([]);
  });

  it("parses Telegram messages with extra classes and nested divs", () => {
    const message = '<div data-post="test/12" class="tgme_widget_message text_not_supported_wrap user-color-12 js-widget_message"><div><div></div></div><div class="tgme_widget_message_text js-message_text">Заголовок<br/>Анонс &amp; ссылки</div><time datetime="2026-12-10T08:00:00+00:00"></time></div>';
    const { items } = parseTelegramHtml(message + message + message.replace("test/12", "other/12"), "test");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ link: "https://t.me/test/12", title: "Заголовок", content: "Заголовок\nАнонс & ссылки" });
    for (const value of ["https://t.me/s/test", "t.me/test", "@test", "test"]) expect(telegramUsername(value)).toBe("test");
    expect(() => parseTelegramHtml("<html>No posts</html>", "test")).toThrow("публичной");
  });

  it("discards QCon footer, menu and foreign links, resolves real InfoQ timestamps", () => {
    const html = '<nav><a href="/article/x">Menu of articles</a></nav><a href="/article/123?utm_source=test" class="com-article-title"><span>Chinese AI article</span></a><footer><a href="https://qcon.infoq.cn/schedule">QCon 2026 Shanghai</a></footer><script id="__NUXT_DATA__" type="application/json">[{"uuid":1,"article_title":2,"publish_time":3},"123","Chinese AI article",1796828038702]</script>';
    const { items } = parseWebHtml(html, "https://www.infoq.cn/");
    expect(items).toHaveLength(1);
    expect(items[0].link).toBe("https://www.infoq.cn/article/123");
    expect(items[0].date?.getTime()).toBe(1796828038702);
  });

  it("uses the heading link, never assigns now to an undated page", () => {
    const html = '<article><a href="/category/abc">Section title</a><h2><a href="/news/abc">Story headline</a></h2></article>';
    expect(parseWebHtml(html, base).items).toMatchObject([{ link: base + "news/abc", date: null }]);
  });

  it("keeps a working RSS feed first", async () => {
    fetchText.mockResolvedValueOnce(page("<rss><item><title>Story</title><link>https://example.org/abc</link></item></rss>"));
    expect((await collectNews(base + "feed/", "rss")).method).toBe("rss");
    expect(fetchText).toHaveBeenCalledTimes(1);
  });

  it("uses a published alternate after the feed moves", async () => {
    fetchText.mockResolvedValueOnce(page("404", 404))
      .mockResolvedValueOnce(page('<link rel="alternate" type="application/rss+xml" href="/new.xml">'))
      .mockResolvedValueOnce(page("<rss><item><title>New story</title><link>https://example.org/abc</link></item></rss>"));
    const result = await collectNews(base + "feed/", "rss");
    expect(result.method).toBe("discovered");
    expect(fetchText.mock.calls[2][0]).toBe(base + "new.xml");
  });

  it("falls back to the matching publisher section, preserves dates and skips unrelated feeds", async () => {
    expect(listingUrl(base + "blog/feed/").href).toBe(base + "blog/");
    fetchText.mockResolvedValueOnce(page("invalid"))
      .mockResolvedValueOnce(page('<link rel="alternate" type="application/rss+xml" href="https://other.org/xml"><article><time datetime="2026-12-11"></time><h2><a href="/story">Story headline</a></h2></article>'));
    const result = await collectNews(base + "blog/feed/", "rss");
    expect(result.method).toBe("web");
    expect(result.items[0].pubDate?.toISOString()).toContain("2026-12-11");
    expect(fetchText).toHaveBeenCalledTimes(2);
  });

  it("never queries search after unsafe URL rejection", async () => {
    fetchText.mockRejectedValueOnce(new Error("Blocked private IP"));
    await expect(collectNews(base, "rss")).rejects.toThrow("Blocked");
    expect(fetchText).toHaveBeenCalledTimes(1);
  });

  it("only uses search as last resort, respects 429 and checks source domain", async () => {
    const xml = "<rss>" + news("example.org") + news("example.org.fake.net") + "</rss>";
    fetchText.mockResolvedValueOnce(page("", 429)).mockResolvedValueOnce(page(xml));
    const result = await collectNews(base + "feed", "rss");
    expect(result).toMatchObject({ method: "google_news", reason: "HTTP 429", items: [{ title: "Research — today", description: "" }] });
    expect(parseNewsSearch(xml, "https://other.org/")).toHaveLength(0);
    expect(searchUrl("https://www.reddit.com/r/devops/.rss?token=secret")?.searchParams.get("q")).toBe("site:reddit.com/r/devops when:3d");
    expect(searchUrl(base + "private/a-token123/rss")).toBeNull();
  });
});

describe("manual full text", () => {
  it("ignores a teaser, menu and footer but preserves more than 8 paragraphs and 8000 chars", () => {
    const body = "<article>" + "<p>Some words that appear in a real paragraph. </p>".repeat(220) + "<p>Last paragraph!</p></article>";
    const text = extractFullArticle("<nav>Links</nav>" + body + "<footer>Contacts</footer>");
    expect(text.length).toBeGreaterThan(8000);
    expect(text.endsWith("Last paragraph!")).toBe(true);
    expect(extractFullArticle('<meta property="og:description" content="Teaser"><h1>Title</h1>')).toBe("");
    expect(extractFullArticle('<script type="application/ld+json">{"articleBody":"Body from JSON-LD"}</script>')).toBe("Body from JSON-LD");
  });
});
