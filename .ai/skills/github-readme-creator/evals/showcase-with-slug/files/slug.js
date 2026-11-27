export function slugify(input, { max, sep = "-" } = {}) {
  let slug = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, sep)
    .replace(new RegExp(`^\\${sep}+|\\${sep}+$`, "g"), "");
  if (max && slug.length > max) {
    slug = slug.slice(0, max + 1);
    slug = slug.slice(0, Math.max(slug.lastIndexOf(sep), 1));
  }
  return slug;
}
