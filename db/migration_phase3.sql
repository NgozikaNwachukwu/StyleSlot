-- ============================================================
-- StyleSlot - Phase III Database Migration
-- ============================================================
-- For existing Phase II databases only.
-- Back up the database before executing this script.
--
-- Updates:
-- 1. Increase email and name column lengths.
-- 2. Normalize existing Canadian phone numbers.
-- 3. Prevent duplicate phone numbers.
--
-- Existing records, tables, relationships and views are retained.
-- No tables or databases are dropped.
-- ============================================================

USE styleslot;

DROP PROCEDURE IF EXISTS migrate_styleslot_phase3;

DELIMITER $$

CREATE PROCEDURE migrate_styleslot_phase3()
BEGIN

    -- Check for duplicate phone numbers after normalization.

    IF EXISTS (
        SELECT 1
        FROM (
            SELECT CASE
                WHEN REGEXP_REPLACE(Phone, '[^0-9]', '')
                     REGEXP '^[0-9]{10}$'
                THEN CONCAT(
                    '+1',
                    REGEXP_REPLACE(Phone, '[^0-9]', '')
                )
                ELSE Phone
            END AS normalized_phone
            FROM USER_ACCOUNT
        ) AS normalized
        WHERE normalized_phone IS NOT NULL
        GROUP BY normalized_phone
        HAVING COUNT(*) > 1
    ) THEN

        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT =
            'Migration stopped: duplicate phone numbers detected.';

    END IF;

    -- Update column lengths.

    ALTER TABLE USER_ACCOUNT
        MODIFY Email VARCHAR(254) NOT NULL,
        MODIFY First_name VARCHAR(100) NOT NULL,
        MODIFY Last_name VARCHAR(100) NOT NULL;

    -- Normalize existing Canadian phone numbers.

    UPDATE USER_ACCOUNT
    SET Phone = CONCAT(
        '+1',
        REGEXP_REPLACE(Phone, '[^0-9]', '')
    )
    WHERE REGEXP_REPLACE(Phone, '[^0-9]', '')
          REGEXP '^[0-9]{10}$';

    -- Add a unique phone constraint if one does not exist.

    IF NOT EXISTS (
        SELECT INDEX_NAME
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'USER_ACCOUNT'
          AND NON_UNIQUE = 0
        GROUP BY INDEX_NAME
        HAVING COUNT(*) = 1
           AND MAX(COLUMN_NAME) = 'Phone'
    ) THEN

        ALTER TABLE USER_ACCOUNT
            ADD CONSTRAINT uq_user_phone UNIQUE (Phone);

    END IF;

    SELECT 'Phase III migration completed successfully.'
        AS Migration_Status;

END$$

DELIMITER ;

CALL migrate_styleslot_phase3();

DROP PROCEDURE IF EXISTS migrate_styleslot_phase3;

-- Verify updated table structure.

SHOW CREATE TABLE USER_ACCOUNT;