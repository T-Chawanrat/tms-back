CREATE TABLE IF NOT EXISTS logs_move_unload (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  batch_id CHAR(36) NOT NULL,
  serial_id VARCHAR(100) NOT NULL,
  serial_no VARCHAR(255) NOT NULL,
  truck_load_id INT NOT NULL,
  truck_code VARCHAR(255),
  truck_status VARCHAR(50),
  product_status VARCHAR(50) NOT NULL,
  previous_status_id INT,
  previous_status_message TEXT,
  previous_driver_id INT,
  previous_driver_name VARCHAR(512),
  previous_license_plate VARCHAR(255),
  from_warehouse_id INT,
  to_warehouse_id INT NOT NULL,
  reason VARCHAR(500) NOT NULL,
  created_by INT NOT NULL,
  created_name VARCHAR(512) NOT NULL,
  created_date DATETIME NOT NULL,
  KEY (serial_no, created_date),
  KEY (created_by, created_date),
  KEY (batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE tmp_product_warehouses MODIFY action_type
  ENUM('WH_RECEIVE','DC_RECEIVE','MOVE_DC','PICKUP_RECEIVE','DRIVER_RECEIVE','MOVE_UNLOAD')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL, ALGORITHM=INPLACE, LOCK=NONE;

ALTER TABLE logs_product_trucks MODIFY event_type
  ENUM('LOAD_TK','DEPART_TK','UNLOAD_TK','MOVE_TK','MOVE_TK_DT','LOAD_DT','UNLOAD_DT','DISPATCH_DT','DELIVER','RETURN_WH','DELIVERY_FAILED','LOAD_PU','PICKUP','UNLOAD_PU','LOAD_RO','UNLOAD_RO','MOVE_UNLOAD')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL, ALGORITHM=INPLACE, LOCK=NONE;

ALTER TABLE logs_product_warehouses MODIFY event_type
  ENUM('RECEIVE_WH','TRUCK_OUT','RECEIVE_DC','RETURN_WH','MOVE_DC','RECEIVE_PICKUP','RECEIVE_RO','MOVE_UNLOAD')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL, ALGORITHM=INPLACE, LOCK=NONE;

INSERT INTO um_permissions (permission_code, permission_name) VALUES ('MOVE_UNLOAD','ดึงสินค้าลงจากรถ')
ON DUPLICATE KEY UPDATE permission_code = permission_code;
