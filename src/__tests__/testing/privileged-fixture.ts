import type { StoredDate } from "../../domain/time";
import { PrismaClient } from "../../generated/prisma";

/*
 * Test-only. Accepting an invitation is the INVITEE's own act, and that command
 * does not exist yet (next-step item 4), while the row-level-security policies
 * deliberately stop an owner from accepting on someone else's behalf. Fixtures
 * that need an ACCEPTED participant for another account therefore stand in for
 * the future command through the privileged `DIRECT_URL` connection, which is
 * never available to the API at runtime. Excluded from the production build.
 */

let client: PrismaClient | undefined;

function privileged(): PrismaClient {
  const url = process.env["DIRECT_URL"];

  if (url === undefined || url.trim().length === 0) {
    throw new Error("DIRECT_URL must be configured for this test fixture");
  }

  client ??= new PrismaClient({ datasources: { db: { url } } });

  return client;
}

/** Marks a participant ACCEPTED, as the invitee's own future command would. */
export async function acceptInvitationAsInvitee(
  participantId: string,
  respondedAt: StoredDate,
): Promise<void> {
  await privileged().tripParticipant.update({
    where: { id: participantId },
    data: { inviteStatus: "ACCEPTED", respondedAt },
  });
}

export async function closePrivilegedFixture(): Promise<void> {
  await client?.$disconnect();
  client = undefined;
}
