/**
 * Report assembly test — zero tokens. Builds two walks and a confirmed
 * finding set from the 2026-11-16 chubbiesshorts.com walk log
 * (evals/fixtures/chubbies-2026-11-16.md), runs Stage E, and asserts the
 * PLAYBOOK §3 selection rules. Writes the assembled report to
 * evals/fixtures/chubbies-report.json so grade-report.ts and check-voice.ts
 * have a known-shape report to run on.
 *
 * Walk ids, step timestamps and screenshot names are synthetic; the findings
 * and copy come from the live run.
 *
 * Usage: npx tsx src/scripts/test-report.ts
 */

import * as assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { assembleReport, pickFull } from "../agent/report";
import type { AdversaryResult, ReviewedFinding } from "../agent/adversary";
import type { CandidateFinding, Fix, SynthesisResult } from "../agent/synthesis";
import type { WalkResult } from "../agent/transcript";
import type { WalkReport } from "../agent/pipeline";

const URL = "https://www.chubbiesshorts.com/";
const T0 = Date.parse("2026-11-16T15:02:00Z");

const PAGES = [
  ["navigate", "Homepage", URL],
  ["click", "Shorts grid", `${URL}collections/shorts`],
  ["click", "Product page", `${URL}products/everywear-performance-short`],
  ["click", "Add to cart modal", `${URL}products/everywear-performance-short`],
  ["click", "Cart drawer", `${URL}cart`],
  ["click", "Loyalty modal", `${URL}cart`],
  ["click", "Payment page", `${URL}checkouts/payment`],
  ["finish_walk", "Payment page", `${URL}checkouts/payment`],
] as const;

function walk(runId: string, offsetMs: number): WalkResult {
  return {
    runId,
    persona: "busy-professional",
    task: "Buy a pair of shorts as a first-time customer, stopping before payment.",
    startUrl: URL,
    startedAt: T0 + offsetMs,
    finishedAt: T0 + offsetMs + 8 * 40_000,
    taskCompleted: true,
    summary: "(synthetic)",
    steps: PAGES.map(([action, title, url], i) => ({
      step: i + 1,
      action,
      input: {},
      thought: "(synthetic)",
      url,
      title,
      screenshotFile: `step-${String(i + 1).padStart(3, "0")}.jpeg`,
      timestamp: T0 + offsetMs + i * 40_000,
    })),
  };
}

const W1 = "walk-chubbies-1";
const W2 = "walk-chubbies-2";
const walks = [walk(W1, 0), walk(W2, 15 * 60_000)];

const fix = (what: string, who: string, effort: string, dependency: string, needsDev: boolean): Fix => ({
  what, who, effort, dependency, needsDev,
});
const ev = (step: number, runs = [W1, W2]) =>
  runs.map((walkRunId) => ({ walkRunId, step, personaLabel: "Sam — busy professional", quote: "(synthetic)" }));

const BAYMARD = {
  line: "Unexpected costs at checkout are the most-cited reason carts are abandoned: 48% of abandoning shoppers name them.",
  source: "Baymard Institute, 2024",
  url: "https://baymard.com/lists/cart-abandonment-rate",
};

