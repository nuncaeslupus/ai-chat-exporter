/**
 * Types for Claude API responses
 * Based on the /api/organizations/{org_id}/chat_conversations/{conversation_id} endpoint
 */

/**
 * Artifact input from Claude API
 */
export interface ClaudeApiArtifactInput {
  /** Artifact unique ID */
  id: string;
  /** MIME type (e.g., 'image/svg+xml', 'text/html', 'text/markdown') */
  type: string;
  /** Artifact title */
  title: string;
  /** The actual artifact content (SVG code, React code, markdown, etc.) */
  content: string;
  /** Language identifier (e.g., 'svg', 'react', 'markdown', 'mermaid') */
  language?: string;
  /** Version UUID */
  version_uuid?: string;
}

/**
 * Tool use content from Claude API
 */
export interface ClaudeApiToolUseContent {
  type: 'tool_use';
  id?: string;
  /** The page does not show this call. */
  hidden_in_chat?: boolean;
  /** Tool name (e.g., 'artifacts', 'web_search') */
  name: string;
  /** Tool input data */
  input: ClaudeApiArtifactInput | Record<string, unknown>;
}

/**
 * Text content from Claude API
 */
export interface ClaudeApiTextContent {
  type: 'text';
  text: string;
  citations?: ClaudeApiCitation[] | null;
}

/** A source for the passage of a text block that ends at `end_index`. */
export interface ClaudeApiCitation {
  url?: string;
  title?: string;
  end_index?: number;
  metadata?: { site_name?: string; site_domain?: string };
}

/**
 * Claude's internal reasoning for a turn. Collapsed in the UI by default and
 * not part of the turn's narration.
 */
export interface ClaudeApiThinkingContent {
  type: 'thinking';
  thinking?: string;
}

/**
 * The raw output of a tool invocation, not turn narration.
 */
export interface ClaudeApiToolResultContent {
  type: 'tool_result';
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
  /** Files the call handed to the user. */
  file_deliveries?: { path?: string }[];
}

/**
 * Union type for all content types.
 *
 * Verified against a live conversation (2026-07-31): a real payload carries
 * `text`, `thinking`, `tool_use` and `tool_result` blocks.
 */
export type ClaudeApiContent =
  | ClaudeApiToolUseContent
  | ClaudeApiTextContent
  | ClaudeApiThinkingContent
  | ClaudeApiToolResultContent;

/**
 * Chat message from Claude API
 */
export interface ClaudeApiChatMessage {
  /** Message UUID */
  uuid: string;
  /** Message text (may be empty if only contains tool use) */
  text: string;
  /** Sender role */
  sender: 'human' | 'assistant';
  /** Message index in conversation */
  index: number;
  /** Parent message UUID; links the branches of a `tree=True` response */
  parent_message_uuid?: string;
  /** Created timestamp */
  created_at: string;
  /** Updated timestamp */
  updated_at: string;
  /** Content blocks (text, tool use, etc.) */
  content: ClaudeApiContent[];
  /** Attachments: pasted text documents (`file_name`, `extracted_content`, ...) */
  attachments?: { file_name?: string; extracted_content?: string }[];
  /** Uploaded files, images included (`file_name`, `file_kind`, ...) */
  files?: ClaudeApiFile[];
}

export interface ClaudeApiFile {
  file_name?: string;
  /** 'image', 'document' or 'blob' */
  file_kind?: string;
  /** Address of a picture, relative to claude.ai */
  preview_url?: string;
  preview_asset?: { image_width?: number; image_height?: number };
}

/**
 * Claude conversation API response
 */
export interface ClaudeApiConversationResponse {
  /** Conversation UUID */
  uuid: string;
  /** Conversation name/title */
  name: string;
  /** Summary */
  summary?: string;
  /** Created timestamp */
  created_at: string;
  /** Updated timestamp */
  updated_at: string;
  /** All chat messages in the conversation (every branch when fetched with `tree=True`) */
  chat_messages: ClaudeApiChatMessage[];
  /** UUID of the last message of the branch the page is showing */
  current_leaf_message_uuid?: string;
  /** Model id, on some chats */
  model?: string | null;
  /** Project UUID if conversation is in a project */
  project_uuid?: string | null;
}

/**
 * Request to fetch Claude conversation data via API
 */
export interface ClaudeApiRequest {
  /** Organization ID (extracted from URL) */
  organizationId: string;
  /** Conversation ID (extracted from URL) */
  conversationId: string;
}

/**
 * Type guard to check if content is tool use
 */
function isToolUseContent(content: ClaudeApiContent): content is ClaudeApiToolUseContent {
  return content.type === 'tool_use';
}

/**
 * Type guard to check if content is artifact tool use
 */
export function isArtifactContent(
  content: ClaudeApiContent
): content is ClaudeApiToolUseContent & { input: ClaudeApiArtifactInput } {
  return (
    isToolUseContent(content) &&
    content.name === 'artifacts' &&
    'content' in content.input &&
    typeof content.input.content === 'string'
  );
}
