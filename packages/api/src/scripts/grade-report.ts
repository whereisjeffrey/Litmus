/**
 * Playbook grader — grades an assembled report against PLAYBOOK.md §6.
 *
 * check-voice.ts grades HOW the copy speaks; run-evals.ts grades WHAT the
 * pipeline found against the golden set; this grades whether the report has
 * the playbook's SHAPE: the Read, two full findings, located held rows,
 * consistent counts, fix pairs, exhibits, citations. Every check here is
 * deterministic and free. The judgment calls in §6 (is the steelman one an
 * owner would agree with? does any sentence critique the team?) are voice
 * laws V1/V2 under `check-voice.ts --judge`. The truth checks need a human:
 * `--sheet` writes one row per finding with those columns left blank.
 *
 * Usage:
 *   npx tsx src/scripts/grade-report.ts <reportFile>
 *   npx tsx src/scripts/grade-report.ts <reportFile> --sheet evals/grading-sheet.csv
 *
 * Exit code 1 if any check fails.
 */

import * as fs from "fs";
import * as path from "path";
import type { WalkReport } from "../agent/pipeline";
import type { FullFinding, ParseeReport } from "../agent/report";
import { findingText, type Fix } from "../agent/synthesis";

type Status = "pass" | "fail" | "n/a";
interface CheckResult {
  id: string;
  name: string;
  status: Status;
  detail?: string;
}

// ─── Text helpers ──────────────────────────────────────────────────

