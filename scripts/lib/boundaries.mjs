import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const packageDependencies = {
  'plugin-api': [],
  core: ['plugin-api'],
  reader: ['core', 'plugin-api'],
  'text-flow': ['core', 'plugin-api'],
  knowledge: ['core', 'plugin-api'],
  learning: ['core', 'plugin-api'],
  assistant: ['core', 'plugin-api', 'knowledge', 'learning'],
}

// Runtime-only adapters are explicit; DTO-only imports need no exception.
const domainAdapters = new Map([
  ['lib/checkpoint-store.ts', ['assistant']],
  ['lib/library-recall.ts', ['assistant']],
  ['lib/assistant-diagnosis.ts', ['assistant']],
  ['lib/plugin-quiz-adapter.ts', ['learning']],
])

export function dependenciesOf(text, file = 'source.ts') {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const dependencies = []
  const add = (literal, typeOnly, kind) => {
    if (!literal || !ts.isStringLiteralLike(literal)) return
    dependencies.push({
      specifier: literal.text,
      typeOnly,
      kind,
      line: source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1,
    })
  }
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      const named = clause?.namedBindings
      const allNamedTypes =
        !clause?.name &&
        named &&
        ts.isNamedImports(named) &&
        named.elements.length > 0 &&
        named.elements.every((item) => item.isTypeOnly)
      add(node.moduleSpecifier, Boolean(clause?.isTypeOnly || allNamedTypes), 'import')
    } else if (ts.isExportDeclaration(node)) {
      const named = node.exportClause
      const allNamedTypes =
        named &&
        ts.isNamedExports(named) &&
        named.elements.length > 0 &&
        named.elements.every((item) => item.isTypeOnly)
      add(node.moduleSpecifier, Boolean(node.isTypeOnly || allNamedTypes), 'export')
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node.moduleReference.expression, node.isTypeOnly, 'require')
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      add(node.arguments[0], false, 'dynamic')
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, true, 'type')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return dependencies
}

const normalize = (file) => file.split(path.sep).join('/')
const inside = (file, dir) => file === dir || file.startsWith(dir + '/')
const walk = (dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (['node_modules', 'dist', 'target', 'vendor'].includes(entry.name)) return []
        const file = path.join(dir, entry.name)
        return entry.isDirectory() ? walk(file) : /\.(?:ts|tsx|mjs|js)$/.test(file) ? [file] : []
      })
    : []

export function cyclesOf(graph) {
  const active = new Set(),
    done = new Set(),
    stack = [],
    cycles = []
  const visit = (node) => {
    if (active.has(node)) {
      cycles.push([...stack.slice(stack.indexOf(node)), node])
      return
    }
    if (done.has(node)) return
    active.add(node)
    stack.push(node)
    for (const target of graph.get(node) ?? []) if (graph.has(target)) visit(target)
    stack.pop()
    active.delete(node)
    done.add(node)
  }
  for (const node of graph.keys()) visit(node)
  return cycles
}

