import type { Course, InclusionStatus } from "../../domain/course.js";
import type { RankSnapshot } from "../../domain/rank.js";

type SeedRow = readonly [name: string, score: number | null, credits: number, status: InclusionStatus];

function term(termCode: string, termName: string, rows: readonly SeedRow[]): Course[] {
  return rows.map(([name, score, credits, status], index) => ({
    id: `numbers:${termCode}:${String(index + 1).padStart(2, "0")}`,
    externalId: null,
    courseCode: null,
    name,
    termCode,
    termName,
    scoreNumeric: score,
    scoreText: score === null ? null : String(score),
    credits,
    category: null,
    inclusionStatus: status,
    inclusionSource: "numbers_import",
    source: "numbers",
  }));
}

export const numbersCourses: readonly Course[] = [
  ...term("2024-2025-1", "大一上", [
    ["高等数学", 89, 5.5, "included"],
    ["大学英语", 89, 4, "included"],
    ["高级语言程序设计", 100, 3.5, "included"],
    ["线性代数", 90, 3, "included"],
    ["中国近代史纲要", 89, 3, "included"],
    ["军事理论", 98, 2, "included"],
    ["军事训练", 93, 2, "included"],
    ["人工智能导论", 86, 2, "excluded"],
    ["素质拓展（体育）", 95, 1, "included"],
  ]),
  ...term("2024-2025-2", "大一下", [
    ["高等数学", 94, 5.5, "included"],
    ["大学英语", 88, 4, "included"],
    ["大学物理", 95, 3.5, "included"],
    ["思想道德与法治", 90, 3, "included"],
    ["习近平思想概述", 90, 3, "included"],
    ["面向对象程序设计", 93, 2.5, "included"],
    ["电路分析基础", 90, 2, "included"],
    ["高级程序语言课设", 97, 1.5, "included"],
    ["物理实验", 95, 1, "included"],
    ["素质拓展（体育）", 94, 1, "included"],
  ]),
  ...term("2025-2026-1", "大二上", [
    ["大学物理", 100, 3.5, "included"],
    ["数字逻辑", 87, 3, "included"],
    ["概率论与数理统计", 95, 3, "included"],
    ["毛泽东思想概论", 91, 3, "included"],
    ["集合与图论", 94, 2.5, "included"],
    ["模拟电子技术", 87, 2, "included"],
    ["高级英语综合", 90, 2, "excluded"],
    ["清洁生产与循环", 86, 2, "excluded"],
    ["生命科学导论", 92, 2, "excluded"],
    ["艺术鉴赏与创意", 90, 2, "excluded"],
    ["机械工程训练", 97, 1, "included"],
    ["物理实验", 92, 1, "included"],
    ["数字逻辑实验", 90, 1, "included"],
    ["羽毛球（体育）", 97, 1, "included"],
  ]),
  ...term("2025-2026-2", "大二下", [
    ["数据结构与算法", 83, 3.5, "included"],
    ["马克思主义原理", 86, 3, "included"],
    ["计算机组成原理", 86, 3, "included"],
    ["代数与逻辑", 79, 2, "included"],
    ["模式识别", 91, 2, "included"],
    ["数据通信原理", 97, 2, "included"],
    ["计算机组成课设", null, 1.5, "included"],
    ["中共党史", 98, 1, "excluded"],
    ["羽毛球（体育）", 93, 1, "included"],
    ["工程伦理", 92, 1, "excluded"],
  ]),
  ...term("2026-2027-1", "大三上", [
    ["操作系统原理", null, 3, "included"],
    ["数据库原理", null, 3, "included"],
    ["计算机网络", null, 2.5, "included"],
    ["计算机系统结构", null, 2, "included"],
    ["数据结构课设", null, 2, "included"],
  ]),
  ...term("2026-2027-2", "大三下", [
    ["编译原理", null, 3.5, "pending"],
    ["软件工程引论", null, 2.5, "pending"],
    ["计算机硬件课设", null, 2, "pending"],
    ["计算机软件课设", null, 2, "pending"],
    ["计算机网络课设", null, 1.5, "pending"],
  ]),
];

export const numbersRanks: readonly RankSnapshot[] = [
  { termCode: "2024-2025-1", rank: 4, cohortSize: 66, recordedAt: "2025-01-15T00:00:00Z", source: "numbers" },
  { termCode: "2024-2025-2", rank: 3, cohortSize: 66, recordedAt: "2025-07-17T00:00:00Z", source: "numbers" },
  { termCode: "2025-2026-1", rank: 5, cohortSize: 66, recordedAt: "2026-01-15T00:00:00Z", source: "numbers" },
  { termCode: "2025-2026-2", rank: 5, cohortSize: 66, recordedAt: "2026-07-06T10:19:27Z", source: "numbers" },
];
