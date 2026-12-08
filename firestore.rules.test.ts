import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  getDocs,
  query,
  where,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';

let testEnv: RulesTestEnvironment;

async function setup() {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-cbt-spenpasa',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
    },
  });
}

async function runSecurityRulesSuite() {
  await setup();

  try {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const outsiderDb = testEnv
      .authenticatedContext('outsider', {
        email: 'stranger@gmail.com',
        email_verified: true,
      })
      .firestore();
    const guruDb = testEnv
      .authenticatedContext('userA', {
        email: 'guru.a@sekolah.sch.id',
        email_verified: true,
      })
      .firestore();
    const pengawasDb = testEnv
      .authenticatedContext('pengawasUid', {
        email: 'pengawas@sekolah.sch.id',
        email_verified: true,
      })
      .firestore();
    const adminSekolahDb = testEnv
      .authenticatedContext('adminSekolahUid', {
        email: 'admin.sekolah@sekolah.sch.id',
        email_verified: true,
      })
      .firestore();
    const primaryAdminDb = testEnv
      .authenticatedContext('primaryAdminUid', {
        email: 'smpn1pabedilan.159@gmail.com',
        email_verified: true,
      })
      .firestore();
    const primaryAdminDevice2Db = testEnv
      .authenticatedContext('primaryAdminUid', {
        email: 'smpn1pabedilan.159@gmail.com',
        email_verified: true,
      })
      .firestore();
    const spoofDifferentUidAdminDb = testEnv
      .authenticatedContext('otherUid999', {
        email: 'smpn1pabedilan.159@gmail.com',
        email_verified: true,
      })
      .firestore();
    const legacyRemovedAdminDb = testEnv
      .authenticatedContext('legacyRemovedAdminUid', {
        email: 'feri.yana111783@gmail.com',
        email_verified: true,
      })
      .firestore();
    const unverifiedOwnerAdminDb = testEnv
      .authenticatedContext('attacker2', {
        email: 'smpn1pabedilan.159@gmail.com',
        email_verified: false,
      })
      .firestore();
    const anonStudent1Db = testEnv
      .authenticatedContext('anonStudent1', {
        firebase: { sign_in_provider: 'anonymous' },
      })
      .firestore();
    const portalStudent2Db = testEnv
      .authenticatedContext('anonStudent2', {
        firebase: { sign_in_provider: 'anonymous' },
      })
      .firestore();

    // Seed foundational fixtures bypassing client rules
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'allowedAccounts', 'guru_a_sekolah_sch_id'), {
        id: 'guru_a_sekolah_sch_id',
        email: 'guru.a@sekolah.sch.id',
        displayName: 'Guru A',
        role: 'Guru Mapel',
        isActive: true,
        addedByUid: 'primaryAdminUid',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'allowedAccounts', 'pengawas_sekolah_sch_id'), {
        id: 'pengawas_sekolah_sch_id',
        email: 'pengawas@sekolah.sch.id',
        displayName: 'Pengawas Ujian',
        role: 'Pengawas',
        isActive: true,
        addedByUid: 'primaryAdminUid',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'allowedAccounts', 'admin_sekolah_sekolah_sch_id'), {
        id: 'admin_sekolah_sekolah_sch_id',
        email: 'admin.sekolah@sekolah.sch.id',
        displayName: 'Admin Sekolah',
        role: 'Admin Sekolah',
        isActive: true,
        addedByUid: 'primaryAdminUid',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'exams', 'EXAM1'), {
        token: 'EXAM1',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        sharedEmails: ['pengawas@sekolah.sch.id', 'admin.sekolah@sekolah.sch.id'],
        quizTitle: 'Ujian Matematika',
        subject: 'Matematika',
        grade: 'VIII',
        totalQuestions: 20,
        durationMinutes: 60,
        maxViolations: 3,
        waitingRoomEnabled: false,
        isExamStarted: true,
        isActive: true,
        status: 'active',
        expiryDateTime: '',
        googleFormUrl: '',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'exams', 'EX_DONE'), {
        token: 'EX_DONE',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        quizTitle: 'Ujian Selesai',
        subject: 'IPA',
        grade: 'IX',
        totalQuestions: 10,
        durationMinutes: 45,
        maxViolations: 3,
        waitingRoomEnabled: false,
        isExamStarted: false,
        isActive: false,
        status: 'finished',
        expiryDateTime: '',
        googleFormUrl: '',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'questions', 'q_live_1'), {
        questionId: 'q_live_1',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        sharedEmails: ['admin.sekolah@sekolah.sch.id'],
        examId: 'EXAM1',
        subject: 'Matematika',
        grade: 'VIII',
        number: 1,
        type: 'pilihan_ganda',
        stimulus: '',
        question: 'Berapa hasil 2 + 2?',
        options: [{ key: 'A', text: '4' }],
        categoryLabels: [],
        statements: [{ id: 'st1', text: 'Pernyataan 1' }],
        cognitiveLevel: 'C1',
        points: 10,
        isPublic: true,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'questionKeys', 'q_live_1'), {
        questionId: 'q_live_1',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        sharedEmails: ['admin.sekolah@sekolah.sch.id'],
        examId: 'EXAM1',
        subject: 'Matematika',
        grade: 'VIII',
        number: 1,
        type: 'pilihan_ganda',
        options: [{ key: 'A', text: '4' }],
        categoryLabels: [],
        statements: [{ id: 'st1', text: 'Pernyataan 1', correctCategory: 'Benar' }],
        correctAnswer: 'A',
        explanation: '2 + 2 = 4',
        cognitiveLevel: 'C1',
        points: 10,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      // Seed server-graded scores & exam_results (representing backend server-side grading)
      await setDoc(doc(db, 'scores', 'anonStudent1_EXAM1_att1'), {
        resultId: 'anonStudent1_EXAM1_att1',
        uid: 'anonStudent1',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        sharedEmails: ['guru.a@sekolah.sch.id', 'pengawas@sekolah.sch.id'],
        examId: 'EXAM1',
        studentCode: 'NISN001',
        studentName: 'Siswa Satu',
        kelas: 'VIII-A',
        totalQuestions: 1,
        correctCount: 1,
        score: 100,
        maxScore: 100,
        percentage: 100,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        gradedOnServer: true,
        gradingSignature: 'hmac_server_sig_123456',
        attemptNumber: 1,
        attemptId: 'att-1',
        idempotencyKey: 'idem-1',
        finalScorePolicy: 'highest',
        submittedAt: '2026-01-01T00:00:00Z',
        completedAt: Timestamp.now(),
        createdAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'exam_results', 'anonStudent1_EXAM1_att1'), {
        resultId: 'anonStudent1_EXAM1_att1',
        uid: 'anonStudent1',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        sharedEmails: ['guru.a@sekolah.sch.id', 'pengawas@sekolah.sch.id'],
        examId: 'EXAM1',
        studentCode: 'NISN001',
        studentName: 'Siswa Satu',
        kelas: 'VIII-A',
        totalQuestions: 1,
        correctCount: 1,
        score: 100,
        maxScore: 100,
        percentage: 100,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        gradedOnServer: true,
        gradingSignature: 'hmac_server_sig_123456',
        attemptNumber: 1,
        attemptId: 'att-1',
        idempotencyKey: 'idem-1',
        finalScorePolicy: 'highest',
        submittedAt: '2026-01-01T00:00:00Z',
        completedAt: Timestamp.now(),
        createdAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'users', 'userB', 'private', 'info'), {
        uid: 'userB',
        email: 'user.b@sekolah.sch.id',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'activityLogs', 'log_1'), {
        id: 'log_1',
        actorUid: 'userA',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        action: 'LOGIN',
        targetCollection: 'users',
        targetId: 'userA',
        details: 'Login test',
        createdAt: Timestamp.now(),
      });
    });

    // =========================================================================
    // ROLE 0 & OUTSIDER: Unauthenticated & Non-allowlisted Denied Everywhere
    // =========================================================================
    await assertFails(getDoc(doc(unauthDb, 'exams', 'EXAM1')));
    await assertFails(getDoc(doc(unauthDb, 'questions', 'q_live_1')));
    await assertFails(getDoc(doc(unauthDb, 'questionKeys', 'q_live_1')));
    await assertFails(
      setDoc(doc(outsiderDb, 'users', 'outsider'), {
        uid: 'outsider',
        displayName: 'Stranger',
        photoURL: '',
        role: 'Guru Mapel',
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(getDoc(doc(outsiderDb, 'webAppSettings', 'primary')));
    await assertFails(getDoc(doc(outsiderDb, 'schoolPreferences', 'primary')));
    await assertFails(getDocs(collection(outsiderDb, 'students')));
    await assertFails(getDocs(collection(outsiderDb, 'examResults')));
    await assertFails(getDoc(doc(outsiderDb, 'questionKeys', 'q_live_1')));

    // =========================================================================
    // ROLE 1 & 2: Anonymous Student & Portal-Authenticated Student Isolation
    // =========================================================================
    // Can read/list active exams and public questions, CANNOT read finished exam or private questionKeys
    await assertSucceeds(getDoc(doc(anonStudent1Db, 'exams', 'EXAM1')));
    await assertSucceeds(
      getDocs(
        query(
          collection(anonStudent1Db, 'exams'),
          where('isActive', '==', true),
          where('status', 'in', ['active', 'scheduled'])
        )
      )
    );
    await assertFails(getDoc(doc(anonStudent1Db, 'exams', 'EX_DONE')));
    await assertSucceeds(getDoc(doc(anonStudent1Db, 'questions', 'q_live_1')));
    await assertSucceeds(getDocs(query(collection(anonStudent1Db, 'questions'), where('isPublic', '==', true))));
    await assertSucceeds(getDocs(query(collection(anonStudent1Db, 'answers'), where('uid', '==', 'anonStudent1'))));
    await assertFails(getDoc(doc(anonStudent1Db, 'questionKeys', 'q_live_1')));
    await assertFails(getDocs(collection(anonStudent1Db, 'questionKeys')));

    // Cannot create/mutate questions (even without keys)
    await assertFails(
      setDoc(doc(anonStudent1Db, 'questions', 'q_anon_inject'), {
        questionId: 'q_anon_inject',
        ownerId: 'anonStudent1',
        examId: 'EXAM1',
        subject: 'IPA',
        grade: 'VIII',
        number: 2,
        type: 'pilihan_ganda',
        stimulus: '',
        question: 'Injected',
        options: [],
        categoryLabels: [],
        statements: [],
        cognitiveLevel: 'C1',
        points: 10,
        isPublic: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Can create & update ONLY own answers, isolated from other student UID
    await assertSucceeds(
      setDoc(doc(anonStudent1Db, 'answers', 'anonStudent1_EXAM1_q_live_1'), {
        answerId: 'anonStudent1_EXAM1_q_live_1',
        uid: 'anonStudent1',
        examId: 'EXAM1',
        studentCode: 'NISN001',
        questionId: 'q_live_1',
        selectedAnswer: 'A',
        submittedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      updateDoc(doc(anonStudent1Db, 'answers', 'anonStudent1_EXAM1_q_live_1'), {
        selectedAnswer: 'B',
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(getDoc(doc(portalStudent2Db, 'answers', 'anonStudent1_EXAM1_q_live_1')));
    await assertFails(
      updateDoc(doc(portalStudent2Db, 'answers', 'anonStudent1_EXAM1_q_live_1'), {
        selectedAnswer: 'C',
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      setDoc(doc(portalStudent2Db, 'answers', 'anonStudent2_EXAM1_q_live_1'), {
        answerId: 'anonStudent2_EXAM1_q_live_1',
        uid: 'anonStudent2',
        examId: 'EXAM1',
        studentCode: 'NISN002',
        questionId: 'q_live_1',
        selectedAnswer: 'A',
        submittedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // P1 CRITICAL: Anonymous/Portal student CANNOT create, update, or delete scores or exam_results (even with gradedOnServer: true)
    await assertFails(
      setDoc(doc(anonStudent1Db, 'scores', 'anonStudent1_EXAM1_att2'), {
        resultId: 'anonStudent1_EXAM1_att2',
        uid: 'anonStudent1',
        examId: 'EXAM1',
        studentCode: 'NISN001',
        studentName: 'Siswa Satu',
        kelas: 'VIII-A',
        totalQuestions: 1,
        correctCount: 1,
        score: 100,
        maxScore: 100,
        percentage: 100,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        gradedOnServer: true,
        gradingSignature: 'forged_sig_1234567890',
        submittedAt: '2026-01-01',
        completedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(anonStudent1Db, 'exam_results', 'anonStudent1_EXAM1_att2'), {
        resultId: 'anonStudent1_EXAM1_att2',
        uid: 'anonStudent1',
        examId: 'EXAM1',
        studentCode: 'NISN001',
        studentName: 'Siswa Satu',
        kelas: 'VIII-A',
        totalQuestions: 1,
        correctCount: 1,
        score: 100,
        maxScore: 100,
        percentage: 100,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        gradedOnServer: true,
        gradingSignature: 'forged_sig_1234567890',
        submittedAt: '2026-01-01',
        completedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(anonStudent1Db, 'exam_results', 'anonStudent1_EXAM1_att1'), { score: 999 })
    );
    await assertFails(deleteDoc(doc(anonStudent1Db, 'exam_results', 'anonStudent1_EXAM1_att1')));

    // Student CAN read own server-graded score/result, CANNOT read another student's result
    await assertSucceeds(getDoc(doc(anonStudent1Db, 'scores', 'anonStudent1_EXAM1_att1')));
    await assertSucceeds(getDoc(doc(anonStudent1Db, 'exam_results', 'anonStudent1_EXAM1_att1')));
    await assertFails(getDoc(doc(portalStudent2Db, 'scores', 'anonStudent1_EXAM1_att1')));
    await assertFails(getDoc(doc(portalStudent2Db, 'exam_results', 'anonStudent1_EXAM1_att1')));

    // Anonymous student CANNOT read admin/school collections
    await assertFails(getDoc(doc(anonStudent1Db, 'systemSettings', 'primary')));
    await assertFails(getDoc(doc(anonStudent1Db, 'webAppSettings', 'primary')));
    await assertFails(getDoc(doc(anonStudent1Db, 'schoolPreferences', 'primary')));
    await assertFails(getDocs(collection(anonStudent1Db, 'students')));
    await assertFails(getDocs(collection(anonStudent1Db, 'teacherAccounts')));
    await assertFails(getDocs(collection(anonStudent1Db, 'questionBanks')));
    await assertFails(getDocs(collection(anonStudent1Db, 'examResults')));

    // =========================================================================
    // ROLE 3: Guru Mapel (Verified Allowlisted Teacher)
    // =========================================================================
    // Rejects putting correctAnswer / explanation / correctCategory inside public /questions
    await assertFails(
      setDoc(doc(guruDb, 'questions', 'q_guru_leak'), {
        questionId: 'q_guru_leak',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        examId: 'EXAM1',
        subject: 'IPA',
        grade: 'VIII',
        number: 3,
        type: 'pilihan_ganda',
        stimulus: '',
        question: 'Simbol kimia air adalah?',
        options: [{ key: 'A', text: 'H2O' }],
        categoryLabels: [],
        statements: [],
        correctAnswer: 'A',
        explanation: 'H2O adalah rumus kimia air.',
        cognitiveLevel: 'C1',
        points: 10,
        isPublic: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(guruDb, 'questions', 'q_guru_cat_leak'), {
        questionId: 'q_guru_cat_leak',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        examId: 'EXAM1',
        subject: 'IPA',
        grade: 'VIII',
        number: 4,
        type: 'pgk_kategori',
        stimulus: '',
        question: 'Klasifikasi zat',
        options: [],
        categoryLabels: ['Benar', 'Salah'],
        statements: [{ id: 'st1', text: 'Air adalah H2O', correctCategory: 'Benar' }],
        cognitiveLevel: 'C2',
        points: 10,
        isPublic: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Public question WITHOUT answer key SUCCEEDS + private /questionKeys SUCCEEDS
    await assertSucceeds(
      setDoc(doc(guruDb, 'questions', 'q_guru_1'), {
        questionId: 'q_guru_1',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        sharedEmails: ['admin.sekolah@sekolah.sch.id'],
        examId: 'EXAM1',
        subject: 'IPA',
        grade: 'VIII',
        number: 3,
        type: 'pilihan_ganda',
        stimulus: '',
        question: 'Simbol kimia air adalah?',
        options: [{ key: 'A', text: 'H2O' }],
        categoryLabels: [],
        statements: [{ id: 'st1', text: 'Pernyataan A' }],
        cognitiveLevel: 'C1',
        points: 10,
        isPublic: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      setDoc(doc(guruDb, 'questionKeys', 'q_guru_1'), {
        questionId: 'q_guru_1',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        sharedEmails: ['admin.sekolah@sekolah.sch.id'],
        examId: 'EXAM1',
        subject: 'IPA',
        grade: 'VIII',
        number: 3,
        type: 'pilihan_ganda',
        options: [{ key: 'A', text: 'H2O' }],
        categoryLabels: [],
        statements: [{ id: 'st1', text: 'Pernyataan A', correctCategory: 'Benar' }],
        correctAnswer: 'A',
        explanation: 'H2O adalah rumus kimia air.',
        cognitiveLevel: 'C1',
        points: 10,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(guruDb, 'questionKeys', 'q_guru_1')));

    // Guru can read shared scores / exam_results, CANNOT write scores / exam_results / examResults
    await assertSucceeds(getDoc(doc(guruDb, 'scores', 'anonStudent1_EXAM1_att1')));
    await assertSucceeds(getDoc(doc(guruDb, 'exam_results', 'anonStudent1_EXAM1_att1')));
    await assertFails(
      setDoc(doc(guruDb, 'examResults', 'res_guru_forge'), {
        id: 'res_guru_forge',
        examId: 'EXAM1',
        ownerId: 'userA',
        studentName: 'Budi',
        nisn: '12345',
        kelas: 'VIII-A',
        token: 'EXAM1',
        score: 100,
        maxScore: 100,
        percentage: 100,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        submittedAt: '2026-01-01',
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(guruDb, 'users', 'userA'), {
        uid: 'userA',
        displayName: 'Guru A',
        photoURL: '',
        role: 'Admin Utama',
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      setDoc(doc(guruDb, 'users', 'userA'), {
        uid: 'userA',
        displayName: 'Guru A',
        photoURL: '',
        role: 'Guru Mapel',
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // =========================================================================
    // ROLE 4: Pengawas (Proctor) — Supervision Only, ZERO Question Keys/Writes
    // =========================================================================
    await assertSucceeds(getDoc(doc(pengawasDb, 'exams', 'EXAM1')));
    await assertSucceeds(getDoc(doc(pengawasDb, 'answers', 'anonStudent1_EXAM1_q_live_1')));
    await assertSucceeds(getDoc(doc(pengawasDb, 'scores', 'anonStudent1_EXAM1_att1')));
    await assertSucceeds(getDoc(doc(pengawasDb, 'exam_results', 'anonStudent1_EXAM1_att1')));
    // Pengawas CAN toggle exam waitingRoom / start / active status
    await assertSucceeds(
      updateDoc(doc(pengawasDb, 'exams', 'EXAM1'), {
        waitingRoomEnabled: true,
        isExamStarted: false,
        updatedAt: serverTimestamp(),
      })
    );
    // Pengawas CANNOT read or write private /questionKeys
    await assertFails(getDoc(doc(pengawasDb, 'questionKeys', 'q_live_1')));
    await assertFails(
      setDoc(doc(pengawasDb, 'questionKeys', 'q_pengawas'), {
        questionId: 'q_pengawas',
        ownerId: 'pengawasUid',
        subject: 'IPA',
        grade: 'VIII',
        number: 1,
        type: 'pilihan_ganda',
        options: [],
        categoryLabels: [],
        statements: [],
        correctAnswer: 'A',
        explanation: '',
        cognitiveLevel: 'C1',
        points: 10,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    // Pengawas CANNOT edit quizTitle / questions / students / scores / examResults
    await assertFails(
      updateDoc(doc(pengawasDb, 'exams', 'EXAM1'), {
        quizTitle: 'Modified by Pengawas',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(pengawasDb, 'students', 'std_pengawas'), {
        id: 'std_pengawas',
        ownerId: 'pengawasUid',
        name: 'Siswa P',
        nisn: '1111',
        kelas: 'VIII-A',
        ruang: '01',
        sesi: '1',
        status: 'Aktif',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // =========================================================================
    // ROLE 5: Admin Sekolah (School Admin) — Manage School Data, NOT Primary/Scores
    // =========================================================================
    await assertSucceeds(
      setDoc(doc(adminSekolahDb, 'students', 'std_admin_1'), {
        id: 'std_admin_1',
        ownerId: 'adminSekolahUid',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        name: 'Siswa Baru',
        nisn: '2026001',
        kelas: 'VIII-A',
        ruang: '01',
        sesi: '1',
        status: 'Aktif',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(adminSekolahDb, 'questionKeys', 'q_guru_1')));
    // Admin Sekolah CANNOT modify systemSettings/primary or examResults or scores
    await assertFails(getDoc(doc(adminSekolahDb, 'systemSettings', 'primary')));
    await assertFails(
      setDoc(doc(adminSekolahDb, 'examResults', 'res_school_admin'), {
        id: 'res_school_admin',
        examId: 'EXAM1',
        ownerId: 'adminSekolahUid',
        studentName: 'Budi',
        nisn: '12345',
        kelas: 'VIII-A',
        token: 'EXAM1',
        score: 95,
        maxScore: 100,
        percentage: 95,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        submittedAt: '2026-01-01',
        createdAt: serverTimestamp(),
      })
    );

    // =========================================================================
    // ROLE 6: Admin Utama (Primary Admin) + Legacy/Spoof Guards + P1 Client-Write Lock
    // =========================================================================
    await assertFails(
      setDoc(doc(legacyRemovedAdminDb, 'systemSettings', 'primary'), {
        id: 'primary',
        primaryAdminEmail: 'feri.yana111783@gmail.com',
        allowlistEnabled: true,
        migrationApproved: false,
        schoolName: 'SMP Test',
        updatedByUid: 'legacyRemovedAdminUid',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(unverifiedOwnerAdminDb, 'systemSettings', 'primary'), {
        id: 'primary',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        allowlistEnabled: true,
        migrationApproved: false,
        schoolName: 'SMP Test',
        updatedByUid: 'attacker2',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    await assertSucceeds(
      setDoc(doc(primaryAdminDb, 'systemSettings', 'primary'), {
        id: 'primary',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        allowlistEnabled: true,
        migrationApproved: true,
        schoolName: 'SMPN 1 Pabedilan',
        updatedByUid: 'primaryAdminUid',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(primaryAdminDevice2Db, 'systemSettings', 'primary')));
    await assertSucceeds(
      setDoc(doc(primaryAdminDb, 'webAppSettings', 'primary'), {
        id: 'primary',
        ownerId: 'primaryAdminUid',
        webAppUrl: 'https://script.google.com/macros/s/test/exec',
        guruName: 'Admin SMPN 1 Pabedilan',
        shuffleQuestions: true,
        shuffleOptions: false,
        customCodeGs: 'function doGet() {}',
        updatedByUid: 'primaryAdminUid',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(primaryAdminDevice2Db, 'webAppSettings', 'primary')));

    // Primary Admin can write public question WITHOUT answer keys AND private questionKeys, and sync examResults with retake metadata
    await assertSucceeds(
      setDoc(doc(primaryAdminDb, 'questions', 'q_admin_1'), {
        questionId: 'q_admin_1',
        ownerId: 'primaryAdminUid',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        examId: 'EXAM1',
        subject: 'Matematika',
        grade: 'VIII',
        number: 2,
        type: 'pilihan_ganda',
        stimulus: '',
        question: 'Berapa hasil 3 x 3?',
        options: [{ key: 'A', text: '9' }],
        categoryLabels: [],
        statements: [],
        cognitiveLevel: 'C1',
        points: 10,
        isPublic: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      setDoc(doc(primaryAdminDb, 'questionKeys', 'q_admin_1'), {
        questionId: 'q_admin_1',
        ownerId: 'primaryAdminUid',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        examId: 'EXAM1',
        subject: 'Matematika',
        grade: 'VIII',
        number: 2,
        type: 'pilihan_ganda',
        options: [{ key: 'A', text: '9' }],
        categoryLabels: [],
        statements: [],
        correctAnswer: 'A',
        explanation: '3 x 3 = 9',
        cognitiveLevel: 'C1',
        points: 10,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    // Primary Admin can write non-server-graded manual/GAS examResults,
    // while ANY client attempt to forge gradedOnServer: true on examResults MUST FAIL.
    await assertSucceeds(
      setDoc(doc(primaryAdminDb, 'examResults', 'res_primary_manual_1'), {
        id: 'res_primary_manual_1',
        examId: 'EXAM1',
        ownerId: 'primaryAdminUid',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        studentName: 'Siswa Manual',
        nisn: 'NISN002',
        kelas: 'VIII-A',
        token: 'EXAM1',
        score: 85,
        maxScore: 100,
        percentage: 85,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        submittedAt: '2026-01-01T01:00:00Z',
        createdAt: serverTimestamp(),
      })
    );

    await assertFails(
      setDoc(doc(primaryAdminDb, 'examResults', 'res_primary_retake_2'), {
        id: 'res_primary_retake_2',
        examId: 'EXAM1',
        ownerId: 'primaryAdminUid',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        studentName: 'Siswa Satu',
        nisn: 'NISN001',
        kelas: 'VIII-A',
        token: 'EXAM1',
        score: 90,
        maxScore: 100,
        percentage: 90,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        submittedAt: '2026-01-01T01:00:00Z',
        attemptNumber: 2,
        attemptId: 'att-2',
        idempotencyKey: 'idem-2',
        gradedOnServer: true,
        gradingSignature: 'hmac_server_sig_att2',
        uid: 'anonStudent1',
        createdAt: serverTimestamp(),
      })
    );

    // Server-seeded canonical examResults: student can read/list OWN, cannot read another student's, cannot tamper
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'examResults', 'res_server_anon1'), {
        id: 'res_server_anon1',
        resultId: 'res_server_anon1',
        examId: 'EXAM1',
        ownerId: 'primaryAdminUid',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        studentName: 'Siswa Satu',
        nisn: 'NISN001',
        studentCode: 'NISN001',
        kelas: 'VIII-A',
        token: 'EXAM1',
        totalQuestions: 10,
        correctCount: 9,
        score: 90,
        maxScore: 100,
        percentage: 90,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        submittedAt: '2026-01-01T01:00:00Z',
        attemptNumber: 1,
        attemptId: 'att-1',
        idempotencyKey: 'idem-1',
        finalScorePolicy: 'highest',
        isEffectiveResult: true,
        gradedOnServer: true,
        gradingSignature: 'hmac_server_sig_att1',
        uid: 'anonStudent1',
        sourceCollection: 'examResults',
        createdAt: serverTimestamp(),
      });
    });

    await assertSucceeds(getDoc(doc(anonStudent1Db, 'examResults', 'res_server_anon1')));
    await assertSucceeds(getDocs(query(collection(anonStudent1Db, 'examResults'), where('uid', '==', 'anonStudent1'))));
    await assertFails(getDoc(doc(portalStudent2Db, 'examResults', 'res_server_anon1')));
    await assertFails(getDocs(query(collection(portalStudent2Db, 'examResults'), where('uid', '==', 'anonStudent1'))));
    await assertFails(updateDoc(doc(primaryAdminDb, 'examResults', 'res_server_anon1'), { score: 100 }));
    await assertFails(getDoc(doc(primaryAdminDb, 'examResultLedgers', 'EXAM1__nisn_nisn001')));
    await assertFails(setDoc(doc(primaryAdminDb, 'examResultLedgers', 'EXAM1__nisn_nisn001'), { attemptCount: 1 }));
    await assertFails(getDoc(doc(primaryAdminDb, 'examResultIdempotency', 'EXAM1__idem1')));
    await assertFails(setDoc(doc(primaryAdminDb, 'examResultIdempotency', 'EXAM1__idem1'), { idempotencyKey: 'idem1' }));
    await assertFails(getDoc(doc(anonStudent1Db, 'examResultIdempotency', 'EXAM1__idem1')));
    await assertFails(getDoc(doc(primaryAdminDb, 'questionKeyMeta', 'EXAM1')));
    await assertFails(setDoc(doc(primaryAdminDb, 'questionKeyMeta', 'EXAM1'), { keyVersion: 1 }));

    // Even Primary Admin client cannot directly write final live scores/exam_results (P1 strict server-only)
    await assertFails(
      setDoc(doc(primaryAdminDb, 'scores', 'forged_by_client'), {
        resultId: 'forged_by_client',
        uid: 'anonStudent1',
        examId: 'EXAM1',
        studentCode: 'NISN001',
        studentName: 'Siswa Satu',
        kelas: 'VIII-A',
        totalQuestions: 1,
        correctCount: 1,
        score: 100,
        maxScore: 100,
        percentage: 100,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        gradedOnServer: true,
        gradingSignature: 'hmac_server_sig_123456',
        submittedAt: '2026-01-01',
        completedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
      })
    );

    // Different UID spoofing Primary Admin email MUST fail
    await assertFails(getDoc(doc(spoofDifferentUidAdminDb, 'systemSettings', 'primary')));

    // Additional structural checks (invalid ID, timestamp tamper, terminal exam mutation, unscoped list)
    await assertFails(getDocs(collection(guruDb, 'questionBanks')));
    await assertFails(
      updateDoc(doc(guruDb, 'exams', 'EX_DONE'), {
        status: 'active',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(updateDoc(doc(guruDb, 'activityLogs', 'log_1'), { details: 'Edited' }));
    await assertFails(getDoc(doc(guruDb, 'users', 'userB', 'private', 'info')));
    await assertSucceeds(
      getDocs(query(collection(guruDb, 'questions'), where('isPublic', '==', true)))
    );
    await assertFails(
      setDoc(doc(guruDb, 'students', 'bad$id!!'), {
        id: 'bad$id!!',
        ownerId: 'userA',
        name: 'Siti',
        nisn: '9988',
        kelas: 'VIII-A',
        ruang: '',
        sesi: '',
        status: 'Aktif',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // P1/QuestionKeys: Bootstrapped Primary Admin (scoped), Guru Mapel (scoped), and Admin Sekolah can list/read questionKeys; Pengawas and Anonymous CANNOT
    await assertSucceeds(
      getDocs(
        query(
          collection(primaryAdminDb, 'questionKeys'),
          where('primaryAdminEmail', '==', 'smpn1pabedilan.159@gmail.com')
        )
      )
    );
    await assertSucceeds(getDocs(query(collection(guruDb, 'questionKeys'), where('ownerId', '==', 'userA'))));
    await assertFails(getDocs(query(collection(pengawasDb, 'questionKeys'))));
    await assertFails(getDocs(query(collection(anonStudent1Db, 'questionKeys'))));
    await assertFails(getDoc(doc(pengawasDb, 'questionKeys', 'q_admin_1')));
    await assertFails(getDoc(doc(anonStudent1Db, 'questionKeys', 'q_admin_1')));

    // Audit Hardening 1: Pengawas CANNOT self-escalate profile role to Guru Mapel
    await assertFails(
      setDoc(doc(pengawasDb, 'users', 'pengawasUid'), {
        uid: 'pengawasUid',
        displayName: 'Pengawas Escalate',
        photoURL: '',
        role: 'Guru Mapel',
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Audit Hardening 2: Student CANNOT submit answers to finished exam (EX_DONE)
    await assertFails(
      setDoc(doc(anonStudent1Db, 'answers', 'anonStudent1_EX_DONE_q_live_1'), {
        answerId: 'anonStudent1_EX_DONE_q_live_1',
        uid: 'anonStudent1',
        examId: 'EX_DONE',
        studentCode: 'NISN001',
        questionId: 'q_live_1',
        selectedAnswer: 'A',
        submittedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Audit Hardening 3: Sensitive exams/EXAM1/private/adminMeta accessible to Guru/Admin, DENIED to Pengawas & Students
    await assertSucceeds(
      setDoc(doc(guruDb, 'exams', 'EXAM1', 'private', 'adminMeta'), {
        id: 'adminMeta',
        examId: 'EXAM1',
        ownerId: 'userA',
        primaryAdminEmail: 'smpn1pabedilan.159@gmail.com',
        sharedEmails: ['admin.sekolah@sekolah.sch.id'],
        googleFormEditUrl: 'https://docs.google.com/forms/d/secret/edit',
        driveFolderUrl: 'https://drive.google.com/drive/folders/secret',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(guruDb, 'exams', 'EXAM1', 'private', 'adminMeta')));
    await assertFails(getDoc(doc(pengawasDb, 'exams', 'EXAM1', 'private', 'adminMeta')));
    await assertFails(getDoc(doc(anonStudent1Db, 'exams', 'EXAM1', 'private', 'adminMeta')));

    // Audit Hardening 4: Pengawas DENIED access to questionBanks, manualForms, rekapMeta
    await assertFails(getDoc(doc(pengawasDb, 'questionBanks', 'bank_1')));
    await assertFails(getDoc(doc(pengawasDb, 'manualForms', 'form_1')));
    await assertFails(getDoc(doc(pengawasDb, 'rekapMeta', 'meta_1')));

    // P2/P4: Teacher/Admin can update finalScorePolicy to valid values ('highest'|'latest'|'first'), invalid value or Pengawas update fails
    await assertSucceeds(
      updateDoc(doc(guruDb, 'exams', 'EXAM1'), {
        finalScorePolicy: 'latest',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(guruDb, 'exams', 'EXAM1'), {
        finalScorePolicy: 'average_invalid',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(pengawasDb, 'exams', 'EXAM1'), {
        finalScorePolicy: 'first',
        updatedAt: serverTimestamp(),
      })
    );

    console.log('All 6-role + P1/P2/P4 Firestore Security Rules emulator assertions PASSED!');
  } finally {
    await testEnv.cleanup();
  }
}

runSecurityRulesSuite();
