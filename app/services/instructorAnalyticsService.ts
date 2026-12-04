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
} from "~/db/schema";
import { and, count, countDistinct, eq, sql, sum } from "drizzle-orm";

// ─── Instructor Analytics Service ───
// All-time metrics for an instructor's own courses, computed with SQL aggregates.
// Each metric is pre-aggregated per course in its own subquery before joining,
// so joins never fan out and double-count (e.g. a team purchase is one
// purchase row, counted once regardless of seats).
// Uses positional parameters (project convention).

// A rate over zero enrollments is undefined, not 0% — return null so the view
// can show "—".
function rate(numerator: number, enrollmentCount: number) {
  return enrollmentCount === 0 ? null : numerator / enrollmentCount;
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
    })
    .from(courses)
    .leftJoin(enrollmentStats, eq(enrollmentStats.courseId, courses.id))
    .leftJoin(earningsTotals, eq(earningsTotals.courseId, courses.id))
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

  const rows = aggregates.map(({ completed, progressSum, ...row }) => ({
    ...row,
    completionRate: rate(completed, row.students),
    averageProgress: rate(progressSum, row.students),
  }));

  const sums = aggregates.reduce(
    (acc, row) => ({
      students: acc.students + row.students,
      earnings: acc.earnings + row.earnings,
      completed: acc.completed + row.completed,
      progressSum: acc.progressSum + row.progressSum,
    }),
    { students: 0, earnings: 0, completed: 0, progressSum: 0 }
  );

  const totals = {
    students: sums.students,
    earnings: sums.earnings,
    completionRate: rate(sums.completed, sums.students),
    averageProgress: rate(sums.progressSum, sums.students),
  };

  return { totals, courses: rows };
}
