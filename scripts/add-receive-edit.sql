CREATE TABLE IF NOT EXISTS logs_receive_edit (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  source_type VARCHAR(16) NOT NULL,
  receive_business_id INT NOT NULL,
  receive_code VARCHAR(50) NOT NULL,
  customer_id INT NOT NULL,
  before_data JSON NOT NULL,
  after_data JSON NOT NULL,
  reason VARCHAR(500) NOT NULL,
  created_by INT NOT NULL,
  created_name VARCHAR(255) NOT NULL,
  warehouse_id INT NULL,
  created_date DATETIME NOT NULL,
  KEY idx_edit_bill (source_type, receive_business_id, id),
  KEY idx_edit_code (receive_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO um_permissions (permission_code, permission_name)
VALUES ('RECEIVE_EDIT', 'แก้ไขบิล'),
       ('LOG_RECEIVE_EDIT', 'ประวัติการแก้ไขบิล')
ON DUPLICATE KEY UPDATE permission_code = permission_code;
