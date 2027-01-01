import { Router } from "express";
import { changePasswordSchema, loginSchema, registerSchema } from "../validators/auth.validator.js";
import {
  changePasswordController,
  loginController,
  meController,
  registerController,
} from "../controllers/auth.controller.js";
import { validateBody } from "../middleware/validate.middleware.js";
import { requireAuth } from "../middleware/auth.middleware.js";

const router = Router();
router.post("/register", validateBody(registerSchema), registerController);
router.post("/login", validateBody(loginSchema), loginController);
router.post("/change-password", requireAuth, validateBody(changePasswordSchema), changePasswordController);
router.get("/me", requireAuth, meController);
export default router;
