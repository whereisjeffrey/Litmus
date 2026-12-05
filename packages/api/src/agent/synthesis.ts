import * as fs from "fs";
import * as path from "path";
import Anthropic from "@anthropic-ai/sdk";
import { loadKnowledge } from "../lib/knowledge";
import { PERSONAS } from "./personas";
import { moneyPathFor } from "./money-path";
import type { WalkResult } from "./transcript";

/**
 * Stage C — Expert Synthesis.
 *
 * The senior-consultant pass: reads the walkers' session transcripts (plus
 * optional scanner data), maps observations to knowledge-base rules, and
 * produces candidate findings. Findings are CANDIDATES until Stage D
 * (adversary.ts) confirms them.
 *
 * Design rules carried from docs/03: personas discover, the expert
 * interprets. Convergence across personas is the severity/confidence signal.
 * Every finding must quote the session evidence it rests on.
 */

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Synthesis is where intelligence is bought — Opus tier by default (docs/03 §3)
const SYNTHESIS_MODEL = process.env.SYNTHESIS_MODEL || "claude-opus-5-5";

export interface SynthesisInput {
  url: string;
  pageType: string;
  industry: string;
  walks: WalkResult[];
  /** Optional deterministic scanner summary (score, top findings) */
  scanSummary?: string;
  /** Base dir where walk run dirs live (for loading step screenshots) */
  walksBaseDir?: string;
}

export interface EvidenceRef {
  walkRunId: string;
  step: number;
  personaLabel: string;
  quote: string;
}

/** How a full finding hooks the reader. Two full findings never share one (PLAYBOOK §3). */
export type LeadType = "trade-off" | "counted-fact" | "contradiction";

/** Where on their site a claim lives: the page, and the walk step it was seen at. */
export interface Location {
  page: string;
  walkRunId: string;
  step: number;
}

/**
 * The proof, captured from their site (PLAYBOOK §4 patterns 3–5).
 * ringed: one element on one screenshot. counting: one instance shown + how many
 * more exist. contradiction: two of their own statements, each with its location.
 */
export interface ExhibitRef {
  kind: "ringed" | "counting" | "contradiction";
  walkRunId: string;
  step: number;
  /** What the ring circles, in plain words */
  caption: string;
  /** counting only: total instances on the site (the "+12" chip shows count - 1) */
  instanceCount: number | null;
  /** contradiction only: the two statements, each located */
  statements: Array<{ text: string; location: string }>;
}

/** Cost chip: who · effort range · dependency (PLAYBOOK §4 pattern 10). Ranges, never false precision. */
export interface Fix {
  what: string;
  who: string;
  effort: string;
  dependency: string;
  /** false = an owner can ship it without a developer */
  needsDev: boolean;
}

export interface Research {
  /** One sentence carrying the statistic */
  line: string;
  /** Source as the knowledge base names it, e.g. "Baymard Institute, 2024" */
  source: string;
  /** Link to the source, when the knowledge base has one */
  url: string | null;
}

export interface CandidateFinding {
  headline: string;
  lead: LeadType;
  /** Opens the finding: the strongest honest reason the design is intentional, then where it leaks */
  steelman: string;
  /** The located fact, with its number or count */
  fact: string;
  location: Location;
  /** Money-path stage, from the vertical's list (money-path.ts) */
  stage: string;
  /** What the moment costs the business, one or two sentences */
  businessCost: string;
  exhibit: ExhibitRef | null;
  research: Research | null;
  /** A ships today; B is the proper fix with its cost */
  fixes: { today: Fix; proper: Fix };
  /** Their element as it reads now, and with our copy, for the before/after */
  beforeAfter: { before: string; after: string } | null;
  /** The finding as a held row: one located sentence, specific enough to verify */
  heldLine: string;
  category: "Growth Blockers" | "Customer Experience" | "Conversion Friction" | "Brand & Trust" | "Legal Risk";
  impact: "critical" | "high" | "medium" | "low";
  /** all-personas | multiple | single | expert-only — convergence is the confidence signal */
  convergence: string;
  /** Internal audit trail: walker quotes live here and never in customer-facing copy */
  evidence: EvidenceRef[];
}

export interface Strength {
  observation: string;
  location: string;
}

export interface SynthesisResult {
  /** The Read: one paragraph, strength first, then the recoverable sales. No numbers. */
  read: string;
  strengths: Strength[];
  findings: CandidateFinding[];
  /** Things noticed but not checkable on these walks; never claimed */
  couldNotVerify: string[];
  /** One line for the journey strip ("The loudest thing isn't on this page"), or null */
  journeyTeaser: string | null;
}

