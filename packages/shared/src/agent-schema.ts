import { z } from "zod";

/** A JSON schema node as the agent runtimes expect it for structured answers. */
export interface JsonSchema {
  type?: string | string[];
  description?: string;
  enum?: (string | number | boolean | null)[];
  minimum?: number;
  maximum?: number;
  items?: JsonSchema;
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<string, JsonSchema>;
}

/**
 * Turns a zod schema into the strict JSON schema the runtimes accept for structured answers: every object lists all
 * its properties as required and forbids others, null is part of the type list instead of an anyOf. Only the zod types
 * the answer formats use are supported; anything else is a programming error.
 */
export function agentSchema(schema: z.ZodType): JsonSchema {
  const out = convert(schema);
  const description = schema.description;
  return description ? { ...out, description } : out;
}

function withDescription(schema: z.ZodType, node: JsonSchema): JsonSchema {
  const description = schema.description;
  return description ? { description, ...node } : node;
}

function convert(schema: z.ZodType): JsonSchema {
  const def = schema._zod.def;
  switch (def.type) {
    case "object": {
      const shape = (schema as z.ZodObject).shape as Record<string, z.ZodType>;
      const properties: Record<string, JsonSchema> = {};
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = withDescription(value, convert(value));
      }
      return { type: "object", additionalProperties: false, required: Object.keys(shape), properties };
    }
    case "string":
      return { type: "string" };
    case "boolean":
      return { type: "boolean" };
    case "number": {
      const n = schema as z.ZodNumber;
      const node: JsonSchema = { type: n.isInt ? "integer" : "number" };
      if (n.minValue !== null && Number.isFinite(n.minValue) && n.minValue !== Number.MIN_SAFE_INTEGER) node.minimum = n.minValue;
      if (n.maxValue !== null && Number.isFinite(n.maxValue) && n.maxValue !== Number.MAX_SAFE_INTEGER) node.maximum = n.maxValue;
      return node;
    }
    case "enum":
      return { type: "string", enum: Object.values((schema as z.ZodEnum)._zod.def.entries) as string[] };
    case "array":
      return { type: "array", items: withDescription((schema as z.ZodArray<z.ZodType>).element,
        convert((schema as z.ZodArray<z.ZodType>).element)) };
    case "nullable": {
      const inner = convert((schema as z.ZodNullable<z.ZodType>).unwrap());
      const type = Array.isArray(inner.type) ? inner.type : [inner.type as string];
      const node: JsonSchema = { ...inner, type: [...type, "null"] };
      if (inner.enum) node.enum = [...inner.enum, null];
      return node;
    }
    default:
      throw new Error(`agentSchema: unsupported zod type ${def.type}`);
  }
}
