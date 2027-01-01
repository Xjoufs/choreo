import ts from "typescript";

const compilerOptions = {
  esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
};

export function createTranspiler(compile = ts.transpileModule) {
  // 每个绝对路径只留最后一版文本。宿主照常读取源码，并各自执行模块、注入替身。
  const cache = new Map();
  return (filename, source) => {
    const previous = cache.get(filename);
    if (previous?.source === source) return previous.output;
    const output = compile(source, { compilerOptions }).outputText;
    cache.set(filename, { source, output });
    return output;
  };
}

export const transpileSource = createTranspiler();
