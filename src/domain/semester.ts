export interface SemesterDisplay {
  readonly academicYear: string;
  readonly season: "秋季" | "春季" | null;
}

const standardTerm = /^(\d{4})-(\d{4})-([12])$/;

export function describeSemester(termCode: string, termName: string): SemesterDisplay {
  const match = standardTerm.exec(termCode);
  if (match === null) return { academicYear: termName, season: null };
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (end !== start + 1) return { academicYear: termName, season: null };
  return {
    academicYear: `${start}–${end}`,
    season: match[3] === "1" ? "秋季" : "春季",
  };
}

export function sortTermCodesNewestFirst(termCodes: readonly string[]): string[] {
  return [...termCodes].sort((left, right) => right.localeCompare(left));
}
