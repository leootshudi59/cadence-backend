/**
 * Cadencer connections: two ACCOUNTS become Cadencers when one asks and the
 * other accepts. These are the pure rules; nothing here reads a database.
 *
 * Being Cadencers grants nothing on its own: it never opens the other person's
 * traveler constraints, health, dietary, medication or documents.
 */

export type ConnectionStatus = "PENDING" | "ACCEPTED";

/** One stored connection, by ids only (no data about either person). */
export interface ConnectionPair {
  readonly addresseeId: string;
  readonly id: string;
  readonly requesterId: string;
  readonly status: ConnectionStatus;
}

export type ConnectionRequestDecision =
  /** The handle is the caller's own. */
  | { readonly kind: "self" }
  /** Nothing exists between the two yet: send a PENDING request. */
  | { readonly kind: "create" }
  /** The other person already asked: their request is accepted instead. */
  | { readonly kind: "accept"; readonly connectionId: string }
  | { readonly kind: "already_connected" }
  | { readonly kind: "already_sent" };

/**
 * What "ask `target` to connect" does, given the one row (if any) between the
 * two accounts. A pair has at most one row whoever asked, so the decision is
 * total: crossing requests become a connection, never two rows.
 *
 * @throws Error when `existing` is not a row between exactly these two accounts
 * (a programming error: the caller looked up the wrong pair).
 */
export function decideConnectionRequest(input: {
  readonly existing: ConnectionPair | null;
  readonly me: string;
  readonly target: string;
}): ConnectionRequestDecision {
  const { existing, me, target } = input;

  if (me === target) return { kind: "self" };
  if (existing === null) return { kind: "create" };

  const askedByMe =
    existing.requesterId === me && existing.addresseeId === target;
  const askedByThem =
    existing.requesterId === target && existing.addresseeId === me;
  if (!askedByMe && !askedByThem) {
    throw new Error("The connection is not between these two accounts");
  }

  if (existing.status === "ACCEPTED") return { kind: "already_connected" };
  if (askedByMe) return { kind: "already_sent" };

  return { kind: "accept", connectionId: existing.id };
}

/** One connection as the caller sees it: the OTHER person, by handle and name. */
export interface ConnectionPerson {
  readonly connectionId: string;
  readonly displayName: string;
  readonly handle: string;
}

/** What the database function returns for one of the caller's connections. */
export interface ConnectionListRow extends ConnectionPerson {
  /** True when the caller is the one who asked. */
  readonly isRequester: boolean;
  readonly status: ConnectionStatus;
}

export interface GroupedConnections {
  /** Accepted: the caller and this person are Cadencers. */
  readonly cadencers: readonly ConnectionPerson[];
  /** Pending, asked by the other person: the caller may accept or decline. */
  readonly incoming: readonly ConnectionPerson[];
  /** Pending, asked by the caller: the caller may cancel. */
  readonly outgoing: readonly ConnectionPerson[];
}

/**
 * Sorts the caller's connections into the three lists, keeping the order they
 * came in. Only the three fields of `ConnectionPerson` are kept, so nothing
 * else a row might carry can reach a response.
 */
export function groupConnections(
  rows: readonly ConnectionListRow[],
): GroupedConnections {
  const cadencers: ConnectionPerson[] = [];
  const incoming: ConnectionPerson[] = [];
  const outgoing: ConnectionPerson[] = [];

  for (const row of rows) {
    const person: ConnectionPerson = {
      connectionId: row.connectionId,
      displayName: row.displayName,
      handle: row.handle,
    };

    if (row.status === "ACCEPTED") cadencers.push(person);
    else if (row.isRequester) outgoing.push(person);
    else incoming.push(person);
  }

  return { cadencers, incoming, outgoing };
}
