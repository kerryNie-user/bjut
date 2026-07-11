import type { CourseRepository } from "../db/course-repository.js";
import type { RankRepository } from "../db/rank-repository.js";
import { numbersCourses, numbersRanks } from "./numbers-seed.js";

export function seedNumbersData(courses: CourseRepository, ranks: RankRepository): boolean {
  if (courses.count() !== 0) {
    return false;
  }
  courses.upsertMany(numbersCourses);
  ranks.upsertMany(numbersRanks);
  return true;
}
