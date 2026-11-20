import { describe, expect, it } from "vitest";
import { channelGroup } from "../src/server/channel.js";

describe("channelGroup", () => {
  it.each([
    [{}, "Direct"],
    [{ referrer: "www.example.com" }, "Direct"],
    [{ referrer: "blog.example.com" }, "Direct"],
    [{ referrer: "www.google.de" }, "Organic Search"],
    [{ referrer: "search.brave.com" }, "Organic Search"],
    [{ referrer: "duckduckgo.com" }, "Organic Search"],
    [{ referrer: "t.co" }, "Organic Social"],
    [{ referrer: "www.linkedin.com" }, "Organic Social"],
    [{ referrer: "m.youtube.com" }, "Organic Video"],
    [{ referrer: "www.amazon.de" }, "Organic Shopping"],
    [{ referrer: "news.other-site.org" }, "Referral"],
    [{ source: "google", medium: "cpc" }, "Paid Search"],
    [{ source: "facebook", medium: "paid_social" }, "Paid Social"],
    [{ source: "newsletter", medium: "email" }, "Email"],
    [{ source: "partner", medium: "affiliate" }, "Affiliates"],
    [{ source: "network", medium: "display" }, "Display"],
    [{ source: "network", medium: "ppc" }, "Paid Other"],
    [{ source: "flyer" }, "Unassigned"],
    [{ source: "linkedin", medium: "social" }, "Organic Social"],
  ])("%o → %s", (input, expected) => {
    expect(channelGroup(input, ["example.com"])).toBe(expected);
  });
});
