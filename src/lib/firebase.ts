import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

// Pertahankan konfigurasi projectId dan firestoreDatabaseId yang sudah ada
export const FIREBASE_PROJECT_ID = String(firebaseConfig.projectId || '').trim();
export const FIRESTORE_DATABASE_ID = String(firebaseConfig.firestoreDatabaseId || '').trim();

export const app: FirebaseApp =
  getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

export const db: Firestore = FIRESTORE_DATABASE_ID
  ? getFirestore(app, FIRESTORE_DATABASE_ID)
  : getFirestore(app);

export const auth: Auth = getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const firebaseClientOptions = firebaseConfig;

export const BOOTSTRAPPED_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
export const BOOTSTRAPPED_ADMIN_EMAILS: readonly string[] = [
  'smpn1pabedilan.159@gmail.com',
];

export function isBootstrappedAdminEmail(email: string | null | undefined): boolean {
  const clean = String(email || '').trim().toLowerCase();
  return Boolean(clean && BOOTSTRAPPED_ADMIN_EMAILS.includes(clean));
}

// Blueprint-synchronized regex and volumetric bounds (from firebase-blueprint.json)
export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  TOKEN_PATTERN: /^[A-Z0-9_-]+$/,
  MAX_ID_LENGTH: 128,
  MAX_TOKEN_LENGTH: 32,
  MAX_EMAIL_LENGTH: 160,
  MAX_DISPLAY_NAME_LENGTH: 120,
  MAX_PHOTO_URL_LENGTH: 500,
  MAX_TITLE_LENGTH: 180,
  MAX_SUBJECT_LENGTH: 100,
  MAX_GRADE_LENGTH: 60,
  MAX_TOPIC_LENGTH: 200,
  MAX_URL_LENGTH: 500,
  MAX_QUESTIONS_LIST: 100,
  MAX_QUESTION_TEXT_LENGTH: 2000,
  MAX_ANSWER_TEXT_LENGTH: 1000,
  MAX_STUDENT_NAME_LENGTH: 120,
  MAX_NISN_LENGTH: 40,
  MAX_KELAS_LENGTH: 50,
  MAX_SHORT_TEXT_LENGTH: 40,
  MAX_META_LENGTH: 50,
  MAX_TIMESTAMP_TEXT_LENGTH: 64,
  MAX_SCHOOL_NAME_LENGTH: 160,
  MAX_LOG_ACTION_LENGTH: 80,
  MAX_LOG_COLLECTION_LENGTH: 60,
  MAX_LOG_DETAILS_LENGTH: 300,
  MAX_CODE_GS_LENGTH: 120000,
} as const;

export function emailToAllowlistId(email: string): string {
  const normalized = String(email || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .slice(0, BLUEPRINT_LIMITS.MAX_ID_LENGTH);
  return normalized || 'unknown_email';
}

export function sanitizeBlueprintId(raw: string, fallbackPrefix = 'doc'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, BLUEPRINT_LIMITS.MAX_ID_LENGTH);
  if (cleaned.length >= 1 && BLUEPRINT_LIMITS.ID_PATTERN.test(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}_${Date.now()}`;
}

export function sanitizeBlueprintToken(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, BLUEPRINT_LIMITS.MAX_TOKEN_LENGTH);
  if (cleaned.length >= 3 && BLUEPRINT_LIMITS.TOKEN_PATTERN.test(cleaned)) {
    return cleaned;
  }
  return 'CBT';
}

export function truncateString(raw: unknown, maxLen: number, fallback = ''): string {
  const trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
  const resolved = trimmed.length > 0 ? trimmed : fallback;
  return resolved.slice(0, maxLen);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isNetworkOrOfflineError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || '').toLowerCase()
      : '';
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'auth/network-request-failed' ||
    msg.includes('client is offline') ||
    msg.includes('network-request-failed') ||
    msg.includes('failed to get document because the client is offline') ||
    msg.includes('unavailable') ||
    msg.includes('network error') ||
    msg.includes('failed to fetch')
  );
}

export async function verifyFirestoreConnection(): Promise<{ online: boolean; message: string }> {
  if (typeof window === 'undefined') {
    return { online: true, message: 'Server environment' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { online: false, message: 'Perangkat sedang offline (tidak ada koneksi internet).' };
  }
  try {
    await getDocFromServer(doc(db, 'systemSettings', 'primary'));
    return { online: true, message: 'Koneksi Cloud Firestore aktif.' };
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code || '').toLowerCase()
        : '';
    // permission-denied proves server round-trip succeeded even for anonymous/non-admin callers
    if (code === 'permission-denied') {
      return { online: true, message: 'Koneksi Cloud Firestore aktif.' };
    }
    if (isNetworkOrOfflineError(error)) {
      return {
        online: false,
        message: 'Tidak dapat menjangkau Cloud Firestore. Periksa koneksi internet Anda.',
      };
    }
    return { online: true, message: 'Koneksi Cloud Firestore aktif.' };
  }
}

export async function testConnection(): Promise<boolean> {
  if (typeof window === 'undefined') return true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (isNetworkOrOfflineError(error)) {
      console.error('Please check your Firebase configuration or internet connection.');
      return false;
    }
    return true;
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

export default app;
