import { useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { TrendPoint } from "../../domain/grade-trend";
import { describeSemester } from "../../domain/semester";

function shortTerm(code: string, name: string) {
  const term = describeSemester(code, name);
  if (!term.season) return name;
  const year = term.season === "春季" ? term.academicYear.slice(-4) : term.academicYear.slice(0, 4);
  return `${year} ${term.season[0]}`;
}

function scoreTicks(values: number[]) {
  if (!values.length) return [0, 25, 50, 75, 100];
  const low = Math.max(0, Math.min(...values) - 1);
  const high = Math.min(100, Math.max(...values) + 1);
  const step = [5, 10, 20].find(n => Math.ceil(high / n) - Math.floor(low / n) <= 5) ?? 20;
  const minimum = Math.floor(low / step) * step;
  const maximum = Math.ceil(high / step) * step;
  return Array.from({ length: 1 + (maximum - minimum) / step }, (_, i) => minimum + i * step);
}

export function GradeTrend({ points }: { points: TrendPoint[] }) {
  const [width, setWidth] = useState(0);
  if (!points.length) return <div className="chart-loading">暂无学期成绩或排名</div>;
  const data = points.map(point => ({ ...point, label: shortTerm(point.termCode, point.termName) }));
  const scores = points.flatMap(term => [term.weightedAverage, term.cumulativeAverage]).filter(value => value !== null);
  const ranks = points.map(term => term.majorRank).filter(value => value !== null);
  const narrow = width > 0 && width < (ranks.length ? 110 : 64) + 51 * (points.length - 1);
  const ticks = scoreTicks(scores);
  const intervals = Math.max(3, ticks.length - 1);
  const rankStep = Math.max(1, Math.ceil((Math.max(1, ...ranks) - 1) / intervals));
  const rankTicks = Array.from({ length: intervals + 1 }, (_, index) => 1 + index * rankStep);
  const tick = { fill: "var(--muted)", fontSize: 11 };
  return (
    <div className="chart-area" aria-label="历学期成绩趋势">
      <ResponsiveContainer width="100%" height="100%" onResize={setWidth}>
        <LineChart data={data} margin={{ top: 14, right: 6, left: 0, bottom: 2 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" vertical={false} />
          <XAxis dataKey="label" tick={tick} axisLine={false} tickLine={false}
            tickFormatter={label => narrow ? String(label).replace(/^\d\d(?=\d\d [春秋]$)/, "") : label}
            tickMargin={10} interval="preserveStartEnd" minTickGap={6} padding={{ left: 16, right: 16 }} />
          <YAxis domain={[ticks[0]!, ticks.at(-1)!]} tick={tick} axisLine={false} tickLine={false}
            hide={!scores.length} width={30} ticks={ticks} />
          {ranks.length > 0 && <YAxis yAxisId="rank" orientation="right" reversed domain={[1, rankTicks.at(-1)!]}
            tick={{ ...tick, fill: "var(--ranking)" }} axisLine={false} tickLine={false} width={46}
            ticks={rankTicks} tickFormatter={rank => `第${rank}名`} />}
          <Tooltip formatter={(value, _name, item) => item.dataKey === "majorRank"
            ? <><b>第 {value} 名</b><small className="rank-date">{item.payload.rankDate.slice(0, 10)} 统计</small></>
            : Number(value).toFixed(2)}
            cursor={{ stroke: "var(--muted)", strokeDasharray: "4 5" }}
            contentStyle={{ border: "none", background: "#f7faff", boxShadow: "var(--raised-sm)", borderRadius: 12, fontSize: 12, padding: "10px 14px" }} />
          <Line dataKey="weightedAverage" name="本学期" stroke="var(--accent)" strokeWidth={2.5}
            dot={{ r: 4.5, fill: "var(--surface)", strokeWidth: 2.5 }} activeDot={{ r: 6 }} isAnimationActive={false} />
          <Line dataKey="cumulativeAverage" name="累计至本学期" stroke="var(--cumulative)" strokeWidth={2.5}
            strokeDasharray="6 4" dot={{ r: 3, fill: "var(--cumulative)", strokeWidth: 0 }} activeDot={{ r: 4 }} isAnimationActive={false} />
          {ranks.length > 0 && <Line yAxisId="rank" dataKey="majorRank" name="专业排名" stroke="var(--ranking)" strokeWidth={2}
            dot={{ r: 4, fill: "var(--ranking)", stroke: "var(--surface)", strokeWidth: 1.5 }}
            activeDot={{ r: 5 }} connectNulls={false} isAnimationActive={false} />}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
