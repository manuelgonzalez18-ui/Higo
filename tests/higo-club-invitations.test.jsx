// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import AllyEnrollment from '../src/club/AllyEnrollment';
import AllyInvitations from '../src/club/AllyInvitations';
const f=vi.hoisted(()=>({request:vi.fn(),admin:vi.fn(),login:vi.fn(),rpc:vi.fn(),single:vi.fn()}));
vi.mock('../src/club/inviteApi',()=>({inviteRequest:f.request,inviteAdmin:f.admin}));
vi.mock('../src/components/LegalConsentText',()=>({default:()=>null}));
vi.mock('../src/services/supabase',()=>({supabase:{
    auth:{signInWithPassword:f.login,signOut:vi.fn()},rpc:f.rpc,
    from:()=>({update:()=>({eq:()=>({select:()=>({single:f.single})})})})
}}));
let root,host;
const token='a'.repeat(64);
const info={email:'ally@example.invalid',name:'Responsable',shop:'Taller',address:'Calle 1',existing:false,confirmed:false};
beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    vi.clearAllMocks();
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
    f.login.mockResolvedValue({data:{user:{id:'user'}},error:null});
    f.rpc.mockResolvedValue({data:{ok:true},error:null});
    f.single.mockResolvedValue({data:{id:'user'},error:null});
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();localStorage.clear();vi.unstubAllGlobals();});
const click = async text=>act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text)).click());
async function show(data=info){
    f.request.mockImplementation(action=>Promise.resolve(action==='inspect'?{invitation:data}:{ok:true}));
    await act(async()=>root.render(<MemoryRouter initialEntries={['/club/invitacion?token='+token]}>
        <Routes><Route path="/club/invitacion" element={<AllyEnrollment/>}/><Route path="/club/bienvenida" element={<div>WELCOME</div>}/></Routes>
    </MemoryRouter>));
}
describe('Ally onboarding',()=>{
    it('creates a dedicated identity, authenticates and binds only the token',async()=>{
        await show();
        host.querySelector('[name=password]').value='test-password-long';
        host.querySelector('[name=confirm]').value='test-password-long';
        await click('Crear cuenta y activar');
        expect(f.request).toHaveBeenCalledWith('create',{token,password:'test-password-long'});
        expect(f.login).toHaveBeenCalledWith({email:info.email,password:'test-password-long'});
        expect(f.rpc).toHaveBeenCalledWith('higo_club_invite_accept',{p_token:token});
        expect(host.textContent).toContain('WELCOME');
    });
    it('does not reset an existing password or create another account',async()=>{
        await show({...info,existing:true,confirmed:true});
        host.querySelector('[name=password]').value='existing-password';
        await click('Iniciar sesión y activar');
        expect(f.request.mock.calls.filter(([a])=>a==='create')).toHaveLength(0);
        expect(f.rpc).toHaveBeenCalledWith('higo_club_invite_accept',{p_token:token});
        expect(host.textContent).toContain('WELCOME');
    });
    it('does not create or bind on a mismatched password',async()=>{
        await show();
        host.querySelector('[name=password]').value='test-password-long';
        host.querySelector('[name=confirm]').value='different-password';
        await click('Crear cuenta y activar');
        expect(host.textContent).toContain('Las claves deben coincidir');
        expect(f.login).not.toHaveBeenCalled();
        expect(f.rpc).not.toHaveBeenCalled();
    });
    it('shows only the authorized venue in admin invitations and does not claim failed mail was sent',async()=>{
        f.admin.mockResolvedValue({invitations:[]});
        f.request.mockResolvedValue({ok:true,email_sent:false});
        await act(async()=>root.render(<AllyInvitations venue="venue-id"/>));
        host.querySelector('[name=name]').value='Ally Test';
        host.querySelector('[name=email]').value='ally@example.invalid';
        await click('Enviar invitación');
        expect(f.request).toHaveBeenCalledWith('send',{venue:'venue-id',name:'Ally Test',email:'ally@example.invalid',reason:'Incorporación a Higo Club'},true);
        expect(host.textContent).toContain('correo no se pudo enviar');
    });
});
