// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryRouter,Route,Routes} from 'react-router-dom';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import AuthPage from '../src/pages/AuthPage';
const signIn = vi.hoisted(()=>vi.fn());
const roleRead = vi.hoisted(()=>vi.fn());
const update = vi.hoisted(()=>vi.fn());
vi.mock('../src/club/config',()=>({clubEnabled:true}));
vi.mock('../src/components/LegalConsentText',()=>({default:()=>null}));
vi.mock('../src/services/supabase',()=>({
    withNetworkRetry:fn=>fn(),
    supabase:{
        auth:{signInWithPassword:signIn},
        from:()=>({select:()=>({eq:()=>({single:roleRead})}),update:(args)=>({eq:()=>update(args)})})
    }
}));
vi.mock('../src/utils/withTimeout',()=>({withTimeout:value=>value,withRetry:fn=>fn()}));
vi.mock('../src/utils/friendlyError',()=>({friendlyError:e=>e.message}));

let root,host;
beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    localStorage.clear();
    signIn.mockResolvedValue({data:{user:{id:'fixture'}},error:null});
    roleRead.mockResolvedValue({data:{role:'driver'},error:null});
    update.mockResolvedValue({error:null});
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();localStorage.clear();});
async function show(url){
    await act(async()=>root.render(<MemoryRouter initialEntries={[url]}><Routes>
        <Route path="/auth" element={<AuthPage/>}/>
        <Route path="/club" element={<div>CLUB_DRIVER</div>}/>
        <Route path="/club/aliados" element={<div>CLUB_STORE</div>}/>
        <Route path="/driver" element={<div>DRIVER_APP</div>}/>
        <Route path="/" element={<div>PASSENGER_APP</div>}/>
    </Routes></MemoryRouter>));
}
async function login(){
    for(const [name,value] of [['email','driver@example.invalid'],['password','fixture-password']]){
        const el=host.querySelector('#'+name);
        await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);
            el.dispatchEvent(new Event('input',{bubbles:true}));});
    }
    await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
}
describe('existing Higo credentials for the Club',()=>{
    it('uses the existing auth flow and remains on the requested club route even if the role lookup fails',async()=>{
        roleRead.mockRejectedValueOnce(new Error('Synthetic network error'));
        await show('/auth?club=beneficios');
        expect(host.textContent).toContain('Higo Club · Conductores');
        expect(host.textContent).not.toContain('Crear nueva cuenta');
        expect(host.textContent).toContain('¿Olvidaste tu clave?');
        await login();
        expect(signIn).toHaveBeenLastCalledWith({email:'driver@example.invalid',password:'fixture-password'});
        expect(update).toHaveBeenCalledWith({current_session_id:expect.any(String)});
        expect(host.textContent).toContain('CLUB_DRIVER');
    });
    it('keeps the existing normal driver login destination',async()=>{
        await show('/auth');
        expect(host.textContent).toContain('Crear nueva cuenta');
        await login();
        expect(host.textContent).toContain('DRIVER_APP');
    });
    it('returns a merchant to the scoped club portal',async()=>{
        roleRead.mockResolvedValueOnce({data:{role:'merchant'},error:null});
        await show('/auth?club=aliados');
        expect(host.textContent).toContain('Higo Club · Aliados');
        await login();
        expect(host.textContent).toContain('CLUB_STORE');
    });
});
