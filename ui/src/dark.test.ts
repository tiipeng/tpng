import { describe, expect, it } from "vitest";
import { darkColour, darkTwin } from "./dark.js";
import styles from "./styles.css?raw";

describe("the dark appearance of HQ", () => {
  it("is one block for a dark system setting, with the dark variables first", () => {
    const dark = darkTwin(".a{color:#8E8E93}");
    expect(dark.trim().startsWith("@media (prefers-color-scheme:dark){:root{color-scheme:dark;")).toBe(true);
    expect(dark).toContain(".a{color:#98989D}");
  });

  it("twins only the colours of a rule, and only rules that have a fixed colour", () => {
    const dark = darkTwin(".card{background:#fff;padding:20px;border-radius:16px}.plain{color:var(--ink);margin:0}");
    expect(dark).toContain(".card{background:#1C1C1E}");
    expect(dark).not.toContain("padding");
    expect(dark).not.toContain(".plain");
  });

  it("keeps the media and support conditions around a twin", () => {
    const dark = darkTwin("@media (max-width:720px){.x{background:#F2F2F4}@supports (gap:1px){.y{color:#FF3B30}}}");
    expect(dark).toContain("@media (max-width:720px){.x{background:#2C2C2E}@supports (gap:1px){.y{color:#FF6961}}}");
  });

  it("leaves the light variables, keyframes and comments out", () => {
    const dark = darkTwin(":root{--card:#FFFFFF}/* a note {#fff} */@keyframes p{from{color:#fff}}.z{color:#C7C7CC}");
    expect(dark).not.toContain("--card:#FFFFFF");
    expect(dark).not.toContain("@keyframes");
    expect(dark).toContain(".z{color:#636366}");
  });

  it("turns white text on the ink colour dark, since the ink turns light", () => {
    expect(darkColour("#fff", "color", ".pillbtn.pri")).toBe("#1D1D1F");
    expect(darkColour("#fff", "color", ".lnowtag")).toBe("#fff");
    expect(darkColour("#fff", "background", ".segsm button.on")).toBe("#5A5A5E");
    expect(darkColour("#fff", "background", ".sw::after")).toBe("#fff");
    expect(darkColour("#1877F2", "background", ".plat.facebook")).toBe("#1877F2");
  });

  it("a field on the page colour inside a card is lifted above the card, the page itself stays black", () => {
    const dark = darkTwin("body{background:var(--bg)}.sheet textarea{background:var(--bg)}");
    expect(dark).not.toContain("body{");
    expect(dark).toContain(".sheet textarea{background:#2C2C2E}");
  });

  it("the stylesheet of HQ gives a dark twin that parses back to balanced braces", () => {
    expect(styles.length).toBeGreaterThan(10000);
    const dark = darkTwin(styles);
    expect(dark.split("{").length).toBe(dark.split("}").length);
    expect(dark).toContain(".pillbtn.pri{");
  });
});