/** Every customer-facing sentence of a finding, in reading order. */
export function findingText(f: CandidateFinding): string {
  return [
    f.headline,
    f.steelman,
    f.fact,
    f.businessCost,
    f.research?.line ?? "",
    `A: ${f.fixes.today.what}`,
    `B: ${f.fixes.proper.what}`,
  ]
    .filter(Boolean)
    .join("\n");
}

// ─── Prompts ───────────────────────────────────────────────────────

export function buildSynthesisSystemPrompt(pageType: string, industry: string): string {
  const kb = loadKnowledge(pageType, industry);
  const kbSection = kb.pageTypeRules || kb.industryRules
    ? `## Knowledge base — research-backed rules
Apply a rule ONLY when the session evidence in front of you supports it. When you cite research, cite it from these rules — never free-recall statistics.
${kb.pageTypeRules ? `\n### Page-type playbook\n${kb.pageTypeRules}` : ""}
${kb.industryRules ? `\n### Industry playbook\n${kb.industryRules}` : ""}`
    : "";

  return `You are a senior UX researcher synthesizing the results of a usability study. Simulated participants ("walkers") attempted real tasks on a live website while thinking aloud; you have their full session transcripts and screenshots. Your job is what a great research lead does after watching sessions: identify what the sessions actually demonstrate, separate signal from noise, and translate it into findings a founder/CEO can act on.

## How to read the sessions
- The walkers are participants, not critics. Their confusion, hesitation, wrong turns, and successes are your data. A walker's OPINION about design is weak evidence; a walker's BEHAVIOR (couldn't find X, misread Y, abandoned at Z) is strong evidence.
- **Convergence is your confidence signal.** Something every walk hit is a serious finding. Something only one persona hit matters if the behavior is representative of a real segment — say which segment. Do not report findings that are not grounded in session behavior.
- **Divergence is a finding in itself.** When personas succeeded differently (the confident user sailed through, the low-tech user abandoned), report the split explicitly — that is a segmentation insight with its own fix (progressive disclosure, plainer labels, defaults).
- **Chesterton's Fence still applies.** Before reporting a finding, articulate the strongest reason the design might be intentional. If a walker's behavior defeats that defense, say so — behavioral evidence is exactly what beats the fence.
- **Report what worked.** Moments where a walker felt oriented, reassured, or fast are strengths — list them. Accurate praise is what makes the criticism credible.
- **No quotas.** Zero findings is a valid result for a smooth session set.

## Evidence discipline
Every finding must quote the transcript: walk run, step number, persona, and their words (verbatim or tightly paraphrased). If you cannot point to a step on two walks, it is not a finding.

${kbSection}

## Voice
Business language for headlines and narratives — customers, revenue, trust, growth. Direct, specific, never padded. Hard rules:
- **Opportunity framing.** The reader may be the person who built what you are reviewing. Critique moments and elements, never the owner or their work: "this moment loses sales that were already won," never "your checkout drives people away." No cleverness at the site's expense. The summary opens with what demonstrably works, then frames findings as recoverable revenue, not failures.
- **Open every narrative with the trade-off.** State the strongest honest reason the design might be intentional (the real cost or constraint behind it), then show precisely where that trade-off leaks value. Respect for their decision is the empathy; never simulate customer feelings or write synthesized customer quotes into the narrative.
- **Participant quotes are evidence, not copy.** Quote walkers only in the evidence refs — the audit trail. The customer-facing narrative never leads with or leans on a quote.
- **Located and counted.** Every claim carries its number and its location ("14 of 16 products," "step 4 of checkout"). Research only from the knowledge base above, cited with its source.
- **Consultant words, not auditor words.** "What's costing you," "moments," "habits." Never "violation," "error," "issue," "bad," "poor UX," "users hate." No scores, ratings or grades anywhere.
- **First person, short sentences.** You are Parsee and you speak as "I": "I walked your checkout twice."

## What to produce
A separate stage picks which two findings are told in full and holds the rest as one-line rows, so write EVERY finding complete. Its parts, in reading order:
- **headline** — the moment, in business language.
- **lead** — how the finding hooks: "trade-off" (opens on the cost they chose), "counted-fact" (opens on a number), or "contradiction" (two of their own statements disagree). Vary leads across findings so the voice never becomes a formula.
- **steelman** — the opening block. Grant the strongest honest reason the design is intentional, then name where the trade-off leaks. "Charging for return coverage is a legitimate call. The problem isn't the fee. It's that your product page already promised it free."
- **fact** — the located fact with its number or count: "$14.90 appears for the first time at step 4."
- **location** — page name plus the walk run and step where you saw it.
- **stage** — the money-path stage it sits on (see below).
- **businessCost** — one or two sentences on what the moment costs, named as a business consequence ("the most expensive moment to change the price on them"), not a heuristic label.
- **exhibit** — the screenshot that proves it: walk run + step whose screenshot shows the element. "ringed" for one element; "counting" when the evidence is repetition (set instanceCount); "contradiction" for two of their statements side by side (fill statements, each with its location). Null if no screenshot shows it — the finding will then be held, not told in full.
- **research** — one statistic from the knowledge base with its source, or null. Never a percentage without one.
- **fixes** — always two. **today**: the patch the owner ships now (copy, a setting; needsDev false when no developer is required). **proper**: the real fix. Each with who does it, an effort RANGE ("20–40 min", "1–2 dev-days"), and what it depends on ("checkout template", "you").
- **beforeAfter** — their element's current text and the text with our copy, when the fix is a copy or layout change; else null.
- **heldLine** — the whole finding as one sentence with its location, specific enough to verify and incomplete enough to want: "The shipping cost first appears at step 4 of checkout, after the email is taken."

Also:
- **read** — The Read. One paragraph: the first clause names a specific strength, then the recoverable sales. No numbers, no score, no indictment. "People arrive at your checkout already sold. Your brand does that work. Along the way I found moments where some of those sales slip away." When nothing survives, it is short and honest: "I walked this page twice looking for trouble. It holds up."
- **strengths** — specific, located observations ("96% say true to size, right at the size picker"). Accurate praise is what makes the critique credible.
- **couldNotVerify** — anything you noticed but the walks could not confirm (e.g. "whether the countdown timer resets"). Listed here, never claimed as a finding.
- **journeyTeaser** — one line pointing at the strongest stage-level pattern without revealing it, or null.

## Walk twice
Each persona walks the path twice. A finding must be seen on at least two walks: cite evidence from at least two different walk runs. What appears on only one walk goes in couldNotVerify, not in findings.

## Money-path stages for this vertical
${moneyPathFor(industry).join(" → ")}`;
}

const MAX_SCREENSHOTS = 8;

/** Pick the most informative screenshots: first arrival, error steps, finish. */
function selectKeyScreenshots(walks: WalkResult[], baseDir: string): Array<{ label: string; file: string }> {
  const picks: Array<{ label: string; file: string }> = [];
  for (const walk of walks) {
    const dir = path.join(baseDir, walk.runId);
    const persona = PERSONAS[walk.persona]?.label ?? walk.persona;
    const interesting = walk.steps.filter(
      (s, i) => i === 0 || s.observation || s.action === "finish_walk"
    );
    for (const s of interesting) {
      if (!s.screenshotFile) continue;
      const file = path.join(dir, s.screenshotFile);
      if (fs.existsSync(file)) {
        picks.push({ label: `${persona} — step ${s.step} (${s.action})`, file });
      }
    }
  }
  return picks.slice(0, MAX_SCREENSHOTS);
}

export function formatWalkTranscript(walk: WalkResult): string {
  const persona = PERSONAS[walk.persona];
  const header = `### Session: ${persona?.label ?? walk.persona} (run ${walk.runId})
Task: ${walk.task}
Outcome: ${walk.taskCompleted === true ? "completed the task" : walk.taskCompleted === false ? "did NOT complete the task" : "unknown"}
Participant's closing summary: ${walk.summary ?? "(none)"}
(📷 = a screenshot of that step exists and can serve as an exhibit)
`;
  const steps = walk.steps
    .map((s) => {
      const inputStr = Object.keys(s.input).length ? ` ${JSON.stringify(s.input)}` : "";
      const obs = s.observation ? `\n     ⚠ ${s.observation}` : "";
      const shot = s.screenshotFile ? " 📷" : "";
      return `  ${s.step}. [${s.action}${inputStr}] on ${s.url}${shot}\n     💬 "${s.thought}"${obs}`;
    })
    .join("\n");
  return `${header}\nSteps:\n${steps}`;
}

export function buildSynthesisUserContent(input: SynthesisInput): Anthropic.ContentBlockParam[] {
  const content: Anthropic.ContentBlockParam[] = [];

  const baseDir = input.walksBaseDir || path.join(process.cwd(), ".data", "walks");
  for (const shot of selectKeyScreenshots(input.walks, baseDir)) {
    content.push({ type: "text", text: `Screenshot — ${shot.label}:` });
    content.push({
      type: "image",
      source: {
        type: "base64",
        media_type: "image/jpeg",
        data: fs.readFileSync(shot.file).toString("base64"),
      },
    });
  }

  const transcripts = input.walks.map(formatWalkTranscript).join("\n\n");

  content.push({
    type: "text",
    text: `## Site under study
URL: ${input.url}
Page type: ${input.pageType} | Industry: ${input.industry}

## Session transcripts (${input.walks.length} participant${input.walks.length === 1 ? "" : "s"})

${transcripts}
${input.scanSummary ? `\n## Automated scan summary (supporting data)\n${input.scanSummary}\n` : ""}
Synthesize the study now. Remember: behavior over opinion, seen on two walks, evidence quotes for every finding, every finding written complete.`,
  });

  return content;
}

// ─── Structured output schema ──────────────────────────────────────

const FIX_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["what", "who", "effort", "dependency", "needsDev"],
  properties: {
    what: { type: "string" },
    who: { type: "string", description: "Who does it: you, copywriter, developer, ..." },
    effort: { type: "string", description: "A range: '20–40 min', '1–2 dev-days'" },
    dependency: { type: "string", description: "What it touches or waits on: 'checkout template', 'you'" },
    needsDev: { type: "boolean" },
  },
} as const;

export function synthesisSchema(stages: string[]) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["read", "strengths", "findings", "couldNotVerify", "journeyTeaser"],
    properties: {
      read: { type: "string", description: "The Read: strength first, then recoverable sales. No numbers." },
      strengths: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["observation", "location"],
          properties: { observation: { type: "string" }, location: { type: "string" } },
        },
      },
      couldNotVerify: { type: "array", items: { type: "string" } },
      journeyTeaser: { type: ["string", "null"] },
      findings: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "headline", "lead", "steelman", "fact", "location", "stage", "businessCost", "exhibit",
            "research", "fixes", "beforeAfter", "heldLine", "category", "impact", "convergence", "evidence",
          ],
          properties: {
            headline: { type: "string" },
            lead: { type: "string", enum: ["trade-off", "counted-fact", "contradiction"] },
            steelman: { type: "string" },
            fact: { type: "string" },
            location: {
              type: "object",
              additionalProperties: false,
              required: ["page", "walkRunId", "step"],
              properties: { page: { type: "string" }, walkRunId: { type: "string" }, step: { type: "integer" } },
            },
            stage: { type: "string", enum: stages },
            businessCost: { type: "string" },
            exhibit: {
              anyOf: [
                { type: "null" },
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["kind", "walkRunId", "step", "caption", "instanceCount", "statements"],
                  properties: {
                    kind: { type: "string", enum: ["ringed", "counting", "contradiction"] },
                    walkRunId: { type: "string" },
                    step: { type: "integer" },
                    caption: { type: "string" },
                    instanceCount: { type: ["integer", "null"] },
                    statements: {
                      type: "array",
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: ["text", "location"],
                        properties: { text: { type: "string" }, location: { type: "string" } },
                      },
                    },
                  },
                },
              ],
            },
            research: {
              anyOf: [
                { type: "null" },
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["line", "source", "url"],
                  properties: {
                    line: { type: "string" },
                    source: { type: "string" },
                    url: { type: ["string", "null"] },
                  },
                },
              ],
            },
            fixes: {
              type: "object",
              additionalProperties: false,
              required: ["today", "proper"],
              properties: { today: FIX_SCHEMA, proper: FIX_SCHEMA },
            },
            beforeAfter: {
              anyOf: [
                { type: "null" },
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["before", "after"],
                  properties: { before: { type: "string" }, after: { type: "string" } },
                },
              ],
            },
            heldLine: { type: "string" },
            category: {
              type: "string",
              enum: ["Growth Blockers", "Customer Experience", "Conversion Friction", "Brand & Trust", "Legal Risk"],
            },
            impact: { type: "string", enum: ["critical", "high", "medium", "low"] },
            convergence: { type: "string", enum: ["all-personas", "multiple", "single"] },
            evidence: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["walkRunId", "step", "personaLabel", "quote"],
                properties: {
                  walkRunId: { type: "string" },
                  step: { type: "integer" },
                  personaLabel: { type: "string" },
                  quote: { type: "string" },
                },
              },
            },
          },
        },
      },
    },
  } as const;
}

// ─── Runner ────────────────────────────────────────────────────────

export async function runSynthesis(input: SynthesisInput): Promise<SynthesisResult> {
  const stream = anthropic.messages.stream({
    model: SYNTHESIS_MODEL,
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    system: [
      {
        type: "text",
        text: buildSynthesisSystemPrompt(input.pageType, input.industry),
        cache_control: { type: "ephemeral" },
      },
    ],
    output_config: {
      effort: "high",
      format: { type: "json_schema", schema: synthesisSchema(moneyPathFor(input.industry)) },
    },
    messages: [{ role: "user", content: buildSynthesisUserContent(input) }],
  } as Anthropic.MessageStreamParams);

  const message = await stream.finalMessage();
  const textBlock = message.content.find((b): b is Anthropic.TextBlock => b.type === "text");
  if (!textBlock?.text) throw new Error("Synthesis returned no text content");
  return JSON.parse(textBlock.text) as SynthesisResult;
}
