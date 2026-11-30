-- =====================================================
-- Trip Planner Database (PostgreSQL)
-- Database Name: trip_planner
-- =====================================================

SET search_path TO public;

-- =====================================================
-- 1. ENUM TYPES
-- =====================================================

-- Activity Status
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public'
          AND t.typname = 'activity_status'
    ) THEN
        CREATE TYPE public.activity_status AS ENUM (
            'Planned',
            'Booked',
            'Completed'
        );
    END IF;
END
$$;

-- Packing Category
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public'
          AND t.typname = 'packing_category'
    ) THEN
        CREATE TYPE public.packing_category AS ENUM (
            'Clothing',
            'Electronics',
            'Toiletries',
            'Documents',
            'Others'
        );
    END IF;
END
$$;

-- Document Type
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public'
          AND t.typname = 'document_type'
    ) THEN
        CREATE TYPE public.document_type AS ENUM (
            'Flight Ticket',
            'Hotel Booking',
            'Passport Copy',
            'Visa',
            'Others'
        );
    END IF;
END
$$;

-- Member Role
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public'
          AND t.typname = 'member_role'
    ) THEN
        CREATE TYPE public.member_role AS ENUM (
            'Owner',
            'Member'
        );
    END IF;
END
$$;


-- =====================================================
-- 2. BASE TABLES
-- =====================================================

