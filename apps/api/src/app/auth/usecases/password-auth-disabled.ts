import { ForbiddenException } from '@nestjs/common';

/**
 * narella: the self-hosted dashboard is Google-only (see GoogleStrategy and
 * GOOGLE_OAUTH_ALLOWED_EMAILS), but the upstream password routes are still
 * mounted on the public API host: POST /v1/auth/login, /v1/auth/reset/request,
 * /v1/auth/reset and /v1/auth/update-password. Hiding the form does not remove
 * the routes, so anyone can still guess passwords against them.
 *
 * DISABLE_PASSWORD_AUTH=true makes every one of those use cases refuse before
 * it reads a user, compares a hash or sends a reset email. It mirrors
 * DISABLE_USER_REGISTRATION, which already closes POST /v1/auth/register.
 * The answer is the same for every caller and every email address, so it
 * reveals nothing about which accounts exist.
 */
export function isPasswordAuthDisabled(): boolean {
  return process.env.DISABLE_PASSWORD_AUTH === 'true';
}

export function assertPasswordAuthEnabled(): void {
  if (isPasswordAuthDisabled()) {
    throw new ForbiddenException('Password sign-in is disabled. Sign in with Google.');
  }
}
