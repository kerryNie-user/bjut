import { expect,it } from 'vitest';
import { parseCourses,parseMaterials,trustedUrl } from './parser.js';
const base='https://mooc2-ans.chaoxing.com';
it('extracts distinct enrolled classes and archived folders',()=>{
 const parsed=parseCourses('<a href="https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1&clazzid=2&cpi=3">课程</a><li id="folder_42"></li>',base);
 expect(parsed.courses[0]?.id).toBe('1-2');expect(parsed.folders).toEqual(['42']);
});
it('uses only provided permitted download links',()=>{
 const course={id:'1-2',name:'课程',url:base,courseId:'1',classId:'2',cpi:'3'};
 const parsed=parseMaterials('<ul class="dataBody_td" id="11" type="pdf" dataname="a.pdf" isdown="1" objectid="v1"><li class="operate_down"><a href="https://mooc1.chaoxing.com/coursedata/downloadData?dataId=11">下载</a></li></ul><ul class="dataBody_td" id="12" type="pdf" dataname="blocked.pdf" isdown="0"></ul><ul class="dataBody_td" id="13" type="afolder" dataname="文件夹"></ul>',base,course);
 expect(parsed.items).toHaveLength(1);expect(parsed.items[0]?.version).toBe('v1');expect(parsed.unavailable).toEqual(['blocked.pdf']);expect(parsed.folders[0]?.id).toBe('13');
 expect(()=>trustedUrl('https://chaoxing.com.evil.test/file',base)).toThrow();
 expect(()=>trustedUrl('file:///etc/passwd',base)).toThrow();
});
it('keeps rows without a usable download action as unavailable', () => {
 const course = { id: '1-2', name: '课程', url: base, courseId: '1', classId: '2', cpi: '3' };
 const html = ['#', 'javascript:void(0)', ' '].map((href, i) =>
  `<ul class="dataBody_td" id="${i}" type="pdf"><li class="rename_title">${i}.pdf</li>
   <li class="operate_down"><a href="${href}">下载</a></li></ul>`).join('');
 expect(parseMaterials(html, base, course)).toMatchObject({ items: [], unavailable: ['0.pdf', '1.pdf', '2.pdf'] });
});
