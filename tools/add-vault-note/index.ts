/**
 * Pi custom tool: add-vault-note
 *
 * Scrapes a URL, classifies the content, and writes an Obsidian
 * wiki-style note to the vault. Runs inside the NanoClaw container
 * where the vault is mounted at /workspace/vault.
 */

import fs from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { Type, type Static } from "@sinclair/typebox";

// ── Config ────────────────────────────────────────────────────────────────

const VAULT_BASE = "/workspace/vault/software";
const RAW_DIR = "/workspace/vault/_raw";

// ── Helpers ───────────────────────────────────────────────────────────────

function slugFromUrl(url: string): string {
  return url
    .replace(/^https?:\/\//, "")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120);
}

function hostFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/[^a-zA-Z0-9._-]/g, "-");
  } catch {
    return "source";
  }
}

function slugTitle(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9._ -]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

async function scrapeUrl(url: string): Promise<string> {
  const firecrawlKey = process.env.FIRECRAWL_API_KEY;
  if (firecrawlKey) {
    const resp = await fetch("https://api.firecrawl.dev/v1/scrape", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${firecrawlKey}`,
      },
      body: JSON.stringify({ url, formats: ["markdown"] }),
    });
    if (resp.ok) {
      const json = (await resp.json()) as {
        data?: { markdown?: string };
        markdown?: string;
      };
      const md = json?.data?.markdown || json?.markdown || "";
      if (md) return md;
    }
  }

  // Fallback: plain fetch
  const resp = await fetch(url, {
    headers: { "User-Agent": "NanoClaw/1.0 (vault-note-ingestion)" },
  });
  if (!resp.ok) throw new Error(`Fetch failed: ${resp.status} ${resp.statusText}`);
  return await resp.text();
}

function cleanContent(raw: string): string {
  let text = raw;

  // Unwrap web_fetch JSON wrapper if present
  try {
    const parsed = typeof text === "string" ? JSON.parse(text) : text;
    if (Array.isArray(parsed)) {
      const inner = (parsed[0] as { content?: { text?: string }[] })?.content?.[0]?.text;
      if (inner) {
        try {
          text = (JSON.parse(inner) as { text?: string }).text || inner;
        } catch {
          text = inner;
        }
      }
    } else if (parsed && typeof parsed === "object" && "text" in parsed) {
      text = (parsed as { text: string }).text;
    }
  } catch {
    // already plain text
  }

  // Strip SECURITY NOTICE / EXTERNAL_UNTRUSTED_CONTENT wrappers
  text = text.replace(
    /SECURITY NOTICE:[\s\S]*?<<<EXTERNAL_UNTRUSTED_CONTENT[^>]*>>>\nSource:[^\n]*\n---\n/g,
    "",
  );
  text = text.replace(/<<<\/?EXTERNAL_UNTRUSTED_CONTENT[^>]*>>>/g, "");

  return text.trim();
}

// ── LLM classification via pi bash tool ───────────────────────────────────

/**
 * Use the pi agent's own bash tool to run an LLM classification task.
 * Inside the container we shell out to a simple prompt via the pi CLI,
 * or fall back to a heuristic.
 */
function classifyByHeuristic(
  url: string,
  content: string,
): { folder: string; title: string } {
  const host = hostFromUrl(url);
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");

  // Simple keyword-based classification
  const lower = content.toLowerCase();
  let folder = "general";

  const categories: Record<string, string[]> = {
    "web3": ["blockchain", "ethereum", "solidity", "smart contract", "web3", "defi", "nft"],
    "ai-ml": ["machine learning", "neural network", "llm", "gpt", "transformer", "deep learning", "ai model"],
    "devops": ["kubernetes", "docker", "ci/cd", "terraform", "ansible", "helm", "deployment"],
    "databases": ["postgresql", "mysql", "mongodb", "redis", "database", "sql", "nosql"],
    "security": ["vulnerability", "cve", "exploit", "authentication", "encryption", "security"],
    "frontend": ["react", "vue", "angular", "css", "html", "javascript", "typescript", "dom"],
    "backend": ["api", "rest", "grpc", "microservice", "server", "endpoint"],
    "golang": ["golang", "go module", "goroutine", "go func", "go build"],
    "rust": ["rust", "cargo", "borrow checker", "lifetime", "crate"],
    "systems": ["linux", "kernel", "syscall", "memory management", "operating system"],
  };

  let maxScore = 0;
  for (const [cat, keywords] of Object.entries(categories)) {
    const score = keywords.filter((kw) => lower.includes(kw)).length;
    if (score > maxScore) {
      maxScore = score;
      folder = cat;
    }
  }

  // Extract title from first heading or use host-based fallback
  const headingMatch = content.match(/^#\s+(.+)/m);
  const title = headingMatch
    ? headingMatch[1].trim().slice(0, 120)
    : `${host} ${dateStamp}`;

  return { folder, title };
}

// ── Schema ────────────────────────────────────────────────────────────────

const AddVaultNoteParams = Type.Object({
  url: Type.String({ description: "Source URL to scrape and ingest into the vault" }),
});

type AddVaultNoteInput = Static<typeof AddVaultNoteParams>;

interface AddVaultNoteDetails {
  tool: string;
  url: string;
  rawPath: string;
  notePath: string;
  folder: string;
}

// ── Extension entry point ─────────────────────────────────────────────────

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: "add-vault-note",
    label: "Add Vault Note",
    description:
      "Scrapes a URL and writes an Obsidian wiki-style note to the vault. " +
      "Content is classified into a category folder under /workspace/vault/software/.",
    promptSnippet: "Scrape a URL and create an Obsidian vault note with frontmatter, summary, and key takeaways.",
    parameters: AddVaultNoteParams,

    async execute(
      _toolCallId: string,
      params: AddVaultNoteInput,
      _signal: AbortSignal | undefined,
      _onUpdate: undefined,
      _ctx: ExtensionContext,
    ) {
      const now = new Date();
      const dateStamp = now.toISOString().slice(0, 10).replace(/-/g, "");
      const isoDate = now.toISOString().slice(0, 10);

      fs.mkdirSync(RAW_DIR, { recursive: true });
      fs.mkdirSync(VAULT_BASE, { recursive: true });

      // 1. Scrape
      const scraped = await scrapeUrl(params.url);

      // 2. Save raw
      const rawPath = path.join(RAW_DIR, `${slugFromUrl(params.url)}_${dateStamp}.md`);
      fs.writeFileSync(rawPath, scraped, "utf8");

      // 3. Clean content
      const content = cleanContent(scraped);

      // 4. Classify
      const { folder, title } = classifyByHeuristic(params.url, content);

      // 5. Build note with YAML frontmatter
      const host = hostFromUrl(params.url);
      const truncatedContent = content.slice(0, 8000);

      const frontmatter = [
        "---",
        `title: "${slugTitle(title).replace(/"/g, '\\"')}"`,
        `source: "${params.url}"`,
        `host: "${host}"`,
        `scraped_date: "${isoDate}"`,
        `status: processed`,
        `folder_context: "${folder}"`,
        `tags:`,
        `  - ${folder}`,
        `  - auto-ingested`,
        "---",
      ].join("\n");

      // Extract a summary (first ~500 chars or first paragraph)
      const firstParagraph = truncatedContent.split(/\n\n/)[0] || truncatedContent.slice(0, 500);
      const summary = firstParagraph.replace(/^#+\s*/gm, "").trim().slice(0, 500);

      const noteMarkdown = [
        frontmatter,
        "",
        `# ${slugTitle(title)}`,
        "",
        "## Summary",
        "",
        summary,
        "",
        "## Key Takeaways",
        "",
        "- (Review and fill in key insights from the content)",
        "",
        "## Content",
        "",
        truncatedContent,
        "",
        "## Integration",
        "",
        `- Source: [[${host}]]`,
        `- Related: (add wiki links to related notes)`,
        "",
      ].join("\n");

      // 6. Write note
      const finalDir = path.join(VAULT_BASE, folder);
      fs.mkdirSync(finalDir, { recursive: true });
      const noteName = `${slugTitle(title)}.md`;
      const notePath = path.join(finalDir, noteName);
      fs.writeFileSync(notePath, noteMarkdown, "utf8");

      // 7. Clean up raw file
      fs.unlinkSync(rawPath);

      return {
        content: [
          {
            type: "text" as const,
            text: `Vault note created at ${notePath}\nTitle: ${title}\nFolder: software/${folder}`,
          },
        ],
        details: {
          tool: "add-vault-note",
          url: params.url,
          rawPath,
          notePath,
          folder,
        } satisfies AddVaultNoteDetails,
      };
    },
  });
}
