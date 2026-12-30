import { useEffect, useRef, useState } from "react";

export type Route =
  | { view: "home" }
  | { view: "collection"; collection: string }
  | { view: "entry"; collection: string; entry: string; locale?: string }
  | { view: "schema"; collection?: string }
  | { view: "members" }
  | { view: "media"; library: string };

/** Hash routes: #/c/<collection>[/<entry>[/<locale>]], #/schema[/<collection>], #/media/<library> */
function parse(): Route {
  let parts = location.hash.replace(/^#\/?/, "").split("/");
  try {
    parts = parts.map(decodeURIComponent);
  } catch {
    // A mistyped "%" in the address: use the parts as they are.
  }
  const [kind, a, b, c] = parts;
  if (kind === "members") return { view: "members" };
  if (kind === "media" && a) return { view: "media", library: a };
  if (kind === "schema") return { view: "schema", collection: a };
  if (kind === "c" && a && b) return { view: "entry", collection: a, entry: b, locale: c };
  if (kind === "c" && a) return { view: "collection", collection: a };
  return { view: "home" };
}

/** Set while a screen that can hold unsaved edits is open: whether going to `next` would lose them. */
let losesEdits: ((next: Route) => boolean) | undefined;

/** Asks before unsaved edits are lost: on navigation inside the admin (`next`) and when the tab closes. */
export function useUnsavedGuard(check: (next?: Route) => boolean) {
  const latest = useRef(check);
  latest.current = check;
  useEffect(() => {
    const mine = (next: Route) => latest.current(next);
    losesEdits = mine;
    const onUnload = (e: BeforeUnloadEvent) => void (latest.current() && e.preventDefault());
    addEventListener("beforeunload", onUnload);
    return () => {
      if (losesEdits === mine) losesEdits = undefined;
      removeEventListener("beforeunload", onUnload);
    };
  }, []);
}

export function useRoute() {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    let hash = location.hash;
    const on = () => {
      const next = parse();
      if (losesEdits?.(next) && !confirm("Leave without saving? Your unsaved changes will be lost.")) {
        // The address has already changed: put it back. Works for links and for the Back button.
        history.pushState(null, "", hash || "#/");
        return;
      }
      hash = location.hash;
      setRoute(next);
    };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const href = (...parts: (string | undefined)[]) => "#/" + parts.filter((p): p is string => !!p).map(encodeURIComponent).join("/");
export const go = (...parts: (string | undefined)[]) => void (location.hash = href(...parts).slice(1));

/** The tab's title: "<what> · okcms". Set again when `screen` changes: a screen below may have set its own. */
export function useTitle(what?: string, screen?: string) {
  useEffect(() => void (document.title = what ? `${what} · okcms` : "okcms"), [what, screen]);
}
