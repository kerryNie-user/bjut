import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { attachmentUrl, documentLink, type ReadPage } from './attachments.js';
import { trustedUrl, type LearningCourse } from './parser.js';
import type { MaterialPage } from './scanner.js';

type Page = Awaited<ReturnType<ReadPage>>;
type Section = { path: string[]; id?: string; locked?: boolean };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const clean = (value: string) => value.replace(/\s+/g, ' ').trim();

function entry(course: LearningCourse, page: Page) {
  const $ = load(page.html);
  const address = $('a[data-url*="/mycourse/studentcourse"]').first().attr('data-url');
  if (!address) {
    if ($('#courseid').val() === course.courseId && $('#clazzid').val() === course.classId) return;
    throw new Error('无法读取章节入口');
  }
  const url = new URL(trustedUrl(address, page.url));
  const fields = { courseid: course.courseId, clazzid: course.classId, cpi: course.cpi,
    ut: 's', t: $('#t').attr('value'), userId: $('#userId').attr('value'),
    enc2: $('#enc2').attr('value'), stuenc: $('#enc').attr('value') };
  for (const [key, value] of Object.entries(fields)) {
    if (value && !url.searchParams.has(key)) url.searchParams.set(key, value);
  }
  const host = trustedUrl($('#moocDomainName').attr('value') || 'https://mooc1.chaoxing.com', page.url);
  return { url: url.href, host };
}

