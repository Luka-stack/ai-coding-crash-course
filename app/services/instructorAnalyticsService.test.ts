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
import { enrollUser, markEnrollmentComplete } from "./enrollmentService";
import { markLessonComplete } from "./progressService";
import { createQuiz, recordAttempt } from "./quizService";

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

function addLessons(courseId: number, n: number) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId, title: "Module", position: 1 })
    .returning()
    .get();
  return Array.from({ length: n }, (_, i) =>
    testDb
      .insert(schema.lessons)
      .values({ moduleId: mod.id, title: `Lesson ${i + 1}`, position: i + 1 })
      .returning()
      .get()
  );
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
        totals: {
          students: 0,
          earnings: 0,
          completionRate: null,
          averageProgress: null,
          averageQuizScore: null,
          quizPassRate: null,
        },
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
          completionRate: null,
          averageProgress: null,
          averageQuizScore: null,
          quizPassRate: null,
        },
      ]);
      expect(stats.totals).toEqual({
        students: 0,
        earnings: 0,
        completionRate: null,
        averageProgress: null,
        averageQuizScore: null,
        quizPassRate: null,
      });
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
      expect(stats.totals).toMatchObject({ students: 2, earnings: 50000 });
    });

    it("counts what a PPP-discounted buyer actually paid", () => {
      const fullPrice = createStudent("full@example.com");
      const pppBuyer = createStudent("ppp@example.com");

      buyCourse(fullPrice.id, base.course.id, 10000);
      buyCourse(pppBuyer.id, base.course.id, 3000);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0]).toMatchObject({ students: 2, earnings: 13000 });
      expect(stats.totals).toMatchObject({ students: 2, earnings: 13000 });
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
      expect(stats.totals).toMatchObject({ students: 1, earnings: 2500 });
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
      expect(stats.totals).toMatchObject({ students: 2, earnings: 5500 });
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

      expect(stats.totals).toMatchObject({ students: 3, earnings: 6000 });
    });
  });

  describe("completion rate and lesson progress", () => {
    it("computes completion rate as completed enrollments over enrollments", () => {
      const students = ["a", "b", "c", "d"].map((n) =>
        createStudent(`${n}@example.com`)
      );
      students.forEach((s) => buyCourse(s.id, base.course.id, 1000));
      markEnrollmentComplete(students[0].id, base.course.id);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0].completionRate).toBe(0.25);
      expect(stats.totals.completionRate).toBe(0.25);
    });

    it("averages each enrollment's completed lessons over the course's lessons", () => {
      const lessons = addLessons(base.course.id, 4);
      const halfway = createStudent("half@example.com");
      const notStarted = createStudent("none@example.com");
      buyCourse(halfway.id, base.course.id, 1000);
      buyCourse(notStarted.id, base.course.id, 1000);
      markLessonComplete(halfway.id, lessons[0].id);
      markLessonComplete(halfway.id, lessons[1].id);

      const stats = getInstructorDashboardStats(base.instructor.id);

      // (50% + 0%) / 2
      expect(stats.courses[0].averageProgress).toBe(0.25);
      expect(stats.totals.averageProgress).toBe(0.25);
    });

    it("counts a completed enrollment as 100% even after the course gains lessons", () => {
      const lessons = addLessons(base.course.id, 2);
      buyCourse(base.user.id, base.course.id, 1000);
      lessons.forEach((l) => markLessonComplete(base.user.id, l.id));
      markEnrollmentComplete(base.user.id, base.course.id);
      addLessons(base.course.id, 2);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0].averageProgress).toBe(1);
    });

    it("never reports progress above 100%", () => {
      const lessons = addLessons(base.course.id, 2);
      buyCourse(base.user.id, base.course.id, 1000);
      lessons.forEach((l) => markLessonComplete(base.user.id, l.id));
      // lesson_progress has no unique (user, lesson) constraint, so a
      // duplicate completion row can exist.
      testDb
        .insert(schema.lessonProgress)
        .values({
          userId: base.user.id,
          lessonId: lessons[0].id,
          status: schema.LessonProgressStatus.Completed,
          completedAt: new Date().toISOString(),
        })
        .run();

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0].averageProgress).toBe(1);
      expect(stats.totals.averageProgress).toBe(1);
    });

    it("pools totals across enrollments rather than averaging per-course rates", () => {
      const big = createCourse(
        base.instructor.id,
        "big",
        schema.CourseStatus.Published
      );
      const empty = createCourse(
        base.instructor.id,
        "empty",
        schema.CourseStatus.Published
      );
      addLessons(big.id, 2);

      // Small course: 1 enrollment, completed → 100% / 100%.
      buyCourse(base.user.id, base.course.id, 1000);
      markEnrollmentComplete(base.user.id, base.course.id);
      // Big course: 3 enrollments, none started → 0% / 0%.
      ["a", "b", "c"].forEach((n) =>
        buyCourse(createStudent(`${n}@example.com`).id, big.id, 1000)
      );

      const stats = getInstructorDashboardStats(base.instructor.id);

      // Pooled: 1 of 4 enrollments. A per-course average would give 0.5.
      expect(stats.totals.completionRate).toBe(0.25);
      expect(stats.totals.averageProgress).toBe(0.25);
      expect(stats.courses.find((c) => c.id === empty.id)).toMatchObject({
        completionRate: null,
        averageProgress: null,
      });
    });
  });

  describe("quiz score and pass rate", () => {
    function addQuiz(courseId: number, passingScore = 0.7) {
      const [lesson] = addLessons(courseId, 1);
      return createQuiz(lesson.id, "Quiz", passingScore);
    }

    it("counts only each student's best attempt for score and pass", () => {
      const quiz = addQuiz(base.course.id);
      buyCourse(base.user.id, base.course.id, 1000);
      recordAttempt(base.user.id, quiz.id, 0.4, false);
      recordAttempt(base.user.id, quiz.id, 0.9, true);
      recordAttempt(base.user.id, quiz.id, 0.5, false);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0]).toMatchObject({
        averageQuizScore: 0.9,
        quizPassRate: 1,
      });
      expect(stats.totals).toMatchObject({
        averageQuizScore: 0.9,
        quizPassRate: 1,
      });
    });

    it("computes pass rate as the share of (student, quiz) pairs whose best attempt passed", () => {
      const quiz1 = addQuiz(base.course.id);
      const quiz2 = addQuiz(base.course.id);
      const other = createStudent("other@example.com");
      buyCourse(base.user.id, base.course.id, 1000);
      buyCourse(other.id, base.course.id, 1000);
      recordAttempt(base.user.id, quiz1.id, 0.8, true);
      recordAttempt(base.user.id, quiz2.id, 0.6, false);
      recordAttempt(other.id, quiz1.id, 0.5, false);
      recordAttempt(other.id, quiz1.id, 0.3, false);
      // other never attempted quiz2 — not a pair.

      const stats = getInstructorDashboardStats(base.instructor.id);

      // Pairs: (user, q1)=0.8 pass, (user, q2)=0.6 fail, (other, q1)=0.5 fail
      expect(stats.courses[0].quizPassRate).toBeCloseTo(1 / 3);
      expect(stats.courses[0].averageQuizScore).toBeCloseTo(1.9 / 3);
    });

    it("returns null quiz metrics for a course with no quizzes", () => {
      buyCourse(base.user.id, base.course.id, 1000);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0]).toMatchObject({
        averageQuizScore: null,
        quizPassRate: null,
      });
      expect(stats.totals).toMatchObject({
        averageQuizScore: null,
        quizPassRate: null,
      });
    });

    it("returns null quiz metrics for a course whose quizzes have no attempts", () => {
      addQuiz(base.course.id);
      buyCourse(base.user.id, base.course.id, 1000);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0]).toMatchObject({
        averageQuizScore: null,
        quizPassRate: null,
      });
      expect(stats.totals).toMatchObject({
        averageQuizScore: null,
        quizPassRate: null,
      });
    });

    it("reports a course without attempts as null while totals use the courses that have them", () => {
      const second = createCourse(
        base.instructor.id,
        "second",
        schema.CourseStatus.Published
      );
      const quiz = addQuiz(base.course.id);
      addQuiz(second.id);
      buyCourse(base.user.id, base.course.id, 1000);
      buyCourse(base.user.id, second.id, 1000);
      recordAttempt(base.user.id, quiz.id, 0.8, true);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses.find((c) => c.id === second.id)).toMatchObject({
        averageQuizScore: null,
        quizPassRate: null,
      });
      expect(stats.totals).toMatchObject({
        averageQuizScore: 0.8,
        quizPassRate: 1,
      });
    });

    it("ignores attempts by students not enrolled in the course", () => {
      const quiz = addQuiz(base.course.id);
      const outsider = createStudent("outsider@example.com");
      recordAttempt(outsider.id, quiz.id, 0.2, false);

      const stats = getInstructorDashboardStats(base.instructor.id);

      expect(stats.courses[0]).toMatchObject({
        averageQuizScore: null,
        quizPassRate: null,
      });
    });

    it("pools totals across (student, quiz) pairs rather than averaging per-course rates", () => {
      const second = createCourse(
        base.instructor.id,
        "second",
        schema.CourseStatus.Published
      );
      const smallQuiz = addQuiz(base.course.id);
      const bigQuiz = addQuiz(second.id);

      // Small course: 1 pair, score 1.0, passed.
      buyCourse(base.user.id, base.course.id, 1000);
      recordAttempt(base.user.id, smallQuiz.id, 1, true);
      // Second course: 3 pairs, score 0.2, failed.
      ["a", "b", "c"].forEach((n) => {
        const s = createStudent(`${n}@example.com`);
        buyCourse(s.id, second.id, 1000);
        recordAttempt(s.id, bigQuiz.id, 0.2, false);
      });

      const stats = getInstructorDashboardStats(base.instructor.id);

      // Pooled: (1.0 + 3 × 0.2) / 4 = 0.4; 1 of 4 passed.
      // A per-course average would give 0.6 and 0.5.
      expect(stats.totals.averageQuizScore).toBeCloseTo(0.4);
      expect(stats.totals.quizPassRate).toBe(0.25);
    });
  });
});
