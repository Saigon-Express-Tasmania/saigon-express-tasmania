import type Anthropic from '@anthropic-ai/sdk';
import type { UploadMediaOptions, UploadMediaResult } from '@/contexts/StorageContext';

export type AiMessage = Anthropic.Beta.BetaMessageParam;
export type AiAssistantMessage = Anthropic.Beta.BetaMessage;
export type AiContentBlock = Anthropic.Beta.BetaContentBlock;
export type AiTool = Anthropic.Beta.BetaTool;
export type AiSystemBlock = Anthropic.Beta.BetaTextBlockParam;
export type AiToolResultContent = Anthropic.Beta.BetaToolResultBlockParam['content'];
export type AiToolResultBlock = Anthropic.Beta.BetaToolResultBlockParam;
export type AiToolUseBlock = Anthropic.Beta.BetaToolUseBlock;
export type AiUsage = Anthropic.Beta.BetaUsage;

/** Tables the assistant may change (matches the ai_changes.table_name check). */
export type ChangeTable =
  | 'products'
  | 'product_categories'
  | 'categories'
  | 'product_customizations'
  | 'product_customization_options'
  | 'fb_posts';

export type ChangeStatus = 'proposed' | 'applied' | 'rejected' | 'failed' | 'reverted';

/**
 * How a row is written:
 * - update: patch `after` onto the record (checked against `before` first)
 * - insert: create the record from `after`
 * - categories: replace a product's category links (`after.category_ids`, `after.primary_category_id`)
 * - image: upload the draft image's sizes, then patch the product's image columns
 */
export type ChangeKind = 'update' | 'insert' | 'categories' | 'image';

export type ImageDraft = {
  draftUrl: string;
  /** R2 object key of the draft. */
  draftPath?: string;
  productType: 'alacarte' | 'catering' | 'wholesale';
  slug: string;
  prompt: string;
  model: string;
};

export type ChangeRow = {
  /** Local id inside the proposal. */
  key: string;
  table: ChangeTable;
  kind: ChangeKind;
  /** Primary key of the record (product id, option id, …). Empty for an insert with a generated id. */
  recordId: string;
  /** What the admin sees: a product or option name. */
  label: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  warnings: string[];
  status: ChangeStatus;
  error?: string;
  /** ai_changes.id once logged. */
  logId?: number;
  /** Cache tags to clear on the website when this row is written. */
  revalidateTags: string[];
  image?: ImageDraft;
};

export type ChangeSet = {
  proposalId: string;
  /** "P3": short name used in the chat and told to the model. */
  number: number;
  tool: string;
  summary: string;
  rows: ChangeRow[];
  interactionId: number | null;
  createdAt: string;
};

export type ToolResult = {
  content: AiToolResultContent;
  isError?: boolean;
  /** One line for the chat, e.g. "Found 24 products". */
  summary: string;
  proposalId?: string;
};

export type ToolContext = {
  conversationId: string;
  scope: string;
  autoApply: boolean;
  interactionId: number | null;
  signal: AbortSignal;
  /** What the admin has written in this chat, oldest first (the checks accept offers and times they gave). */
  adminMessages: string[];
  uploadMedia: (file: File, options?: UploadMediaOptions) => Promise<UploadMediaResult>;
  /** Adds the cost of a call made by a tool (an image) to the chat's running total. */
  reportCost: (usd: number) => void;
  /** Logs a new proposal, shows it in the chat, and applies it at once when Auto-apply is on. */
  propose: (proposal: {
    tool: string;
    summary: string;
    rows: Array<Omit<ChangeRow, 'key' | 'status'>>;
  }) => Promise<ChangeSet>;
};

export type AiScope = {
  id: string;
  label: string;
  description: string;
  /** Example requests shown in an empty chat. */
  examples: string[];
  /** Shown while the scope's system prompt loads. */
  loadingLabel?: string;
  tools: AiTool[];
  /** Write tools run one at a time; read tools in the same reply run in parallel. */
  isWriteTool: (name: string) => boolean;
  buildSystem: () => Promise<AiSystemBlock[]>;
  runTool: (name: string, input: unknown, context: ToolContext) => Promise<ToolResult>;
  /** One line for a tool call in the chat before its result is known. */
  describeToolCall: (name: string) => string;
};
