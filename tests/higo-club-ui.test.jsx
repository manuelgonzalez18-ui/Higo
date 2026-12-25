// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import ClubPage from '../src/club/ClubPage';

const rpc = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ user: { id: 'fixture' } }));
vi.mock('../src/services/supabase', () => ({supabase: {
    rpc, auth: {onAuthStateChange(callback) {
        callback('INITIAL_SESSION', session);
        return {data: {subscription: {unsubscribe() {}}}};
    }}
}}));
vi.mock('../src/components/AdminNav', () => ({default: () => <nav>Panel</nav>}));

let root, container;
beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T14:30:00Z'));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    rpc.mockReset();
    session.user = {id:'fixture'};
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});
afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});
async function render(view) {
    await act(async () => root.render(<MemoryRouter><ClubPage view={view} /></MemoryRouter>));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
}
const button = text => [...container.querySelectorAll('button')].find(b => b.textContent.includes(text));
const result = data => Promise.resolve({data, error:null});
const offer = {id:'one', kind:'wash', rate:20, price:500, vehicles:['moto'], remaining:2,
    ends:'2026-12-31',title:'Lavado',shop:'Prueba',municipality:'Brión'};
const catalog = {vehicle:'moto',paid:true,eligible:true,savings:0,history:[],offers:[offer]};
describe('Higo Club', () => {
    it.each([
        ['catalog', '/auth?club=beneficios', '/club/aliados'],
        ['stores', '/auth?club=aliados', '/club']
    ])('shows the correct signed-out entry for %s on staging', async (view, login, other) => {
        session.user = null;
        vi.stubEnv('VITE_HIGO_CLUB_PREVIEW', 'true');
        await render(view);
        expect(container.textContent).toContain('Entorno de pruebas');
        expect(container.querySelector('section a.hc-link').getAttribute('href')).toBe(login);
        expect(container.querySelector('section p a').getAttribute('href')).toBe(other);
        expect(rpc).not.toHaveBeenCalled();
    });
    it('issues a driver code without sending a price or a driver ID', async () => {
        let claim = null;
        rpc.mockImplementation((_, {p_action}) => {
            if (p_action === 'issue') {
                claim = {id:'reserved',pin:'346901',pin_until:'2026-12-18T14:35:00Z',expires:'2026-12-18T14:35:00Z',price:500,saving:100};
                return result(claim);
            }
            return result({...catalog,offers:[{...offer,current:claim}]});
        });
        await render('catalog');
        expect(container.textContent).toContain('$4,00');
        await act(async () => button('Generar código').click());
        expect(rpc).toHaveBeenCalledWith('higo_club_rpc',{p_action:'issue',p_data:{offer:'one'}});
        expect(container.textContent).toContain('346901');
        await act(async () => { await vi.advanceTimersByTimeAsync(301000); });
        expect(container.textContent).not.toContain('346901');
    });
    it('shows the renewal link for expired memberships without issuing a code', async () => {
        rpc.mockResolvedValue({data:{...catalog,eligible:false,paid:false}});
        await render('catalog');
        expect(button('membresía vigente').disabled).toBe(true);
        expect(container.querySelector('section a').getAttribute('href')).toBe('/higo-pay');
        expect(rpc).toHaveBeenCalledTimes(1);
    });
    it('checks the code before confirming service delivery', async () => {
        rpc.mockImplementation((_, {p_action}) => result({
            stores:{stores:[{id:'store',shop:'Centro',address:'Calle 1',municipality:'Brión'}]},
            check:{id:'ref',title:'Servicio',price:500,saving:100,vehicle:'moto',pin_until:'2026-12-18T14:35:00Z',proof:'nonce'},
            confirm:{id:'ref',price:500,saving:100,confirmed:true,redeemed_at:'2026-12-18T14:31:00Z'}
        }[p_action]));
        await render('stores');
        container.querySelector('[name="pin"]').value = '346901';
        await act(async () => button('Verificar código').click());
        expect(rpc).toHaveBeenCalledTimes(2);
        expect(container.textContent).toContain('Cobrar $4,00');
        await act(async () => button('Confirmar entrega').click());
        expect(rpc).toHaveBeenLastCalledWith('higo_club_rpc',{p_action:'confirm',p_data:{venue:'store',claim:'ref',proof:'nonce'}});
        expect(container.textContent).toContain('Canje confirmado');
        expect(button('Confirmar entrega')).toBeUndefined();
    });
    it('recovers a confirmed receipt after the confirmation response is lost', async () => {
        const claim = {id:'00000000-0000-4000-a000-000000000001',title:'Servicio',price:500,saving:100,vehicle:'moto',kind:'wash',pin_until:'2026-12-18T14:35:00Z',proof:'nonce'};
        const receipt = {...claim, proof:undefined, confirmed:true, redeemed_at:'2026-12-18T14:31:00Z'};
        const store = {id:'store', shop:'Centro', address:'Calle 1', municipality:'Brión'};
        rpc.mockImplementation((fn, {p_action,p_venue,p_reference}) => {
            if (fn === 'higo_club_receipts') {
                expect(p_venue).toBe('store');
                expect(p_reference).toBe(claim.id);
                return result({receipts:[receipt]});
            }
            if (p_action === 'stores') return result({stores:[store]});
            if (p_action === 'check') return result(claim);
            if (p_action === 'confirm') return Promise.reject(new Error('Network lost'));
            throw new Error('Unexpected action');
        });
        await render('stores');
        container.querySelector('[name="pin"]').value = '346901';
        await act(async () => button('Verificar código').click());
        await act(async () => button('Confirmar entrega').click());
        expect(container.textContent).toContain('Canje confirmado');
        expect(container.textContent).toContain(claim.id);
        expect(rpc.mock.calls.filter(([,a])=>a.p_action === 'confirm')).toHaveLength(1);
        expect(button('Reintentar confirmación')).toBeUndefined();
    });
    it('keeps the same reference when receipt recovery finds no confirmation', async () => {
        const claim = {id:'pending-ref',title:'Lavado',price:1000,saving:200,vehicle:'standard',kind:'wash',pin_until:'2026-12-18T14:35:00Z',proof:'nonce'};
        rpc.mockImplementation((fn, {p_action}) => {
            if (fn === 'higo_club_receipts') return result({receipts:[]});
            if (p_action === 'stores') return result({stores:[{id:'store',shop:'Centro',municipality:'Brión'}]});
            if (p_action === 'check') return result(claim);
            if (p_action === 'confirm') return Promise.reject(new Error('Network lost'));
        });
        await render('stores');
        container.querySelector('[name="pin"]').value = '346901';
        await act(async () => button('Verificar código').click());
        await act(async () => button('Confirmar entrega').click());
        expect(container.textContent).toContain('No vuelvas a cobrar');
        expect(container.textContent).toContain('pending-ref');
        expect(button('Consultar estado del canje')).toBeDefined();
        expect(button('Reintentar confirmación')).toBeDefined();
        expect(rpc.mock.calls.filter(([,a])=>a.p_action === 'confirm')).toHaveLength(1);
    });
    it('loads only authorized venue history and displays the cash amount', async () => {
        rpc.mockImplementation((fn) => fn === 'higo_club_receipts'
            ? result({receipts:[{id:'receipt-1',title:'Lavado',shop:'Centro',municipality:'Brión',vehicle:'moto',kind:'wash',price:500,saving:100,confirmed:true,redeemed_at:'2026-12-18T14:31:00Z'}]})
            : result({stores:[{id:'store',shop:'Centro',municipality:'Brión'}]}));
        await render('stores');
        await act(async () => button('Consultar historial').click());
        expect(rpc).toHaveBeenLastCalledWith('higo_club_receipts',{p_venue:'store',p_reference:null});
        expect(container.textContent).toContain('Cobrado en caja $4,00');
        expect(container.textContent).toContain('receipt-1');
    });
    it('timeouts do not leave the club blocked indefinitely', async () => {
        rpc.mockImplementation(() => new Promise(() => {}));
        await render('catalog');
        expect(button('Consultando').disabled).toBe(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
        expect(container.textContent).toContain('El servidor no respondió a tiempo');
        expect(button('Actualizar').disabled).toBe(false);
    });
    it('blocks operators without assignments', async () => {
        rpc.mockResolvedValue({data:{stores:[]}});
        await render('stores');
        expect(container.textContent).toContain('Sin sede asignada');
        expect(container.querySelector('form')).toBeNull();
    });
    it('keeps unreported operating costs separate from a zero subsidy', async () => {
        rpc.mockResolvedValue({data:{today:'2026-12-18',venues:[],offers:[],ceiling:0,spent:0,held:0,
            cities:[{id:1,name:'Brión',active:true,state:'Miranda',cost:null,subsidy:0,merchant:100,count:1,tickets:0}]}});
        await render('admin');
        await act(async () => button('Costos').click());
        expect(container.textContent).toContain('Operación sin cargar');
        expect(container.textContent).toContain('Costo parcial $0,00');
        expect(container.textContent).toContain('Aporte del comercio $1,00');
    });
});
