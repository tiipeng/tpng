/**
 * How a person of the team writes: a tone the founder picks for each, or describes in own words. It goes into the
 * person's instructions as one short section; without one, the agent writes as it would anyway.
 */

export const TONES: Record<string, string> = {
  warm: "Warm and personal: short sentences, first names where they fit, a friendly word, never pushy.",
  clear: "Clear and professional: precise and polite, facts first, no small talk.",
  bold: "Bold and direct: confident and to the point, a little cheeky where it fits, never rude.",
  playful: "Playful and light: humour where it helps, emojis only where the platform expects them.",
};

/** The section for a person's instructions, or nothing without a tone. */
export function toneSection(tone: unknown): string {
  const own = typeof tone === "string" ? tone.trim() : "";
  const text = own ? TONES[own] ?? own.slice(0, 300) : "";
  return text ? `\n# How you write\n${text} This is the voice the founder chose for you, for everything you write to people.\n` : "";
}