const findings: CandidateFinding[] = [
  {
    headline: "A $2.98 fee for a promise your product page already made",
    lead: "contradiction",
    steelman:
      "Charging for return coverage is a legitimate call: apparel returns run high and somebody has to pay for them. The problem isn't the fee. It's that your product page already promised returns are easy.",
    fact: "Two clicks after \"Easy returns & exchanges within 30 days,\" the cart adds Checkout+ at $2.98, pre-selected, and asks again at payment.",
    location: { page: "Cart drawer", walkRunId: W1, step: 5 },
    stage: "cart",
    businessCost:
      "A pre-selected fee is the sharpest kind of unexpected cost, because it was chosen for them. It lands at the moment buyers are deciding whether to trust the total.",
    exhibit: {
      kind: "contradiction",
      walkRunId: W1,
      step: 5,
      caption: "Checkout+ $2.98 pre-applied in the order summary",
      instanceCount: null,
      statements: [
        { text: "Easy returns & exchanges within 30 days", location: "Product page, above Product Details" },
        { text: "Checkout+ ⓘ — $2.98", location: "Cart drawer, order summary" },
      ],
    },
    research: BAYMARD,
    fixes: {
      today: fix("Rename it \"Return coverage (optional) — $2.98\", unchecked, with a neutral decline", "you", "20–40 min", "Checkout+ app setting", false),
      proper: fix("Make returns free sitewide, priced into margin, and keep the product-page line as written", "you + finance", "a pricing decision, 1–2 weeks", "margin model", false),
    },
    beforeAfter: { before: "CHECKOUT+ | $42.98", after: "Checkout · $40.00  (Return coverage $2.98, optional)" },
    heldLine: "The cart adds a pre-selected $2.98 return fee two clicks after the product page promises easy returns.",
    category: "Brand & Trust",
    impact: "critical",
    convergence: "all-personas",
    evidence: ev(5),
  },
  {
    headline: "Shipping costs $5.00, and buyers first see that at payment",
    lead: "counted-fact",
    steelman:
      "Keeping the cart clean of shipping math is a reasonable choice: the free-shipping bar already does the selling. The leak is that the number itself waits until step 7.",
    fact: "Standard shipping at $5.00 first appears on the payment page, step 7 of 7; the cart shows only \"Calculated at Checkout.\"",
    location: { page: "Payment page", walkRunId: W1, step: 7 },
    stage: "payment",
    businessCost:
      "Changing the total on the last screen is the most expensive moment to change the price on them.",
    exhibit: { kind: "ringed", walkRunId: W2, step: 7, caption: "Standard shipping $5.00", instanceCount: null, statements: [] },
    research: BAYMARD,
    fixes: {
      today: fix("Add \"Standard shipping $5, free over $50\" under the cart subtotal", "you", "15–30 min", "cart drawer text setting", false),
      proper: fix("Estimate shipping in the cart from the visitor's region", "developer", "1–2 dev-days", "cart template + shipping rates API", true),
    },
    beforeAfter: { before: "Duties & Taxes: Calculated at Checkout", after: "Shipping: $5.00 (free over $50)" },
    heldLine: "Standard shipping at $5.00 first appears on the payment page, step 7 of 7.",
    category: "Conversion Friction",
    impact: "high",
    convergence: "all-personas",
    evidence: ev(7),
  },
  {
    headline: "Marketing consent arrives already ticked",
    lead: "trade-off",
    steelman: "Growing the email list at checkout is smart: it's the warmest moment you'll get. The catch is the box is ticked for them.",
    fact: "The marketing checkbox on the payment page, step 7, is pre-checked on both walks.",
    location: { page: "Payment page", walkRunId: W1, step: 7 },
    stage: "payment",
    businessCost: "Consent that wasn't given can't be relied on in the EU and UK, and it spends trust at the moment of payment.",
    exhibit: { kind: "ringed", walkRunId: W1, step: 7, caption: "Pre-checked marketing consent", instanceCount: null, statements: [] },
    research: null,
    fixes: {
      today: fix("Untick the consent box by default", "you", "5 min", "Shopify checkout settings", false),
      proper: fix("Offer the list after purchase with a reason to join", "you + copywriter", "half a day", "order confirmation page", false),
    },
    beforeAfter: null,
    heldLine: "The marketing-consent box on the payment page arrives already ticked.",
    category: "Legal Risk",
    impact: "medium",
    convergence: "all-personas",
    evidence: ev(7),
  },
  {
    headline: "Three incentive bars compete in one cart drawer",
    lead: "counted-fact",
    steelman: "Each bar is a sensible nudge on its own. Stacked, they ask a $40 cart to do three different sums.",
    fact: "The cart drawer stacks 3 offers: free shipping at $50, a free hat at $80, and \"Add 1 more to save $10.\"",
    location: { page: "Cart drawer", walkRunId: W1, step: 5 },
    stage: "cart",
    businessCost: "Three thresholds in one glance turn a decision into arithmetic.",
    exhibit: { kind: "counting", walkRunId: W1, step: 5, caption: "Incentive bar", instanceCount: 3, statements: [] },
    research: null,
    fixes: {
      today: fix("Show only the nearest threshold", "you", "20 min", "cart app settings", false),
      proper: fix("One progress bar with tiers", "developer", "1 dev-day", "cart template", true),
    },
    beforeAfter: null,
    heldLine: "The cart drawer stacks 3 separate incentive bars on a $40 order.",
    category: "Conversion Friction",
    impact: "medium",
    convergence: "all-personas",
    evidence: ev(5),
  },
  {
    headline: "The loyalty modal stands between the cart and checkout",
    lead: "trade-off",
    steelman: "Members are worth more, so asking at checkout makes sense. Guest checkout is there, as a text link under a large JOIN button.",
    fact: "Clicking checkout at step 6 opens \"Welcome to the Chubbies Collective\" with Guest Checkout as a text link.",
    location: { page: "Loyalty modal", walkRunId: W1, step: 6 },
    stage: "checkout",
    businessCost: "Every extra decision between cart and payment is a place to stop.",
    exhibit: null,
    research: null,
    fixes: {
      today: fix("Make Guest Checkout a button of equal weight", "you", "20 min", "loyalty app settings", false),
      proper: fix("Ask after purchase instead", "developer", "1–2 dev-days", "loyalty integration", true),
    },
    beforeAfter: null,
    heldLine: "A loyalty modal opens between the cart and checkout at step 6, with Guest Checkout as a text link.",
    category: "Conversion Friction",
    impact: "high",
    convergence: "all-personas",
    evidence: ev(6),
  },
  {
    headline: "A $20-off tab that only showed up once",
    lead: "counted-fact",
    steelman: "A floating offer is a fair way to catch hesitant buyers.",
    fact: "A \"GET $20 OFF\" tab covered the size picker at step 3.",
    location: { page: "Product page", walkRunId: W1, step: 3 },
    stage: "product",
    businessCost: "It covers the size picker.",
    exhibit: { kind: "ringed", walkRunId: W1, step: 3, caption: "GET $20 OFF tab", instanceCount: null, statements: [] },
    research: null,
    fixes: {
      today: fix("Move the tab", "you", "10 min", "popup app", false),
      proper: fix("Trigger on exit intent", "developer", "half a day", "popup app", true),
    },
    beforeAfter: null,
    heldLine: "A \"GET $20 OFF\" tab covers the size picker on the product page.",
    category: "Conversion Friction",
    impact: "low",
    convergence: "single",
    evidence: ev(3, [W1]), // seen on walk 1 only → must not be claimed
  },
];

