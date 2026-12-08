export type SessionVerificationStatus =
  | 'TERVALIDASI'
  | 'TIDAK VALID'
  | 'SERVER TIDAK TERSEDIA';

export interface StoredAuthCandidate {
  role?: string;
  email?: string;
  name?: string;
  token?: string;
}

export interface VerificationEvaluationResult {
  status: SessionVerificationStatus;
  shouldClearSession: boolean;
  message: string | null;
}

export function getInitialSessionVerification(
  restoredSession: StoredAuthCandidate | null | undefined
): {
  status: SessionVerificationStatus;
  isVerifying: boolean;
  message: string | null;
} {
  if (!restoredSession) {
    return {
      status: 'TIDAK VALID',
      isVerifying: false,
      message: null,
    };
  }
  return {
    status: 'TIDAK VALID',
    isVerifying: true,
    message: null,
  };
}

export function evaluateTeacherVerificationResponse(params: {
  httpStatus?: number;
  success?: boolean;
  hasTeacher?: boolean;
  networkError?: boolean;
  serverMessage?: string | null;
}): VerificationEvaluationResult {
  const { httpStatus, success, hasTeacher, networkError, serverMessage } = params;

  if (networkError || typeof httpStatus !== 'number' || httpStatus >= 500) {
    return {
      status: 'SERVER TIDAK TERSEDIA',
      shouldClearSession: false,
      message:
        serverMessage ||
        'Server autentikasi tidak dapat dijangkau atau sedang mengalami gangguan. Akses dashboard ditahan sampai sesi dapat diverifikasi oleh server.',
    };
  }

  if (httpStatus === 401 || httpStatus === 403) {
    return {
      status: 'TIDAK VALID',
      shouldClearSession: true,
      message:
        serverMessage ||
        'Sesi login Anda tidak valid, telah kedaluwarsa, dicabut, atau akun dinonaktifkan.',
    };
  }

  if (httpStatus >= 200 && httpStatus < 300 && success && hasTeacher) {
    return {
      status: 'TERVALIDASI',
      shouldClearSession: false,
      message: null,
    };
  }

  return {
    status: 'TIDAK VALID',
    shouldClearSession: true,
    message:
      serverMessage ||
      'Verifikasi sesi oleh server tidak berhasil. Silakan masuk kembali.',
  };
}

export function evaluateStudentVerificationResponse(params: {
  httpStatus?: number;
  success?: boolean;
  verified?: boolean;
  networkError?: boolean;
  serverMessage?: string | null;
}): VerificationEvaluationResult {
  const { httpStatus, success, verified, networkError, serverMessage } = params;

  if (networkError || typeof httpStatus !== 'number' || httpStatus >= 500) {
    return {
      status: 'SERVER TIDAK TERSEDIA',
      shouldClearSession: false,
      message:
        serverMessage ||
        'Server ujian tidak dapat dijangkau. Sesi peserta tidak dapat dianggap valid sebelum diverifikasi ulang.',
    };
  }

  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    httpStatus === 404 ||
    httpStatus === 410 ||
    httpStatus === 423
  ) {
    return {
      status: 'TIDAK VALID',
      shouldClearSession: true,
      message:
        serverMessage ||
        'Sesi ujian peserta tidak valid, telah berakhir, atau akses ujian telah ditutup.',
    };
  }

  if (httpStatus >= 200 && httpStatus < 300 && success && verified) {
    return {
      status: 'TERVALIDASI',
      shouldClearSession: false,
      message: null,
    };
  }

  return {
    status: 'TIDAK VALID',
    shouldClearSession: true,
    message:
      serverMessage ||
      'Verifikasi sesi peserta tidak valid. Silakan masuk ulang melalui Portal Siswa.',
  };
}

export function canRenderAuthenticatedPortal(
  hasSession: boolean,
  status: SessionVerificationStatus,
  isVerifying: boolean
): boolean {
  return Boolean(hasSession && !isVerifying && status === 'TERVALIDASI');
}
