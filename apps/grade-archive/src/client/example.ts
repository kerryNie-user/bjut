import { quotedPlainText } from "./mail/quotes";
import { exampleEnrollment } from "./example-enrollment";
import { version } from "../../package.json";
import { shanghaiDate, weekDate } from "../domain/timetable";
import { loadingLibrary } from "./learning-status";
import type { LearningLayout } from "../domain/learning-materials";

const now = new Date();
const checkedAt = now.toISOString();
const date = (n: number) => shanghaiDate(new Date(now.valueOf() + n * 86400000));
const today = date(0);
const dayOfWeek = (new Date(today).getUTCDay() + 6) % 7;
const year = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 8 ? 1 : 0);
const semester = Number(today.slice(5, 7)) < 8 ? 2 : 1;
const terms = Array.from({ length: 5 }, (_, i) => {
  const offset = i - 4 + semester - 1;
  const y = year + Math.floor(offset / 2);
  return `${y}-${y + 1}-${1 + ((offset + 4) % 2)}`;
});
const term = { code: terms[4]!, year, semester, startDate: date(-42 - dayOfWeek), maxWeek: 16 };
const enrollment = exampleEnrollment(term.code);
const courses = Array.from({ length: 20 }, (_, i) => {
  const termCode = terms[Math.floor(i / 5)]!;
  const name = "课程" + (16 - Math.floor(i / 5) * 5 + (i % 5));
  return {
    id: "test-" + i,
    externalId: null,
    courseCode: null,
    termCode,
    termName: termCode,
    name,
    credits: 3,
    scoreNumeric: 90,
    scoreText: "90",
    category: "必修",
    source: "jwgl",
    inclusionStatus: "included",
    inclusionSource: "rule",
  };
});
const rows = [20, 15, 18, 10]
  .map((rank, i) => {
    const metric = {
      value: 90,
      majorRank: rank,
      classRank: Math.ceil(rank / 4),
      majorPercent: rank.toFixed(2) + "%",
    };
    const termCode = terms[i + 1]!;
    return {
      termCode,
      recordedAt: termCode.endsWith("-1")
        ? termCode.slice(0, 4) + "-09-05 09:00:00"
        : termCode.slice(5, 9) + "-03-02 09:00:00",
      majorSize: 100,
      classSize: 25,
      weighted: metric,
      average: metric,
      weightedGpa: metric,
      averageGpa: metric,
    };
  })
  .reverse();