const synthesis: SynthesisResult = {
  read:
    "People arrive at your checkout already sold. Your brand does that work, and your fit evidence is the best I've walked this month. Between add to cart and pay, I found moments where some of those sales slip away, and the two biggest are recoverable within a week.",
  strengths: [
    { observation: "96% say true to size, right where the size is chosen. Protect it.", location: "Product page, size picker" },
    { observation: "The model's height sits next to his size, and every review shows the reviewer's height.", location: "Product page, gallery and reviews" },
    { observation: "The promo field is a quiet \"Got a promo code?\" link, not an open box.", location: "Cart drawer" },
  ],
  findings,
  couldNotVerify: ["whether the delivery countdown resets"],
  journeyTeaser: "The loudest thing isn't on this page.",
};

const reviewed: ReviewedFinding[] = findings.map((f) => ({
  ...f,
  verdict: "CONFIRMED",
  steelman: "(adversary steelman)",
  verdictReasoning: "(synthetic)",
}));
const killed: ReviewedFinding = {
  ...findings[3],
  headline: "Bestseller badges on every card",
  verdict: "KILLED",
  steelman: "Badges are merchandising, not a promise.",
  verdictReasoning: "(synthetic)",
};
const adversary: AdversaryResult = { reviewed: [...reviewed, killed], confirmed: reviewed, killed: [killed], needsEvidence: [] };