export function checkBoundaries(root) {
  root = fs.realpathSync(root)
  const configPath = path.join(root, 'tsconfig.base.json')
  const config = fs.existsSync(configPath)
    ? ts.readConfigFile(configPath, ts.sys.readFile).config
    : {}
  const options = ts.convertCompilerOptionsFromJson(config.compilerOptions ?? {}, root).options
  options.moduleResolution ??= ts.ModuleResolutionKind.Bundler
  const packages = new Map()
  for (const [name, dependencies] of Object.entries(packageDependencies)) {
    const directory = path.join(root, 'packages', name)
    const manifest = path.join(directory, 'package.json')
    if (!fs.existsSync(manifest)) continue
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    const exports = new Set(Object.keys(pkg.exports ?? { '.': pkg.types ?? './src/index.ts' }))
    packages.set(name, { directory, dependencies, exports })
  }
  const violations = [],
    serviceGraph = new Map(),
    layerGraph = new Map()
  const files = [...walk(path.join(root, 'apps')), ...walk(path.join(root, 'packages'))]
  const cache = ts.createModuleResolutionCache(root, (file) => file, options)
  let edgeCount = 0
  for (const file of files) {
    const relative = normalize(path.relative(root, file))
    const test = /\.(test|spec)\.[cm]?[jt]sx?$/.test(relative)
    const sourcePackage = /^packages\/([^/]+)\//.exec(relative)?.[1]
    const desktop = relative.startsWith('apps/desktop/src/')
      ? relative.slice('apps/desktop/src/'.length)
      : null
    const service = desktop?.startsWith('services/') && !test
    if (service) serviceGraph.set(relative, new Set())
    if (desktop && !test && /^(lib|services)\//.test(desktop)) layerGraph.set(relative, new Set())
    for (const dependency of dependenciesOf(fs.readFileSync(file, 'utf8'), file)) {
      edgeCount++
      const { specifier, typeOnly, line } = dependency
      const report = (reason) => violations.push(`${relative}:${line}: ${reason} → ${specifier}`)
      const alias = /^@glossa\/([^/]+)(.*)$/.exec(specifier)
      const resolved = ts.resolveModuleName(specifier, file, options, ts.sys, cache).resolvedModule
        ?.resolvedFileName
      const target = resolved ? normalize(path.relative(root, fs.realpathSync(resolved))) : null
      const targetPackage = alias?.[1] ?? (target && /^packages\/([^/]+)\//.exec(target)?.[1])
      const targetDesktop = target?.startsWith('apps/desktop/src/')
        ? target.slice('apps/desktop/src/'.length)
        : null
      if (alias && packages.has(alias[1])) {
        const subpath = alias[2] ? '.' + alias[2] : '.'
        if (!packages.get(alias[1]).exports.has(subpath))
          report('共享包只能通过已声明的 exports 入口引用')
        else if (!resolved) report('共享包入口无法解析')
      }
      if (targetPackage && sourcePackage !== targetPackage && !alias)
        report('跨包引用必须使用公开的 @glossa 包入口，禁止相对路径穿透')
      if (sourcePackage) {
        if (target?.startsWith('apps/') || specifier.includes('apps/'))
          report('共享包不得依赖应用实现')
        if (
          targetPackage &&
          targetPackage !== sourcePackage &&
          !packageDependencies[sourcePackage]?.includes(targetPackage)
        ) {
          report(`${sourcePackage} 不允许依赖 ${targetPackage}`)
        }
      }
      if (relative.startsWith('apps/plugins/src/')) {
        if (targetDesktop || alias?.[1] === 'desktop') report('系统插件不得依赖桌面宿主')
        if (
          targetPackage &&
          !['core', 'plugin-api', 'learning', 'knowledge'].includes(targetPackage)
        )
          report('系统插件的共享包依赖不在允许列表')
      }
      if (desktop && !test) {
        if (
          !typeOnly &&
          ['assistant', 'knowledge', 'learning'].includes(targetPackage) &&
          !/^(services|composition)\//.test(desktop) &&
          !domainAdapters.get(desktop)?.includes(targetPackage)
        )
          report('领域运行时只能由应用服务、启动装配或已登记的底层适配器调用')
        if (
          /^services\//.test(desktop) &&
          targetDesktop &&
          /^(components|hooks|composition)\//.test(targetDesktop)
        )
          report('应用服务不得反向依赖界面或启动装配')
        if (
          /^lib\//.test(desktop) &&
          targetDesktop &&
          /^(components|hooks|services|composition)\//.test(targetDesktop)
        )
          report('底层端口与工具不得反向依赖界面、应用服务或启动装配')
        if (/^(components|hooks)\//.test(desktop) && targetDesktop?.startsWith('composition/'))
          report('界面不得通过启动装配访问服务')
        if (!typeOnly && target) {
          if (service) serviceGraph.get(relative).add(target)
          if (layerGraph.has(relative)) layerGraph.get(relative).add(target)
        }
      }
    }
  }
  for (const cycle of cyclesOf(layerGraph))
    violations.push(`底层与服务运行时存在循环依赖：${cycle.join(' → ')}`)
  return { violations, files: files.length, edges: edgeCount, services: serviceGraph.size }
}
