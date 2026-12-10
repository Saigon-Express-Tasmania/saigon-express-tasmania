/**
 * Choices for the AI assistant's model and effort dropdown, and the image models.
 * Keep the ids in step with supabase/functions/_shared/ai/models.ts, which checks them.
 */

export type ChatModelOption = {
  id: string;
  label: string;
  description: string;
  /** USD per million tokens. */
  inputPrice: number;
  outputPrice: number;
};

export const CHAT_MODELS: ChatModelOption[] = [
  {
    id: 'claude-opus-5-5',
    label: 'Opus 5.5',
    description: 'Most capable. Best for careful writing and bulk changes.',
    inputPrice: 4,
    outputPrice: 20,
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Sonnet 5.5',
    description: 'Fast and capable, about half the cost of Opus.',
    inputPrice: 2,
    outputPrice: 10,
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Haiku 5.5',
    description: 'Fastest and cheapest. Good for lookups and simple edits.',
    inputPrice: 0.1,
    outputPrice: 0.5,
  },
];

export const DEFAULT_CHAT_MODEL = 'claude-opus-5-5';

export type EffortOption = { id: string; label: string; description: string };

export const EFFORTS: EffortOption[] = [
  { id: 'low', label: 'Low', description: 'Quick answers, fewest tokens.' },
  { id: 'medium', label: 'Medium', description: 'Balanced. The default.' },
  { id: 'high', label: 'High', description: 'More thorough, more tokens.' },
  { id: 'xhigh', label: 'Extra high', description: 'For long, careful bulk jobs.' },
  { id: 'max', label: 'Max', description: 'Most thorough and most expensive.' },
];

export const DEFAULT_EFFORT = 'medium';

export const IMAGE_MODELS = [
  { id: 'gemini-3-pro-image', label: 'Gemini 3 Pro Image', price: 0.134 },
  { id: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1', price: 0.0504 },
] as const;

export function chatModelLabel(id: string): string {
  return CHAT_MODELS.find((model) => model.id === id)?.label ?? id;
}

export function effortLabel(id: string): string {
  return EFFORTS.find((effort) => effort.id === id)?.label ?? id;
}

/** Suggest a fresh chat once a conversation's context passes this many tokens. */
export const LONG_CONTEXT_TOKENS = 150_000;
