type JsonSchemaConverter = (options: { target: string }) => Record<string, unknown>;
interface StandardJsonSchema {
  "~standard": { jsonSchema?: { input: JsonSchemaConverter; output: JsonSchemaConverter } };
}

const withoutSchemaKey =
  (convert: JsonSchemaConverter): JsonSchemaConverter =>
  (options) => {
    const { $schema: _, ...rest } = convert(options);
    return rest;
  };

/** The same schema, minus the `$schema` key zod puts on every converted tool schema. Validation is untouched. */
export function compactToolSchema<T extends StandardJsonSchema>(schema: T): T {
  const std = schema["~standard"];
  if (!std.jsonSchema) return schema;
  const jsonSchema = { input: withoutSchemaKey(std.jsonSchema.input), output: withoutSchemaKey(std.jsonSchema.output) };
  return Object.create(schema, { "~standard": { value: { ...std, jsonSchema } } });
}

/**
 * Makes every tool registered on `server` from now on list its input schema without `$schema`: clients do not
 * need it, and it costs about 60 bytes per tool in every tools/list.
 */
export function compactToolSchemas<S extends { registerTool: (...args: any[]) => any }>(server: S): S {
  const register = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: { inputSchema?: StandardJsonSchema }, ...rest: unknown[]) =>
    register(name, config.inputSchema ? { ...config, inputSchema: compactToolSchema(config.inputSchema) } : config, ...rest)) as S["registerTool"];
  return server;
}
