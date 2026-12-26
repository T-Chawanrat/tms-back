CREATE TABLE IF NOT EXISTS logs_receive_cancel (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  source_type VARCHAR(16) NOT NULL,
  receive_business_id INT NOT NULL,
  receive_code VARCHAR(50) NOT NULL,
  customer_id INT NOT NULL,
  serial_count INT UNSIGNED NOT NULL,
  reason VARCHAR(500) NOT NULL,
  created_by INT NOT NULL,
  created_name VARCHAR(255) NOT NULL,
  username VARCHAR(100) NOT NULL,
  warehouse_id INT NOT NULL,
  created_date DATETIME NOT NULL,
  UNIQUE KEY uq_receive_cancel (source_type, receive_business_id),
  KEY idx_receive_cancel_code (receive_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO um_permissions (permission_code, permission_name)
VALUES ('RECEIVE_CANCEL', 'ยกเลิกบิล'),
       ('LOG_RECEIVE_CANCEL', 'ประวัติการยกเลิกบิล')
ON DUPLICATE KEY UPDATE permission_code = permission_code;
