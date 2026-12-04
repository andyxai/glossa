/**
 * 工具入参校验：注册期做结构性检查（含正则与 $ref 可解析性），
 * 执行期交给标准 JSON Schema 校验器，避免自研子集与标准语义漂移。
 */
import {
  Validator,
  type OutputUnit,
  type Schema as JsonSchema,
  type SchemaDraft,
} from '@cfworker/json-schema'

type Schema = Record<string, unknown>

const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

const isPlainObject = (value: unknown): value is Schema =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const fail = (path: string, message: string): string => `${path} ${message}`

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const draftOf = (schema: Schema): SchemaDraft => {
  const id = typeof schema.$schema === 'string' ? schema.$schema : ''
  if (!id) return '2020-12'
  if (id.includes('2020-12')) return '2020-12'
  if (id.includes('2019-09')) return '2019-09'
  if (id.includes('draft-07') || id.includes('draft-06')) return '7'
  if (id.includes('draft-04')) return '4'
  throw new Error(`unsupported schema draft: ${id}`)
}

const compilePattern = (pattern: unknown, path: string): void => {
  if (typeof pattern !== 'string') {
    throw new Error(`invalid schema at ${path}: expected string`)
  }
  try {
    // 与校验器保持一致，统一用 unicode 模式编译。
    new RegExp(pattern, 'u')
  } catch {
    throw new Error(`invalid schema pattern at ${path}: ${pattern}`)
  }
}

const resolvePointer = (root: unknown, ref: string, path: string): void => {
  if (!ref.startsWith('#')) {
    throw new Error(`unsupported schema at ${path}: external $ref ${ref}`)
  }
  const pointer = ref.slice(1)
  if (!pointer) return
  if (!pointer.startsWith('/')) {
    throw new Error(`unsupported schema at ${path}: invalid $ref ${ref}`)
  }
  let node: unknown = root
  for (const raw of pointer.slice(1).split('/')) {
    let key: string
    try {
      key = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~')
    } catch {
      throw new Error(`unsupported schema at ${path}: invalid $ref ${ref}`)
    }
    if (Array.isArray(node)) {
      const index = Number(key)
      if (!Number.isInteger(index) || index < 0 || index >= node.length) {
        throw new Error(`unresolved $ref at ${path}: ${ref}`)
      }
      node = node[index]
      continue
    }
    if (!isPlainObject(node) || !(key in node)) {
      throw new Error(`unresolved $ref at ${path}: ${ref}`)
    }
    node = node[key]
  }
}

const SCHEMA_CHILD = [
  'not',
  'if',
  'then',
  'else',
  'contains',
  'propertyNames',
  'additionalProperties',
  'unevaluatedProperties',
  'additionalItems',
  'unevaluatedItems',
] as const

const SCHEMA_MAP = [
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
] as const

const SCHEMA_ARRAY = ['allOf', 'anyOf', 'oneOf', 'prefixItems'] as const

const NUMERIC = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
] as const

const NON_NEGATIVE = [
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minProperties',
  'maxProperties',
  'minContains',
  'maxContains',
] as const

const walk = (node: unknown, path: string, root: unknown): void => {
  if (typeof node === 'boolean') return
  if (!isPlainObject(node)) {
    throw new Error(`unsupported schema at ${path}: expected object or boolean`)
  }
  draftOf(node)

  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type]
    for (const item of types) {
      if (typeof item !== 'string' || !TYPES.has(item)) {
        throw new Error(`invalid schema type at ${path}: ${String(item)}`)
      }
    }
  }

  if (node.required !== undefined) {
    if (!Array.isArray(node.required) || node.required.some((item) => typeof item !== 'string')) {
      throw new Error(`invalid schema at ${path}.required: expected string[]`)
    }
  }

  if (node.enum !== undefined && (!Array.isArray(node.enum) || node.enum.length === 0)) {
    throw new Error(`invalid schema at ${path}.enum: expected non-empty array`)
  }

  if (node.$ref !== undefined) {
    if (typeof node.$ref !== 'string') {
      throw new Error(`invalid schema at ${path}.$ref: expected string`)
    }
    resolvePointer(root, node.$ref, `${path}.$ref`)
  }

  if (node.pattern !== undefined) compilePattern(node.pattern, `${path}.pattern`)

  for (const key of SCHEMA_CHILD) {
    if (node[key] !== undefined) walk(node[key], `${path}.${key}`, root)
  }

  for (const key of SCHEMA_MAP) {
    const value = node[key]
    if (value === undefined) continue
    if (!isPlainObject(value)) {
      throw new Error(`invalid schema at ${path}.${key}: expected object`)
    }
    for (const [name, child] of Object.entries(value)) {
      if (key === 'patternProperties') compilePattern(name, `${path}.${key}`)
      walk(child, `${path}.${key}.${name}`, root)
    }
  }

  for (const key of SCHEMA_ARRAY) {
    const value = node[key]
    if (value === undefined) continue
    if (!Array.isArray(value)) {
      throw new Error(`invalid schema at ${path}.${key}: expected array`)
    }
    value.forEach((child, index) => walk(child, `${path}.${key}[${index}]`, root))
  }

  if (node.items !== undefined) {
    if (Array.isArray(node.items)) {
      node.items.forEach((child, index) => walk(child, `${path}.items[${index}]`, root))
    } else {
      walk(node.items, `${path}.items`, root)
    }
  }

  for (const key of NUMERIC) {
    const value = node[key]
    if (value === undefined) continue
    // draft-04 的 exclusiveMinimum/Maximum 是布尔开关。
    if (key.startsWith('exclusive') && typeof value === 'boolean') continue
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`invalid schema at ${path}.${key}: expected number`)
    }
  }

  for (const key of NON_NEGATIVE) {
    const value = node[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error(`invalid schema at ${path}.${key}: expected non-negative integer`)
    }
  }

  if (node.uniqueItems !== undefined && typeof node.uniqueItems !== 'boolean') {
    throw new Error(`invalid schema at ${path}.uniqueItems: expected boolean`)
  }
}

