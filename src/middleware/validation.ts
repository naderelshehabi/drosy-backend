import type { MiddlewareHandler } from 'hono';
import type { ZodType } from 'zod';

import type { AppBindings } from '../env';
import { ValidationError } from './errors';

type AnySchema = ZodType<unknown>;

export function validateJson<TSchema extends AnySchema>(schema: TSchema): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    let body: unknown;

    try {
      body = await c.req.json();
    } catch {
      throw new ValidationError('Request body must be valid JSON.');
    }

    const result = schema.safeParse(body);

    if (!result.success) {
      throw new ValidationError('Request validation failed.', result.error.flatten());
    }

    c.set('validatedJson', result.data);
    await next();
  };
}

export function validateQuery<TSchema extends AnySchema>(schema: TSchema): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const query: Record<string, string> = {};
    new URL(c.req.url).searchParams.forEach((value, key) => {
      query[key] = value;
    });
    const result = schema.safeParse(query);

    if (!result.success) {
      throw new ValidationError('Query validation failed.', result.error.flatten());
    }

    c.set('validatedQuery', result.data);
    await next();
  };
}