import { describe, expect, it } from "vitest";
import {
  decideConnectionRequest,
  groupConnections,
  type ConnectionListRow,
  type ConnectionPair,
} from "./connection";

const ME = "10000000-0000-4000-8000-00000000000a";
const THEM = "10000000-0000-4000-8000-00000000000b";
const OTHER = "10000000-0000-4000-8000-00000000000c";
const ROW = "30000000-0000-4000-8000-000000000001";

const pair = (overrides: Partial<ConnectionPair>): ConnectionPair => ({
  addresseeId: THEM,
  id: ROW,
  requesterId: ME,
  status: "PENDING",
  ...overrides,
});

describe("decideConnectionRequest", () => {
  it("refuses a connection with oneself, whatever else is known", () => {
    expect(
      decideConnectionRequest({ existing: null, me: ME, target: ME }),
    ).toEqual({ kind: "self" });
    expect(
      decideConnectionRequest({
        existing: pair({ addresseeId: ME, requesterId: ME }),
        me: ME,
        target: ME,
      }),
    ).toEqual({ kind: "self" });
  });

  it("creates a request when nothing exists between the two", () => {
    expect(
      decideConnectionRequest({ existing: null, me: ME, target: THEM }),
    ).toEqual({ kind: "create" });
  });

  it("accepts the other person's pending request instead (crossing requests)", () => {
    expect(
      decideConnectionRequest({
        existing: pair({ addresseeId: ME, requesterId: THEM }),
        me: ME,
        target: THEM,
      }),
    ).toEqual({ connectionId: ROW, kind: "accept" });
  });

  it("says a request of my own is already sent", () => {
    expect(
      decideConnectionRequest({
        existing: pair({ addresseeId: THEM, requesterId: ME }),
        me: ME,
        target: THEM,
      }),
    ).toEqual({ kind: "already_sent" });
  });

  it.each([
    ["asked by me", { addresseeId: THEM, requesterId: ME }],
    ["asked by them", { addresseeId: ME, requesterId: THEM }],
  ])("says two Cadencers are already connected (%s)", (_who, ids) => {
    expect(
      decideConnectionRequest({
        existing: pair({ ...ids, status: "ACCEPTED" }),
        me: ME,
        target: THEM,
      }),
    ).toEqual({ kind: "already_connected" });
  });

  it.each([
    [
      "a row between two other accounts",
      pair({ addresseeId: OTHER, requesterId: THEM }),
    ],
    [
      "a row of mine with someone else",
      pair({ addresseeId: OTHER, requesterId: ME }),
    ],
    [
      "a row of theirs with someone else",
      pair({ addresseeId: THEM, requesterId: OTHER }),
    ],
  ])("refuses to decide on %s", (_what, existing) => {
    expect(() =>
      decideConnectionRequest({ existing, me: ME, target: THEM }),
    ).toThrow("not between these two accounts");
  });
});

const row = (overrides: Partial<ConnectionListRow>): ConnectionListRow => ({
  connectionId: ROW,
  displayName: "Bea T.",
  handle: "bea_two",
  isRequester: true,
  status: "PENDING",
  ...overrides,
});

describe("groupConnections", () => {
  it("is empty for no rows", () => {
    expect(groupConnections([])).toEqual({
      cadencers: [],
      incoming: [],
      outgoing: [],
    });
  });

  it("puts ACCEPTED rows in cadencers, whoever asked", () => {
    const grouped = groupConnections([
      row({ connectionId: "a", isRequester: true, status: "ACCEPTED" }),
      row({ connectionId: "b", isRequester: false, status: "ACCEPTED" }),
    ]);

    expect(grouped.cadencers.map((person) => person.connectionId)).toEqual([
      "a",
      "b",
    ]);
    expect(grouped.incoming).toEqual([]);
    expect(grouped.outgoing).toEqual([]);
  });

  it("puts a pending request I sent in outgoing and one sent to me in incoming", () => {
    const grouped = groupConnections([
      row({ connectionId: "sent", isRequester: true }),
      row({ connectionId: "received", isRequester: false }),
    ]);

    expect(grouped.outgoing.map((person) => person.connectionId)).toEqual([
      "sent",
    ]);
    expect(grouped.incoming.map((person) => person.connectionId)).toEqual([
      "received",
    ]);
    expect(grouped.cadencers).toEqual([]);
  });

  it("keeps the order the rows came in, inside each list", () => {
    const grouped = groupConnections([
      row({ connectionId: "1", isRequester: false }),
      row({ connectionId: "2", isRequester: false }),
      row({ connectionId: "3", isRequester: false }),
    ]);

    expect(grouped.incoming.map((person) => person.connectionId)).toEqual([
      "1",
      "2",
      "3",
    ]);
  });

  it("keeps exactly the three fields of a person, dropping anything else a row carries", () => {
    const grouped = groupConnections([
      {
        ...row({ isRequester: false }),
        ...({ accountId: ME, email: "x@example.test" } as object),
      },
    ]);

    expect(Object.keys(grouped.incoming[0] ?? {}).sort()).toEqual([
      "connectionId",
      "displayName",
      "handle",
    ]);
  });
});
