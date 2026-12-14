// open_tickets_overview: the open tickets at a glance, in a fixed form (outputSchema), counted across every page.
// All data is made up.
import { Ajv } from 'ajv';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createZammadGateway, OUTPUT_NOT_IN_FORM_NOTE, zammadToolCatalog, type GatewayJsonObject } from '../src/gateway.js';
import { admitsKey } from '../src/key-admission.js';
import { formToolResult } from '../src/tools/zammad.js';
import { ZammadClient } from '../src/zammad/client.js';
import {
  MAX_OVERVIEW_PAGES,
  OVERVIEW_PAGE_SIZE,
  openTicketsOverview,
  openTicketsOverviewOutputSchema,
  startOfDay,
} from '../src/zammad/open-tickets.js';

const TOKEN = 'qqqqwwwwzzzzxxxx1';
const BASE = 'https://helpdesk.example.com';
const resolveHost = vi.fn(async () => ['93.184.216.34']); // A public unicast test address, never contacted. hygiene:allow
const NOW = Date.parse('2026-12-14T10:00:00Z');

/** Zammad's default states, and a custom pending state. */
const STATES = [
  { id: 1, name: 'new', state_type: 'new', active: true },
  { id: 2, name: 'open', state_type: 'open', active: true },
  { id: 3, name: 'pending reminder', state_type: 'pending reminder', active: true },
  { id: 4, name: 'closed', state_type: 'closed', active: true },
  { id: 5, name: 'merged', state_type: 'merged', active: true },
  { id: 6, name: 'pending close', state_type: 'pending action', active: true },
  { id: 7, name: 'removed', state_type: 'removed', active: false },
  { id: 8, name: 'venter på kunde', state_type: 'pending action', active: true },
];

function ticket(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    number: String(31000 + id),
    title: `Sag ${id}`,
    state_id: 2,
    state: 'open',
    group: 'Support',
    priority: '2 normal',
    priority_id: 2,
    customer_id: 50,
    organization: null,
    owner_id: 1,
    created_at: '2026-12-01T08:00:00.000Z',
    updated_at: '2026-12-10T08:00:00.000Z',
    escalation_at: null,
    pending_time: null,
    ...extra,
  };
}

/** Six open tickets as Zammad answers the search with expand=true. */
const TICKETS = [
  ticket(1, { title: 'Printer på 2. sal', created_at: '2026-11-02T09:00:00.000Z', customer_id: 51, organization: 'Demobyg ApS' }),
  ticket(2, { title: 'VPN afbryder', priority: '3 high', priority_id: 3, escalation_at: '2026-12-13T12:00:00.000Z', group: 'IT', customer_id: 52 }),
  ticket(3, { state_id: 1, state: 'new', created_at: '2026-12-14T07:30:00.000Z', owner_id: 1 }),
  ticket(4, { state_id: 3, state: 'pending reminder', pending_time: '2026-12-14T08:00:00.000Z', owner_id: 9 }),
  ticket(5, { state_id: 8, state: 'venter på kunde', owner_id: 9, escalation_at: '2026-12-20T12:00:00.000Z' }),
  ticket(6, { state_id: 1, state: 'new', created_at: '2026-12-13T22:30:00.000Z', group: 'IT', escalation_at: '2026-12-14T09:00:00.000Z', customer_id: 1 }),
];

const USERS: Record<string, unknown> = {
  '50': { id: 50, firstname: 'Mette', lastname: 'Hansen', email: 'mette@demobyg.example', login: 'mette@demobyg.example' },
  '51': { id: 51, firstname: 'Jens', lastname: '', email: 'jens@demobyg.example' },
  '52': { id: 52, firstname: '', lastname: '', email: 'it@demobyg.example' },
  '53': { id: 53, firstname: 'kunde@demobyg.example', lastname: '', email: 'kunde@demobyg.example' },
};

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

interface Fake {
  tickets?: unknown[];
  /** The total Zammad gives; null for a Zammad that answers with a plain list (before 6.4). */
  total?: number | null;
  states?: unknown;
}

