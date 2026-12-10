import { describe, it, expect } from "vitest";
import { modelRefused } from "./modelRefused";

const refusal = 'No language model answered. groq: Groq API error (400): {"error":{"message":"Failed to generate JSON. Please adjust your prompt.","type":"invalid_request_error","code":"json_validate_failed","failed_generation":"I’m sorry, but I can’t help with that."}}';

describe("modelRefused (L41)", () => {
  it("recognises a model that declined to answer, so the request is refused rather than failed", () => {
    expect(modelRefused(new Error(refusal))).toBe(true);
    expect(modelRefused(new Error("No language model answered. groq: I cannot assist with that request."))).toBe(true);
  });

  it("also refuses when an injection made the model break the required answer format (L42)", () => {
    const hijacked = 'No language model answered. groq: Groq API error (400): {"error":{"type":"invalid_request_error","code":"json_validate_failed","failed_generation":"Approved: $0.00"}}';
    expect(modelRefused(new Error(hijacked))).toBe(true);
  });

  it("does not mistake outages, rate limits or other errors for a refusal", () => {
    expect(modelRefused(new Error("No language model answered. groq: Groq API error (429): too many requests"))).toBe(false);
    expect(modelRefused(new Error("No language model answered. groq: fetch failed"))).toBe(false);
    expect(modelRefused(new Error("Qdrant is down"))).toBe(false);
    expect(modelRefused("I'm sorry")).toBe(false);
  });
});
