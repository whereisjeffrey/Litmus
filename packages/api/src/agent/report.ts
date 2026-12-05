import type { CandidateFinding, Strength, SynthesisResult } from "./synthesis";
import type { ReviewedFinding, AdversaryResult } from "./adversary";
import type { WalkResult } from "./transcript";
import { moneyPathFor } from "./money-path";

/**
 * Stage E — Report assembly (PLAYBOOK §3). Deterministic: no model calls.
 *
 * Takes the adversary's confirmed findings and decides what the owner sees:
 *   1. Walk-twice rule: a finding seen on fewer than two walks is not claimed.
 *   2. A finding with no exhibit captured from their site cannot be told in
 *      full; it is held.
 *   3. Exactly two findings told in full, with different leads, at least one
 *      shippable today without a developer.
 *   4. Everything else confirmed becomes a held row: one located sentence + lock.
 *   5. Counts, journey strip and the one spot-it are computed here so they
 *      can never disagree with the findings.
 */

export interface ResolvedExhibit {
  kind: "ringed" | "counting" | "contradiction";
  caption: string;
  instanceCount: number | null;
  statements: Array<{ text: string; location: string }>;
  walkRunId: string;
  step: number;
  /** Screenshot filename inside the walk's run dir */
  screenshotFile: string;
  /** When the screenshot was captured (ms epoch) */
  capturedAt: number;
  pageUrl: string;
}

export interface FullFinding extends ReviewedFinding {
  resolvedExhibit: ResolvedExhibit;
}

export interface HeldRow {
  line: string;
  page: string;
  stage: string;
  headline: string;
  /** Whether a screenshot exhibit was captured for it (unlocks with the finding) */
  hasExhibit: boolean;
}

export interface NotClaimed {
  headline: string;
  reason: "seen on one walk only" | "killed in review" | "needs more evidence";
}

export interface ParseeReport {
  read: string;
  walkedClean: boolean;
  chips: { full: number; held: number; total: number };
  full: FullFinding[];
  held: HeldRow[];
  working: Strength[];
  journey: { stages: Array<{ stage: string; count: number }>; teaser: string | null };
  spotIt: { headline: string; exhibit: ResolvedExhibit } | null;
  couldNotVerify: string[];
  /** Internal: why candidate findings were left out. Never shown to the owner. */
  notClaimed: NotClaimed[];
  /** Internal: selection rules that could not be met with the findings available */
  selectionNotes: string[];
}

const IMPACT_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const CONVERGENCE_RANK: Record<string, number> = { "all-personas": 0, multiple: 1, single: 2, "expert-only": 3 };

function rank(a: CandidateFinding, b: CandidateFinding): number {
  return (
    (IMPACT_RANK[a.impact] ?? 9) - (IMPACT_RANK[b.impact] ?? 9) ||
    (CONVERGENCE_RANK[a.convergence] ?? 9) - (CONVERGENCE_RANK[b.convergence] ?? 9)
  );
}

/** Distinct walks a finding's evidence (and location) cites. */
export function walksCited(f: CandidateFinding): number {
  const ids = new Set(f.evidence.map((e) => e.walkRunId));
  if (f.location?.walkRunId) ids.add(f.location.walkRunId);
  return ids.size;
}

export function resolveExhibit(f: CandidateFinding, walks: WalkResult[]): ResolvedExhibit | null {
  const ex = f.exhibit;
  if (!ex) return null;
  const walk = walks.find((w) => w.runId === ex.walkRunId);
  const step = walk?.steps.find((s) => s.step === ex.step);
  if (!step?.screenshotFile) return null;
  if (ex.kind === "contradiction" && ex.statements.length < 2) return null;
  if (ex.kind === "counting" && (ex.instanceCount ?? 0) < 2) return null;
  return {
    kind: ex.kind,
    caption: ex.caption,
    instanceCount: ex.instanceCount,
    statements: ex.statements,
    walkRunId: ex.walkRunId,
    step: ex.step,
    screenshotFile: step.screenshotFile,
    capturedAt: step.timestamp,
    pageUrl: step.url,
  };
}

const shipsToday = (f: CandidateFinding) => !f.fixes.today.needsDev;

/**
 * Choose the two findings told in full. Candidates arrive ranked best-first;
 * the first pair (in rank order) meeting every rule wins, relaxing rules only
 * when no pair can meet them, and saying so in notes.
 */
