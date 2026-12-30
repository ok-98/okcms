// okcms live preview. The site's pages load this only while okcms shows them in a frame.
// It swaps the content of elements marked data-okcms="field" for the values being edited.
(() => {
  if (window.parent === window) return;
  // Only the okcms this file came from may change the page.
  const okcms = new URL(document.currentScript.src).origin;
  const post = (message) => window.parent.postMessage(message, okcms);

  /** "collection:path" → value. Kept so they can be put back. */
  const values = new Map();
  /** What innerHTML read right after writing it: browsers normalize HTML, so it can't be compared with the value. */
  const written = new WeakMap();
  let latest;
  /** Set once okcms has answered. Until then this may be any site that frames the page: leave it alone. */
  let connected = false;
  /** How often each element was put back since `since`. */
  let tries = new WeakMap();
  let since = 0;

  const marks = () => [...document.querySelectorAll("[data-okcms]")];
  const valueFor = (mark) => values.get(mark.includes(":") ? mark : `${latest}:${mark}`);

  /** Returns whether it had to change something. */
  function show(el, value) {
    if ("text" in value) {
      if (el.textContent === value.text) return false;
      el.textContent = value.text;
    } else if ("html" in value) {
      const last = written.get(el);
      if (last && last.value === value && last.html === el.innerHTML) return false;
      el.innerHTML = value.html;
      written.set(el, { value, html: el.innerHTML });
    } else {
      const img = el.matches("img") ? el : el.querySelector("img");
      if (!img) return false;
      const hidden = img.style.getPropertyPriority("display") === "important";
      // The hidden attribute would lose against a site's own img { display: block }.
      if (!value.image) {
        if (!hidden) img.style.setProperty("display", "none", "important");
        return !hidden;
      }
      if (hidden) img.style.removeProperty("display");
      if (img.getAttribute("src") === value.image) return hidden;
      img.removeAttribute("srcset");
      img.removeAttribute("sizes");
      img.closest("picture")?.querySelectorAll("source").forEach((source) => source.remove());
      img.setAttribute("src", value.image);
    }
    return true;
  }

  // React and the like may write their own content again: put the values back, without observing ourselves.
  const observer = new MutationObserver(() => showAll());
  function showAll() {
    observer.disconnect();
    if (Date.now() - since > 1000) {
      tries = new WeakMap();
      since = Date.now();
    }
    for (const el of marks()) {
      const value = valueFor(el.getAttribute("data-okcms"));
      // A script of the site that always changes our value again would keep us busy forever: let it win.
      const n = tries.get(el) ?? 0;
      if (value && n < 10 && show(el, value)) tries.set(el, n + 1);
    }
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributeFilter: ["src", "srcset"] });
  }

  window.addEventListener("message", (e) => {
    if (e.origin !== okcms || e.source !== window.parent || e.data?.okcms !== "update") return;
    connected = true;
    since = 0;
    latest = e.data.collection;
    for (const [path, value] of e.data.values) {
      const key = `${latest}:${path}`;
      const old = values.get(key)?.image;
      if (old?.startsWith("blob:")) URL.revokeObjectURL(old);
      values.set(key, value.image instanceof Blob ? { image: URL.createObjectURL(value.image) } : value);
    }
    showAll();
  });

  window.addEventListener(
    "click",
    (e) => {
      if (!connected) return;
      const mark = e.target.closest?.("[data-okcms]");
      if (mark) post({ okcms: "focus", mark: mark.getAttribute("data-okcms") });
      // The preview stays on the page being edited.
      if (e.target.closest?.("a[href], area[href]")) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );

  // After load: swapping content before React has started would be undone, with an error.
  const ready = () => post({ okcms: "ready", marks: marks().map((el) => el.getAttribute("data-okcms")) });
  if (document.readyState === "complete") ready();
  else window.addEventListener("load", ready);
})();
