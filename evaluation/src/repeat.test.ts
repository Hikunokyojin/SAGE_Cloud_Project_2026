import { describe, it, expect } from "vitest";
import { pending, stopReason, summarise, type Progress } from "./repeat";

describe("T4.3 repeated 160-case runs", () => {
  const ids = ["a", "b", "c"];

  it("lists the work not done yet, run by run, so a stopped day resumes where it stopped", () => {
    const progress: Progress = { runs: { "1": { a: { pass: true, status: "completed" } } } };
    expect(pending(progress, 2, ids)).toEqual([
      { run: 1, id: "b" }, { run: 1, id: "c" },
      { run: 2, id: "a" }, { run: 2, id: "b" }, { run: 2, id: "c" },
    ]);
  });

  it("stops the day on a used-up daily model quota or a failure, rather than scoring it", () => {
    expect(stopReason(503, { status: "busy", retryAfterSec: 3600 })).toBe("model quota used up");
    expect(stopReason(500, { status: "failed" })).toMatch(/failed/);
    expect(stopReason(503, { status: "busy", retryAfterSec: 20 })).toBeUndefined(); // a per-minute limit: wait it out
    expect(stopReason(200, { status: "completed" })).toBeUndefined();
    expect(stopReason(202, { status: "paused_for_review" })).toBeUndefined();
  });

  it("reports each run's accuracy, the spread across runs, and the cases that change between runs", () => {
    const progress: Progress = {
      runs: {
        "1": { a: { pass: true, status: "completed" }, b: { pass: true, status: "completed" }, c: { pass: false, status: "refused" } },
        "2": { a: { pass: true, status: "completed" }, b: { pass: false, status: "refused" }, c: { pass: false, status: "refused" } },
      },
    };
    const s = summarise(progress, 2, ids);
    expect(s.complete).toBe(true);
    expect(s.perRun.map((r) => r.passed)).toEqual([2, 1]);
    expect(s.mean).toBeCloseTo(0.5, 3);
    expect(s.min).toBeCloseTo(1 / 3, 3);
    expect(s.max).toBeCloseTo(2 / 3, 3);
    expect(s.alwaysPass).toEqual(["a"]);
    expect(s.neverPass).toEqual(["c"]);
    expect(s.unstable).toEqual(["b"]);
  });

  it("is not complete while any run is short", () => {
    const s = summarise({ runs: { "1": { a: { pass: true, status: "completed" } } } }, 2, ids);
    expect(s.complete).toBe(false);
    expect(s.perRun[0].cases).toBe(1);
  });
});
