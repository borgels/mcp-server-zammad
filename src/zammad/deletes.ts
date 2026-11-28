import { ZammadHttpError } from '../errors.js';
import type { ZammadClient } from './client.js';
import { pathSegment } from './path.js';

/**
 * Deletes of what has no history in Zammad. Each reads the record first and
 * deletes only when every check is proven: a field that is left out is not a
 * no, so a missing field refuses and nothing is sent. After the delete the
 * record is read again, and the answer says what happened: `deleted: true`
 * only when Zammad no longer has it, otherwise `deleted: 'unknown'` with a
 * fixed note.
 *
 * Not deleted here, because it is history: internal notes and other articles
 * on a ticket (a note is part of the ticket's record), tickets, and
 * organizations (Zammad's REST API has no documented way to prove that an
 * organization has no tickets).
 */

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The delete may or may not have been made; our own fixed note. */
export const DELETE_OUTCOME_UNKNOWN =
  'Zammad did not confirm the delete: the record could still be read afterwards, or the read failed. Look it up before trying again.';

function refused(reason: string): Error {
  return new Error(`Refused: ${reason} Nothing was deleted.`);
}

/**
 * Whether a read after the delete proves the record is gone: a 404, or an
 * answer `provesGone` accepts. Any other answer or error is not proof.
 */
async function goneAfterDelete(read: () => Promise<unknown>, provesGone: (answer: unknown) => boolean = () => false): Promise<boolean> {
  try {
    return provesGone(await read());
  } catch (error) {
    return error instanceof ZammadHttpError && error.status === 404;
  }
}

/**
 * Delete a customer who has never had a ticket. The user is read with
 * expand (role names) and must be: a customer only (roles given as exactly
 * ["Customer"]), in no organization (organization_id given as null and
 * organization_ids given empty), with Zammad's own ticket counters given as 0
 * (preferences.tickets_open and preferences.tickets_closed), and Zammad's
 * customer ticket list (GET /ticket_customer, the list the agent interface
 * shows beside a customer) given with no open and no closed ticket. Anything
 * else, or anything left out, refuses.
 *
 * Zammad itself refuses to delete a user with references, which covers what
 * the checks above cannot see (articles the user wrote or is the origin of,
 * chat sessions and any other record that points at the user).
 * UsersController#destroy calls model_references_check before it destroys
 * (zammad/zammad, app/controllers/users_controller.rb), which raises
 * Exceptions::UnprocessableContent ("Can't delete, object has references.",
 * HTTP 422) when Models.references finds any record with the user's id in
 * user_id, created_by_id, updated_by_id or out_of_office_replacement_id, or in
 * a model reflection (app/controllers/application_controller/renders_models.rb,
 * lib/models.rb; read at commit 2762cb2a815b49415818e96a3e7a6c822d329bfc).
 * A 422 to the DELETE is therefore a refusal: nothing was deleted.
 */
export async function deleteCustomer(client: ZammadClient, input: { userId: number }): Promise<unknown> {
  const id = pathSegment(input.userId);
  const user = await client.get<unknown>(`/users/${id}`, { expand: true });
  if (!isObject(user) || user.id !== input.userId) throw refused('Zammad did not give the user.');
  const roles = user.roles;
  if (!Array.isArray(roles) || roles.length !== 1 || roles[0] !== 'Customer') {
    throw refused('only a user whose only role is Customer is deleted here; agents and administrators are not.');
  }
  if (user.organization_id !== null || !Array.isArray(user.organization_ids) || user.organization_ids.length > 0) {
    throw refused('the user is in an organization, or Zammad did not say; a membership is history.');
  }
  const preferences = user.preferences;
  if (!isObject(preferences) || preferences.tickets_open !== 0 || preferences.tickets_closed !== 0) {
    throw refused('Zammad counts tickets for the customer, or did not give the counts; a customer with tickets has history.');
  }
  const tickets = await client.get<unknown>('/ticket_customer', { customer_id: input.userId });
  if (
    !isObject(tickets) ||
    !Array.isArray(tickets.ticket_ids_open) ||
    !Array.isArray(tickets.ticket_ids_closed) ||
    tickets.ticket_ids_open.length > 0 ||
    tickets.ticket_ids_closed.length > 0
  ) {
    throw refused('the customer has tickets, or Zammad did not list them; a customer with tickets has history.');
  }
  try {
    await client.delete(`/users/${id}`);
  } catch (error) {
    if (error instanceof ZammadHttpError && error.status === 422) {
      throw refused('Zammad refused the delete because other records refer to the user (articles, chats or the like); they are history.');
    }
    throw error;
  }
  const gone = await goneAfterDelete(() => client.get(`/users/${id}`));
  return gone ? { deleted: true, userId: input.userId } : { deleted: 'unknown', userId: input.userId, note: DELETE_OUTCOME_UNKNOWN };
}

/**
 * Delete the shared draft of a ticket: a reply or note colleagues prepared
 * together and never sent (Zammad's shared drafts, GET and DELETE
 * /tickets/{id}/shared_draft). It must exist (shared_draft_id given as a
 * number). A draft has had no effect outside Zammad: sending it makes an
 * article, and the draft is gone then.
 */
export async function deleteTicketDraft(client: ZammadClient, input: { ticketId: number }): Promise<unknown> {
  const path = `/tickets/${pathSegment(input.ticketId)}/shared_draft`;
  const draft = await client.get<unknown>(path);
  const draftId = isObject(draft) ? draft.shared_draft_id : undefined;
  if (typeof draftId !== 'number' || !Number.isSafeInteger(draftId) || draftId <= 0) {
    throw refused('the ticket has no shared draft, or Zammad did not say.');
  }
  await client.delete(path);
  const gone = await goneAfterDelete(
    () => client.get(path),
    // Zammad answers a ticket without a draft with shared_draft_id null.
    answer => isObject(answer) && answer.shared_draft_id === null,
  );
  return gone
    ? { deleted: true, ticketId: input.ticketId }
    : { deleted: 'unknown', ticketId: input.ticketId, note: DELETE_OUTCOME_UNKNOWN };
}
