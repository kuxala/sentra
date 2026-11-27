import assert from "node:assert/strict";
import { test } from "node:test";
import { slugify } from "../slug.js";

test("basic", () => assert.equal(slugify("Hello, World!"), "hello-world"));
test("accents", () => assert.equal(slugify("Crème brûlée"), "creme-brulee"));
test("max cuts at a word", () => assert.equal(slugify("A very long title here", { max: 12 }), "a-very-long"));
test("separator", () => assert.equal(slugify("Snake case please", { sep: "_" }), "snake_case_please"));
