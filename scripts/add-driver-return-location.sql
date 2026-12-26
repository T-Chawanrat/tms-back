ALTER TABLE tm_driver_return_items
  ADD COLUMN return_latitude DECIMAL(10,7) NULL,
  ADD COLUMN return_longitude DECIMAL(10,7) NULL,
  ADD COLUMN return_accuracy_m DOUBLE NULL,
  ALGORITHM=INSTANT;
