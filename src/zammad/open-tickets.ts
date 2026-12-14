import { z } from 'zod/v4';
import type { ZammadClient } from './client.js';
import { pathSegment } from './path.js';

/**
 * The open tickets at a glance (open_tickets_overview), in a fixed form (outputSchema): how many tickets are open in
 * total, how they split by state, group and priority, how many came in today, wait, have escalated or have no owner,
 * and the most pressing ones by name. No single Zammad request answers that, so the tool reads the open tickets the
 * token's user can see (sorted oldest first, up to MAX_OVERVIEW_PAGES pages of OVERVIEW_PAGE_SIZE) and counts across
 * every page. Nothing is kept between calls.
 *
 * Open means a ticket state whose type is new, open, pending reminder or pending action (GET /ticket_states).
 * A customer is given by name only, never by email or login.
 */

/** Zammad's open state types, as the overview names them. */
export const OPEN_STATE_TYPES = ['new', 'open', 'pending_reminder', 'pending_action'] as const;
export type OpenStateType = (typeof OPEN_STATE_TYPES)[number];

/** Why an overview may have missed tickets. */
export const INCOMPLETE_REASONS = ['too_many_tickets', 'search_not_filtered', 'changed_while_reading'] as const;
type IncompleteReason = (typeof INCOMPLETE_REASONS)[number];

/** Tickets per page: Zammad's search allows 200 at most. */
export const OVERVIEW_PAGE_SIZE = 200;
/** Pages one overview reads at most (2,000 tickets). */
export const MAX_OVERVIEW_PAGES = 10;
const DEFAULT_ROWS = 5;
export const MAX_ROWS = 25;

const STATE_TYPE_OF: Readonly<Record<string, OpenStateType>> = {
  new: 'new',
  open: 'open',
  'pending reminder': 'pending_reminder',
  'pending action': 'pending_action',
};
/** The state types that are not open; any other type name is unknown and refuses the overview. */
const CLOSED_STATE_TYPES: ReadonlySet<string> = new Set(['closed', 'merged', 'removed']);
/** Zammad's "-" user: a ticket owned by it has no owner. */
const NOBODY = 1;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- form

const count = z.number().int().min(0);
const time = z.string().describe('ISO 8601 date-time with offset.');
const nullableTime = time.nullable();
const stateType = z.enum(OPEN_STATE_TYPES);

const rowShape = z.strictObject({
  ticketId: z.number().int().positive(),
  number: z.string().describe("Zammad's ticket number, as shown to people."),
  title: z.string().nullable(),
  state: z.string().nullable().describe("The state's name in Zammad."),
  stateType,
  group: z.string().nullable(),
  priority: z.string().nullable().describe("The priority's name in Zammad."),
  priorityId: z.number().int().nullable(),
  customer: z.string().nullable().describe("The customer's name (first and last name), never an email."),
  organization: z.string().nullable(),
  createdAt: nullableTime,
  updatedAt: nullableTime,
  escalationAt: nullableTime.describe('When the ticket escalates (or escalated) under its SLA; null without one.'),
  pendingTime: nullableTime.describe('The reminder or pending time of a pending ticket; null otherwise.'),
  escalated: z.boolean().describe('escalationAt is at or before asOf.'),
  ageDays: count.nullable().describe('Whole days since createdAt.'),
});

/** The fixed form of open_tickets_overview's answer. */
export const openTicketsOverviewOutputShape = {
  asOf: time.describe('When the overview was made.'),
  timeZone: z.string().describe('IANA time zone that "today" is counted in.'),
  period: z
    .strictObject({ from: time, to: time })
    .describe('The day newToday counts: from the start of today in timeZone to asOf.'),
  complete: z.boolean().describe('False when not every open ticket could be read; the counts then cover `counted`.'),
  incompleteReason: z.enum(INCOMPLETE_REASONS).nullable(),
  openTotal: count.describe('Open tickets in total, as Zammad counts them (or as read, when Zammad gives no count).'),
  counted: count.describe('Open tickets read and counted below.'),
  newToday: count.describe('Created today (period).'),
  pending: count.describe('In a pending state (reminder or action).'),
  pendingReminderDue: count.describe('Pending reminder whose time has come.'),
  escalated: count.describe('Escalated under their SLA (escalationAt at or before asOf).'),
  unassigned: count.describe('No owner.'),
  byStateType: z.array(z.strictObject({ stateType, count })),
  byState: z.array(z.strictObject({ state: z.string().nullable(), stateType, count })),
  byGroup: z.array(z.strictObject({ group: z.string().nullable(), count })),
  byPriority: z.array(z.strictObject({ priority: z.string().nullable(), priorityId: z.number().int().nullable(), count })),
  rowsTotal: count.describe('Tickets the rows are chosen from (openTotal); rowsTotal minus rows is how many more there are.'),
  rows: z
    .array(rowShape)
    .describe('The most pressing first: escalated tickets by escalationAt, then the oldest by createdAt.'),
};
export const openTicketsOverviewOutputSchema = z.strictObject(openTicketsOverviewOutputShape);
export type OpenTicketsOverview = z.infer<typeof openTicketsOverviewOutputSchema>;
type Row = z.infer<typeof rowShape>;

