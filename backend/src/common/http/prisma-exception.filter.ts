import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from '../../generated/prisma/client.js';

/**
 * Maps database errors to HTTP responses. HttpExceptions pass through to
 * Nest's default handling; unknown errors become 500 without leaking details.
 */
@Catch()
export class AppExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (exception instanceof HttpException) {
      super.catch(exception, host);
      return;
    }

    const response = host.switchToHttp().getResponse<{
      status: (code: number) => { json: (body: unknown) => void };
    }>();

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      const mapped = mapPrismaError(exception);
      if (mapped) {
        response
          .status(mapped.status)
          .json({
            statusCode: mapped.status,
            error: mapped.error,
            message: mapped.message,
          });
        return;
      }
    }

    this.logger.error(
      exception instanceof Error
        ? (exception.stack ?? exception.message)
        : String(exception),
    );
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: 'Internal Server Error',
      message: 'An unexpected error occurred',
    });
  }
}

export function mapPrismaError(
  error: Prisma.PrismaClientKnownRequestError,
): { status: number; error: string; message: string } | null {
  switch (error.code) {
    case 'P2002':
      return {
        status: HttpStatus.CONFLICT,
        error: 'Conflict',
        message: 'A record with these unique values already exists',
      };
    case 'P2003':
      return {
        status: HttpStatus.CONFLICT,
        error: 'Conflict',
        message: 'The operation violates a relation constraint',
      };
    case 'P2025':
      return {
        status: HttpStatus.NOT_FOUND,
        error: 'Not Found',
        message: 'Record not found',
      };
    case 'P2004':
      return {
        status: HttpStatus.BAD_REQUEST,
        error: 'Bad Request',
        message: 'The data violates a database constraint',
      };
    default:
      return null;
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