function dashboard() {
  const summary = (items: typeof courses) => {
    const included = items.filter((c) => c.inclusionStatus === "included");
    return {
      weightedAverage: included.length ? 90 : null,
      includedCredits: included.length * 3,
      weightedPoints: included.length * 270,
      pendingCount: 0,
      completedCourseCount: items.length,
      totalCourseCount: items.length,
    };
  };
  return {
    ...summary(courses),
    weightedOnly: true,
    rankings: { preview: { rows, stale: false }, result: { rows: [], stale: false } },
    semesters: terms.slice(0, 4).map((termCode) => ({
      termCode,
      termName: termCode,
      ...summary(courses.filter((c) => c.termCode === termCode)),
    })),
  };
}
const periods = [
  "08:00/08:45",
  "08:50/09:35",
  "09:55/10:40",
  "10:45/11:30",
  "13:30/14:15",
  "14:20/15:05",
  "15:25/16:10",
  "16:15/17:00",
].map((time, i) => ({
  campusId: "1",
  period: i + 1,
  startTime: time.split("/")[0],
  endTime: time.split("/")[1],
}));
function roomOccupancy(name: string, day: string) {
  const d = new Date(day);
  const weekday = (d.getUTCDay() + 6) % 7;
  if (weekday > 4) return 0;
  const lesson = (Number(name.slice(-2)) + weekday + d.getUTCDate()) % 4;
  const mask = (3 << (lesson * 2)) | (weekday === 2 ? 192 : 0);
  // The default search in the demo should show every sample building.
  if (day === date(1)) return mask & ~3;
  if (day !== today) return mask;
  const current = periods.findIndex(p => Date.parse(today + "T" + p.endTime + ":00+08:00") > now.valueOf());
  return current < 0 ? mask : mask & ~(3 << (current - current % 2));
}
const lessons = (
  [
    [1, 1, 1],
    [1, 3, 5],
    [1, 5, 4],
    [2, 3, 2],
    [2, 5, 3],
    [2, 7, 6],
    [3, 1, 4],
    [3, 3, 1],
    [3, 7, 7],
    [4, 3, 3],
    [4, 5, 8, 8],
    [5, 1, 2],
    [5, 5, 5],
    [6, 3, 3],
  ] as [number, number, number, number?][]
).map(([day, startPeriod, i, endPeriod], j) => ({
  day,
  key: "s" + j,
  startPeriod,
  endPeriod: endPeriod ?? startPeriod + 1,
  teacher: "教师" + i,
  name: "课程" + i,
  courseCode: "",
  location: "教室" + i,
  campusId: "1",
  campus: "本部",
  weeks: day === 6 ? [8] : Array.from({ length: 16 }, (_, i) => i + 1),
  weekText: day === 6 ? "第8周" : "1–16周",
  note: "",
}));
const revision = {
  id: 1,
  termCode: term.code,
  observedAt: checkedAt,
  lessonCount: lessons.length,
  added: lessons.length,
  removed: 0,
};
const run = {
  id: 1,
  startedAt: checkedAt,
  finishedAt: checkedAt,
  status: "succeeded",
  fetchedCount: 20,
  insertedCount: 0,
  updatedCount: 0,
  errorCode: null,
  errorMessage: null,
};
const dates = [date(1), date(4), date(10)];
const checks = {
  missing: 3,
  downloaded: 0,
  checking: false,
  unavailable: 0,
  revision: "1",
  failed: false,
  readings: 3,
};
let exampleLayout: LearningLayout = { folders: { materials: "", homework: "", chapters: "" }, courses: {} };
const learning = {
  ...loadingLibrary,
  loggedIn: true,
  saved: true,
  busy: false,
  libraryId: "example",
  root: "示例目录",
  phone: "",
  courses: [{ id: "demo", name: "课程1" }],
  selectedCourseIds: ["demo"],
  preferences: { scope: "chapters", concurrency: "auto" },
  checks: {
    "demo:chapters": checks,
    "demo:homework": { ...checks, missing: 1, readings: 0 },
    demo: { ...checks, missing: 1, readings: 0 },
  },
};
const readings = ["1.1 第一节", "1.2 第二节", "1.3 第三节"].map((title, i) => ({
  key: "r" + i,
  folders: ["章节", "第一章", title],
}));
const files = ["课程资料1.pdf", "课件2.pptx", "课后练习2.pdf"].map((name, i) => ({
  name,
  folders: readings[i ? 1 : 0]!.folders,
  state: "pending",
  key: String(i),
}));
const network = {
  configured: true,
  state: "online",
  environment: "campus",
  verification: "portal",
  ssid: "bjut_wifi",
  wifiConnected: true,
  pause: null as null | { scope: string; until: number | null },
  trafficMonitor: { threshold: 0, unavailable: false },
};
let reminders = { lessonMinutes: null, examMinutes: null, issue: null };
const settings = {
  username: "example",
  hasPassword: true,
  syncTime: "08:30",
  baseUrl: "https://jwglxt.bjut.edu.cn/",
  localDomain: "bjut.com",
  weightedOnly: true,
};
let draft: unknown = { plans: [], scores: {} };
const teacher = "张老师 <zhang@example.invalid>";
const demoContactNames = new Map<string, string>();
const demoFile = new TextEncoder().encode("这是一份示例附件。\n");
const demoInbox = [
  { id: "defense", from: teacher, subject: "答辩时间", unread: true,
    text: "明天下午两点答辩，请提前十分钟到教室。", minutes: 18 },
  { id: "report-2", from: teacher, subject: "回复：课程设计报告", unread: true,
    text: "第三节的测试表格很清楚了，最后补一下实验环境就可以提交。\n\n> 老师好，请问还需要补充哪些内容？\n> 这是新版本。", minutes: 75 },
  { id: "seminar", from: "王老师 <wang@example.invalid>", subject: "周四组会", unread: false,
    text: "请大家提前把汇报材料发给我，我来合并。", cc: ["陈同学 <chen@example.invalid>"], minutes: 130 },
  { id: "m", from: "校园服务", replyTo: ["campus@example.invalid"], subject: "示例邮件", unread: true,
    text: "这是示例邮件，退出示例后自动清除。", minutes: 210 },
  { id: "report-1", from: teacher, subject: "课程设计报告", unread: false,
    text: "请在第三节加一张测试结果表，把两组实验分开列。", minutes: 1500 },
].map(({ minutes, ...letter }) => ({ ...letter, to: ["example@example.invalid"],
  summary: letter.text.split("\n")[0], receivedAt: new Date(now.valueOf() - minutes * 60000).toISOString() }));
