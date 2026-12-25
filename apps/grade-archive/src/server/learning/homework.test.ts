import { expect, it } from 'vitest';
import { homeworkPages } from './homework.js';
import { CourseDirectory } from './library.js';

const course = { id: '1-2', courseId: '1', classId: '2', cpi: '3', name: '课程', url: 'https://mooc1.chaoxing.com/course' };
const entry = '<a data-url="/mooc2/work/list">作业</a><input id="workEnc" value="temporary">';
const row = (id: string, name: string) => `<li data="/mooc2/work/task?workId=${id}"><p class="overHidden2">${name}</p></li>`;
const list = (body: string) => '<ul class="bottomList">' + body + '</ul>';
const collect = async (pages: Record<string, string>) => {
  const calls: URL[] = [];
  const result = [];
  for await (const page of homeworkPages(course, async url => {
    const path = new URL(url);
    calls.push(path);
    const html = pages[path.pathname];
    if (html === undefined) throw Error('unexpected request ' + path.pathname);
    return { url, html };
  })) result.push(page);
  return { result, calls };
};

it('下载题面、题图和允许下载的附件，排除个人回答、禁下载文件和外部链接', async () => {
  const { result, calls } = await collect({
    '/course': entry, '/mooc2/work/list': list(row('5', '实验')),
    '/mooc2/work/task': `<h3 class="mark_name">题目内容<img src="https://p.ananas.chaoxing.com/q.png">
      <iframe objectid="doc" filename="题目.pdf"></iframe>
      <iframe objectid="forbidden" filename="限阅.doc" isdown="0"></iframe>
      <a href="https://other.test/a" download="外站">文件</a></h3>
      <div class="mark_letter">A. 选项</div><div class="mark_answer">我的答案</div>
      <textarea>学生作答</textarea>`,
    '/mooc-ans/ueditorupload/read': '<a class="btnDown" href="https://d0.cldisk.com/download/object?signature=temporary">下载</a>',
  });
  expect(calls[1]?.searchParams.get('enc')).toBe('temporary');
  expect(calls[1]?.searchParams.get('classId')).toBe('2');
  expect(calls).toHaveLength(4);
  const page = result[0]!;
  expect(page.path).toEqual(['作业', '实验']);
  expect(page.unavailable).toEqual(['限阅.doc', '外站']);
  expect(page.items.map(item => item.name)).toEqual(['题图1.png', '题目.pdf', '题目.txt']);
  const text = page.items.at(-1)!.text!;
  expect(text).toContain('题目内容');
  expect(text).toContain('A. 选项');
  expect(text).not.toMatch(/我的答案|学生作答|temporary/);
  const directory = new CourseDirectory();
  for (const item of page.items) directory.add(item, { state: 'pending' });
  expect(JSON.stringify(directory.snapshot())).not.toMatch(/题目内容|temporary|https:/);
});

it('空目录、登录失效、限时作业和同名作业分别处理', async () => {
  expect((await collect({ '/course': entry, '/mooc2/work/list': list('') })).result).toEqual([]);
  await expect(collect({ '/course': entry, '/mooc2/work/list': '<form>登录</form>' })).rejects.toThrow('作业列表');
  const { result, calls } = await collect({
    '/course': entry, '/mooc2/work/list': list(row('1','重名') + row('2','重名') + row('3','限时答题')),
    '/mooc2/work/task': '<h3 class="mark_name">内容</h3>',
  });
  expect(result[0]?.path).not.toEqual(result[1]?.path);
  expect(result[2]?.unavailable).toEqual(['限时答题']);
  expect(calls.filter(url => url.pathname.endsWith('/task'))).toHaveLength(2);
});
