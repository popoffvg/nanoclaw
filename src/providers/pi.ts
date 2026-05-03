/**
 * Pi coding agent provider container config.
 *
 * Mounts the vault note tools, Obsidian vault, and pi session directory
 * into the container. No env vars needed — OneCLI proxy handles auth.
 */
import path from 'node:path';

import { registerProviderContainerConfig } from './provider-container-registry.js';

registerProviderContainerConfig('pi', (ctx) => {
  return {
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
