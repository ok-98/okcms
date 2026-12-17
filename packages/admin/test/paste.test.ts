import { expect, test } from "vitest";
import { nodeSource, parseBlock, pastedAttrs } from "../src/editor/mdx.ts";

const block = (src: string) => parseBlock(src);

test("pasted components are rebuilt from their source", () => {
  const json = block('<Box title="ok" />');
  expect(pastedAttrs(json, false)).toEqual({ node: json });
  expect(nodeSource((pastedAttrs(JSON.stringify({ type: "mdxJsxTextElement", name: "B", attributes: [], children: [] }), true) as { node: string }).node)).toBe("<B />");
});

test("pasted code and junk are refused", () => {
  for (const src of ["import x from 'y'", "export const a = 1", "{process.env.SECRET}", "<Box a={x} />", "<Box {...p} />"]) expect(pastedAttrs(block(src), false), src).toBe(false);
  expect(pastedAttrs(JSON.stringify({ type: "mdxTextExpression", value: "x" }), true)).toBe(false);
  expect(pastedAttrs("not json", false)).toBe(false);
  expect(pastedAttrs(null, false)).toBe(false);
  // A block node in an inline slot is rebuilt as an inline node.
  expect(JSON.parse((pastedAttrs(block("<Box />"), true) as { node: string }).node).type).toBe("mdxJsxTextElement");
});
