import type { DatabaseOptions } from "./index.js";
import { SITE_ORIGINS } from "./site.js";

const ENGINE = "https://database.ausjan.com";

type Layout = { width: number; height: number; modal: boolean };

export type StatusOptions = { appId: string; token?: DatabaseOptions["token"]; url?: string };

/**
 * Keeps the people on a site informed about its database's plan. The database service decides who sees a notice and
 * when: for example the signed-in owner near a limit, and everyone when a limit is reached. The notice is a frame
 * from the dashboard site. This code only shows, sizes and removes that frame, as the frame asks.
 *
 * Call it once in the browser. It returns a function that removes the notice.
 */
export function watchStatus({ appId, token, url = ENGINE }: StatusOptions): () => void {
  if (typeof window === "undefined") return () => {};

  const quietUntilKey = `whop-database:quiet-until:${appId}`;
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
    if (!SITE_ORIGINS.includes(event.origin) || event.source !== frame.contentWindow || event.data?.source !== "whop-database") return;
    if (event.data.type === "layout") place(event.data as Layout);
    if (event.data.type === "close") {
      localStorage.setItem(quietUntilKey, String(Date.now() + Number(event.data.quiet_ms)));
      remove();
    }
  }

  const show = async () => {
    if (Date.now() < Number(localStorage.getItem(quietUntilKey))) return;
    const bearer = typeof token === "function" ? await token() : (token ?? null);
    const response = await fetch(`${url}/v1/apps/${appId}/status`, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });
    if (!response.ok) return;
    const { notice } = (await response.json()) as { notice: string | null };
    const page = notice && new URL(notice, SITE_ORIGINS[0]);
    if (!page || !SITE_ORIGINS.includes(page.origin) || stopped) return;

    frame.src = page.href;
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