function fakeZammad({ tickets = TICKETS, total = tickets.length, states = STATES }: Fake = {}) {
  return vi.fn<typeof fetch>(async url => {
    const address = new URL(String(url));
    const path = address.pathname;
    if (path === '/api/v1/ticket_states') return json(states);
    if (path === '/api/v1/tickets/search') {
      const page = Number(address.searchParams.get('page'));
      const size = Number(address.searchParams.get('per_page'));
      const records = tickets.slice((page - 1) * size, page * size);
      return json(total === null ? records : { records, total_count: total });
    }
    const user = /^\/api\/v1\/users\/(\d+)$/.exec(path);
    if (user) return USERS[user[1]!] ? json(USERS[user[1]!]) : json({ error: 'not found' }, 404);
    return json({ error: 'unexpected' }, 500);
  });
}

function client(fetchImpl: typeof fetch) {
  return new ZammadClient({ apiToken: TOKEN, baseUrl: BASE, credentialEnv: {}, fetchImpl, timeoutMs: 1000 });
}

const outputSchema = () => zammadToolCatalog.find(tool => tool.name === 'open_tickets_overview')!.outputSchema!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('open_tickets_overview in the catalog', () => {
  it('is a read tool with a strict object form; no other tool has a form', () => {
    const entry = zammadToolCatalog.find(tool => tool.name === 'open_tickets_overview')!;
    expect(entry.riskLevel).toBe('read');
    expect(entry.enabledByDefault).toBe(true);
    expect(entry.outputSchema?.type).toBe('object');
    expect(entry.outputSchema?.additionalProperties).toBe(false);
    expect(Object.isFrozen(entry.outputSchema)).toBe(true);
    expect(Object.keys((entry.outputSchema?.properties ?? {}) as object)).toEqual([
      'asOf', 'timeZone', 'period', 'complete', 'incompleteReason', 'openTotal', 'counted', 'newToday', 'pending',
      'pendingReminderDue', 'escalated', 'unassigned', 'byStateType', 'byState', 'byGroup', 'byPriority', 'rowsTotal', 'rows',
    ]);
    expect(zammadToolCatalog.filter(tool => tool.outputSchema).map(tool => tool.name)).toEqual(['open_tickets_overview']);
    expect(Object.keys((entry.inputSchema.properties ?? {}) as object)).toEqual(['timeZone', 'limit']);
  });
});

