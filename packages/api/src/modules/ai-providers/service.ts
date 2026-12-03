import { normalizeProviderBaseUrl } from "@newsradar/provider-http";
import { and, eq, ne } from "drizzle-orm";
import { db } from "../../db/index.js";
import { aiProviders, xaiOauthConnections } from "../../db/schema.js";
import type { AiProvider, NewAiProvider } from "../../db/types.js";
import { encrypt, decrypt } from "../../lib/encryption.js";
import { AppError } from "../../middleware/error-handler.js";
import { defaultProviderUrls, getProviderEndpoint, listProviderModels, type ProviderProtocol } from "./catalog.js";

export const AI_PROVIDER_PROCESS_VALUES = [
  "search",
  "translation",
  "ingest_analysis",
  "scoring",
  "generation",
  "deepsearch",
] as const;

export type AiProviderProcess = (typeof AI_PROVIDER_PROCESS_VALUES)[number];

const LEGACY_DEFAULT_PROCESS_ASSIGNMENTS: AiProviderProcess[] = [...AI_PROVIDER_PROCESS_VALUES];

function normalizeAssignedTo(processes?: string[] | null): AiProviderProcess[] {
  if (!Array.isArray(processes)) {
    return [];
  }

  return Array.from(
    new Set(
      processes.filter((value): value is AiProviderProcess =>
        AI_PROVIDER_PROCESS_VALUES.includes(value as AiProviderProcess)
      )
    )
  );
}

async function clearProcessAssignments(
  workspaceId: string,
  providerIdToKeep: string,
  processes: AiProviderProcess[]
) {
  if (processes.length === 0) {
    return;
  }

  const workspaceProviders = await db.query.aiProviders.findMany({
    where: eq(aiProviders.workspaceId, workspaceId),
  });

  for (const provider of workspaceProviders) {
    if (provider.id === providerIdToKeep) {
      continue;
    }

    const currentAssignments = normalizeAssignedTo(provider.assignedTo as string[] | undefined);
    const nextAssignments = currentAssignments.filter((value) => !processes.includes(value));

    if (nextAssignments.length !== currentAssignments.length) {
      await db
        .update(aiProviders)
        .set({
          assignedTo: nextAssignments,
          updatedAt: new Date(),
        })
        .where(and(eq(aiProviders.id, provider.id), eq(aiProviders.workspaceId, workspaceId)));
    }
  }
}

async function backfillLegacyAssignments(workspaceId: string) {
  const activeProviders = await db.query.aiProviders.findMany({
    where: and(eq(aiProviders.workspaceId, workspaceId), eq(aiProviders.isActive, true), ne(aiProviders.type, "oauth")),
  });

  if (activeProviders.length !== 1) {
    return;
  }

  const legacyProvider = activeProviders[0];
  const assignedTo = normalizeAssignedTo(legacyProvider.assignedTo as string[] | undefined);
  if (assignedTo.length > 0) {
    return;
  }

  await db
    .update(aiProviders)
    .set({
      assignedTo: LEGACY_DEFAULT_PROCESS_ASSIGNMENTS,
      updatedAt: new Date(),
    })
    .where(and(eq(aiProviders.id, legacyProvider.id), eq(aiProviders.workspaceId, workspaceId)));
}

export async function resolveProviderForProcess(
  workspaceId: string,
  process: AiProviderProcess,
  requestedProvider?: string,
  requestedModel?: string
) {
  await backfillLegacyAssignments(workspaceId);

  const providers = await db.query.aiProviders.findMany({
    where: and(eq(aiProviders.workspaceId, workspaceId), eq(aiProviders.isActive, true), ne(aiProviders.type, "oauth")),
  });

  const assignedProviders = providers.filter((provider) =>
    normalizeAssignedTo(provider.assignedTo as string[] | undefined).includes(process)
  );
  const hasExplicitAssignments = providers.some((provider) =>
    normalizeAssignedTo(provider.assignedTo as string[] | undefined).length > 0
  );
  const pool = assignedProviders.length > 0 ? assignedProviders : (hasExplicitAssignments ? [] : providers);

  if (requestedProvider || requestedModel) {
    const explicitMatch = pool.find((provider) => {
      const providerMatches = requestedProvider ? provider.provider === requestedProvider : true;
      const modelMatches = requestedModel ? provider.model === requestedModel : true;
      return providerMatches && modelMatches;
    });

    if (explicitMatch) {
      return explicitMatch;
    }
  }

  return pool[0];
}

