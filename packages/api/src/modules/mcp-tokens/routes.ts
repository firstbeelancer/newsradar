import { Router } from "express";
import { z } from "zod";
import { authMiddleware } from "../../middleware/auth.js";
import { workspaceAuth } from "../../middleware/workspace-auth.js";
import { createMcpToken, deleteMcpToken, listMcpTokens, revealMcpToken } from "./service.js";

const router = Router();

const createSchema = z.object({
  name: z.string().min(1).max(100),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

// All routes: JWT auth (web UI) + workspace ownership. MCP tokens are
// managed from the browser, never with another MCP token.

// Create a token — the plain token is returned ONLY in this response.
router.post("/", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const input = createSchema.parse(req.body);
    const token = await createMcpToken(
      (req.user as { sub: string }).sub,
      req.workspaceId!,
      input.name,
      input.expiresInDays ?? null,
    );
    res.status(201).json({ success: true, data: token });
  } catch (err) {
    next(err);
  }
});

// List tokens for the workspace — never returns hash or encrypted value.
router.get("/", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const tokens = await listMcpTokens(req.workspaceId!);
    res.json({ success: true, data: tokens });
  } catch (err) {
    next(err);
  }
});

// Reveal the plain token again (copy anytime).
router.post("/:id/reveal", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const result = await revealMcpToken(req.workspaceId!, req.params.id as string);
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

// Delete a token — it stops working immediately.
router.delete("/:id", authMiddleware, workspaceAuth, async (req, res, next) => {
  try {
    const result = await deleteMcpToken(req.workspaceId!, req.params.id as string);
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

export default router;
