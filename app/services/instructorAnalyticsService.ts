import { db } from "~/db";
import {
  CourseStatus,
  LessonProgressStatus,
  courses,
  enrollments,
  lessonProgress,
  lessons,
  modules,
  purchases,
  quizAttempts,
  quizzes,
} from "~/db/schema";
import { and, count, countDistinct, eq, sql, sum } from "drizzle-orm";

// ─── Instructor Analytics Service ───
// All-time metrics for an instructor's own courses, computed with SQL aggregates.
// Each metric is pre-aggregated per course in its own subquery before joining,
// so joins never fan out and double-count (e.g. a team purchase is one
// purchase row, counted once regardless of seats).
// Uses positional parameters (project convention).

// A rate over a zero denominator (no enrollments, or no attempted quizzes) is
// undefined, not 0% — return null so the view can show "—".
function rate(numerator: number, denominator: number) {
  return denominator === 0 ? null : numerator / denominator;
}

// The raw per-course sums every derived metric is built from. Rows and totals
// share them, so totals stay pooled (sum of numerators ÷ sum of denominators).
type MetricSums = {
  students: number;
  earnings: number;
  completed: number;
  progressSum: number;
  attemptedPairs: number;
  bestScoreSum: number;
  passedPairs: number;
};

function toMetrics({
  students,
  earnings,
  completed,
  progressSum,
  attemptedPairs,
  bestScoreSum,
  passedPairs,
}: MetricSums) {
  return {
    students,
    earnings,
    completionRate: rate(completed, students),
    averageProgress: rate(progressSum, students),
    averageQuizScore: rate(bestScoreSum, attemptedPairs),
    quizPassRate: rate(passedPairs, attemptedPairs),
  };
}

