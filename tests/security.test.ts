import { afterEach, describe, expect, it } from "vitest";
import { can, hashPassword, passwordProblem, requiredPermission, verifyPassword } from "@/lib/auth";
import { assertPortAllowed, assertUrlAllowed, inCidr, redactConfig, resolveInbox, senderAllowed } from "@/lib/source-guard";

const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
});

describe("route permissions", () => {
  it("keeps only health and login public", () => {
    expect(requiredPermission("GET", "/api/health")).toBeNull();
    expect(requiredPermission("POST", "/api/auth/login")).toBeNull();
    expect(requiredPermission("GET", "/api/stats")).toBe("read");
  });

  it("makes destructive and source routes admin-only", () => {
    expect(requiredPermission("DELETE", "/api/data")).toBe("admin");
    expect(requiredPermission("POST", "/api/sources/x/start")).toBe("admin");
    expect(requiredPermission("POST", "/api/admin/keys")).toBe("admin");
    expect(requiredPermission("PUT", "/api/anything-new")).toBe("admin");
  });

  it("lets ingest keys push and predict but not read", () => {
    expect(can("ingest", requiredPermission("POST", "/api/ingest/webhook")!)).toBe(true);
    expect(can("ingest", requiredPermission("POST", "/api/predict/before-submit")!)).toBe(true);
    expect(can("ingest", requiredPermission("GET", "/api/stats")!)).toBe(false);
    expect(can("viewer", requiredPermission("POST", "/api/ingest/file")!)).toBe(false);
    expect(can("operator", requiredPermission("DELETE", "/api/data")!)).toBe(false);
  });
});

describe("passwords", () => {
  it("hashes and verifies", async () => {
    const h = await hashPassword("correct horse battery");
    expect(h.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("wrong", h)).toBe(false);
  });

  it("requires 12+ characters", () => {
    expect(passwordProblem("short")).not.toBeNull();
    expect(passwordProblem("long-enough-pw")).toBeNull();
  });
});

describe("source guards", () => {
  it("blocks cloud metadata and private hosts unless allow-listed", async () => {
    await expect(assertUrlAllowed("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(/blocked/);
    await expect(assertUrlAllowed("http://10.0.0.5/cdr")).rejects.toThrow(/private/);
    await expect(assertUrlAllowed("http://127.0.0.1:5432/")).rejects.toThrow(/private/);
    process.env.CDR_SOURCE_ALLOW_HOSTS = "10.0.0.0/24";
    await expect(assertUrlAllowed("http://10.0.0.5/cdr")).resolves.toBeUndefined();
    process.env.CDR_SOURCE_ALLOW_HOSTS = "169.254.169.254";
    await expect(assertUrlAllowed("http://169.254.169.254/")).rejects.toThrow(/blocked/);
  });

  it("rejects non-http schemes", async () => {
    await expect(assertUrlAllowed("file:///etc/passwd")).rejects.toThrow(/must use/);
  });

  it("keeps folder sources inside the inbox root", () => {
    process.env.CDR_INBOX_ROOT = "/tmp/cdr-inbox-test";
    expect(resolveInbox("vicidial")).toBe("/tmp/cdr-inbox-test/vicidial");
    expect(() => resolveInbox("../../etc")).toThrow(/inside/);
    expect(() => resolveInbox("/etc")).toThrow(/inside/);
  });

  it("disables listeners unless ports and senders are configured", () => {
    expect(() => assertPortAllowed(5060)).toThrow(/disabled/);
    process.env.CDR_LISTEN_PORTS = "5060,6000-6010";
    expect(() => assertPortAllowed(5060)).toThrow(/CDR_ALLOW_IPS/);
    process.env.CDR_ALLOW_IPS = "10.0.0.0/8";
    expect(() => assertPortAllowed(6005)).not.toThrow();
    expect(() => assertPortAllowed(22)).toThrow(/not in/);
    expect(senderAllowed("::ffff:10.1.2.3")).toBe(true);
    expect(senderAllowed("8.8.8.8")).toBe(false);
  });

  it("matches CIDRs and redacts secrets", () => {
    expect(inCidr("192.168.1.9", "192.168.1.0/24")).toBe(true);
    expect(inCidr("192.168.2.9", "192.168.1.0/24")).toBe(false);
    expect(redactConfig({ url: "u", token: "abc", headers: { a: 1 } })).toEqual({ url: "u", token: "••••••", headers: "••••••" });
  });
});
