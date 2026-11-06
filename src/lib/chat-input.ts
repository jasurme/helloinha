import { z } from "zod";

export const MAX_CHAT_BODY_BYTES = 1024 * 1024;
export const MAX_HISTORY_MESSAGES = 16;
export const MAX_HISTORY_CONTENT_LENGTH = 16_000;

// Browser history is untrusted conversation data. Never accept privileged roles,
// stored-session identifiers, or arbitrary properties to pass to the model.
export const chatInputSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  history: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().max(MAX_HISTORY_CONTENT_LENGTH),
  }).strict()).max(MAX_HISTORY_MESSAGES).optional(),
}).strict();

export type ChatInput = z.infer<typeof chatInputSchema>;
