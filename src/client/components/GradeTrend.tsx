import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

interface TrendPoint { readonly termName: string; readonly weightedAverage: number | null }

export function GradeTrend({ semesters }: { readonly semesters: readonly TrendPoint[] }) {
  const data = semesters.filter((semester) => semester.weightedAverage !== null);
  return (
    <div className="chart-area" aria-label="历学期成绩趋势">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 10, right: 14, left: -16, bottom: 2 }}>
          <CartesianGrid stroke="#edf0f2" vertical={false} />
          <XAxis dataKey="termName" tick={{ fill: "#68747c", fontSize: 11 }} axisLine={{ stroke: "#d6dde1" }} tickLine={false} />
          <YAxis domain={[80, 100]} tick={{ fill: "#68747c", fontSize: 11 }} axisLine={false} tickLine={false} width={38} />
          <Tooltip formatter={(value) => [Number(value).toFixed(2), "学期加权"]} contentStyle={{ borderRadius: 5, borderColor: "#dfe4e7", fontSize: 12 }} />
          <Line type="monotone" dataKey="weightedAverage" stroke="#19765f" strokeWidth={2.5} dot={{ r: 4, fill: "#19765f", strokeWidth: 0 }} activeDot={{ r: 5 }} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
