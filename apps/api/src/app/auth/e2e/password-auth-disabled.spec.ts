import { ForbiddenException } from '@nestjs/common';
import { expect } from 'chai';
import { Login } from '../usecases/login/login.usecase';
import { PasswordReset } from '../usecases/password-reset/password-reset.usecase';
import { PasswordResetRequest } from '../usecases/password-reset-request/password-reset-request.usecase';
import { UpdatePassword } from '../usecases/update-password/update-password.usecase';

/**
 * narella: with DISABLE_PASSWORD_AUTH=true every password use case must refuse
 * BEFORE it touches a dependency. Each dependency here is a proxy that records
 * and throws on any use, so "refused" cannot be confused with "failed later".
 */
describe('DISABLE_PASSWORD_AUTH - password use cases refuse', () => {
  const previous = process.env.DISABLE_PASSWORD_AUTH;
  let touched: string[];

  function untouchable(name: string): any {
    return new Proxy(
      {},
      {
        get(_target, property) {
          touched.push(`${name}.${String(property)}`);
          throw new Error(`${name}.${String(property)} was used`);
        },
      }
    );
  }

  function build() {
    return {
      login: new Login(
        untouchable('userRepository'),
        untouchable('authService'),
        untouchable('analyticsService'),
        untouchable('organizationRepository')
      ),
      resetRequest: new PasswordResetRequest(untouchable('invalidateCache'), untouchable('userRepository')),
      reset: new PasswordReset(
        untouchable('invalidateCache'),
        untouchable('userRepository'),
        untouchable('authService')
      ),
      update: new UpdatePassword(untouchable('invalidateCache'), untouchable('userRepository')),
    };
  }

  const calls: Array<[string, (u: ReturnType<typeof build>) => Promise<unknown>]> = [
    ['login', (u) => u.login.execute({ email: 'someone@example.com', password: 'guess' } as any)],
    ['password reset request', (u) => u.resetRequest.execute({ email: 'someone@example.com' } as any)],
    ['password reset', (u) => u.reset.execute({ token: 't', password: 'NewPassw0rd!' } as any)],
    [
      'update password',
      (u) =>
        u.update.execute({
          userId: 'u',
          currentPassword: 'a',
          newPassword: 'NewPassw0rd!',
          confirmPassword: 'NewPassw0rd!',
        } as any),
    ],
  ];

  beforeEach(() => {
    touched = [];
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.DISABLE_PASSWORD_AUTH;
    else process.env.DISABLE_PASSWORD_AUTH = previous;
  });

  for (const [name, call] of calls) {
    it(`${name}: refused with 403 and no dependency touched when the flag is on`, async () => {
      process.env.DISABLE_PASSWORD_AUTH = 'true';
      let error: unknown;
      try {
        await call(build());
      } catch (caught) {
        error = caught;
      }
      expect(error).to.be.instanceOf(ForbiddenException);
      expect((error as ForbiddenException).getStatus()).to.equal(403);
      expect(touched).to.deep.equal([]);
    });

    it(`${name}: control - with the flag off the use case runs and reaches its dependencies`, async () => {
      delete process.env.DISABLE_PASSWORD_AUTH;
      let error: unknown;
      try {
        await call(build());
      } catch (caught) {
        error = caught;
      }
      expect(error).to.not.be.instanceOf(ForbiddenException);
      expect(touched.length).to.be.greaterThan(0);
    });
  }

  it('only the exact value "true" switches it off', async () => {
    for (const value of ['', 'false', '1', 'TRUE']) {
      process.env.DISABLE_PASSWORD_AUTH = value;
      touched = [];
      let error: unknown;
      try {
        await build().login.execute({ email: 'someone@example.com', password: 'guess' } as any);
      } catch (caught) {
        error = caught;
      }
      expect(error, value).to.not.be.instanceOf(ForbiddenException);
    }
  });
});
