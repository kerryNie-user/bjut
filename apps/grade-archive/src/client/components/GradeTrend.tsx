import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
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
    return term.season ? `${term.season === "春季" ? term.academicYear.slice(-4) : term.academicYear.slice(0, 4)} ${term.season}` : name;
  };
  return (
    <div className="chart-area" aria-label="历学期成绩趋势">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 12, right: 12, left: 0, bottom: 2 }}>
          <CartesianGrid stroke="#e8eeeb" strokeDasharray="3 4" vertical={false} />
          <XAxis dataKey="termName" tickFormatter={formatTerm} tick={{ fill: "#6e7b74", fontSize: 10 }} axisLine={false} tickLine={false} tickMargin={10} minTickGap={24} padding={{ left: 22, right: 28 }} />
          <YAxis domain={[lowerBound, 100]} tick={{ fill: "#7a867f", fontSize: 10 }} axisLine={false} tickLine={false} width={30} tickCount={5} />
          <Tooltip formatter={(value) => [Number(value).toFixed(2), "学期加权"]} contentStyle={{ borderRadius: 8, borderColor: "#dfe6e2", fontSize: 12 }} />
          <Line type="linear" dataKey="weightedAverage" stroke="#26765e" strokeWidth={2.5} dot={{ r: 4, fill: "#fff", stroke: "#26765e", strokeWidth: 2 }} activeDot={{ r: 5 }} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
