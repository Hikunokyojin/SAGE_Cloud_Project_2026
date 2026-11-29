// T4.3: 95% intervals and paired significance tests on single-run results.
import { describe, it, expect } from "vitest";
import { wilson, mcnemarExact } from "./stats";

describe("wilson", () => {
  it("matches the textbook 95% interval for 143 of 160", () => {
    const [lo, hi] = wilson(143, 160);
    expect(lo).toBeCloseTo(0.836, 3);
    expect(hi).toBeCloseTo(0.933, 3);
  });
  it("stays inside 0..1 at the edges", () => {
    expect(wilson(0, 20)[0]).toBe(0);
    expect(wilson(20, 20)[1]).toBeCloseTo(1, 10);
    expect(wilson(20, 20)[0]).toBeCloseTo(0.839, 3);
  });
});

describe("mcnemarExact", () => {
  it("is 1 when the two conditions disagree equally", () => {
    expect(mcnemarExact(3, 3)).toBeCloseTo(1, 10);
  });
  it("gives the exact two-sided binomial p-value", () => {
    expect(mcnemarExact(0, 6)).toBeCloseTo(0.03125, 6);
    expect(mcnemarExact(1, 8)).toBeCloseTo(0.0390625, 6);
  });
  it("is 1 with no disagreements", () => {
    expect(mcnemarExact(0, 0)).toBe(1);
  });
});
