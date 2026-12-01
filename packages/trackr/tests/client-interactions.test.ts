import { afterEach, describe, expect, it, vi } from "vitest";
import { observeInteractions } from "../src/client/interactions.js";

class Link {
  constructor(public href: string) {}
  closest() {
    return this;
  }
  hasAttribute() {
    return false;
  }
}

class Form {
  dataset = { trackrForm: "contact" };
  inputs = { email: "private@example.com", phone: "+49123456" };
}

afterEach(() => vi.unstubAllGlobals());

describe("optional interaction observers", () => {
  it("sends only coarse link attributes and explicit static form labels", () => {
    const events = new EventTarget();
    vi.stubGlobal("document", events);
    vi.stubGlobal("location", new URL("https://www.example.com/"));
    vi.stubGlobal("Element", Link);
    vi.stubGlobal("HTMLFormElement", Form);
    const dispatch = (type: string, target: Link | Form) => {
      const event = new Event(type);
      Object.defineProperty(event, "target", { value: target });
      events.dispatchEvent(event);
    };

    const track = vi.fn();
    const stop = observeInteractions(track, {
      mailto: true,
      tel: true,
      outbound: true,
      download: true,
      form: true,
      ownHosts: ["example.com"],
    });
    dispatch("click", new Link("mailto:private@example.com"));
    dispatch("click", new Link("tel:+49123456"));
    dispatch("click", new Link("https://docs.example.com/private.pdf?token=x"));
    dispatch("click", new Link("https://external.example/private?token=x"));
    dispatch("click", new Link("https://192.0.2.1/private"));
    dispatch("submit", new Form());
    stop();
    dispatch("click", new Link("mailto:private@example.com"));

    expect(track.mock.calls).toEqual([
      ["mailto_click"],
      ["tel_click"],
      ["file_download", { extension: "pdf" }],
      ["outbound_click", { target_host: "external.example" }],
      ["form_submit", { form_id: "contact" }],
    ]);
  });
});