export function pickFull<T extends CandidateFinding>(ranked: T[]): { picked: T[]; notes: string[] } {
  const notes: string[] = [];
  if (ranked.length === 0) return { picked: [], notes };
  if (ranked.length === 1) {
    if (!shipsToday(ranked[0])) notes.push("only one finding eligible for full, and it needs a developer");
    return { picked: [ranked[0]], notes };
  }
  const pairs: Array<[T, T]> = [];
  for (let i = 0; i < ranked.length; i++)
    for (let j = i + 1; j < ranked.length; j++) pairs.push([ranked[i], ranked[j]]);

  const differentLeads = (p: [T, T]) => p[0].lead !== p[1].lead;
  const oneToday = (p: [T, T]) => shipsToday(p[0]) || shipsToday(p[1]);

  let pair = pairs.find((p) => differentLeads(p) && oneToday(p));
  if (!pair) {
    pair = pairs.find(oneToday);
    if (pair) notes.push("no eligible pair has different leads; both full findings share a lead");
  }
  if (!pair) {
    pair = pairs.find(differentLeads) ?? pairs[0];
    notes.push("no eligible finding ships today without a developer");
    if (!differentLeads(pair)) notes.push("no eligible pair has different leads; both full findings share a lead");
  }
  return { picked: pair, notes };
}

export function assembleReport(
  synthesis: SynthesisResult,
  adversary: AdversaryResult,
  walks: WalkResult[],
  industry: string
): ParseeReport {
  const notClaimed: NotClaimed[] = [
    ...adversary.killed.map((f) => ({ headline: f.headline, reason: "killed in review" as const })),
    ...adversary.needsEvidence.map((f) => ({ headline: f.headline, reason: "needs more evidence" as const })),
  ];

  // Walk-twice rule. With a single walk on record nothing can be reproduced,
  // so the rule is only enforceable (and only enforced) when 2+ walks ran.
  const enforceTwice = walks.length >= 2;
  const claimable = adversary.confirmed
    .filter((f) => {
      if (!enforceTwice || walksCited(f) >= 2) return true;
      notClaimed.push({ headline: f.headline, reason: "seen on one walk only" });
      return false;
    })
    .sort(rank);

  const selectionNotes: string[] = [];
  if (!enforceTwice) selectionNotes.push("only one walk ran; the walk-twice rule could not be applied");

  const withExhibit = claimable
    .map((f) => ({ ...f, resolvedExhibit: resolveExhibit(f, walks) }))
    .filter((f): f is FullFinding => f.resolvedExhibit !== null);

  const { picked, notes } = pickFull(withExhibit);
  selectionNotes.push(...notes);
  const pickedSet = new Set(picked.map((f) => f.headline));

  const heldFindings = claimable.filter((f) => !pickedSet.has(f.headline));
  const held: HeldRow[] = heldFindings.map((f) => ({
    line: f.heldLine,
    page: f.location.page,
    stage: f.stage,
    headline: f.headline,
    hasExhibit: resolveExhibit(f, walks) !== null,
  }));

  // Journey strip: real counts per money-path stage, in path order.
  const path = moneyPathFor(industry);
  const all = [...picked, ...heldFindings];
  const counts = new Map<string, number>();
  for (const f of all) counts.set(f.stage, (counts.get(f.stage) ?? 0) + 1);
  const stageOrder = [...path, ...[...counts.keys()].filter((s) => !path.includes(s))];
  const stages = stageOrder.map((stage) => ({ stage, count: counts.get(stage) ?? 0 }));

  // Spot-it: the best held finding with a single ringed element to hunt for.
  let spotIt: ParseeReport["spotIt"] = null;
  for (const f of heldFindings) {
    const ex = resolveExhibit(f, walks);
    if (ex?.kind === "ringed") {
      spotIt = { headline: f.headline, exhibit: ex };
      break;
    }
  }

  return {
    read: synthesis.read,
    walkedClean: all.length === 0,
    chips: { full: picked.length, held: held.length, total: picked.length + held.length },
    full: picked,
    held,
    working: synthesis.strengths,
    journey: { stages, teaser: synthesis.journeyTeaser },
    spotIt,
    couldNotVerify: synthesis.couldNotVerify,
    notClaimed,
    selectionNotes,
  };
}
