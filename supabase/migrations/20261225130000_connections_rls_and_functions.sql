-- Cadencer connections: grants, Row Level Security policies and two narrow
-- SECURITY DEFINER functions.
--
-- The table (prisma/migrations/20261225120000_add_connections) already has RLS
-- enabled and forced. Here the runtime role gets exactly what the feature needs:
--
--   * a party (requester or addressee) sees only the rows it is part of;
--   * the requester may insert a row only as PENDING, from itself, with no
--     response time;
--   * only the ADDRESSEE may move a PENDING row to ACCEPTED, and only the two
--     columns status and responded_at can be updated at all;
--   * either party may delete a row.
--
-- Being connected grants NOTHING else: no policy anywhere is changed, so a
-- Cadencer still cannot read the other person's traveler, health, dietary,
-- medication or document rows.
--
-- rls_client cannot read other accounts' profiles, so two functions (SECURITY
-- DEFINER, empty search_path, EXECUTE for rls_client only, like steps 51 and 54)
-- are the only way to reach the other party:
--
--   * private.connection_target_by_handle(handle) -> the account id behind an
--     exact handle, ONLY for a handle the exact lookup can find (it reuses
--     private.find_person_by_handle), for a signed-in caller;
--   * private.my_connections() -> for each connection the caller is part of, the
--     OTHER party's handle and display name and nothing else about them.

BEGIN;

-- Grants: nothing by default, then exactly this. (UPDATE is column-limited.)
REVOKE ALL ON TABLE public.connections
  FROM PUBLIC, anon, authenticated, rls_client;
GRANT SELECT, INSERT, DELETE ON TABLE public.connections TO rls_client;
GRANT UPDATE (status, responded_at) ON public.connections TO rls_client;

CREATE POLICY connections_select_party ON public.connections
FOR SELECT TO authenticated
USING (
  requester_id = private.current_account_id()
  OR addressee_id = private.current_account_id()
);

CREATE POLICY connections_insert_requester ON public.connections
FOR INSERT TO authenticated
WITH CHECK (
  requester_id = private.current_account_id()
  AND status = 'PENDING'
  AND responded_at IS NULL
);

CREATE POLICY connections_update_addressee_accepts ON public.connections
FOR UPDATE TO authenticated
USING (
  addressee_id = private.current_account_id()
  AND status = 'PENDING'
)
WITH CHECK (
  addressee_id = private.current_account_id()
  AND status = 'ACCEPTED'
);

CREATE POLICY connections_delete_party ON public.connections
FOR DELETE TO authenticated
USING (
  requester_id = private.current_account_id()
  OR addressee_id = private.current_account_id()
);

-- The account behind an EXACT handle, for creating a request. It answers only
-- when the exact lookup would find that handle (a linked traveler, a name), so
-- "can be looked up" and "can be asked" are one rule; never a pattern, never a
-- row for an anonymous caller. The id goes to the API process only, which uses
-- it for the insert: no response ever carries it.
CREATE OR REPLACE FUNCTION private.connection_target_by_handle(
  target_handle text
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT profile.id
  FROM public.profiles AS profile
  WHERE private.current_account_id() IS NOT NULL
    AND profile.handle = target_handle
    AND EXISTS (
      SELECT 1 FROM private.find_person_by_handle(target_handle)
    )
$$;

REVOKE ALL ON FUNCTION private.connection_target_by_handle(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.connection_target_by_handle(text)
  TO rls_client;

-- The caller's connections with the OTHER party's handle and display name.
-- The name is the one the account chose; failing that, the first name and the
-- initial of the last ("Marie D.", same rule as the handle lookup, never the
-- full name); failing that, the handle, so a row the caller is part of is never
-- nameless (and can always be answered or removed). A row whose other party has
-- no handle is left out, so the handle is never null.
CREATE OR REPLACE FUNCTION private.my_connections()
RETURNS TABLE (
  connection_id uuid,
  status text,
  is_requester boolean,
  handle text,
  display_name text,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT connection.id,
         connection.status::text,
         connection.requester_id = private.current_account_id(),
         other.handle,
         COALESCE(
           NULLIF(btrim(other.display_name), ''),
           NULLIF(
             btrim(
               btrim(traveler.first_name) || ' ' ||
               CASE
                 WHEN btrim(traveler.last_name) = '' THEN ''
                 ELSE upper(left(btrim(traveler.last_name), 1)) || '.'
               END
             ),
             ''
           ),
           other.handle
         ),
         connection.created_at
  FROM public.connections AS connection
  JOIN public.profiles AS other
    ON other.id = CASE
         WHEN connection.requester_id = private.current_account_id()
           THEN connection.addressee_id
         ELSE connection.requester_id
       END
  LEFT JOIN public.traveler_profiles AS traveler
    ON traveler.account_id = other.id
  WHERE private.current_account_id() IS NOT NULL
    AND (
      connection.requester_id = private.current_account_id()
      OR connection.addressee_id = private.current_account_id()
    )
    AND other.handle IS NOT NULL
$$;

REVOKE ALL ON FUNCTION private.my_connections()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.my_connections() TO rls_client;

COMMIT;
