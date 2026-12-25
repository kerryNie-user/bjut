import { load } from 'cheerio';
import { trustedUrl } from './parser.js';

export type ReadPage = (url: string) => Promise<{ html: string; url: string }>;

export function attachmentUrl(address: string, base: string) {
  const url = new URL(address, base);
  return url.origin === 'https://d0.cldisk.com' && !url.username && !url.password
    ? url.href : trustedUrl(address, base);
}

// The preview must offer a download action. Never derive a file URL from the object ID.
export async function documentLink(read: ReadPage, base: string, id: string, name: string) {
  const preview = new URL('/mooc-ans/ueditorupload/read', base);
  preview.search = new URLSearchParams({ objectId: id, fileOriName: name }).toString();
  const response = await read(preview.href);
  const $ = load(response.html);
  const href = $('a.btnDown[href]').not('.disabled,[disabled],[aria-disabled=true],[hidden]').first().attr('href');
  if (!href || /^(javascript:|#)/i.test(href.trim())) return;
  try { return attachmentUrl(href, response.url); } catch { return; }
}
