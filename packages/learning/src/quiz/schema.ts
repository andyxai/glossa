import { collectSchemaErrors } from '@glossa/core'

/** 学习域自带的极简 JSON Schema 类型；校验逻辑统一走 @glossa/core。 */

export interface JsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean'
  required?: string[]
  properties?: Record<string, JsonSchema>
  items?: JsonSchema
  enum?: readonly unknown[]
  minLength?: number
  maxLength?: number
  minItems?: number
  maxItems?: number
  minimum?: number
  maximum?: number
}

export function validateSchema(value: unknown, schema: JsonSchema, path = '$'): string[] {
  return collectSchemaErrors(schema, value, path)
}
