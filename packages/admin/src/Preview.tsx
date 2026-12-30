import type { EntryData, Field } from "@okcms/core";
import { useEffect, useRef, useState } from "react";
import { previewUrl } from "./Media.tsx";
import { hasMarksOf, previewChanges, readMessage } from "./preview.ts";

interface Props {
  url: string;
  siteUrl: string;
  collection: string;
  fields: Record<string, Field>;
  mdx: boolean;
  /** What the page was built with, as far as we know. Only values that differ from it are sent. */
  baseline: EntryData;
  current: EntryData;
  /** A marked part of the page was clicked. */
  onFocus(field: string): void;
}

type State = { kind: "loading" | "connected" | "unmarked" | "silent" } | { kind: "elsewhere"; origin: string };

/** The site's own page in a frame, showing the edits. Remount it (key) for another page or to drop the edits. */
export function Preview(props: Props) {
  const { url, siteUrl, current } = props;
  const siteOrigin = new URL(url).origin;
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(props);
  latest.current = props;
  /** Path → the value the page shows by now. */
  const sent = useRef(new Map<string, string>());
  const [state, setState] = useState<State>({ kind: "loading" });
  const connected = useRef(false);
  const [attempt, setAttempt] = useState(0);

  const update = (values: [path: string, value: object][]) => frame.current?.contentWindow?.postMessage({ okcms: "update", collection: latest.current.collection, values }, siteOrigin);
  const post = (path: string, value: object) => update([[path, value]]);

  const send = () => {
    if (!connected.current) return;
    const { fields, mdx, baseline, current } = latest.current;
    for (const [path, value] of previewChanges(fields, mdx, baseline, current, new Set(sent.current.keys()))) {
      const id = JSON.stringify(value);
      if (sent.current.get(path) === id) continue;
      sent.current.set(path, id);
      if (!("image" in value) || !value.image || /^https?:\/\//.test(value.image)) {
        post(path, "image" in value ? { image: value.image } : value);
        continue;
      }
      // The site does not have a file from the repository until it is built with it: send the file itself.
      fetch(previewUrl(value.library, value.image))
        .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
        .then(
          (image) => sent.current.get(path) === id && post(path, { image }),
          () => sent.current.get(path) === id && post(path, { image: new URL(value.image, url).href }),
        );
    }
  };

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const message = readMessage(e, frame.current?.contentWindow, siteOrigin);
      if (!message) return;
      if ("wrongOrigin" in message) return setState({ kind: "elsewhere", origin: message.wrongOrigin });
      if ("focus" in message) {
        const [collection, path] = message.focus.includes(":") ? message.focus.split(":", 2) : [latest.current.collection, message.focus];
        if (collection === latest.current.collection) latest.current.onFocus(path!.split(".")[0]!);
        return;
      }
      // Also after the page reloaded itself: it is back to its built content.
      sent.current.clear();
      connected.current = hasMarksOf(message.ready, latest.current.collection, latest.current.fields);
      update([]); // tells the page that it is okcms showing it
      setState({ kind: connected.current ? "connected" : "unmarked" });
      send();
    };
    addEventListener("message", onMessage);
    return () => removeEventListener("message", onMessage);
  }, [siteOrigin]);

  useEffect(() => {
    connected.current = false;
    setState({ kind: "loading" });
    const timer = setTimeout(() => setState((s) => (s.kind === "loading" ? { kind: "silent" } : s)), 10_000);
    return () => clearTimeout(timer);
  }, [attempt]);

  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    pending.current ??= setTimeout(() => {
      pending.current = undefined;
      send();
    }, 100);
  }, [current]);
  useEffect(
    () => () => {
      clearTimeout(pending.current);
      pending.current = undefined;
    },
    [],
  );

  if (siteOrigin === location.origin) return <p className="notice notice-error">The site address must not be the address of okcms.</p>;

  const problem =
    state.kind === "unmarked"
      ? "This page has no editable parts. If the entry is new, the site may still be building."
      : state.kind === "silent"
        ? "The page did not answer. It may not allow being shown here, or the okcms snippet is missing."
        : state.kind === "elsewhere"
          ? `The page opened at ${state.origin}, but the site address in the content model is ${siteUrl}.`
          : undefined;

  return (
    <>
      <div className="preview-bar">
        <a href={url} target="_blank" rel="noreferrer" title={url}>
          Open page
        </a>
        <span className="quiet" role="status">
          {state.kind === "loading" ? "Loading…" : ""}
        </span>
        <button className="link" type="button" onClick={() => setAttempt((n) => n + 1)}>
          Reload
        </button>
      </div>
      {problem && (
        <p className="notice notice-external" role="status">
          {problem}
        </p>
      )}
      {/* No allow-top-navigation: the page can't take over the okcms tab. No allow-forms: submitting one would leave the page. */}
      <iframe key={attempt} ref={frame} src={url} title="Preview" sandbox="allow-scripts allow-same-origin" />
    </>
  );
}
