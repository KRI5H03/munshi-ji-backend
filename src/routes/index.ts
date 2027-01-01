import { Router } from "express";
import authRoutes from "./auth.routes.js";
import businessRoutes from "./business.routes.js";
import contactRoutes from "./contact.routes.js";
import itemRoutes from "./item.routes.js";
import saleRoutes from "./sale.routes.js";
import purchaseRoutes from "./purchase.routes.js";
import paymentRoutes from "./payment.routes.js";
import summaryRoutes from "./summary.routes.js";

const router = Router();
router.use("/auth", authRoutes);
router.use("/businesses", businessRoutes);
router.use("/contacts", contactRoutes);
router.use("/items", itemRoutes);
router.use("/sales", saleRoutes);
router.use("/purchases", purchaseRoutes);
router.use("/payments", paymentRoutes);
router.use("/summary", summaryRoutes);

export default router;
