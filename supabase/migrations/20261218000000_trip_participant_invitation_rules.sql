-- Who may put whom on a trip, and who may accept.
--
-- Until now the INSERT and UPDATE policies on trip_participants only checked
-- that the caller owns the trip, so an owner could add ANY traveler id as an
-- ACCEPTED participant (or insert it pending and PATCH it to accepted), and a
-- participant's display name (private.trip_participant_display_names) is shown
-- to accepted participants. Accepting must be the INVITEE's own act, which is a
-- future command; until it exists, an owner can only:
--
--   * add the travelers they control themselves (their own, or ones they
--     created), with any status; and
--   * invite anyone else's traveler as PENDING, with no document access.
--
-- Rows that are already ACCEPTED stay editable by the owner (role, document
-- access), which the document-sharing feature relies on.

BEGIN;

-- Is this participant row ACCEPTED right now? STABLE, so inside a policy it
-- sees the row as it was BEFORE the statement being checked.
CREATE OR REPLACE FUNCTION private.participant_is_accepted(
  target_participant_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.trip_participants AS participant
    WHERE participant.id = target_participant_id
      AND participant.invite_status = 'ACCEPTED'
  )
$$;

REVOKE ALL ON FUNCTION private.participant_is_accepted(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.participant_is_accepted(uuid)
  TO rls_client;

ALTER POLICY trip_participants_insert_owned_trip
ON public.trip_participants
WITH CHECK (
  private.owns_trip(trip_id)
  AND (
    private.controls_traveler(traveler_id)
    OR (invite_status = 'PENDING' AND can_view_documents = false)
  )
);

ALTER POLICY trip_participants_update_owned_trip
ON public.trip_participants
USING (private.owns_trip(trip_id))
WITH CHECK (
  private.owns_trip(trip_id)
  AND (
    private.controls_traveler(traveler_id)
    OR (invite_status = 'PENDING' AND can_view_documents = false)
    OR private.participant_is_accepted(id)
  )
);

COMMIT;
