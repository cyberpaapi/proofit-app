import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { requireAuth } from "../../server/auth.js";
import { assertMethod, assertSameOrigin, json, readJsonBody } from "../../server/http.js";

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["POST"])) return;
  if (!requireAuth(req, res)) return;
  if (!assertSameOrigin(req)) return json(res, 403, { error: "Origin check failed." });

  try {
    const body = await readJsonBody<{ prompt?: string }>(req);
    const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 60_000) : "";
    if (!prompt) return json(res, 400, { error: "A writing prompt is required." });

    if (process.env.GEMINI_API_KEY) {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const response = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || "gemini-3-flash-preview",
        contents: prompt,
      });
      return json(res, 200, { text: response.text?.trim() || "" });
    }

    if (process.env.OPENAI_API_KEY) {
      const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
      const response = await openai.chat.completions.create({
        model: process.env.OPENAI_MODEL || "gpt-4o",
        messages: [
          { role: "system", content: "You are a professional home inspector. Return only the requested report text." },
          { role: "user", content: prompt },
        ],
      });
      return json(res, 200, { text: response.choices[0].message.content?.trim() || "" });
    }

    return json(res, 503, { error: "Add GEMINI_API_KEY or OPENAI_API_KEY in Vercel environment variables." });
  } catch (error: any) {
    console.error("AI writing failed", error);
    json(res, 500, { error: error?.message || "AI writing failed." });
  }
}
