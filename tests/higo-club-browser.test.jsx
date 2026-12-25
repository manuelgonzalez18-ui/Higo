// @vitest-environment jsdom
import React, { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClubBrowserRoutes } from '../src/club/ClubBrowserApp';
vi.mock('../src/club/config',()=>({clubEnabled:true}));
vi.mock('../src/hooks/useHigoSessionWatcher',()=>({useHigoSessionWatcher:vi.fn()}));
vi.mock('../src/components/Toast',()=>({ToastProvider:({children})=>children}));
vi.mock('../src/pages/AuthPage',()=>({default:()=>{const {search}=useLocation();return <div>LOGIN:{search}</div>}}));
vi.mock('../src/club/ClubPage',()=>({default:({view})=><div>PORTAL:{view}</div>}));
let root,host;
beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
async function show(path){
    await act(async()=>root.render(<MemoryRouter initialEntries={[path]}>
        <Suspense fallback={<div>loading</div>}><ClubBrowserRoutes/></Suspense>
    </MemoryRouter>));
    // Let the lazy imports settle without coupling to timers or real services.
    await act(async()=>{await import('../src/club/ClubPage'); await import('../src/pages/AuthPage');});
}
describe('browser-only production portal',()=>{
    it.each(['/','/driver','/admin/club','/ride/test'])('keeps %s inside the driver Club',async path=>{
        await show(path);expect(host.textContent).toContain('PORTAL:catalog');
    });
    it('allows the specific allied merchant portal',async()=>{
        await show('/club/aliados');expect(host.textContent).toContain('PORTAL:stores');
    });
    it('never renders normal signup or a generic driver login',async()=>{
        await show('/auth');expect(host.textContent).toContain('LOGIN:?club=beneficios');
    });
    it('preserves the merchant login target',async()=>{
        await show('/auth?club=aliados');expect(host.textContent).toContain('LOGIN:?club=aliados');
    });
});