describe('open_tickets_overview', () => {
  it('counts every open ticket and lists the most pressing first', async () => {
    const fetchImpl = fakeZammad();
    const result = await openTicketsOverview(client(fetchImpl), { timeZone: 'Europe/Copenhagen' }, NOW);
    expect(openTicketsOverviewOutputSchema.safeParse(result).success).toBe(true);
    expect(result).toMatchObject({
      asOf: '2026-12-14T10:00:00.000Z',
      timeZone: 'Europe/Copenhagen',
      // Midnight in Copenhagen (UTC+1 in December).
      period: { from: '2026-12-13T23:00:00.000Z', to: '2026-12-14T10:00:00.000Z' },
      complete: true,
      incompleteReason: null,
      openTotal: 6,
      counted: 6,
      // Ticket 3 (07:30 UTC); ticket 6 at 22:30 UTC on the 13th is 23:30 the day before in Copenhagen.
      newToday: 1,
      pending: 2,
      pendingReminderDue: 1,
      escalated: 2,
      unassigned: 4,
      rowsTotal: 6,
    });
    expect(result.byStateType).toEqual([
      { stateType: 'new', count: 2 },
      { stateType: 'open', count: 2 },
      { stateType: 'pending_reminder', count: 1 },
      { stateType: 'pending_action', count: 1 },
    ]);
    expect(result.byState).toEqual([
      { state: 'new', stateType: 'new', count: 2 },
      { state: 'open', stateType: 'open', count: 2 },
      { state: 'venter på kunde', stateType: 'pending_action', count: 1 },
      { state: 'pending reminder', stateType: 'pending_reminder', count: 1 },
    ]);
    expect(result.byGroup).toEqual([
      { group: 'Support', count: 4 },
      { group: 'IT', count: 2 },
    ]);
    expect(result.byPriority).toEqual([
      { priority: '2 normal', priorityId: 2, count: 5 },
      { priority: '3 high', priorityId: 3, count: 1 },
    ]);
    // Escalated first by escalation time (2, then 6), then the oldest (1, then 4 and 5 by id at equal age; 3 came today).
    expect(result.rows.map(row => row.ticketId)).toEqual([2, 6, 1, 4, 5]);
    expect(result.rows[0]).toEqual({
      ticketId: 2,
      number: '31002',
      title: 'VPN afbryder',
      state: 'open',
      stateType: 'open',
      group: 'IT',
      priority: '3 high',
      priorityId: 3,
      customer: null,
      organization: null,
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-10T08:00:00.000Z',
      escalationAt: '2026-12-13T12:00:00.000Z',
      pendingTime: null,
      escalated: true,
      ageDays: 13,
    });
    // Names only: the "-" user (1) is not read, a user without a name has none, an email is never given.
    expect(result.rows.map(row => row.customer)).toEqual([null, null, 'Jens', 'Mette Hansen', 'Mette Hansen']);
    expect(JSON.stringify(result)).not.toMatch(/@/);
    const users = fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname).filter(path => path.startsWith('/api/v1/users/'));
    expect(users.sort()).toEqual(['/api/v1/users/50', '/api/v1/users/51', '/api/v1/users/52']);
  });

  it('asks Zammad for the open states only, oldest first, 200 at a time', async () => {
    const fetchImpl = fakeZammad();
    await openTicketsOverview(client(fetchImpl), {}, NOW);
    const search = fetchImpl.mock.calls.map(([url]) => new URL(String(url))).find(url => url.pathname === '/api/v1/tickets/search')!;
    expect(search.searchParams.get('condition[ticket.state_id][operator]')).toBe('is');
    expect(search.searchParams.getAll('condition[ticket.state_id][value][]')).toEqual(['1', '2', '3', '6', '8']);
    expect(search.searchParams.getAll('sort_by[]')).toEqual(['created_at', 'id']);
    expect(search.searchParams.getAll('order_by[]')).toEqual(['asc', 'asc']);
    expect(search.searchParams.get('per_page')).toBe(String(OVERVIEW_PAGE_SIZE));
    expect(search.searchParams.get('expand')).toBe('true');
    expect(search.searchParams.get('with_total_count')).toBe('true');
    expect(search.searchParams.has('query')).toBe(false);
  });

  it('reads every page and counts across them', async () => {
    const many = Array.from({ length: 450 }, (_, index) => ticket(index + 1));
    const fetchImpl = fakeZammad({ tickets: many });
    const result = await openTicketsOverview(client(fetchImpl), { limit: 3 }, NOW);
    expect(result).toMatchObject({ complete: true, openTotal: 450, counted: 450, rowsTotal: 450, unassigned: 450 });
    expect(result.rows.map(row => row.ticketId)).toEqual([1, 2, 3]);
    const pages = fetchImpl.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter(url => url.pathname === '/api/v1/tickets/search')
      .map(url => url.searchParams.get('page'));
    expect(pages).toEqual(['1', '2', '3']);
  });

  it('reads a Zammad that answers with a plain list (no total) to the short page', async () => {
    const many = Array.from({ length: 201 }, (_, index) => ticket(index + 1));
    const result = await openTicketsOverview(client(fakeZammad({ tickets: many, total: null })), {}, NOW);
    expect(result).toMatchObject({ complete: true, incompleteReason: null, openTotal: 201, counted: 201 });
  });

  it('says it is not complete when there are more open tickets than it reads, with Zammad\'s total', async () => {
    const many = Array.from({ length: OVERVIEW_PAGE_SIZE * MAX_OVERVIEW_PAGES + 50 }, (_, index) => ticket(index + 1));
    const fetchImpl = fakeZammad({ tickets: many });
    const result = await openTicketsOverview(client(fetchImpl), {}, NOW);
    expect(result).toMatchObject({
      complete: false,
      incompleteReason: 'too_many_tickets',
      openTotal: 2050,
      counted: 2000,
      rowsTotal: 2050,
    });
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes('/tickets/search'))).toHaveLength(MAX_OVERVIEW_PAGES);
  });

  it('says it is not complete, and counts no closed ticket, when Zammad did not apply the filter', async () => {
    const result = await openTicketsOverview(
      client(fakeZammad({ tickets: [...TICKETS, ticket(7, { state_id: 4, state: 'closed' })] })),
      {},
      NOW,
    );
    expect(result).toMatchObject({ complete: false, incompleteReason: 'search_not_filtered', openTotal: 6, counted: 6 });
  });

  it('gives no name that holds an email', async () => {
    const result = await openTicketsOverview(client(fakeZammad({ tickets: [ticket(1, { customer_id: 53 })] })), {}, NOW);
    expect(result.rows[0]!.customer).toBeNull();
    expect(JSON.stringify(result)).not.toMatch(/@/);
  });

  it('says it is not complete when the count changes between pages', async () => {
    const many = Array.from({ length: 350 }, (_, index) => ticket(index + 1));
    let calls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async url => {
      const address = new URL(String(url));
      if (address.pathname === '/api/v1/ticket_states') return json(STATES);
      if (address.pathname === '/api/v1/tickets/search') {
        calls += 1;
        const page = Number(address.searchParams.get('page'));
        // 450 open when page 1 is read; 100 of the oldest closed before page 2.
        return json({ records: many.slice((page - 1) * 200 + (page > 1 ? -100 : 0), page * 200 - (page > 1 ? 100 : 0)), total_count: page === 1 ? 450 : 350 });
      }
      return json({ error: 'not found' }, 404);
    });
    const result = await openTicketsOverview(client(fetchImpl), {}, NOW);
    expect(calls).toBeGreaterThan(1);
    expect(result).toMatchObject({ complete: false, incompleteReason: 'changed_while_reading' });
  });

  it('gives nulls for what Zammad did not give, and still fits the form', async () => {
    const bare = [{ id: 9, state_id: 2 }];
    const result = await openTicketsOverview(client(fakeZammad({ tickets: bare })), {}, NOW);
    expect(openTicketsOverviewOutputSchema.safeParse(result).success).toBe(true);
    expect(result.rows[0]).toEqual({
      ticketId: 9,
      number: '9',
      title: null,
      state: 'open',
      stateType: 'open',
      group: null,
      priority: null,
      priorityId: null,
      customer: null,
      organization: null,
      createdAt: null,
      updatedAt: null,
      escalationAt: null,
      pendingTime: null,
      escalated: false,
      ageDays: null,
    });
    expect(result.byGroup).toEqual([{ group: null, count: 1 }]);
    expect(result.unassigned).toBe(1);
  });

  it('answers with zero and no rows when nothing is open', async () => {
    const result = await openTicketsOverview(client(fakeZammad({ tickets: [] })), {}, NOW);
    expect(result).toMatchObject({ complete: true, openTotal: 0, counted: 0, rows: [], byGroup: [], byStateType: [] });
  });

  it('refuses a state list it cannot read and an unknown time zone, without counting', async () => {
    await expect(openTicketsOverview(client(fakeZammad({ states: [{ id: 2, name: 'open' }] })), {}, NOW)).rejects.toThrow(
      /which ticket states are open/,
    );
    await expect(
      openTicketsOverview(client(fakeZammad({ states: [{ id: 2, name: 'x', state_type: 'something new' }] })), {}, NOW),
    ).rejects.toThrow(/does not know/);
    await expect(openTicketsOverview(client(fakeZammad()), { timeZone: 'Mars/Olympus' }, NOW)).rejects.toThrow(/IANA/);
  });

  it('finds the start of the day across daylight saving', () => {
    expect(new Date(startOfDay(Date.parse('2026-07-01T10:00:00Z'), 'Europe/Copenhagen')).toISOString()).toBe('2026-06-30T22:00:00.000Z');
    expect(new Date(startOfDay(Date.parse('2026-03-29T10:00:00Z'), 'Europe/Copenhagen')).toISOString()).toBe('2026-03-28T23:00:00.000Z');
    expect(new Date(startOfDay(Date.parse('2026-12-14T23:30:00Z'), 'Europe/Copenhagen')).toISOString()).toBe('2026-12-14T23:00:00.000Z');
    expect(new Date(startOfDay(NOW, 'UTC')).toISOString()).toBe('2026-12-14T00:00:00.000Z');
    // Santiago skips midnight on 6 September 2026: the day starts at 01:00 local (04:00 UTC).
    expect(new Date(startOfDay(Date.parse('2026-09-06T15:00:00Z'), 'America/Santiago')).toISOString()).toBe('2026-09-06T04:00:00.000Z');
    // A day that starts at its first midnight before the clocks went back at 01:00, and an offset of minutes and seconds.
    expect(new Date(startOfDay(Date.parse('2021-10-29T12:00:00Z'), 'Asia/Amman')).toISOString()).toBe('2021-10-28T21:00:00.000Z');
    expect(new Date(startOfDay(Date.parse('1972-01-07T12:00:00Z'), 'Africa/Monrovia')).toISOString()).toBe('1972-01-07T00:44:30.000Z');
    // A zone that rolled back over midnight: the day began at its first midnight.
    expect(new Date(startOfDay(Date.parse('1988-10-30T12:00:00Z'), 'America/Goose_Bay')).toISOString()).toBe('1988-10-30T02:00:00.000Z');
  });
});

