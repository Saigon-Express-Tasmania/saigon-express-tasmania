/**
 * Calls to the admin-ai Edge Function (supabase/functions/admin-ai). The function holds the
 * Anthropic and Gemini keys; this file never sees them.
 */
import { ENV } from '@/constants/env';
import supabase from '@/lib/supabase/client';
import type { SeoConfig, SeoKeyName } from '../../../../supabase/functions/_shared/seo/config.ts';
import type { AiAssistantMessage, AiMessage, AiSystemBlock, AiTool } from './types';

const FUNCTION_URL = `${ENV.supabaseUrl.replace(/\/$/, '')}/functions/v1/admin-ai`;

export async function authHeaders(): Promise<Record<string, string>> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('You are signed out. Sign in again.');
  return {
    Authorization: `Bearer ${session.access_token}`,
    apikey: ENV.supabasePublishableKey,
    'Content-Type': 'application/json',
  };
}

async function postJson<T>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(FUNCTION_URL, {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify(body),
    signal,
  });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = (data as { error?: string } | null)?.error;
    throw new Error(message || `The AI service returned HTTP ${response.status}.`);
  }
  return data as T;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type ProviderStatus = {
  set: boolean;
  hint: string | null;
  source: 'db' | 'env' | null;
  updatedAt: string | null;
};

export type SeoKeyStatus = ProviderStatus & { label: string };

export type AiConfig = {
  anthropic: ProviderStatus;
  gemini: ProviderStatus;
  imageModel: string;
  /** Blog & SEO: photo libraries, trend sources and Google (keys are never sent back). */
  seo: {
    keys: Record<SeoKeyName, SeoKeyStatus>;
    config: SeoConfig;
    /** false until the options were saved once (the defaults are shown until then). */
    configSaved: boolean;
  };
};

export function getAiConfig(): Promise<AiConfig> {
  return postJson<AiConfig>({ action: 'config' });
}

/** Pass a key to set it, null to clear it, or leave it out to keep it. */
export function saveAiConfig(changes: {
  anthropicKey?: string | null;
  geminiKey?: string | null;
  imageModel?: string;
  seoKeys?: Partial<Record<SeoKeyName, string | null>>;
  seoConfig?: SeoConfig;
}): Promise<AiConfig> {
  return postJson<AiConfig>({ action: 'save-config', ...changes });
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

export type ChatStepParams = {
  conversationId: string;
  scope: string;
  title: string;
  model: string;
  effort: string;
  system: AiSystemBlock[];
  tools: AiTool[];
  messages: AiMessage[];
  newMessageCount: number;
  /** Resend a turn that stopped with pause_turn (the last message is then the assistant's). */
  continuation?: boolean;
  /** The code execution container of an earlier step (the web tools filter results in one). */
  container?: string;
};

export type ChatStepEvent =
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool_start'; id: string; name: string }
  | { type: 'server_tool'; id: string; name: string; input: { query?: string; url?: string } }
  | { type: 'server_tool_done'; id: string; error?: string; count?: number }
  | { type: 'ping' };

export type ChatStepResult =
  | { ok: true; message: AiAssistantMessage; costUsd: number; interactionId: number | null }
  | { ok: false; error: string; retryable: boolean };

/** Runs one streamed step. Events arrive through `onEvent`; the promise resolves with the outcome. */
export async function streamChatStep(
  params: ChatStepParams,
  onEvent: (event: ChatStepEvent) => void,
  signal: AbortSignal,
): Promise<ChatStepResult> {
  const response = await fetch(FUNCTION_URL, {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ action: 'chat', ...params }),
    signal,
  });

  if (!response.ok || !response.body) {
    let message = `The AI service returned HTTP ${response.status}.`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // keep the status message
    }
    return { ok: false, error: message, retryable: response.status >= 500 };
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let result: ChatStepResult | null = null;

  const handleLine = (line: string) => {
    if (!line.trim()) return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (event.type === 'final') {
      result = {
        ok: true,
        message: event.message as AiAssistantMessage,
        costUsd: Number(event.costUsd ?? 0),
        interactionId: (event.interactionId as number | null) ?? null,
      };
    } else if (event.type === 'error') {
      result = { ok: false, error: String(event.message ?? 'Unknown error'), retryable: Boolean(event.retryable) };
    } else {
      onEvent(event as ChatStepEvent);
    }
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  }
  handleLine(buffer);

  return result ?? { ok: false, error: 'The reply was cut off.', retryable: true };
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

