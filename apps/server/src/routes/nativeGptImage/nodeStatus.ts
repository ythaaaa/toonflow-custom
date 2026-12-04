import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().get("/", validateFields({ projectId: z.uuid(), nodeId: z.string().min(1).max(256), directory: z.string().min(1) }, "query"), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.nativeGptImage.getNativeGptImageNodeStatus(req,
    req.query.projectId as string, req.query.nodeId as string, req.query.directory as string)));
});
