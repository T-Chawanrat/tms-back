CREATE TABLE IF NOT EXISTS tm_receive_document_return_images (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  receive_id INT NOT NULL,
  image_path VARCHAR(500) NOT NULL,
  image_order TINYINT UNSIGNED NOT NULL,
  is_deleted ENUM('N','Y') NOT NULL DEFAULT 'N',
  created_by INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_receive_document_image_order (receive_id, image_order),
  CONSTRAINT fk_document_image_receive FOREIGN KEY (receive_id) REFERENCES tm_receives (receive_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
