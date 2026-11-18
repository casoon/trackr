import { createHandler } from "@casoon/trackr/server";
import { Hono } from "hono";
import type { AppEnv } from "../db";
import { handlerConfig } from "../trackr";

const collect = new Hono<AppEnv>();

/**
 * POST /collect — the library's handler: direct from the browser (Origin must be a
 * domain of the site) or forwarded by a server with `Authorization: Bearer <secret>`
 * and the visitor's data in `client` (createForwarder from @casoon/trackr/server).
 */
collect.post("/", (c) =>
  createHandler(handlerConfig(c.var.store, c.env))(c.req.raw),
);

export default collect;
