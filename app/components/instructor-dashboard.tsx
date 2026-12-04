import { Link } from "react-router";
import {
  Award,
  BookOpen,
  CircleCheck,
  ClipboardCheck,
  DollarSign,
  GraduationCap,
  Plus,
  Users,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { CourseStatusBadge } from "~/components/course-status-badge";
import { formatPrice } from "~/lib/utils";
import type { getInstructorDashboardStats } from "~/services/instructorAnalyticsService";

type InstructorDashboardStats = ReturnType<typeof getInstructorDashboardStats>;

// formatPrice renders 0 as "Free", which reads wrong for earnings.
function formatEarnings(cents: number) {
  return cents === 0 ? "$0.00" : formatPrice(cents);
}

// Rates are null when there is nothing to measure (no enrollments, or no quiz
// attempts) — show "—" rather than 0%.
function formatRate(rate: number | null) {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

function StatTile({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent className="flex items-center gap-4">
        <div className="rounded-full bg-muted p-3 text-muted-foreground">
          {icon}
        </div>
        <div>
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="text-2xl font-bold">{value}</p>
        </div>
      </CardContent>
    </Card>
  );
}

export function InstructorDashboard({
  stats,
}: {
  stats: InstructorDashboardStats;
}) {
  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Dashboard</span>
      </nav>

      <div className="mb-8">
        <h1 className="text-3xl font-bold">Instructor Dashboard</h1>
        <p className="mt-1 text-muted-foreground">
          How your courses are performing
        </p>
      </div>

      {stats.courses.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <GraduationCap className="mb-4 size-12 text-muted-foreground/50" />
          <h2 className="text-lg font-medium">No courses yet</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Create your first course to start seeing analytics here.
          </p>
          <Link to="/instructor/new" className="mt-4">
            <Button>
              <Plus className="mr-2 size-4" />
              Create Course
            </Button>
          </Link>
        </div>
      ) : (
        <div className="space-y-8">
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            <StatTile
              label="Students"
              value={stats.totals.students.toLocaleString()}
              icon={<Users className="size-5" />}
            />
            <StatTile
              label="Earnings"
              value={formatEarnings(stats.totals.earnings)}
              icon={<DollarSign className="size-5" />}
            />
            <StatTile
              label="Completion rate"
              value={formatRate(stats.totals.completionRate)}
              icon={<CircleCheck className="size-5" />}
            />
            <StatTile
              label="Avg. lesson progress"
              value={formatRate(stats.totals.averageProgress)}
              icon={<BookOpen className="size-5" />}
            />
            <StatTile
              label="Avg. quiz score"
              value={formatRate(stats.totals.averageQuizScore)}
              icon={<ClipboardCheck className="size-5" />}
            />
            <StatTile
              label="Quiz pass rate"
              value={formatRate(stats.totals.quizPassRate)}
              icon={<Award className="size-5" />}
            />
          </div>

          <section>
            <h2 className="mb-4 text-xl font-semibold">Courses</h2>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 font-medium">Course</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 text-right font-medium">
                      Students
                    </th>
                    <th className="px-4 py-3 text-right font-medium">
                      Earnings
                    </th>
                    <th className="px-4 py-3 text-right font-medium">
                      Completion rate
                    </th>
                    <th className="px-4 py-3 text-right font-medium">
                      Avg. lesson progress
                    </th>
                    <th className="px-4 py-3 text-right font-medium">
                      Avg. quiz score
                    </th>
                    <th className="px-4 py-3 text-right font-medium">
                      Quiz pass rate
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {stats.courses.map((course) => (
                    <tr key={course.id} className="border-t">
                      <td className="px-4 py-3">
                        <Link
                          to={`/instructor/${course.id}/students`}
                          className="font-medium hover:text-primary"
                        >
                          {course.title}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <CourseStatusBadge status={course.status} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        {course.students.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {formatEarnings(course.earnings)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {formatRate(course.completionRate)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {formatRate(course.averageProgress)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {formatRate(course.averageQuizScore)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {formatRate(course.quizPassRate)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