// ---------------------------------------------------------------- time

export function checkedTimeZone(timeZone: string | undefined): string {
  const zone = timeZone?.trim() || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    throw new Error('timeZone must be an IANA time zone such as Europe/Copenhagen or UTC.');
  }
  return zone;
}

/** The zone's offset from UTC at `instant`, in milliseconds. */
const FORMATS = new Map<string, Intl.DateTimeFormat>();

function zoneOffset(instant: number, timeZone: string): number {
  let format = FORMATS.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    // Time zones are a short, fixed list; formats only, never an answer.
    if (FORMATS.size < 500) FORMATS.set(timeZone, format);
  }
  const parts = Object.fromEntries(
    format
      .formatToParts(new Date(instant))
      .map(part => [part.type, part.value]),
  );
  const local = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return local - Math.floor(instant / 1000) * 1000;
}

/** The start of the day `instant` falls on, in `timeZone`: the first instant whose local date is that day. */
export function startOfDay(instant: number, timeZone: string): number {
  const localDay = (at: number) => Math.floor((at + zoneOffset(at, timeZone)) / DAY_MS);
  const day = localDay(instant);
  // The earliest of the last two days' quarter hours that is on the day (a zone can roll back over midnight, so the
  // local date is not always rising), then halving from the quarter hour before it, to the millisecond. Exact also where
  // a zone skips or repeats midnight, or changes its offset by an odd amount.
  const QUARTER = 900_000;
  let on = instant;
  for (let at = instant - 2 * DAY_MS; at < instant; at += QUARTER) {
    if (localDay(at) === day) {
      on = at;
      break;
    }
  }
  let before = on - QUARTER;
  while (on - before > 1) {
    const middle = before + Math.floor((on - before) / 2);
    if (localDay(middle) === day) on = middle;
    else before = middle;
  }
  return on;
}