const demoSent: Array<{ id: string; receivedAt: string; from: string; subject: string; text: string;
  to: string[]; cc: string[]; unread: false }> = [];
const examplePlans = [
  { id: "basic", name: "示例基础套餐", description: "10 元 / 月 · 30 GB" },
  { id: "plus", name: "示例畅享套餐", description: "20 元 / 月 · 60 GB" },
];
let examplePlan = "";
let exampleConnected = true;
let exampleAutomatic = false;
const github = { login: null, starred: false, cli: false, latest: null, pending: [] as object[] };
function reservedPlan() {
  const plan = examplePlans.find(x => x.id === examplePlan);
  if (!plan) return null;
  const start = new Date(today);
  start.setUTCMonth(start.getUTCMonth() + 1, 1);
  return { name: plan.name, status: "已预约", period: start.toISOString().slice(0, 10) };
}
const response = (data: unknown) => Response.json(data);
const disabled = () =>
  Response.json({ code: "EXAMPLE", message: "示例模式不会操作真实账号或设备" }, { status: 403 });

// This module is loaded only for /example. Unknown requests never fall through to the backend.
export function exampleResponse(path: string, init?: RequestInit): Response | Promise<Response> {
  const { pathname, searchParams } = new URL(path, location.origin);
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  if (pathname === "/api/enrollment" || pathname.startsWith("/api/enrollment/")) return enrollment(pathname, body);
  switch (pathname) {
    case "/api/classrooms/options":
      return response({ term: term.code, start: term.startDate, end: date(48), campus: "1", type: "005",
        campuses: ["本部", "通州校区"].map((label, i) => ({
          label, value: String(i + 1),
          buildings: ["1教", "2教", "3教", "4教"].map(b => ({ value: b, label: i ? "通" + b : b })),
          periods: i ? ["08:30-09:15", "09:20-10:05", "10:25-11:10", "11:15-12:00", "13:30-14:15", "14:20-15:05",
            "15:25-16:10", "16:15-17:00", "18:00-18:45", "18:50-19:35", "19:45-20:30", "20:35-21:20"]
            : [...periods.map(p => p.startTime + "-" + p.endTime), "18:00-18:45", "18:50-19:35", "19:55-20:40", "20:45-21:30"],
        })),
        types: [{ value: "005", label: "多媒体教室" }, { value: "011", label: "研讨型智慧教室" }] });
    case "/api/classrooms/search":
    case "/api/classrooms/schedule": {
      const directory = pathname.endsWith("/schedule");
      if (directory && body.room) {
        const days = Array.from({ length: 7 }, (_, i) => weekDate(body.date, 1, i + 1))
          .filter(d => d <= date(48))
          .map(d => roomOccupancy(body.room.name, d));
        return response({ date: body.date, id: body.room.id, days, available: days.map(n => 0xfff & ~n) });
      }
      return response({ rooms: ["1教", "2教", "3教", "4教"]
        .flatMap((building, n) => Array.from({ length: !body.building || body.building === building ? 9 - n : 0 }, (_, i) => {
          const site = body.campus === "2" ? "通" + building : building;
          const name = site + (102 + i);
          return { id: name, name, building: site, seats: 36 + (i % 3) * 32, kind: body.kind === "011" ? "研讨型智慧教室" : "多媒体教室" };
        })).filter(room => {
          if (directory) return true;
          const end = body.endDate ?? body.date;
          for (let d = body.date; d <= end; d = weekDate(d, 1, 2)) {
            const first = d === body.date ? body.first : 1;
            const last = d === end ? body.last : 12;
            const mask = (1 << last) - (1 << (first - 1));
            if (roomOccupancy(room.name, d) & mask) return false;
          }
          return true;
        }) });
    }
    case "/api/session":
      return response({ csrfToken: "example".repeat(6) });
    case "/api/reminders":
      if (init?.method === "POST")
        reminders = { lessonMinutes: body.lessonMinutes, examMinutes: body.examMinutes, issue: null };
      return response(reminders);
    case "/api/github":
      return response(github);
    case "/api/settings":
      return response(settings);
    case "/api/dashboard":
      return response(dashboard());
    case "/api/courses":
      return response(courses);
    case "/api/changes/take":
      return response({ items: [], busy: false });
    case "/api/grade-trial":
      if (body.draft) draft = body.draft;
      return response({ courses, owner: "example", draft });
    case "/api/sync/all":
      return response({id: String(Date.now()), running: false, completed: 10, total: 10, current:"", failed:[], attention:false, finished: Math.floor(Date.now()/1000)});
    case "/api/sync":
      return response(run);
    case "/api/sync-runs":
      return response([run]);
    case "/api/timetable/sync":
    case "/api/exams/sync":
      return response({ ok: true });
    case "/api/timetable": {
      const code = searchParams.get("term") || term.code;
      const other = code !== term.code;
      return response({
        currentTerm: term.code,
        terms: [{ ...term, checkedAt }],
        snapshot: other ? null : { term, revision, periods, lessons },
        revisions: other ? [] : [revision],
      });
    }
    case "/api/exams": {
      const code = searchParams.get("term") || term.code;
      return response({
        termCode: code,
        currentTerm: term.code,
        terms: [...terms].reverse(),
        checkedAt,
        exams:
          code !== term.code
            ? []
            : dates.map((date, i) => ({
                name: "课程" + (i + 1),
                courseCode: "",
                time: date + " 14:00–16:00",
                location: "教室" + (i + 1),
                campus: "本部",
                seat: String(i + 1),
              })),
      });
    }
    case "/api/learning":
      return response({ ...learning, preferences: { ...learning.preferences, layout: exampleLayout } });
    case "/api/learning/layout":
      if (body.courseId) exampleLayout.courses[body.courseId] = { name: body.name, folders: body.folders };
      else exampleLayout = { ...exampleLayout, folders: body.folders };
      return response({ ok: true, moved: 0, skipped: 0 });
    case "/api/learning/preferences":
      learning.preferences = { ...learning.preferences, ...body };
      return response({});
    case "/api/learning/selection":
      learning.selectedCourseIds = body.courseIds ?? learning.selectedCourseIds;
      return response({});
    case "/api/learning/materials": {
      if (init?.method === "POST") return disabled();
      const scope = searchParams.get("scope") ?? "materials";
      const work = scope.includes("homework") || scope === "all";
      const chapter = scope.includes("chapters") || scope === "all";
      const regular = scope.includes("materials") || scope === "all";
      return response({
        checkedAt,
        folders: [],
        files: [
          ...(regular ? [{ name: "阅读材料.pdf", folders: scope === "materials" ? [] : ["资料"], state: "pending", key: "file" }] : []),
          ...(work ? [{ name: "作业5附件.pdf", folders: ["作业", "作业5"], state: "pending", key: "work" }] : []),
          ...(chapter ? files : []),
        ],
        readings: chapter ? readings : [],
      });
    }
    case "/api/learning/reading":
      return response({ text: "这是课程1的示例正文。请阅读本节课件，完成随附的课后练习。" });
    case "/api/learning/tasks": {
      const work = body.kind === "work";
      return response({
        checkedAt,
        ...(work && { currentCourseIds: ["demo"] }),
        items: (work ? [0, 3, null, -1, 5] : [2, 6, null]).map((d, i) => ({
          id: String(i + 1).repeat(64),
          title: (work ? "作业" : "测验") + (i + 1),
          course: "课程" + (i === 4 ? 1 : i + 1),
          courseId: i === 0 || i === 4 ? "demo" : null,
          direct: true,
          status: i === 4 ? "已完成" : i === 2 ? "" : work ? "未提交" : "未开始",
          state: i === 4 ? "submitted" : i === 2 ? "unknown" : "pending",
          at: d == null ? null : date(d) + (work ? "T23:59:00+08:00" : "T09:00:00+08:00"),
          estimated: false,
        })),
      });
    }
    case "/api/academic/plan":
      if (body.group)
        return response({
          group: body.group,
          checkedAt,
          courses: courses.slice((Number(body.group) - 1) * 5, Number(body.group) * 5).map((c, i) => ({
            name: c.name,
            term: c.termCode,
            code: "C" + (i + 1),
            type: "课程",
            credits: "3",
            status: "已修",
          })),
        });
      return response({
        checkedAt,
        profile: { year: null, major: null },
        groups: ["主修", "必修", "专业选修", "通识选修", "实践"].map((name, i) => ({
          id: String(i),
          parent: i ? "0" : "",
          name,
          required: [90, 30, 24, 15, 21][i],
          earned: i ? 15 : 60,
          passed: i === 3,
          leaf: i !== 0,
        })),
      });
    case "/api/network":
      return response(network);
    case "/api/network/pause":
      network.pause =
        body.minutes === 0
          ? null
          : { scope: body.scope, until: body.minutes ? Date.now() + body.minutes * 60000 : null };
      return response(network);
    case "/api/network/traffic":
      network.trafficMonitor.threshold = body.threshold;
      return response(network);
    case "/api/webvpn/links":
      return response({});
    case "/api/webvpn/status":
      return response({state:"idle"});
    case "/api/network/plans":
      return response({revision:"example", choices:examplePlans, canBook:true, canCancel:!!examplePlan, reserved:reservedPlan()});
    case "/api/network/plans/change":
      if (body.confirm !== true || body.revision !== "example") return disabled();
      examplePlan = body.plan;
      return response({reserved:reservedPlan()});
    case "/api/network/devices/disconnect":
      if (body.key !== "example-device" || body.confirm !== true) return disabled();
      exampleConnected = false;
      return response({disconnected:true});
    case "/api/network/billing":
      return response({
        checkedAt,
        balance: 28,
        source: "jfself",
        subscriptions: [{ name: "示例套餐", price: "10 元/月", status: "生效中" }, ...(examplePlan ? [reservedPlan()] : [])],
        traffic: { used: "6 GB", available: "24 GB" },
      });
    case "/api/network/devices":
      return response({
        checkedAt,
        devices: !exampleConnected ? [] : [{
          key:"example-device",
          since: today + " 08:10",
          mac: "02:00:00:00:01:23",
          address: "192.0.2.17",
          ipv6: "2001:db8:1234:5678:90ab:cdef:1234:5678",
          usageMb: 350,
        }],
      });
    case "/api/mail": {
      const unread = demoInbox.filter(item => item.unread).length;
      return response({
        checkedAt,
        unread,
        mailboxes: [
          {
            id: "mail",
            address: "example@example.invalid",
            contactBook: { scope: "example", names: Object.fromEntries(demoContactNames) },
            unread,
            inbox: {
              total: demoInbox.length,
              messages: demoInbox.map(({ text: _, ...mail }) => mail),
            },
          },
        ],
      });
    }
    case "/api/mail/contact-name": {
      const name = body.name.trim();
      if (name) demoContactNames.set(body.contact.toLowerCase(), name);
      else demoContactNames.delete(body.contact.toLowerCase());
      return response({ name });
    }
    case "/api/mail/send":
      if (!demoSent.some(m => m.id === body.requestId)) {
        demoSent.unshift({ id: body.requestId, receivedAt: new Date().toISOString(), unread: false,
          subject: body.subject || "（无主题）", to: body.to, cc: body.cc, from: body.sender, text: quotedPlainText(body.text, body.history) });
      }
      return response({ sent: true, sentId: body.requestId });
    case "/api/mail/sent":
      return response({ total: demoSent.length, messages: demoSent.slice(0, 20).map(({ text: _, ...m }) => m) });
    case "/api/mail/history": {
      const rows = body.folder === "sent" ? demoSent : demoInbox;
      return response({ total: rows.length, messages: rows.slice(body.start, body.start + 20).map(({ text: _, ...m }) => m) });
    }
    case "/api/mail/attachment":
      return body.mailboxId === "mail" && body.scope === "example" && body.messageId === "m" &&
        !body.folder && body.attachmentId === "example-file"
        ? new Response(demoFile, { headers: { "content-type": "application/octet-stream" } }) : disabled();
    case "/api/mail/message": {
      if (body.folder === "sent") {
        const item = demoSent.find(m => m.id === body.messageId);
        return item ? response({ text: item.text }) : disabled();
      }
      const item = demoInbox.find(m => m.id === body.messageId);
      if (!item) return disabled();
      item.unread = false;
      return response({ readSynced: true, text: item.text, ...(item.id === "m" && {
        attachmentCount: 1, attachments: [{ id: "example-file", name: "示例附件.txt", size: demoFile.byteLength }],
      }) });
    }
    case "/api/updates/automatic":
    case "/api/updates":
      if (pathname.endsWith("/automatic")) exampleAutomatic = body.enabled;
      return response({
        autoInstall: exampleAutomatic,
        current: version,
        latest: null,
        ready: null,
        size: 0,
        received: 0,
        checkedAt,
        error: null,
        phase: "idle",
      });
    default: {
      const course = courses.find((c) => pathname === "/api/courses/" + c.id + "/inclusion");
      if (course) {
        course.inclusionStatus = body.inclusionStatus;
        return response({ ok: true });
      }
      return disabled();
    }
  }
}
