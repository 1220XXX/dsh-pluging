/** DSH 0.2.2-rc.5 注册边界。这里描述注册后使用的原始 JSON Schema。 */
export type ObjectSchema = {
  type: 'object'
  properties: Record<string, JsonSchema>
  required: string[]
  additionalProperties: false
}

export type JsonSchema =
  | ObjectSchema
  | { type: 'string'; enum?: string[] }
  | { type: 'integer' | 'boolean' | 'null' }
  | { type: 'array'; items: JsonSchema }
  | { oneOf: [{ type: 'string' }, { type: 'null' }] }

export interface ExecutionContext {
  signal?: AbortSignal
  agent?: { session?: unknown }
}

export interface ToolDefinition {
  name: string
  description: string
  parameters: ObjectSchema
  output: {
    schema: ObjectSchema
    render(args: unknown, value: unknown): Array<{ type: 'text'; text: string }>
  }
  execute(args: unknown, exec: ExecutionContext): Promise<unknown>
}

export type CommandResult = { kind: 'success'; text?: string } | { kind: 'error'; text: string }

export interface CommandDefinition {
  name: string
  description: string
  input?: { hint: string }
  handler(invocation: ExecutionContext & { rawInput: string }): Promise<CommandResult>
}

interface WorkingDirectory {
  defaultDirectory?: string
  get?(session: unknown): string
}

export interface DshContext {
  tools: { register(definition: ToolDefinition): () => void }
  commands: { register(definition: CommandDefinition): () => void }
  effect(callback: () => (() => void | Promise<void>) | void): () => void
  workingDirectory?: WorkingDirectory
  /** Cordis 允许使用 get 查询未列入 inject 的可选服务。 */
  get?(name: 'workingDirectory'): WorkingDirectory | undefined
}