export async function createProvider({ apiKey, ...data }: Omit<NewAiProvider, "apiKeyEncrypted"> & { apiKey?: string }) {
  const assignedTo = normalizeAssignedTo(data.assignedTo as string[] | undefined);

  const [provider] = await db
    .insert(aiProviders)
    .values({
      ...data,
      assignedTo,
      apiKeyEncrypted: apiKey ? encrypt(apiKey) : null,
    })
    .returning();

  await clearProcessAssignments(data.workspaceId, provider.id, assignedTo);

  return provider;
}

export async function getProviderById(id: string, workspaceId: string) {
  const provider = await db.query.aiProviders.findFirst({
    where: and(eq(aiProviders.id, id), eq(aiProviders.workspaceId, workspaceId)),
  });
  if (!provider) {
    throw new AppError(404, "AI provider not found", "PROVIDER_NOT_FOUND");
  }
  return provider;
}

export async function listProviders(workspaceId: string) {
  await backfillLegacyAssignments(workspaceId);

  const rows = await db.query.aiProviders.findMany({
    where: eq(aiProviders.workspaceId, workspaceId),
    orderBy: [aiProviders.createdAt],
  });

  return rows.map(publicProvider);
}

export function publicProvider({ apiKeyEncrypted, ...provider }: AiProvider) {
  const isSubscription = provider.type === "oauth";
  return {
    ...provider,
    assignedTo: isSubscription ? [] : normalizeAssignedTo(provider.assignedTo as string[] | undefined),
    isActive: !isSubscription && provider.isActive,
    hasKey: !isSubscription && Boolean(apiKeyEncrypted),
  };
}

function requireApiProvider(provider: AiProvider) {
  if (provider.type === "oauth") {
    throw new AppError(409, "Подключение по подписке отключено", "PROVIDER_OAUTH_DISABLED");
  }
}

function storedBaseUrl(provider: AiProvider): string {
  return normalizeProviderBaseUrl(provider.baseUrl || defaultProviderUrls[provider.provider as ProviderProtocol]);
}

export async function updateProvider(
  id: string,
  workspaceId: string,
  data: Partial<{
    name: string;
    model: string;
    baseUrl: string;
    apiKey: string;
    isActive: boolean;
    assignedTo: string[];
  }>
) {
  const existing = await getProviderById(id, workspaceId);
  requireApiProvider(existing);

  const updates: Partial<AiProvider> = {};
  if (data.name !== undefined) updates.name = data.name;
  if (data.model !== undefined) updates.model = data.model;
  if (data.baseUrl !== undefined) {
    const endpoint = getProviderEndpoint(data.baseUrl);
    if (endpoint.baseUrl !== storedBaseUrl(existing)) {
      if (!data.apiKey) {
        throw new AppError(400, "Для нового адреса API введи ключ заново", "PROVIDER_KEY_REQUIRED");
      }
      updates.baseUrl = endpoint.baseUrl;
      updates.provider = endpoint.provider;
    }
  }
  if (data.isActive !== undefined) updates.isActive = data.isActive;

  const nextAssignedTo =
    data.assignedTo !== undefined
      ? normalizeAssignedTo(data.assignedTo)
      : normalizeAssignedTo(existing.assignedTo as string[] | undefined);

  if (data.assignedTo !== undefined) {
    updates.assignedTo = nextAssignedTo;
  }

  if (data.apiKey) {
    updates.apiKeyEncrypted = encrypt(data.apiKey);
  }

  const [updated] = await db
    .update(aiProviders)
    .set({ ...updates, updatedAt: new Date() })
    .where(and(eq(aiProviders.id, id), eq(aiProviders.workspaceId, workspaceId)))
    .returning();

  if (data.assignedTo !== undefined) {
    await clearProcessAssignments(workspaceId, id, nextAssignedTo);
  }

  return updated;
}

