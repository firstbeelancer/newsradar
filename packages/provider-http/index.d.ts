export function publicProviderUrl(value: string | URL): URL;
export function normalizeProviderBaseUrl(value: string): string;

export function fetchPublicProvider(
  target: string | URL,
  options?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
): Promise<Response>;