/** Sentence count; ignores decimals ($14.90) and abbreviations followed by lowercase. */
function sentenceCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const ends = trimmed.match(/[.!?](?=\s+[A-Z"“(]|\s*$)/g) ?? [];
  return Math.max(1, ends.length);
}

const PERCENT = /\b\d{1,3}(\.\d+)?%/;

function loadVoiceRegex(id: string): RegExp {
  const file = path.join(process.cwd(), "evals", "voice-laws.json");
  const laws = JSON.parse(fs.readFileSync(file, "utf-8")).laws as Array<{
    id: string;
    checks: Array<{ type: string; pattern?: string; flags?: string }>;
  }>;
  const check = laws.find((l) => l.id === id)?.checks.find((c) => c.type === "regex");
  if (!check?.pattern) throw new Error(`voice law ${id} has no regex check`);
  return new RegExp(check.pattern, (check.flags ?? "").replace("g", "") + "g");
}

const BANNED = () => loadVoiceRegex("V11-consultant-words");
const INDICTS_OWNER = () => loadVoiceRegex("V1-opportunity-framing");
// Parsee scoring the site. Their own star ratings, quoted as a strength, are fine.
const SCORE = /\b\d{1,3}\s*\/\s*(100|10)\b|\bscore[ds]?\b|\bgrade[ds]?\s+[A-F]\b/i;
const ASKS_FOR_MONEY = /\bupgrade\b|\bsubscribe\b|\bgo pro\b|\bpro plan\b|\bstart (a |your )?(free )?trial\b|\bunlock (the|all|this|your|every|full)\b|\bbuy (now|parsee)\b|\bper month\b|\/mo\b/i;
const COMPETITOR = /\bcompetitors?\b|\bcompared (to|with)\b|\bunlike\b.*\b(site|store|brand)\b/i;

const fixComplete = (f: Fix) => [f.what, f.who, f.effort, f.dependency].every((v) => v && v.trim().length > 0);

function allCustomerText(r: ParseeReport): string {
  return [
    r.read,
    ...r.full.map(findingText),
    ...r.held.map((h) => h.line),
    ...r.working.map((s) => s.observation),
    r.journey.teaser ?? "",
  ].join("\n");
}

// ─── Checks ────────────────────────────────────────────────────────

function reportChecks(r: ParseeReport): CheckResult[] {
  const results: CheckResult[] = [];
  const add = (id: string, name: string, ok: boolean | null, detail?: string) =>
    results.push({ id, name, status: ok === null ? "n/a" : ok ? "pass" : "fail", detail });

  add(
    "R1",
    "The Read is present and carries no numbers (strength-first is judged by V1/V10)",
    r.read.trim().length > 0 && !/\d/.test(r.read),
    /\d/.test(r.read) ? `number in the Read: "${r.read.match(/[^.]*\d[^.]*/)?.[0]?.trim()}"` : undefined
  );

  const scoreHit = allCustomerText(r).match(SCORE);
  add("R2", "No score, rating or grade anywhere", !scoreHit, scoreHit ? `found "${scoreHit[0]}"` : undefined);

  const total = r.chips.total;
  if (total < 2) {
    add("R3", "Exactly two findings told in full, with different leads", null, `${total} finding(s) claimable`);
  } else {
    const ok = r.full.length === 2 && r.full[0].lead !== r.full[1].lead;
    add(
      "R3",
      "Exactly two findings told in full, with different leads",
      ok,
      ok ? undefined : `${r.full.length} full; leads: ${r.full.map((f) => f.lead).join(", ") || "none"}`
    );
  }

  add(
    "R4",
    "At least one full finding has a fix that ships today without a developer",
    r.full.length === 0 ? null : r.full.some((f) => !f.fixes.today.needsDev)
  );

  const badHeld = r.held.filter((h) => !h.page.trim() || sentenceCount(h.line) !== 1);
  add(
    "R5",
    "Every held row is one sentence and names a location",
    r.held.length === 0 ? null : badHeld.length === 0,
    badHeld.length ? badHeld.map((h) => `"${h.line.slice(0, 60)}"`).join("; ") : undefined
  );

  const journeySum = r.journey.stages.reduce((n, s) => n + s.count, 0);
  const countsOk =
    r.chips.full === r.full.length &&
    r.chips.held === r.held.length &&
    r.chips.total === r.chips.full + r.chips.held &&
    journeySum === r.chips.total;
  add(
    "R6",
    "Counts agree everywhere (chips = full + held = journey total)",
    countsOk,
    countsOk ? undefined : `chips ${JSON.stringify(r.chips)}, full ${r.full.length}, held ${r.held.length}, journey ${journeySum}`
  );

  const located = r.working.filter((s) => s.observation.trim() && s.location.trim());
  add(
    "R7",
    "What's working has at least two specific, located strengths",
    located.length >= 2,
    `${located.length} located strength(s)`
  );

  const ownVoice = [r.read, r.journey.teaser ?? ""].join("\n");
  const ask = ownVoice.match(ASKS_FOR_MONEY);
  add("R8", "Nothing in the free report asks for money", !ask, ask ? `found "${ask[0]}"` : undefined);

  add(
    "R9",
    "Zero findings → walked-clean pass, nothing invented",
    total === 0 ? r.walkedClean && r.full.length === 0 && r.held.length === 0 : !r.walkedClean
  );

  add(
    "R10",
    "One spot-it per report (when any held finding has a ringed exhibit)",
    r.held.length === 0 ? null : r.spotIt !== null,
    r.spotIt ? undefined : "no held finding had a single ringed exhibit"
  );

  return results;
}

function findingChecks(f: FullFinding): CheckResult[] {
  const results: CheckResult[] = [];
  const add = (id: string, name: string, ok: boolean | null, detail?: string) =>
    results.push({ id, name, status: ok === null ? "n/a" : ok ? "pass" : "fail", detail });
  const text = findingText(f);

  add("F1", "Opens with a steelman (agreeableness judged by V2)", f.steelman.trim().length > 0);
  add(
    "F2",
    "States a located fact: page/step + a number or count",
    !!f.location.page.trim() && /\d/.test(f.fact),
    /\d/.test(f.fact) ? undefined : "no number in the fact"
  );
  add(
    "F3",
    "Has an exhibit captured from their site, with timestamp",
    !!f.resolvedExhibit?.screenshotFile && f.resolvedExhibit.capturedAt > 0
  );
  const costSentences = sentenceCount(f.businessCost);
  add(
    "F4",
    "Names the business cost in one or two sentences",
    costSentences >= 1 && costSentences <= 2,
    `${costSentences} sentence(s)`
  );
  if (PERCENT.test(text)) {
    add("F5", "Any statistic has a source", !!f.research?.source.trim());
    add("F5b", "…and the source is linked", !!f.research?.url?.trim(), f.research?.url ? undefined : "no URL on the citation");
  } else {
    add("F5", "Any statistic has a source", null, "no statistic");
    add("F5b", "…and the source is linked", null, "no statistic");
  }
  const comp = text.match(COMPETITOR);
  add(
    "F6",
    "Competitor contrast only if verified this run (no competitor probe exists yet)",
    !comp,
    comp ? `mentions "${comp[0]}" but nothing was checked this run` : undefined
  );
  add(
    "F7",
    "Fix pair present: A (today) and B (proper), each with a cost chip",
    fixComplete(f.fixes.today) && fixComplete(f.fixes.proper)
  );
  const banned = text.match(BANNED());
  add("F8", "No banned words", !banned, banned ? `found ${banned.map((b) => `"${b}"`).join(", ")}` : undefined);
  const indict = text.match(INDICTS_OWNER());
  add("F9", "No sentence critiques the person or team (regex; V1 judge covers the rest)", !indict, indict?.[0]);
  return results;
}

function metrics(r: ParseeReport) {
  const claims = r.full.length + r.held.length;
  const withExhibit = r.full.length + r.held.filter((h) => h.hasExhibit).length;
  const stats = r.full.filter((f) => PERCENT.test(findingText(f)));
  const bannedHits = (allCustomerText(r).match(BANNED()) ?? []).length;
  const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${Math.round((100 * n) / d)}%`);
  return {
    precision: "needs the human truth checks (see --sheet)",
    evidenceRate: pct(withExhibit, claims),
    steelmanRate: pct(r.full.filter((f) => f.steelman.trim()).length, r.full.length),
    citationRate: pct(stats.filter((f) => f.research?.source.trim()).length, stats.length),
    fixPairCompleteness: pct(
      r.full.filter((f) => fixComplete(f.fixes.today) && fixComplete(f.fixes.proper)).length,
      r.full.length
    ),
    bannedLanguageHits: bannedHits,
  };
}

// ─── Sheet ─────────────────────────────────────────────────────────

const TRUTH_COLUMNS = ["reproducible", "accurate", "material", "not_intentional", "would_ship_A"];
const FINDING_CHECK_IDS = ["F1", "F2", "F3", "F4", "F5", "F5b", "F6", "F7", "F8", "F9"];

function csv(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function appendSheet(file: string, report: WalkReport, reportFile: string): number {
  const header = ["graded_at", "site", "report_file", "tier", "headline", "stage", "page", "line", ...FINDING_CHECK_IDS, ...TRUTH_COLUMNS];
  const rows: string[][] = [];
  const now = new Date().toISOString().slice(0, 10);
  const r = report.report;
  for (const f of r.full) {
    const checks = Object.fromEntries(findingChecks(f).map((c) => [c.id, c.status]));
    rows.push([now, report.url, path.basename(reportFile), "full", f.headline, f.stage, f.location.page, f.heldLine,
      ...FINDING_CHECK_IDS.map((id) => checks[id] ?? ""), ...TRUTH_COLUMNS.map(() => "")]);
  }
  for (const h of r.held) {
    rows.push([now, report.url, path.basename(reportFile), "held", h.headline, h.stage, h.page, h.line,
      ...FINDING_CHECK_IDS.map(() => ""), ...TRUTH_COLUMNS.map(() => "")]);
  }
  const exists = fs.existsSync(file);
  const lines = [...(exists ? [] : [header]), ...rows].map((row) => row.map(csv).join(","));
  fs.appendFileSync(file, lines.join("\n") + "\n");
  return rows.length;
}

// ─── Main ──────────────────────────────────────────────────────────

function printChecks(title: string, checks: CheckResult[]) {
  console.log(`\n${title}`);
  for (const c of checks) {
    const mark = c.status === "pass" ? "✓" : c.status === "fail" ? "✗" : "–";
    console.log(`  ${mark} ${c.id.padEnd(4)} ${c.name}${c.detail ? `\n         ${c.detail}` : ""}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const reportFile = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--sheet");
  if (!reportFile) {
    console.log("Usage: grade-report.ts <reportFile> [--sheet <file.csv>]");
    return;
  }
  const report: WalkReport = JSON.parse(fs.readFileSync(reportFile, "utf-8"));
  if (!report.report) throw new Error("This report has no assembled `report` (made before Stage E existed).");
  const r = report.report;

  console.log(`──── PLAYBOOK GRADE · ${report.url} ────`);
  console.log(`${r.chips.full} full · ${r.chips.held} held · ${r.notClaimed.length} not claimed`);
  for (const n of r.selectionNotes) console.log(`  note: ${n}`);

  const all: CheckResult[] = reportChecks(r);
  printChecks("Report checks", all);
  r.full.forEach((f, i) => {
    const fc = findingChecks(f);
    all.push(...fc);
    printChecks(`Full finding ${i + 1}: ${f.headline}`, fc);
  });

  console.log("\nMetrics");
  for (const [k, v] of Object.entries(metrics(r))) console.log(`  ${k.padEnd(20)} ${v}`);
  console.log("\nTruth checks (reproducible, accurate, material, not intentional) need a human: use --sheet.");
  console.log("Judgment checks (steelman fair? critiques the team?) run with: check-voice.ts <reportFile> --judge");

  const sheetIdx = args.indexOf("--sheet");
  if (sheetIdx !== -1) {
    const sheet = args[sheetIdx + 1];
    if (!sheet) throw new Error("--sheet requires a file path");
    const n = appendSheet(sheet, report, reportFile);
    console.log(`\nAppended ${n} row(s) to ${sheet}`);
  }

  const fails = all.filter((c) => c.status === "fail").length;
  const passes = all.filter((c) => c.status === "pass").length;
  console.log(`\n${passes} passed · ${fails} failed · ${all.length - passes - fails} n/a`);
  if (fails > 0) process.exit(1);
}

main();
