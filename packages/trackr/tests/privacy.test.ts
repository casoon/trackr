import { describe, expect, it } from "vitest";
import {
  anonymizeIp,
  applyPrivacy,
  createSessionId,
  resolvePrivacyConfig,
  sanitizeProps,
  stripPii,
} from "../src/server/privacy.js";

describe("anonymizeIp", () => {
  it("removes last octet from IPv4", () => {
    expect(anonymizeIp("192.168.1.99")).toBe("192.168.1.0");
  });

  it("handles all zeros IPv4", () => {
    expect(anonymizeIp("0.0.0.0")).toBe("0.0.0.0");
  });

  it("truncates IPv6 to first 4 groups", () => {
    const result = anonymizeIp("2001:db8:85a3:0:0:8a2e:370:7334");
    expect(result).toBe("2001:db8:85a3:0::");
  });

  it("handles short IPv6", () => {
    const result = anonymizeIp("::1");
    expect(result).toMatch(/::/);
  });

  it.each([
    ["2001:db8::1", "2001:db8:0:0::"],
    ["2001:db8:1:2::9", "2001:db8:1:2::"],
    ["2001:db8::1:2:3:4:5", "2001:db8:0:1::"],
    ["::1", "0:0:0:0::"],
    ["fe80::", "fe80:0:0:0::"],
  ])("cuts the compressed IPv6 %s to its network", (ip, network) => {
    expect(anonymizeIp(ip)).toBe(network);
  });
});

describe("stripPii", () => {
  it("removes email param from URL", () => {
    const result = stripPii("/page?email=user@example.com&ref=home");
    expect(result).not.toContain("email");
    expect(result).toContain("ref=home");
  });

  it("removes token param", () => {
    const result = stripPii("/reset?token=abc123&lang=de");
    expect(result).not.toContain("token");
    expect(result).toContain("lang=de");
  });

  it("removes password param", () => {
    const result = stripPii("/login?password=secret");
    expect(result).not.toContain("password");
  });

  it("removes key param", () => {
    const result = stripPii("/api?key=sk-abc123");
    expect(result).not.toContain("key");
  });

  it("removes firstname and lastname params", () => {
    const result = stripPii("/signup?firstname=John&lastname=Doe&plan=pro");
    expect(result).not.toContain("firstname");
    expect(result).not.toContain("lastname");
    expect(result).toContain("plan=pro");
  });

  it("removes user_id and uid params", () => {
    const result = stripPii("/profile?user_id=123&tab=settings");
    expect(result).not.toContain("user_id");
    expect(result).toContain("tab=settings");
  });

  it("removes ssn and address params", () => {
    const result = stripPii("/form?ssn=123-45-6789&address=Main+St&step=2");
    expect(result).not.toContain("ssn");
    expect(result).not.toContain("address");
    expect(result).toContain("step=2");
  });

  it("leaves non-PII params untouched", () => {
    const result = stripPii("/shop?category=shoes&sort=price");
    expect(result).toContain("category=shoes");
    expect(result).toContain("sort=price");
  });

  it("redacts email in URL path", () => {
    const result = stripPii("/user/john@example.com/profile");
    expect(result).not.toContain("john@example.com");
    expect(result).toContain("[redacted]");
    expect(result).toContain("/profile");
  });

  it("redacts multiple emails in URL path", () => {
    const result = stripPii("/compare/a@b.com/vs/c@d.com");
    expect(result).not.toContain("a@b.com");
    expect(result).not.toContain("c@d.com");
  });

  it.each([
    "/search?q=jane@example.com",
    "/search?q=jane%40example.com&page=2",
    "/user/jane%40example.com/profile",
    "/user/jane%2540example.com",
    "/unsubscribe?jane@example.com",
    "//jane@example.com:x/",
  ])("redacts the email in %s", (url) => {
    const result = stripPii(url);
    expect(result).not.toMatch(/jane|example\.com/);
    expect(result).toContain("[redacted]");
  });

  it("treats path-like strings as paths (no crash)", () => {
    const result = stripPii("not-a-url");
    expect(typeof result).toBe("string");
    expect(result).not.toContain("password");
  });
});

