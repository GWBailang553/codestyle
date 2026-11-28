import { describe, expect, it } from "vitest";
import { RequestGate } from "../src/scorer/protocol";

describe("request gate", () => {
  it("accepts only the current request", () => {
    const gate = new RequestGate();
    const first = gate.start();
    const second = gate.start();

    expect(gate.accepts(first)).toBe(false);
    expect(gate.accepts(second)).toBe(true);
  });

  it("cancels exactly the current request and ignores stale completions", () => {
    const gate = new RequestGate();
    const request = gate.start();

    expect(gate.cancel()).toBe(request);
    expect(gate.accepts(request)).toBe(false);
    gate.finish(request);
    expect(gate.accepts(request)).toBe(false);
  });

  it("finishes only the matching request", () => {
    const gate = new RequestGate();
    const first = gate.start();
    const second = gate.start();

    gate.finish(first);
    expect(gate.accepts(second)).toBe(true);
    gate.finish(second);
    expect(gate.accepts(second)).toBe(false);
  });
});