// ─── Run ───────────────────────────────────────────────────────────

const report = assembleReport(synthesis, adversary, walks, "ecommerce");

// Walk-twice: the one-walk finding is not claimed.
assert.ok(!report.held.some((h) => h.headline.startsWith("A $20-off")), "one-walk finding must not be held");
assert.ok(!report.full.some((f) => f.headline.startsWith("A $20-off")), "one-walk finding must not be full");
assert.ok(report.notClaimed.some((n) => n.reason === "seen on one walk only"));
assert.ok(report.notClaimed.some((n) => n.reason === "killed in review"));

// Two full findings, different leads, one ships today, both with exhibits.
assert.equal(report.full.length, 2);
assert.notEqual(report.full[0].lead, report.full[1].lead);
assert.ok(report.full.some((f) => !f.fixes.today.needsDev));
assert.equal(report.full[0].headline, findings[0].headline, "highest-ranked finding is told first");
assert.ok(report.full.every((f) => f.resolvedExhibit.capturedAt > 0));

// No exhibit → can't be full, even at high impact.
assert.ok(report.held.some((h) => h.headline.startsWith("The loyalty modal")));

// Counts agree everywhere.
assert.equal(report.chips.total, 5);
assert.equal(report.chips.full + report.chips.held, report.chips.total);
assert.equal(report.journey.stages.reduce((n, s) => n + s.count, 0), report.chips.total);
assert.deepEqual(
  report.journey.stages.map((s) => s.stage),
  ["arrival", "product", "cart", "checkout", "payment", "after purchase"]
);

// One spot-it, from a held finding with a ringed exhibit.
assert.ok(report.spotIt);
assert.equal(report.spotIt!.exhibit.kind, "ringed");
assert.ok(report.held.some((h) => h.headline === report.spotIt!.headline));

// pickFull relaxes rules only when it must, and says so.
const devOnly = findings.slice(0, 2).map((f) => ({ ...f, fixes: { ...f.fixes, today: { ...f.fixes.today, needsDev: true } } }));
assert.ok(pickFull(devOnly).notes.some((n) => n.includes("ships today")));
const sameLead = findings.slice(0, 2).map((f) => ({ ...f, lead: "trade-off" as const }));
assert.ok(pickFull(sameLead).notes.some((n) => n.includes("share a lead")));
assert.equal(pickFull([]).picked.length, 0);

// Zero findings → walked clean.
const clean = assembleReport(
  { ...synthesis, findings: [] },
  { reviewed: [], confirmed: [], killed: [], needsEvidence: [] },
  walks,
  "ecommerce"
);
assert.ok(clean.walkedClean);
assert.equal(clean.chips.total, 0);

// Single walk → rule cannot apply, and the report says so.
const oneWalk = assembleReport(synthesis, adversary, [walks[0]], "ecommerce");
assert.ok(oneWalk.selectionNotes.some((n) => n.includes("only one walk")));

const out: WalkReport = {
  url: URL,
  pageType: "Product Page",
  industry: "ecommerce",
  task: walks[0].task,
  generatedAt: T0,
  walkRunIds: walks.map((w) => w.runId),
  synthesis,
  adversary,
  report,
};
const file = path.join(process.cwd(), "evals", "fixtures", "chubbies-report.json");
fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
console.log(`✓ report assembly: all assertions passed (${report.chips.full} full, ${report.chips.held} held)`);
console.log(`  wrote ${path.relative(process.cwd(), file)}`);
