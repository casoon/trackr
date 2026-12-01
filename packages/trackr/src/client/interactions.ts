export interface AutoTrackOptions {
  mailto?: boolean;
  tel?: boolean;
  outbound?: boolean;
  download?: boolean;
  form?: boolean;
  /** Other hostnames of this site, to exclude from outbound clicks. */
  ownHosts?: string[];
}

type Track = (name: string, props?: Record<string, string>) => void;
const EXTENSIONS = /\.(pdf|zip|csv|docx?|xlsx?|pptx?|epub|tar|gz|dmg|exe)$/i;

/** Registers optional interaction observers. Returns a cleanup function. */
export function observeInteractions(
  track: Track,
  options: AutoTrackOptions,
): () => void {
  const click = (event: MouseEvent) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[href]");
    if (!link) return;
    let destination: URL;
    try {
      destination = new URL(link.href, location.href);
    } catch {
      return;
    }
    if (destination.protocol === "mailto:") {
      if (options.mailto) track("mailto_click");
      return;
    }
    if (destination.protocol === "tel:") {
      if (options.tel) track("tel_click");
      return;
    }
    if (destination.protocol !== "http:" && destination.protocol !== "https:")
      return;

    const extension = EXTENSIONS.exec(destination.pathname)?.[1]?.toLowerCase();
    if (options.download && (link.hasAttribute("download") || extension)) {
      track("file_download", extension ? { extension } : undefined);
    }
    if (options.outbound) {
      const host = destination.hostname.toLowerCase().replace(/^www\./, "");
      const internal = [location.hostname, ...(options.ownHosts ?? [])].some(
        (value) => {
          const own = value.toLowerCase().replace(/^www\./, "");
          return host === own || host.endsWith(`.${own}`);
        },
      );
      if (!internal && !/^(?:\[|\d+(?:\.\d+){3}$)/.test(host)) {
        track("outbound_click", { target_host: host });
      }
    }
  };
  const submit = (event: SubmitEvent) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    const id = event.target.dataset.trackrForm;
    track(
      "form_submit",
      id && /^[a-z0-9_-]{1,64}$/i.test(id) ? { form_id: id } : undefined,
    );
  };

  if (options.mailto || options.tel || options.download || options.outbound) {
    document.addEventListener("click", click);
  }
  if (options.form) document.addEventListener("submit", submit);
  return () => {
    document.removeEventListener("click", click);
    document.removeEventListener("submit", submit);
  };
}
