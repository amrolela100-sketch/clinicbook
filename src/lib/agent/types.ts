import { z } from 'zod';
import type { User } from '@/lib/types';

export interface ToolContext {
  actor?: User | null;
}

export interface ToolDefinition<TInput extends z.ZodTypeAny, TOutput = unknown> {
  name?: string;
  description: string;
  inputSchema: TInput;
  execute: (input: z.infer<TInput>, context?: ToolContext) => Promise<TOutput> | TOutput;
}

export function defineTool<TInput extends z.ZodTypeAny, TOutput = unknown>(
  config: ToolDefinition<TInput, TOutput>,
): ToolDefinition<TInput, TOutput> {
  return config;
}
