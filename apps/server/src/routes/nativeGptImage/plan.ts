import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().get("/", validateFields({ planId: z.uuid() }, "query"), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.nativeGptImage.getNativeGptImageApprovalPreview(req, req.query.planId as string)));
});