function timeOf(value: unknown): number | null {
  if (typeof value !== 'string' || value === '') return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

// ---------------------------------------------------------------- reading

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
const idOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;

/** The open states: id → name and type. A state type the overview does not know refuses it. */
async function openStates(client: ZammadClient): Promise<Map<number, { name: string | null; type: OpenStateType }>> {
  const states = await client.get<unknown>('/ticket_states', { expand: true });
  if (!Array.isArray(states)) throw new Error('Zammad did not answer with a list of ticket states.');
  const open = new Map<number, { name: string | null; type: OpenStateType }>();
  for (const state of states) {
    const id = isObject(state) ? idOrNull(state.id) : null;
    const type = isObject(state) && typeof state.state_type === 'string' ? state.state_type : undefined;
    if (id === null || type === undefined) throw new Error('Zammad did not say which ticket states are open.');
    if (CLOSED_STATE_TYPES.has(type)) continue;
    const known = STATE_TYPE_OF[type];
    if (!known) throw new Error('Zammad has a ticket state type the overview does not know; nothing was counted.');
    open.set(id, { name: textOrNull((state as Json).name), type: known });
  }
  return open;
}

/** One page of the search: its tickets, and Zammad's total when it gives one (Zammad 6.4 and later). */
function pageOf(answer: unknown): { tickets: unknown[]; total: number | null } {
  if (Array.isArray(answer)) return { tickets: answer, total: null };
  if (isObject(answer) && Array.isArray(answer.records)) {
    const total = answer.total_count;
    return {
      tickets: answer.records,
      total: typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 ? total : null,
    };
  }
  throw new Error('Zammad answered the ticket search in a form the overview does not know.');
}

interface OpenTicket {
  id: number;
  number: string;
  title: string | null;
  state: string | null;
  stateType: OpenStateType;
  group: string | null;
  priority: string | null;
  priorityId: number | null;
  customerId: number | null;
  organization: string | null;
  ownerId: number | null;
  createdAt: number | null;
  updatedAt: number | null;
  escalationAt: number | null;
  pendingTime: number | null;
}

export interface OpenTicketsOverviewInput {
  timeZone?: string;
  limit?: number;
}

export async function openTicketsOverview(
  client: ZammadClient,
  input: OpenTicketsOverviewInput = {},
  now: number = Date.now(),
): Promise<OpenTicketsOverview> {
  const timeZone = checkedTimeZone(input.timeZone);
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_ROWS, 1), MAX_ROWS);
  const states = await openStates(client);

  const tickets = new Map<number, OpenTicket>();
  let total: number | null = null;
  let reason: IncompleteReason | null = null;
  if (states.size > 0) {
    const stateIds = [...states.keys()].sort((a, b) => a - b);
    for (let page = 1; ; page += 1) {
      const answer = pageOf(
        await client.get<unknown>('/tickets/search', {
          'condition[ticket.state_id][operator]': 'is',
          'condition[ticket.state_id][value][]': stateIds,
          expand: true,
          with_total_count: true,
          // id as the second key: tickets created in the same second keep their order between pages (#62 review).
          'sort_by[]': ['created_at', 'id'],
          'order_by[]': ['asc', 'asc'],
          page,
          per_page: OVERVIEW_PAGE_SIZE,
        }),
      );
      if (answer.total !== null) {
        // Pages are read by offset: when the count changes between pages, tickets may have been skipped or read twice.
        if (total !== null && answer.total !== total) reason ??= 'changed_while_reading';
        total = answer.total;
      }
      for (const raw of answer.tickets) {
        const id = isObject(raw) ? idOrNull(raw.id) : null;
        if (id === null) continue;
        const state = states.get(idOrNull((raw as Json).state_id) ?? 0);
        // A ticket in a state that is not open: Zammad did not apply the filter. It is not counted.
        if (!state) {
          reason = 'search_not_filtered';
          continue;
        }
        const ticket = raw as Json;
        tickets.set(id, {
          id,
          number: typeof ticket.number === 'string' || typeof ticket.number === 'number' ? String(ticket.number) : String(id),
          title: textOrNull(ticket.title),
          state: textOrNull(ticket.state) ?? state.name,
          stateType: state.type,
          group: textOrNull(ticket.group),
          priority: textOrNull(ticket.priority),
          priorityId: idOrNull(ticket.priority_id),
          customerId: idOrNull(ticket.customer_id),
          organization: textOrNull(ticket.organization),
          ownerId: idOrNull(ticket.owner_id),
          createdAt: timeOf(ticket.created_at),
          updatedAt: timeOf(ticket.updated_at),
          escalationAt: timeOf(ticket.escalation_at),
          pendingTime: timeOf(ticket.pending_time),
        });
      }
      const lastPage = answer.tickets.length < OVERVIEW_PAGE_SIZE || (total !== null && page * OVERVIEW_PAGE_SIZE >= total);
      if (lastPage) break;
      if (page >= MAX_OVERVIEW_PAGES) {
        reason ??= 'too_many_tickets';
        break;
      }
    }
  }

  const counted = tickets.size;
  // Zammad's count includes what changed state while the pages were read; a count below what was read is not trusted.
  const openTotal = total !== null && reason !== 'search_not_filtered' ? Math.max(total, counted) : counted;
  if (reason === null && openTotal > counted) reason = 'too_many_tickets';
  const all = [...tickets.values()];
  const todayStart = startOfDay(now, timeZone);

  const rows = mostPressing(all, now).slice(0, limit);
  const names = await customerNames(client, rows.map(ticket => ticket.customerId));

  return {
    asOf: new Date(now).toISOString(),
    timeZone,
    period: { from: new Date(todayStart).toISOString(), to: new Date(now).toISOString() },
    complete: reason === null,
    incompleteReason: reason,
    openTotal,
    counted,
    newToday: all.filter(ticket => ticket.createdAt !== null && ticket.createdAt >= todayStart && ticket.createdAt <= now).length,
    pending: all.filter(ticket => ticket.stateType === 'pending_reminder' || ticket.stateType === 'pending_action').length,
    pendingReminderDue: all.filter(
      ticket => ticket.stateType === 'pending_reminder' && ticket.pendingTime !== null && ticket.pendingTime <= now,
    ).length,
    escalated: all.filter(ticket => isEscalated(ticket, now)).length,
    unassigned: all.filter(ticket => ticket.ownerId === null || ticket.ownerId === NOBODY).length,
    byStateType: OPEN_STATE_TYPES.map(type => ({ stateType: type, count: all.filter(ticket => ticket.stateType === type).length }))
      .filter(entry => entry.count > 0)
      .sort((a, b) => b.count - a.count),
    byState: countBy(all, ticket => `${ticket.stateType}\u0000${ticket.state ?? ''}`).map(([, group]) => ({
      state: group[0]!.state,
      stateType: group[0]!.stateType,
      count: group.length,
    })),
    byGroup: countBy(all, ticket => ticket.group ?? '').map(([, group]) => ({ group: group[0]!.group, count: group.length })),
    byPriority: countBy(all, ticket => `${ticket.priorityId ?? ''}\u0000${ticket.priority ?? ''}`).map(([, group]) => ({
      priority: group[0]!.priority,
      priorityId: group[0]!.priorityId,
      count: group.length,
    })),
    rowsTotal: openTotal,
    rows: rows.map((ticket): Row => ({
      ticketId: ticket.id,
      number: ticket.number,
      title: ticket.title,
      state: ticket.state,
      stateType: ticket.stateType,
      group: ticket.group,
      priority: ticket.priority,
      priorityId: ticket.priorityId,
      customer: ticket.customerId === null ? null : (names.get(ticket.customerId) ?? null),
      organization: ticket.organization,
      createdAt: ticket.createdAt === null ? null : new Date(ticket.createdAt).toISOString(),
      updatedAt: ticket.updatedAt === null ? null : new Date(ticket.updatedAt).toISOString(),
      escalationAt: ticket.escalationAt === null ? null : new Date(ticket.escalationAt).toISOString(),
      pendingTime: ticket.pendingTime === null ? null : new Date(ticket.pendingTime).toISOString(),
      escalated: isEscalated(ticket, now),
      ageDays: ticket.createdAt === null ? null : Math.max(0, Math.floor((now - ticket.createdAt) / DAY_MS)),
    })),
  };
}

