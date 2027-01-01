import { Router } from "express";
import {
  createBusinessController,
  currentBusinessController,
  getBusinessController,
  updateBusinessController,
} from "../controllers/business.controller.js";
import {
  createBankController,
  deleteBankController,
  listBanksController,
  updateBankController,
} from "../controllers/bank.controller.js";
import { getGstOpeningController, removeGstOpeningController, setGstOpeningController } from "../controllers/gst-opening.controller.js";
import { setGstOpeningSchema } from "../validators/gst-opening.validator.js";
import { createBankSchema, updateBankSchema } from "../validators/bank.validator.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireTenant } from "../middleware/tenant.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import {
  createBusinessSchema,
  updateBusinessSchema,
} from "../validators/business.validator.js";

const router = Router();
router.post(
  "/",
  requireAuth,
  validateBody(createBusinessSchema),
  createBusinessController,
);
router.get("/current", requireAuth, requireTenant, currentBusinessController);
router.get("/profile", requireAuth, requireTenant, getBusinessController);
router.patch(
  "/profile",
  requireAuth,
  requireTenant,
  validateBody(updateBusinessSchema),
  updateBusinessController,
);

router.get("/banks", requireAuth, requireTenant, listBanksController);
router.post("/banks", requireAuth, requireTenant, validateBody(createBankSchema), createBankController);
router.patch("/banks/:id", requireAuth, requireTenant, validateBody(updateBankSchema), updateBankController);
router.delete("/banks/:id", requireAuth, requireTenant, deleteBankController);

router.get("/gst-opening", requireAuth, requireTenant, getGstOpeningController);
router.put("/gst-opening", requireAuth, requireTenant, validateBody(setGstOpeningSchema), setGstOpeningController);
router.delete("/gst-opening", requireAuth, requireTenant, removeGstOpeningController);

export default router;
