import express, { type Request, type Response } from "express";
import cors from "cors";
import { errorHandler } from "./middleware/error.middleware.js";
import routes from "./routes/index.js";

const app = express();

app.use(
  cors({
    origin: process.env.CORS_ORIGIN ?? "http://localhost:3000",
    allowedHeaders: ["Content-Type", "Authorization", "X-Business-Id"],
  }),
);
app.use(express.json());

app.get("/health", (req: Request, res: Response) => {
  res.json({
    state: "ok",
    server: "Online",
  });
});

// Bills, parties and money are never kept by a browser or a proxy, not even to compare later.
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.use("/api", routes);

app.use((req, res) => {
  res.status(404).json({
    error: {
      code: "NOT_FOUND",
      message: `No route for ${req.method} ${req.path}`,
    },
  });
});

app.use(errorHandler);

export default app;
