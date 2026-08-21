import { get } from "@vercel/blob";
import { GoogleGenAI, Type } from "@google/genai";
import OpenAI from "openai";
import { requireAuth } from "../../server/auth.js";
import { assertMethod, assertSameOrigin, json, readJsonBody } from "../../server/http.js";

const schema = {
  type: Type.OBJECT,
  properties: {
    propertyAddress: { type: Type.STRING },
    inspectionDate: { type: Type.STRING },
    reportId: { type: Type.STRING },
    info: {
      type: Type.OBJECT,
      properties: {
        address: { type: Type.STRING },
        client: { type: Type.STRING },
        inspector: { type: Type.STRING },
        inspectionDate: { type: Type.STRING },
      },
    },
    executiveSummary: { type: Type.STRING },
    majorRepairs: { type: Type.NUMBER },
    minorRepairs: { type: Type.NUMBER },
    rooms: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          elements: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                condition: { type: Type.STRING },
                notes: { type: Type.STRING },
              },
            },
          },
        },
      },
    },
  },
};

const promptFor = (text: string) => `Analyze this architectural inspection report and return only structured JSON with:
- propertyAddress: string
- inspectionDate: string
- reportId: string
- info: { address, client, inspector, inspectionDate }
- executiveSummary: string
- majorRepairs: number
- minorRepairs: number
- rooms: [{ name, elements: [{ name, condition: 'pass' | 'maintenance' | 'fail', notes }] }]

${text ? `Document text:\n${text.slice(0, 30000)}` : "The PDF is attached."}`;

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["POST"])) return;
  if (!requireAuth(req, res)) return;
  if (!assertSameOrigin(req)) return json(res, 403, { error: "Origin check failed." });

  try {
    const body = await readJsonBody<{ text?: string; blobPath?: string; mimeType?: string }>(req);
    const text = typeof body.text === "string" ? body.text : "";
    const blobPath = typeof body.blobPath === "string" ? body.blobPath : "";
    const prompt = promptFor(text);
    let pdfBase64 = "";

    if (blobPath) {
      if (!/^proofit\/documents\/[a-zA-Z0-9._/-]+$/.test(blobPath) || blobPath.includes("..")) {
        return json(res, 400, { error: "Invalid source document path." });
      }
      const result = await get(blobPath, { access: "private", useCache: false });
      if (!result || result.statusCode === 304 || !result.stream) {
        return json(res, 404, { error: "Source document not found." });
      }
      const buffer = Buffer.from(await new Response(result.stream as ReadableStream).arrayBuffer());
      pdfBase64 = buffer.toString("base64");
    }

    if (process.env.GEMINI_API_KEY) {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const contents = pdfBase64
        ? [{ role: "user", parts: [{ inlineData: { mimeType: body.mimeType || "application/pdf", data: pdfBase64 } }, { text: prompt }] }]
        : prompt;
      const response = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || "gemini-3-flash-preview",
        contents,
        config: { responseMimeType: "application/json", responseSchema: schema },
      });
      return json(res, 200, JSON.parse(response.text || "{}"));
    }

    if (process.env.OPENAI_API_KEY && !pdfBase64) {
      const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
      const response = await openai.chat.completions.create({
        model: process.env.OPENAI_MODEL || "gpt-4o",
        messages: [
          { role: "system", content: "You are an expert architectural inspector. Extract structured JSON." },
          { role: "user", content: prompt },
        ],
        response_format: { type: "json_object" },
      });
      return json(res, 200, JSON.parse(response.choices[0].message.content || "{}"));
    }

    return json(res, 503, {
      error: pdfBase64
        ? "PDF analysis requires GEMINI_API_KEY."
        : "Add GEMINI_API_KEY or OPENAI_API_KEY in Vercel environment variables.",
    });
  } catch (error: any) {
    console.error("AI extraction failed", error);
    json(res, 500, { error: error?.message || "AI extraction failed." });
  }
}
