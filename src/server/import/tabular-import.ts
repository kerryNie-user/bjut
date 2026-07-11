import { createHash } from "node:crypto";
import { extname } from "node:path";

import * as XLSX from "xlsx";

import type { Course } from "../../domain/course.js";
import { ImportFileError, ImportRowError } from "../../domain/errors.js";

export type TabularSource = "csv" | "excel";

function recordAt(value: unknown, rowNumber: number): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ImportRowError(rowNumber, "该行不是表格记录");
  }
  return value as Record<string, unknown>;
}

function field(record: Record<string, unknown>, names: readonly string[]): unknown {
  for (const name of names) {
    if (Object.hasOwn(record, name)) return record[name];
  }
  return undefined;
}

function requiredText(
  record: Record<string, unknown>,
  names: readonly string[],
  label: string,
  rowNumber: number,
): string {
  const value = field(record, names);
  if ((typeof value !== "string" && typeof value !== "number") || String(value).trim() === "") {
    throw new ImportRowError(rowNumber, `缺少${label}`);
  }
  return String(value).trim();
}

function optionalText(record: Record<string, unknown>, names: readonly string[]): string | null {
  const value = field(record, names);
  if (value === undefined || value === null || String(value).trim() === "") return null;
  return String(value).trim();
}

function positiveNumber(
  record: Record<string, unknown>,
  names: readonly string[],
  label: string,
  rowNumber: number,
): number {
  const value = field(record, names);
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ImportRowError(rowNumber, `缺少有效${label}`);
  }
  return parsed;
}

function score(record: Record<string, unknown>): { scoreNumeric: number | null; scoreText: string | null } {
  const value = field(record, ["成绩", "总评成绩", "分数"]);
  if (value === undefined || value === null || String(value).trim() === "") {
    return { scoreNumeric: null, scoreText: null };
  }
  const scoreText = String(value).trim();
  const scoreNumeric = Number(scoreText);
  return {
    scoreNumeric: Number.isFinite(scoreNumeric) ? scoreNumeric : null,
    scoreText,
  };
}

function importedId(termCode: string, name: string, credits: number): string {
  const hash = createHash("sha256").update(`${termCode}|${name}|${credits}`).digest("hex").slice(0, 16);
  return `import:${hash}`;
}

export function parseTabularRows(rows: readonly unknown[], source: TabularSource): Course[] {
  return rows.map((rawRow, index) => {
    const rowNumber = index + 2;
    const record = recordAt(rawRow, rowNumber);
    const termCode = requiredText(record, ["学期", "学年学期", "学期代码"], "学期", rowNumber);
    const termName = optionalText(record, ["学期名称"]) ?? termCode;
    const name = requiredText(record, ["课程", "课程名称"], "课程名称", rowNumber);
    const credits = positiveNumber(record, ["学分"], "学分", rowNumber);
    const parsedScore = score(record);
    return {
      id: importedId(termCode, name, credits),
      externalId: optionalText(record, ["成绩记录ID", "记录ID"]),
      courseCode: optionalText(record, ["课程代码", "课程号"]),
      name,
      termCode,
      termName,
      ...parsedScore,
      credits,
      category: optionalText(record, ["课程类别", "课程性质"]),
      inclusionStatus: "pending",
      inclusionSource: "rule",
      source,
    } satisfies Course;
  });
}

export function parseTabularFile(buffer: Buffer, filename: string): Course[] {
  const extension = extname(filename).toLowerCase();
  const source: TabularSource = extension === ".csv" ? "csv" : "excel";
  if (![".csv", ".xlsx", ".xls"].includes(extension)) {
    throw new ImportFileError(`不支持的文件类型：${extension || "无扩展名"}`);
  }
  const workbook = XLSX.read(buffer, { type: "buffer" });
  const firstSheetName = workbook.SheetNames[0];
  if (firstSheetName === undefined) throw new ImportFileError("文件中没有工作表");
  const worksheet = workbook.Sheets[firstSheetName];
  if (worksheet === undefined) throw new ImportFileError(`找不到工作表 ${firstSheetName}`);
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(worksheet, {
    raw: true,
    defval: null,
  });
  if (rows.length === 0) throw new ImportFileError("文件中没有课程记录");
  return parseTabularRows(rows, source);
}
