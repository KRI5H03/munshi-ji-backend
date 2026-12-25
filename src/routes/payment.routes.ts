import { Router } from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireTenant } from "../middleware/tenant.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import { cancelPaymentSchema, payOpeningSchema, receivePaymentSchema } from "../validators/payment.validator.js";
import { cancelPaymentController, payOpeningController, receivePaymentController } from "../controllers/payment.controller.js";

const router = Router();
router.post("/receive", requireAuth, requireTenant, validateBody(receivePaymentSchema), receivePaymentController);
router.post("/pay-opening", requireAuth, requireTenant, validateBody(payOpeningSchema), payOpeningController);
router.post("/:id/cancel", requireAuth, requireTenant, validateBody(cancelPaymentSchema), cancelPaymentController);
export default router;
