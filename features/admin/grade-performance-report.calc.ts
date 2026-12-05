import { getGradeInfo } from "@/lib/grading/ecz-grading-system";
import { ECZGrade } from "@/types/prisma-enums";
import {
  isPhysicsSubjectName,
  isChemistrySubjectName,
  hasRealMark,
  combinePhysicsChemistryMark,
  COMBINED_SCIENCE_LABEL,
  COMBINED_SCIENCE_SUBJECT_ID,
  type SubjectMarkRow,
} from "@/lib/grading/combined-science";

/**
 * Pure aggregation for the grade-wide Ministry report ("Subject by Gender
 * Analysis" + "Overall Performance"). No database access here — the service
 * loads the data and hands it in, which keeps this logic unit-testable and
 * verifiable against real data without a running app.
 */

export type MergeableSubjectRow = SubjectMarkRow & { sourceSubjectIds?: string[] };

/** One student's per-subject figures for the term, as a report card would show them. */
export interface StudentSubjectsInput {
  gender: "MALE" | "FEMALE";
  fullName: string;
  subjects: MergeableSubjectRow[];
}

/**
 * Grade 12 only: merges a student's Physics + Chemistry rows into one
 * "SCIENCE" row when both have a real mark (see combined-science.ts).
 * Leaves the array untouched otherwise, including when only one of the two
 * has a mark — that subject just stands alone.
 */
export function applyScienceMerge(subjects: MergeableSubjectRow[]): MergeableSubjectRow[] {
  const physics = subjects.find((s) => isPhysicsSubjectName(s.subject.name));
  const chemistry = subjects.find((s) => isChemistrySubjectName(s.subject.name));
  if (!physics || !chemistry || !hasRealMark(physics) || !hasRealMark(chemistry)) {
    return subjects;
  }
  const merged = combinePhysicsChemistryMark(physics, chemistry);
  const scienceRow: MergeableSubjectRow = {
    ...physics,
    ...merged,
    subjectId: COMBINED_SCIENCE_SUBJECT_ID,
    // Physics and Chemistry are usually taught by different teachers —
    // the Teachers table must look up both real subject IDs, not the
    // synthetic combined one.
    sourceSubjectIds: [physics.subjectId, chemistry.subjectId],
    subject: { name: COMBINED_SCIENCE_LABEL, code: COMBINED_SCIENCE_LABEL },
  };
  return [...subjects.filter((s) => s !== physics && s !== chemistry), scienceRow];
}

// Grade bands 1-6 are "credit or better" (quality), 1-8 is the full pass
// range (quantity) — grade 9 is the only failing band. This mirrors the
// SENIOR_GRADING scale in lib/grading/ecz-grading-system.ts, where symbol
// and ECZGrade band number are the same 1-9 value.
const CREDIT_BAND_MAX = 6;
const PASS_BAND_MAX = 8;
const GRADE_BANDS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
// "Best Grade" / "Best Performing Pupils" only recognise the top tier —
// Distinction 1/2 and Merit 3/4. A subject where nobody reached at least
// Merit 4 has no "best" to show.
const BEST_GRADE_MAX_BAND = 4;

function gradeBandNumber(grade: string): number {
  return parseInt(grade.replace("GRADE_", ""), 10);
}

export interface GenderCount {
  male: number;
  female: number;
  total: number;
}

function emptyGenderCount(): GenderCount {
  return { male: 0, female: 0, total: 0 };
}

function bump(count: GenderCount, gender: "MALE" | "FEMALE") {
  if (gender === "MALE") count.male++;
  else count.female++;
  count.total++;
}

function pct(numerator: number, denominator: number): number {
  return denominator > 0 ? parseFloat(((numerator / denominator) * 100).toFixed(1)) : 0;
}

export interface SubjectPerformanceRow {
  subjectId: string;
  subjectName: string;
  subjectCode: string;
  entered: GenderCount;
  sat: GenderCount;
  absent: GenderCount;
  // Keyed by grade band 1-9. Only male/female are shown on the grid.
  gradeCounts: Record<number, GenderCount>;
  // Percentage of SAT students in bands 1-6 / 1-8, per gender + combined.
  // The combined ("total") values are printed again as the shaded
  // "TOTAL QUALITY" / "TOTAL QUANTITY" columns.
  pct1to6: GenderCount;
  pct1to8: GenderCount;
}