describe('open_tickets_overview through the gateway', () => {
  it('returns structuredContent that fits the catalog\'s JSON Schema, and the same data in the text', async () => {
    const gateway = createZammadGateway({ apiToken: TOKEN, baseUrl: BASE, fetchImpl: fakeZammad(), resolveHost });
    const result = await gateway.callTool('open_tickets_overview', { timeZone: 'Europe/Copenhagen' });
    expect(result.isError).toBeUndefined();
    const validate = new Ajv({ strict: true }).compile(outputSchema() as GatewayJsonObject);
    expect(validate(result.structuredContent), JSON.stringify(validate.errors)).toBe(true);
    const [summary, data] = result.content[0]!.text.split('\n\n');
    expect(summary).toBe('Zammad open tickets overview.');
    expect(JSON.parse(data!)).toEqual(result.structuredContent);
    expect((result.structuredContent as { openTotal: number }).openTotal).toBe(6);
  });

  it('gives an answer that does not fit the form as text only, without structuredContent', async () => {
    // A token that is a ticket id: redaction makes the id a text, so the answer no longer fits the form.
    const digits = '7391846205739184';
    expect(admitsKey(digits)).toBe(true);
    const gateway = createZammadGateway({
      apiToken: digits,
      baseUrl: BASE,
      fetchImpl: fakeZammad({ tickets: [ticket(Number(digits), { number: 'A-1' })] }),
      resolveHost,
    });
    const result = await gateway.callTool('open_tickets_overview', {});
    expect(result.structuredContent).toBeUndefined();
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(OUTPUT_NOT_IN_FORM_NOTE);
    expect(result.content[1]!.text).toMatch(/^Zammad open tickets overview\.\n\n\{/);
    expect(JSON.stringify(result)).not.toContain(digits);
  });

  it('is refused under a policy that disables it, like any read tool', async () => {
    const gateway = createZammadGateway({
      apiToken: TOKEN,
      baseUrl: BASE,
      fetchImpl: fakeZammad(),
      resolveHost,
      policy: { disabledTools: ['open_tickets_overview'] },
    });
    expect(gateway.tools.map(tool => tool.name)).not.toContain('open_tickets_overview');
    expect((await gateway.callTool('open_tickets_overview', {})).isError).toBe(true);
  });
});

describe('formToolResult (MCP server)', () => {
  it('gives structuredContent for an answer in form, and text only behind the note otherwise', async () => {
    const data = await openTicketsOverview(client(fakeZammad()), {}, NOW);
    const ok = formToolResult(openTicketsOverviewOutputSchema, data);
    expect(ok.structuredContent).toEqual(data);
    expect(JSON.parse(ok.content[0]!.text)).toEqual(data);
    const bad = formToolResult(openTicketsOverviewOutputSchema, { ...data, openTotal: -1 });
    expect(bad).not.toHaveProperty('structuredContent');
    expect(bad).toMatchObject({ isError: true, content: [{ text: OUTPUT_NOT_IN_FORM_NOTE }, {}] });
  });
});
