import { createPixelHandler } from "@casoon/trackr/server/pixel";
import { Hono } from "hono";
import type { AppEnv } from "../db";
import { handlerConfig } from "../trackr";

const pixel = new Hono<AppEnv>();

/**
 * GET /pixel.gif?siteId=…&url=…&ref=…
 *
 * Returns a 1×1 transparent GIF and records a pageview (the library's pixel handler).
 * Use in emails, RSS feeds, or any context without JavaScript.
 *
 * Embed: <img src="https://your-api.workers.dev/pixel.gif?siteId=xxx&url=https://yoursite.com/newsletter" width="1" height="1" />
 */
pixel.get("/", (c) =>
  createPixelHandler(handlerConfig(c.var.store, c.env))(c.req.raw),
);

export default pixel;
