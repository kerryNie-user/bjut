import type { DatabaseSync } from "node:sqlite";
import {
  examResultSchema,
  examViewSchema,
  type ExamResult,
  type ExamView,
} from "../../../src/domain/exams.js";

export class ExamRepository {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS exam_snapshots (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL CHECK(length(trim(username)) > 0),
        term_code TEXT NOT NULL,
        current_term TEXT NOT NULL,
        terms TEXT NOT NULL,
        checked_at TEXT NOT NULL,
        exams TEXT NOT NULL,
        UNIQUE(username, term_code)
      ) STRICT
    `);
  }

  save(username: string, result: ExamResult): void {
    const { termCode, currentTerm, terms, exams } = examResultSchema.parse(result);
    // 空结果不含入学年份，沿用该账号已知的学期下界。
    const oldest = exams.length === 0 ? this.view(username).terms.at(-1) : undefined;
    const available = oldest ? terms.filter(code => code >= oldest || code === termCode) : terms;
    this.db.prepare(`
      INSERT OR REPLACE INTO exam_snapshots
        (username, term_code, current_term, terms, checked_at, exams)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(username, termCode, currentTerm, JSON.stringify(available), new Date().toISOString(), JSON.stringify(exams));
  }

  view(username: string, termCode?: string): ExamView {
    // 最新查询决定当前学期和可选范围，考试与同步时间取自选中的学期。
    const rows = this.db.prepare(`
      SELECT term_code, current_term, terms, checked_at, exams
      FROM exam_snapshots WHERE username = ? ORDER BY id DESC
    `).all(username);
    const latest = rows[0];
    const currentTerm = latest ? String(latest.current_term) : null;
    const selected = termCode ?? currentTerm;
    const snapshot = rows.find(row => row.term_code === selected);
    const terms = new Set<string>(latest ? JSON.parse(String(latest.terms)) : []);
    for (const row of rows) terms.add(String(row.term_code));
    return examViewSchema.parse({
      currentTerm,
      terms: [...terms].sort().reverse(),
      termCode: selected,
      checkedAt: snapshot?.checked_at ?? null,
      exams: snapshot ? JSON.parse(String(snapshot.exams)) : [],
    });
  }
}
