import type { GradeLevel as PrismaGradeLevel } from "@prisma/client";
import prisma from "@/lib/db/prisma";
import { logger } from "@/lib/logger/logger";
import { NotFoundError, BadRequestError } from "@/lib/http/errors";
import { Role, AssessmentStatus } from "@/types/prisma-enums";
import { requireMinimumRole, AuthContext } from "@/lib/auth/authorization";
import { resolveECZLevel, type GradeLevel } from "@/lib/grading/ecz-grading-system";
import { computeSubjectMark } from "@/lib/grading/subject-marks";
import { formatTeacherLabel } from "@/lib/utils";
import {
  buildGradePerformanceRows,
  type StudentSubjectsInput,
  type SubjectPerformanceRow,
  type SubjectTeacherRow,
  type OverallPerformanceRow,
} from "./grade-performance-report.calc";

export type {
  GenderCount,
  SubjectPerformanceRow,
  SubjectTeacherRow,
  OverallPerformanceRow,
} from "./grade-performance-report.calc";

export interface GradePerformanceReport {
  gradeLevel: GradeLevel;
  gradeName: string;
  termLabel: string;
  academicYearLabel: string;
  totalClasses: number;
  subjects: SubjectPerformanceRow[];
  teachers: SubjectTeacherRow[];
  overall: OverallPerformanceRow;
}

function studentFullName(student: {
  firstName: string;
  middleName?: string | null;
  lastName: string;
}): string {
  return [student.firstName, student.middleName, student.lastName].filter(Boolean).join(" ");
}

/**
 * Grade-wide performance report ("Subject by Gender Analysis" + "Overall
 * Performance") — mirrors the Ministry of Education two-page paper form.
 *
 * Computed LIVE from the term's COMPLETED assessment results, using the
 * exact same per-subject calculation as report card generation
 * (lib/grading/subject-marks.ts).
 *
 * It deliberately does NOT read the stored report_cards snapshot. Report
 * cards are frozen at the moment they're generated, so cards generated
 * before teachers finished marking (or before assessments were set to
 * COMPLETED) left this report showing zeros for most subjects even though
 * the marks were in the system.
 */
export class GradePerformanceReportService {
  async getGradeReport(
    gradeId: string,
    termId: string,
    context: AuthContext
  ): Promise<GradePerformanceReport> {
    requireMinimumRole(context, Role.DEPUTY_HEAD, "Admin access required to view this report");

    if (!gradeId || !termId) {
      throw new BadRequestError("Grade ID and Term ID are required");
    }

    const grade = await prisma.grade.findUnique({
      where: { id: gradeId },
      select: { id: true, name: true, level: true },
    });
    if (!grade) throw new NotFoundError("Grade not found");

    const term = await prisma.term.findUnique({
      where: { id: termId },
      select: {
        id: true,
        termType: true,
        academicYearId: true,
        academicYear: { select: { year: true } },
      },
    });
    if (!term) throw new NotFoundError("Term not found");

    const classes = await prisma.class.findMany({
      where: { gradeId, status: "ACTIVE" },
      select: { id: true, name: true },
    });
    const classIds = classes.map((c) => c.id);
    const gradeLevel = resolveECZLevel(grade.level, grade.name, classes[0]?.name);

    logger.info("Generating grade performance report", {
      gradeId,
      termId,
      classCount: classes.length,
    });

    const students =
      classIds.length === 0
        ? []
        : await this.loadStudentSubjects(grade, classes, term.id, term.academicYearId);

    const teacherNamesBySubjectId = new Map<string, string[]>();
    if (classIds.length > 0) {
      const assignments = await prisma.subjectTeacherAssignment.findMany({
        where: {
          classId: { in: classIds },
          academicYearId: term.academicYearId,
          endedAt: null,
        },
        select: {
          subjectId: true,
          teacher: { select: { firstName: true, lastName: true } },
        },
      });
      for (const a of assignments) {
        const names = teacherNamesBySubjectId.get(a.subjectId) ?? [];
        const label = formatTeacherLabel(a.teacher);
        if (!names.includes(label)) names.push(label);
        teacherNamesBySubjectId.set(a.subjectId, names);
      }
    }

    const rows = buildGradePerformanceRows(students, {
      mergeScience: grade.level === "GRADE_12",
      teacherNamesBySubjectId,
      gradeLevel,
    });

    logger.info("Grade performance report generated", {
      gradeId,
      termId,
      subjectCount: rows.subjects.length,
      studentsIncluded: students.length,
    });

    return {
      gradeLevel,
      gradeName: grade.name,
      termLabel: term.termType,
      academicYearLabel: term.academicYear?.year ? String(term.academicYear.year) : "",
      totalClasses: classes.length,
      ...rows,
    };
  }

