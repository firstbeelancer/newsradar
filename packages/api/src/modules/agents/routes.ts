import { Router } from "express";
import { z } from "zod";
import { authMiddleware, authWithMcpScope } from "../../middleware/auth.js";
import { workspaceAuth } from "../../middleware/workspace-auth.js";
import { paginationQuerySchema } from "../../lib/pagination.js";
import {
  createAgent,
  getAgentById,
  listAgents,
  updateAgent,
  deleteAgent,
  getAgentStats,
  triggerCollection,
  linkSource,
  unlinkSource,
  getAgentSources,
  testAgentSources,
} from "./service.js";

const router = Router();

// ─── Schemas ───

const scoringWeightSchema = z.object({
  // New 5-criteria AI weights (percentages 0–100)
  relevance: z.number().min(0).max(100).optional(),
  novelty: z.number().min(0).max(100).optional(),
  hype: z.number().min(0).max(100).optional(),
  practical: z.number().min(0).max(100).optional(),
  local: z.number().min(0).max(100).optional(),
  // Legacy keys (decimals 0–1) — kept for backward compat
  aiRelevance: z.number().min(0).max(1).optional(),
  keywordMatch: z.number().min(0).max(1).optional(),
  freshness: z.number().min(0).max(1).optional(),
  sourceTrust: z.number().min(0).max(1).optional(),
});

const chipFilterSchema = z.object({
  key: z.string().min(1).max(50),
  label: z.string().min(1).max(100),
  description: z.string().optional(),
  pattern: z.string().optional(),
  // Must stay in sync with chip-filters/routes.ts, the chip_filters CHECK
  // constraint and matchesChipFilter() in the worker scorer. The age_days_*
  // operators back the default «Устаревшее» filter and were rejected here.
  operator: z
    .enum([
      "contains",
      "not_contains",
      "equals",
      "starts_with",
      "regex",
      "in",
      "gt",
      "lt",
      "gte",
      "lte",
      "age_days_gt",
      "age_days_gte",
      "age_days_lt",
      "age_days_lte",
    ])
    .default("contains"),
  scoreModifier: z.number().min(-1000).max(1000).default(0),
  color: z.string().max(20).default("default"),
  icon: z.string().max(50).optional(),
  isActive: z.boolean().default(true),
});

const agentConfigSchema = z.object({
  targetAudience: z.string().optional(),
  tone: z.string().optional(),
  systemPrompt: z.string().optional(),
  userPrompt: z.string().optional(),
  tags: z.array(z.string()).optional(),
  tagFilterMode: z.enum(["score", "strict"]).optional(),
  scoringWeights: scoringWeightSchema.optional(),
  chipFilters: z.array(chipFilterSchema).optional(),
  fetchSchedule: z.string().optional(),
  assetPackId: z.string().uuid().optional(),
});

const createSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  icon: z.string().max(50).optional(),
  color: z.string().max(7).optional(),
  position: z.coerce.number().int().optional(),
  subjectArea: z.string().max(50).optional(),
  config: agentConfigSchema.optional(),
});

const updateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  icon: z.string().max(50).optional(),
  color: z.string().max(7).optional(),
  position: z.coerce.number().int().optional(),
  subjectArea: z.string().max(50).optional(),
  config: agentConfigSchema.optional(),
});

// ─── Routes (all protected with workspaceAuth) ───

// List agents
router.get("/", authWithMcpScope("news:read"), workspaceAuth, async (req, res, next) => {
  try {
    const { cursor, limit } = paginationQuerySchema.parse(req.query);
    const workspaceId = req.workspaceId!;

    const result = await listAgents(workspaceId, { limit, cursor: cursor ?? null });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

// Create agent
router.post("/", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    const input = createSchema.parse(req.body);

    const agent = await createAgent({
      name: input.name,
      description: input.description,
      icon: input.icon ?? "rss",
      color: input.color ?? "#3b82f6",
      position: input.position ?? 0,
      workspaceId,
      subjectArea: input.subjectArea,
      config: input.config ?? {},
    });
    res.status(201).json({ success: true, data: agent });
  } catch (err) {
    next(err);
  }
});

// Get agent details (with scoring criteria and chip filters)
router.get("/:id", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    const agent = await getAgentById(req.params.id, workspaceId);
    res.json({ success: true, data: agent });
  } catch (err) {
    next(err);
  }
});

// Update agent
router.put("/:id", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    const input = updateSchema.parse(req.body);
    const agent = await updateAgent(req.params.id, workspaceId, input);
    res.json({ success: true, data: agent });
  } catch (err) {
    next(err);
  }
});

// Delete agent
router.delete("/:id", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    await deleteAgent(req.params.id, workspaceId);
    res.json({ success: true, data: { deleted: true } });
  } catch (err) {
    next(err);
  }
});

// Get agent stats
router.get("/:id/stats", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    const stats = await getAgentStats(req.params.id, workspaceId);
    res.json({ success: true, data: stats });
  } catch (err) {
    next(err);
  }
});

// Trigger collection
router.post("/:id/collect", authWithMcpScope("news:collect"), workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    const result = await triggerCollection(req.params.id, workspaceId, req.user!.sub);
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

// ─── Agent ↔ Source linking ───

const linkSourceSchema = z.object({
  sourceId: z.string().uuid(),
});

// List linked sources
router.get("/:id/sources", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    const sources = await getAgentSources(req.params.id, workspaceId);
    res.json({ success: true, data: sources });
  } catch (err) {
    next(err);
  }
});

// Bulk-check all linked sources (RSS/Telegram probe)
router.post("/:id/sources/test", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    const result = await testAgentSources(req.params.id, workspaceId);
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

// Link a source
router.post("/:id/sources", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    const { sourceId } = linkSourceSchema.parse(req.body);
    const result = await linkSource(req.params.id, sourceId, workspaceId);
    res.status(201).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

// Unlink a source
router.delete("/:id/sources/:sourceId", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const workspaceId = req.workspaceId!;
    await unlinkSource(req.params.id, req.params.sourceId, workspaceId);
    res.json({ success: true, data: { unlinked: true } });
  } catch (err) {
    next(err);
  }
});

export default router;
