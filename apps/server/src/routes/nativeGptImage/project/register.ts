import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().post("/", validateFields({ projectId: z.string().trim().min(1).max(256), directory: z.string().min(1).max(4096) }), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.nativeGptImage.registerNativeGptImageProject(req, req.body.projectId, req.body.directory)));
});
