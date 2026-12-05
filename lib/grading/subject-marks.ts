import { calculateECZGrade, type GradeLevel } from "./ecz-grading-system";
import type { ECZGrade } from "@/types/prisma-enums";

/**
 * Single source of truth for turning one student's assessment results in
 * one subject into the CAT / MID / EOT / total / ECZ grade figures shown on
 * a report card.
 *
 * Used by BOTH report card generation (reportCard.service.ts) and the
 * grade-wide Ministry report (grade-performance-report.service.ts), so the
 * two can never disagree about how a mark is computed.
 */

export type ComponentExamType = "CAT" | "MID" | "EOT";

/** One COMPLETED assessment for the subject, plus this student's result on it (if any). */
export interface AssessmentResultInput {
  examType: ComponentExamType | string;
  totalMarks: number;
  result?: { marksObtained: number; isAbsent: boolean } | null;
}

export interface ComputedSubjectMark {
  catMark: number | null;
  midMark: number | null;
  eotMark: number | null;
  catAbsent: boolean;
  midAbsent: boolean;
  eotAbsent: boolean;
  totalMark: number;
  grade: ECZGrade;
}

// CAT: 20%, MID: 30%, EOT: 50% — normalised over whichever components exist.
const WEIGHTS = { CAT: 0.2, MID: 0.3, EOT: 0.5 } as const;

export function computeSubjectMark(
  assessments: AssessmentResultInput[],
  gradeLevel: GradeLevel
): ComputedSubjectMark {
  let catMark: number | null = null;
  let midMark: number | null = null;
  let eotMark: number | null = null;
  let catAbsent = false;
  let midAbsent = false;
  let eotAbsent = false;

  for (const assessment of assessments) {
    const result = assessment.result;
    if (!result) continue;

    // An absent result has marksObtained stored as 0 — that's not a real
    // score, so it's excluded from the mark (stays null, dropped from the
    // weighted average below) and flagged separately so the report card
    // prints "AB" instead of a misleading 0%.
    if (result.isAbsent) {
      if (assessment.examType === "CAT") catAbsent = true;
      else if (assessment.examType === "MID") midAbsent = true;
      else if (assessment.examType === "EOT") eotAbsent = true;
      continue;
    }

    // Percentage, rounded to a whole number — report cards never display
    // fractional marks.
    const percentage = Math.round((result.marksObtained / assessment.totalMarks) * 100);

    if (assessment.examType === "CAT") catMark = percentage;
    else if (assessment.examType === "MID") midMark = percentage;
    else if (assessment.examType === "EOT") eotMark = percentage;
  }

  let totalMark = 0;
  let weightSum = 0;
  if (catMark !== null) {
    totalMark += catMark * WEIGHTS.CAT;
    weightSum += WEIGHTS.CAT;
  }
  if (midMark !== null) {
    totalMark += midMark * WEIGHTS.MID;
    weightSum += WEIGHTS.MID;
  }
  if (eotMark !== null) {
    totalMark += eotMark * WEIGHTS.EOT;
    weightSum += WEIGHTS.EOT;
  }
  // Normalise if not all exams were written, then round to a whole number.
  if (weightSum > 0) {
    totalMark = Math.round(totalMark / weightSum);
  }

  return {
    catMark,
    midMark,
    eotMark,
    catAbsent,
    midAbsent,
    eotAbsent,
    totalMark,
    grade: calculateECZGrade(totalMark, gradeLevel),
  };
}
