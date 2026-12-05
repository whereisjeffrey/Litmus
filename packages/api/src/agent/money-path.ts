/**
 * Money paths — the stages a buyer passes through on the way to paying,
 * per vertical (PLAYBOOK §2). Findings are tagged with a stage so the
 * journey strip can show real counts per stage.
 *
 * Only ecommerce is tuned (PLAYBOOK §8: other dialects still need their own
 * pass); the rest are first drafts in the same spine.
 */

export const MONEY_PATHS: Record<string, string[]> = {
  ecommerce: ["arrival", "product", "cart", "checkout", "payment", "after purchase"],
  saas: ["arrival", "pricing", "signup", "onboarding", "upgrade"],
  fintech: ["arrival", "pricing", "application", "verification", "funding"],
  medical: ["arrival", "services", "booking", "intake", "confirmation"],
  "professional-services": ["arrival", "services", "proof", "contact", "follow-up"],
  "real-estate": ["arrival", "search", "listing", "inquiry", "follow-up"],
  general: ["arrival", "explore", "decide", "act", "after"],
};

export function moneyPathFor(industry: string): string[] {
  return MONEY_PATHS[industry] ?? MONEY_PATHS.general;
}
