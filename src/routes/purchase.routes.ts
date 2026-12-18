import { Router } from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireTenant } from "../middleware/tenant.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import {
  cancelPurchaseSchema,
  createPurchaseSchema,
} from "../validators/invoice.validator.js";
import {
  cancelPurchaseController,
  createPurchaseController,
  getPurchaseController,
  listPurchasesController,
} from "../controllers/purchase.controller.js";

const router = Router();

router.post(
  "/",
  requireAuth,
  requireTenant,
  validateBody(createPurchaseSchema),
  createPurchaseController,
);
router.get("/", requireAuth, requireTenant, listPurchasesController);
router.get("/:id", requireAuth, requireTenant, getPurchaseController);
router.post(
  "/:id/cancel",
  requireAuth,
  requireTenant,
  validateBody(cancelPurchaseSchema),
  cancelPurchaseController,
);

export default router;
