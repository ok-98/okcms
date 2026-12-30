import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

const CMS = "https://cms.example.com";

/** Just enough of an element for the script: attributes, content and the lookups it makes. */
class El {
  attrs: Record<string, string>;
  html: string;
  children: El[];
  css: Record<string, string> = {};
  style = {
    setProperty: (n: string, v: string, priority = "") => void (this.css[n] = `${v} ${priority}`.trim()),
    getPropertyPriority: (n: string) => (this.css[n]?.endsWith("important") ? "important" : ""),
    removeProperty: (n: string) => void delete this.css[n],
  };
  constructor(attrs: Record<string, string> = {}, html = "", children: El[] = []) {
    [this.attrs, this.html, this.children] = [attrs, html, children];
  }
  get textContent() {
    return this.html;
  }
  set textContent(v: string) {
    this.html = v.replaceAll("<", "&lt;");
  }
  get innerHTML() {
    return this.html;
  }
  set innerHTML(v: string) {
    this.html = v;
  }
  getAttribute = (n: string) => this.attrs[n] ?? null;
  setAttribute = (n: string, v: string) => void (this.attrs[n] = v);
  removeAttribute = (n: string) => void delete this.attrs[n];
  matches = (sel: string) => sel === this.attrs.tag;
  querySelector = (sel: string) => this.children.find((c) => c.matches(sel)) ?? null;
  closest = (sel: string): El | null => (sel === "[data-okcms]" ? ("data-okcms" in this.attrs ? this : null) : sel.startsWith("a[") ? (this.attrs.tag === "a" ? this : null) : null);
}

function run(marks: El[], framed = true) {
  const posted: { data: any; origin: string }[] = [];
  const listeners: Record<string, ((e: any) => void)[]> = {};
  const observers: (() => void)[] = [];
  const parent = { postMessage: (data: unknown, origin: string) => posted.push({ data: structuredClone(data), origin }) };
  const window: any = { addEventListener: (type: string, fn: () => void) => (listeners[type] ??= []).push(fn) };
  window.parent = framed ? parent : window;
  const document = { currentScript: { src: `${CMS}/preview.js` }, readyState: "loading", documentElement: {}, querySelectorAll: () => marks };
  class MutationObserver {
    constructor(fn: () => void) {
      observers.push(fn);
    }
    observe() {}
    disconnect() {}
  }
  runInNewContext(readFileSync(new URL("../public/preview.js", import.meta.url), "utf8"), { window, document, URL, Blob, Map, WeakMap, MutationObserver });
  const fire = (type: string, e: any = {}) => listeners[type]?.forEach((fn) => fn(e));
  const update = (values: unknown[], over: object = {}, collection = "posts") => fire("message", { origin: CMS, source: parent, data: { okcms: "update", collection, values }, ...over });
  return { posted, listeners, observers, fire, update };
}

test("does nothing outside a frame", () => {
  const page = run([new El({ "data-okcms": "title" })], false);
  expect(page.listeners).toEqual({});
  expect(page.posted).toEqual([]);
});

test("reports its marks to okcms only, once the page has loaded", () => {
  const page = run([new El({ "data-okcms": "title" }), new El({ "data-okcms": "settings:siteName" })]);
  expect(page.posted).toEqual([]);
  page.fire("load");
  expect(page.posted).toEqual([{ data: { okcms: "ready", marks: ["title", "settings:siteName"] }, origin: CMS }]);
});

test("takes updates only from the okcms window around it", () => {
  const title = new El({ "data-okcms": "title" }, "Old");
  const page = run([title]);
  page.update([["title", { text: "New" }]], { origin: "https://evil.example" });
  page.update([["title", { text: "New" }]], { source: {} });
  expect(title.html).toBe("Old");
  page.update([["title", { text: "New" }]]);
  expect(title.html).toBe("New");
});

