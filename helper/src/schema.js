// Converts the JSON Schemas in plugin/src/tools.js into Zod raw shapes, which
// is what the Agent SDK's tool() helper expects. Only the subset of JSON Schema
// used by our tools is supported: object, array, string (with enum), number,
// integer and boolean.
import { z } from "zod";

function toZod(schema) {
  let out;
  switch (schema.type) {
    case "string":
      out = Array.isArray(schema.enum) && schema.enum.length ? z.enum(schema.enum) : z.string();
      break;
    case "number":
      out = z.number();
      break;
    case "integer":
      out = z.number().int();
      break;
    case "boolean":
      out = z.boolean();
      break;
    case "array":
      out = z.array(schema.items ? toZod(schema.items) : z.any());
      break;
    case "object":
      out = z.object(toZodShape(schema)).strict();
      break;
    default:
      throw new Error(`Unsupported schema type: ${schema.type}`);
  }
  return schema.description ? out.describe(schema.description) : out;
}

export function toZodShape(objectSchema) {
  const required = new Set(objectSchema.required || []);
  const shape = {};
  for (const [key, prop] of Object.entries(objectSchema.properties || {})) {
    const field = toZod(prop);
    shape[key] = required.has(key) ? field : field.optional();
  }
  return shape;
}
