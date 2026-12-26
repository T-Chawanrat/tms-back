ALTER TABLE tm_driver_return_items
  ADD COLUMN return_photo_path VARCHAR(255) NULL,
  ALGORITHM=INSTANT;
