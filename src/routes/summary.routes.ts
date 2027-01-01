import { Router } from "express";
import { exportPeriodController, getPeriodController, getYearController, listYearsController } from "../controllers/summary.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireTenant } from "../middleware/tenant.middleware.js";

const router = Router();
router.use(requireAuth, requireTenant);
router.get("/years", listYearsController);
router.get("/years/:fy", getYearController);
router.get("/years/:fy/periods/:period", getPeriodController);
router.get("/years/:fy/periods/:period/export", exportPeriodController);

export default router;
