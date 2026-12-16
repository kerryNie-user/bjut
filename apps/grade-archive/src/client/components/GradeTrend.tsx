import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { describeSemester } from "../../domain/semester";

interface TrendPoint { readonly termCode?: string; readonly termName: string; readonly weightedAverage: number | null }

export function GradeTrend({ semesters }: { readonly semesters: readonly TrendPoint[] }) {
  const data = semesters.filter((semester) => semester.weightedAverage !== null);
  if (data.length === 0) return <div className="chart-loading">暂无可计算的学期成绩</div>;
  const minimum = Math.min(...data.map((point) => point.weightedAverage!));
  const lowerBound = Math.min(80, Math.max(0, Math.floor((minimum - 5) / 10) * 10));
  const formatTerm = (name: string) => {
    const point = data.find((semester) => semester.termName === name);
    const term = describeSemester(point?.termCode ?? name, name);
    if (!term.season) return name;
    const year = term.season === "春季" ? term.academicYear.slice(-4) : term.academicYear.slice(0, 4);
    return `${year} ${term.season[0]}`;
  };
  return (
    <div className="chart-area" aria-label="历学期成绩趋势">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 16, right: 6, left: 0, bottom: 2 }}>
          <defs>
            <linearGradient id="trend-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--accent)" stopOpacity={0.25} />
              <stop offset="1" stopColor="var(--accent)" stopOpacity={0.015} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" vertical={false} />
          <XAxis dataKey="termName" tickFormatter={formatTerm} tick={{ fill: "var(--muted)", fontSize: 11 }} axisLine={false} tickLine={false} tickMargin={10} interval="preserveStartEnd" minTickGap={10} padding={{ left: 22, right: 22 }} />
          <YAxis domain={[lowerBound, 100]} tick={{ fill: "var(--muted)", fontSize: 11 }} axisLine={false} tickLine={false} width={30} tickCount={5} />
          <Tooltip formatter={(value) => [Number(value).toFixed(2), "学期加权"]} cursor={{ stroke: "var(--accent)", strokeDasharray: "4 5" }}
            contentStyle={{ border: "none", background: "var(--surface)", boxShadow: "var(--raised-sm)", borderRadius: 12, fontSize: 12, padding: "11px 15px" }} />
          <Area type="linear" dataKey="weightedAverage" stroke="var(--accent)" strokeWidth={3} fill="url(#trend-fill)"
            dot={{ r: 4.5, fill: "var(--surface)", stroke: "var(--accent)", strokeWidth: 3 }}
            activeDot={{ r: 6, fill: "var(--accent)" }} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
