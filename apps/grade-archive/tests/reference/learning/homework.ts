import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { attachmentUrl, documentLink, type ReadPage as Read } from './attachments.js';
import { trustedUrl, type LearningCourse } from './parser.js';
import type { MaterialPage } from './scanner.js';
import type { DownloadItem } from './downloads.js';

type Work = { id: string; name: string; url: string | null };
const version = (text: string) => createHash('sha256').update(text).digest('hex');

function listAddress(course: LearningCourse, page: Awaited<ReturnType<Read>>) {
  const $ = load(page.html);
  const link = $('a[data-url*="/work/list"],iframe[src*="/work/list"]').first();
  const address = link.attr('data-url') || link.attr('src');
  if (!address) {
    if ($('input#courseid').val() === course.courseId && $('input#clazzid').val() === course.classId) return null;
    throw new Error('无法读取课程作业入口');
  }
  const url = new URL(trustedUrl(address, page.url));
  const fields = { courseId: course.courseId, classId: course.classId, cpi: course.cpi, ut: 's',
    t: $('#t').attr('value'), stuenc: $('#enc').attr('value'), enc: $('#workEnc').attr('value') };
  for (const [key, value] of Object.entries(fields)) {
    if (value && !url.searchParams.has(key)) url.searchParams.set(key, value);
  }
  return url.href;
}

function parseList(page: Awaited<ReturnType<Read>>) {
  const $ = load(page.html);
  const rows = $('.bottomList li[data],.bottomList li[onclick*="goTask"]');
  if (!rows.length && !$('.bottomList,.NoResult').length && !/暂无作业|没有作业/.test($('body').text())) {
    throw new Error('作业列表未正常返回');
  }
  const works: Work[] = [];
  rows.each((index, el) => {
    const row = $(el);
    const name = row.find('.right-content p,.overHidden2').first().text().trim() || '作业' + (index + 1);
    const address = row.attr('data');
    const url = address ? new URL(trustedUrl(address, page.url)) : null;
    const id = url?.searchParams.get('workId');
    // Never start timed work, follow a submission link, or enter a locked task.
    const locked = /限时|计时|未开始|未开放|待发布|已锁定/.test(row.text()) || row.attr('aria-disabled') === 'true';
    const readable = url && id && /\/work\/(task|view)$/.test(url.pathname) && !locked;
    works.push({ id: id || String(index), name, url: readable ? url.href : null });
  });
  const next = $('a[rel=next],a.next,a:contains("下一页")').not('.disabled').first().attr('href');
  const counts = new Map<string, number>();
  for (const work of works) counts.set(work.name, (counts.get(work.name) ?? 0) + 1);
  for (const work of works) {
    if (counts.get(work.name)! > 1) work.name += '（' + work.id + '）';
  }
  return { works, next: next && !/^(javascript:|#)/i.test(next) ? trustedUrl(next, page.url) : null };
}

async function readWork(course: LearningCourse, work: Work, read: Read): Promise<MaterialPage> {
  const path = ['作业', work.name];
  const page: MaterialPage = { path, folders: [path], items: [], unavailable: [] };
  if (!work.url) {
    page.unavailable.push(work.name);
    return page;
  }
  const detail = await read(work.url);
  const $ = load(detail.html);
  const headings = $('.mark_name, .question-title, .Zy_TItle');
  if (!headings.length) {
    if (/登录|验证码/.test($('title').text()) || $('input[type=password]').length) throw new Error('学习通会话失效');
    page.unavailable.push(work.name);
    return page;
  }

  const prefix = 'work:' + work.id + ':';
  const add = (id: string, name: string, url: string, revision: string, text?: string) => {
    const item: DownloadItem = { id: prefix + id, name, version: revision, url, courseName: course.name, courseId: course.id, folders: path };
    if (text !== undefined) item.text = text;
    page.items.push(item);
  };
  const sections: string[] = [];
  const seen = new Set<string>();
  let image = 0;
  for (const heading of headings.toArray()) {
    const title = $(heading);
    const question = title.add(title.siblings('.mark_letter,.answerList')).add(title.siblings('.stem_answer').find('.choice,.answer_p,.answerBg')).clone();
    question.find('script,style,textarea,.mark_answer,.stuAnswerArea,input,button').remove();
    const attachments = question.find('iframe[objectid],.attach[objectid],a[download][href],a.btnDown[href],img[src]');
    for (const el of attachments.toArray()) {
      const part = $(el);
      const oid = part.attr('objectid');
      const source = part.attr('src') ?? part.attr('href');
      let name = part.attr('filename') || part.attr('download') || part.text().trim() || '附件';
      if (part.is('img')) {
        const extension = new URL(source!, detail.url).pathname.match(/\.(png|jpe?g|gif|webp|bmp)$/i)?.[1] ?? 'jpg';
        name = '题图' + (++image) + '.' + extension;
      }
      part.replaceWith($('<span>').text('【' + name + '】'));
      const forbidden = $('#allowDownloadAttachment').val() === '0' || part.attr('isdown') === '0' || part.attr('allowdownload') === '0';
      if (!part.is('img') && forbidden) { page.unavailable.push(name); continue; }
      let address = source;
      if (oid && /^[a-zA-Z0-9_-]+$/.test(oid)) {
        if (seen.has(oid)) continue;
        seen.add(oid);
        address = await documentLink(read, detail.url, oid, name);
      } else if (oid || part.is('iframe')) address = undefined;
      if (!address) { page.unavailable.push(name); continue; }
      try {
        const href = attachmentUrl(address, detail.url);
        const url = new URL(href);
        const stable = oid ?? version(url.origin + url.pathname);
        add(oid ?? version(name), name, href, stable);
      } catch { page.unavailable.push(name); }
    }
    question.find('br').replaceWith('\n');
    question.find('p,li,div').after('\n');
    const text = question.map((_, el) => $(el).text()).get().join('\n')
      .replace(/[ \t]+/g, ' ').replace(/ *\n\s*/g, '\n').trim();
    if (text) sections.push(text);
  }
  if (sections.length) {
    const text = [work.name, ...sections].join('\n\n') + '\n';
    add('text', '题目.txt', '', version(text), text);
  } else if (!page.items.length && !page.unavailable.length) page.unavailable.push(work.name);
  return page;
}

export async function* homeworkPages(course: LearningCourse, read: Read): AsyncGenerator<MaterialPage> {
  let next = listAddress(course, await read(course.url));
  const visited = new Set<string>();
  const jobs = new Set<string>();
  while (next) {
    if (visited.has(next) || visited.size >= 200) throw new Error('作业分页异常');
    visited.add(next);
    const list = parseList(await read(next));
    for (const work of list.works) {
      if (jobs.has(work.id)) continue;
      jobs.add(work.id);
      yield await readWork(course, work, read);
    }
    next = list.next;
  }
}
