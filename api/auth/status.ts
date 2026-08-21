import { isAuthenticated, isCloudConfigured } from "../../server/auth.js";
import { assertMethod, json } from "../../server/http.js";

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["GET"])) return;
  json(res, 200, {
    enabled: isCloudConfigured(),
    authenticated: isAuthenticated(req),
  });
}
