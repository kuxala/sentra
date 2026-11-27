#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { slugify } from "../slug.js";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(`slugline - turn titles into URL slugs

Usage:
  slugline "Hello, World!"          -> hello-world
  cat titles.txt | slugline         one slug per input line
  slugline --max 20 "A very long title here"
  slugline --sep _ "Snake case please"

Options:
  --max <n>   truncate at a word boundary to at most n characters
  --sep <c>   separator character (default "-")
  -h, --help  show this help`);
  process.exit(0);
}
const take = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const max = take("--max");
const sep = take("--sep") ?? "-";
const lines = args.length ? [args.join(" ")] : readFileSync(0, "utf8").split("\n").filter(Boolean);
for (const line of lines) console.log(slugify(line, { max: max ? Number(max) : undefined, sep }));
