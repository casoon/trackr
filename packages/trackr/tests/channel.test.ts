import { describe, expect, it } from "vitest";
import {
  type ChannelInput,
  channelGroup,
  detailedSource,
} from "../src/server/channel.js";

describe("channelGroup", () => {
  it("treats sibling subdomains as internal when the site uses a www domain", () => {
    expect(
      channelGroup({ referrer: "Insights.EXAMPLE.com." }, ["www.example.com"]),
    ).toBe("Direct");
  });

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

describe("detailedSource", () => {
  it.each([
    "chatgpt.com",
    "chat.openai.com",
    "openai.com",
    "perplexity.ai",
    "claude.ai",
    "anthropic.com",
    "copilot.microsoft.com",
    "gemini.google.com",
    "bard.google.com",
    "you.com",
    "phind.com",
    "kagi.com",
    "poe.com",
    "meta.ai",
    "grok.com",
    "deepseek.com",
    "mistral.ai",
  ])("recognizes %s as an AI source", (referrer) => {
    expect(detailedSource({ referrer })).toBe("AI Search & Assistants");
  });

  it.each<[ChannelInput, string]>([
    [
      { source: " CHATGPT.COM ", referrer: "github.com" },
      "AI Search & Assistants",
    ],
    [
      { source: "newsletter", medium: "email", referrer: "chatgpt.com" },
      "Other",
    ],
    [
      { referrer: "https://www.google.co.uk/search?q=test" },
      "Google Organic Search",
    ],
    [{ source: "google", medium: "organic" }, "Google Organic Search"],
    [{ referrer: "search.brave.com" }, "Other Search Engines"],
    [{ referrer: "search.yahoo.co.jp" }, "Other Search Engines"],
    [{ source: "unlisted", medium: "organic" }, "Other Search Engines"],
    [{ source: "google", medium: "cpc" }, "Paid Campaigns"],
    [{ source: "linkedin", medium: "paid_social" }, "Paid Campaigns"],
    [{ source: "network", medium: "ads" }, "Paid Campaigns"],
    [{ referrer: "https://docs.github.com/path" }, "GitHub"],
    [{ referrer: "lnkd.in" }, "LinkedIn"],
    [{ referrer: "youtube.com" }, "Social Media"],
    [{ source: "(direct)", medium: "(none)" }, "Direct"],
    [{ referrer: "blog.example.com" }, "Direct"],
    [{ referrer: "chatgpt.com.example.org" }, "External Referrals"],
    [{ referrer: "google.de.example.org" }, "External Referrals"],
    [{ referrer: "github.com.example.org" }, "External Referrals"],
    [{ referrer: "example.org/case" }, "External Referrals"],
  ])("%o → %s", (input, expected) => {
    expect(detailedSource(input, ["www.example.com"])).toBe(expected);
  });
});
