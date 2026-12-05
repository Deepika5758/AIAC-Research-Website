-- ============================================================================
-- AIAC Research Lab Website - Profile Image Storage Bucket & Policies
-- Migration: 003_people_storage_bucket.sql
-- Module: Member 3 - Researchers & Faculty Module
--
-- Notes:
--   * Creates/updates the public `profile-images` Supabase Storage bucket.
--   * Public read (`SELECT`) on objects in `profile-images`.
--   * Write operations (`INSERT`, `UPDATE`, `DELETE`) restricted via RLS to
--     authenticated users with server-managed `app_metadata.role` in
--     ('admin', 'faculty').
-- ============================================================================

BEGIN;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'profile-images',
    'profile-images',
    true,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
SET
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS profile_images_public_select ON storage.objects;
CREATE POLICY profile_images_public_select
    ON storage.objects
    FOR SELECT
    TO anon, authenticated
    USING (bucket_id = 'profile-images');

DROP POLICY IF EXISTS profile_images_admin_insert ON storage.objects;
CREATE POLICY profile_images_admin_insert
    ON storage.objects
    FOR INSERT
    TO authenticated
    WITH CHECK (
        bucket_id = 'profile-images'
        AND (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'faculty')
    );

DROP POLICY IF EXISTS profile_images_admin_update ON storage.objects;
CREATE POLICY profile_images_admin_update
    ON storage.objects
    FOR UPDATE
    TO authenticated
    USING (
        bucket_id = 'profile-images'
        AND (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'faculty')
    )
    WITH CHECK (
        bucket_id = 'profile-images'
        AND (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'faculty')
    );

DROP POLICY IF EXISTS profile_images_admin_delete ON storage.objects;
CREATE POLICY profile_images_admin_delete
    ON storage.objects
    FOR DELETE
    TO authenticated
    USING (
        bucket_id = 'profile-images'
        AND (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'faculty')
    );

COMMIT;
