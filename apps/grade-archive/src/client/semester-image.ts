import { semesterTable } from "../domain/semester-table";
import type { TimetableData } from "../domain/timetable";
import { saveBlob } from "./components/ui";

const margin = 60,
  axis = 230,
  col = 310,
  width = margin * 2 + axis + col * 7;
const headerTop = 166,
  gridTop = 260,
  inset = 24;
const family = 'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const paper = "#ffffff",
  ink = "#000000",
  grid = "#b9b9b9",
  border = "#343434";

function drawTable(table: ReturnType<typeof semesterTable>) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("此浏览器无法生成图片");

  const font = (size: number, weight = 500) => weight + " " + size + "px " + family;
  const wrap = (value: string, face: string, space: number) => {
    ctx.font = face;
    const label = value.trim().replace(/\s+/g, " ");
    if (ctx.measureText(label).width <= space) return label ? [label] : [];
    // Keep short parenthetical labels, week ranges and trailing punctuation intact.
    const tokens =
      label.match(
        /(?:[（(][^）)]{1,6}[）)]|[a-zA-Z0-9]+(?:[:.–-][a-zA-Z0-9]+)*(?:周|节)?|.)[、，。,）)]*/gu,
      ) ?? [];
    const lines: string[] = [];
    let current = "";
    for (const token of tokens) {
      const parts = ctx.measureText(token).width > space ? [...token] : [token];
      for (const part of parts) {
        if (current && ctx.measureText(current + part).width > space) {
          lines.push(current.trim());
          current = "";
        }
        current += part;
      }
    }
    if (current.trim()) lines.push(current.trim());
    return lines;
  };

  // Measure before drawing. A long course, or multiple courses in the same
  // slot, grows the whole row. A merged cell uses the sum of its row heights.
  const heights = table.rows.map(() => 114);
  const cells = table.columns.flatMap((column, day) =>
    column.cells.map((cell) => {
      const start = table.rows.findIndex((r) => r.start === cell.start);
      const end = table.rows.findIndex((r) => r.end === cell.end) + 1;
      const entries = cell.courses.map((course) => {
        const part = (text: string, face: string, step: number) =>
          wrap(text, face, col - 40).map((label) => ({ label, face, step }));
        const lines = [
          ...part(course.name, font(33, 650), 47),
          ...part(course.location, font(29), 41),
          ...part(course.when, font(27), 39),
        ];
        return { lines, height: lines.reduce((sum, l) => sum + l.step, 0) + inset * 2 };
      });
      return { day, start, end, entries, height: entries.reduce((sum, e) => sum + e.height, 0) };
    }),
  );
  const span = (cell: (typeof cells)[number]) => cell.end - cell.start;
  for (const cell of cells.sort((a, b) => span(a) - span(b))) {
    const available = heights.slice(cell.start, cell.end).reduce((a, b) => a + b, 0);
    const extra = Math.ceil((cell.height - available) / span(cell));
    if (extra > 0) for (let i = cell.start; i < cell.end; i++) heights[i] = heights[i]! + extra;
  }
  const offsets = [table.rows.length ? gridTop : headerTop];
  for (const h of heights) offsets.push(offsets.at(-1)! + h);
  const bottom = offsets.at(-1)!;
  const pending = table.pending.flatMap((title) => wrap(title, font(30), width - 2 * margin - axis - 48));
  const height = bottom + (pending.length ? pending.length * 48 + 56 : 0) + margin;
  const scale = Math.min(1, 8000 / height, Math.sqrt(15_000_000 / (width * height)));
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.textBaseline = "middle";
  const text = (label: string, face: string, x: number, y: number, align: CanvasTextAlign = "center") => {
    ctx.font = face;
    ctx.fillStyle = ink;
    ctx.textAlign = align;
    ctx.fillText(label, x, y);
  };
  const rule = (x: number, y: number, w: number, h: number, color = grid) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };

  text("学期课表", font(60, 700), margin, 86, "left");
  text(table.title, font(38, 550), width - margin, 90, "right");
  const left = margin + axis;
  if (table.rows.length) {
    text("节次", font(33, 600), margin + axis / 2, (headerTop + gridTop) / 2);
    table.columns.forEach(({ label }, day) => {
      const x = left + col * day;
      rule(x - 1, headerTop, 2, bottom - headerTop);
      text(label, font(35, 600), x + col / 2, (headerTop + gridTop) / 2);
    });
    table.rows.forEach(({ label, time }, i) => {
      const y = offsets[i]!,
        mid = (y + offsets[i + 1]!) / 2;
      if (i === 0) rule(margin, y, width - 2 * margin, 2, "#686868");
      else {
        rule(margin, y, axis, 2);
        for (let day = 0; day < 7; day++) {
          if (!cells.some((c) => c.day === day && c.start < i && c.end > i))
            rule(left + day * col, y, col, 2);
        }
      }
      text(label, font(36, 650), margin + axis / 2, mid - (time ? 22 : 0));
      if (time) text(time, font(25), margin + axis / 2, mid + 26);
    });
  }
  for (const cell of cells) {
    const x = left + cell.day * col;
    let y = (offsets[cell.start]! + offsets[cell.end]! - cell.height) / 2;
    for (const entry of cell.entries) {
      if (entry !== cell.entries[0]) rule(x + inset, y, col - 2 * inset, 2, "#d3d3d3");
      y += inset;
      for (const { label, face, step } of entry.lines) {
        text(label, face, x + col / 2, y + step / 2);
        y += step;
      }
      y += inset;
    }
  }
  if (pending.length) {
    if (table.rows.length) rule(margin, bottom, width - 2 * margin, 2, "#686868");
    text("时间待定", font(32, 600), margin + axis / 2, bottom + 52);
    pending.forEach((s, i) => text(s, font(30), left + inset, bottom + 52 + i * 48, "left"));
  }
  rule(margin, headerTop, width - 2 * margin, 3, border);
  rule(margin, height - margin, width - 2 * margin, 3, border);
  return canvas;
}

export async function saveSemester(data: TimetableData) {
  if (!data.lessons.length) throw new Error("该学期暂无排课");
  await document.fonts.ready;
  const table = semesterTable(data);
  const canvas = drawTable(table);
  try {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("课表图片生成失败");
    saveBlob(blob, table.filename);
  } finally {
    canvas.width = canvas.height = 0;
  }
}
