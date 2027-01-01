import { Router } from "express";
import {
  createContactController,
  deleteContactController,
  getAccountController,
  getContactController,
  listContactsController,
  setOpeningController,
  updateContactController,
} from "../controllers/contact.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireTenant } from "../middleware/tenant.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import {
  createContactSchema,
  updateContactSchema,
} from "../validators/contact.validator.js";
import { setOpeningSchema } from "../validators/opening.validator.js";

const router = Router();
router.post(
  "/",
  requireAuth,
  requireTenant,
  validateBody(createContactSchema),
  createContactController,
);
router.get("/", requireAuth, requireTenant, listContactsController);
router.get("/:id", requireAuth, requireTenant, getContactController);
router.get("/:id/account", requireAuth, requireTenant, getAccountController);
router.patch(
  "/:id",
  requireAuth,
  requireTenant,
  validateBody(updateContactSchema),
  updateContactController,
);
router.put("/:id/opening-balance", requireAuth, requireTenant, validateBody(setOpeningSchema), setOpeningController);
router.delete("/:id", requireAuth, requireTenant, deleteContactController);
export default router;