test("text stays text, bodies are HTML", () => {
  const [title, body] = [new El({ "data-okcms": "title" }), new El({ "data-okcms": "body" })];
  run([title, body]).update([["title", { text: "<b>x" }], ["body", { html: "<p>x</p>" }]]);
  expect(title.html).toBe("&lt;b>x");
  expect(body.html).toBe("<p>x</p>");
});

test("a mark can name its collection", () => {
  const [plain, named] = [new El({ "data-okcms": "title" }, "Old"), new El({ "data-okcms": "settings:title" }, "Old")];
  const page = run([plain, named]);
  page.update([["title", { text: "New" }]]);
  expect([plain.html, named.html]).toEqual(["New", "Old"]);
  page.update([["title", { text: "Site" }]], {}, "settings");
  expect(named.html).toBe("Site");
});

test("images: new source without the old variants, hidden when removed", () => {
  const img = new El({ tag: "img", src: "/a.png", srcset: "/a-2x.png 2x" });
  const page = run([new El({ "data-okcms": "cover" }, "", [img])]);
  page.update([["cover", { image: "https://cdn.example/b.png" }]]);
  expect(img.attrs).toEqual({ tag: "img", src: "https://cdn.example/b.png" });
  page.update([["cover", { image: "" }]]);
  // Not the hidden attribute: a site rule such as img { display: block } would win over it.
  expect(img.css).toEqual({ display: "none important" });
  page.update([["cover", { image: new Blob(["x"]) }]]);
  expect(img.css).toEqual({});
  expect(img.attrs.src).toMatch(/^blob:/);
});

test("values are put back when the site's own code overwrites them", () => {
  const [title, body] = [new El({ "data-okcms": "title" }), new El({ "data-okcms": "body" })];
  const page = run([title, body]);
  page.update([["title", { text: "New" }], ["body", { html: "<p>New</p>" }]]);
  title.html = body.html = "Old";
  page.observers.forEach((fn) => fn());
  expect([title.html, body.html]).toEqual(["New", "<p>New</p>"]);
});

test("clicks go to the field, links lead nowhere", () => {
  const page = run([]);
  page.update([]);
  const stopped: string[] = [];
  const click = (target: El) => page.fire("click", { target, preventDefault: () => stopped.push("prevent"), stopPropagation: () => stopped.push("stop") });
  click(new El({ "data-okcms": "title" }));
  expect(page.posted.at(-1)).toEqual({ data: { okcms: "focus", mark: "title" }, origin: CMS });
  expect(stopped).toEqual([]);
  click(new El({ tag: "a" }));
  expect(stopped).toEqual(["prevent", "stop"]);
  expect(page.posted.length).toBe(1);
});

test("links keep working when someone else frames the site", () => {
  const page = run([new El({ "data-okcms": "title" })]);
  const stopped: string[] = [];
  const click = () => page.fire("click", { target: new El({ tag: "a" }), preventDefault: () => stopped.push("prevent"), stopPropagation: () => stopped.push("stop") });
  page.fire("load");
  page.update([], { origin: "https://partner.example" });
  click();
  expect(stopped).toEqual([]);
  page.update([]); // now okcms itself answered
  click();
  expect(stopped).toEqual(["prevent", "stop"]);
});

test("gives up when a script of the site keeps rewriting a mark", () => {
  const [title, other] = [new El({ "data-okcms": "title" }), new El({ "data-okcms": "intro" })];
  const page = run([title, other]);
  page.update([["title", { text: "Hi :)" }], ["intro", { text: "New" }]]);
  let rounds = 0;
  while (title.html !== "Hi ☺" && ++rounds < 100) {
    title.html = "Hi ☺";
    page.observers.forEach((fn) => fn());
  }
  expect(rounds).toBeLessThan(20);
  // Other marks are still put back, and the next edit is shown.
  other.html = "Old";
  page.observers.forEach((fn) => fn());
  expect(other.html).toBe("New");
  page.update([["title", { text: "New :)" }]]);
  expect(title.html).toBe("New :)");
});
