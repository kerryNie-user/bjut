import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {afterEach,it,expect,vi} from 'vitest';
import {LearningPage} from './LearningPage';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('downloads the semester directly without selection controls',async()=>{
 const status={loggedIn:true,busy:false,courses:[{id:'1',name:'测试课程',termCode:'2026-2027-1',termName:'2026–2027 秋季'}],root:'/Downloads/BJUT',job:{state:'idle',downloaded:0,skipped:0,unavailable:0,course:'',file:'',errors:[]}};
 const fetcher=vi.fn(async(input:string,init?:RequestInit)=>Response.json(input==='/api/session'?{csrfToken:'x'.repeat(64)}:init?.method?{ok:true}:status));vi.stubGlobal('fetch',fetcher);
 render(<MemoryRouter><LearningPage/></MemoryRouter>);expect(screen.queryByText('全选')).not.toBeInTheDocument();fireEvent.click(await screen.findByRole('button',{name:'下载本学期'}));await waitFor(()=>expect(fetcher.mock.calls.some(([url,init])=>url.endsWith('/download')&&init?.body===JSON.stringify({courseIds:['1']}))).toBe(true));
});
