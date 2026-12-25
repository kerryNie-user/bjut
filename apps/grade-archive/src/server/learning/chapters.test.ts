import { expect, it } from 'vitest';
import { chapterPages } from './chapters.js';
import { CourseDirectory } from './library.js';

const course = { id: '1-2', courseId: '1', classId: '2', cpi: '3', name: '课程', url: 'https://mooc2-ans.chaoxing.com/stu' };
const entry = '<a data-url="/mycourse/studentcourse">章节</a><input id="enc" value="temporary">';
const index = `<div class="chapter_item"><span class="catalog_num">1</span><a class="clicktitle">基础</a></div>
  <div class="chapter_item" onclick="toOld('1', '41', '2',0)" title="绪论"><span class="catalog_sbar">1.1</span></div>
  <div class="chapter_item" onclick="toOld('1', '42', '2',0)" title="示例"><span class="catalog_sbar">1.1.1</span></div>
  <div class="chapter_item" onclick="toOld('1', '43', '2',1)" title="待发布"><span class="catalog_sbar">1.2</span></div>`;
const tabs = (id: string, count: number) =>
  `<input id="cardcount" value="${count}"><iframe id="iframe" src="/mooc-ans/knowledge/cards?knowledgeid=${id}&num=0"></iframe>`;

async function scan(list = index, first = tabs('41', 2)) {
  const calls: URL[] = [];
  const pages = [];
  for await (const page of chapterPages(course, async address => {
    const url = new URL(address);
    calls.push(url);
    const { pathname, searchParams } = url;
    const id = searchParams.get('chapterId');
    if (pathname === '/stu') return { html: entry, url: address };
    if (pathname === '/mycourse/studentcourse') return { html: list, url: address };
    if (pathname.endsWith('/studentstudyAjax') && id === '41') return { html: first, url: address };
    if (pathname.endsWith('/studentstudyAjax') && id === '42') return { html: tabs(id, 1), url: address };
    if (pathname.endsWith('/knowledge/cards')) {
      if (searchParams.get('knowledgeid') === '42') return { html: '<div id="pageDiv">1.1.1&nbsp;示例</div>', url: address };
      const content = searchParams.get('num') === '0'
        ? `<p>第一段<br>第二段<img src="//p.ananas.chaoxing.com/a.png"></p>
           <iframe module="downloadfile" data='{"objectid":"slides","name":"课件.ppt"}'></iframe>
           <iframe module="insertdoc" data='{"objectid":"no","name":"限阅.pdf","isdown":0}'></iframe>
           <iframe module="video" src="/player" data='{"name":"视频"}'></iframe>
           <a download="外站" href="https://example.org/test"></a><script>private</script>`
        : '<div class="nullpage"><img src="/images/nullImg.png">暂无内容</div>';
      return { url: address, html: '<div id="pageDiv">' + content + '</div>' };
    }
    if (pathname.endsWith('/ueditorupload/read') && searchParams.get('objectId') === 'slides') {
      return { url: address, html: '<a class="btnDown" href="https://d0.cldisk.com/download/doc?signature=temporary"></a>' };
    }
    throw Error('unexpected request ' + pathname);
  })) pages.push(page);
  return { calls, pages };
}

it('逐页读取章节，保留层级和正文，跳过空页、重复标题、未开放小节和受限附件', async () => {
  const { calls, pages } = await scan();
  expect(calls[1]?.searchParams.get('stuenc')).toBe('temporary');
  expect(calls.filter(u => u.pathname.endsWith('/cards')).map(u => u.searchParams.get('num'))).toEqual(['0', '1', '0']);
  expect(pages[1]!.path).toEqual(['章节', '1 基础', '1.1 绪论', '第1页']);
  expect(pages[1]!.items.map(item => item.name)).toEqual(['插图1.png', '课件.ppt', '正文.txt']);
  expect(pages[1]!.unavailable).toEqual(['限阅.pdf', '视频', '外站']);
  expect(pages[1]!.items.at(-1)!.text).toBe('第一段\n第二段【插图1.png】\n');
  expect(pages[2]!.items).toHaveLength(0);
  expect(pages[3]!.items).toHaveLength(0);
  expect(pages[3]!.path).toEqual(['章节', '1 基础', '1.1 绪论', '1.1.1 示例']);
  expect(pages[4]!.unavailable).toEqual(['章节未开放']);
  const directory = new CourseDirectory();
  for (const item of pages[1]!.items) directory.add(item, { state: 'pending' });
  expect(JSON.stringify(directory.snapshot())).not.toMatch(/temporary|https:|第一段/);
});

it('区分空目录、登录失效与页面异常，不扫描不匹配的章节', async () => {
  expect((await scan('<p>暂无章节内容</p>')).pages).toHaveLength(0);
  await expect(scan('<title>请登录</title>')).rejects.toThrow('目录');
  await expect(scan(index, '<form>请先验证</form>')).rejects.toThrow('内容');
  await expect(scan(index, tabs('999', 1))).rejects.toThrow('分页');
});
