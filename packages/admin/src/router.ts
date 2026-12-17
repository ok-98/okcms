import { useEffect, useState } from "react";

export type Route =
  | { view: "home" }
  | { view: "collection"; collection: string }
  | { view: "entry"; collection: string; entry: string; locale?: string }
  | { view: "schema"; collection?: string }
  | { view: "members" }
  | { view: "media"; library: string };

/** Hash routes: #/c/<collection>[/<entry>[/<locale>]], #/schema[/<collection>], #/media/<library> */
function parse(): Route {
  const [kind, a, b, c] = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if (kind === "members") return { view: "members" };
  if (kind === "media" && a) return { view: "media", library: a };
  if (kind === "schema") return { view: "schema", collection: a };
  if (kind === "c" && a && b) return { view: "entry", collection: a, entry: b, locale: c };
  if (kind === "c" && a) return { view: "collection", collection: a };
  return { view: "home" };
}

export function useRoute() {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const href = (...parts: (string | undefined)[]) => "#/" + parts.filter((p): p is string => !!p).map(encodeURIComponent).join("/");
export const go = (...parts: (string | undefined)[]) => void (location.hash = href(...parts).slice(1));