export function getInstructorDashboardStats(instructorId: number) {
  // The course's current lesson count — the denominator for lesson progress.
  const lessonCounts = db
    .select({
      courseId: modules.courseId,
      lessonCount: count().as("lesson_count"),
    })
    .from(lessons)
    .innerJoin(modules, eq(modules.id, lessons.moduleId))
    .groupBy(modules.courseId)
    .as("lesson_counts");

  // Lessons each user has completed, per course.
  const completedLessons = db
    .select({
      userId: lessonProgress.userId,
      courseId: modules.courseId,
      completedLessonCount: countDistinct(lessonProgress.lessonId).as(
        "completed_lesson_count"
      ),
    })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessons.id, lessonProgress.lessonId))
    .innerJoin(modules, eq(modules.id, lessons.moduleId))
    .where(eq(lessonProgress.status, LessonProgressStatus.Completed))
    .groupBy(lessonProgress.userId, modules.courseId)
    .as("completed_lessons");

  // One row per enrollment going in, one row per course coming out.
  // Coupon redemptions create enrollments, so redeemed team seats count and
  // unredeemed seats don't.
  const enrollmentStats = db
    .select({
      courseId: enrollments.courseId,
      students: count().as("students"),
      completed: sql<number>`sum(${enrollments.completedAt} is not null)`.as(
        "completed"
      ),
      // Sum of per-enrollment progress fractions; divided by students later.
      // Capped at 100%; a completed enrollment is 100% even if lessons were
      // added afterwards; a course with no lessons counts as 0% until the
      // enrollment is completed. This is the dashboard's definition (#2) and
      // deliberately differs from progressService.calculateProgress, which
      // drives the student-facing progress bar.
      progressSum: sql<number>`sum(case
          when ${enrollments.completedAt} is not null then 1.0
          else min(1.0, coalesce(
            1.0 * ${completedLessons.completedLessonCount} / ${lessonCounts.lessonCount},
            0
          ))
        end)`.as("progress_sum"),
    })
    .from(enrollments)
    .leftJoin(
      completedLessons,
      and(
        eq(completedLessons.userId, enrollments.userId),
        eq(completedLessons.courseId, enrollments.courseId)
      )
    )
    .leftJoin(lessonCounts, eq(lessonCounts.courseId, enrollments.courseId))
    .groupBy(enrollments.courseId)
    .as("enrollment_stats");

  const earningsTotals = db
    .select({
      courseId: purchases.courseId,
      earnings: sum(purchases.amountPaid).as("earnings"),
    })
    .from(purchases)
    .groupBy(purchases.courseId)
    .as("earnings_totals");

  // Every attempt by an enrolled student at one of the course's quizzes,
  // ranked within its (student, quiz) pair so rank 1 is the best attempt:
  // highest score, preferring a passed attempt on a tie.
  const rankedAttempts = db
    .select({
      courseId: modules.courseId,
      score: quizAttempts.score,
      passed: quizAttempts.passed,
      attemptRank: sql<number>`row_number() over (
          partition by ${quizAttempts.userId}, ${quizAttempts.quizId}
          order by ${quizAttempts.score} desc, ${quizAttempts.passed} desc
        )`.as("attempt_rank"),
    })
    .from(quizAttempts)
    .innerJoin(quizzes, eq(quizzes.id, quizAttempts.quizId))
    .innerJoin(lessons, eq(lessons.id, quizzes.lessonId))
    .innerJoin(modules, eq(modules.id, lessons.moduleId))
    .innerJoin(
      enrollments,
      and(
        eq(enrollments.userId, quizAttempts.userId),
        eq(enrollments.courseId, modules.courseId)
      )
    )
    .as("ranked_attempts");

  // One row per (student, quiz) pair going in, one row per course coming out.
  const quizStats = db
    .select({
      courseId: rankedAttempts.courseId,
      attemptedPairs: count().as("attempted_pairs"),
      bestScoreSum: sum(rankedAttempts.score).as("best_score_sum"),
      passedPairs: sql<number>`sum(${rankedAttempts.passed})`.as(
        "passed_pairs"
      ),
    })
    .from(rankedAttempts)
    .where(eq(rankedAttempts.attemptRank, 1))
    .groupBy(rankedAttempts.courseId)
    .as("quiz_stats");

  const aggregates = db
    .select({
      id: courses.id,
      title: courses.title,
      slug: courses.slug,
      status: courses.status,
      students: sql<number>`coalesce(${enrollmentStats.students}, 0)`,
      earnings: sql<number>`coalesce(${earningsTotals.earnings}, 0)`,
      completed: sql<number>`coalesce(${enrollmentStats.completed}, 0)`,
      progressSum: sql<number>`coalesce(${enrollmentStats.progressSum}, 0)`,
      attemptedPairs: sql<number>`coalesce(${quizStats.attemptedPairs}, 0)`,
      bestScoreSum: sql<number>`coalesce(${quizStats.bestScoreSum}, 0)`,
      passedPairs: sql<number>`coalesce(${quizStats.passedPairs}, 0)`,
    })
    .from(courses)
    .leftJoin(enrollmentStats, eq(enrollmentStats.courseId, courses.id))
    .leftJoin(earningsTotals, eq(earningsTotals.courseId, courses.id))
    .leftJoin(quizStats, eq(quizStats.courseId, courses.id))
    .where(eq(courses.instructorId, instructorId))
    .orderBy(
      sql`case ${courses.status}
        when ${CourseStatus.Published} then 0
        when ${CourseStatus.Draft} then 1
        else 2
      end`,
      courses.id
    )
    .all();

  const rows = aggregates.map(({ id, title, slug, status, ...sums }) => ({
    id,
    title,
    slug,
    status,
    ...toMetrics(sums),
  }));

  const totals = toMetrics(
    aggregates.reduce<MetricSums>(
      (acc, row) => ({
        students: acc.students + row.students,
        earnings: acc.earnings + row.earnings,
        completed: acc.completed + row.completed,
        progressSum: acc.progressSum + row.progressSum,
        attemptedPairs: acc.attemptedPairs + row.attemptedPairs,
        bestScoreSum: acc.bestScoreSum + row.bestScoreSum,
        passedPairs: acc.passedPairs + row.passedPairs,
      }),
      {
        students: 0,
        earnings: 0,
        completed: 0,
        progressSum: 0,
        attemptedPairs: 0,
        bestScoreSum: 0,
        passedPairs: 0,
      }
    )
  );

  return { totals, courses: rows };
}
