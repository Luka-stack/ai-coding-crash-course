import { db } from "~/db";
import { CourseStatus, courses, enrollments, purchases } from "~/db/schema";
import { count, eq, sql, sum } from "drizzle-orm";

// ─── Instructor Analytics Service ───
// All-time metrics for an instructor's own courses, computed with SQL aggregates.
// Each metric is pre-aggregated per course in its own subquery before joining,
// so joins never fan out and double-count (e.g. a team purchase is one
// purchase row, counted once regardless of seats).
// Uses positional parameters (project convention).

export function getInstructorDashboardStats(instructorId: number) {
  // Coupon redemptions create enrollments, so redeemed team seats count and
  // unredeemed seats don't.
  const studentCounts = db
    .select({
      courseId: enrollments.courseId,
      students: count().as("students"),
    })
    .from(enrollments)
    .groupBy(enrollments.courseId)
    .as("student_counts");

  const earningsTotals = db
    .select({
      courseId: purchases.courseId,
      earnings: sum(purchases.amountPaid).as("earnings"),
    })
    .from(purchases)
    .groupBy(purchases.courseId)
    .as("earnings_totals");

  const rows = db
    .select({
      id: courses.id,
      title: courses.title,
      slug: courses.slug,
      status: courses.status,
      students: sql<number>`coalesce(${studentCounts.students}, 0)`,
      earnings: sql<number>`coalesce(${earningsTotals.earnings}, 0)`,
    })
    .from(courses)
    .leftJoin(studentCounts, eq(studentCounts.courseId, courses.id))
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

  const totals = rows.reduce(
    (acc, row) => ({
      students: acc.students + row.students,
      earnings: acc.earnings + row.earnings,
    }),
    { students: 0, earnings: 0 }
  );

  return { totals, courses: rows };
}