export async function duplicateProvider(id: string, workspaceId: string) {
  const existing = await getProviderById(id, workspaceId);
  requireApiProvider(existing);
  const [copy] = await db
    .insert(aiProviders)
    .values({
      name: `${existing.name} copy`,
      type: existing.type,
      provider: existing.provider,
      baseUrl: existing.baseUrl,
      apiKeyEncrypted: existing.apiKeyEncrypted,
      model: existing.model,
      isActive: existing.isActive,
      assignedTo: [],
      workspaceId,
    })
    .returning();

  return {
    ...copy,
    assignedTo: [],
    apiKeyEncrypted: undefined,
    hasKey: Boolean(copy.apiKeyEncrypted),
  };
}

export async function assignProviderProcesses(
  id: string,
  workspaceId: string,
  processes: string[]
) {
  requireApiProvider(await getProviderById(id, workspaceId));
  const assignedTo = normalizeAssignedTo(processes);
  const [updated] = await db
    .update(aiProviders)
    .set({ assignedTo, updatedAt: new Date() })
    .where(and(eq(aiProviders.id, id), eq(aiProviders.workspaceId, workspaceId)))
    .returning();

  if (!updated) {
    throw new AppError(404, "AI provider not found", "PROVIDER_NOT_FOUND");
  }

  await clearProcessAssignments(workspaceId, id, assignedTo);

  return {
    ...updated,
    assignedTo,
    apiKeyEncrypted: undefined,
    hasKey: Boolean(updated.apiKeyEncrypted),
  };
}

export async function deleteProvider(id: string, workspaceId: string) {
  const provider = await getProviderById(id, workspaceId);
  await db.transaction(async (tx) => {
    await tx.delete(aiProviders).where(and(eq(aiProviders.id, id), eq(aiProviders.workspaceId, workspaceId)));
    if (provider.type === "oauth") {
      await tx.delete(xaiOauthConnections).where(eq(xaiOauthConnections.workspaceId, workspaceId));
    }
  });
  return { deleted: true };
}

export async function getProviderModels(
  workspaceId: string,
  input: { baseUrl: string; apiKey?: string; providerId?: string },
) {
  const endpoint = getProviderEndpoint(input.baseUrl);
  const existing = input.providerId ? await getProviderById(input.providerId, workspaceId) : undefined;
  if (existing) requireApiProvider(existing);
  const sameEndpoint = existing && endpoint.baseUrl === storedBaseUrl(existing);
  const apiKey = input.apiKey || (sameEndpoint && existing.apiKeyEncrypted ? decrypt(existing.apiKeyEncrypted) : "");
  if (!apiKey) {
    throw new AppError(400, "Введи API-ключ для этого адреса", "PROVIDER_KEY_REQUIRED");
  }
  const provider = sameEndpoint ? existing.provider : endpoint.provider;
  const models = await listProviderModels(provider, endpoint.baseUrl, apiKey);
  return { models, baseUrl: endpoint.baseUrl };
}

export async function testProviderConnection(id: string, workspaceId: string) {
  const provider = await getProviderById(id, workspaceId);
  requireApiProvider(provider);
  try {
    const { models } = await getProviderModels(workspaceId, { providerId: id, baseUrl: storedBaseUrl(provider) });
    return {
      success: true,
      message: models.some(({ id: modelId }) => modelId === provider.model)
        ? "Подключение проверено, модель найдена в списке"
        : "Список получен. Сохранённой модели в нём нет",
      model: provider.model,
    };
  } catch (err) {
    const message = err instanceof AppError ? err.message : "Не удалось проверить подключение";
    return { success: false, message };
  }
}
