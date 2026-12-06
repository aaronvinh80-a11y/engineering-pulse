import type { FastifySchemaCompiler, FastifyTypeProvider } from 'fastify';
import type { z } from 'zod';

/**
 * Lets route schemas be Zod schemas: Fastify infers handler types from them and validates
 * input with them. Written here instead of adding a dependency because it is a few lines.
 */
export interface ZodTypeProvider extends FastifyTypeProvider {
  validator: this['schema'] extends z.ZodType ? z.output<this['schema']> : unknown;
  serializer: this['schema'] extends z.ZodType ? z.input<this['schema']> : unknown;
}

/** Thrown (via Fastify) when request input fails its Zod schema. */
export class RequestValidationError extends Error {
  override readonly name = 'RequestValidationError';
  /** Set by Fastify to the part of the request that failed: params, querystring, body, headers. */
  validationContext?: string;

  constructor(readonly issues: readonly z.core.$ZodIssue[]) {
    super('Request validation failed');
  }
}

export const zodValidatorCompiler: FastifySchemaCompiler<z.ZodType> =
  ({ schema }) =>
  (data) => {
    const result = schema.safeParse(data);
    return result.success
      ? { value: result.data }
      : { error: new RequestValidationError(result.error.issues) };
  };

/** Response bodies are produced by our own typed code, so they are serialized as-is. */
export const jsonSerializerCompiler = () => (data: unknown) => JSON.stringify(data);