function sections(page: Page, course: LearningCourse) {
  const $ = load(page.html);
  const rows = $('.chapter_item');
  if (!rows.length && !/暂无章节|没有章节/.test($('.chapter_body,body').text())) throw new Error('章节目录未正常返回');
  const result: Section[] = [];
  const parents = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const el of rows.toArray()) {
    const row = $(el);
    const index = clean(row.find('.catalog_sbar,.catalog_num').first().text()).replace(/\.$/, '');
    const title = clean(row.attr('title') || row.find('.clicktitle').clone().find('.catalog_sbar').remove().end().text());
    const label = clean(index + ' ' + title) || '第' + (result.length + 1) + '节';
    const parent = index.includes('.') ? parents.get(index.slice(0, index.lastIndexOf('.'))) : undefined;
    const path = [...(parent ?? ['章节']), label];
    if (index) parents.set(index, path);
    const link = row.attr('onclick')?.match(/^\s*toOld\(\s*['"]?(\d+)['"]?\s*,\s*['"]?(\d+)['"]?\s*,\s*['"]?(\d+)['"]?\s*,\s*['"]?(\d+)/);
    const id = link?.[2];
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const locked = row.is('.locked,[aria-disabled=true]') || /未开放|未解锁|禁止访问|未到开放时间/.test(row.find('.catalog_task,.catalog_state').text());
    if (locked || !id || link?.[1] !== course.courseId || link[3] !== course.classId || link[4] !== '0') {
      result.push({ path, locked: locked || !!row.attr('onclick') || !!row.attr('id') });
    } else result.push({ path, id });
  }
  return result;
}

// Only read the student page and its published cards. Do not execute card scripts or visit tasks.
function cardLinks(page: Page, id: string) {
  const $ = load(page.html);
  const src = $('#iframe').attr('src');
  const count = Number($('#cardcount').val() ?? $('.prev_ul li').length);
  if (!src) {
    if (/未开放|未解锁|无权访问|暂不可见|请先完成/.test($('body').text())) return null;
    if (count === 0 && /暂无内容|暂无章节/.test($('body').text())) return [];
    throw new Error('章节内容未正常返回');
  }
  const url = new URL(trustedUrl(src, page.url));
  if (!url.pathname.endsWith('/knowledge/cards') || url.searchParams.get('knowledgeid') !== id ||
      !Number.isInteger(count) || count < 0 || count > 500) throw new Error('章节分页信息异常');
  return Array.from({ length: count }, (_, i) => {
    url.searchParams.set('num', String(i));
    return { url: url.href, label: clean($('.prev_ul li').eq(i).attr('title') || '') };
  });
}

function moduleData(raw = ''): Record<string, unknown> {
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') return data;
  } catch { /* Unsupported modules are listed without a download action. */ }
  return {};
}

async function cardContent(course: LearningCourse, id: string, path: string[], page: Page, read: ReadPage) {
  const $ = load(page.html);
  const body = $('#pageDiv').first();
  if (!body.length) throw new Error('无法读取章节正文');
  const result: MaterialPage = { path, folders: [path], items: [], unavailable: [] };
  const prefix = 'chapter:' + id + ':';
  const common = { courseId: course.id, courseName: course.name, folders: path };
  body.find('.nullpage,script,style,noscript,textarea,button,[hidden],.ans-job-icon').remove();
  const seen = new Set<string>();
  let images = 0;
  for (const node of body.find('iframe, img[src], a[download][href], a.btnDown[href]').toArray()) {
    const el = $(node);
    const data = moduleData(el.attr('data'));
    const module = el.attr('module') || '';
    const oid = String(data.objectid ?? el.attr('objectid') ?? '');
    const image = el.is('img');
    const source = el.attr('href') || el.attr('src') || '';
    const extension = source.match(/\.(jpe?g|png|gif|webp|bmp)(?:[?#]|$)/i)?.[1] ?? 'jpg';
    const name = image ? '插图' + (++images) + '.' + extension :
      clean(String(data.name || el.attr('filename') || el.attr('download') || el.text() || el.attr('title') || '章节附件'));
    const blocked = [data.isdown, data.allowDownload, data.download, el.attr('isdown'), el.attr('allowdownload'),
      $('#allowDownloadAttachment').val()].some(v => v === false || v === 0 || v === '0' || v === 'false');
    const document = el.is('iframe') && ['downloadfile', 'insertdoc'].includes(module) && /^[\w-]+$/.test(oid);
    const key = document ? oid : digest(name + source.split('?')[0]);
    if (seen.has(key)) { el.remove(); continue; }
    seen.add(key);
    let url: string | undefined;
    if (!blocked && document) url = await documentLink(read, page.url, oid, name);
    else if (!blocked && !el.is('iframe') && source && !/^(javascript:|#)/i.test(source.trim())) {
      try { url = attachmentUrl(source, page.url); } catch { /* External embeds stay online. */ }
    }
    if (url) result.items.push({ ...common, id: prefix + key, version: key, name, url });
    else result.unavailable.push(name);
    if (image) el.replaceWith($('<span>').text('【' + name + '】'));
    else el.remove();
  }
  body.find('br').replaceWith('\n');
  body.find('p,li,div,h1,h2,h3,h4,tr').after('\n');
  body.find('td,th').after('\t');
  const text = body.text().replace(/[ \u00a0]+/g, ' ').replace(/ *\n\s*/g, '\n').trim();
  const content = text.replace(/【插图\d+\.\w+】/g, '').replace(/\s/g, '');
  if (content && !path.some(label => label.replace(/\s/g, '') === content)) {
    result.items.push({ ...common, id: prefix + 'text', name: '正文.txt', version: digest(text), text: text + '\n', url: '' });
  }
  return result;
}

export async function* chapterPages(course: LearningCourse, read: ReadPage): AsyncGenerator<MaterialPage> {
  const start = entry(course, await read(course.url));
  if (!start) return;
  const list = sections(await read(start.url), course);
  for (const { path, id, locked } of list) {
    const empty: MaterialPage = { path, folders: [path], items: [], unavailable: [] };
    if (!id) {
      if (locked) empty.unavailable.push('章节未开放');
      yield empty;
      continue;
    }
    const url = new URL('/mooc-ans/mycourse/studentstudyAjax', start.host);
    url.search = new URLSearchParams({ courseId: course.courseId, clazzid: course.classId, chapterId: id,
      cpi: course.cpi, mooc2: '1', microTopicId: '0', editorPreview: '0', cardIndex: '0' }).toString();
    const cards = cardLinks(await read(url.href), id);
    if (!cards?.length) {
      if (!cards) empty.unavailable.push('章节未开放');
      yield empty;
      continue;
    }
    for (const [index, card] of cards.entries()) {
      const folder = cards.length === 1 ? path : [...path, clean('第' + (index + 1) + '页 ' + card.label)];
      yield await cardContent(course, id + ':' + index, folder, await read(card.url), read);
    }
  }
}
