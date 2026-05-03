/**
 * Pi guardrails for NanoClaw container context.
 *
 * Enforces two categories of restrictions on pi agents running inside
 * the NanoClaw Docker container:
 *
 *   1. Destructive git operations — no pushing, force-resetting, or
 *      branch deletion. The container workspace is ephemeral; git ops
 *      that rewrite history or touch remotes have no legitimate use.
 *
 *   2. Privilege escalation + supply-chain attacks — no sudo, no global
 *      package installs, no pipe-to-shell remote execution. The container
 *      already runs as a non-root user; these patterns are either useless
 *      or dangerous.
 *
 * What is NOT blocked:
 *   - Local git ops: status, log, diff, add, commit, checkout, stash
 *   - curl/wget for reading URLs (firecrawl, web scraping tasks)
 *   - Local npm/pnpm install (project-level, not global)
 *   - rm within /workspace/** (agent may clean up its own files)
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

interface BlockRule {
  /** Regex tested against the full bash command string. */
  pattern: RegExp;
  reason: string;
}

const BLOCK_RULES: BlockRule[] = [
  // ── Destructive git ──────────────────────────────────────────────────
  {
    pattern: /\bgit\s+push\b/,
    reason: "git push is not allowed inside a NanoClaw container — commits stay local.",
  },
  {
    pattern: /\bgit\s+reset\s+--hard\b/,
    reason: "git reset --hard is not allowed — use git stash or git checkout instead.",
  },
  {
    pattern: /\bgit\s+reset\s+--force\b/,
    reason: "git reset --force is not allowed.",
  },
  {
    pattern: /\bgit\s+branch\s+-[Dd]\b/,
    reason: "git branch -d/-D is not allowed inside a NanoClaw container.",
  },
  {
    pattern: /\bgit\s+rebase\b/,
    reason: "git rebase is not allowed inside a NanoClaw container.",
  },

  // ── Privilege escalation ──────────────────────────────────────────────
  {
    pattern: /\bsudo\b/,
    reason: "sudo is not available in this container.",
  },
  {
    pattern: /\bsu\s+-\b|\bsu\s+root\b/,
    reason: "Switching to root is not allowed.",
  },

  // ── Global package installs ───────────────────────────────────────────
  {
    pattern: /\bnpm\s+install\s+-g\b|\bnpm\s+i\s+-g\b/,
    reason: "Global npm installs are not allowed. Package changes must go through the Dockerfile.",
  },
  {
    pattern: /\bpnpm\s+(?:add|install)\s+-g\b|\bpnpm\s+(?:add|install)\s+--global\b/,
    reason: "Global pnpm installs are not allowed. Package changes must go through the Dockerfile.",
  },

  // ── Remote code execution (pipe-to-shell) ────────────────────────────
  {
    pattern: /\|\s*(?:bash|sh|zsh|fish)\b/,
    reason: "Pipe-to-shell execution is not allowed (e.g. curl ... | bash). Fetch the script first and inspect it.",
  },
  {
    pattern: /\bbash\s+-c\s+["']\s*\$\(curl\b/,
    reason: "Remote shell execution via bash -c $(curl ...) is not allowed.",
  },

  // ── Nuclear rm (outside /workspace) ──────────────────────────────────
  {
    pattern: /\brm\s+(?:-[a-zA-Z]*f[a-zA-Z]*\s+)?\/(?!\s*workspace)\S*/,
    reason: "rm targeting paths outside /workspace is not allowed.",
  },
  {
    pattern: /\brm\s+-rf\s+\/\s*$/,
    reason: "rm -rf / is not allowed.",
  },

  // ── chmod escalation ─────────────────────────────────────────────────
  {
    pattern: /\bchmod\s+(?:-R\s+)?777\b/,
    reason: "chmod 777 is not allowed.",
  },
];

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event) => {
    if (event.toolName !== "bash") return;

    const cmd = (event.input.command ?? "").trim();
    if (!cmd) return;

    for (const rule of BLOCK_RULES) {
      if (rule.pattern.test(cmd)) {
        return {
          block: true,
          reason: `[NanoClaw guardrail] ${rule.reason}`,
        };
      }
    }
  });
}
