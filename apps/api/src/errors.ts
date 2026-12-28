import type { ApiErrorBody, ApiErrorCode } from '@green-fruit/shared';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

/** 要告诉用户的错误。其他异常一律按 500 处理，不透露细节。 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  /** 附加在返回内容里的数据，例如版本冲突时的最新内容。 */
  readonly extra: Record<string, unknown>;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function handleError(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  const send = (status: number, body: ApiErrorBody) => reply.code(status).send(body);

  if (error instanceof ApiError) {
    return send(error.status, { error: error.code, message: error.message, ...error.extra });
  }
  if (error instanceof ZodError) {
    const message = [...new Set(error.issues.map((issue) => issue.message))].join('；');
    return send(400, { error: 'invalid_input', message });
  }
  const status = (error as FastifyError).statusCode;
  if (status === 413) {
    return send(413, { error: 'file_too_large', message: '内容太大，超过了上限' });
  }
  if (status && status >= 400 && status < 500) {
    return send(status, { error: 'request_failed', message: '请求格式不正确' });
  }
  request.log.error({ err: error }, '处理请求时出错');
  return send(500, { error: 'internal', message: '服务器出错，请稍后再试' });
}
