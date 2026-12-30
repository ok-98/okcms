import { expect, test } from "vitest";
import { slugify } from "../src/EntryList.tsx";

test("file names from titles", () => {
  expect(slugify("Hello, World!")).toBe("hello-world");
  expect(slugify("Zażółć gęślą jaźń")).toBe("zazolc-gesla-jazn");
  expect(slugify("Straße & Ærø")).toBe("strasse-aero");
  expect(slugify("日本語")).toBe("");
});
