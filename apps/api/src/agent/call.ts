import type { ApiErrorBody } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.ts';

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
/** 调用一个接口，和网页发请求一样，经过同样的检查。没做成时抛出 ApiError。 */
export type Call = <T>(method: Method, url: string, body?: object) => Promise<T>;

export const callerOf =
  (app: FastifyInstance): Call =>
  async (method, url, body) => {
    const response = await app.inject({ method, url, ...(body ? { payload: body } : {}) });
    if (response.statusCode === 204) return undefined as never;
    if (response.statusCode < 400) return response.json();
    const { error, message, ...extra } = response.json<ApiErrorBody>();
    throw new ApiError(response.statusCode, error, message, { ...extra });
  };