-- Users
CREATE TABLE IF NOT EXISTS public.app_user (
    user_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    token_version INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Case-insensitive unique email
CREATE UNIQUE INDEX IF NOT EXISTS uq_app_user_email_lower
ON public.app_user (LOWER(email));


-- Trips
CREATE TABLE IF NOT EXISTS public.trip (
    trip_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INT NOT NULL,
    title VARCHAR(255) NOT NULL,
    destination VARCHAR(255) NOT NULL,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    description TEXT,
    traveler_count INT NOT NULL DEFAULT 1,
    is_public BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_trip_user
        FOREIGN KEY (user_id)
        REFERENCES public.app_user(user_id)
        ON DELETE CASCADE,

    CONSTRAINT chk_trip_dates
        CHECK (end_date >= start_date),

    CONSTRAINT chk_trip_traveler_count
        CHECK (traveler_count BETWEEN 1 AND 100)
);

CREATE INDEX IF NOT EXISTS idx_trip_user
ON public.trip (user_id);


-- =====================================================
-- 3. TRIP ENTITIES
-- =====================================================

-- Activities
CREATE TABLE IF NOT EXISTS public.activity (
    activity_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    trip_id INT NOT NULL,
    title VARCHAR(255) NOT NULL,
    location VARCHAR(255),
    activity_date DATE NOT NULL,
    start_time TIME,
    end_time TIME,
    notes TEXT,
    status public.activity_status NOT NULL DEFAULT 'Planned',
    display_order INT NOT NULL DEFAULT 0,

    CONSTRAINT fk_activity_trip
        FOREIGN KEY (trip_id)
        REFERENCES public.trip(trip_id)
        ON DELETE CASCADE,

    CONSTRAINT chk_activity_times
        CHECK (
            start_time IS NULL
            OR end_time IS NULL
            OR end_time >= start_time
        )
);

CREATE INDEX IF NOT EXISTS idx_activity_trip_date_order
ON public.activity (trip_id, activity_date, display_order);


-- Packing Items
CREATE TABLE IF NOT EXISTS public.packing_item (
    item_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    trip_id INT NOT NULL,
    item_name VARCHAR(255) NOT NULL,
    category public.packing_category NOT NULL DEFAULT 'Others',
    is_checked BOOLEAN NOT NULL DEFAULT FALSE,

    -- Who added the item. The trip owner may delete any item; everyone else
    -- may delete only their own. SET NULL (not CASCADE) so that if an account
    -- is removed, the item stays on the list and only loses its author.
    created_by INT,

    CONSTRAINT fk_packing_item_trip
        FOREIGN KEY (trip_id)
        REFERENCES public.trip(trip_id)
        ON DELETE CASCADE,

    CONSTRAINT fk_packing_item_created_by
        FOREIGN KEY (created_by)
        REFERENCES public.app_user(user_id)
        ON DELETE SET NULL,

    CONSTRAINT uq_packing_item_trip
        UNIQUE (item_id, trip_id)
);

CREATE INDEX IF NOT EXISTS idx_packing_item_trip
ON public.packing_item (trip_id);

-- The index on created_by is created in section 10, after ALTER TABLE adds the
-- column to databases made before it existed. Creating it here would fail on
-- those databases and roll back the whole db:init.


-- Documents
CREATE TABLE IF NOT EXISTS public.document (
    document_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    trip_id INT NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    file_url TEXT NOT NULL,
    document_type public.document_type NOT NULL DEFAULT 'Others',
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_document_trip
        FOREIGN KEY (trip_id)
        REFERENCES public.trip(trip_id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_document_trip
ON public.document (trip_id);


-- =====================================================
-- 4. JUNCTION TABLES
-- =====================================================

-- Trip Members
CREATE TABLE IF NOT EXISTS public.trip_member (
    trip_member_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    trip_id INT NOT NULL,
    user_id INT NOT NULL,
    role public.member_role NOT NULL DEFAULT 'Member',

    CONSTRAINT fk_trip_member_trip
        FOREIGN KEY (trip_id)
        REFERENCES public.trip(trip_id)
        ON DELETE CASCADE,

    CONSTRAINT fk_trip_member_user
        FOREIGN KEY (user_id)
        REFERENCES public.app_user(user_id)
        ON DELETE CASCADE,

    CONSTRAINT uq_trip_member_trip_user
        UNIQUE (trip_id, user_id),

    CONSTRAINT uq_trip_member_id_trip
        UNIQUE (trip_member_id, trip_id)
);

CREATE INDEX IF NOT EXISTS idx_trip_member_user
ON public.trip_member (user_id);


-- =====================================================
-- 5. TRIGGER FUNCTION
-- =====================================================

-- Automatically add the trip owner as a trip member

CREATE OR REPLACE FUNCTION public.add_owner_as_member()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO public.trip_member (
        trip_id,
        user_id,
        role
    )
    VALUES (
        NEW.trip_id,
        NEW.user_id,
        'Owner'
    );

    RETURN NEW;
END;
$$ LANGUAGE plpgsql
SET search_path = public;


-- =====================================================
-- 6. TRIGGER
-- =====================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_trigger
        WHERE tgname = 'trg_trip_add_owner'
          AND tgrelid = 'public.trip'::regclass
          AND NOT tgisinternal
    ) THEN
        CREATE TRIGGER trg_trip_add_owner
        AFTER INSERT ON public.trip
        FOR EACH ROW
        EXECUTE FUNCTION public.add_owner_as_member();
    END IF;
END
$$;


-- =====================================================
-- 7. ITEM ASSIGNMENT
-- =====================================================

-- Assign packing items to members of the same trip

CREATE TABLE IF NOT EXISTS public.item_assignment (
    assignment_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    trip_id INT NOT NULL,
    item_id INT NOT NULL,
    trip_member_id INT NOT NULL,

    CONSTRAINT fk_item_assignment_item
        FOREIGN KEY (item_id, trip_id)
        REFERENCES public.packing_item(item_id, trip_id)
        ON DELETE CASCADE,

    CONSTRAINT fk_item_assignment_member
        FOREIGN KEY (trip_member_id, trip_id)
        REFERENCES public.trip_member(trip_member_id, trip_id)
        ON DELETE CASCADE,

    CONSTRAINT uq_item_assignment
        UNIQUE (item_id, trip_member_id)
);

CREATE INDEX IF NOT EXISTS idx_item_assignment_member
ON public.item_assignment (trip_member_id);

CREATE INDEX IF NOT EXISTS idx_item_assignment_trip
ON public.item_assignment (trip_id);

-- =====================================================
-- 8. PASSWORD RESET
-- =====================================================

-- token_version is defined directly in app_user for fresh installations.

-- Password reset requests. Only a hash of the emailed token is stored.
CREATE TABLE IF NOT EXISTS public.password_reset (
    reset_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INT NOT NULL,
    token_hash CHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_password_reset_user
        FOREIGN KEY (user_id)
        REFERENCES public.app_user(user_id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_password_reset_user
ON public.password_reset (user_id);

-- =====================================================
-- 9. TRIP DESTINATION + COVER PHOTO
-- =====================================================

-- The destination is a real place picked from Photon (OpenStreetMap) search.
-- destination_place_id is the OSM type + id, e.g. 'R357794' (Kyoto).
-- The cover photo is the Wikipedia lead photo (Wikimedia Commons); author + licence are credited on each card.
-- ADD COLUMN IF NOT EXISTS keeps this safe to run again on an existing database.
-- Trips created before this have NULLs here and show a grey cover.
ALTER TABLE public.trip
    ADD COLUMN IF NOT EXISTS destination_place_id VARCHAR(20),
    ADD COLUMN IF NOT EXISTS destination_country_code CHAR(2),
    ADD COLUMN IF NOT EXISTS destination_lat NUMERIC(9,6),
    ADD COLUMN IF NOT EXISTS destination_lon NUMERIC(9,6),
    ADD COLUMN IF NOT EXISTS cover_url VARCHAR(1000),
    ADD COLUMN IF NOT EXISTS cover_alt VARCHAR(255),
    ADD COLUMN IF NOT EXISTS cover_photographer VARCHAR(255),
    ADD COLUMN IF NOT EXISTS cover_photographer_url VARCHAR(1000),
    ADD COLUMN IF NOT EXISTS cover_page_url VARCHAR(1000);

-- Coordinates are both set or both empty, and inside the valid range
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_trip_destination_coords'
    ) THEN
        ALTER TABLE public.trip
            ADD CONSTRAINT chk_trip_destination_coords CHECK (
                (destination_lat IS NULL AND destination_lon IS NULL)
                OR (destination_lat BETWEEN -90 AND 90 AND destination_lon BETWEEN -180 AND 180)
            );
    END IF;
END $$;

-- =====================================================
-- 10. PACKING CHECKLIST ADDITIONS  (Member 3)
-- =====================================================

-- Who added the item. The trip owner may delete any item on the trip; everyone
-- else may delete only the items they added themselves.
-- SET NULL, not CASCADE: if an account is removed the item stays on the list and
-- simply loses its author, so the rest of the group does not lose packing entries.
ALTER TABLE public.packing_item
ADD COLUMN IF NOT EXISTS created_by INT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_packing_item_created_by'
          AND conrelid = 'public.packing_item'::regclass
    ) THEN
        ALTER TABLE public.packing_item
        ADD CONSTRAINT fk_packing_item_created_by
            FOREIGN KEY (created_by)
            REFERENCES public.app_user(user_id)
            ON DELETE SET NULL;
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_packing_item_created_by
ON public.packing_item (created_by);
