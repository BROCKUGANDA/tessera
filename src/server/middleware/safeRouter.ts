import { Router, type NextFunction, type Request, type Response } from 'express';

type AnyHandler = (req: Request, res: Response, next: NextFunction) => unknown;

/**
 * Express 4 does not forward rejected promises from async handlers to the error
 * middleware. Wrapping every registered handler keeps thrown errors on the JSON
 * error path instead of becoming unhandled rejections / hung requests.
 */
function wrapHandler(handler: unknown): unknown {
  if (typeof handler !== 'function') return handler;
  const fn = handler as AnyHandler;
  if (fn.length >= 4) return handler; // preserve 4-arg error middleware
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = fn(req, res, next);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).catch(next);
      }
    } catch (err) {
      next(err);
    }
  };
}

const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'use']);

/** Returns a Router whose handlers and middleware are safely async-wrapped. */
export function createSafeRouter(): Router {
  const raw = Router();
  return new Proxy(raw, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && ROUTE_METHODS.has(prop)) {
        return (path: unknown, ...handlers: unknown[]) => {
          const wrapped = handlers.map(wrapHandler);
          return (target as unknown as Record<string, (...args: unknown[]) => unknown>)[prop](path, ...wrapped);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Router;
}
