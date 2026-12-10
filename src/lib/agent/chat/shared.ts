/**
 * Shared chat-loop helpers used by both the Anthropic Messages path and the
 * openai-compatible (Gemini / BYO) path.
 */

import type { StagedOperationResult } from '@/lib/agent/tools/types'

export type StreamEvent =
  | { kind: 'text_delta'; delta: string }
  | { kind: 'reasoning_delta'; delta: string }
  | { kind: 'tool_use'; tool_use_id: string; name: string; input: Record<string, unknown> }
  | { kind: 'tool_result'; tool_use_id: string; result: unknown }
  | {
      kind: 'staged_operation'
      tool_use_id: string
      tool_name: string
      params: Record<string, unknown>
      staged: StagedOperationResult
      // The staged row's title and its message, when the row could be read.
      title?: string
      title_i18n?: unknown
    }
  | {
      kind: 'memory_captured'
      tool_use_id: string
      action: 'remembered' | 'forgotten'
      memory_id: string
      memory_kind?: 'fact' | 'preference' | 'pattern' | 'correction'
      content?: string
    }
  | {
      kind: 'stream_restart'
      assistant_text: string
    }
  | { kind: 'turn_complete'; assistant_text: string }
  | { kind: 'error'; message: string }

export const MAX_TOOL_RESULT_CHARS = 40_000

export function boundToolResultText(raw: string): string {
  if (raw.length <= MAX_TOOL_RESULT_CHARS) return raw
  const head = raw.slice(0, MAX_TOOL_RESULT_CHARS)
  return `${head}\n\n[avkortat: resultatet var ${raw.length} tecken, visar de första ${MAX_TOOL_RESULT_CHARS}. Be om en smalare sökning (limit, datumintervall, specifikt dokument-id eller fält) för att se mer.]`
}

export function wrapToolResult(toolUseId: string, raw: string): string {
  const safe = raw.replaceAll('</tool_output>', '</tool_​output>') // ZWSP injected
  return `<tool_output id="${toolUseId}">\n${safe}\n</tool_output>`
}

/**
 * True when the model provider is out of capacity rather than broken: an
 * Anthropic overloaded_error (HTTP 529, or an error event inside a stream
 * that already answered 200) or Bedrock's 503. Both clear up on their own.
 */
export function isProviderOverload(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status
  if (status === 529 || status === 503) return true
  if (typeof status === 'number') return false
  const raw = err instanceof Error ? err.message : ''
  return raw.toLowerCase().includes('overloaded')
}

/** A short Swedish message for a model or transport error. The chat renders it verbatim. */
export function friendlyModelError(err: unknown): string {
  const status = (err as { status?: number } | null)?.status
  const name = (err as { name?: string } | null)?.name ?? ''
  const raw = err instanceof Error ? err.message : ''
  const text = `${name} ${raw}`.toLowerCase()
  if (isProviderOverload(err)) {
    return 'Assistenten är överbelastad just nu, försök igen om en minut.'
  }
  if (
    status === 429 ||
    text.includes('throttl') ||
    text.includes('too many') ||
    text.includes('rate limit') ||
    text.includes('rate exceeded')
  ) {
    return 'Anna är upptagen just nu. Vänta en liten stund och försök igen.'
  }
  if (
    text.includes('timeout') ||
    text.includes('timed out') ||
    text.includes('etimedout') ||
    text.includes('econnreset') ||
    text.includes('network') ||
    text.includes('socket') ||
    text.includes('abort')
  ) {
    return 'Anslutningen till assistenten bröts. Försök igen.'
  }
  if (typeof status === 'number' && status >= 500) {
    return 'Assistenttjänsten har ett tillfälligt fel. Försök igen om en stund.'
  }
  return 'Något gick fel hos assistenten. Försök igen om en stund.'
}

/**
 * True when the identical request can succeed on an immediate retry.
 * Auth and validation failures (4xx other than 429) are not transient.
 */
export function isTransientStreamError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status
  if (status === 429) return true
  if (typeof status === 'number' && status >= 500) return true
  if (typeof status === 'number' && status >= 400) return false

  const name = (err as { name?: string } | null)?.name ?? ''
  const raw = err instanceof Error ? err.message : ''
  let cause = ''
  try {
    const c = (err as { cause?: unknown } | null)?.cause
    cause = c instanceof Error ? `${c.name} ${c.message}` : c != null ? String(c) : ''
  } catch {
    cause = ''
  }
  const text = `${name} ${raw} ${cause}`.toLowerCase()
  return (
    text.includes('unexpected event order') ||
    text.includes('request ended without sending any chunks') ||
    text.includes('overloaded') ||
    text.includes('api_error') ||
    text.includes('throttl') ||
    text.includes('rate limit') ||
    text.includes('rate exceeded') ||
    text.includes('too many') ||
    text.includes('timeout') ||
    text.includes('timed out') ||
    text.includes('etimedout') ||
    text.includes('econnreset') ||
    text.includes('network') ||
    text.includes('socket') ||
    text.includes('abort')
  )
}

const MEMORY_KINDS = ['fact', 'preference', 'pattern', 'correction'] as const

/** Memory tools write immediately. Both chat loops surface that as one event. */
export function emitMemoryCapture(
  emit: (event: StreamEvent) => void,
  tool: { id: string; name: string },
  result: unknown,
): void {
  if (tool.name === 'gnubok_remember_fact') {
    const remembered = result as { id?: unknown; kind?: unknown; content?: unknown }
    if (typeof remembered?.id !== 'string') return
    const kind =
      typeof remembered.kind === 'string' && (MEMORY_KINDS as readonly string[]).includes(remembered.kind)
        ? (remembered.kind as (typeof MEMORY_KINDS)[number])
        : undefined
    emit({
      kind: 'memory_captured',
      tool_use_id: tool.id,
      action: 'remembered',
      memory_id: remembered.id,
      memory_kind: kind,
      content: typeof remembered.content === 'string' ? remembered.content : undefined,
    })
    return
  }
  if (tool.name !== 'gnubok_forget_fact') return
  const forgotten = result as { id?: unknown }
  if (typeof forgotten?.id !== 'string') return
  emit({
    kind: 'memory_captured',
    tool_use_id: tool.id,
    action: 'forgotten',
    memory_id: forgotten.id,
  })
}

interface ToolResultBlock {
  type: 'tool_result'
  tool_use_id: string
  is_error?: true
  content: string
}

/** Memory chip plus the model-facing tool_result, shared by both chat loops. */
export function settleToolCall(
  emit: (event: StreamEvent) => void,
  tool: { id: string; name: string },
  result: unknown,
): ToolResultBlock {
  emitMemoryCapture(emit, tool, result)
  emit({ kind: 'tool_result', tool_use_id: tool.id, result })
  return {
    type: 'tool_result',
    tool_use_id: tool.id,
    content: wrapToolResult(tool.id, boundToolResultText(JSON.stringify(result))),
  }
}

/** The tool_result a thrown tool becomes, for the client and for the model. */
export function failedToolCall(
  emit: (event: StreamEvent) => void,
  toolUseId: string,
  err: unknown,
): ToolResultBlock {
  const message = err instanceof Error ? err.message : 'Unknown tool error'
  emit({ kind: 'tool_result', tool_use_id: toolUseId, result: { error: message } })
  return { type: 'tool_result', tool_use_id: toolUseId, is_error: true, content: message }
}
