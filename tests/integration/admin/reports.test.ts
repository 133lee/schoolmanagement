import { describe, it, expect, beforeEach } from "vitest";
import { Role, AssessmentStatus } from "@prisma/client";
import { GET as getClasses } from "@/app/api/admin/reports/classes/route";
import { GET as getGrades } from "@/app/api/admin/reports/grades/route";
import { GET as getPerformance } from "@/app/api/admin/reports/performance/route";
import { GET as getSubjects } from "@/app/api/admin/reports/subjects/route";
import { GET as getTerms } from "@/app/api/admin/reports/terms/route";
import { GET as getSubjectAnalysis } from "@/app/api/admin/reports/subject-analysis/route";
import { GET as getGradePerformance } from "@/app/api/admin/reports/grade-performance/route";
import { POST as postAcademicPolicy } from "@/app/api/admin/settings/academic-policy/route";
import prisma from "@/lib/db/prisma";
import { callRoute } from "../../helpers/callRoute";
import { loginAs } from "../../helpers/auth";
import {
  resetDb,
  createTestUser,
  createTestAcademicYear,
  createTestTerm,
  createTestGrade,
  createTestClass,
  createTestSubject,
  createTestStudent,
  enrollTestStudent,
  createTestAssessment,
  createTestAssessmentResult,
  createTestReportCard,
  createTestReportCardSubject,
  createTestClassSubject,
} from "../../helpers/db";

