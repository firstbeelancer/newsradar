import { load } from "cheerio/slim";
import { safeFetchText } from "./safe-fetch.js";

export interface TelegramItem {
  title: string;
  content: string;
  date: Date;
  link: string;
  messageId: string;
}

export interface TelegramParseResult {
  items: TelegramItem[];
  channelTitle?: string;
}

export function telegramUsername(input: string): string {
  const username = input.trim().replace(/^(?:https?:\/\/)?(?:www\.)?t\.me\/(?:s\/)?/i, "")
    .replace(/^@/, "").split(/[/?#]/)[0];
  if (!/^[a-z0-9_]+$/i.test(username)) throw new Error("Некорректное имя Telegram-канала");
  return username;
}

export function parseTelegramHtml(html: string, username: string): TelegramParseResult {
  const $ = load(html);
  const items: TelegramItem[] = [];
  const messages = $(".tgme_widget_message[data-post]");
  if (!messages.length) throw new Error("У канала нет доступной публичной ленты Telegram");
  const seen = new Set<string>();
  messages.each((_, node) => {
    const message = $(node);
    const [channel, messageId] = (message.attr("data-post") || "").split("/");
    if (channel.toLowerCase() !== username.toLowerCase() || !/^\d+$/.test(messageId) || seen.has(messageId)) return;
    const date = new Date(message.find(".tgme_widget_message_date time, time[datetime]").last().attr("datetime") || "");
    if (!Number.isFinite(date.getTime())) return;
    const text = message.find(".tgme_widget_message_text").last();
    text.find("br").replaceWith("\n");
    const content = text.text().trim();
    if (!content) return;
    seen.add(messageId);
    items.push({
      title: content.split("\n")[0].trim().slice(0, 120),
      content, date, messageId, link: `https://t.me/${channel}/${messageId}`,
    });
  });
  items.sort((a, b) => b.date.getTime() - a.date.getTime());
  return { items, channelTitle: $("meta[property='og:title']").attr("content") || $("title").text() };
}

export async function parseTelegramChannel(input: string): Promise<TelegramParseResult> {
  const username = telegramUsername(input);
  const { response, text } = await safeFetchText(`https://t.me/s/${username}`, {
    timeoutMs: 30_000, maxBytes: 1_500_000,
    headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.5" },
  });
  if (!response.ok) throw new Error(`Telegram HTTP ${response.status}`);
  return parseTelegramHtml(text, username);
}
