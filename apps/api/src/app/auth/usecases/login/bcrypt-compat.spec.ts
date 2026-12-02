import bcrypt from 'bcrypt';
import { expect } from 'chai';

/**
 * Guardrail for the bcrypt 5 -> 6 move (narella.28, which drops bcrypt 5's node-pre-gyp -> tar 7
 * install chain). Every password already stored was hashed by bcrypt 5.0.1; if the installed
 * bcrypt cannot verify those hashes, every password user is locked out. These fixtures were
 * produced by bcrypt 5.0.1 (`hash(pw, 10)`, the cost all of auth uses) and one by bcryptjs
 * 2.4.3 (`$2a$`). They must keep verifying under whatever bcrypt this app installs.
 */
const BCRYPT_5_HASHES: Array<{ label: string; password: string; hash: string }> = [
  {
    label: 'ascii',
    password: 'Password1!',
    hash: '$2b$10$zXJTsG7Tp/LNOQ/WIwvtMOiVPrinyc1CBmNkY7fIA5Php53v/PWdC',
  },
  {
    label: 'multi-byte utf-8',
    password: 'pässwörd-ünïcödé-密码-🔐',
    hash: '$2b$10$AhwGFYD.TeSB0DdudmpE7.9Q09F0rQwiaUzqdr3VnxXZQ2tNuCedu',
  },
  {
    label: '300 chars (past the 72-byte limit and the 255-byte wrap-around fixed in 5.0.0)',
    password: 'c'.repeat(300),
    hash: '$2b$10$9inXY6tIc249F4rZih3FR.77rhrhw13qm.JqXLLLcAHv87DyKfGxi',
  },
  {
    label: '$2a$ prefix (bcryptjs 2.4.3)',
    password: 'Password1!',
    hash: '$2a$10$pmJFeJL0bK1Rov5dnDLBdOu18t1hxopnu1Tvp3P5T3X3OWEpMHfIm',
  },
];

describe('bcrypt compatibility with hashes stored by bcrypt 5.0.1', () => {
  for (const { label, password, hash } of BCRYPT_5_HASHES) {
    it(`verifies the stored hash: ${label}`, async () => {
      expect(await bcrypt.compare(password, hash)).to.equal(true);
    });

    it(`refuses a wrong password: ${label}`, async () => {
      expect(await bcrypt.compare(`x${password}`, hash)).to.equal(false);
    });
  }

  it('re-hashing with a stored salt reproduces the stored hash byte for byte', async () => {
    const { password, hash } = BCRYPT_5_HASHES[0];

    expect(await bcrypt.hash(password, hash.slice(0, 29))).to.equal(hash);
  });

  it('new hashes keep the $2b$10$ format the login path compares against', async () => {
    const fresh = await bcrypt.hash('Password1!', 10);

    expect(fresh).to.match(/^\$2b\$10\$[./A-Za-z0-9]{53}$/);
    expect(await bcrypt.compare('Password1!', fresh)).to.equal(true);
  });
});
