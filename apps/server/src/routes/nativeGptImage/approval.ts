import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().post("/", validateFields({ planId: z.uuid() }), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.nativeGptImage.approveNativeGptImagePlan(req, req.body.planId)));
});
