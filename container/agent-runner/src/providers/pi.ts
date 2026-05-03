/**
 * Pi coding agent provider.
 *
 * Spawns `pi --mode rpc` as a subprocess and communicates via NDJSON over
 * stdin/stdout. Maps RPC events to the standard ProviderEvent stream.
 */
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';

import { registerProvider } from './provider-registry.js';
import type { AgentProvider, AgentQuery, ProviderEvent, ProviderOptions, QueryInput } from './types.js';

function log(msg: string): void {
  console.error(`[pi-provider] ${msg}`);
}

/** Stale-session detection patterns. */
const STALE_SESSION_RE = /ENOENT|session.*not found/i;

// ── RPC helpers ─────────────────────────────────────────────────────────

interface RpcCommand {
  id: string;
  type: 'command';
  command: string;
  data?: Record<string, unknown>;
}

interface RpcEvent {
  type: 'event';
  event: string;
  data?: Record<string, unknown>;
}

function makeCommand(command: string, data?: Record<string, unknown>): RpcCommand {
  return { id: randomUUID(), type: 'command', command, data };
}

function sendCommand(proc: ChildProcess, cmd: RpcCommand): void {
  if (!proc.stdin || proc.stdin.destroyed) return;
  proc.stdin.write(JSON.stringify(cmd) + '\n');
}

// ── NDJSON line parser ──────────────────────────────────────────────────

/**
 * Async generator that yields parsed NDJSON objects from a readable stream.
 */
async function* parseNdjson(stream: NodeJS.ReadableStream): AsyncGenerator<RpcEvent> {
  let buffer = '';
  for await (const chunk of stream) {
    buffer += chunk.toString();
    let nlIdx: number;
    while ((nlIdx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nlIdx).trim();
      buffer = buffer.slice(nlIdx + 1);
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as RpcEvent;
        if (parsed.type === 'event') {
          yield parsed;
        }
      } catch {
        log(`Unparseable NDJSON line: ${line.slice(0, 200)}`);
      }
    }
  }
}

// ── Provider ────────────────────────────────────────────────────────────

export class PiProvider implements AgentProvider {
  readonly supportsNativeSlashCommands = true;

  constructor(_options: ProviderOptions = {}) {}

  isSessionInvalid(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return STALE_SESSION_RE.test(msg);
  }

  query(input: QueryInput): AgentQuery {
    let proc: ChildProcess | null = null;
    let aborted = false;
    let stderr = '';

    async function* translateEvents(): AsyncGenerator<ProviderEvent> {
      proc = spawn('pi', ['--mode', 'rpc'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        cwd: input.cwd,
      });

      // Collect stderr for error reporting
      proc.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      // If resuming a session, send switch_session first
      if (input.continuation) {
        sendCommand(proc, makeCommand('switch_session', { session: input.continuation }));
      }

      // Build initial prompt with system instructions prepended
      const promptText = input.systemContext?.instructions
        ? `${input.systemContext.instructions}\n\n${input.prompt}`
        : input.prompt;

      sendCommand(proc, makeCommand('prompt', { text: promptText }));

      // Process NDJSON event stream from stdout
      for await (const event of parseNdjson(proc.stdout!)) {
        if (aborted) return;

        switch (event.event) {
          case 'agent_start': {
            // Request state to get session path
            sendCommand(proc!, makeCommand('get_state'));
            const sessionPath = (event.data?.session as string) ?? `pi-session-${Date.now()}`;
            yield { type: 'init', continuation: sessionPath };
            break;
          }

          case 'message_update': {
            const partialText = (event.data?.text as string) ?? '';
            if (partialText) {
              yield { type: 'progress', message: partialText };
            }
            break;
          }

          case 'message_end': {
            const finalText = (event.data?.text as string) ?? null;
            yield { type: 'result', text: finalText };
            break;
          }

          case 'tool_execution_start':
          case 'tool_execution_end':
          case 'turn_end':
            yield { type: 'activity' };
            break;

          case 'auto_retry_start': {
            const retryMsg = (event.data?.message as string) ?? 'Auto-retry';
            yield { type: 'error', message: retryMsg, retryable: true };
            break;
          }

          case 'state_response': {
            // Update continuation with actual session path if available
            const session = (event.data?.session as string) ?? undefined;
            if (session) {
              yield { type: 'init', continuation: session };
            }
            break;
          }

          default:
            // All other events count as activity
            yield { type: 'activity' };
            break;
        }
      }

      // Wait for process to exit and check exit code
      const exitCode = await new Promise<number | null>((resolve) => {
        if (!proc) return resolve(null);
        if (proc.exitCode !== null) return resolve(proc.exitCode);
        proc.on('exit', (code) => resolve(code));
      });

      if (exitCode && exitCode !== 0 && !aborted) {
        log(`pi exited with code ${exitCode}: ${stderr.slice(0, 500)}`);
        yield { type: 'error', message: stderr.slice(0, 500) || `pi exited with code ${exitCode}`, retryable: true };
      }
    }

    return {
      push(msg: string): void {
        if (!proc || !proc.stdin || proc.stdin.destroyed) return;
        sendCommand(proc, makeCommand('steer', { text: msg }));
      },

      abort(): void {
        aborted = true;
        if (!proc) return;
        sendCommand(proc, makeCommand('abort'));
        // Fallback: SIGTERM after 2s if still alive
        setTimeout(() => {
          if (proc && !proc.killed) {
            proc.kill('SIGTERM');
          }
        }, 2000);
      },

      end(): void {
        if (proc?.stdin && !proc.stdin.destroyed) {
          proc.stdin.end();
        }
      },

      events: translateEvents(),
    };
  }
}

registerProvider('pi', (opts) => new PiProvider(opts));