describe("admin/reports", () => {
  let adminToken: string;
  let teacherToken: string;

  beforeEach(async () => {
    await resetDb();
    const admin = await createTestUser({ role: Role.ADMIN });
    adminToken = await loginAs(admin.user.email, admin.password);
    const teacher = await createTestUser({ role: Role.TEACHER });
    teacherToken = await loginAs(teacher.user.email, teacher.password);
  });

  describe("GET /api/admin/reports/classes", () => {
    it("requires ADMIN/HEAD_TEACHER and returns classes for a grade", async () => {
      const grade = await createTestGrade();
      const testClass = await createTestClass(grade.id, { name: "8A" });

      const denied = await callRoute(getClasses, {
        url: "/api/admin/reports/classes?gradeId=" + grade.id,
        token: teacherToken,
      });
      expect(denied.status).toBe(403);

      const { status, json } = await callRoute<{ data: { classes: { id: string; name: string }[] } }>(
        getClasses,
        { url: "/api/admin/reports/classes?gradeId=" + grade.id, token: adminToken }
      );

      expect(status).toBe(200);
      expect(json.data.classes.map((c) => c.id)).toContain(testClass.id);
    });

    it("400s when gradeId is missing", async () => {
      const { status } = await callRoute(getClasses, { url: "/api/admin/reports/classes", token: adminToken });
      expect(status).toBe(400);
    });
  });

  describe("GET /api/admin/reports/grades", () => {
    it("returns all grades", async () => {
      await createTestGrade();
      const { status, json } = await callRoute<{ data: { grades: unknown[] } }>(getGrades, {
        url: "/api/admin/reports/grades",
        token: adminToken,
      });
      expect(status).toBe(200);
      expect(json.data.grades.length).toBeGreaterThan(0);
    });
  });

  describe("GET /api/admin/reports/subjects", () => {
    it("returns all non-deleted subjects", async () => {
      const subject = await createTestSubject({ name: "Mathematics" });
      const { status, json } = await callRoute<{ data: { subjects: { id: string }[] } }>(getSubjects, {
        url: "/api/admin/reports/subjects",
        token: adminToken,
      });
      expect(status).toBe(200);
      expect(json.data.subjects.map((s) => s.id)).toContain(subject.id);
    });

    it("with gradeId, requires HEAD_TEACHER/ADMIN and scopes to that grade's own subjects", async () => {
      const gradeA = await createTestGrade({ level: "GRADE_8" });
      const gradeB = await createTestGrade({ level: "GRADE_9", sequence: 9 });
      const classA = await createTestClass(gradeA.id);
      const classB = await createTestClass(gradeB.id);
      const subjectInA = await createTestSubject({ name: "Geography" });
      const subjectInB = await createTestSubject({ name: "Religious Education" });
      await createTestClassSubject(classA.id, subjectInA.id);
      await createTestClassSubject(classB.id, subjectInB.id);

      const denied = await callRoute(getSubjects, {
        url: `/api/admin/reports/subjects?gradeId=${gradeA.id}`,
        token: teacherToken,
      });
      expect(denied.status).toBe(403);

      const { status, json } = await callRoute<{ data: { subjects: { id: string }[] } }>(getSubjects, {
        url: `/api/admin/reports/subjects?gradeId=${gradeA.id}`,
        token: adminToken,
      });
      expect(status).toBe(200);
      const ids = json.data.subjects.map((s) => s.id);
      expect(ids).toContain(subjectInA.id);
      expect(ids).not.toContain(subjectInB.id);
    });
  });

  describe("GET /api/admin/reports/terms", () => {
    it("returns terms with a formatted display name", async () => {
      const academicYear = await createTestAcademicYear();
      const term = await createTestTerm(academicYear.id);

      const { status, json } = await callRoute<{ data: { terms: { id: string; name: string }[] } }>(
        getTerms,
        { url: "/api/admin/reports/terms", token: adminToken }
      );

      expect(status).toBe(200);
      const found = json.data.terms.find((t) => t.id === term.id);
      expect(found).toBeDefined();
      expect(found!.name).toContain(String(academicYear.year));
    });
  });

  describe("GET /api/admin/reports/performance", () => {
    it("splits students into passed/failed by the 50% mark and computes stats", async () => {
      const admin = await createTestUser({ role: Role.ADMIN });
      const academicYear = await createTestAcademicYear();
      const term = await createTestTerm(academicYear.id);
      const grade = await createTestGrade();
      const testClass = await createTestClass(grade.id);

      const passingStudent = await createTestStudent({ firstName: "Passing" });
      const failingStudent = await createTestStudent({ firstName: "Failing" });

      await prisma.reportCard.create({
        data: {
          studentId: passingStudent.id,
          classId: testClass.id,
          termId: term.id,
          academicYearId: academicYear.id,
          classTeacherId: admin.teacherProfile!.id,
          averageMark: 75,
        },
      });
      await prisma.reportCard.create({
        data: {
          studentId: failingStudent.id,
          classId: testClass.id,
          termId: term.id,
          academicYearId: academicYear.id,
          classTeacherId: admin.teacherProfile!.id,
          averageMark: 30,
        },
      });

      const { status, json } = await callRoute<{
        data: { passed: unknown[]; failed: unknown[]; stats: { totalStudents: number; passRate: number } };
      }>(getPerformance, {
        url: `/api/admin/reports/performance?classId=${testClass.id}&termId=${term.id}`,
        token: adminToken,
      });

      expect(status).toBe(200);
      expect(json.data.passed).toHaveLength(1);
      expect(json.data.failed).toHaveLength(1);
      expect(json.data.stats.totalStudents).toBe(2);
      expect(json.data.stats.passRate).toBe(50);
    });

    it("400s when classId/termId are missing", async () => {
      const { status } = await callRoute(getPerformance, {
        url: "/api/admin/reports/performance",
        token: adminToken,
      });
      expect(status).toBe(400);
    });
  });

  describe("GET /api/admin/reports/subject-analysis", () => {
    it("rejects roles below DEPUTY_HEAD/HEAD_TEACHER/ADMIN", async () => {
      const { status } = await callRoute(getSubjectAnalysis, {
        url: "/api/admin/reports/subject-analysis?gradeId=x&subjectId=y&termId=z",
        token: teacherToken,
      });
      expect(status).toBe(403);
    });

    it("400s when required params are missing", async () => {
      const { status } = await callRoute(getSubjectAnalysis, {
        url: "/api/admin/reports/subject-analysis",
        token: adminToken,
      });
      expect(status).toBe(400);
    });

    it("aggregates real totals/pass-rate across all classes in the grade", async () => {
      const academicYear = await createTestAcademicYear();
      const term = await createTestTerm(academicYear.id);
      const grade = await createTestGrade();
      const classA = await createTestClass(grade.id, { name: "A" });
      const classB = await createTestClass(grade.id, { name: "B" });
      const subject = await createTestSubject({ name: "Biology" });

      // Grade-level aggregation only pools classes that actually offer this
      // subject (see admin-subject-analysis.service.ts) — without these, a
      // class with an assessment for a subject it isn't formally linked to
      // would be silently excluded from the aggregate.
      await createTestClassSubject(classA.id, subject.id);
      await createTestClassSubject(classB.id, subject.id);

      const studentInA = await createTestStudent({ firstName: "InA", gender: "MALE" });
      const studentInB = await createTestStudent({ firstName: "InB", gender: "FEMALE" });
      await enrollTestStudent(studentInA.id, classA.id, academicYear.id);
      await enrollTestStudent(studentInB.id, classB.id, academicYear.id);

      const assessmentA = await createTestAssessment(subject.id, classA.id, term.id, {
        examType: "CAT",
        totalMarks: 100,
        status: "COMPLETED",
      });
      const assessmentB = await createTestAssessment(subject.id, classB.id, term.id, {
        examType: "CAT",
        totalMarks: 100,
        status: "COMPLETED",
      });
      await createTestAssessmentResult(studentInA.id, assessmentA.id, 90);
      await createTestAssessmentResult(studentInB.id, assessmentB.id, 20);

      const { status, json } = await callRoute<{
        data: {
          totalClasses: number;
          totalStudents: { male: number; female: number; total: number };
          quantityPass: { passed: number; total: number; rate: number };
        };
      }>(getSubjectAnalysis, {
        url: `/api/admin/reports/subject-analysis?gradeId=${grade.id}&subjectId=${subject.id}&termId=${term.id}&assessmentType=CAT`,
        token: adminToken,
      });

      expect(status).toBe(200);
      expect(json.data.totalClasses).toBe(2);
      expect(json.data.totalStudents).toEqual({ male: 1, female: 1, total: 2 });
      // Passing threshold is 40% of totalMarks: 90 passes, 20 fails.
      expect(json.data.quantityPass).toMatchObject({ passed: 1, total: 2, rate: 50 });
    });

    it("uses the configured academic-policy pass mark, not a hardcoded 40%", async () => {
      // Raise the secondary pass mark to 95% — a 90% score, which would pass
      // under the default 40%, must now fail. Proves the calculation reads
      // the saved policy live rather than a hardcoded threshold.
      const policyRes = await callRoute(postAcademicPolicy, {
        method: "POST",
        url: "/api/admin/settings/academic-policy",
        token: adminToken,
        body: { secondary_subject_pass_mark: 95 },
      });
      expect(policyRes.status).toBe(200);

      const academicYear = await createTestAcademicYear();
      const term = await createTestTerm(academicYear.id);
      const grade = await createTestGrade(); // defaults to GRADE_8 -> JUNIOR/secondary
      const testClass = await createTestClass(grade.id);
      const subject = await createTestSubject({ name: "Chemistry" });
      await createTestClassSubject(testClass.id, subject.id);

      const student = await createTestStudent({ firstName: "Near90", gender: "MALE" });
      await enrollTestStudent(student.id, testClass.id, academicYear.id);

      const assessment = await createTestAssessment(subject.id, testClass.id, term.id, {
        examType: "CAT",
        totalMarks: 100,
        status: "COMPLETED",
      });
      await createTestAssessmentResult(student.id, assessment.id, 90);

      const { status, json } = await callRoute<{
        data: { quantityPass: { passed: number; total: number; rate: number } };
      }>(getSubjectAnalysis, {
        url: `/api/admin/reports/subject-analysis?gradeId=${grade.id}&subjectId=${subject.id}&termId=${term.id}&assessmentType=CAT`,
        token: adminToken,
      });

      expect(status).toBe(200);
      // Under the default 40% threshold this would be passed:1 — the
      // configured 95% threshold must actually take effect.
      expect(json.data.quantityPass).toMatchObject({ passed: 0, total: 1, rate: 0 });
    });
  });

  describe("GET /api/admin/reports/grade-performance", () => {
    it("rejects roles below DEPUTY_HEAD", async () => {
      const { status } = await callRoute(getGradePerformance, {
        url: "/api/admin/reports/grade-performance?gradeId=x&termId=y",
        token: teacherToken,
      });
      expect(status).toBe(403);
    });

    it("400s when gradeId/termId are missing", async () => {
      const { status } = await callRoute(getGradePerformance, {
        url: "/api/admin/reports/grade-performance",
        token: adminToken,
      });
      expect(status).toBe(400);
    });

    /**
     * The report is computed LIVE from COMPLETED assessment results (not from
     * stored report cards), so fixtures enter marks the way teachers do:
     * a COMPLETED assessment per subject + a result row per student.
     */
    async function setupGrade(level: "GRADE_8" | "GRADE_10" | "GRADE_12", subjectNames: string[]) {
      const academicYear = await createTestAcademicYear();
      const term = await createTestTerm(academicYear.id);
      const grade = await createTestGrade({ level });
      const testClass = await createTestClass(grade.id);
      const subjects = [];
      for (const name of subjectNames) {
        const subject = await createTestSubject({ name });
        await createTestClassSubject(testClass.id, subject.id);
        subjects.push(subject);
      }
      const assessmentIds = new Map<string, string>();
      // One COMPLETED CAT per subject, created lazily, out of 100 — so a
      // raw mark is also the percentage.
      const enterMark = async (studentId: string, subjectId: string, mark: number | "AB") => {
        let assessmentId = assessmentIds.get(subjectId);
        if (!assessmentId) {
          assessmentId = (await createTestAssessment(subjectId, testClass.id, term.id)).id;
          assessmentIds.set(subjectId, assessmentId);
        }
        await createTestAssessmentResult(
          studentId,
          assessmentId,
          mark === "AB" ? 0 : mark,
          { isAbsent: mark === "AB" }
        );
      };
      const addStudent = async (firstName: string, gender: "MALE" | "FEMALE") => {
        const student = await createTestStudent({ firstName, gender });
        await enrollTestStudent(student.id, testClass.id, academicYear.id);
        return student;
      };
      const fetchReport = () =>
        callRoute<{
          data: {
            subjects: Array<{
              subjectName: string;
              entered: { total: number };
              sat: { male: number; female: number; total: number };
              absent: { total: number };
              gradeCounts: Record<string, { total: number }>;
              pct1to6: { total: number };
              pct1to8: { total: number };
            }>;
            teachers: Array<{ subjectName: string; bestGrade: string; numberOfBestPupils: number }>;
            overall: {
              sat: { total: number };
              schoolCertificate: { total: number };
              gce: { total: number };
              fail: { total: number };
            };
          };
        }>(getGradePerformance, {
          url: `/api/admin/reports/grade-performance?gradeId=${grade.id}&termId=${term.id}`,
          token: adminToken,
        });
      return { academicYear, term, grade, testClass, subjects, enterMark, addStudent, fetchReport };
    }

    it("excludes a student with no marks entered from both SAT and ABSENT, but counts an explicit AB", async () => {
      const { subjects: [history], enterMark, addStudent, fetchReport } = await setupGrade("GRADE_10", ["History"]);

      const studentWithMark = await addStudent("HasMark", "MALE");
      const studentAbsent = await addStudent("MarkedAbsent", "MALE");
      // Nothing entered at all — the History teacher hasn't marked this
      // student yet. Must NOT be treated as an absence.
      await addStudent("NoDataYet", "FEMALE");

      await enterMark(studentWithMark.id, history.id, 80);
      await enterMark(studentAbsent.id, history.id, "AB");

      const { status, json } = await fetchReport();

      expect(status).toBe(200);
      const row = json.data.subjects.find((s) => s.subjectName === "History");
      expect(row).toBeDefined();
      expect(row!.entered.total).toBe(3);
      expect(row!.sat.total).toBe(1);
      // Must be 1, not 2 — the no-data student is neither sat nor absent.
      expect(row!.absent.total).toBe(1);
    });

    it("reflects marks entered/completed AFTER report cards were generated (stale report cards are ignored)", async () => {
      // Regression: cards generated before teachers finished marking froze
      // the report at zeros for most subjects, even though the marks were
      // in the system.
      const admin = await createTestUser({ role: Role.ADMIN });
      const { academicYear, term, testClass, subjects: [english], addStudent, fetchReport } =
        await setupGrade("GRADE_10", ["English Language"]);

      const boy = await addStudent("Boy", "MALE");
      const girl = await addStudent("Girl", "FEMALE");

      // Report cards generated "early" — no marks on them at all.
      for (const s of [boy, girl]) {
        const rc = await createTestReportCard(s.id, testClass.id, term.id, academicYear.id, admin.teacherProfile!.id);
        await createTestReportCardSubject(rc.id, english.id, {});
      }

      // Marks are entered afterwards, and the assessment only becomes
      // COMPLETED later still.
      const assessment = await createTestAssessment(english.id, testClass.id, term.id, {
        status: AssessmentStatus.DRAFT,
      });
      await createTestAssessmentResult(boy.id, assessment.id, 72); // grade 2
      await createTestAssessmentResult(girl.id, assessment.id, 30); // grade 9

      // Still DRAFT → not an outcome yet.
      let { json } = await fetchReport();
      let row = json.data.subjects.find((s) => s.subjectName === "English Language")!;
      expect(row.sat.total).toBe(0);

      await prisma.assessment.update({
        where: { id: assessment.id },
        data: { status: AssessmentStatus.COMPLETED },
      });

      ({ json } = await fetchReport());
      row = json.data.subjects.find((s) => s.subjectName === "English Language")!;
      expect(row.entered.total).toBe(2);
      expect(row.sat).toEqual({ male: 1, female: 1, total: 2 });
      expect(row.gradeCounts["2"].total).toBe(1);
      expect(row.gradeCounts["9"].total).toBe(1);
      expect(json.data.overall.sat.total).toBe(2);
      expect(json.data.overall.gce.total).toBe(1);
      expect(json.data.overall.fail.total).toBe(1);
    });

    it("uses the same CAT 20 / MID 30 / EOT 50 weighting as report card generation", async () => {
      const { term, testClass, subjects: [maths], addStudent, fetchReport } =
        await setupGrade("GRADE_10", ["Mathematics"]);
      const student = await addStudent("Weighted", "MALE");

      // CAT 100, MID 0, EOT 50 → 0.2*100 + 0.3*0 + 0.5*50 = 45 → grade 7.
      for (const [examType, mark] of [["CAT", 100], ["MID", 0], ["EOT", 50]] as const) {
        const a = await createTestAssessment(maths.id, testClass.id, term.id, { examType });
        await createTestAssessmentResult(student.id, a.id, mark);
      }

      const { json } = await fetchReport();
      const row = json.data.subjects.find((s) => s.subjectName === "Mathematics")!;
      expect(row.gradeCounts["7"].total).toBe(1);
    });

    it("uses the Junior 5-point scale's own cut-offs for a non-Form Grade 8 class", async () => {
      // Class "A" on Grade 8 → Junior scale (Distinction 1, Merit 2, Credit 3,
      // Pass 4, Fail 9). Senior cut-offs would count the Pass-4 student as a
      // credit and print Merit 2 as "DISTINCTION 2".
      const { subjects: [geo], enterMark, addStudent, fetchReport } = await setupGrade("GRADE_8", ["Geography"]);
      const merit = await addStudent("MeritPupil", "MALE");
      const pass = await addStudent("PassPupil", "FEMALE");
      await enterMark(merit.id, geo.id, 62); // Junior GRADE_2 (Merit)
      await enterMark(pass.id, geo.id, 45); // Junior GRADE_4 (Pass)

      const { status, json } = await fetchReport();

      expect(status).toBe(200);
      const row = json.data.subjects.find((s) => s.subjectName === "Geography")!;
      expect(row.gradeCounts["2"].total).toBe(1);
      expect(row.gradeCounts["4"].total).toBe(1);
      expect(row.pct1to6.total).toBe(50); // quality: only the Merit is credit-or-better
      expect(row.pct1to8.total).toBe(100); // quantity: both passed
      const teacherRow = json.data.teachers.find((t) => t.subjectName === "Geography")!;
      expect(teacherRow.bestGrade).toBe("MERIT 2");
      expect(teacherRow.numberOfBestPupils).toBe(1);
    });

    it("does NOT merge Physics + Chemistry outside Grade 12", async () => {
      const { subjects: [physics, chemistry], enterMark, addStudent, fetchReport } =
        await setupGrade("GRADE_10", ["Physics", "Chemistry"]);
      const student = await addStudent("BothSciencesG10", "MALE");
      await enterMark(student.id, physics.id, 80);
      await enterMark(student.id, chemistry.id, 60);

      const { json } = await fetchReport();
      const subjectNames = json.data.subjects.map((s) => s.subjectName);
      expect(subjectNames).toEqual(expect.arrayContaining(["Physics", "Chemistry"]));
      expect(subjectNames).not.toContain("SCIENCE");
    });

    it("merges Physics + Chemistry into one SCIENCE row when a student has a real mark in both (Grade 12 only)", async () => {
      const { subjects: [physics, chemistry], enterMark, addStudent, fetchReport } =
        await setupGrade("GRADE_12", ["Physics", "Chemistry"]);
      const student = await addStudent("BothSciences", "MALE");
      await enterMark(student.id, physics.id, 80);
      await enterMark(student.id, chemistry.id, 60);

      const { status, json } = await fetchReport();

      expect(status).toBe(200);
      const subjectNames = json.data.subjects.map((s) => s.subjectName);
      expect(subjectNames).toContain("SCIENCE");
      expect(subjectNames).not.toContain("Physics");
      expect(subjectNames).not.toContain("Chemistry");
    });

    it("does NOT merge when only one of Physics/Chemistry has a real mark — it stands alone", async () => {
      const { subjects: [physics], enterMark, addStudent, fetchReport } =
        await setupGrade("GRADE_12", ["Physics", "Chemistry"]);
      const student = await addStudent("PhysicsOnly", "MALE");
      await enterMark(student.id, physics.id, 80);
      // Chemistry teacher hasn't entered anything for this student yet.

      const { status, json } = await fetchReport();

      expect(status).toBe(200);
      const subjectNames = json.data.subjects.map((s) => s.subjectName);
      expect(subjectNames).toContain("Physics");
      expect(subjectNames).not.toContain("SCIENCE");
    });

    it("classifies School Certificate / GCE / Fail per the official ECZ rule (English required, no Maths requirement)", async () => {
      const { subjects, enterMark, addStudent, fetchReport } = await setupGrade("GRADE_12", [
        "English Language",
        ...Array.from({ length: 5 }, (_, i) => `Elective ${i}`),
      ]);
      const [english, ...others] = subjects;

      // School Certificate, route "6 passes including English + >=1 credit":
      // English at grade 4 (60%, a credit) + five subjects at grade 7 (47%,
      // a pass, not a credit) = 6 passes, 1 credit, English passed.
      const scStudent = await addStudent("CertStudent", "MALE");
      await enterMark(scStudent.id, english.id, 60);
      for (const s of others) await enterMark(scStudent.id, s.id, 47);

      // GCE: only English + 1 elective pass (2 passes total), 0 credits.
      const gceStudent = await addStudent("GceStudent", "FEMALE");
      await enterMark(gceStudent.id, english.id, 47);
      await enterMark(gceStudent.id, others[0].id, 47);
      for (const s of others.slice(1)) await enterMark(gceStudent.id, s.id, 10);

      // Fail: grade 9 in every subject, including English.
      const failStudent = await addStudent("FailStudent", "MALE");
      await enterMark(failStudent.id, english.id, 10);
      for (const s of others) await enterMark(failStudent.id, s.id, 10);

      const { status, json } = await fetchReport();

      expect(status).toBe(200);
      expect(json.data.overall.schoolCertificate.total).toBe(1);
      expect(json.data.overall.gce.total).toBe(1);
      expect(json.data.overall.fail.total).toBe(1);
    });
  });
});
