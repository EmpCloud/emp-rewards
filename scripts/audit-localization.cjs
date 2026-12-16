const fs = require("node:fs");
const path = require("node:path");
const ts = require("../packages/client/node_modules/typescript");
const root = path.resolve(__dirname, "../packages/client/src");
const codes = ["en", "es", "de", "fr", "pt", "hi", "ja", "zh", "ar"];
const resources = Object.fromEntries(
  codes.map((code) => [
    code,
    JSON.parse(
      fs.readFileSync(path.join(root, "locales", code + ".json"), "utf8"),
    ),
  ]),
);
const findings = [],
  missing = [],
  interpolation = [];
const keys = new Set();
const attrs = new Set([
  "title",
  "subtitle",
  "hint",
  "label",
  "aria-label",
  "ariaLabel",
  "placeholder",
  "emptyMessage",
  "emptyTitle",
  "emptyDescription",
  "metricLabel",
]);
const human = (text) =>
  /[A-Za-z]{2}/.test(text) &&
  !/^(?:[A-Z\d\W]+|EMP Rewards|EMP Cloud|https?:\/\/.*)$/.test(text);
function walk(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
    );
}
for (const file of walk(root).filter(
  (file) => /\.tsx?$/.test(file) && !/\.(test|spec)\./.test(file),
)) {
  const source = fs.readFileSync(file, "utf8");
  const tree = ts.createSourceFile(
    file,
    source,
    99,
    true,
    file.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const relative = path.relative(root, file).replaceAll("\\", "/");
  function add(node, text) {
    // Literal integration commands are executable examples, not interface copy.
    if (
      relative === "pages/settings/SettingsPage.tsx" &&
      text === "/kudos @user message"
    )
      return;
    if (human(text))
      findings.push({
        file: relative,
        line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
        text,
      });
  }
  function literals(node, callback) {
    if (!node) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      callback(node, node.text);
    else if (ts.isTemplateExpression(node))
      callback(
        node,
        [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(
          " ",
        ),
      );
    else if (ts.isConditionalExpression(node)) {
      literals(node.whenTrue, callback);
      literals(node.whenFalse, callback);
    } else if (ts.isParenthesizedExpression(node))
      literals(node.expression, callback);
    else if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
      ].includes(node.operatorToken.kind)
    )
      literals(node.right, callback);
  }
  function visit(node) {
    if (ts.isJsxText(node))
      add(node, node.getText(tree).replace(/\s+/g, " ").trim());
    if (
      ts.isJsxAttribute(node) &&
      attrs.has(node.name.getText(tree)) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer)
    )
      add(node, node.initializer.text);
    if (
      ts.isJsxAttribute(node) &&
      node.name.getText(tree) === "name" &&
      ["Bar", "Area", "Line", "Pie"].includes(
        node.parent.parent.tagName?.getText(tree),
      ) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer)
    )
      add(node, node.initializer.text);
    if (
      ts.isJsxExpression(node) &&
      (!ts.isJsxAttribute(node.parent) ||
        attrs.has(node.parent.name.getText(tree)))
    )
      literals(node.expression, add);
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(tree);
      if (
        /^(toast(?:\.(?:success|error))?|setError|setFormError|setSuccess|confirm|window.confirm)$/.test(
          callee,
        )
      )
        literals(node.arguments[0], add);
      if (callee === "tr")
        literals(node.arguments[0], (_node, text) => {
          if (text) keys.add(text);
        });
      if (/^(rewardsError|rewardsMessage)$/.test(callee))
        literals(node.arguments[1], (_node, text) => keys.add(text));
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}
// Source-key metadata translated at render time, never API or form values.
for (const key of [
  "7 days",
  "30 days",
  "90 days",
  "Light theme",
  "Dark theme",
  "System theme",
  "Failed to approve redemption",
  "Failed to reject redemption",
  "Failed to fulfill redemption",
  "Unable to enable push notifications. Please try again later.",
  "Push notifications are not configured yet. Please contact your administrator.",
  "You're already subscribed to push notifications.",
])
  keys.add(key);
for (const key of keys)
  if (!Object.hasOwn(resources.en, key)) missing.push({ language: "en", key });
const tokens = (text) => (text.match(/{{[^{}]+}}/g) || []).sort().join("|");
for (const code of codes)
  for (const [key, value] of Object.entries(resources.en)) {
    if (!Object.hasOwn(resources[code], key))
      missing.push({ language: code, key });
    else if (tokens(String(value)) !== tokens(String(resources[code][key])))
      interpolation.push({ language: code, key });
  }
console.log(
  JSON.stringify(
    {
      findings,
      missing,
      interpolation,
      keys: Object.keys(resources.en).length,
      locales: codes.length,
    },
    null,
    2,
  ),
);
if (findings.length || missing.length || interpolation.length)
  process.exitCode = 1;
