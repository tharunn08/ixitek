-- 0014_transceivers.sql — Optical transceiver catalogue.
-- Additive only: new attributes, one nullable column on attribute values,
-- two new tables and two nullable columns on enquiries. No existing row is
-- changed or removed. Product records themselves are loaded with
-- Admin → Catalog → Transceivers (or npm run import:transceivers).

INSERT INTO attributes (code, name, data_type, unit, is_filterable, is_comparable, is_variant_axis, sort_order) VALUES
 ('reach_type','Reach Type','text',NULL,1,1,0,125),
 ('reach_distance','Reach','text',NULL,0,1,0,126),
 ('heatsink','Heatsink','text',NULL,0,1,0,145);

-- value_text keeps the exact supplied wording ("800G (2x400G)"); filter_value
-- is the shorter group used by the storefront filters ("800G"). NULL means
-- the filter uses value_text, which is how every existing product behaves.
ALTER TABLE product_attribute_values ADD COLUMN filter_value VARCHAR(255) NULL AFTER value_number;

CREATE TABLE product_transceiver_details (
  product_id         BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  source_key         VARCHAR(255) NOT NULL,
  range_name         VARCHAR(100) NOT NULL,
  sub_range          VARCHAR(100) NOT NULL,
  platform           ENUM('nvidia','ethernet','multi_vendor','other') NOT NULL DEFAULT 'other',
  compatibility_note VARCHAR(1000) NOT NULL DEFAULT '',
  platform_hosts     VARCHAR(500) NULL,
  platform_reference VARCHAR(255) NULL,
  host_note          VARCHAR(500) NULL,
  source_row         JSON NOT NULL,
  source_hash        CHAR(64) NOT NULL,
  created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ptd_source (source_key),
  CONSTRAINT fk_ptd_prod FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Values supplied as TBC or "confirm". They are visible to staff only, and a
-- product cannot be published while a row with blocks_publish = 1 is pending.
CREATE TABLE product_confirmations (
  product_id      BIGINT UNSIGNED NOT NULL,
  field_code      VARCHAR(60) NOT NULL,
  label           VARCHAR(150) NOT NULL,
  source_value    VARCHAR(1000) NOT NULL DEFAULT '',
  blocks_publish  TINYINT(1) NOT NULL DEFAULT 1,
  status          ENUM('pending','confirmed') NOT NULL DEFAULT 'pending',
  confirmed_value VARCHAR(1000) NULL,
  confirmed_by    BIGINT UNSIGNED NULL,
  confirmed_at    DATETIME(3) NULL,
  sort_order      INT NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, field_code),
  KEY idx_pc_status (status, blocks_publish),
  CONSTRAINT fk_pc_prod FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT fk_pc_user FOREIGN KEY (confirmed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Product-specific enquiries: a link to the product plus a snapshot of what
-- the customer was looking at when they enquired.
ALTER TABLE enquiries
  ADD COLUMN product_id   BIGINT UNSIGNED NULL AFTER category,
  ADD COLUMN product_json JSON NULL AFTER product_id,
  ADD KEY idx_enq_product (product_id),
  ADD CONSTRAINT fk_enq_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;