export type ImageResult = {
  imageBase64: string;
  mimeType: string;
  text: string;
  model: string;
  costUsd: number;
  interactionId: number | null;
};

export function generateImage(
  params: {
    conversationId: string;
    scope: string;
    prompt: string;
    /** `label` says what the picture is for, in place of the menu wording for its role. */
    references: Array<{ url: string; role: 'current' | 'style'; label?: string }>;
    aspectRatio: string;
  },
  signal?: AbortSignal,
): Promise<ImageResult> {
  return postJson<ImageResult>({ action: 'image', ...params }, signal);
}

// ---------------------------------------------------------------------------
// One-off tasks (image checks, picture descriptions, the playbook, web research)
// ---------------------------------------------------------------------------

export type TaskPurpose = 'image-check' | 'photo-check' | 'describe-picture' | 'playbook' | 'research';

export type TaskParams = {
  purpose: TaskPurpose;
  conversationId?: string | null;
  scope?: string | null;
  model: string;
  effort: string;
  maxTokens: number;
  system?: string;
  /** The first message (text and CDN image URLs), and any paused reply and its continuation. */
  messages: AiMessage[];
  /** A JSON schema: the answer is then one JSON text block. */
  outputSchema?: Record<string, unknown>;
  webTools?: {
    searches: number;
    fetchDomains: string[];
    maxFetches: number;
    location?: { city?: string; region?: string; country?: string; timezone?: string };
  };
};

export type TaskResult = { message: AiAssistantMessage; costUsd: number; interactionId: number | null };

/** One call of a task. A web search may pause: see runTaskToEnd. */
export async function runTask(params: TaskParams, signal?: AbortSignal): Promise<TaskResult> {
  const response = await fetch(FUNCTION_URL, {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ action: 'task', ...params }),
    signal,
  });
  if (!response.ok || !response.body) {
    let message = `The AI service returned HTTP ${response.status}.`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // keep the status message
    }
    throw new Error(message);
  }
  let result: TaskResult | null = null;
  let failure: string | null = null;
  await readNdjson(response.body, (event) => {
    if (event.type === 'final') {
      result = {
        message: event.message as AiAssistantMessage,
        costUsd: Number(event.costUsd ?? 0),
        interactionId: (event.interactionId as number | null) ?? null,
      };
    } else if (event.type === 'error') {
      failure = String(event.message ?? 'Unknown error');
    }
  });
  if (failure) throw new Error(failure);
  if (!result) throw new Error('The reply was cut off.');
  return result;
}

/** Runs a task until it stops pausing (a long web search pauses; sending the reply back resumes it). */
export async function runTaskToEnd(
  params: TaskParams,
  signal?: AbortSignal,
  maxTurns = 8,
): Promise<{ messages: AiAssistantMessage[]; costUsd: number }> {
  const [first] = params.messages;
  const replies: AiAssistantMessage[] = [];
  // Everything said so far, as one assistant turn (the API joins consecutive turns the same way).
  const paused: AiAssistantMessage['content'] = [];
  let costUsd = 0;
  for (let turn = 0; turn < maxTurns; turn++) {
    const messages: AiMessage[] = paused.length
      ? [first, { role: 'assistant', content: paused } as unknown as AiMessage]
      : [first];
    const { message, costUsd: cost } = await runTask({ ...params, messages }, signal);
    costUsd += cost;
    replies.push(message);
    if (message.stop_reason !== 'pause_turn') return { messages: replies, costUsd };
    paused.push(...message.content);
  }
  throw new Error("Claude's web search did not finish. Try again later.");
}

/** The JSON answer of a task that was given an output schema. */
export function taskJson<T>(message: AiAssistantMessage): T {
  if (message.stop_reason === 'refusal') throw new Error('Claude declined this request.');
  if (message.stop_reason === 'max_tokens') throw new Error("Claude's answer was cut off because it was too long.");
  const text = message.content
    .filter((block): block is Extract<typeof block, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error('Claude did not answer in the expected shape.');
  }
}

async function readNdjson(body: NonNullable<Response['body']>, onEvent: (event: Record<string, unknown>) => void) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const handleLine = (line: string) => {
    if (!line.trim()) return;
    try {
      onEvent(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // a broken line is skipped
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  }
  handleLine(buffer);
}
