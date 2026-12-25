-- Exact handle lookup, and the right to change a handle.
--
-- profiles is readable only by its own account (profiles_select_own), so
-- rls_client cannot read another account's profile. This function is the one
-- narrow exception, for a person who already knows an exact handle:
--
--   * exact equality only (no LIKE, no prefix, no pattern); the handle is
--     unique, so at most one row comes back;
--   * only for a signed-in caller, and only for an account that has a linked
--     traveler (someone who can be invited);
--   * only (handle, display_name, is_self) leave the function: never an id,
--     an email or any other column;
--   * the displayed name is the profile's display_name when it has one
--     (trimmed, non-empty), otherwise "Marie D." (first name and the initial
--     of the last name): this function is reachable by anyone who knows the
--     handle, so it never falls back to the full name. Step 51's "first last"
--     stays for accepted co-participants only.
--
-- SECURITY DEFINER with an empty search_path, like the other private helpers;
-- executable only by the runtime role.

BEGIN;

-- rls_client may change the handle column; profiles_update_own still limits it
-- to the caller's own row. Every other column's grant is untouched.
GRANT UPDATE (handle) ON public.profiles TO rls_client;

CREATE OR REPLACE FUNCTION private.find_person_by_handle(target_handle text)
RETURNS TABLE (handle text, display_name text, is_self boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT found.handle, found.display_name, found.is_self
  FROM (
    SELECT profile.handle AS handle,
           COALESCE(
             -- the name the account chose, when it has one
             NULLIF(btrim(profile.display_name), ''),
             -- otherwise "Marie D.": never the full name
             NULLIF(
               btrim(
                 btrim(traveler.first_name) || ' ' ||
                 CASE
                   WHEN btrim(traveler.last_name) = '' THEN ''
                   ELSE upper(left(btrim(traveler.last_name), 1)) || '.'
                 END
               ),
               ''
             )
           ) AS display_name,
           profile.id = private.current_account_id() AS is_self
    FROM public.profiles AS profile
    JOIN public.traveler_profiles AS traveler
      ON traveler.account_id = profile.id
    WHERE private.current_account_id() IS NOT NULL
      AND profile.handle = target_handle
  ) AS found
  -- never a row without a name
  WHERE found.display_name IS NOT NULL
$$;

REVOKE ALL ON FUNCTION private.find_person_by_handle(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.find_person_by_handle(text) TO rls_client;

COMMIT;
