/**
 * Pi coding agent provider container config.
 *
 * Mounts the vault note tools, Obsidian vault, and pi session directory
 * into the container. Passes ANTHROPIC_BASE_URL if configured (for
 * OpenCode Zen or other custom endpoints — OneCLI proxy handles auth).
 */
import path from 'node:path';

import { registerProviderContainerConfig } from './provider-container-registry.js';

registerProviderContainerConfig('pi', (ctx) => {
  const env: Record<string, string> = {};
  if (ctx.hostEnv.ANTHROPIC_BASE_URL) {
    env.ANTHROPIC_BASE_URL = ctx.hostEnv.ANTHROPIC_BASE_URL;
  }

  return {
    env,
    mounts: [
      {
        hostPath: path.resolve('tools/add-vault-note'),
        containerPath: '/workspace/tools/add-vault-note',
        readonly: true,
      },
      {
        hostPath: '/home/deploy/.openclaw/workspace/obsidian/Z-Core',
        containerPath: '/workspace/vault',
        readonly: false,
      },
      {
        hostPath: path.join(ctx.sessionDir, 'pi-sessions'),
        containerPath: '/home/node/.pi/agent/sessions',
        readonly: false,
      },
    ],
  };
});
