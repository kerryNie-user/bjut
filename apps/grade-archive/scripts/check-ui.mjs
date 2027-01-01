import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../src/client/", import.meta.url));

const controls = new Set(
  "a button input label form table select option optgroup datalist textarea fieldset dialog details summary progress meter".split(
    " ",
  ),
);
const sharedClasses = new Set([
  "panel",
  "panel-heading",
  "error-state",
  "table-wrap",
  "icon-button",
  "primary-button",
  "secondary-button",
  "settings-check",
  "toast",
  "toast-region",
  "choice-select",
]);

export function inspectUiSource(name, source) {
  const file = join(root, name);
  const library = join(root, "components", "ui");
  const diagnostics = [];
  if (file.startsWith(library + sep) || !/\.[jt]sx?$/.test(name) || /\.(test|spec)\./.test(name))
    return diagnostics;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const report = (node, problem) => {
    const { line, character } = tree.getLineAndCharacterOfPosition(node.getStart());
    diagnostics.push(`${relative(process.cwd(), file)}:${line + 1}:${character + 1} ${problem}`);
  };
  function checkTag(node, tag) {
    if (controls.has(tag)) report(node, `请使用 components/ui 中的控件替代 <${tag}>`);
  }
  function checkClass(value) {
    if (ts.isConditionalExpression(value)) {
      checkClass(value.whenTrue);
      checkClass(value.whenFalse);
      return;
    }
    const text = ts.isStringLiteralLike(value)
      ? value.text
      : ts.isTemplateExpression(value)
        ? [value.head.text, ...value.templateSpans.map((span) => span.literal.text)].join("<?>")
        : "";
    const shared = text.split(/\s+/).find((token) => sharedClasses.has(token));
    if (shared) report(value, "请使用组件库中的对应控件，避免直接套用 " + shared);
  }
  // Simple text controls need Button's inset, rounded corners and hit area.
  // Rows and segmented choices inherit their own layout.
  function checkAction(node) {
    const tag = node.openingElement;
    if (tag.tagName.getText() !== "Action") return;
    if (!node.children.some((child) => ts.isJsxText(child) && child.text.trim())) return;
    if (tag.attributes.properties.some((p) => ts.isJsxSpreadAttribute(p) || p.name.getText() === "className")) return;
    if (ts.findAncestor(node, (p) => ts.isJsxElement(p) &&
      ["SegmentedControl", "ErrorState"].includes(p.openingElement.tagName.getText()))) return;
    report(tag, "独立文字按钮请使用 Button，以保留内边距与圆角");
  }
  function visit(node) {
    if (ts.isJsxElement(node)) checkAction(node);
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      checkTag(node, node.tagName.getText());
    if (ts.isJsxAttribute(node) && node.name.getText() === "className" && node.initializer) {
      const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (value) checkClass(value);
    }
    if (ts.isCallExpression(node)) {
      const method = node.expression.getText();
      if (
        ["createElement", "React.createElement", "document.createElement"].includes(method) &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0])
      )
        checkTag(node, node.arguments[0].text);
    }
    const specifier =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) &&
            (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === "require")
          ? node.arguments[0]
          : null;
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const module = specifier.text;
      if (resolve(dirname(file), module).startsWith(library + sep))
        report(node, "只能从 components/ui 统一入口引用，不能直接引用内部文件");
      if (module === "react-router-dom" && ts.isImportDeclaration(node)) {
        const named = node.importClause?.namedBindings;
        if (
          named &&
          ts.isNamedImports(named) &&
          named.elements.some((el) => ["NavLink", "Link"].includes((el.propertyName ?? el.name).text))
        )
          report(node, "导航链接请使用 components/ui 中的 NavLink 或 PageLink");
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return diagnostics;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const diagnostics = readdirSync(root, { recursive: true })
    .filter((name) => /\.[jt]sx?$/.test(name))
    .flatMap((name) => inspectUiSource(name, readFileSync(join(root, name), "utf8")));
  if (diagnostics.length) {
    console.error(diagnostics.join("\n"));
    process.exitCode = 1;
  } else console.log("UI 组件库引用检查通过");
}
