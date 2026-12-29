-- 0016_publish_confirmed_variants.sql — Management confirmed supply of the two
-- proposed 1.6T twin-port variants on 29 Dec 2026 and approved showing them on
-- an enquiry basis, like the other transceivers (see 0015).
-- Only these two records are touched, and only while they are unpublished.
-- Databases without them are unaffected. Their reach stays unconfirmed and hidden.
UPDATE product_confirmations c
  JOIN product_transceiver_details d ON d.product_id = c.product_id
   SET c.status = 'confirmed', c.confirmed_value = 'Supply confirmed by management, 29 Dec 2026', c.confirmed_at = CURRENT_TIMESTAMP(3)
 WHERE c.field_code = 'supply' AND c.status = 'pending'
   AND d.source_key IN ('1.6T OSFP1600 Twin-Port|1.6T 2xSR4', '1.6T OSFP1600 Twin-Port|1.6T 2xLR4');

INSERT INTO audit_logs (actor_email, action, entity_type, entity_id, before_json, after_json, reason)
SELECT 'deployment', 'product.publish_enquiry_only', 'product', p.id, JSON_OBJECT('status', p.status), JSON_OBJECT('status', 'active'), 'Supply confirmed and publishing approved by management, 29 Dec 2026 (migration 0016)'
  FROM products p JOIN product_transceiver_details d ON d.product_id = p.id
 WHERE p.deleted_at IS NULL AND p.status IN ('draft', 'review')
   AND d.source_key IN ('1.6T OSFP1600 Twin-Port|1.6T 2xSR4', '1.6T OSFP1600 Twin-Port|1.6T 2xLR4');

UPDATE products p
  JOIN product_transceiver_details d ON d.product_id = p.id
   SET d.enquiry_only = 1, p.status = 'active'
 WHERE p.deleted_at IS NULL AND p.status IN ('draft', 'review')
   AND d.source_key IN ('1.6T OSFP1600 Twin-Port|1.6T 2xSR4', '1.6T OSFP1600 Twin-Port|1.6T 2xLR4');