describe("applyPrivacy", () => {
  const event = {
    type: "pageview" as const,
    url: "/",
    ts: 1,
    referrer: "https://mail.example/read?token=abc&to=jane%40example.com&p=1",
    utm: { source: "news", content: "jane@example.com" },
  };

  it("cleans the referrer and the UTM values", () => {
    const result = applyPrivacy(event, { stripPii: true });
    expect(result.referrer).toBe("https://mail.example/read?to=[redacted]&p=1");
    expect(result.utm).toEqual({ source: "news", content: "[redacted]" });
  });

  it("leaves a referrer hostname as it is", () => {
    const result = applyPrivacy(
      { ...event, referrer: "www.google.com" },
      { stripPii: true },
    );
    expect(result.referrer).toBe("www.google.com");
  });

  it("changes nothing with stripPii off", () => {
    expect(applyPrivacy(event, { stripPii: false })).toEqual(event);
  });
});

describe("sanitizeProps", () => {
  it("redacts value for PII key: email", () => {
    const result = sanitizeProps({ email: "user@example.com", page: "/home" });
    expect(result.email).toBe("[redacted]");
    expect(result.page).toBe("/home");
  });

  it("redacts value for PII key: user_id", () => {
    const result = sanitizeProps({ user_id: "abc-123" });
    expect(result.user_id).toBe("[redacted]");
  });

  it("redacts value for PII key: password", () => {
    const result = sanitizeProps({ password: "s3cret!" });
    expect(result.password).toBe("[redacted]");
  });

  it("redacts email pattern in string value", () => {
    const result = sanitizeProps({ note: "contact john@example.com for info" });
    expect(result.note).not.toContain("john@example.com");
    expect(result.note).toContain("[redacted]");
  });

  it("leaves numeric and boolean values untouched", () => {
    const result = sanitizeProps({ count: 42, active: true });
    expect(result.count).toBe(42);
    expect(result.active).toBe(true);
  });

  it("leaves clean string values untouched", () => {
    const result = sanitizeProps({ plan: "pro", source: "google" });
    expect(result.plan).toBe("pro");
    expect(result.source).toBe("google");
  });
});

describe("resolvePrivacyConfig", () => {
  it("returns defaults when config is undefined", () => {
    const result = resolvePrivacyConfig(undefined);
    expect(result.anonymizeIp).toBe(true);
    expect(result.stripPii).toBe(true);
  });

  it("preserves explicit false overrides", () => {
    const result = resolvePrivacyConfig({ stripPii: false });
    expect(result.anonymizeIp).toBe(true);
    expect(result.stripPii).toBe(false);
  });

  it("preserves explicit values", () => {
    const result = resolvePrivacyConfig({
      anonymizeIp: false,
      stripPii: false,
    });
    expect(result.anonymizeIp).toBe(false);
    expect(result.stripPii).toBe(false);
  });
});

describe("createSessionId", () => {
  const base = {
    ip: "192.168.1.23",
    ua: "Mozilla/5.0",
    salt: "s1",
    siteId: "site",
  };

  it("is 16 hex characters and deterministic for the same inputs", async () => {
    const a = await createSessionId(base);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await createSessionId({ ...base })).toBe(a);
  });

  it("differs by salt, site, IP and UA", async () => {
    const a = await createSessionId(base);
    expect(await createSessionId({ ...base, salt: "s2" })).not.toBe(a);
    expect(await createSessionId({ ...base, siteId: "other" })).not.toBe(a);
    expect(await createSessionId({ ...base, ip: "192.168.2.23" })).not.toBe(a);
    expect(await createSessionId({ ...base, ua: "Firefox" })).not.toBe(a);
  });

  it("with anonymizeIp, ignores the host part of the IP", async () => {
    const a = await createSessionId({ ...base, anonymizeIp: true });
    const b = await createSessionId({
      ...base,
      ip: "192.168.1.99",
      anonymizeIp: true,
    });
    expect(a).toBe(b);
  });
});
