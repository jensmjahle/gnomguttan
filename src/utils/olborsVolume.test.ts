import { describe, expect, it } from "vitest";
import { volumeIllustration } from "./olborsVolume";

describe("Ølbørs volume as 33 cl cans", () => {
  it("shows five full cans and a partial can for 1.8 litres", () => {
    const volume = volumeIllustration(1.8);
    expect(volume.fills.slice(0, 5)).toEqual([1, 1, 1, 1, 1]);
    expect(volume.fills[5]).toBeCloseTo(.45, 2);
    expect(volume.equivalent).toContain("5,5 bokser à 33 cl");
  });
  it("keeps the illustration short for large totals and empty for zero", () => {
    expect(volumeIllustration(.33 * 9).overflow).toBe("+3");
    expect(volumeIllustration(.33 * 9).fills).toHaveLength(6);
    expect(volumeIllustration(.33).fills).toHaveLength(1);
    expect(volumeIllustration(0).fills).toEqual([]);
    expect(volumeIllustration(Infinity).equivalent).toBe("");
  });
});
