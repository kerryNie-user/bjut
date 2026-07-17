export type InclusionStatus = "included" | "excluded" | "pending";
export type InclusionSource = "manual" | "rule";
export type CourseSource = "excel" | "csv" | "jwgl";

export interface Course {
  readonly id: string;
  readonly externalId: string | null;
  readonly courseCode: string | null;
  readonly name: string;
  readonly termCode: string;
  readonly termName: string;
  readonly scoreNumeric: number | null;
  readonly scoreText: string | null;
  readonly credits: number;
  readonly category: string | null;
  readonly inclusionStatus: InclusionStatus;
  readonly inclusionSource: InclusionSource;
  readonly source: CourseSource;
}
