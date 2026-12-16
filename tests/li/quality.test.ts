import { describe, expect, it } from "vitest";
import { assessQuality, DEFAULT_WEIGHTS, type QualityInput } from "@/li/quality";

const good: QualityInput = {
  firstName: "Jane", lastName: "Doe", email: "jane@example.com", address: "1 Main St", city: "Austin", state: "TX", zip: "78701",
  country: "US", leadSource: "web", expectedCountry: "US", isDuplicate: false,
  phone: { raw: "5125550199", valid: true, e164: "+15125550199", numberType: "fixed_line_or_mobile", region: "TX", error: null, country: "US" },
};

describe("quality scoring", () => {
  it("scores a complete record highly and explains every check", () => {
    const r = assessQuality(good);
    expect(r.score).toBe(100); // ownership not evaluated: excluded from the denominator
    expect(r.category).toBe("EXCELLENT");
    expect(r.points.phone_ownership_match.evaluated).toBe(false);
    expect(r.checks.find((c) => c.id === "identity.ownership")?.status).toBe("not_evaluated");
  });
  it("marks invalid phones INVALID regardless of other fields", () => {
    const r = assessQuality({ ...good, phone: { ...good.phone!, valid: false, e164: null, error: "wrong length" } });
    expect(r.category).toBe("INVALID");
    expect(r.failed).toContain("phone.format");
  });
  it("reports missing fields and lowers the score", () => {
    const r = assessQuality({ ...good, lastName: null, address: null, zip: null, email: null });
    expect(r.missing).toEqual(expect.arrayContaining(["last_name", "address", "zip", "email"]));
    expect(r.score).toBeLessThan(80);
  });
  it("returns INSUFFICIENT_DATA when only a phone is present", () => {
    const r = assessQuality({ ...good, firstName: null, lastName: null, email: null, address: null, city: null, state: null, zip: null });
    expect(r.category).toBe("INSUFFICIENT_DATA");
  });
  it("uses configurable weights", () => {
    const r = assessQuality({ ...good, email: null }, { ...DEFAULT_WEIGHTS, email_validity: 0 });
    expect(r.score).toBe(100);
  });
  it("flags provider-verified disconnects", () => {
    expect(assessQuality({ ...good, disconnected: true }).category).toBe("INVALID");
  });
});