export interface SubjectTeacherRow {
  subjectId: string;
  subjectName: string;
  teacherName: string;
  passRate: number;
  bestGrade: string;
  numberOfBestPupils: number;
  bestPerformingPupils: string;
}

export interface OverallPerformanceRow {
  entered: GenderCount;
  sat: GenderCount;
  absent: GenderCount;
  schoolCertificate: GenderCount;
  gce: GenderCount;
  fail: GenderCount;
  passRate: { male: number; female: number; total: number };
}

export interface GradePerformanceRows {
  subjects: SubjectPerformanceRow[];
  teachers: SubjectTeacherRow[];
  overall: OverallPerformanceRow;
}

interface SubjectAgg {
  subjectId: string;
  subjectName: string;
  subjectCode: string;
  sourceSubjectIds: string[];
  entered: GenderCount;
  sat: GenderCount;
  absent: GenderCount;
  gradeCounts: Record<number, GenderCount>;
  namesByBand: Record<number, string[]>;
}

/**
 * @param teacherNamesBySubjectId real Subject ID → teacher labels assigned
 *   to that subject in this grade's classes for the academic year.
 */
export function buildGradePerformanceRows(
  students: StudentSubjectsInput[],
  options: { mergeScience: boolean; teacherNamesBySubjectId: Map<string, string[]> }
): GradePerformanceRows {
  const subjectAggs = new Map<string, SubjectAgg>();

  const overall: OverallPerformanceRow = {
    entered: emptyGenderCount(),
    sat: emptyGenderCount(),
    absent: emptyGenderCount(),
    schoolCertificate: emptyGenderCount(),
    gce: emptyGenderCount(),
    fail: emptyGenderCount(),
    passRate: { male: 0, female: 0, total: 0 },
  };

  for (const student of students) {
    const gender = student.gender;
    bump(overall.entered, gender);

    let passCount = 0;
    let creditCount = 0;
    let hasEnglishPass = false;
    let studentSat = false;

    const effectiveSubjects = options.mergeScience
      ? applyScienceMerge(student.subjects)
      : student.subjects;

    for (const rcs of effectiveSubjects) {
      let agg = subjectAggs.get(rcs.subjectId);
      if (!agg) {
        agg = {
          subjectId: rcs.subjectId,
          subjectName: rcs.subject.name,
          subjectCode: rcs.subject.code,
          sourceSubjectIds: rcs.sourceSubjectIds ?? [rcs.subjectId],
          entered: emptyGenderCount(),
          sat: emptyGenderCount(),
          absent: emptyGenderCount(),
          gradeCounts: Object.fromEntries(GRADE_BANDS.map((b) => [b, emptyGenderCount()])),
          namesByBand: Object.fromEntries(GRADE_BANDS.map((b) => [b, []])),
        };
        subjectAggs.set(rcs.subjectId, agg);
      }

      bump(agg.entered, gender);

      // Three distinct states: a real mark, an explicit AB (the exam
      // happened and the student was marked absent), or no entry at all
      // (nothing recorded yet). Only the first two are outcomes — a subject
      // with nothing entered must NOT count every student as "absent".
      const hasMark = hasRealMark(rcs);
      const explicitlyAbsent = rcs.catAbsent || rcs.midAbsent || rcs.eotAbsent;

      if (!hasMark && !explicitlyAbsent) continue;

      if (!hasMark) {
        bump(agg.absent, gender);
        continue;
      }

      bump(agg.sat, gender);
      studentSat = true;

      if (rcs.grade) {
        const band = gradeBandNumber(rcs.grade);
        bump(agg.gradeCounts[band], gender);
        agg.namesByBand[band].push(student.fullName);

        // "Pass" = grade 1-8 (only band 9 fails); "credit" = grade 1-6.
        if (band <= PASS_BAND_MAX) {
          passCount++;
          if (rcs.subject.name.toLowerCase().includes("english")) {
            hasEnglishPass = true;
          }
        }
        if (band <= CREDIT_BAND_MAX) {
          creditCount++;
        }
      }
    }

    if (!studentSat) {
      bump(overall.absent, gender);
      continue;
    }

    bump(overall.sat, gender);

    // Official ECZ School Certificate award conditions (one sitting): pass
    // (1-8) in at least 6 subjects including English with credit (1-6) in
    // at least 1; OR pass in at least 5 including English with credit in at
    // least 2. At least one pass otherwise → Statement of Results (GCE);
    // zero passes → fail.
    const meetsSchoolCertificate =
      hasEnglishPass &&
      ((passCount >= 6 && creditCount >= 1) || (passCount >= 5 && creditCount >= 2));

    if (meetsSchoolCertificate) bump(overall.schoolCertificate, gender);
    else if (passCount >= 1) bump(overall.gce, gender);
    else bump(overall.fail, gender);
  }

  overall.passRate = {
    male: pct(overall.schoolCertificate.male + overall.gce.male, overall.sat.male),
    female: pct(overall.schoolCertificate.female + overall.gce.female, overall.sat.female),
    total: pct(overall.schoolCertificate.total + overall.gce.total, overall.sat.total),
  };

  const subjectRows: SubjectPerformanceRow[] = [];
  const teacherRows: SubjectTeacherRow[] = [];

  const sortedAggs = Array.from(subjectAggs.values()).sort((a, b) =>
    a.subjectName.localeCompare(b.subjectName)
  );

  const bandSum = (counts: Record<number, GenderCount>, max: number, field: keyof GenderCount) =>
    GRADE_BANDS.filter((b) => b <= max).reduce((sum, b) => sum + counts[b][field], 0);

  for (const agg of sortedAggs) {
    const pct1to6: GenderCount = {
      male: pct(bandSum(agg.gradeCounts, CREDIT_BAND_MAX, "male"), agg.sat.male),
      female: pct(bandSum(agg.gradeCounts, CREDIT_BAND_MAX, "female"), agg.sat.female),
      total: pct(bandSum(agg.gradeCounts, CREDIT_BAND_MAX, "total"), agg.sat.total),
    };
    const pct1to8: GenderCount = {
      male: pct(bandSum(agg.gradeCounts, PASS_BAND_MAX, "male"), agg.sat.male),
      female: pct(bandSum(agg.gradeCounts, PASS_BAND_MAX, "female"), agg.sat.female),
      total: pct(bandSum(agg.gradeCounts, PASS_BAND_MAX, "total"), agg.sat.total),
    };

    subjectRows.push({
      subjectId: agg.subjectId,
      subjectName: agg.subjectName,
      subjectCode: agg.subjectCode,
      entered: agg.entered,
      sat: agg.sat,
      absent: agg.absent,
      gradeCounts: agg.gradeCounts,
      pct1to6,
      pct1to8,
    });

    const bestBand = GRADE_BANDS.filter((b) => b <= BEST_GRADE_MAX_BAND).find(
      (b) => agg.gradeCounts[b].total > 0
    );
    const bestGrade = bestBand
      ? getGradeInfo(`GRADE_${bestBand}` as ECZGrade, "SENIOR")?.displayName.toUpperCase() ??
        String(bestBand)
      : "-";
    const bestPupilNames = bestBand ? agg.namesByBand[bestBand] : [];

    const teacherNames = Array.from(
      new Set(agg.sourceSubjectIds.flatMap((id) => options.teacherNamesBySubjectId.get(id) ?? []))
    );

    teacherRows.push({
      subjectId: agg.subjectId,
      subjectName: agg.subjectName,
      teacherName: teacherNames.length > 0 ? teacherNames.join(" / ") : "Unassigned",
      passRate: pct1to8.total,
      bestGrade,
      numberOfBestPupils: bestPupilNames.length,
      bestPerformingPupils: bestPupilNames.length > 0 ? bestPupilNames.join("/") : "-",
    });
  }

  // Template orders the Teachers table by pass rate, best subject first.
  teacherRows.sort((a, b) => b.passRate - a.passRate);

  return { subjects: subjectRows, teachers: teacherRows, overall };
}
