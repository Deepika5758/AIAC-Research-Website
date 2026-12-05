-- ============================================================================
-- AIAC Research Lab Website - People & Faculty Profile Enhancements
-- Migration: 002_people_profile_enhancements.sql
-- Module: Member 3 - Researchers & Faculty Module
--
-- Notes:
--   * Reuses existing public.people, public.person_roles, and public.person_pods.
--   * Designations are stored in public.person_roles.role_title (with is_primary)
--     to avoid duplicating designation fields on public.people.
--   * Adds only missing profile image metadata columns and an interests index.
-- ============================================================================

BEGIN;

ALTER TABLE public.people
    ADD COLUMN IF NOT EXISTS avatar_url  text NULL,
    ADD COLUMN IF NOT EXISTS avatar_path text NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_people_avatar_url'
          AND conrelid = 'public.people'::regclass
    ) THEN
        ALTER TABLE public.people
            ADD CONSTRAINT chk_people_avatar_url
            CHECK (avatar_url IS NULL OR avatar_url ~ '^https?://');
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_people_interests_gin
    ON public.people USING gin (interests);

COMMIT;
