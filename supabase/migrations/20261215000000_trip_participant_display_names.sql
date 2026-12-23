-- Display names of a trip's participants, for the people on that trip only.
--
-- traveler_profiles is visible only to the account that controls a traveler, so
-- a participant cannot read another participant's traveler row. This function
-- is the one narrow exception: it returns (participant id, "first last") and
-- nothing else from the traveler or the profile (no constraints, health,
-- dietary, medication or documents).
--
--   * the caller must own the trip or be an ACCEPTED participant of it
--     (private.can_view_trip), otherwise no row comes back;
--   * only ACCEPTED participants' names are returned, plus the travelers the
--     caller already controls (whose rows they can read anyway).
--
-- SECURITY DEFINER with an empty search_path, like the other private helpers;
-- executable only by the runtime role.

BEGIN;

CREATE OR REPLACE FUNCTION private.trip_participant_display_names(
  target_trip_ids uuid[]
)
RETURNS TABLE (participant_id uuid, display_name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT participant.id,
         btrim(traveler.first_name || ' ' || traveler.last_name)
  FROM public.trip_participants AS participant
  JOIN public.traveler_profiles AS traveler
    ON traveler.id = participant.traveler_id
  WHERE participant.trip_id = ANY (target_trip_ids)
    -- the caller owns the trip or is an ACCEPTED participant of it
    AND private.can_view_trip(participant.trip_id)
    -- only accepted participants' names, plus travelers the caller controls
    AND (
      participant.invite_status = 'ACCEPTED'
      OR private.controls_traveler(participant.traveler_id)
    )
$$;

REVOKE ALL ON FUNCTION private.trip_participant_display_names(uuid[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.trip_participant_display_names(uuid[])
  TO rls_client;

COMMIT;