/** 注册期调用；结构错误、坏正则或无法解析的本地 $ref 直接抛错。 */
export const assertSupportedSchema = (schema: unknown, path = '$'): void => {
  walk(schema, path, schema)
  if (typeof schema === 'boolean') return
  try {
    new Validator(schema as JsonSchema, draftOf(schema as Schema), true)
  } catch (error) {
    throw new Error(`invalid schema at ${path}: ${messageOf(error)}`)
  }
}

const pointerPath = (location: string): string => {
  if (!location || location === '#') return ''
  const pointer = location.startsWith('#') ? location.slice(1) : location
  if (!pointer.startsWith('/')) return ''
  return pointer
    .split('/')
    .slice(1)
    .map((raw) => {
      let key = raw
      try {
        key = decodeURIComponent(raw)
      } catch {
        // 保持原样，交给可读性兜底
      }
      key = key.replace(/~1/g, '/').replace(/~0/g, '~')
      return /^\d+$/.test(key) ? `[${key}]` : `.${key}`
    })
    .join('')
}

const lastSegment = (location: string): string => {
  const parts = location.split('/').filter(Boolean)
  const raw = parts.at(-1) ?? ''
  const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
  try {
    return decodeURIComponent(key)
  } catch {
    return key
  }
}

const describe = (unit: OutputUnit, path: string): string => {
  const at = `${path}${pointerPath(unit.instanceLocation)}`
  switch (unit.keyword) {
    case 'required': {
      const match = /required property "([^"]+)"/.exec(unit.error)
      return fail(at, match ? `缺少必填字段 ${match[1]}` : '缺少必填字段')
    }
    case 'type': {
      const match = /Expected "([^"]+)"/.exec(unit.error)
      return fail(at, match ? `类型应为 ${match[1].split('", "').join(' | ')}` : '类型不匹配')
    }
    case 'const':
      return fail(at, '取值不匹配')
    case 'enum':
      return fail(at, '应为允许的枚举值之一')
    case 'minimum':
    case 'exclusiveMinimum':
      return fail(at, '小于允许的最小值')
    case 'maximum':
    case 'exclusiveMaximum':
      return fail(at, '大于允许的最大值')
    case 'multipleOf':
      return fail(at, '不是允许的倍数')
    case 'minLength':
      return fail(at, '长度不足')
    case 'maxLength':
      return fail(at, '长度超限')
    case 'pattern':
    case 'format':
      return fail(at, '格式不匹配')
    case 'minItems':
    case 'contains':
      return fail(at, '项数不足')
    case 'maxItems':
      return fail(at, '项数超限')
    case 'uniqueItems':
      return fail(at, '不能包含重复项')
    case 'minProperties':
      return fail(at, '字段过少')
    case 'maxProperties':
      return fail(at, '字段过多')
    case 'additionalProperties':
    case 'unevaluatedProperties':
    case 'false': {
      const key = lastSegment(unit.instanceLocation)
      if (/^\d+$/.test(key)) return fail(at, '不允许该项')
      return fail(at, key ? `包含未声明字段 ${key}` : '包含未声明字段')
    }
    case 'anyOf':
    case 'oneOf':
    case 'allOf':
    case 'not':
      return fail(at, '不符合联合约束')
    default:
      return fail(at, unit.error)
  }
}

/** 校验器为每个父级失败追加的包装错误，叶子错误已单独给出，去掉以免噪音。 */
const WRAPPER_KEYWORDS = new Set([
  'properties',
  'patternProperties',
  'items',
  'prefixItems',
  'additionalProperties',
  'unevaluatedProperties',
])

const isWrapperUnit = (unit: OutputUnit): boolean =>
  WRAPPER_KEYWORDS.has(unit.keyword) &&
  /(?:does|did) not match (?:additional )?(?:properties )?schema\.$/i.test(unit.error)

/** 执行期调用；收集全部错误，供需要逐条回显的调用方使用。 */
export const collectSchemaErrors = (schema: unknown, value: unknown, path = 'input'): string[] => {
  if (schema === true || schema === undefined || schema === null) return []
  if (schema === false) return [fail(path, '不允许取值')]
  if (!isPlainObject(schema)) return []
  try {
    const result = new Validator(schema as JsonSchema, draftOf(schema), false).validate(value)
    if (result.valid) return []
    const messages = result.errors
      .filter((unit) => !isWrapperUnit(unit))
      .map((unit) => describe(unit, path))
    return messages.length > 0 ? [...new Set(messages)] : [fail(path, '不符合 schema')]
  } catch (error) {
    return [fail(path, `schema 无法执行：${messageOf(error)}`)]
  }
}

/** 执行期调用；返回 null 表示通过，否则返回最后一条中文原因。 */
export const validateSchema = (schema: unknown, value: unknown, path = 'input'): string | null => {
  const errors = collectSchemaErrors(schema, value, path)
  return errors.length > 0 ? errors[errors.length - 1] : null
}
