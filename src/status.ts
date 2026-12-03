import type { DatabaseOptions } from "./index.js";

const ENGINE = "https://database.ausjan.com";
const NOTICES = "https://database.whop.site";
const QUIET_MS = 3_600_000;

type Status = { state: "ok" | "near" | "full"; owner?: boolean; plan?: string; limit?: string | null; percent?: number | null };
type Layout = { width: number; height: number; modal: boolean };

export type StatusOptions = { appId: string; token?: DatabaseOptions["token"]; url?: string };

/**
 * Keeps the people on a site informed about its database's plan. The owner of the business, signed in, sees a notice
 * when the usage is near a limit. Everyone sees one when a limit is reached. The notice is a frame from
 * database.whop.site, and a person who closes it does not see it again for an hour.
 *
 * Call it once in the browser. It returns a function that removes the notice.
 */
export function watchStatus({ appId, token, url = ENGINE }: StatusOptions): () => void {
  if (typeof window === "undefined") return () => {};

  const quietKey = `whop-database:quiet:${appId}`;
  const frame = document.createElement("iframe");
  const shade = document.createElement("div");
  let stopped = false;

  const remove = () => {
    stopped = true;
    window.removeEventListener("message", onMessage);
    frame.remove();
    shade.remove();
  };

  const place = ({ width, height, modal }: Layout) => {
    const fitted = `width:${Math.min(width, window.innerWidth - 24)}px;height:${Math.min(height, window.innerHeight - 24)}px;`;
    const position = modal ? "top:50%;left:50%;transform:translate(-50%,-50%);" : "right:16px;bottom:16px;";
    frame.style.cssText = `position:fixed;z-index:2147483647;border:0;border-radius:6px;box-shadow:0 12px 40px rgba(0,0,0,.35);color-scheme:light dark;${fitted}${position}`;
    shade.style.cssText = `position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.6);display:${modal ? "block" : "none"};`;
  };

  function onMessage(event: MessageEvent) {
    if (event.origin !== NOTICES || event.source !== frame.contentWindow || event.data?.source !== "whop-database") return;
    if (event.data.type === "layout") place(event.data as Layout);
    if (event.data.type === "close") {
      localStorage.setItem(quietKey, String(Date.now()));
      remove();
    }
  }

  const show = async () => {
    if (Date.now() - Number(localStorage.getItem(quietKey) ?? 0) < QUIET_MS) return;
    const bearer = typeof token === "function" ? await token() : (token ?? null);
    const response = await fetch(`${url}/v1/apps/${appId}/status`, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });
    if (!response.ok) return;
    const status = (await response.json()) as Status;
    if (status.state === "ok" || stopped) return;

    const details = { app: appId, state: status.state, owner: String(status.owner === true), plan: status.plan ?? "", limit: status.limit ?? "", percent: String(status.percent ?? ""), site: window.location.hostname };
    frame.src = `${NOTICES}/embed/notice?${new URLSearchParams(details)}`;
    frame.title = "Database plan";
    frame.allow = "payment";
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;";
    window.addEventListener("message", onMessage);
    document.body.append(shade, frame);
  };

  // A notice must never break the site that shows it, so a failure here shows nothing.
  show().catch(() => {});
  return remove;
}
