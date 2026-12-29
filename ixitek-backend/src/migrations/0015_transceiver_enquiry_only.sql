-- 0015_transceiver_enquiry_only.sql — Publishing with open values.
-- Additive only: one column. enquiry_only = 1 means staff approved showing the
-- product to customers on an enquiry basis while its part number or other
-- values are still to be confirmed. The open values stay hidden from customers
-- and the product cannot be bought online until they are confirmed.
ALTER TABLE product_transceiver_details ADD COLUMN enquiry_only TINYINT(1) NOT NULL DEFAULT 0 AFTER host_note;
