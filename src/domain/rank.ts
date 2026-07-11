export interface RankSnapshot {
  readonly termCode: string;
  readonly rank: number;
  readonly cohortSize: number;
  readonly recordedAt: string;
  readonly source: "numbers" | "jwgl" | "manual";
}
