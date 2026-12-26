ALTER TABLE tm_driver_return_items
  ADD COLUMN return_batch_id CHAR(36) NULL,
  ADD COLUMN returned_at DATETIME NULL,
  ADD COLUMN return_warehouse_id INT NULL,
  ALGORITHM=INSTANT;

INSERT INTO um_permissions (permission_code, permission_name)
VALUES ('LOG_DRIVER_RETURN', 'ประวัติคนขับคืนคลัง')
ON DUPLICATE KEY UPDATE permission_code = permission_code;
