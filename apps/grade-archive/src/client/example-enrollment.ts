import type { CourseFilter, Enrollment, EnrollmentSchedule, Section } from "../domain/enrollment";

// This module runs exclusively inside the isolated /example route.
export function exampleEnrollment(term: string) {
  const roster: Section[] = [];
  function add(category: Section["category"], code: string, name: string, day: string, periods: string,
    count: number, options: Partial<Section> = {}) {
    const id = category + "-" + roster.length;
    roster.push({
      id, category, code, name, teacher: "教师" + (roster.length + 1), credits: "2",
      className: "(" + term + ")-" + code + "-01", schedule: "星期" + day + "第" + periods + "节{1-16周}",
      room: "一教 " + (201 + roster.length), campus: "本部", count, capacity: 40,
      capped: false, conflict: null, restriction: null, chosen: false, note: "", ...options,
    });
  }
  add("major", "A0103", "交互设计", "五", "1-2", 14);
  add("major", "A0207", "数据可视化", "五", "3-4", 30, { conflict: "与《软件工程》时间冲突" });
  add("major", "A0508", "软件架构", "二", "5-6", 42);
  add("major", "A0706", "图形学", "三", "1-2", 18, { chosen: true });
  add("campus", "B0108", "城市设计与公共空间", "五", "7-8", 32);
  add("campus", "B0212", "社会调查方法", "一", "1-2", 40, {
    schedule: "星期一第1-2节{1-8周}\n星期五第5-6节{9-16周}", room: "三教 201\n三教 308",
  });
  add("general", "C0332", "科技与社会", "五", "5-6", 19);
  add("general", "C0422", "博物馆里的中国近代建筑史", "四", "9-10", 26);
  ["中国建筑史", "音乐与电影", "物理学史", "艺术与生活", "文学作品选读", "经济学原理", "现代社会",
    "中国画鉴赏", "戏剧欣赏", "城市漫步", "现代汉语", "人与自然", "中国哲学", "科学思维",
    "书法基础", "世界文明史", "文学与电影", "写作基础"].forEach((name, i) =>
      add("general", "C1" + (100 + i), name, "一二三四".charAt(i % 4), i % 2 ? "7-8" : "9-10", 12 + i));

  const chosen: EnrollmentSchedule = { checkedAt: new Date().toISOString(), weeks: 16, periods: 12, courses: [] };
  const occupy = (name: string, day: number, first: number, length: number, offset = 0) => {
    const weeks = Array.from({length}, (_, i) => i + 1 + offset);
    chosen.courses.push({name, meetings: [{ day, first, last: first + 1, weeks }]});
  };
  occupy("图形学", 3, 1, 16);
  occupy("数据结构", 1, 3, 16);
  occupy("城市摄影", 2, 1, 8);
  occupy("软件工程", 5, 3, 16);
  occupy("设计实践", 3, 5, 6);
  occupy("计算机网络", 4, 3, 16);
  occupy("概率论", 1, 7, 12);
  occupy("操作系统", 2, 3, 16);
  occupy("模型设计", 4, 5, 8, 8);
  occupy("人工智能导论", 3, 7, 16);
  chosen.courses.push({ name: "专业实习", meetings: [] });

  let data: Enrollment = {
    term, timetable: chosen, search: null, revision: "", checkedAt: null, notice: "",
  };
  let loading: Enrollment["loading"];
  const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  let version = 0;
  const update = () => {
    data.revision = "example-" + ++version;
    return Response.json(data);
  };
  return async (path: string, body: CourseFilter) => {
    const date = new Date();
    const now = date.toISOString();
    if (path === "/api/enrollment/timetable") {
      loading = { kind: "loading", message: "读取已选课表", completed: 0, total: 0 };
      await pause(500);
      loading = undefined;
      chosen.checkedAt = now;
      return update();
    }
    if (path === "/api/enrollment/search" || path === "/api/enrollment/more") {
      const previous = path.endsWith("/more") ? data.search : null;
      const filter = previous?.filter ?? body;
      const limit = (previous?.rows.length ?? 0) + 16;
      const matches = roster.filter(s => s.category === filter.category &&
        (!filter.day || s.schedule.includes("星期" + "一二三四五六日"[filter.day - 1])) &&
        (s.code + s.name).toLowerCase().includes(filter.keyword.toLowerCase()));
      const rows = matches.slice(0, limit);
      const total = rows.length - (previous?.rows.length ?? 0);
      for (let completed = 0; completed < total; completed++) {
        loading = { kind: "loading", message: previous ? "追加教学班" : "加载教学班", completed, total };
        await pause(Math.max(70, 420 / total));
      }
      loading = undefined;
      data = { ...data, checkedAt: now, search: {
        rows, filter, more: rows.length < matches.length, checkedAt: now, unscheduled: 1,
      } };
      return update();
    }
    if (path !== "/api/enrollment") return new Response(null, { status: 404 });
    return Response.json(loading ? { ...data, reading: true, loading } : data);
  };
}
