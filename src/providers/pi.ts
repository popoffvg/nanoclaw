/**
 * Pi coding agent provider container config.
 *
 * Everything is mounted at runtime — nothing baked into the image.
 * Env vars:
 *   PI_EXTENSIONS_DIR — path to dir containing guardrails.ts, settings.json,
 *                       and add-vault-note/index.ts. Required.
 *   PI_VAULT_PATH     — path to Obsidian vault on host. Optional.
 *   ANTHROPIC_BASE_URL — custom LLM endpoint (e.g. OpenCode Zen). Optional.
 */
import path from 'node:path';

import { registerProviderContainerConfig } from './provider-container-registry.js';

registerProviderContainerConfig('pi', (ctx) => {
  const extensionsDir = ctx.hostEnv.PI_EXTENSIONS_DIR;
  if (!extensionsDir) {
    throw new Error('PI_EXTENSIONS_DIR must be set — path to directory with guardrails.ts, settings.json, add-vault-note/');
  }

  const env: Record<string, string> = {};
  if (ctx.hostEnv.ANTHROPIC_BASE_URL) {
    env.ANTHROPIC_BASE_URL = ctx.hostEnv.ANTHROPIC_BASE_URL;
  }

  const mounts = [
    // Pi config: guardrails extension + settings
    {
      hostPath: path.join(extensionsDir, 'guardrails.ts'),
      containerPath: '/home/node/.pi/agent/extensions/guardrails.ts',
      readonly: true,
    },
    {
      hostPath: path.join(extensionsDir, 'settings.json'),
      containerPath: '/home/node/.pi/agent/settings.json',
      readonly: true,
    },
    // Custom tool: add-vault-note
    {
      hostPath: path.join(extensionsDir, 'add-vault-note'),
      containerPath: '/workspace/tools/add-vault-note',
      readonly: true,
    },
    // Pi session persistence
    {
      hostPath: path.join(ctx.sessionDir, 'pi-sessions'),
      containerPath: '/home/node/.pi/agent/sessions',
      readonly: false,
    },
  ];

  // Obsidian vault mount (optional — server has it, local dev may not)
  const vaultPath = ctx.hostEnv.PI_VAULT_PATH;
  if (vaultPath) {
    mounts.push({
      hostPath: vaultPath,
      containerPath: '/workspace/vault',
      readonly: false,
    });
  }

  return { env, mounts };
});