function isEscalated(ticket: OpenTicket, now: number): boolean {
  return ticket.escalationAt !== null && ticket.escalationAt <= now;
}

/** Escalated tickets first, earliest escalation first; then the rest, oldest first; ties by ticket id. */
function mostPressing(tickets: OpenTicket[], now: number): OpenTicket[] {
  const key = (ticket: OpenTicket): [number, number] =>
    isEscalated(ticket, now) ? [0, ticket.escalationAt!] : [1, ticket.createdAt ?? Number.MAX_SAFE_INTEGER];
  return [...tickets].sort((a, b) => {
    const [ka, kb] = [key(a), key(b)];
    return ka[0] - kb[0] || ka[1] - kb[1] || a.id - b.id;
  });
}

/** Groups by key, largest first, then by key. */
function countBy(tickets: OpenTicket[], keyOf: (ticket: OpenTicket) => string): Array<[string, OpenTicket[]]> {
  const groups = new Map<string, OpenTicket[]>();
  for (const ticket of tickets) {
    const key = keyOf(ticket);
    groups.set(key, [...(groups.get(key) ?? []), ticket]);
  }
  return [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

/** The customers' names (first and last name), read one by one; a user that cannot be read has no name. */
async function customerNames(client: ZammadClient, ids: Array<number | null>): Promise<Map<number, string | null>> {
  const unique = [...new Set(ids.filter((id): id is number => id !== null && id !== NOBODY))];
  const names = new Map<number, string | null>();
  await Promise.all(
    unique.map(async id => {
      try {
        const user = await client.get<unknown>(`/users/${pathSegment(id)}`);
        if (!isObject(user)) return;
        const name = [user.firstname, user.lastname]
          .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
          .map(part => part.trim())
          .join(' ');
        // A name that holds an email (Zammad fills names from the address for some new customers) is not given.
        names.set(id, name === '' || name.includes('@') ? null : name);
      } catch {
        names.set(id, null);
      }
    }),
  );
  return names;
}
