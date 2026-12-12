import { Prisma } from '../../generated/cnc-client';

/**
 * Whether a caught value is Postgres refusing a write on the named
 * exclusion constraint (SQLSTATE 23P01).
 *
 * Prisma has no code of its own for an exclusion violation: through the
 * driver adapter it arrives as a request error whose message, or whose
 * `meta`, carries the driver's text, "conflicting key value violates
 * exclusion constraint \"<name>\"". The constraint's name is what is
 * matched, in any of those places, so a change in where Prisma puts the
 * text does not turn the deliberate 409 into a 500; anything else returns
 * false and surfaces as the error it is.
 *
 * In `src/prisma` beside `unique-violation.ts`, for the reason given in
 * `prisma-error.ts`.
 */
export function isExclusionViolation(
  error: unknown,
  constraint: string,
): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) &&
    !(error instanceof Prisma.PrismaClientUnknownRequestError)
  ) {
    return false;
  }

  const meta =
    error instanceof Prisma.PrismaClientKnownRequestError
      ? JSON.stringify(error.meta ?? {})
      : '';

  return error.message.includes(constraint) || meta.includes(constraint);
}
