const fs = require("node:fs");
const path = require("node:path");
const catalog = require("./localization-followup.json");
const rows = [...catalog.copy, ...catalog.errors];
const seen = new Set();
const tokens = (text) => (text.match(/{{[^{}]+}}/g) || []).sort().join("|");
for (const row of rows) {
  if (seen.has(row[0]) || row.length !== catalog.languages.length + 1)
    throw Error("Invalid translation row: " + row[0]);
  seen.add(row[0]);
  for (const value of row.slice(1))
    if (tokens(value) !== tokens(row[0]))
      throw Error("Interpolation mismatch: " + row[0]);
}
for (const code of ["en", ...catalog.languages]) {
  const file = path.resolve(
    __dirname,
    "../packages/client/src/locales",
    code + ".json",
  );
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const row of rows)
    if (!Object.hasOwn(data, row[0]))
      data[row[0]] =
        code === "en" ? row[0] : row[catalog.languages.indexOf(code) + 1];
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}
console.log(
  `Applied ${rows.length} local translation groups across nine languages.`,
);
