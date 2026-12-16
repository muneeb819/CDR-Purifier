import { describe, expect, it } from "vitest";
import { capName, normalizePhone, normalizeRow, normalizeState, normalizeZip, splitFullName, suggestMapping } from "@/li/normalize";

describe("phone normalization (libphonenumber)", () => {
  it("normalizes formatted US numbers to E.164 and keeps the original", () => {
    const p = normalizePhone("(212) 555-0123", "US");
    expect(p.raw).toBe("(212) 555-0123");
    expect(p.e164).toBe("+12125550123");
    const q = normalizePhone("+1 (415) 892-3401");
    expect(q.valid).toBe(true);
    expect(q.e164).toBe("+14158923401");
    expect(q.national).toBe("4158923401");
    expect(q.region).toBe("CA");
  });
  it("handles 11-digit numbers with the NANP country code", () => {
    expect(normalizePhone("14158923401").e164).toBe("+14158923401");
  });
  it("separates extensions", () => {
    const p = normalizePhone("415-892-3401 ext. 204");
    expect(p.e164).toBe("+14158923401");
    expect(p.extension).toBe("204");
    expect(p.steps).toContain("extension separated");
  });
  it("rejects missing, short and lettered input", () => {
    expect(normalizePhone("").error).toBe("missing");
    expect(normalizePhone("4158").valid).toBe(false);
    expect(normalizePhone("CALL-ME-NOW").valid).toBe(false);
    expect(normalizePhone("123-456-7890").valid).toBe(false); // area code cannot start with 1
  });
});

describe("names, states, ZIPs", () => {
  it("capitalizes without breaking compound names", () => {
    expect(capName("o'brien")).toBe("O'Brien");
    expect(capName("MCDONALD")).toBe("McDonald");
    expect(capName("mary-jane")).toBe("Mary-Jane");
  });
  it("splits full names conservatively with prefixes/suffixes", () => {
    expect(splitFullName("Dr. Mary Ann Smith Jr.")).toEqual({ prefix: "Dr", first: "Mary Ann", last: "Smith", suffix: "Jr" });
  });
  it("maps state names to USPS codes", () => {
    expect(normalizeState("new york").value).toBe("NY");
    expect(normalizeState("tx").value).toBe("TX");
  });
  it("restores leading zeros and formats ZIP+4", () => {
    expect(normalizeZip("2134").value).toBe("02134");
    expect(normalizeZip("021341234").value).toBe("02134-1234");
    expect(normalizeZip("abc").valid).toBe(false);
  });
});

describe("row mapping", () => {
  it("suggests mappings from common headers", () => {
    const m = suggestMapping(["First Name", "Last", "Phone Number", "E-mail", "Zip Code", "TrustedForm"]);
    expect(m["First Name"]).toBe("first_name");
    expect(m["Phone Number"]).toBe("phone");
    expect(m["E-mail"]).toBe("email");
    expect(m["TrustedForm"]).toBe("consent_evidence");
  });
  it("preserves custom fields and records transformation history", () => {
    const n = normalizeRow({ name: "  jane   DOE ", phone: "415.892.3401", state: "California", color: "blue" }, { name: "full_name", phone: "phone", state: "state", color: "custom" });
    expect(n.firstName).toBe("Jane");
    expect(n.lastName).toBe("Doe");
    expect(n.state).toBe("CA");
    expect(n.custom).toEqual({ color: "blue" });
    expect(n.history.phone.steps.length).toBeGreaterThan(0);
  });
});
