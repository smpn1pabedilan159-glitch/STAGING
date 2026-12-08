import crypto from 'node:crypto';

export const MIN_TEACHER_PASSWORD_LENGTH = 8;
export const MAX_ACCOUNT_PASSWORD_LENGTH = 128;

const SCRYPT_OPTIONS: crypto.ScryptOptions = {
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 32 * 1024 * 1024,
};

export class PasswordValidationError extends Error {
  public readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = 'PasswordValidationError';
  }
}

export function assertStrongAccountPassword(
  plainPassword: string,
  minLength: number = MIN_TEACHER_PASSWORD_LENGTH
): void {
  if (typeof plainPassword !== 'string' || !plainPassword.trim()) {
    throw new PasswordValidationError(
      'Kata sandi wajib berupa teks yang valid dan tidak boleh kosong.'
    );
  }
  if (plainPassword.length < minLength) {
    throw new PasswordValidationError(
      `Kata sandi minimal harus ${minLength} karakter.`
    );
  }
  if (plainPassword.length > MAX_ACCOUNT_PASSWORD_LENGTH) {
    throw new PasswordValidationError(
      `Kata sandi maksimal ${MAX_ACCOUNT_PASSWORD_LENGTH} karakter.`
    );
  }
}

/**
 * Menghasilkan hash kata sandi berbasis crypto.scryptSync dengan salt acak 16-byte.
 * Format nilai tersimpan: `${salt}:${hash}`.
 */
export function hashPassword(
  plainPassword: string,
  minLength: number = MIN_TEACHER_PASSWORD_LENGTH
): string {
  assertStrongAccountPassword(plainPassword, minLength);

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto
    .scryptSync(plainPassword, salt, 64, SCRYPT_OPTIONS)
    .toString('hex');
  return `${salt}:${hash}`;
}

/**
 * Memverifikasi kecocokan plainPassword dengan storedValue (`${salt}:${hash}`)
 * menggunakan scryptSync dan crypto.timingSafeEqual.
 */
export function verifyPassword(plainPassword: string, storedValue: string): boolean {
  if (typeof plainPassword !== 'string' || typeof storedValue !== 'string') {
    return false;
  }

  const trimmed = storedValue.trim();
  const separatorIdx = trimmed.indexOf(':');
  if (separatorIdx <= 0 || separatorIdx === trimmed.length - 1) {
    return false;
  }

  const salt = trimmed.slice(0, separatorIdx);
  const storedHashHex = trimmed.slice(separatorIdx + 1);
  if (
    salt.length < 16 ||
    !storedHashHex ||
    !/^[a-f0-9]+$/i.test(storedHashHex) ||
    storedHashHex.length !== 128
  ) {
    return false;
  }

  try {
    const storedHashBuffer = Buffer.from(storedHashHex, 'hex');
    const derivedKeyBuffer = crypto.scryptSync(plainPassword, salt, 64, SCRYPT_OPTIONS);

    if (derivedKeyBuffer.length !== storedHashBuffer.length) {
      return false;
    }

    return crypto.timingSafeEqual(derivedKeyBuffer, storedHashBuffer);
  } catch {
    return false;
  }
}

