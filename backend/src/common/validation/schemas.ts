import { Param } from '@nestjs/common';
import { z } from 'zod';

export const uuidSchema = z.uuid();

/** `@IdParam()` — validates a UUID route parameter (default name `id`). */
export const IdParam = (name = 'id') => Param(name, { schema: uuidSchema });

export const ethAddressSchema = z
  .string()
  .trim()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed 20-byte hex address')
  .transform((value) => value.toLowerCase());

export const txHashSchema = z
  .string()
  .trim()
  .regex(
    /^0x[0-9a-fA-F]{64}$/,
    'must be a 0x-prefixed 32-byte transaction hash',
  )
  .transform((value) => value.toLowerCase());

/** Positive decimal amount with at most 20 integer and 18 fractional digits. */
export const amountSchema = z
  .string()
  .trim()
  .regex(
    /^\d{1,20}(\.\d{1,18})?$/,
    'must be a positive decimal string with up to 18 decimals',
  )
  .refine((value) => /[1-9]/.test(value), 'must be greater than zero');

export const paginationSchema = z.object({
  skip: z.coerce.number().int().min(0).default(0),
  take: z.coerce.number().int().min(1).max(100).default(25),
});

export interface Page<T> {
  items: T[];
  total: number;
  skip: number;
  take: number;
}
