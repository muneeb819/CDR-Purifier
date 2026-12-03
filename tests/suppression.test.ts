import { describe, expect, it } from "vitest";
import { phoneFromLine, phonesFromText } from "@/lib/suppression";

describe("suppression file parsing", () => {
  it("reads FTC area-code,number lines, CSVs and plain numbers", () => {
    expect(phoneFromLine("212,5551234")).toBe("2125551234");
    expect(phoneFromLine("(212) 555-1234")).toBe("2125551234");
    expect(phoneFromLine("+1 212 555 1234")).toBe("2125551234");
    expect(phoneFromLine("John,Smith,2125551234,NY")).toBe("2125551234");
    expect(phoneFromLine("phone_number")).toBeNull();
  });

  it("dedupes and skips junk", () => {
    const { phones, skipped } = phonesFromText("phone\n2125551234\n212-555-1234\n123\n0125551234\n");
    expect(phones).toEqual(["2125551234"]);
    expect(skipped).toBe(3);
  });
});
