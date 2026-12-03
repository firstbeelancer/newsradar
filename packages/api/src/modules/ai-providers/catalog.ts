import { fetchPublicProvider, normalizeProviderBaseUrl, publicProviderUrl } from "@newsradar/provider-http";
import { AppError } from "../../middleware/error-handler.js";

export const defaultProviderUrls = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  google: "https://generativelanguage.googleapis.com/v1",
  xai: "https://api.x.ai/v1",
} as const;

export type ProviderProtocol = keyof typeof defaultProviderUrls;

export interface ProviderModel {
  id: string;
  label: string;
}

export function getProviderEndpoint(value: string) {
  let url: URL;
  try {
    url = publicProviderUrl(value.trim());
  } catch {
    throw new AppError(400, "Укажи публичный HTTPS-адрес провайдера", "INVALID_PROVIDER_URL");
  }
  if (url.search || url.hash) {
    throw new AppError(400, "Укажи адрес API без параметров и фрагмента", "INVALID_PROVIDER_URL");
  }

  const host = url.hostname;
  const known = (Object.keys(defaultProviderUrls) as ProviderProtocol[]).find(
    (provider) => new URL(defaultProviderUrls[provider]).hostname === host,
  );
  const path = url.pathname.replace(/\/+$/, "");
  const googleCompatibility = known === "google" && /\/openai(?:\/|$)/.test(path);
  const provider = googleCompatibility ? "openai" : known ?? "openai";
  const basePath = path.replace(/\/(?:chat\/completions|models|messages)$/, "");
  const baseUrl = normalizeProviderBaseUrl(path || !known ? `${url.origin}${basePath}` : defaultProviderUrls[known]);
  return { provider, baseUrl, name: host };
}

const MAX_PAGE_BYTES = 16 * 1024 * 1024;

async function readCatalogPage(response: Response): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Сервер вернул пустой ответ");
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_PAGE_BYTES) {
        await reader.cancel();
        throw new Error("Ответ со списком моделей слишком большой");
      }
      text += decoder.decode(value, { stream: true });
    }
    const data: unknown = JSON.parse(text + decoder.decode());
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Неверный формат списка моделей");
    return data as Record<string, unknown>;
  } finally {
    reader.releaseLock();
  }
}

export async function listProviderModels(
  provider: string,
  baseUrl: string,
  apiKey: string,
  fetchImpl = fetchPublicProvider,
): Promise<ProviderModel[]> {
  const key = apiKey.trim().replace(/^Bearer\s+/i, "").trim();
  if (!key) throw new AppError(400, "Введи API-ключ", "PROVIDER_KEY_REQUIRED");
  const google = provider === "google" && !baseUrl.includes("/openai");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (google) headers["x-goog-api-key"] = key;
  else if (provider === "anthropic") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else headers.Authorization = `Bearer ${key}`;

  const signal = AbortSignal.timeout(20_000);
  const catalog = new Map<string, ProviderModel>();
  const cursors = new Set<string>();
  const url = new URL(`${normalizeProviderBaseUrl(baseUrl)}/models`);
  for (let page = 0; page < 100; page += 1) {
    let data: Record<string, unknown>;
    try {
      const response = await fetchImpl(url, { headers, signal });
      if (!response.ok) {
        await response.body?.cancel();
        const message = response.status === 401 || response.status === 403
          ? "Провайдер отклонил API-ключ для запроса списка моделей"
          : `Провайдер не отдал список моделей (HTTP ${response.status}). Можно ввести ID вручную.`;
        throw new AppError(422, message, "PROVIDER_MODELS_UNAVAILABLE");
      }
      data = await readCatalogPage(response);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(422, "Не удалось загрузить список моделей. Проверь адрес или введи ID вручную.", "PROVIDER_MODELS_UNAVAILABLE");
    }

    const models = google ? data.models : data.data;
    if (!Array.isArray(models)) {
      throw new AppError(422, "Ответ не содержит список моделей. Можно ввести ID вручную.", "PROVIDER_MODELS_INVALID");
    }
    for (const model of models) {
      if (!model || typeof model !== "object") continue;
      if (google && Array.isArray(model.supportedGenerationMethods) &&
          !model.supportedGenerationMethods.includes("generateContent")) continue;
      const rawId = google ? model.name : model.id;
      if (typeof rawId !== "string" || !rawId.trim()) continue;
      const id = google ? rawId.replace(/^models\//, "") : rawId;
      const label = google ? model.displayName : model.display_name ?? model.name;
      if (!catalog.has(id)) catalog.set(id, { id, label: typeof label === "string" ? label : id });
    }

    const cursor = google ? data.nextPageToken : data.has_more && data.last_id;
    if (typeof cursor !== "string" || !cursor) return [...catalog.values()];
    if (cursors.has(cursor)) break;
    cursors.add(cursor);
    url.searchParams.set(google ? "pageToken" : provider === "anthropic" ? "after_id" : "after", cursor);
  }
  throw new AppError(422, "Провайдер не завершил выдачу списка моделей. Можно ввести ID вручную.", "PROVIDER_MODELS_INVALID");
}
