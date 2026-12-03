import { Router } from "express";
import { z } from "zod";
import { authMiddleware } from "../../middleware/auth.js";
import { workspaceAuth } from "../../middleware/workspace-auth.js";
import { AppError } from "../../middleware/error-handler.js";
import { defaultProviderUrls, getProviderEndpoint } from "./catalog.js";
import {
  AI_PROVIDER_PROCESS_VALUES,
  createProvider,
  getProviderById,
  getProviderModels,
  listProviders,
  publicProvider,
  updateProvider,
  duplicateProvider,
  assignProviderProcesses,
  deleteProvider,
  testProviderConnection,
} from "./service.js";

const router = Router();
router.use(authMiddleware, workspaceAuth);

const baseUrl = z.string().trim().min(1).max(2048);
const apiKey = z.string().trim().min(1).max(4096);
const model = z.string().trim().min(1).max(255);
const name = z.string().trim().min(1).max(100);
const assignedTo = z.array(z.enum(AI_PROVIDER_PROCESS_VALUES));
const providerId = z.string().uuid();

const createSchema = z.object({
  name: name.optional(),
  type: z.enum(["platform", "byok"]).optional(),
  provider: z.enum(["openai", "anthropic", "openrouter", "google", "xai"]).optional(),
  baseUrl: baseUrl.optional(),
  apiKey: apiKey.optional(),
  model,
  isActive: z.boolean().optional(),
  assignedTo: assignedTo.optional(),
});

const updateSchema = z.object({
  name: name.optional(),
  model: model.optional(),
  baseUrl: baseUrl.optional(),
  apiKey: apiKey.optional(),
  isActive: z.boolean().optional(),
  assignedTo: assignedTo.optional(),
});

const modelsSchema = z.object({ baseUrl, apiKey: apiKey.optional(), providerId: providerId.optional() });
const assignSchema = z.object({ providerId, assignedTo });

router.get("/", async (req, res, next) => {
  try {
    res.json({ success: true, data: await listProviders(req.workspaceId!) });
  } catch (err) {
    next(err);
  }
});

router.post("/", async (req, res, next) => {
  try {
    const input = createSchema.parse(req.body);
    const type = input.type ?? "byok";
    if (type === "byok" && !input.apiKey) throw new AppError(400, "Введи API-ключ", "PROVIDER_KEY_REQUIRED");
    if (!input.baseUrl && !input.provider) throw new AppError(400, "Введи адрес API", "INVALID_PROVIDER_URL");
    const endpoint = getProviderEndpoint(input.baseUrl ?? defaultProviderUrls[input.provider!]);
    const provider = await createProvider({
      ...input,
      name: input.name ?? endpoint.name.slice(0, 100),
      type,
      provider: input.provider ?? endpoint.provider,
      baseUrl: endpoint.baseUrl,
      workspaceId: req.workspaceId!,
    });
    res.status(201).json({ success: true, data: publicProvider(provider) });
  } catch (err) {
    next(err);
  }
});

router.post("/models", async (req, res, next) => {
  try {
    const data = await getProviderModels(req.workspaceId!, modelsSchema.parse(req.body));
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const provider = await getProviderById(providerId.parse(req.params.id), req.workspaceId!);
    res.json({ success: true, data: publicProvider(provider) });
  } catch (err) {
    next(err);
  }
});

router.post("/assign", async (req, res, next) => {
  try {
    const input = assignSchema.parse(req.body);
    const provider = await assignProviderProcesses(input.providerId, req.workspaceId!, input.assignedTo);
    res.json({ success: true, data: provider });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/duplicate", async (req, res, next) => {
  try {
    const provider = await duplicateProvider(providerId.parse(req.params.id), req.workspaceId!);
    res.status(201).json({ success: true, data: provider });
  } catch (err) {
    next(err);
  }
});

router.put("/:id", async (req, res, next) => {
  try {
    const input = updateSchema.parse(req.body);
    const provider = await updateProvider(providerId.parse(req.params.id), req.workspaceId!, input);
    res.json({ success: true, data: publicProvider(provider) });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    const data = await deleteProvider(providerId.parse(req.params.id), req.workspaceId!);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/test", async (req, res, next) => {
  try {
    const result = await testProviderConnection(providerId.parse(req.params.id), req.workspaceId!);
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

export default router;
