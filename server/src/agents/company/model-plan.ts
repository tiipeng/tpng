import { RUNTIMES } from "@avs/runtimes";
import type { CeoConfig } from "@avs/shared";

/**
 * The model plan: which model each person works with where nobody chose one. A strong model costs many times a light
 * one, and most of a company's blocks are routine (research, posts, books), so the plan keeps the strong model where
 * judgment decides (the CEO, building, checking) and gives routine work a lighter one. A model set for a person wins.
 */

export const MODEL_PLANS = ["best", "balanced", "lean"] as const;
export type ModelPlan = (typeof MODEL_PLANS)[number];

/** Roles whose mistakes cost the most: they build the product, check the work or write down what to build. */
const DEMANDING = new Set(["product", "review", "requirements"]);

/** The tier for a person under a plan: null means the runtime's default (the strongest it offers as default). */
export function planTier(plan: unknown, who: string): "light" | "lean" | null {
  const demanding = who === "ceo" || DEMANDING.has(who);
  if (plan === "balanced") return demanding ? null : "light";
  if (plan === "lean") return demanding ? "light" : "lean";
  return null;
}

/** The model a person works with: the one chosen for them, else the plan's for their runtime, else the runtime's default. */
export function plannedModel(c: Partial<CeoConfig>, who: string, runtime: string, chosen: string | null | undefined): string | null {
  if (chosen) return chosen;
  const tier = planTier((c as { model_plan?: unknown }).model_plan, who);
  const rt = RUNTIMES[runtime as keyof typeof RUNTIMES];
  return tier && rt?.tierModel ? rt.tierModel(c, tier) : null;
}
