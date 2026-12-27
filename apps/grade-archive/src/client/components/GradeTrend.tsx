import { useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { TrendPoint } from "../../domain/grade-trend";
import { describeSemester } from "../../domain/semester";

function shortTerm(code: string, name: string) {
  const term = describeSemester(code, name);
  if (!term.season) return name;
  const year = term.season === "春季" ? term.academicYear.slice(-4) : term.academicYear.slice(0, 4);
  return `${year} ${term.season[0]}`;
}

export function trendTicks(values: number[], floor = 0) {
  if (!values.length) return [floor, floor + 1];
  const low = Math.max(floor, Math.ceil(Math.min(...values)) - 1);
  const high = Math.floor(Math.max(...values)) + 1;
  // 先选择一个固定的整数步长。优先保留两端，不能整除时只向外扩展刻度。
  const span = high - low;
  const counts = span < 3 ? [span] : [5, 4, 3].filter(n => n <= span);
  const choices = counts.map(count => {
    const step = Math.ceil(span / count);
    return { count, step, padding: step * count - span };
  });
  const { count, step } = choices.sort((a, b) => a.padding - b.padding)[0]!;
  const start = Math.max(floor, high - step * count);
  return Array.from({ length: count + 1 }, (_, i) => start + step * i);
}

export function GradeTrend({ points }: { points: TrendPoint[] }) {
  const [width, setWidth] = useState(0);
  if (!points.length) return <div className="chart-loading">暂无学期成绩或排名</div>;
  const data = points.map(point => ({ ...point, label: shortTerm(point.termCode, point.termName) }));
  const scores = points.flatMap(term => [term.weightedAverage, term.cumulativeAverage]).filter(value => value !== null);
  const ranks = points.map(term => term.majorRank).filter(value => value !== null);
  const narrow = width > 0 && width < (ranks.length ? 110 : 64) + 51 * (points.length - 1);
  const ticks = trendTicks(scores);
  const rankTicks = trendTicks(ranks, 1);
  const tick = { fill: "var(--muted)", fontSize: 11 };
  return (
    <div className="chart-area" aria-label="历学期成绩趋势">
      <ResponsiveContainer width="100%" height="100%" onResize={setWidth}>
        <ComposedChart data={data} margin={{ top: 14, right: 6, left: 0, bottom: 2 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" vertical={false} />
          <XAxis dataKey="label" tick={tick} axisLine={false} tickLine={false}
            tickFormatter={label => narrow ? String(label).replace(/^\d\d(?=\d\d [春秋]$)/, "") : label}
            tickMargin={10} interval="preserveStartEnd" minTickGap={6} />
          <YAxis domain={[ticks[0]!, ticks.at(-1)!]} tick={tick} axisLine={false} tickLine={false}
            interval={0} allowDataOverflow hide={!scores.length} width={30} ticks={ticks} />
          {ranks.length > 0 && <YAxis yAxisId="rank" orientation="right" reversed interval={0} allowDataOverflow domain={[rankTicks[0]!, rankTicks.at(-1)!]}
            tick={{ ...tick, fill: "var(--ranking)" }} axisLine={false} tickLine={false} width={46}
            ticks={rankTicks} tickFormatter={rank => `第${rank}名`} />}
          <Tooltip formatter={(value, _name, item) => item.dataKey === "majorRank"
            ? <><b>第 {value} 名</b><small className="rank-date">{item.payload.rankDate.slice(0, 10)} 统计</small></>
            : Number(value).toFixed(2)}
            cursor={{ fill: "var(--accent)", fillOpacity: 0.045 }}
            contentStyle={{ border: "none", background: "#f7faff", boxShadow: "var(--raised-sm)", borderRadius: 12, fontSize: 12, padding: "10px 14px" }} />
          <Bar dataKey="weightedAverage" name="本学期" fill="var(--accent)" fillOpacity={0.38}
            maxBarSize={48} radius={[6, 6, 0, 0]} minPointSize={3} isAnimationActive={false} />
          <Line dataKey="cumulativeAverage" name="累计至本学期" stroke="var(--cumulative)" strokeWidth={2.5}
            dot={{ r: 3.8, fill: "var(--cumulative)", stroke: "var(--surface)", strokeWidth: 1.4 }} activeDot={{ r: 4 }} isAnimationActive={false} />
          {ranks.length > 0 && <Line yAxisId="rank" dataKey="majorRank" name="专业排名" stroke="var(--ranking)" strokeWidth={2}
            dot={{ r: 4, fill: "var(--ranking)", stroke: "var(--surface)", strokeWidth: 1.5 }}
            activeDot={{ r: 5 }} connectNulls={false} isAnimationActive={false} />}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