  /**
   * Builds, for every student enrolled in the grade's classes that academic
   * year, the same per-subject figures their report card would show if it
   * were generated right now: one row per subject on their class's
   * curriculum (ClassSubject), from that class's COMPLETED assessments.
   */
  private async loadStudentSubjects(
    grade: { level: PrismaGradeLevel; name: string },
    classes: Array<{ id: string; name: string }>,
    termId: string,
    academicYearId: string
  ): Promise<StudentSubjectsInput[]> {
    const classIds = classes.map((c) => c.id);

    const [enrollments, classSubjects, assessments] = await Promise.all([
      prisma.studentClassEnrollment.findMany({
        where: {
          classId: { in: classIds },
          academicYearId,
          // COMPLETED = finished the year in this class; still belongs on
          // that year's reports. TRANSFERRED / WITHDRAWN students don't.
          status: { in: ["ACTIVE", "COMPLETED"] },
        },
        select: {
          classId: true,
          student: {
            select: { id: true, firstName: true, middleName: true, lastName: true, gender: true },
          },
        },
      }),
      prisma.classSubject.findMany({
        where: { classId: { in: classIds } },
        select: {
          classId: true,
          subjectId: true,
          subject: { select: { name: true, code: true } },
        },
      }),
      prisma.assessment.findMany({
        where: { classId: { in: classIds }, termId, status: AssessmentStatus.COMPLETED },
        select: {
          classId: true,
          subjectId: true,
          examType: true,
          totalMarks: true,
          results: { select: { studentId: true, marksObtained: true, isAbsent: true } },
        },
        orderBy: { createdAt: "asc" },
      }),
    ]);

    const subjectsByClass = new Map<string, typeof classSubjects>();
    for (const cs of classSubjects) {
      const list = subjectsByClass.get(cs.classId) ?? [];
      list.push(cs);
      subjectsByClass.set(cs.classId, list);
    }

    // classId|subjectId → that subject's assessments in that class, each with
    // a studentId → result lookup.
    const assessmentsByClassSubject = new Map<
      string,
      Array<{
        examType: string;
        totalMarks: number;
        resultByStudent: Map<string, { marksObtained: number; isAbsent: boolean }>;
      }>
    >();
    for (const a of assessments) {
      const key = `${a.classId}|${a.subjectId}`;
      const list = assessmentsByClassSubject.get(key) ?? [];
      list.push({
        examType: a.examType,
        totalMarks: a.totalMarks,
        resultByStudent: new Map(a.results.map((r) => [r.studentId, r])),
      });
      assessmentsByClassSubject.set(key, list);
    }

    const levelByClass = new Map(
      classes.map((c) => [c.id, resolveECZLevel(grade.level, grade.name, c.name)])
    );

    return enrollments.map(({ classId, student }) => {
      const gradeLevel = levelByClass.get(classId) ?? "SENIOR";
      const subjects = (subjectsByClass.get(classId) ?? []).map((cs) => {
        const subjectAssessments = (
          assessmentsByClassSubject.get(`${classId}|${cs.subjectId}`) ?? []
        ).map((a) => ({
          examType: a.examType,
          totalMarks: a.totalMarks,
          result: a.resultByStudent.get(student.id) ?? null,
        }));
        return {
          subjectId: cs.subjectId,
          subject: cs.subject,
          ...computeSubjectMark(subjectAssessments, gradeLevel),
        };
      });

      return {
        gender: student.gender,
        fullName: studentFullName(student),
        subjects,
      };
    });
  }
}

export const gradePerformanceReportService = new GradePerformanceReportService();
