import { expect, test } from "vitest";
import { isSafeHref } from "../src/editor/href.ts";

test("safe link targets", () => {
  for (const ok of ["https://okcms.dev", "http://x", "mailto:a@b.c", "/about", "#top", "./x", "../x", "about", "tel:+49"]) expect(isSafeHref(ok), ok).toBe(true);
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "java\tscript:alert(1)", "data:text/html,<script>", "vbscript:x", "file:///etc/passwd"]) expect(isSafeHref(bad), bad).toBe(false);
});
