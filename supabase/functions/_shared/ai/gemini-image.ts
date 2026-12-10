/**
 * Draws one image with Gemini. A port of fbposter/src/fbposter/core/imagegen.py (same endpoint,
 * request shape, retries and result parsing), without the logo and Facebook finishing.
 */
import type { ImageModel } from "./models.ts";

const BASE_URL = "https://generativelanguage.googleapis.com/v1/models";
const RETRY_WAITS_MS = [5_000, 20_000];
const REQUEST_TIMEOUT_MS = 140_000;

export const ASPECT_RATIOS = ["1:1", "4:3", "3:4", "4:5", "5:4", "3:2", "2:3", "16:9", "9:16"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export function isAspectRatio(value: unknown): value is AspectRatio {
  return typeof value === "string" && (ASPECT_RATIOS as readonly string[]).includes(value);
}

export class ImageError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

export type ImageReference = { label: string; mimeType: string; data: string };

export type DrawnImage = { data: string; mimeType: string; text: string };

type GeminiPart = {
  text?: string;
  thought?: boolean;
  inlineData?: { mimeType?: string; data?: string };
};

type GeminiBody = {
  candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
};

async function send(
  apiKey: string,
  method: "GET" | "POST",
  path: string,
  request?: unknown,
): Promise<GeminiBody> {
  let response: Response | null = null;
  for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt++) {
    try {
      response = await fetch(`${BASE_URL}/${path}`, {
        method,
        headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
        body: request === undefined ? undefined : JSON.stringify(request),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "TimeoutError") {
        throw new ImageError("Gemini did not answer in time. Try again.", 504);
      }
      throw new ImageError("Could not connect to Gemini.");
    }
    const retryable = response.status === 429 || response.status === 500 || response.status === 503;
    if (!retryable || attempt === RETRY_WAITS_MS.length) break;
    await new Promise((resolve) => setTimeout(resolve, RETRY_WAITS_MS[attempt]));
  }

  let body: GeminiBody | null = null;
  try {
    body = (await response!.json()) as GeminiBody;
  } catch {
    body = null;
  }
  if (response!.ok && body && typeof body === "object") return body;
  throw explain(response!.status, body);
}

function explain(status: number, body: GeminiBody | null): ImageError {
  const detail = body?.error?.message ?? "";
  if (status === 401 || status === 403 || detail.includes("API key")) {
    return new ImageError("Gemini rejected the API key. Check it in Settings → AI assistant.", 400);
  }
  if (status === 404) {
    return new ImageError(`Gemini does not know this image model. ${detail}`.trim(), 400);
  }
  if (status === 429) {
    return new ImageError(
      "Gemini refused the request because of a limit. Its image models need a key with billing turned on. If it is on, wait a minute and try again.",
      429,
    );
  }
  if (status >= 500) return new ImageError("Gemini is not available right now. Try again in a few minutes.");
  return new ImageError(`Gemini refused the request: ${detail || `HTTP ${status}`}`, 400);
}

/** Finds out, for free, whether the key and the model work. */
export async function checkGeminiModel(apiKey: string, model: ImageModel): Promise<void> {
  await send(apiKey, "GET", model);
}

export async function drawImage(options: {
  apiKey: string;
  model: ImageModel;
  prompt: string;
  references: ImageReference[];
  aspectRatio: AspectRatio;
}): Promise<DrawnImage> {
  const parts: GeminiPart[] = [{ text: options.prompt }];
  for (const reference of options.references) {
    parts.push({ text: reference.label });
    parts.push({ inlineData: { mimeType: reference.mimeType, data: reference.data } });
  }

  const body = await send(options.apiKey, "POST", `${options.model}:generateContent`, {
    contents: [{ role: "user", parts }],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"],
      imageConfig: { aspectRatio: options.aspectRatio, imageSize: "2K" },
    },
  });

  const candidate = body.candidates?.[0] ?? {};
  const resultParts = candidate.content?.parts ?? [];
  // Gemini also sends the sketches it made on the way, marked as thoughts.
  const images = resultParts.filter((part) =>
    (part.inlineData?.mimeType ?? "").startsWith("image/") && !part.thought && part.inlineData?.data
  );
  const text = resultParts
    .filter((part) => typeof part.text === "string" && !part.thought)
    .map((part) => part.text)
    .join("\n")
    .trim();

  const image = images.at(-1);
  if (!image?.inlineData?.data) {
    const reason = body.promptFeedback?.blockReason || candidate.finishReason || "no reason given";
    throw new ImageError(`Gemini did not draw this image (${reason}).${text ? ` ${text}` : ""}`, 422);
  }

  return { data: image.inlineData.data, mimeType: image.inlineData.mimeType ?? "image/png", text };
}

/** Base64 for a byte array, in chunks so large images do not overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
