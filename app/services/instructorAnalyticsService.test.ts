import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import { getInstructorDashboardStats } from "./instructorAnalyticsService";
import { createPurchase, createTeamPurchase } from "./purchaseService";
import { redeemCoupon } from "./couponService";
import { enrollUser } from "./enrollmentService";

function createStudent(email: string) {
  return testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Student })
    .returning()
    .get();
}

function createInstructor(email: string) {
  return testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Instructor })
    .returning()
    .get();
}

function createCourse(
  instructorId: number,
  slug: string,
  status: schema.CourseStatus
) {
  return testDb
    .insert(schema.courses)
    .values({
      title: slug,
      slug,
      description: "",
      salesCopy: "",
      instructorId,
      categoryId: base.category.id,
      status,
    })
    .returning()
    .get();
}

function buyCourse(userId: number, courseId: number, amountPaid: number) {
  createPurchase(userId, courseId, amountPaid, "US");
  enrollUser(userId, courseId, false, true);
}

describe("instructorAnalyticsService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("getInstructorDashboardStats", () => {
    it("returns an empty list and zero totals for an instructor with no courses", () => {
      const other = createInstructor("new@example.com");

      const stats = getInstructorDashboardStats(other.id);

      expect(stats).toEqual({
        totals: { students: 0, earnings: 0 },
        courses: [],
      });
    });

    it("returns 0 students and 0 earnings for a course with no enrollments", () => {
      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses).toEqual([
        {
          id: base.course.id,
          title: "Test Course",
          slug: "test-course",
          status: schema.CourseStatus.Published,
          students: 0,
          earnings: 0,
        },
      ]);
      expect(stats.totals).toEqual({ students: 0, earnings: 0 });
    });

    it("counts a team purchase's earnings once and only redeemed seats as students", () => {
      const buyer = createStudent("buyer@example.com");
      const redeemer1 = createStudent("r1@example.com");
      const redeemer2 = createStudent("r2@example.com");

      const { coupons } = createTeamPurchase(
        buyer.id,
        base.course.id,
        50000,
        "US",
        5
      );
      redeemCoupon(coupons[0].code, redeemer1.id, "US");
      redeemCoupon(coupons[1].code, redeemer2.id, "US");

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0]).toMatchObject({ students: 2, earnings: 50000 });
      expect(stats.totals).toEqual({ students: 2, earnings: 50000 });
    });

    it("counts what a PPP-discounted buyer actually paid", () => {
      const fullPrice = createStudent("full@example.com");
      const pppBuyer = createStudent("ppp@example.com");

      buyCourse(fullPrice.id, base.course.id, 10000);
      buyCourse(pppBuyer.id, base.course.id, 3000);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0]).toMatchObject({ students: 2, earnings: 13000 });
      expect(stats.totals).toEqual({ students: 2, earnings: 13000 });
    });

    it("includes only the given instructor's courses", () => {
      const otherInstructor = createInstructor("other@example.com");
      const otherCourse = createCourse(
        otherInstructor.id,
        "other-course",
        schema.CourseStatus.Published
      );
      buyCourse(base.user.id, otherCourse.id, 9900);
      buyCourse(base.user.id, base.course.id, 2500);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses.map((c) => c.id)).toEqual([base.course.id]);
      expect(stats.totals).toEqual({ students: 1, earnings: 2500 });
    });

    it("includes courses of every status, sorted published → draft → archived", () => {
      const archived = createCourse(
        base.instructor.id,
        "archived",
        schema.CourseStatus.Archived
      );
      const draft = createCourse(
        base.instructor.id,
        "draft",
        schema.CourseStatus.Draft
      );
      const published = createCourse(
        base.instructor.id,
        "published",
        schema.CourseStatus.Published
      );
      buyCourse(base.user.id, archived.id, 4000);
      buyCourse(base.user.id, draft.id, 1500);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses.map((c) => [c.id, c.status])).toEqual([
        [base.course.id, schema.CourseStatus.Published],
        [published.id, schema.CourseStatus.Published],
        [draft.id, schema.CourseStatus.Draft],
        [archived.id, schema.CourseStatus.Archived],
      ]);
      expect(stats.totals).toEqual({ students: 2, earnings: 5500 });
    });

    it("pools totals across all courses", () => {
      const second = createCourse(
        base.instructor.id,
        "second",
        schema.CourseStatus.Published
      );
      const other = createStudent("other@example.com");
      buyCourse(base.user.id, base.course.id, 1000);
      buyCourse(base.user.id, second.id, 2000);
      buyCourse(other.id, second.id, 3000);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.totals).toEqual({ students: 3, earnings: 6000 });
    });
  });
});
